// TASK-047 mockup: the facts the new pages show. TASK-046 moves these rules to the server; TASK-048
// then deletes this file. Until then the client works them out here, and only here.
import type { Item, Plan, Sprint, Task } from '../api';
import { isClaimLive } from '../components/status';
import { activePlanOf, isResolvedStage, isTicket, type Board } from '../model';
import type { Ready } from './store';

export const DAY = 24 * 3600 * 1000;
/** A time as milliseconds, or 0 when it is missing or unreadable. */
export const ms = (t: string | null | undefined) => (t ? Date.parse(t) || 0 : 0);
/** Newest first. */
export const newest = (a: string | null | undefined, b: string | null | undefined) => ms(b) - ms(a);
const latest = (times: (string | null | undefined)[]) => times.filter((x): x is string => !!x).sort(newest)[0];

/** Closed is not open, anywhere (DD-044 point 7). */
export const isOpen = (e: { stage?: string }) => !isResolvedStage(e.stage);
export const openIssues = (b: Board) => b.items.filter((i) => isTicket(i, b.config) && isOpen(i));
export const openPlans = (b: Board) => b.plans.filter(isOpen);

/** Exploring: it needs a session with Terje before anyone can build it. The one place that says so:
 *  the flag or the stage. A grill or probe label is a kind, not a state (TASK-046). */
export const isExploring = (i: Item) => !!i.exploring || i.stage === 'exploring';

/** DD-043's groups for the lists. What DD-043 calls the backlog reads Inbox (DD-044, 22 Dec). */
export const ISSUE_GROUPS = ['urgent', 'active', 'exploring', 'inbox'] as const;
export type IssueGroup = (typeof ISSUE_GROUPS)[number];
export function issueGroup(b: Board, i: Item): IssueGroup {
  if (/^(critical|urgent)$/i.test(i.priority || '')) return 'urgent';
  if (activePlanOf(b, i)) return 'active';
  return isExploring(i) ? 'exploring' : 'inbox';
}

export const newestNote = (t: Task) => (t.progressNotes || []).filter((n) => n.timestamp).sort((a, b) => newest(a.timestamp, b.timestamp))[0];

/** A task in progress with a note from the last day. Without one it is held, but nobody is seen
 *  to work on it. */
export const hasNews = (t: Task) => Date.now() - ms(newestNote(t)?.timestamp) < DAY;

/** When a plan last moved: its newest note or comment, else its creation. Not updatedAt: a migration
 *  or a bulk edit moves that. */
export const planMoved = (p: Plan) =>
  latest([p.createdAt, ...(p.comments || []).map((c) => c.createdAt), ...(p.tasks || []).flatMap((t) => (t.progressNotes || []).map((n) => n.timestamp))]);

const issueMoved = (i: Item) => latest([i.createdAt, i.doneAt, i.assignedAt, ...(i.comments || []).map((c) => c.createdAt)]);

export interface Project {
  board: Board;
  sprint: Sprint;
  /** Open plans, newest move first. */
  open: Plan[];
  /** Done and closed plans, newest move first. */
  finished: Plan[];
  issues: Item[];
  doneIssues: Item[];
  done: number;
  total: number;
  unit: 'task' | 'issue';
  /** Tasks in progress in its open plans. */
  running: number;
  /** One of them has news from the last day: only then does its mark pulse. */
  fresh: boolean;
  next: Task | null;
  moved?: string;
  active: boolean;
}

/**
 * A project and its one progress number (DD-044 point 8). An open plan counts all its tasks, an
 * ended one only its done tasks. With no task to count, the project counts its issues, and an issue
 * closed without being done is not in the total.
 */
export function project(b: Board, s: Sprint): Project {
  const plans = b.plans.filter((p) => p.sprintId === s.id).sort((x, y) => newest(planMoved(x), planMoved(y)));
  const items = b.items.filter((i) => i.sprintId === s.id && isTicket(i, b.config));
  const issues = items.filter(isOpen);
  const doneIssues = items.filter((i) => i.stage === 'done').sort((x, y) => newest(x.doneAt || x.updatedAt, y.doneAt || y.updatedAt));
  const open = plans.filter(isOpen);
  const tasks = plans.flatMap((p) => (p.tasks || []).filter((t) => isOpen(p) || t.status === 'done'));
  const byTask = tasks.length > 0;
  const openTasks = open.flatMap((p) => p.tasks || []);
  return {
    board: b,
    sprint: s,
    open,
    finished: plans.filter((p) => !isOpen(p)),
    issues,
    doneIssues,
    done: byTask ? tasks.filter((t) => t.status === 'done').length : doneIssues.length,
    total: byTask ? tasks.length : issues.length + doneIssues.length,
    unit: byTask ? 'task' : 'issue',
    running: openTasks.filter((t) => t.status === 'in_progress').length,
    fresh: openTasks.some((t) => t.status === 'in_progress' && hasNews(t)),
    next: openTasks.find((t) => t.status !== 'done' && t.status !== 'in_progress') ?? null,
    moved: latest([s.createdAt, ...(s.comments || []).map((c) => c.createdAt), ...plans.map(planMoved), ...items.map(issueMoved)]),
    active: s.status === 'active',
  };
}

export const projects = (b: Board) => b.sprints.map((s) => project(b, s)).sort((x, y) => newest(x.moved, y.moved));

/** A project moves when it has an open plan, or something happened in it in 14 days: DD-043's own
 *  limit for a living thing. */
export const isMoving = (p: Project) => p.open.length > 0 || Date.now() - ms(p.moved) < 14 * DAY;

/** A board at rest: no open issue and no open plan. */
export const isQuiet = (b: Board) => !openIssues(b).length && !openPlans(b).length;
export const boardMoved = (b: Board) => latest([...b.items.filter((i) => isTicket(i, b.config)).map(issueMoved), ...b.plans.map(planMoved)]);

/** What waits for Terje on one board: questions, and urgent open issues. A decision or a term is
 *  never urgent work (CAP-016). One entry per record. */
export function needsYou({ board: b, needs }: Ready) {
  const asked = new Map<string, Ready['needs']['questions']>();
  for (const q of needs.questions) asked.set(q.on, [...(asked.get(q.on) ?? []), q]);
  const urgent = new Set(openIssues(b).filter((i) => issueGroup(b, i) === 'urgent').map((i) => i.id));
  return [...new Set([...asked.keys(), ...urgent])].map((id) => ({
    id,
    item: b.items.find((i) => i.id === id),
    questions: (asked.get(id) ?? []).sort((x, y) => newest(x.createdAt, y.createdAt)),
    urgent: urgent.has(id),
  }));
}

/** Work going on now: live claims, and tasks in progress in open plans. */
export function inProgress(b: Board) {
  return {
    claims: openIssues(b).filter((i) => isClaimLive(i, b.config.claimTtlHours)),
    tasks: openPlans(b).flatMap((p) => (p.tasks || []).filter((t) => t.status === 'in_progress').map((t) => ({ plan: p, task: t }))),
  };
}

// ---------- The kanban's columns ----------

/** The columns, left to right: what triage has not picked, what needs a session with Terje, what
 *  waits, what can start, what runs, what is done. */
export const COLUMNS = ['inbox', 'exploring', 'blocked', 'ready', 'progress', 'done'] as const;
export type Column = (typeof COLUMNS)[number];
type Work = { item: Item; task?: undefined } | { task: Task; item?: undefined };

/** The open plan task that carries an issue: the issue's own link, or a task whose title names it. */
export function openTaskOf(b: Board, i: Item): { plan: Plan; task: Task } | null {
  const names = new RegExp(`\\b${i.id}\\b`);
  for (const plan of openPlans(b)) {
    const task = (plan.tasks || []).find((t) => t.status !== 'done' && (t.id === i.taskId || names.test(t.title || '')));
    if (task) return { plan, task };
  }
  return null;
}

/** What still blocks a record: an open record, or an undone task of an open plan. Done, archived and
 *  unknown keys do not block. */
export function blockersOf(b: Board, w: Work): string[] {
  const own = w.item ? [...(w.item.blockedBy || []), ...(openTaskOf(b, w.item)?.task.blockedBy || [])] : w.task.blockedBy || [];
  const waits = (id: string) => b.items.some((i) => i.id === id && isOpen(i)) || openPlans(b).some((p) => (p.tasks || []).some((t) => t.id === id && t.status !== 'done'));
  return [...new Set(own.map(String))].filter(waits);
}

/**
 * The one column a card sits in. The first rule that holds wins:
 *   1. Done: the record is done. Closed without being done is on no column.
 *   2. In progress: a live claim, or its task is in progress. Work that runs is running, even when
 *      a blocker was never cleared.
 *   3. Blocked: it waits for an open record or an open task. Before Exploring: a session on
 *      something that waits can not start either.
 *   4. Exploring: it needs a session with Terje.
 *   5. Ready: a plan task, an issue such a task carries, or an issue in triage's next up. It can
 *      start now.
 *   6. Inbox: the rest, open issues that triage has not picked. A plan task is never here.
 */
export function columnOf(b: Board, w: Work, nextUp: ReadonlySet<string>): Column | null {
  if (w.item) {
    if (w.item.stage === 'done') return 'done';
    if (!isOpen(w.item)) return null;
    if (isClaimLive(w.item, b.config.claimTtlHours) || openTaskOf(b, w.item)?.task.status === 'in_progress') return 'progress';
  } else {
    if (w.task.status === 'done') return 'done';
    if (w.task.status === 'in_progress') return 'progress';
  }
  if (blockersOf(b, w).length) return 'blocked';
  if (w.item && isExploring(w.item)) return 'exploring';
  return !w.item || nextUp.has(w.item.id) || openTaskOf(b, w.item) ? 'ready' : 'inbox';
}
