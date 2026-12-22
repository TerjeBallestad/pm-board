// TASK-047 mockup: the one kanban (DD-044, Terje's correction of 22 Dec). The Issues page and a
// project's page draw it over the same records as their list. Its columns come from rules.ts
// (columnOf), never from the old stages. pm is read-only here: a card opens its record, no more.
import { isValidElement, useState } from 'react';
import { StatusDot } from '@terjeballestad/bob';
import { ArrowRight, Ban, ListChecks, Ticket } from 'lucide-react';
import type { Item, Plan, Task } from '../api';
import { useBoardCtx } from '../BoardContext';
import { itemKind } from '../components/kinds';
import { findRecord, priorityLevel, recordChips, RowChip, rowTitle } from '../components/RowParts';
import { TicketCard } from '../components/TicketCard';
import { cx, hoverRow, monoDim, plainButton } from '../classes';
import { ticketKind, type Board as BoardData } from '../model';
import { shortTime } from '../time';
import { groupMark, hinted } from '../views/Lists';
import { blockersOf, columnOf, COLUMNS, DAY, ms, newest, newestNote, openTaskOf, type Column } from './rules';
import { shortTask, taskStatus } from './rows';

/** A card: an issue, or a plan task with the issues it carries. */
export type Entry = { item: Item; task?: undefined } | { task: Task; plan: Plan; carries: Item[]; item?: undefined };

/**
 * The cards of a project: the tasks of its plans, and its issues. An issue that a task on the board
 * carries is that task's chip, not a second card. A closed plan's tasks are no work, so they are out.
 */
export function projectEntries(b: BoardData, plans: Plan[], items: Item[]): Entry[] {
  const carried = new Map<string, Item[]>();
  const alone: Item[] = [];
  for (const i of items) {
    const at = openTaskOf(b, i);
    if (at && plans.includes(at.plan) && i.stage !== 'done') carried.set(at.task.id, [...(carried.get(at.task.id) ?? []), i]);
    else alone.push(i);
  }
  const tasks = plans.filter((p) => p.stage !== 'closed').flatMap((plan) => (plan.tasks || []).map((task): Entry => ({ task, plan, carries: carried.get(task.id) ?? [] })));
  return [...tasks, ...alone.map((item): Entry => ({ item }))];
}

const NAME: Record<Column, string> = { inbox: 'Inbox', exploring: 'Exploring', blocked: 'Blocked', ready: 'Ready', progress: 'In progress', done: 'Done' };
const MARK: Record<Column, React.ReactNode> = {
  inbox: groupMark('dashed'),
  exploring: groupMark('ring', 0),
  blocked: <Ban size={14} className="pm-group-mark text-muted" aria-hidden />,
  ready: <ArrowRight size={14} className="pm-group-mark text-muted" aria-hidden />,
  progress: <StatusDot shape="live" className="pm-group-mark" />,
  done: groupMark('done'),
};

/** Done shows two weeks of work, and at most this many cards, until Terje asks for more. */
const RECENT = 14 * DAY;
const DONE_CAP = 8;
const MORE = 20;

const isUrgent = (e: Entry) => (e.item ? [e.item] : e.carries).some((i) => priorityLevel(i.priority) === 'urgent');

/** What a card sorts by. A task has no date of its own until its first note: it takes its plan's. */
function whenOf(e: Entry, column: Column) {
  if (e.item) return column === 'done' ? e.item.doneAt || e.item.updatedAt : e.item.createdAt;
  return newestNote(e.task)?.timestamp ?? (column === 'done' ? e.plan.updatedAt : e.plan.createdAt);
}

export function Kanban({ entries, nextUp, inProject, filtered }: { entries: Entry[]; nextUp: ReadonlySet<string>; inProject?: boolean; filtered?: boolean }) {
  const { board } = useBoardCtx();
  const [extra, setExtra] = useState(0);
  const columns = new Map<Column, { e: Entry; when?: string }[]>(COLUMNS.map((c) => [c, []]));
  for (const e of entries) {
    const c = columnOf(board, e, nextUp);
    if (c) columns.get(c)!.push({ e, when: whenOf(e, c) });
  }
  for (const xs of columns.values()) xs.sort((x, y) => Number(isUrgent(y.e)) - Number(isUrgent(x.e)) || newest(x.when, y.when));
  const done = columns.get('done')!.sort((x, y) => newest(x.when, y.when));
  // With nothing open, or under a filter, the newest done work shows whatever its age.
  const anyAge = filtered || done.length === entries.length;
  const recent = anyAge ? done : done.filter((x) => Date.now() - ms(x.when) < RECENT);
  const doneShown = extra ? done.slice(0, Math.min(recent.length, DONE_CAP) + extra) : recent.slice(0, DONE_CAP);
  return (
    <div className="pm-board">
      {COLUMNS.map((c) => {
        const all = columns.get(c)!;
        const cards = c === 'done' ? doneShown : all;
        const older = all.length - cards.length;
        if (!cards.length) return <EmptyColumn key={c} column={c} older={older} onOpen={() => setExtra(DONE_CAP)} />;
        return (
          <section key={c} className="pm-board-col" data-column={c} aria-label={NAME[c]}>
            <h2 className="pm-board-head">
              {MARK[c]}
              <span className="text-item text-primary">{NAME[c]}</span>
              <span className="text-body text-muted">{all.length}</span>
            </h2>
            <div className="flex flex-col gap-2">
              {cards.map(({ e, when }) => (
                <EntryCard key={e.item ? e.item.id : e.task.id} e={e} column={c} when={when} inProject={inProject} />
              ))}
              {older > 0 && (
                <button type="button" className={cx(plainButton, hoverRow, 'px-3 py-2 text-body text-muted hover:text-primary')} onClick={() => setExtra(extra + MORE)}>
                  {`${older} more`}
                </button>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** A column with no card: a narrow strip that holds its place, so the order never changes. Done
 *  with only old work opens on a click. */
function EmptyColumn({ column, older, onOpen }: { column: Column; older: number; onOpen: () => void }) {
  const inside = (
    <>
      {/* The live mark pulses for work that runs: an empty column has none. */}
      {column === 'progress' ? groupMark('ring', 0.5) : MARK[column]}
      <span className={monoDim}>{older}</span>
      <span className="pm-board-strip-name text-body text-muted">{NAME[column]}</span>
    </>
  );
  return older ? (
    <button type="button" className={cx(plainButton, hoverRow, 'pm-board-strip')} data-column={column} aria-label={`${NAME[column]}, ${older} older`} onClick={onOpen}>
      {inside}
    </button>
  ) : (
    <section className="pm-board-strip" data-column={column} aria-label={`${NAME[column]}, none`}>
      {inside}
    </section>
  );
}

const chipRow = (chips: React.ReactNode[]) => (chips.length ? <div className="pm-card-chips">{chips}</div> : null);

function EntryCard({ e, column, when, inProject }: { e: Entry; column: Column; when?: string; inProject?: boolean }) {
  const { board, open } = useBoardCtx();
  const done = column === 'done';
  const blockers = column === 'blocked' ? blockersOf(board, e) : [];
  const blocked = blockers.length ? `${blockers[0]}${blockers.length > 1 ? ` +${blockers.length - 1}` : ''}` : null;
  const blockedChip = blocked && (
    <RowChip key="blocked" kind="blocked" rank={1} tone="orange" icon={Ban} iconLabel="Blocked by" mono>
      {blocked}
    </RowChip>
  );
  if (e.item) {
    const kind = ticketKind(e.item);
    // The same chips as the row. The kind is already the card's mark and word, and on its own page
    // the project is known. The blocker comes from columnOf's rule, which reads tasks too.
    const drop = new Set(['blocked', ...(kind ? ['label'] : []), ...(inProject ? ['project'] : [])]);
    const chips = recordChips(board, findRecord(board, e.item.id)).filter((c) => !(isValidElement(c) && drop.has(String(c.key))));
    return (
      <TicketCard id={e.item.id} kind={itemKind(e.item)} label={kind} title={rowTitle(e.item)} priority={e.item.priority} age={shortTime(when)} done={done} onClick={() => open(e.item.id)}>
        {chipRow([blockedChip, ...chips].filter(Boolean))}
      </TicketCard>
    );
  }
  const { task, plan, carries } = e;
  const note = newestNote(task);
  return (
    <TicketCard
      id={task.id}
      kind="task"
      label={task.status === 'in_progress' ? taskStatus(task) : undefined}
      title={hinted(shortTask(task), note ? `Last note: ${note.text}` : '')}
      priority={isUrgent(e) ? 'urgent' : undefined}
      age={note ? shortTime(note.timestamp) : null}
      done={done}
      onClick={() => open(plan.id)}
    >
      {chipRow([
        blockedChip,
        ...carries.map((i) => (
          <RowChip key={i.id} kind="issue" rank={1} icon={Ticket} iconLabel="For issue" mono>
            {i.id}
          </RowChip>
        )),
        <RowChip key="plan" kind="plan" rank={1} icon={ListChecks} iconLabel="In plan" mono>
          {plan.id}
        </RowChip>,
      ].filter(Boolean))}
    </TicketCard>
  );
}
