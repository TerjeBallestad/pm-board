// When things moved, and a project with its plans and issues, for the pages to sort and show. What
// is open, the column a piece of work stands in and a project's progress are the server's facts
// (api.ts); nothing here decides them again.
import type { Item, Plan, Sprint, Task } from '../api';
import { isOpen, issues, openIssues, type Board } from '../model';

export const DAY = 24 * 3600 * 1000;
/** A time as milliseconds, or 0 when it is missing or unreadable. */
export const ms = (t: string | null | undefined) => (t ? Date.parse(t) || 0 : 0);
/** Newest first. */
export const newest = (a: string | null | undefined, b: string | null | undefined) => ms(b) - ms(a);
const latest = (times: (string | null | undefined)[]) => times.filter((x): x is string => !!x).sort(newest)[0];

export const newestNote = (t: Task) => (t.progressNotes || []).filter((n) => n.timestamp).sort((a, b) => newest(a.timestamp, b.timestamp))[0];

/** A task in progress with a note from the last day. Without one it is held, but nobody is seen
 *  to work on it, so its mark does not pulse. */
export const hasNews = (t: Task) => Date.now() - ms(newestNote(t)?.timestamp) < DAY;

/** When a plan last moved: its newest note or comment, else its creation. Not updatedAt: a migration
 *  or a bulk edit moves that. */
export const planMoved = (p: Plan) =>
  latest([p.createdAt, ...(p.comments || []).map((c) => c.createdAt), ...(p.tasks || []).flatMap((t) => (t.progressNotes || []).map((n) => n.timestamp))]);
const issueMoved = (i: Item) => latest([i.createdAt, i.doneAt, i.assignedAt, ...(i.comments || []).map((c) => c.createdAt)]);
/** When a done issue was done. Old data has no doneAt. */
export const doneWhen = (i: Item) => i.doneAt || i.updatedAt;

/** A plan's tasks that run now. */
export const runningTasks = (p: Plan) => (p.tasks || []).filter((t) => p.work[t.id]?.column === 'progress');
/** The next task to start: the first that waits for nothing, else the first that is left. */
export const nextTask = (p: Plan) => {
  const at = (c: string) => (p.tasks || []).find((t) => p.work[t.id]?.column === c);
  return at('ready') ?? at('blocked') ?? null;
};

export interface Project {
  board: Board;
  sprint: Sprint;
  /** Open plans, newest move first. */
  open: Plan[];
  /** Done and closed plans, newest move first. */
  finished: Plan[];
  issues: Item[];
  doneIssues: Item[];
  /** Tasks in progress in its open plans. */
  running: Task[];
  next: Task | null;
  moved?: string;
  active: boolean;
}

export function project(b: Board, s: Sprint): Project {
  const plans = b.plans.filter((p) => p.sprintId === s.id).sort((x, y) => newest(planMoved(x), planMoved(y)));
  const all = issues(b).filter((i) => i.sprintId === s.id);
  const open = plans.filter(isOpen);
  return {
    board: b,
    sprint: s,
    open,
    finished: plans.filter((p) => !isOpen(p)),
    issues: all.filter(isOpen),
    doneIssues: all.filter((i) => !isOpen(i)).sort((x, y) => newest(doneWhen(x), doneWhen(y))),
    running: open.flatMap(runningTasks),
    next: open.map(nextTask).find((t) => t) ?? null,
    moved: latest([s.createdAt, ...(s.comments || []).map((c) => c.createdAt), ...plans.map(planMoved), ...all.map(issueMoved)]),
    active: s.status === 'active',
  };
}

export const projects = (b: Board) => b.sprints.map((s) => project(b, s)).sort((x, y) => newest(x.moved, y.moved));

/** A project moves when it has an open plan, or something happened in it in 14 days: DD-043's own
 *  limit for a living thing. */
export const isMoving = (p: Project) => p.open.length > 0 || Date.now() - ms(p.moved) < 14 * DAY;

/** A board at rest: no open issue and no open plan. */
export const isQuiet = (b: Board) => !openIssues(b).length && !b.plans.some(isOpen);
export const boardMoved = (b: Board) => latest([...issues(b).map(issueMoved), ...b.plans.map(planMoved)]);
