// The one kanban (DD-044 and Terje's correction of 22 Dec). The Issues page and a project's page draw
// it over the same records as their list. Its columns are the server's (Item.column, Plan.work).
// pm is read-only here: a card opens its record, no more.
import { isValidElement, useState } from 'react';
import { Icon, StatusDot } from '@terjeballestad/bob';
import { ListChecks, Ticket } from 'lucide-react';
import { COLUMNS, type Column, type Item, type Plan, type Task } from '../api';
import { useBoardCtx } from '../BoardContext';
import { itemKind } from '../components/kinds';
import { blockerChip, findRecord, priorityLevel, recordChips, RowChip, rowTitle } from '../components/RowParts';
import { STATE_ICON, StatusMark, taskStatus } from '../components/status';
import { TicketCard } from '../components/TicketCard';
import { cx, hoverRow, monoDim, plainButton } from '../classes';
import { COLUMN_NAME, isOpen, ticketKind } from '../model';
import { shortTime } from '../time';
import { groupMark, hinted } from '../views/Lists';
import { shortTask } from './rows';
import { DAY, doneWhen, ms, newest, newestNote } from './work';

/** A card: an issue, or a plan task with the issues it carries. */
export type Entry = { item: Item; task?: undefined } | { task: Task; plan: Plan; carries: Item[]; item?: undefined };

/**
 * The cards of a project: the tasks of its plans, and its issues. An open issue that one of those
 * tasks carries is that task's chip, not a second card, while both stand in one column. An issue that
 * is claimed, blocked or exploring by itself has its own card there, or the board would hide it.
 */
export function projectEntries(plans: Plan[], items: Item[]): Entry[] {
  const tasks = plans.flatMap((plan) => (plan.tasks || []).filter((t) => plan.work[t.id]).map((task) => ({ task, plan, carries: items.filter((i) => isOpen(i) && i.task === task.id && i.column === plan.work[task.id].column) })));
  const carried = new Set(tasks.flatMap((t) => t.carries));
  return [...tasks, ...items.filter((i) => !carried.has(i)).map((item) => ({ item }))];
}
/** The server's column for a card. */
const columnOf = (e: Entry) => (e.item ? e.item.column : e.plan.work[e.task.id]?.column);
const blockersOf = (e: Entry) => (e.item ? e.item.blockers : e.plan.work[e.task.id]?.blockers);

/** A column's mark, on its head here, on its group in a list and on its rows (status.tsx). No two
 *  columns share one. */
export const COLUMN_MARK: Record<Column, React.ReactNode> = {
  inbox: groupMark('dashed'),
  exploring: groupMark('ring', 0),
  blocked: <Icon icon={STATE_ICON.blocked} className="pm-group-mark text-muted" />,
  ready: <Icon icon={STATE_ICON.ready} className="pm-group-mark text-muted" />,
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
  if (e.item) return column === 'done' ? doneWhen(e.item) : e.item.createdAt;
  return newestNote(e.task)?.timestamp ?? (column === 'done' ? e.plan.updatedAt : e.plan.createdAt);
}

export function Kanban({ entries, inProject, filtered }: { entries: Entry[]; inProject?: boolean; filtered?: boolean }) {
  const [extra, setExtra] = useState(0);
  const columns = new Map<Column, { e: Entry; when?: string }[]>(COLUMNS.map((c) => [c, []]));
  for (const e of entries) {
    const c = columnOf(e);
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
          <section key={c} className="pm-board-col" data-column={c} aria-label={COLUMN_NAME[c]}>
            <div className="pm-board-head">
              {COLUMN_MARK[c]}
              <h2 className="m-0 truncate text-item text-primary">{COLUMN_NAME[c]}</h2>
              <span className="text-body text-muted">{all.length}</span>
            </div>
            <div className="flex flex-col gap-2">
              {cards.map(({ e, when }) => (
                <EntryCard key={e.item ? e.item.id : e.task.id} e={e} column={c} when={when} inProject={inProject} />
              ))}
              {older > 0 && (
                <button type="button" className={cx(plainButton, hoverRow, 'pm-board-more px-3 py-2 text-body text-muted hover:text-primary')} onClick={() => setExtra(extra + MORE)}>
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
      {/* The live mark pulses for work that runs. An empty column has none: the same full pie, grey and still. */}
      {column === 'progress' ? groupMark('ring', 1) : COLUMN_MARK[column]}
      <span className={monoDim}>{older}</span>
      <span className="pm-board-strip-name text-body text-muted">{COLUMN_NAME[column]}</span>
    </>
  );
  return older ? (
    <button type="button" className={cx(plainButton, hoverRow, 'pm-board-strip')} data-column={column} aria-label={`${COLUMN_NAME[column]}, ${older} older`} onClick={onOpen}>
      {inside}
    </button>
  ) : (
    <section className="pm-board-strip" data-column={column} aria-label={`${COLUMN_NAME[column]}, none`}>
      {inside}
    </section>
  );
}

const chipRow = (chips: React.ReactNode[]) => (chips.length ? <div className="pm-card-chips">{chips}</div> : null);

function EntryCard({ e, column, when, inProject }: { e: Entry; column: Column; when?: string; inProject?: boolean }) {
  const { board, open } = useBoardCtx();
  const done = column === 'done';
  // On the blocked column's cards only: work that runs is running, whatever it waited for.
  const blocked = column === 'blocked' ? blockerChip(blockersOf(e)) : null;
  if (e.item) {
    const kind = ticketKind(e.item);
    // The same chips as the row. The kind is already the card's mark and word, and on its own page
    // the project is known.
    const drop = new Set(['blocked', ...(kind ? ['label'] : []), ...(inProject ? ['project'] : [])]);
    const chips = recordChips(board, findRecord(board, e.item.id)).filter((c) => !(isValidElement(c) && drop.has(String(c.key))));
    return (
      <TicketCard id={e.item.id} kind={itemKind(e.item)} label={kind} title={rowTitle(e.item)} priority={e.item.priority} age={shortTime(when)} done={done} onClick={() => open(e.item.id)}>
        {chipRow([blocked, ...chips].filter(Boolean))}
      </TicketCard>
    );
  }
  const { task, plan, carries } = e;
  const note = newestNote(task);
  return (
    <TicketCard
      id={task.id}
      kind="task"
      label={column === 'progress' ? <StatusMark status={taskStatus(plan, task)} /> : undefined}
      title={hinted(shortTask(task), note ? `Last note: ${note.text}` : '')}
      priority={isUrgent(e) ? 'urgent' : undefined}
      age={note ? shortTime(note.timestamp) : null}
      done={done}
      onClick={() => open(plan.id)}
    >
      {chipRow([
        blocked,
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
