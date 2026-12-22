import { useEffect, useState } from 'react';
import { Card, ListRow, StatusDot, Tooltip } from '@terjeballestad/bob';
import { api, type Item } from '../api';
import { useBoardCtx } from '../BoardContext';
import { Markdown } from '../components/Markdown';
import { stageStatus, StatusMark } from '../components/status';
import { actorChip, BoardRecordRow, GroupHeader, rowTitle } from '../components/RowParts';
import { signpostHint } from '@shared/glossary.js';
import { collectActivity, decisionGroups, displayTitle, isOpen, matchesSearch } from '../model';
import { age, cx, ddHead, ddId, empty, featured, featuredTitle, hoverRow, plainButton, chip } from '../classes';
import { shortTime } from '../time';

// DD-039: lists and kanbans use the full panel width. pm-rows is the container the row chips
// measure, to drop the lower ones on a narrow list (app.css).
export const list = 'pm-rows flex flex-col';
const groupLabel = 'mt-5.5 mb-2 text-label text-muted';
/**
 * A group of rows under Linear's header band (Terje, 4 Dec): its mark, name and count. The header
 * folds the group. An empty group does not show, unless `empty` says what to show instead.
 */
export function Group({ name, count, mark, empty, defaultOpen = true, hideCount, children }: { name: string; count: number; mark?: React.ReactNode; empty?: React.ReactNode; defaultOpen?: boolean; hideCount?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  if (!count && !empty) return null;
  return (
    <section className="pm-group-section">
      <GroupHeader name={name} count={hideCount ? undefined : count} mark={mark} open={open} onToggle={() => setOpen(!open)} />
      {open && (count ? children : empty)}
    </section>
  );
}
export const groupMark = (shape: 'ring' | 'dashed' | 'done', progress?: number) => <StatusDot shape={shape} progress={progress} className="pm-group-mark" />;

/** The id slot's width: the list's longest id, so the status shapes after the ids line up. */
export const idWidth = (ids: string[]) => ({ '--pm-id-ch': `${Math.max(6, ...ids.map((i) => i.length))}ch` }) as React.CSSProperties;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * TASK-042 (DD-043): a row shows its priority, id, status, title, chips and age; the tooltip holds
 * only what no chip shows (Activity's event text). The tooltip sits on the title text, not
 * on the row: on a full-width row it would show far from the pointer. It
 * waits the rail delay, 1s: the pointer passes over many rows on its way. The row is the control,
 * so a keyboard reads the rest in the panel.
 */
export function hinted(title: string, hint: string) {
  // Always the same elements, so a row does not remount when its first hint arrives.
  return (
    <Tooltip label={hint} delay="rail" open={hint ? undefined : false}>
      <span className="pm-row-hint">{title}</span>
    </Tooltip>
  );
}

/** A record's row on the open board (RowParts' BoardRecordRow). */
function RecordRow(props: Omit<React.ComponentProps<typeof BoardRecordRow>, 'board'>) {
  const { board } = useBoardCtx();
  return <BoardRecordRow board={board} {...props} />;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className={empty}>{children}</div>;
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
 * What happened on the board, newest first. SB-041 (Terje, 2 Dec: "I have to read so much to get a
 * sense of what's going on"): each record shows once, at its newest event, with the age as its meta;
 * what was said is on hover, and in full in the record's thread. What needs Terje is on the board's
 * front page (DD-044).
 */
export function ActivityView() {
  const { board, open, openId } = useBoardCtx();
  const entity = (id: string) => board.items.find((i) => i.id === id) ?? board.plans.find((pl) => pl.id === id) ?? board.designs.find((d) => d.id === id);
  // One row per record, at its newest event (the events come newest first).
  const rows: { ev: ReturnType<typeof collectActivity>[number]; more: number }[] = [];
  for (const ev of collectActivity(board)) {
    const row = rows.find((r) => r.ev.refId === ev.refId);
    if (row) row.more++;
    else rows.push({ ev, more: 0 });
  }
  if (!rows.length) return <Empty>No activity yet.</Empty>;
  return (
    <div className={cx(list, 'pm-activity')} style={idWidth(rows.map((r) => r.ev.refId))}>
      {rows.map(({ ev, more }) => {
        // Who did what is the actor chip; the tooltip keeps the event's text, which no chip shows.
        const hint = [activityText(ev), more ? `and ${plural(more, 'earlier event')}` : ''].filter(Boolean).join(' · ');
        // An event on a resolved record (done or closed) fades a little (Terje, 1 Dec): 72%, as the older decisions,
        // lighter than a done row's 50%, so its meta grey stays above the faint grey. Full under
        // the pointer, as a done row. Always the same element, so a row does not remount.
        const record = entity(ev.refId);
        const done = !!record && !isOpen(record);
        return (
          <div key={ev.refId} className={cx(done && 'pm-activity-done opacity-72 hover:opacity-100 focus-within:opacity-100')}>
            <RecordRow id={ev.refId} title={hinted(record ? rowTitle(record) : ev.refId, hint)} chips={[actorChip(ev)]} age={shortTime(ev.when)} selected={openId === ev.refId} onClick={() => open(ev.refId)} />
          </div>
        );
      })}
    </div>
  );
}
