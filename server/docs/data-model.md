# Data model

The Postgres model for pm 1.x. It holds every repo's board in one database (DD-001, DD-002 on
the pm-board-cli board). The decisions behind this shape are DD-010 to DD-015. This file holds
only the shape and the mapping from 0.x.

Two words (DD-015): a **board** is everything pm holds for one repo, at `/<slug>`. A **project**
is what it is in 0.x, a SPRINT-NNN record inside a board.

```mermaid
erDiagram
  boards ||--o{ id_counters : "numbers keys"
  boards ||--o{ records : holds
  boards ||--o{ attachments : has
  boards ||--o{ board_aliases : "old slugs"
  records ||--o{ records : "plan has tasks"
  records ||--o{ comments : has
  records ||--o{ questions : "asked on"
  boards ||--o{ captures : "triage heap"
  users ||--o{ tokens : has

  boards {
    uuid id PK
    text slug UK "the URL part: /pm-board-cli"
    text name
    jsonb config "stages, entityTypes, templates, commands, knowledgeBase, frontend"
    timestamptz created_at
  }
  board_aliases {
    text slug PK "an old slug: time-turtle"
    uuid board_id FK
    timestamptz created_at
  }
  id_counters {
    uuid board_id PK
    text prefix PK "SB, DD, PLAN, TASK, ..."
    int next_number "the number the next key gets"
  }
  records {
    uuid id PK
    uuid board_id FK
    text key "SB-042; unique in the board, never reused"
    text prefix "SB; null for a key with no number"
    int number "42; null for SDD-flow-resonance or v0.1"
    text kind "item, design, plan, task, sprint, milestone"
    text type "issue, decision, term, ... (items only)"
    uuid parent_id FK "a task's plan"
    int position "a task's place in its plan"
    text title
    text stage
    text status
    text priority
    text body
    text sprint_key "the project (SPRINT-NNN) it belongs to"
    text_array blocked_by "keys"
    text assignee "the claim holder"
    timestamptz assigned_at
    timestamptz created_at
    timestamptz updated_at
    timestamptz done_at
    timestamptz archived_at "null while on the board"
    jsonb fields "every other 0.x field, verbatim"
  }
  attachments {
    uuid id PK
    uuid board_id FK
    text name "0c4635b040a6.png; unique in the board"
    text content_type
    bytea data
    timestamptz created_at
  }
  comments {
    uuid id PK
    uuid record_id FK
    text kind "comment or progress"
    text legacy_id "the 0.x comment id"
    text author
    text text
    timestamptz created_at
  }
  captures {
    uuid id PK
    uuid board_id FK
    text key "CAP-001; unique in the board"
    text text "the agent's own words"
    text repo
    text branch
    text session "the session's label"
    text plan_key
    text task_key
    text author "the token's user"
    timestamptz created_at
    timestamptz resolved_at "null while in the heap"
    text resolved_by
    text outcome "item, comment, task or drop"
    text target_key "what it became or went to"
    text reason "why it was dropped"
  }
  questions {
    uuid id PK
    uuid board_id FK
    text key "Q-001; unique in the board"
    uuid record_id FK "the record it is on"
    text text
    text author
    timestamptz created_at
    text answer "null while open"
    text answered_by
    timestamptz answered_at
  }
  users {
    uuid id PK
    text name UK "terje; comments and claims record it (DD-020)"
    timestamptz created_at
  }
  tokens {
    uuid id PK
    uuid user_id FK
    text name "the machine: mac-mini"
    bytea hash UK "SHA-256 of the token"
    timestamptz created_at
    timestamptz last_used_at
    timestamptz revoked_at "null while it is valid"
  }
```

Users and tokens are not per board: a token writes to every board (DD-003, DD-020).

## Rules

- **A key is unique in its board across every kind.** One unique index, `(board_id, key)` on
  `records`, covers items, designs, plans, tasks, sprints and milestones, live and archived. 0.x
  already treated them as one id space (`allIdPools` in `lib/store.js`).
- **A new key comes from `id_counters`, never from `max + 1`.** The allocation is one statement,
  `INSERT ... ON CONFLICT (board_id, prefix) DO UPDATE SET next_number = next_number + 1
  RETURNING`, in the same transaction as the insert of the record. The row lock makes a second
  writer for the same prefix wait. If the insert fails, the transaction rolls back and the number
  is not used, so keys have no gaps from failures.
- **Keys are formatted** as `PREFIX-NNN`, with at least three digits: `SB-007`, `SB-042`,
  `SB-1000`. That is the 0.x format.
- **References are keys, not foreign keys.** `blocked_by`, `sprint_key` and the reference fields
  in `fields` (`related`, `itemIds`, `sddId`) hold keys, the same as in 0.x. The imported boards
  have references to keys that no longer exist, and a foreign key would refuse them. The importer
  reports them. Only `parent_id` (task to plan) and `comments.record_id` are foreign keys, with
  `ON DELETE RESTRICT`.
- **Archiving sets `archived_at`.** The record keeps its key, so the key is never reused.
- **Comments are rows, not a JSON array.** Two writers who add a comment at the same moment then
  both succeed. A task's `progressNotes` are comments of kind `progress`.
- **A write is one transaction, and locks what it changes.** Each write route reads the records it
  changes with `FOR UPDATE` first. Two claims of one item take turns, so exactly one wins, and two
  comments on one record get positions one after the other. A refused write (any 4xx) rolls back,
  so its key numbers go back to the counter.
- **A body write never loses text (DD-030).** PATCH on an item, a design or a project takes
  `bodyPrepend` and `bodyAppend`, which add a block in the update's transaction, with one blank line
  between it and the body (on a blank body, the text alone). `body` replaces the whole body. On a
  body with text, `body` needs `bodyBase`, the `bodyHash` of the body it replaces, or
  `force: true`. `bodyHash` is the first 12 hex characters of the sha256 of the body as UTF-8
  (`Boards/BodyGuard.cs`). The route locks the row before it hashes, so of two replaces with one
  base, one wins and the other gets 409 `{error, bodyHash}` with the current hash. A missing base
  is 409 too. `body` with `bodyPrepend` or `bodyAppend` is 400. A blank body needs no base.
  `bodyBase` is compared without case. A `bodyBase` that is not 12 hex characters is 400.
- **A key given by hand moves the counter past it.** A plan's task list in PATCH may hold a key
  that is not taken yet. The counter then never gives that number out (DD-016).
- **Only a token's hash is stored.** A token is `pmb_` and 32 random bytes, so SHA-256 is enough:
  it is not a password. A revoked token keeps its row, for `token list`. A user's tokens that are
  not revoked have different names (a unique index with `WHERE revoked_at IS NULL`).
- **A board can be renamed, and its old slug stays an alias (DD-035).** `PATCH /api/boards/{slug}`
  takes `slug`, `name` or both, with a token; any other field is 400 (DD-016). The new slug follows
  the rules of `POST /api/boards`. A new slug moves the old one to `board_aliases`. A slug that
  another board has, as its slug or an alias, is 409. A rename back to one of the board's own
  aliases removes that alias. A new board, or an import, cannot take an alias. Keys, bodies and
  links inside the board do not change.
- **An alias resolves in one place** (`Boards/BoardAliases.cs`), a middleware before routing. A path
  under `/api/boards/<alias>` (in any case) is rewritten to the board's slug, so every read and
  write route acts on the board, and the answer has `X-Pm-Board: <slug>`. Every request under
  `/api/boards/<slug>/` makes this one alias lookup, by primary key. A GET or HEAD of a dashboard
  path `/<alias>/...` is a 302 to `/<slug>/...`, with the path escaped again and the query kept.
  `/api/boards` lists boards only. `pm` prints one hint line on stderr when an answer has the
  header.
- **One advisory lock guards every slug.** No unique index spans `boards.slug` and
  `board_aliases.slug`, so create, rename and import take `pg_advisory_xact_lock` in their
  transaction and check the slug after it. Without it, two writes for one slug both see it free,
  and the loser fails on the unique index with a 500.
- **The export does not resolve aliases and writes none:** 0.x has no aliases. `export --board`
  takes a board's slug, not an alias.
- **Attachments are rows** (DD-018), and a board's own prompt templates are in `boards.config` as
  `templateFiles` (DD-017).

## Triage, questions and derived states (DD-043)

DD-043 keeps a board small through triage, and DD-044 makes the dashboard one overview of it, for
every board or for one. The server holds the facts; triage holds the rules (cli/triage/TRIAGE.md).

- **A capture is not a record.** `captures` is a board's triage heap: an agent's finding in its
  own words, with where it came from. No read of the board's records shows it, and it notifies no
  dashboard event. Its key (`CAP-001`) comes from `id_counters`, as a record's does. Triage
  resolves it once: `outcome` says what it became and `target_key` where it went (a new item, the
  record a comment went on, a task or the plan that got a new task), or `reason` says why it was
  dropped. A check keeps `resolved_at` and `outcome` together.
- **A question is on one record** (any kind but a milestone), with its own key (`Q-001`). It stays
  open until it is answered. The answer also goes on the record as a comment, or as a progress
  note on a task, so the agent that asked reads it with `pm get`. A trigger notifies
  `board_changes` as an update of the record when a question changes. Deleting a record deletes
  its questions.
- **Labels, exploring, the task link and next up are fields** (`records.fields`): `labels` (a
  list of lowercase words), `exploring: true`, `taskId` (the key of a plan task, DD-012's rule
  for references) and `nextUp: {reason, at}`. An item without them reads as in 0.x: an empty list,
  false and null are not stored. So the 0.x read shapes, the export and the import keep working
  with no change for records.
- **States are derived, never stored** (`Boards/States.cs`). An item is `archived` (archived_at),
  `done` (stage done or closed), `active` (linked to an open task of an open plan) or `backlog`. Active
  reads `taskId` first. For data from before the link it also takes an open task whose title,
  description, steps or verification names the item's key, or an open plan in `related`. Exploring
  is the flag, or the exploring stage of older data; a `grill` or `probe` label alone does not make
  an item exploring. An item needs you while a question on it is open, or while it is urgent
  (priority urgent or critical), open, and not a decision or a term.
- **Closed is not open, anywhere (DD-044).** `BoardFacts.IsOpen` is the one rule: an item, design or
  plan is open unless it is archived or its stage is done or closed. A task is open unless its
  status is done. A project is open until its status is completed, so a planned one is open. The
  frontier uses the rule too: 0.x put a closed item on it and let a closed blocker block. So do the
  writes: a closed item cannot be claimed, a new design does not move it to `sdd`, and completing its
  project does not make it done. 0.x did all three.
- **The dashboard shows these facts and has no rules of its own (DD-044).** Reads add them only when
  asked (`?derived=true`), so a plain read keeps the 0.x shape. Every item, design, plan and project
  gets `open`. An item gets `state`, `plan` (the open plan that carries it, below), `exploring`, `needsYou`, `questions` and
  `column`. The state `backlog` is what the cap counts: an urgent or an exploring issue in no plan has
  it too. A change to one record can change
  another's facts, and the event names only the record that changed, so the dashboard reads every
  derived field of the board again after each event (`&fields=id,open,...`).
- **Work stands in one column** (`WorkColumn` in `Boards/States.cs`, derived reads only). An issue has
  `column`, and a plan has `work`: `{TASK-001: {column, blockers}}` for its tasks. The first rule that
  holds wins: `done`; `progress` (a live claim, or its task is in progress); `blocked` (it waits for an
  open item, or for an open task of an open plan); `ready` when triage picked it for next up;
  `exploring`; `ready` for a plan task and for an issue in an open plan; `inbox`. A closed issue has no
  column, and neither has a task that an ended plan left undone. The dashboard's lists, boards and
  overviews all read it, so they give the same count for each state. `task` is the open plan task that
  carries the issue: its `taskId`, or the first open task whose title names it. An issue takes that
  task's status and blockers. `plan` is that task's plan, or an open plan in the issue's `related`: this
  is what makes it `ready`. A task that names the issue only in its description, steps or verification
  does not carry it ("Not this: SB-004 is out of scope"), so the issue keeps its column and gets no
  `plan`. Its state is still `active`, so the expiry spares it and the cap does not count it. `blockers` holds the keys it still waits for. `claimed` is true
  while a claim holds, and `claimUntil` says when it lapses: no event says so, so the dashboard reads
  the facts again at that time.
- **`GET /api/events` is one event stream for every board**, each event with its board's slug. The
  dashboard shows every board, and a browser gives a server about six connections over HTTP/1.1, so a
  stream for each board could use them all. It also says when a board is made or renamed
  (`{board, entity: "board", id: <slug>, action: "create" or "update"}`): `BoardWrites` sends that, as
  the triggers tell of records only. A watcher that falls 256 events behind gets one `resync` in
  their place and loads again.
- **A project has one progress number (DD-044, point 8):** `progress: {done, total, of}` on a
  derived read of `sprints`. It is done over total of the tasks in the project's plans (`of: tasks`).
  An open plan's tasks count in full. A plan that ended (done or closed) counts its done tasks only:
  finished work stays finished, and a task left there was dropped. A project whose plans give no task
  to count has its issues in place of them (`of: issues`), without the closed ones.
- **The backlog** counts items in the backlog state, of a type that expires: decisions and terms
  (types with `sweep: false`) are never backlog work. The cap is 30. The server reports the count
  and how far over it is; triage keeps it.
- **The expiry archives** the backlog items that nobody touched (updatedAt, else createdAt) for
  more than 14 days, and exploring items that nobody touched for more than 60 (Terje, 5 Dec 2026,
  on DD-043). A comment, a patch or a claim touches an item. Items that need you, items in next up
  (triage's pick does not change updatedAt) and items with no time stay. Concerns and gaps expire as issues do: only types with `sweep: false` are exempt. The
  expiry locks each item and checks it again before it archives it. It runs on request
  (`POST items/expire`), not on a schedule.
- **An item's type can change, and the item keeps its key.** PATCH on an item takes `type`, one of
  the board's configured types. DD-043 retires concerns and gaps: `DC-004` becomes an issue and stays
  `DC-004`. A key's prefix says only what the record was when it was made; the counters do not move.
  An item cannot become a design, plan, sprint, task or milestone: those are records of their own.
  A type with `sweep: false` (decision, term) never changes to or from another type: decisions and
  terms never expire and issues do, so a change across that line is a new record.
- **Designs go to the archive** with `POST designs/archive {ids}`, as items do with
  `items/archive`: it sets `archived_at` on live designs and passes over any other key. 0.x had no
  route for it (an archived SDD was a file moved to `data/archive`); the export writes it there.
  A plan whose `sddId` names an archived design reads as if it had none (`context/prompt`, `next-task`).
- **The export leaves out captures and open questions.** A 0.x board folder has no place for
  them, so pm-data (DD-022) holds neither the heap nor a question until it is answered: the answer
  is a comment on its record, and the export has that.

## From 0.x

The importer reads each 0.x data dir with the 0.x store itself (`tools/export-v0.mjs`), so a file
that 0.x skips is skipped the same way. A column holds a field when every kind uses it the same
way. Every other field goes into `fields` with its 0.x name and value, so nothing is lost.

| 0.x | records.kind | Columns | Into `fields` |
|---|---|---|---|
| `items/*.md` | `item` | id, type, title, stage, status, priority, body, sprintId, blockedBy, assignee, assignedAt, createdAt, updatedAt, doneAt | pillar, related, affectedFiles, aliases, and rare ones: section, source, seeds, firstSeen, fixed, frequency, triageAction, triageNote |
| `archive/*.md` (not SDD) | `item` | the same, plus archivedAt | the same |
| `designs/*.md`, `archive/SDD-*.md` | `design` | id, title, stage, status, body, sprintId, createdAt, updatedAt, archivedAt | itemIds, schema, tests |
| `plans/*.json` | `plan` | id, title, stage, sprintId, createdAt, updatedAt | sddId, context |
| a plan's `tasks[]` | `task` | id, title, status, blockedBy; `parent_id` and `position` from the plan | description, steps, verification, passes |
| `sprints/*.json` | `sprint` | id, name as title, status, body, createdAt | problemStatement, completedAt |
| `milestones/*.json` (no route reads them; the export writes them back) | `milestone` | id, title, status | shippedDate, phases |
| `comments[]` | comments, `kind = comment` | id as legacy_id, author, text, createdAt | |
| a task's `progressNotes[]` | comments, `kind = progress` | text, timestamp as created_at | |
| `pm.config.json` | boards.config | stages, entityTypes, commands, knowledgeBase, templates, frontend | |

Not imported: `meta.json` (its counters are replaced by `id_counters`), `port`, `dataDir`,
`autoCommit` and `autoSync` from the config. The `*.tests.json` files next to decisions and designs go
into `fields.tests` of their record, as 0.x merges them when it reads (DD-019).

After an import, each `id_counters` row is one more than the highest number with that prefix in
the board, counting live, archived and skipped records.

### What the importer reports

- **Clashes**: two records with one key. Live records are read before archived ones, and plans in
  file order. If both copies are the same record (same kind, title and body, for example archived
  and then put back), only the first is kept. If they are different records, both are kept: the
  second gets the next free number, and its 0.x key stays in `fields.v0Key`. 0.x resolves a task's
  `blockedBy` among the tasks of its own plan, so in the plan of a renumbered task, the other tasks'
  `blockedBy` follow it to the new key. The report has the
  second copy in full either way. On the boards of 21 Nov 2026 this kept five tasks in
  lifelines-core-loop that had the same key as a task in another plan (TASK-212, TASK-711 to
  TASK-714), and one archived term in healthy-humans-godot (TERM-053, "Barrier").
- **Skipped files**: files that 0.x itself skips (a file whose name does not match its id, or that
  does not parse). Their number still counts for the counter, as in 0.x.
- **Dangling references**: keys in `blocked_by`, `sprint_key`, `related`, `itemIds` or `sddId`
  that match no record. Most of them are older tasks whose `blockedBy` holds a label ("Task 2",
  "Task 3: Add CameraRig ...") in place of a key. They are kept as they are.

### How the write API keeps 0.x's shapes

The write routes port the 0.x handlers line by line, with JavaScript's rules for what is truthy and
what a value prints as (`Boards/Js.cs`). A few 0.x behaviours come from its files, not its code,
and 1.x copies them:

- Items and designs are markdown files in 0.x, and a blank body is not in the file. So a read gives
  no `body` for a blank one, while the answer to the create or patch that set it has `body: ""`, as
  0.x held it in memory. Plans and projects are JSON files and keep `""`.
- A project (sprint) has no `updatedAt`. Completing one closes its open items with `doneAt` but no
  `updatedAt`, and adding items to it leaves their `updatedAt` as it was.
- `context/prompt` takes the records that it builds text from in key order, the order of 0.x's
  sorted file names.

What 1.x does differently on purpose is in DD-016 to DD-020, DD-030 (the body guard), DD-043 (triage
and derived states), DD-044 (closed is not open) and DD-045 (the routes that are gone: `suggest`,
`explore` and `items` of a project, `items/archive/sweep`, `context/review`, a plan's `context`, the
milestones, and the event stream of one board).

### Known differences from 0.x output

- Postgres `jsonb` does not keep the order of keys in `fields`, and a typed column cannot tell a
  missing field from `null`. The 1.x API writes fields in a fixed order. The golden tests in
  PLAN-001 Task 6 compare `--json` output as data, not as text.

## Back to 0.x files (the export)

`PmBoard.Api export` reads the mapping above the other way (DD-022). Each record becomes its V0Json
shape, the same JSON the read API answers, and goes where 0.x keeps it: a live item or design to
`data/items` or `data/designs` as markdown, a plan, project or milestone to its folder as JSON,
an archived record to `data/archive`. A `tests` field goes to its `*.tests.json` sidecar. The
board's config becomes `pm.config.json`, with `dataDir: "data"`, and `templateFiles` becomes a
`templates` folder.

Frontmatter is block-style YAML with every string in JSON quotes. YAML 1.2 reads a JSON-quoted
string as the same string, so no title such as `null`, `yes` or `key: value` changes type. Keys
follow V0Json's order, so the first export of a board can order keys unlike its 0.x files.
