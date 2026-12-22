// Glanceable list rows, as Linear's (DD-043, TASK-042): priority, id, status shape, title, then
// chips for what the record has (label, tasks, blocker, linked tickets, project, claim, who did
// what), then the age. A chip shows only when its record has the data.
//
// BOB GAP: Bob 2.3's ListRow has no priority slot, and it puts the status before the id. pm-board
// passes the priority as ListRow's `status` and puts the status shape after the id, in the id slot.
// BOB GAP: Bob's Chip is a 4px tinted chip with no icon slot and no truncation. A row chip is an
// outlined pill with an icon and a name that truncates (app.css, .pm-row-chip).
// BOB GAP: Bob draws no priority icon and no progress ring. pm-board draws both here, as Bob draws
// its status shapes: an SVG in currentColor.
import { isValidElement, type ReactNode } from 'react';
import { Chip, Icon, ListRow, Tooltip, type ChipTone, type IconComponent } from '@terjeballestad/bob';
import { Ban, Box, Check, ChevronDown, Flag, Layers, Link2, ListChecks, MessageSquare } from 'lucide-react';
import type { Design, Item, Plan } from '../api';
import { cx } from '../classes';
import { byId, isOpen, taskProgress, unresolvedBlockers, type ActivityEvent, type Board, type NeedsYou } from '../model';
import { KIND_CLASS, sentence } from './kinds';
import { isClaimLive, StatusMark, recordStatus } from './status';

// ---------- Priority ----------

export type PriorityLevel = 'urgent' | 'high' | 'medium' | 'low';

/** 0.x's priorities (critical, high, medium, low) and DD-043's (urgent, high, normal, low). Any other
 *  word (makron has "polish" and "feature") is no priority: it is a label in the wrong field. */
export function priorityLevel(p: string | null | undefined): PriorityLevel | null {
  switch ((p || '').toLowerCase()) {
    case 'urgent':
    case 'critical':
      return 'urgent';
    case 'high':
      return 'high';
    case 'medium':
    case 'normal':
      return 'medium';
    case 'low':
      return 'low';
    default:
      return null;
  }
}

const BARS: Record<Exclude<PriorityLevel, 'urgent'>, number> = { high: 3, medium: 2, low: 1 };
const PRIORITY_LABEL: Record<PriorityLevel, string> = { urgent: 'Urgent', high: 'High priority', medium: 'Medium priority', low: 'Low priority' };

/**
 * Linear's priority mark, 14px. Urgent: a filled square with a cut-out "!", in the danger colour
 * (DD-039: urgent keeps its colour). High, medium, low: 3, 2 or 1 of three bars in the meta grey;
 * the bars not reached are the fill grey. No priority: the three bars, all in the fill grey, as
 * Linear marks no priority in grey, so a row with little data still reads as a whole row. Drawn shapes, as Bob's status shapes are (DD-042 keeps filled set icons out; this
 * is not a set icon).
 */
export function PriorityIcon({ priority, decorative }: { priority: string | null | undefined; decorative?: boolean }) {
  const level = priorityLevel(priority);
  if (!level) {
    // A stray word ("polish") draws as no priority, but keeps its name on hover and for a screen
    // reader, as SB-041's hover did: the row loses no data.
    const word = (priority || '').trim();
    const none = (
      <svg className="pm-priority pm-priority-none shrink-0" data-priority="none" width="14" height="14" viewBox="0 0 14 14" {...(word && !decorative ? { role: 'img', 'aria-label': `${sentence(word)} priority` } : { 'aria-hidden': true })}>
        {[0, 1, 2].map((i) => (
          <rect key={i} x={1.5 + i * 4} y={9 - i * 3} width="3" height={4 + i * 3} rx="1" fill="var(--bg-fill-hover)" />
        ))}
      </svg>
    );
    return word && !decorative ? (
      <Tooltip label={`${sentence(word)} priority`} delay="rail">
        <span className="pm-priority-slot inline-flex shrink-0">{none}</span>
      </Tooltip>
    ) : (
      none
    );
  }
  const label = PRIORITY_LABEL[level];
  // A group header's mark repeats the group's name ("Urgent"), so it is hidden from a screen reader.
  const a11y = decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label };
  const svg =
    level === 'urgent' ? (
      <svg className="pm-priority text-danger-soft" data-priority="urgent" width="14" height="14" viewBox="0 0 14 14" {...a11y}>
        <path fillRule="evenodd" fill="currentColor" d="M3 1h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2Zm3.1 2.5h1.8l-.25 4.75h-1.3Zm.9 5.6a.95.95 0 1 0 0 1.9.95.95 0 0 0 0-1.9Z" />
      </svg>
    ) : (
      <svg className="pm-priority text-muted" data-priority={level} width="14" height="14" viewBox="0 0 14 14" {...a11y}>
        {[0, 1, 2].map((i) => (
          <rect key={i} x={1.5 + i * 4} y={9 - i * 3} width="3" height={4 + i * 3} rx="1" fill={i < BARS[level] ? 'currentColor' : 'var(--bg-fill-hover)'} data-on={i < BARS[level] || undefined} />
        ))}
      </svg>
    );
  if (decorative) return svg;
  // The row is the control, so the name shows on hover only; a screen reader reads the label.
  return (
    <Tooltip label={label} delay="rail">
      <span className="pm-priority-slot inline-flex shrink-0">{svg}</span>
    </Tooltip>
  );
}

// ---------- Labels ----------

const PREFIX = /^\s*\[([^\]\n]{1,24})\]\s*/;
const WORD = /[\p{L}\p{N}]/u;

/** DD-043: an item's first label. Data from before the migration has a title prefix instead:
 *  "[bug] Flaky login" is the label "bug" and the title "Flaky login". A gap is the label "gap". */
export function rowLabel(item: { title?: string; name?: string; type?: string; labels?: string[] }): { label: string | null; title: string } {
  const raw = item.title || item.name || '(untitled)';
  const m = PREFIX.exec(raw);
  // "[ ] item" holds no word, and "[bug]" alone has no title after it: neither is a label.
  const title = m && WORD.test(m[1]) && raw.slice(m[0].length) ? raw.slice(m[0].length) : null;
  const first = (item.labels || []).find((l) => l);
  if (first) return { label: first, title: title ?? raw };
  if (m && title !== null) return { label: m[1].trim().toLowerCase(), title };
  return { label: item.type === 'gap' || item.type === 'concern' ? item.type : null, title: raw };
}

// ---------- Chips ----------

/** Which chips go first when the row is narrow: 3 at under 760px of list, then 2 at under 560px. */
type Rank = 1 | 2 | 3;

/** A row chip. `dot` is the colour dot's background class, such as a kind's bg-kind-task (DD-037). */
export function RowChip({ kind, rank, icon, mark, iconLabel, dot, tone, mono, children }: { kind: string; rank: Rank; icon?: IconComponent; mark?: ReactNode; iconLabel?: string; dot?: string; tone?: ChipTone; mono?: boolean; children: ReactNode }) {
  return (
    <Chip tone={tone} className="pm-row-chip" data-chip={kind} data-rank={rank}>
      {dot && <span className={cx('pm-chip-dot', dot)} aria-hidden />}
      {icon && <Icon icon={icon} label={iconLabel} />}
      {mark}
      <span className={cx('pm-chip-text', mono && 'font-mono')}>{children}</span>
    </Chip>
  );
}

/** A 12px ring that fills with done / total, in the meta grey (Linear's sub-issue ring). */
function ProgressRing({ done, total }: { done: number; total: number }) {
  const r = 4.5;
  const c = 2 * Math.PI * r;
  const f = total ? done / total : 0;
  return (
    <svg className="pm-chip-ring shrink-0" width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      <circle cx="6" cy="6" r={r} fill="none" stroke="var(--bg-fill-hover)" strokeWidth="1.5" />
      {/* No arc at 0 done: a round cap on a dash of length 0 draws a dot. */}
      {f > 0 && <circle className="pm-chip-ring-arc" cx="6" cy="6" r={r} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={`${c * f} ${c}`} transform="rotate(-90 6 6)" strokeLinecap="round" />}
    </svg>
  );
}

// A label that names a kind takes the kind's dot; any other label the meta grey, read from the
// --text-muted token (text-muted, drawn with bg-current). Bob's selected row and card redefine that
// token, so the dot brightens with the row's meta text, as the inline var(--text-muted) did.
export const labelChip = (label: string | null) =>
  label ? (
    <RowChip key="label" kind="label" rank={2} dot={Object.hasOwn(KIND_CLASS, label) ? KIND_CLASS[label as keyof typeof KIND_CLASS].bg : 'bg-current text-muted'}>
      {sentence(label)}
    </RowChip>
  ) : null;

const projectChip = (b: Board, sprintId?: string | null) => {
  const s = sprintId ? b.sprints.find((x) => x.id === sprintId) : null;
  return s ? (
    <RowChip key="project" kind="project" rank={3} icon={Box}>
      {s.name || s.id}
    </RowChip>
  ) : null;
};

const planChip = (item: Item) =>
  item.plan ? (
    <RowChip key="plan" kind="plan" rank={2} icon={ListChecks} iconLabel="In plan" mono>
      {item.plan}
    </RowChip>
  ) : null;

const commentsChip = (n: number) =>
  n ? (
    <RowChip key="comments" kind="comments" rank={3} icon={MessageSquare} iconLabel="Comments">
      {n}
    </RowChip>
  ) : null;

const blockerChip = (blockers: string[]) =>
  blockers.length ? (
    <RowChip key="blocked" kind="blocked" rank={1} tone="orange" icon={Ban} iconLabel="Blocked by" mono>
      {blockers[0]}
      {blockers.length > 1 ? ` +${blockers.length - 1}` : ''}
    </RowChip>
  ) : null;

const claimChip = (b: Board, item: Item) =>
  isOpen(item) && isClaimLive(item, b.config.claimTtlHours) ? (
    // The status shape after the id names the claim ("Claimed by claude"), so the flag is decorative.
    <RowChip key="claim" kind="claim" rank={1} tone="claim" icon={Flag}>
      {item.assignee}
    </RowChip>
  ) : null;

const tasksChip = (p: Plan) => {
  const { done, total } = taskProgress(p);
  return total ? (
    <RowChip key="tasks" kind="tasks" rank={2} mark={<ProgressRing done={done} total={total} />}>
      <span className="font-mono" aria-hidden>{`${done}/${total}`}</span>
      <span className="sr-only">{`${done} of ${total} tasks done`}</span>
    </RowChip>
  ) : null;
};

const linkedChip = (d: Design) => {
  const n = (d.linkedItems || d.itemIds || []).length;
  return n ? (
    <RowChip key="linked" kind="linked" rank={3} icon={Link2} iconLabel="Linked tickets">
      {n}
    </RowChip>
  ) : null;
};

const VERB_ICON: Record<string, IconComponent> = { 'commented on': MessageSquare, progressed: ListChecks, resolved: Check };
const VERB_LABEL: Record<string, string> = { 'commented on': 'Commented', progressed: 'Progressed', resolved: 'Resolved' };

/** Linear's group header: a raised band, its mark, its name, a grey count. A button that folds the
 *  group. BOB GAP: Bob's SectionLabel is a plain label with no band and no fold. */
export function GroupHeader({ name, count, mark, id, extra, open = true, onToggle, className }: { name: string; count?: number; mark?: ReactNode; id?: string; extra?: ReactNode; open?: boolean; onToggle?: () => void; className?: string }) {
  return (
    <button type="button" className={cx('pm-group', className)} aria-expanded={open} onClick={onToggle} data-group={name}>
      <span className={cx('pm-group-fold inline-flex text-muted', !open && 'pm-group-folded')}>
        <Icon icon={ChevronDown} />
      </span>
      {mark}
      {/* A record's group (a project) names it by its key first, as a row does. */}
      {id && <span className="pm-group-id shrink-0 font-mono text-id text-muted">{id}</span>}
      <span className="pm-group-name truncate text-item text-primary">{name}</span>
      {count !== undefined && <span className="pm-group-count text-body text-muted">{count}</span>}
      {extra && <span className="pm-group-extra ml-auto flex shrink-0 items-center gap-2">{extra}</span>}
    </button>
  );
}

/** Activity: who did what, as the icon of what and the name of who. "board resolved" is the check alone. */
export const actorChip = (ev: ActivityEvent) => (
  // A resolved event's chip says "Resolved" in its text, so its check needs no name.
  <RowChip key="actor" kind="actor" rank={1} icon={VERB_ICON[ev.verb] ?? MessageSquare} iconLabel={ev.verb === 'resolved' ? undefined : (VERB_LABEL[ev.verb] ?? ev.verb)}>
    {ev.verb === 'resolved' ? 'Resolved' : ev.author}
  </RowChip>
);

const reasonChip = (word: string, tone: 'orange' | 'danger') => (
  <RowChip key={`reason:${word}`} kind="reason" rank={1} tone={tone}>
    {word}
  </RowChip>
);

/** The title, then grey secondary text (a question, triage's reason); the text in full on hover. */
export function withSecondary(title: string, text: string) {
  return (
    <Tooltip label={text} delay="rail">
      <span className="pm-row-hint">
        {title}
        <span className="pm-row-reason text-body text-muted">{text}</span>
      </span>
    </Tooltip>
  );
}

/** Needs you, on Home and on a board: why the record waits for Terje, and the newest question after
 *  its title. An urgent record with no question keeps its own title. */
export const needParts = (n: NeedsYou) => ({
  chips: [...(n.questions.length ? [reasonChip('Question', 'orange')] : []), ...(n.urgent ? [reasonChip('Urgent', 'danger')] : [])],
  title: n.questions.length ? withSecondary(n.title, n.questions[0].text) : undefined,
});

// One index per items array, not one per row: a large board has hundreds of rows (TASK-042 review).
const indexes = new WeakMap<Item[], Map<string, Item>>();
function itemIndex(items: Item[]) {
  let index = indexes.get(items);
  if (!index) indexes.set(items, (index = byId(items)));
  return index;
}

type Rec = { kind: 'item'; e: Item } | { kind: 'design'; e: Design } | { kind: 'plan'; e: Plan };

export function findRecord(b: Board, id: string): Rec | null {
  const item = itemIndex(b.items).get(id);
  if (item) return { kind: 'item', e: item };
  const plan = b.plans.find((p) => p.id === id);
  if (plan) return { kind: 'plan', e: plan };
  const design = b.designs.find((d) => d.id === id);
  if (design) return { kind: 'design', e: design };
  return null;
}

/** The chips a record's data gives, in Linear's order: progress, label, blocker, linked, project,
 *  then who holds it. Records with no data give none. */
export function recordChips(b: Board, rec: Rec | null): ReactNode[] {
  if (!rec) return [];
  if (rec.kind === 'item') {
    const t = rec.e;
    const blockers = isOpen(t) ? unresolvedBlockers(t, itemIndex(b.items)) : [];
    return [labelChip(rowLabel(t).label), blockerChip(blockers), planChip(t), projectChip(b, t.sprintId), commentsChip((t.comments || []).length), claimChip(b, t)].filter(Boolean);
  }
  if (rec.kind === 'plan') return [tasksChip(rec.e), projectChip(b, rec.e.sprintId)].filter(Boolean);
  return [linkedChip(rec.e), projectChip(b, rec.e.sprintId)].filter(Boolean);
}

/** The chips as ListRow's meta, or nothing when there are none (no empty chip row). */
export function chipsMeta(chips: ReactNode[]) {
  return chips.length ? <span className="pm-row-chips">{chips}</span> : undefined;
}

/** ListRow's id slot: the id, then its status shape (DD-043's order: priority, id, status, title). */
export function idWithStatus(b: Board, id: string) {
  return (
    <span className="pm-row-idstatus">
      <span className="pm-row-key">{id}</span>
      <StatusMark status={recordStatus(b, id)} />
    </span>
  );
}

/** The board a row's record lives on, on the director view, where rows from every board meet.
 *  Rank 1: it never drops on a narrow list. */
export const boardChip = (name: string) => (
  <RowChip key="board" kind="board" rank={1} icon={Layers} iconLabel="Board">
    {name}
  </RowChip>
);

/**
 * A record's row on a given board: priority, id and status, title, the chips its data gives, and
 * the age. `chips` go before the record's own chips, `after` after them (the director view puts the
 * board chip last, so it sits in one place on every row). `without` names own chips to leave out.
 */
export function BoardRecordRow({ board, id, age, done, selected, title, chips, after, without, onClick }: { board: Board; id: string; age?: string; done?: boolean; selected?: boolean; title?: ReactNode; chips?: ReactNode[]; after?: ReactNode[]; without?: string[]; onClick: () => void }) {
  const rec = findRecord(board, id);
  // `without` drops record chips by kind ("project"), where a header already says it.
  const own = recordChips(board, rec).filter((c) => !(without?.length && isValidElement(c) && without.includes(String(c.key))));
  return (
    <ListRow
      status={rowPriority(rec)}
      id={idWithStatus(board, id)}
      title={title ?? (rec ? rowTitle(rec.e) : id)}
      meta={chipsMeta([...(chips ?? []), ...own, ...(after ?? [])])}
      age={age}
      done={done}
      selected={selected}
      onClick={onClick}
    />
  );
}

/** A record's priority for ListRow's status slot: an item's priority, else the empty slot. */
export function rowPriority(rec: Rec | null) {
  return <PriorityIcon priority={rec?.kind === 'item' ? rec.e.priority : null} />;
}

/** The title without its label prefix, for a row whose label is a chip. */
export const rowTitle = (e: { title?: string; name?: string; type?: string }) => rowLabel(e).title;
