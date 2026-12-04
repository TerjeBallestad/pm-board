import { useEffect, useState } from 'react';
import { Card, ListRow, StatusDot, Tooltip } from '@terjeballestad/bob';
import { api, type Design, type Item, type Plan } from '../api';
import { useBoardCtx } from '../BoardContext';
import { Markdown } from '../components/Markdown';
import { itemKind } from '../components/kinds';
import { recordStatus, stageStatus, StatusMark } from '../components/status';
import { TicketCard } from '../components/TicketCard';
import { actorChip, chipsMeta, findRecord, GroupHeader, idWithStatus, PriorityIcon, reasonChip, recordChips, rowPriority, rowTitle } from '../components/RowParts';
import { signpostHint } from '@shared/glossary.js';
import {
  byId,
  collectActivity,
  collectNeedsYou,
  decisionGroups,
  displayTitle,
  isTicket,
  issueGroup,
  ISSUE_GROUPS,
  type IssueGroup,
  matchesSearch,
  nonFrontierTypes,
  taskProgress,
  ticketKind,
  unresolvedBlockers,
  type Board,
} from '../model';
import { age, cx, ddHead, ddId, empty, emptyInline, featured, featuredTitle, hoverRow, monoDim, plainButton, chip } from '../classes';
import { shortTime } from '../time';

// DD-039: lists and kanbans use the full panel width. pm-rows is the container the row chips
// measure, to drop the lower ones on a narrow list (app.css).
const list = 'pm-rows flex flex-col';
const groupLabel = 'mt-5.5 mb-2 text-label text-muted';
/**
 * A group of rows under Linear's header band (Terje, 4 Dec): its mark, name and count. The header
 * folds the group. An empty group does not show, unless `empty` says what to show instead.
 */
function Group({ name, count, mark, empty, className, children }: { name: string; count: number; mark?: React.ReactNode; empty?: React.ReactNode; className?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  if (!count && !empty) return null;
  return (
    <section className={cx('pm-group-section', className)}>
      <GroupHeader name={name} count={count} mark={mark} open={open} onToggle={() => setOpen(!open)} />
      {open && (count ? children : empty)}
    </section>
  );
}
const groupMark = (shape: 'ring' | 'dashed' | 'done', progress?: number) => <StatusDot shape={shape} progress={progress} className="pm-group-mark" />;

/** The id slot's width: the list's longest id, so the status shapes after the ids line up. */
const idWidth = (ids: string[]) => ({ '--pm-id-ch': `${Math.max(6, ...ids.map((i) => i.length))}ch` }) as React.CSSProperties;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * TASK-042 (DD-043): a row shows its priority, id, status, title, chips and age; the tooltip holds
 * only what no chip shows (Activity's event text). The tooltip sits on the title text, not
 * on the row: on a full-width row it would show far from the pointer, and ListRow takes no ref. It
 * waits the rail delay, 1s: the pointer passes over many rows on its way. The row is the control,
 * so a keyboard reads the rest in the panel.
 */
function hinted(title: string, hint: string) {
  // Always the same elements, so a row does not remount when its first hint arrives.
  return (
    <Tooltip label={hint} delay="rail" open={hint ? undefined : false}>
      <span className="pm-row-hint">{title}</span>
    </Tooltip>
  );
}

/** A record's row: priority, id and status, title, the chips its data gives, and the age. */
function RecordRow({ id, age, done, selected, title, chips, onClick }: { id: string; age?: string; done?: boolean; selected?: boolean; title?: React.ReactNode; chips?: React.ReactNode[]; onClick: () => void }) {
  const { board } = useBoardCtx();
  const rec = findRecord(board, id);
  return (
    <ListRow
      status={rowPriority(rec)}
      id={idWithStatus(board, id)}
      title={title ?? (rec ? rowTitle(rec.e) : id)}
      meta={chipsMeta([...(chips ?? []), ...recordChips(board, rec)])}
      age={age}
      done={done}
      selected={selected}
      onClick={onClick}
    />
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className={empty}>{children}</div>;
}

type Card = { type: 'item'; e: Item } | { type: 'design'; e: Design } | { type: 'plan'; e: Plan };

/** Which kanban column a record sits in, as 0.x's renderBoard decides it. */
function columnCards(b: Board, stage: string): Card[] {
  const out: Card[] = [];
  const items = (pred: (i: Item) => boolean) => b.items.filter(pred).forEach((e) => out.push({ type: 'item', e }));
  if (stage === 'done') {
    items((i) => i.stage === 'done' || i.stage === 'closed');
    b.designs.filter((d) => d.stage === 'done').forEach((e) => out.push({ type: 'design', e }));
    b.plans.filter((p) => p.stage === 'done').forEach((e) => out.push({ type: 'plan', e }));
  } else if (stage === 'sdd') {
    items((i) => i.stage === 'sdd');
    b.designs.filter((d) => d.stage !== 'done').forEach((e) => out.push({ type: 'design', e }));
  } else if (stage === 'planned') {
    items((i) => i.stage === 'planned');
    b.plans.filter((p) => p.stage !== 'done').forEach((e) => out.push({ type: 'plan', e }));
  } else {
    items((i) => i.stage === stage);
  }
  return out;
}

export function CardFor({ card, done }: { card: Card; done?: boolean }) {
  const { board, open } = useBoardCtx();
  const comments = (card.e.comments || []).length;
  const commentNote = comments ? plural(comments, 'comment') : null;
  if (card.type === 'item') {
    const item = card.e;
    const blockers = unresolvedBlockers(item, byId(board.items));
    return (
      <TicketCard
        id={item.id}
        kind={itemKind(item)}
        label={ticketKind(item)}
        title={displayTitle(item)}
        age={shortTime(item.updatedAt || item.createdAt)}
        priority={item.priority}
        blocked={blockers.length ? blockers.join(' · ') : null}
        note={commentNote}
        done={done}
        onClick={() => open(item.id)}
      />
    );
  }
  if (card.type === 'design') {
    const d = card.e;
    const linked = (d.linkedItems || d.itemIds || []).length;
    return (
      <TicketCard
        id={d.id}
        kind="design"
        label="map"
        title={displayTitle(d)}
        age={shortTime(d.updatedAt || d.createdAt)}
        note={[commentNote, linked ? `${linked} linked` : null].filter(Boolean).join(' · ') || null}
        done={done}
        onClick={() => open(d.id)}
      />
    );
  }
  const p = card.e;
  const prog = taskProgress(p);
  return (
    <TicketCard
      id={p.id}
      kind="plan"
      label="plan"
      title={displayTitle(p)}
      age={shortTime(p.updatedAt || p.createdAt)}
      note={commentNote}
      progress={prog.total ? prog : undefined}
      done={done}
      onClick={() => open(p.id)}
    />
  );
}

/** The stage kanban. With a project, only that project's records (and unassigned inbox tickets). */
export function TicketsView({ projectId }: { projectId?: string }) {
  const { board, search, kinds } = useBoardCtx();
  const offBoard = nonFrontierTypes(board.config);
  const stages = board.config.stages?.length ? board.config.stages : ['inbox', 'exploring', 'sdd', 'planned', 'done'];
  return (
    // DD-039: kanban columns 272px with a 12px gap; the kanban scrolls sideways past the panel.
    <div className="pm-kanban grid min-h-full auto-cols-(--column-w) grid-flow-col gap-(--column-gap)">
      {stages.map((stage) => {
        let cards = columnCards(board, stage).filter((c) => c.type !== 'item' || (c.e.type !== 'decision' && !offBoard.has(c.e.type)));
        if (projectId) cards = cards.filter((c) => c.e.sprintId === projectId || (stage === 'inbox' && !c.e.sprintId));
        cards = cards
          .filter((c) => matchesSearch(c.e, search))
          .filter((c) => c.type !== 'item' || kinds.size === 0 || kinds.has(ticketKind(c.e) ?? ''))
          .sort((a, b) => (b.e.createdAt || '').localeCompare(a.e.createdAt || ''));
        // DD-042: the column head shows its stage's shape, as the rows do. The title names it.
        const head = stageStatus(stage, stages);
        return (
          <section key={stage} className="pm-column flex min-w-0 flex-col">
            <div className="flex items-center gap-2 px-1 pt-1 pb-2.5">
              <StatusDot shape={head.shape} progress={head.progress} className="pm-column-status" />
              <span className="pm-column-title text-heading">{stage.charAt(0).toUpperCase() + stage.slice(1)}</span>
              <span className={monoDim}>{cards.length}</span>
            </div>
            <div className="flex flex-col gap-2">
              {cards.map((c) => (
                <CardFor key={`${c.type}:${c.e.id}`} card={c} done={stage === 'done'} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

const GROUP_NAME: Record<IssueGroup, string> = { urgent: 'Urgent', active: 'Active', exploring: 'Exploring', backlog: 'Backlog' };
const GROUP_MARK: Record<IssueGroup, React.ReactNode> = {
  urgent: <PriorityIcon priority="urgent" decorative />,
  active: groupMark('ring', 0.5),
  exploring: groupMark('ring', 0),
  backlog: groupMark('dashed'),
};

export function InboxView() {
  const { board, search, kinds, open, openId } = useBoardCtx();
  const items = board.items
    .filter((i) => isTicket(i, board.config) && i.stage === 'inbox')
    .filter((i) => matchesSearch(i, search))
    .filter((i) => kinds.size === 0 || kinds.has(ticketKind(i) ?? ''))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  if (!items.length) return <Empty>Inbox zero.</Empty>;
  // Terje, 4 Dec: DD-043's groups, as Linear's, newest first inside each. Empty groups go.
  const groups = new Map<IssueGroup, Item[]>(ISSUE_GROUPS.map((g) => [g, []]));
  for (const t of items) groups.get(issueGroup(board, t))!.push(t);
  return (
    <div className={list} style={idWidth(items.map((t) => t.id))}>
      {ISSUE_GROUPS.map((g) => (
        <Group key={g} name={GROUP_NAME[g]} count={groups.get(g)!.length} mark={GROUP_MARK[g]}>
          {groups.get(g)!.map((t) => (
            <RecordRow key={t.id} id={t.id} age={shortTime(t.createdAt)} selected={openId === t.id} onClick={() => open(t.id)} />
          ))}
        </Group>
      ))}
    </div>
  );
}

export function DocumentsView() {
  const { board, search, open, openId } = useBoardCtx();
  const designs = board.designs.filter((d) => matchesSearch(d, search)).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const row = (d: Design) => <RecordRow key={d.id} id={d.id} age={shortTime(d.updatedAt)} done={d.stage === 'done'} selected={openId === d.id} onClick={() => open(d.id)} />;
  // DD-039: done items sit in their own group below the open ones.
  const active = designs.filter((d) => d.stage !== 'done');
  const done = designs.filter((d) => d.stage === 'done');
  return (
    <div className={list} style={idWidth(designs.map((d) => d.id))}>
      <Group name="Maps & designs" count={active.length} mark={groupMark('ring', 1 / 3)} empty={<div className={emptyInline}>{designs.length ? 'Nothing open.' : 'No design documents.'}</div>}>
        {active.map(row)}
      </Group>
      <Group name="Done" count={done.length} mark={groupMark('done')}>
        {done.map(row)}
      </Group>
    </div>
  );
}

export function PlansView() {
  const { board, search, open, openId } = useBoardCtx();
  const plans = board.plans.filter((p) => matchesSearch(p, search));
  if (!plans.length) return <Empty>No plans.</Empty>;
  const sorted = (xs: Plan[]) => [...xs].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const row = (p: Plan) => <RecordRow key={p.id} id={p.id} age={shortTime(p.updatedAt)} done={p.stage === 'done'} selected={openId === p.id} onClick={() => open(p.id)} />;
  const active = plans.filter((p) => p.stage !== 'done');
  const done = plans.filter((p) => p.stage === 'done');
  return (
    <div className={list} style={idWidth(plans.map((p) => p.id))}>
      <Group name="In flight" count={active.length} mark={groupMark('ring', 0.5)} empty={<div className={emptyInline}>Nothing executing.</div>}>
        {sorted(active).map(row)}
      </Group>
      <Group name="Done" count={done.length} mark={groupMark('done')}>
        {sorted(done).map(row)}
      </Group>
    </div>
  );
}

export function DecisionsView() {
  const { board, search, open, openId } = useBoardCtx();
  const q = search.toLowerCase();
  const decisions = board.items
    .filter((i) => i.type === 'decision')
    .filter((d) => !q || [d.title, d.id, d.body].some((s) => (s || '').toLowerCase().includes(q)))
    .sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
  if (!decisions.length) return <Empty>No decisions found.</Empty>;
  const groups = decisionGroups(decisions);
  const newest = groups.thisWeek[0];
  // DD-041: the open decision's row takes Bob's selected row tint, as a ListRow does.
  const row = (d: Item, faded: boolean) => (
    <button
      key={d.id}
      className={cx(plainButton, hoverRow, 'flex min-h-(--row-h) w-full items-center gap-3 px-3', faded && 'opacity-72', openId === d.id && 'list-row-selected')}
      aria-current={openId === d.id || undefined}
      onClick={() => open(d.id)}
    >
      <span className={ddId}>{d.id}</span>
      <span className="flex-1 text-base text-secondary">{displayTitle(d)}</span>
      <span className={age}>{shortTime(d.updatedAt || d.createdAt)}</span>
    </button>
  );
  return (
    <div>
      {groups.thisWeek.length > 0 && <div className={groupLabel}>This week</div>}
      {groups.thisWeek.map((d) =>
        d === newest ? (
          <Card key={d.id} className={featured} selected={openId === d.id} onClick={() => open(d.id)}>
            <div className={ddHead}>
              <span className={ddId}>{d.id}</span>
              <span className={featuredTitle}>{displayTitle(d)}</span>
              <span className={age}>{shortTime(d.updatedAt || d.createdAt)}</span>
            </div>
            {d.body && <Markdown text={d.body.split('\n\n').slice(0, 2).join('\n\n')} />}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(d.related || []).map((r) => (
                <button key={r} className={chip} onClick={(e) => (e.stopPropagation(), open(r))}>
                  {r}
                </button>
              ))}
              {(d.comments || []).length > 0 && <span className={chip}>{plural((d.comments || []).length, 'refinement')} in thread</span>}
            </div>
          </Card>
        ) : (
          row(d, false)
        ),
      )}
      {groups.lastWeek.length > 0 && <div className={groupLabel}>Last week</div>}
      {groups.lastWeek.map((d) => row(d, false))}
      {groups.older.map(([month, ds]) => (
        <div key={month}>
          <div className={cx(groupLabel, 'opacity-72')}>{month}</div>
          {ds.map((d) => row(d, true))}
        </div>
      ))}
    </div>
  );
}

export function GlossaryView() {
  const { board, search, open, openId, terms } = useBoardCtx();
  const q = search.toLowerCase();
  const list = board.items
    .filter((i) => i.type === 'term')
    .filter((t) => !q || [t.title, t.id, t.body, ...(t.aliases || [])].join(' ').toLowerCase().includes(q))
    .sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  if (!list.length) {
    return search ? (
      <Empty>No terms match.</Empty>
    ) : (
      <Empty>
        No terms yet — one word, one meaning.
        <br />
        <code>pm create term "the-word" --body "One sentence."</code>
      </Empty>
    );
  }
  const titleById = new Map(board.items.map((i) => [i.id, i.title || i.id]));
  return (
    <div>
      {list.map((t) => {
        const signpost = terms?.terms.get(t.id)?.kind === 'signpost';
        return (
          <Card key={t.id} className={featured} selected={openId === t.id} onClick={() => open(t.id)}>
            <div className={ddHead}>
              <span className={ddId}>{t.id}</span>
              <span className={featuredTitle}>{t.title}</span>
              {(t.aliases || []).length > 0 && <span className={chip}>also: {(t.aliases || []).join(', ')}</span>}
            </div>
            {signpost ? (
              <span className="text-base text-yellow">{signpostHint((t.related || []).map((r) => titleById.get(r) || r))}</span>
            ) : t.body ? (
              <Markdown text={t.body} />
            ) : (
              // BOB GAP: Bob has no italic style. `italic` is the one type class here next to a style.
              <span className="text-base text-muted italic">No definition yet</span>
            )}
          </Card>
        );
      })}
    </div>
  );
}

export function ArchiveView() {
  const { board, search } = useBoardCtx();
  const [archived, setArchived] = useState<Item[] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    api.archived(board.slug, ctrl.signal).then(setArchived, () => setArchived([]));
    return () => ctrl.abort();
  }, [board.slug, board.items]);
  if (archived === null) return <Empty>Loading archive…</Empty>;
  const rows = archived.filter((a) => matchesSearch(a, search)).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  if (!rows.length) return <Empty>Archive is empty.</Empty>;
  return (
    <div className={list}>
      {rows.map((t) => {
        return (
          <div key={t.id}>
            <ListRow status={<StatusMark status={stageStatus(t.stage || 'done', board.config.stages)} />} id={t.id} title={displayTitle(t)} age={shortTime(t.updatedAt)} done onClick={() => setExpanded(expanded === t.id ? null : t.id)} />
            {expanded === t.id && (
              <div className="pt-1.5 pr-3 pb-3.5 pl-15">
                <Markdown text={t.body || '(no description)'} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The first line of what the event said ("First note"), when it is not the title. Who did it is
 *  the row's actor chip. */
function activityText(ev: { verb: string; text: string }) {
  if (ev.verb === 'resolved' || !ev.text) return '';
  return ev.text.length > 80 ? `${ev.text.slice(0, 79)}…` : ev.text;
}

/**
 * What the 1.x rail held (DD-039 has no rail that stays open): what needs you, then the activity.
 *
 * SB-041 (Terje, 2 Dec: "I have to read so much to get a sense of what's going on"): both lists
 * are newest first, and a row is the record, its title and one meta. Activity shows each record
 * once, at its newest event, with the age as its meta; who did what is on hover, and in full in
 * the record's thread. Needs you keeps its reason as the meta.
 */
export function ActivityView() {
  const { board, open, openId } = useBoardCtx();
  const entity = (id: string) => board.items.find((i) => i.id === id) ?? board.plans.find((pl) => pl.id === id) ?? board.designs.find((d) => d.id === id);
  const titleOf = (id: string) => {
    const e = entity(id);
    return e ? rowTitle(e) : id;
  };
  const events = collectActivity(board);
  // Newest first: a need sorts by its record's newest event, or else by when the record changed.
  const touched = (id: string) => {
    const e = entity(id);
    return events.find((ev) => ev.refId === id)?.when || e?.updatedAt || e?.createdAt || '';
  };
  const needs = collectNeedsYou(board).sort((a, b) => touched(b.refId).localeCompare(touched(a.refId)));
  // One row per record, at its newest event (the events come newest first).
  const rows: { ev: (typeof events)[number]; more: number }[] = [];
  for (const ev of events) {
    const row = rows.find((r) => r.ev.refId === ev.refId);
    if (row) row.more++;
    else rows.push({ ev, more: 0 });
  }
  return (
    <div className={list} style={idWidth([...needs.map((n) => n.refId), ...rows.map((r) => r.ev.refId)])}>
      {needs.length > 0 && (
        <Group name="Needs you" count={needs.length} mark={<StatusDot state="solid" color="var(--text-orange)" size={7} square />}>
          <div className="pm-needs flex flex-col">
            {needs.map((n) => (
              <RecordRow key={n.refId} id={n.refId} chips={[reasonChip(n.label.replace(/ on$/, ''))]} age={shortTime(touched(n.refId))} selected={openId === n.refId} onClick={() => open(n.refId)} />
            ))}
          </div>
        </Group>
      )}
      <Group name="Activity" count={rows.length} empty={<div className={emptyInline}>No activity yet.</div>}>
      <div className="pm-activity flex flex-col">
        {rows.map(({ ev, more }) => {
          // DD-041: one row per view is selected; a record open from Needs you is selected there.
          const selected = openId === ev.refId && !needs.some((n) => n.refId === openId);
          // Who did what is the actor chip; the tooltip keeps the event's text, which no chip shows.
          const hint = [activityText(ev), more ? `and ${plural(more, 'earlier event')}` : ''].filter(Boolean).join(' · ');
          // An event on a done record fades a little (Terje, 1 Dec): 72%, as the older decisions,
          // lighter than a done row's 50%, so its meta grey stays above the faint grey. Full under
          // the pointer, as a done row. Always the same element, so a row does not remount.
          const done = recordStatus(board, ev.refId)?.shape === 'done';
          return (
            <div key={ev.refId} className={cx(done && 'pm-activity-done opacity-72 hover:opacity-100 focus-within:opacity-100')}>
              <RecordRow id={ev.refId} title={hinted(titleOf(ev.refId), hint)} chips={[actorChip(ev)]} age={shortTime(ev.when)} selected={selected} onClick={() => open(ev.refId)} />
            </div>
          );
        })}
      </div>
      </Group>
    </div>
  );
}
