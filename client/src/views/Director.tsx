// The director view (DD-043, TASK-045): pm's home, one page across every board. It helps Terje
// choose his next working session. From the top: the date and a summary line, needs you, projects,
// in progress, next up, exploring, and done (folded). Section titles name what they hold. Search by id or word sits in the top bar and reaches every board, its
// backlog and its archive; the backlog and the archive are no sections of their own.
//
// Rows are TASK-042's rows (RowParts' BoardRecordRow) with the board as a chip. Opening a row goes
// to that record on its board.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon, ListRow, NavRow, SearchInput, StatusDot, Tooltip } from '@terjeballestad/bob';
import { ArrowRight, Layers, ListChecks } from 'lucide-react';
import { api, type BoardSummary, type Item, type Needs, type Plan, type Sprint, type Task } from '../api';
import { NavItem } from '../components/Frame';
import { boardChip, BoardRecordRow, PriorityIcon, RowChip } from '../components/RowParts';
import { isClaimLive } from '../components/status';
import { cx, emptyInline, hoverRow, monoDim, plainButton } from '../classes';
import { displayTitle, isResolvedStage, isTicket, issueGroup, taskProgress, type Board } from '../model';
import { navigate } from '../router';
import { shortTime } from '../time';
import { loadBoard } from '../useBoard';
import { Group, groupMark, hinted, idWidth, list } from './Lists';

interface Loaded {
  summary: BoardSummary;
  board: Board | null;
  needs: Needs | null;
  error?: string;
}

/** Every board, with its needs, loaded in parallel. One failing board does not hide the others. */
function useAllBoards() {
  const [boards, setBoards] = useState<Loaded[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadMs, setLoadMs] = useState<number | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const t0 = performance.now();
    api
      .boards(ctrl.signal)
      .then((list) =>
        Promise.all(
          list.map((summary) =>
            Promise.all([loadBoard(summary.slug, ctrl.signal), api.needs(summary.slug, ctrl.signal)]).then(
              ([board, needs]): Loaded => ({ summary, board, needs }),
              (e: Error): Loaded => ({ summary, board: null, needs: null, error: e.message }),
            ),
          ),
        ),
      )
      .then(
        (loaded) => {
          if (ctrl.signal.aborted) return;
          setBoards(loaded);
          setLoadMs(Math.round(performance.now() - t0));
        },
        (e: Error) => !ctrl.signal.aborted && setError(e.message),
      );
    return () => ctrl.abort();
  }, []);
  return { boards, error, loadMs };
}

/** Each board's archive, fetched once, the first time a search needs it. */
function useArchives(slugs: string[], wanted: boolean) {
  const [archives, setArchives] = useState<Map<string, Item[]> | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (!wanted || started.current || !slugs.length) return;
    started.current = true;
    Promise.all(slugs.map((s) => api.archived(s).then((xs) => [s, xs] as const, () => [s, [] as Item[]] as const))).then((pairs) => setArchives(new Map(pairs)));
  }, [wanted, slugs]);
  return archives;
}

const WEEK = 7 * 24 * 3600 * 1000;
const newest = (a: string | undefined, b: string | undefined) => (b || '').localeCompare(a || '');

/** The board view that shows a record: its detail panel opens over it. */
function hrefFor(slug: string, kind: 'item' | 'plan' | 'design', e: { id: string; type?: string }) {
  const view = kind === 'plan' ? 'plans' : kind === 'design' ? 'documents' : e.type === 'decision' ? 'decisions' : e.type === 'term' ? 'glossary' : 'inbox';
  return `/${slug}/${view}?open=${encodeURIComponent(e.id)}`;
}

/** A row on the director view: a record of one board, opened on that board. */
interface Row {
  key: string;
  board: Board;
  id: string;
  when?: string;
  href: string;
  title?: ReactNode;
  chips?: ReactNode[];
  done?: boolean;
  /** Record chips to leave out: a plan under its project's header has no project chip. */
  without?: string[];
  /** A plan task in progress: a task is no record, so it has a row of its own (TaskRow). */
  task?: { plan: Plan; task: Task };
}

const boardName = (b: Board) => b.config.name || b.slug;

function DirectorRow({ row }: { row: Row }) {
  if (row.task) return <TaskRow row={row} plan={row.task.plan} task={row.task.task} />;
  return (
    <BoardRecordRow
      board={row.board}
      id={row.id}
      title={row.title}
      chips={row.chips}
      after={[boardChip(boardName(row.board))]}
      without={row.without}
      age={shortTime(row.when)}
      done={row.done}
      onClick={() => navigate(row.href)}
    />
  );
}

/** The title, then grey secondary text (a question, triage's reason); the text in full on hover. */
function withSecondary(title: string, text: string) {
  return (
    <Tooltip label={text} delay="rail">
      <span className="pm-row-hint">
        {title}
        <span className="pm-row-reason text-body text-muted">{text}</span>
      </span>
    </Tooltip>
  );
}

const reason = (word: string, tone: 'orange' | 'danger') => (
  <RowChip key="reason" kind="reason" rank={1} tone={tone}>
    {word}
  </RowChip>
);

// ---------- Plans and tasks ----------

/** "Task 4: the director view" is "the director view": the id already says which task. */
const shortTask = (t: Task) => (t.title || t.id).replace(/^Task\s+\d+\s*:\s*/i, '');

const newestNote = (t: Task) => (t.progressNotes || []).filter((n) => n.timestamp).sort((a, b) => newest(a.timestamp, b.timestamp))[0];

/** When a plan last moved: its newest progress note or comment, or else its last change. */
function lastMove(p: Plan): string | undefined {
  const times = [...(p.comments || []).map((c) => c.createdAt), ...(p.tasks || []).flatMap((t) => (t.progressNotes || []).map((n) => n.timestamp))].filter((x): x is string => !!x);
  return times.sort(newest)[0] ?? p.updatedAt;
}

/** The plan's next task: its id and short title. Who is on it is the In progress section's. */
function nextTaskChip(t: Task) {
  return (
    <Tooltip key={`next:${t.id}`} label="Next task" delay="rail">
      <span className="pm-chip-slot inline-flex min-w-0">
        <RowChip kind="next" rank={1} icon={ArrowRight}>
          <span className="font-mono">{t.id}</span> {shortTask(t)}
        </RowChip>
      </span>
    </Tooltip>
  );
}

function planRow(b: Board, p: Plan): Row {
  const next = (p.tasks || []).find((t) => t.status !== 'done');
  return { key: `${b.slug}:${p.id}`, board: b, id: p.id, when: lastMove(p), href: hrefFor(b.slug, 'plan', p), chips: next ? [nextTaskChip(next)] : [] };
}

/** A plan task in progress: the live shape, its id and title, its plan, and its newest note's age. */
function TaskRow({ row, plan, task }: { row: Row; plan: Plan; task: Task }) {
  const note = newestNote(task);
  return (
    <ListRow
      status={<PriorityIcon priority={null} />}
      id={
        <span className="pm-row-idstatus">
          <span className="pm-row-key">{task.id}</span>
          <StatusDot shape="live" label="In progress" className="pm-status" />
        </span>
      }
      title={hinted(shortTask(task), note ? `Last note: ${note.text}` : '')}
      meta={
        <span className="pm-row-chips">
          <RowChip kind="plan" rank={1} icon={ListChecks} iconLabel="In plan" mono>
            {plan.id}
          </RowChip>
          {boardChip(boardName(row.board))}
        </span>
      }
      age={shortTime(row.when)}
      onClick={() => navigate(row.href)}
    />
  );
}

/** A project with open plans, or the open plans of no project (sprint null). */
interface ProjectGroup {
  key: string;
  board: Board;
  sprint: Sprint | null;
  plans: Row[];
  done: number;
  total: number;
  when?: string;
}

/** The newest `cap` rows, then a quiet "N more" row that shows the rest in place. */
function Capped({ rows, cap = 5 }: { rows: Row[]; cap?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, cap);
  return (
    <>
      {shown.map((r) => (
        <DirectorRow key={r.key} row={r} />
      ))}
      {!all && rows.length > cap && (
        <button type="button" className={cx(plainButton, hoverRow, 'pm-more-row flex min-h-(--row-h) w-full items-center text-body text-muted hover:text-primary')} onClick={() => setAll(true)}>
          {`${rows.length - cap} more`}
        </button>
      )}
    </>
  );
}

// ---------- Search ----------

/** Every word must be in the id, the title or a label. */
function matches(e: { id: string; title?: string; labels?: string[] }, words: string[]) {
  const hay = [e.id, e.title || '', ...(e.labels || [])].join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

function searchRows(boards: Board[], archives: Map<string, Item[]> | null, q: string) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const open: Row[] = [];
  const done: Row[] = [];
  const archived: Row[] = [];
  for (const b of boards) {
    for (const i of b.items) {
      if (!matches(i, words)) continue;
      const resolved = isResolvedStage(i.stage);
      (resolved ? done : open).push({ key: `${b.slug}:${i.id}`, board: b, id: i.id, when: (resolved && i.doneAt) || i.updatedAt || i.createdAt, href: hrefFor(b.slug, 'item', i), done: resolved });
    }
    for (const p of b.plans) {
      if (!matches(p, words)) continue;
      const resolved = isResolvedStage(p.stage);
      (resolved ? done : open).push({ key: `${b.slug}:${p.id}`, board: b, id: p.id, when: p.updatedAt, href: hrefFor(b.slug, 'plan', p), done: resolved });
    }
    for (const d of b.designs) {
      if (!matches(d, words)) continue;
      const resolved = d.stage === 'done';
      (resolved ? done : open).push({ key: `${b.slug}:${d.id}`, board: b, id: d.id, when: d.updatedAt, href: hrefFor(b.slug, 'design', d), done: resolved });
    }
    // An archived record is on no board list: its row reads it from the board's archive, so it
    // keeps its status and chips, and the board's archive shows it, not the panel.
    const archive = archives?.get(b.slug) ?? [];
    const inArchive: Board = { ...b, items: archive };
    for (const a of archive) {
      if (!matches(a, words)) continue;
      archived.push({ key: `${b.slug}:${a.id}:archived`, board: inArchive, id: a.id, when: a.archivedAt || a.updatedAt, href: `/${b.slug}/archive`, done: true });
    }
  }
  const sort = (rows: Row[]) => rows.sort((x, y) => newest(x.when, y.when));
  return { open: sort(open), done: sort(done), archived: sort(archived) };
}

// ---------- The page ----------

const SEARCH_ID = 'pm-director-search';

export function DirectorView() {
  const { boards, error, loadMs } = useAllBoards();
  const [q, setQ] = useState('');
  const ready = useMemo(() => (boards ?? []).filter((x): x is Loaded & { board: Board; needs: Needs } => !!x.board && !!x.needs), [boards]);
  const archives = useArchives(
    useMemo(() => ready.map((x) => x.board.slug), [ready]),
    q.trim().length > 0,
  );

  useEffect(() => {
    document.title = 'pm';
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        document.getElementById(SEARCH_ID)?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const sections = useMemo(() => {
    const now = Date.now();
    // "Since yesterday" starts at midnight before yesterday, local time.
    const since = new Date();
    since.setDate(since.getDate() - 1);
    since.setHours(0, 0, 0, 0);
    const needs: Row[] = [];
    const projects: ProjectGroup[] = [];
    const inProgress: Row[] = [];
    const nextUp: Row[] = [];
    const exploring: Row[] = [];
    const doneDay: Row[] = [];
    const doneWeek: Row[] = [];
    let tasksFinished = 0;
    let itemsDone = 0;
    for (const { board: b, needs: n } of ready) {
      const item = (id: string) => b.items.find((i) => i.id === id);
      // Needs you holds what the board says waits on Terje: pm ask questions and urgent items.
      // Later, triage curates this list; today it is every question and urgent item, newest first.
      for (const qn of n.questions) {
        needs.push({
          key: `${b.slug}:${qn.id}`,
          board: b,
          id: qn.on,
          when: qn.createdAt,
          href: `/${b.slug}/inbox?open=${encodeURIComponent(qn.on)}`,
          title: withSecondary(qn.onTitle ?? qn.on, qn.text),
          chips: [reason('Question', 'orange')],
        });
      }
      for (const u of n.urgent) {
        const i = item(u.id);
        needs.push({ key: `${b.slug}:${u.id}`, board: b, id: u.id, when: i?.createdAt ?? u.updatedAt, href: hrefFor(b.slug, 'item', i ?? u), chips: [reason('Urgent', 'danger')] });
      }
      // Projects: each open project with an open plan, then the open plans of no open project.
      const open = b.plans.filter((p) => !isResolvedStage(p.stage));
      const bySprint = new Map<string, Plan[]>();
      for (const p of open) {
        const s = p.sprintId ? b.sprints.find((x) => x.id === p.sprintId) : null;
        const key = s && s.status !== 'completed' ? s.id : '';
        bySprint.set(key, [...(bySprint.get(key) ?? []), p]);
      }
      for (const [sid, ps] of bySprint) {
        // Under its project's header, a plan row needs no project chip.
        const rows = ps.map((p) => ({ ...planRow(b, p), without: sid ? ['project'] : undefined })).sort((x, y) => newest(x.when, y.when));
        const prog = ps.map(taskProgress).reduce((a, x) => ({ done: a.done + x.done, total: a.total + x.total }), { done: 0, total: 0 });
        projects.push({ key: `${b.slug}:${sid || 'none'}`, board: b, sprint: sid ? b.sprints.find((x) => x.id === sid)! : null, plans: rows, ...prog, when: rows[0]?.when });
      }
      // In progress: live claims, and the tasks of open plans that are in progress.
      for (const i of b.items) {
        if (!isResolvedStage(i.stage) && isClaimLive(i, b.config.claimTtlHours))
          inProgress.push({ key: `${b.slug}:${i.id}:claim`, board: b, id: i.id, when: i.assignedAt ?? undefined, href: hrefFor(b.slug, 'item', i) });
      }
      for (const p of open) {
        for (const t of p.tasks || []) {
          if (t.status === 'in_progress') inProgress.push({ key: `${b.slug}:${p.id}:${t.id}`, board: b, id: t.id, when: newestNote(t)?.timestamp ?? p.updatedAt, href: hrefFor(b.slug, 'plan', p), task: { plan: p, task: t } });
        }
      }
      for (const x of n.nextUp) {
        const i = item(x.id);
        // Triage's reason is secondary text after the title, and in full on hover.
        nextUp.push({ key: `${b.slug}:${x.id}`, board: b, id: x.id, when: i?.createdAt, href: hrefFor(b.slug, 'item', i ?? x), title: x.reason ? withSecondary(i ? displayTitle(i) : x.title, x.reason) : undefined });
      }
      const urgent = new Set(n.urgent.map((u) => u.id));
      for (const i of b.items) {
        if (!isTicket(i, b.config) || isResolvedStage(i.stage) || urgent.has(i.id)) continue;
        if (issueGroup(b, i) === 'exploring') exploring.push({ key: `${b.slug}:${i.id}`, board: b, id: i.id, when: i.createdAt, href: hrefFor(b.slug, 'item', i) });
      }
      // Done: items by doneAt, and plans done (not closed) by their last change, as a plan keeps no
      // date for its close. A closed record was not done: the DD-043 migration closed old plans.
      const done = (when: string, row: Row) => {
        const t = Date.parse(when);
        if (t >= since.getTime()) doneDay.push(row);
        if (now - t < WEEK) doneWeek.push(row);
      };
      for (const i of b.items) if (i.stage === 'done' && i.doneAt && Date.parse(i.doneAt) >= since.getTime()) itemsDone++;
      for (const i of b.items) if (i.stage === 'done' && i.doneAt) done(i.doneAt, { key: `${b.slug}:${i.id}`, board: b, id: i.id, when: i.doneAt, href: hrefFor(b.slug, 'item', i), done: true });
      for (const p of b.plans) if (p.stage === 'done' && p.updatedAt) done(p.updatedAt, { key: `${b.slug}:${p.id}`, board: b, id: p.id, when: p.updatedAt, href: hrefFor(b.slug, 'plan', p), done: true });
      // A task keeps no date for its finish: its newest progress note stands in.
      for (const p of b.plans) for (const t of p.tasks || []) if (t.status === 'done' && (newestNote(t)?.timestamp ?? '') >= since.toISOString()) tasksFinished++;
    }
    const sort = (rows: Row[]) => rows.sort((x, y) => newest(x.when, y.when));
    // Done since yesterday, or this week when nothing is done since yesterday.
    const today = doneDay.length > 0;
    return {
      needs: sort(needs),
      projects: projects.sort((x, y) => (x.sprint ? 0 : 1) - (y.sprint ? 0 : 1) || newest(x.when, y.when)),
      inProgress: sort(inProgress),
      nextUp,
      exploring: sort(exploring),
      done: sort(today ? doneDay : doneWeek),
      doneTitle: today ? 'Done since yesterday' : 'Done this week',
      itemsDone,
      tasksFinished,
    };
  }, [ready]);

  const query = q.trim();
  const found = useMemo(() => (query ? searchRows(ready.map((x) => x.board), archives, query) : null), [query, ready, archives]);
  const all = found
    ? [...found.open, ...found.done, ...found.archived]
    : [...sections.needs, ...sections.projects.flatMap((p) => p.plans), ...sections.inProgress, ...sections.nextUp, ...sections.exploring, ...sections.done];

  const rows = (rs: Row[]) => rs.map((r) => <DirectorRow key={r.key} row={r} />);
  const line = (text: string) => <div className={emptyInline}>{text}</div>;
  const date = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });

  return (
    <div className="pm-app surface-app" data-load-ms={loadMs ?? undefined}>
      <BoardsSidebar boards={boards} />
      <main tabIndex={-1} className="pm-panel surface-panel outline-none my-(--panel-inset) mr-(--panel-inset) flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-(--bg-card)">
        <header className="pm-topbar flex h-(--topbar-h) shrink-0 items-center gap-3 border-b border-(--bg-card) px-4">
          <span className="pm-date truncate text-heading">{date}</span>
          <div className="ml-auto flex items-center gap-2.5">
            {/* The shortcut shows on hover only (SB-041). */}
            <Tooltip label="Search every board, its backlog and archive" keys={['⌘', 'K']} placement="bottom" delay="rail">
              <span className="pm-director-search inline-flex">
                <SearchInput id={SEARCH_ID} placeholder="Search by id or word…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} className="w-80" />
              </span>
            </Tooltip>
          </div>
        </header>
        <div className="pm-content flex-1 overflow-auto px-4 pt-4.5 pb-10">
          {error && <div className="p-10 text-danger">Could not load the boards: {error}</div>}
          {!boards && !error && line('Loading every board…')}
          {boards?.filter((x) => x.error).map((x) => <div key={x.summary.slug} className="px-1 py-2 text-body text-danger">{`Could not load ${x.summary.name}: ${x.error}`}</div>)}
          {boards && !found && <p className="pm-summary mb-4 px-1 text-base text-secondary">{summaryLine(sections)}</p>}
          {boards && (
            <div className={cx(list, 'pm-director')} style={idWidth(all.map((r) => r.id))}>
              {found ? (
                <>
                  <Group name="Open" count={found.open.length} mark={groupMark('ring', 0.5)} empty={line('No open record matches.')}>
                    {rows(found.open)}
                  </Group>
                  <Group name="Done" count={found.done.length} mark={groupMark('done')}>
                    {rows(found.done)}
                  </Group>
                  <Group name="Archive" count={found.archived.length} mark={groupMark('dashed')} empty={archives ? undefined : line('Searching the archive…')}>
                    {rows(found.archived)}
                  </Group>
                </>
              ) : (
                <>
                  <Group name="Needs you" count={sections.needs.length} mark={<StatusDot state="solid" color="var(--text-orange)" size={7} square className="pm-group-mark" />} empty={line('Nothing needs you.')}>
                    <Capped rows={sections.needs} />
                  </Group>
                  <Group name="Projects" count={sections.projects.length} mark={groupMark('ring', 0.5)} empty={line('No project has an open plan.')}>
                    {sections.projects.map((g) => (
                      <Group
                        key={g.key}
                        className="pm-subgroup"
                        id={g.sprint?.id}
                        name={g.sprint ? g.sprint.name || g.sprint.id : 'No project'}
                        count={g.plans.length}
                        hideCount
                        mark={<StatusDot shape="ring" progress={g.total ? g.done / g.total : 0} label={`${g.done} of ${g.total} tasks done`} className="pm-group-mark" />}
                        extra={
                          <>
                            <span className={monoDim}>{`${g.done}/${g.total}`}</span>
                            {boardChip(boardName(g.board))}
                          </>
                        }
                      >
                        {rows(g.plans)}
                      </Group>
                    ))}
                  </Group>
                  <Group name="In progress" count={sections.inProgress.length} mark={<StatusDot shape="live" className="pm-group-mark" />} empty={line('Nothing in progress.')}>
                    {rows(sections.inProgress)}
                  </Group>
                  <Group name="Next up" count={sections.nextUp.length} mark={<Icon icon={ArrowRight} className="pm-group-mark text-muted" />} empty={line('Nothing is next up.')}>
                    {rows(sections.nextUp)}
                  </Group>
                  <Group name="Exploring" count={sections.exploring.length} mark={groupMark('ring', 0)} empty={line('Nothing to explore.')}>
                    <Capped rows={sections.exploring} />
                  </Group>
                  <Group name={sections.doneTitle} count={sections.done.length} mark={groupMark('done')} defaultOpen={false} empty={line('Nothing done this week.')}>
                    {rows(sections.done)}
                  </Group>
                </>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One line from real counts: what needs Terje, what is next, what got done. */
function summaryLine(s: { needs: Row[]; nextUp: Row[]; inProgress: Row[]; tasksFinished: number; itemsDone: number }) {
  const parts = [
    s.needs.length ? `${count(s.needs.length, 'needs', 'need')} you.` : 'Nothing needs you.',
    s.nextUp.length ? `${s.nextUp.length} ${s.nextUp.length === 1 ? 'is' : 'are'} next up.` : '',
    s.inProgress.length ? `${s.inProgress.length} ${s.inProgress.length === 1 ? 'is' : 'are'} in progress.` : '',
  ];
  const done = [s.tasksFinished ? count(s.tasksFinished, 'task', 'tasks') : '', s.itemsDone ? count(s.itemsDone, 'item', 'items') : ''].filter(Boolean);
  if (done.length) parts.push(`${done.join(' and ')} done since yesterday.`);
  return parts.filter(Boolean).join(' ');
}

/** The sidebar on pm's home: the boards, each a row that opens it, with its backlog against the cap
 *  and the captures that wait for triage. */
function BoardsSidebar({ boards }: { boards: Loaded[] | null }) {
  return (
    <aside className="pm-sidebar flex flex-col gap-0.5 overflow-y-auto px-2.5 py-3.5">
      <div className="flex items-center gap-2.25 px-1.5 pt-0.5 pb-2.5">
        <span className="size-4.5 shrink-0 rounded-chip bg-linear-135/srgb from-indigo-9 to-purple-9" />
        <span className="truncate text-heading">pm</span>
      </div>
      <nav className="pm-boards flex flex-col gap-px">
        {boards?.map(({ summary, needs }) => {
          const hint = needs ? `Backlog ${needs.backlog.count} of ${needs.backlog.cap}. ${needs.heap === 1 ? '1 capture waits' : `${needs.heap} captures wait`} for triage.` : null;
          return (
            <NavItem key={summary.slug} hint={hint}>
              <NavRow
                icon={Layers}
                label={
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{summary.name}</span>
                    {needs && <span className={cx(needs.backlog.over > 0 ? 'font-mono text-tiny text-orange' : monoDim, 'shrink-0')}>{`${needs.backlog.count}/${needs.backlog.cap}`}</span>}
                  </span>
                }
                count={needs?.heap || null}
                onClick={() => navigate(`/${summary.slug}/tickets`)}
              />
            </NavItem>
          );
        })}
      </nav>
    </aside>
  );
}
