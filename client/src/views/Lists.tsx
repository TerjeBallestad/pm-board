import { useEffect, useState } from 'react';
import { Card, ListRow, SectionLabel, StatusDot, Tooltip } from '@terjeballestad/bob';
import { api, type Design, type Item, type Plan } from '../api';
import { useBoardCtx } from '../BoardContext';
import { Markdown } from '../components/Markdown';
import { itemKind, sentence } from '../components/kinds';
import { recordStatus, rowStatus, stageStatus, StatusMark } from '../components/status';
import { TicketCard } from '../components/TicketCard';
import { signpostHint } from '@shared/glossary.js';
import {
  byId,
  collectActivity,
  collectNeedsYou,
  decisionGroups,
  displayTitle,
  isTicket,
  matchesSearch,
  nonFrontierTypes,
  taskProgress,
  ticketKind,
  unresolvedBlockers,
  type Board,
} from '../model';
import { age, cx, ddHead, ddId, empty, emptyInline, featured, featuredTitle, hoverRow, monoDim, plainButton, chip } from '../classes';
import { shortTime } from '../time';

// DD-039: lists and kanbans use the full panel width.
const list = 'flex flex-col';
const groupLabel = 'mt-5.5 mb-2 text-label text-muted';
/** A grey square before a section label: a view dot, grey by DD-039. */
const sectionDot = <StatusDot state="solid" color="var(--text-muted)" size={7} square />;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * SB-041: a list row shows its id, its title and one piece of meta. The rest shows on hover, in
 * Bob's Tooltip (SB-038), and in full in the detail panel. The tooltip sits on the title text, not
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

export function InboxView() {
  const { board, search, kinds, open, openId } = useBoardCtx();
  const index = byId(board.items);
  const items = board.items
    .filter((i) => isTicket(i, board.config) && i.stage === 'inbox')
    .filter((i) => matchesSearch(i, search))
    .filter((i) => kinds.size === 0 || kinds.has(ticketKind(i) ?? ''))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  if (!items.length) return <Empty>Inbox zero.</Empty>;
  return (
    <div className={list}>
      {items.map((t) => {
        const kind = ticketKind(t);
        const blockers = unresolvedBlockers(t, index);
        const last = (t.comments || []).at(-1);
        // The one meta is the age; the kind, priority, blockers and last comment are on hover.
        const hint = [
          kind && sentence(kind),
          t.priority && `${sentence(t.priority)} priority`,
          blockers.length > 0 && `Blocked by ${blockers.join(', ')}`,
          last && `${last.author || 'Someone'} commented`,
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <ListRow key={t.id} status={rowStatus(board, t.id)} id={t.id} title={hinted(displayTitle(t), hint)} age={shortTime(t.createdAt)} selected={openId === t.id} onClick={() => open(t.id)} />
        );
      })}
    </div>
  );
}

export function DocumentsView() {
  const { board, search, open, openId } = useBoardCtx();
  const designs = board.designs.filter((d) => matchesSearch(d, search)).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const row = (d: Design) => {
    const linked = (d.linkedItems || d.itemIds || []).length;
    return (
      <ListRow key={d.id} status={rowStatus(board, d.id)} id={d.id} title={hinted(displayTitle(d), linked ? `${linked} linked` : '')} age={shortTime(d.updatedAt)} done={d.stage === 'done'} selected={openId === d.id} onClick={() => open(d.id)} />
    );
  };
  // DD-039: done items sit in their own group below the open ones.
  const active = designs.filter((d) => d.stage !== 'done');
  const done = designs.filter((d) => d.stage === 'done');
  return (
    <div className={list}>
      <SectionLabel dot={sectionDot} action={<span className={monoDim}>{active.length}</span>}>
        Maps &amp; designs
      </SectionLabel>
      {designs.length === 0 && <div className={emptyInline}>No design documents.</div>}
      {active.map(row)}
      {done.length > 0 && (
        <>
          <SectionLabel dot={sectionDot} action={<span className={monoDim}>{done.length}</span>} className="mt-4.5">
            Done
          </SectionLabel>
          {done.map(row)}
        </>
      )}
    </div>
  );
}

export function PlansView() {
  const { board, search, open, openId } = useBoardCtx();
  const plans = board.plans.filter((p) => matchesSearch(p, search));
  if (!plans.length) return <Empty>No plans.</Empty>;
  const sprintName = (id?: string | null) => board.sprints.find((s) => s.id === id)?.name ?? null;
  const sorted = (xs: Plan[]) => [...xs].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const row = (p: Plan) => {
    const { done, total } = taskProgress(p);
    // The status shape already fills with the tasks done; the counts and project are on hover.
    const hint = [total ? `${done}/${total} tasks` : '', sprintName(p.sprintId) ?? ''].filter(Boolean).join(' · ');
    return (
      <ListRow key={p.id} status={rowStatus(board, p.id)} id={p.id} title={hinted(displayTitle(p), hint)} age={shortTime(p.updatedAt)} done={p.stage === 'done'} selected={openId === p.id} onClick={() => open(p.id)} />
    );
  };
  const active = plans.filter((p) => p.stage !== 'done');
  const done = plans.filter((p) => p.stage === 'done');
  return (
    <div className={list}>
      <SectionLabel dot={sectionDot} action={<span className={monoDim}>{active.length}</span>}>
        In flight
      </SectionLabel>
      {active.length ? sorted(active).map(row) : <div className={emptyInline}>Nothing executing.</div>}
      {done.length > 0 && (
        <>
          <SectionLabel dot={sectionDot} action={<span className={monoDim}>{done.length}</span>} className="mt-4.5">
            Done
          </SectionLabel>
          {sorted(done).map(row)}
        </>
      )}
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

/** "claude commented · First note": who did what, and the first line of it when it is not the title. */
function activityText(ev: { author: string; verb: string; text: string }) {
  const what = `${ev.author} ${ev.verb.replace(/ on$/, '')}`;
  if (ev.verb === 'resolved' || !ev.text) return what;
  const line = ev.text.length > 80 ? `${ev.text.slice(0, 79)}…` : ev.text;
  return `${what} · ${line}`;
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
    return e ? displayTitle(e) : id;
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
    <div className={list}>
      {needs.length > 0 && (
        <>
          <SectionLabel dot={<StatusDot state="solid" color="var(--text-orange)" size={7} square />} action={<span className={monoDim}>{needs.length}</span>}>
            Needs you
          </SectionLabel>
          <div className="pm-needs mb-4.5 flex flex-col">
            {needs.map((n) => (
              <ListRow key={n.refId} status={rowStatus(board, n.refId)} id={n.refId} title={titleOf(n.refId)} meta={n.label.replace(/ on$/, '')} selected={openId === n.refId} onClick={() => open(n.refId)} />
            ))}
          </div>
        </>
      )}
      <SectionLabel action={<span className={monoDim}>{rows.length}</span>}>Activity</SectionLabel>
      {rows.length === 0 && <div className={emptyInline}>No activity yet.</div>}
      <div className="pm-activity flex flex-col">
        {rows.map(({ ev, more }) => {
          // DD-041: one row per view is selected; a record open from Needs you is selected there.
          const selected = openId === ev.refId && !needs.some((n) => n.refId === openId);
          const hint = activityText(ev) + (more ? ` · and ${plural(more, 'earlier event')}` : '');
          // An event on a done record fades a little (Terje, 1 Dec): 72%, as the older decisions,
          // lighter than a done row's 50%, so its meta grey stays above the faint grey. Full under
          // the pointer, as a done row. Always the same element, so a row does not remount.
          const done = recordStatus(board, ev.refId)?.shape === 'done';
          return (
            <div key={ev.refId} className={cx(done && 'pm-activity-done opacity-72 hover:opacity-100 focus-within:opacity-100')}>
              <ListRow status={rowStatus(board, ev.refId)} id={ev.refId} title={hinted(titleOf(ev.refId), hint)} age={shortTime(ev.when)} selected={selected} onClick={() => open(ev.refId)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
