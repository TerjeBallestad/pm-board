// A record's status as one of Bob's drawn status shapes (DD-042): the shape before the id on every
// list row. A status is never an icon from the set, so it can not look like a kind.
//
// An open issue shows the column the server puts it in (DD-044), as its group's header does:
//   inbox                 dashed ring: triage has not picked it
//   exploring             an empty ring
//   ready                 a half pie: next up, or in an open plan
//   progress              live: the full pie that pulses, while an agent holds it or its task runs
//   blocked               the shape it would have if nothing held it back; the blocked chip says why
//   done                  Bob's disc with the cut-out check, in the accent
//   closed                canceled: the disc with the cut-out x (closed without being done)
// A decision, a term, a map and an old record show their stage, with a pie for the stages between
// inbox and done. A plan and a project are rings filled by their progress.
import { StatusDot, type StatusShape } from '@terjeballestad/bob';
import type { Item, Plan, Task } from '../api';
import { hasNews } from '../frame/work';
import { COLUMN_NAME, isOpen, taskProgress, type Board } from '../model';
import { sentence } from './kinds';

export const DEFAULT_STAGES = ['inbox', 'exploring', 'sdd', 'planned', 'done'];

export interface Status {
  shape: StatusShape;
  progress?: number;
  label: string;
}

/** The shape of a stage among the board's stages. */
export function stageStatus(stage: string | undefined, stages?: string[]): Status {
  const s = stage || 'inbox';
  if (s === 'done') return { shape: 'done', label: 'Done' };
  if (s === 'closed') return { shape: 'canceled', label: 'Closed' };
  if (s === 'inbox') return { shape: 'dashed', label: 'Inbox' };
  // The open stages after inbox fill the pie in steps, from an empty ring up to (not reaching) full.
  const open = (stages?.length ? stages : DEFAULT_STAGES).filter((x) => x !== 'inbox' && x !== 'done' && x !== 'closed');
  // A stage that is not in the board's list draws an empty ring, the same as the first open stage.
  const at = open.indexOf(s);
  return { shape: 'ring', progress: at < 0 ? 0 : at / open.length, label: sentence(s) };
}

const NO_NEWS: Status = { shape: 'ring', progress: 0.5, label: 'In progress, no news for a day' };

/** A task's shape. It pulses only while there is news of it. A task that an ended plan left undone
 *  was dropped. */
export function taskStatus(p: Plan, t: Task): Status {
  switch (p.work[t.id]?.column) {
    case 'progress':
      return hasNews(t) ? { shape: 'live', label: 'In progress' } : NO_NEWS;
    case 'done':
      return { shape: 'done', label: 'Done' };
    case undefined:
      return { shape: 'canceled', label: 'Dropped' };
    default:
      return { shape: 'ring', progress: 0, label: 'Not started' };
  }
}

/** An open issue's shape, by its column. */
function issueStatus(b: Board, i: Item): Status {
  if (i.claimed) return { shape: 'live', label: `Claimed by ${i.assignee}` };
  if (i.column === 'progress') {
    const plan = b.plans.find((p) => p.id === i.plan);
    const task = plan?.tasks?.find((t) => t.id === i.task);
    return plan && task ? taskStatus(plan, task) : NO_NEWS;
  }
  const label = COLUMN_NAME[i.column!];
  if (i.column === 'ready' || (i.column === 'blocked' && i.plan)) return { shape: 'ring', progress: 0.5, label };
  if (i.column === 'exploring' || (i.column === 'blocked' && i.exploring)) return { shape: 'ring', progress: 0, label };
  return { shape: 'dashed', label };
}

function planStatus(p: Plan, stages: string[]): Status {
  if (!isOpen(p)) return stageStatus(p.stage, stages);
  const { done, total } = taskProgress(p);
  if (!total) return stageStatus(p.stage || 'planned', stages);
  return { shape: 'ring', progress: done / total, label: `${sentence(p.stage || 'planned')}, ${done} of ${total} tasks done` };
}

/** The status of any record on the board by its key: an item, a map, a plan or a project. */
export function recordStatus(b: Board, id: string): Status | null {
  const stages = b.config.stages?.length ? b.config.stages : DEFAULT_STAGES;
  const item = b.items.find((i) => i.id === id);
  if (item) {
    if (isOpen(item) && item.column) return issueStatus(b, item);
    return stageStatus(item.stage, stages);
  }
  const design = b.designs.find((d) => d.id === id);
  if (design) return stageStatus(design.stage || 'sdd', stages);
  const plan = b.plans.find((p) => p.id === id);
  if (plan) return planStatus(plan, stages);
  const project = b.sprints.find((p) => p.id === id);
  if (project) {
    if (!isOpen(project)) return { shape: 'done', label: 'Done' };
    const { done, total, of } = project.progress;
    return { shape: 'ring', progress: total ? done / total : 0, label: `${done} of ${total} ${of} done` };
  }
  return null;
}

/** A status as Bob's shape. With no status it holds the shape's 14px, so ids stay in line. */
export function StatusMark({ status }: { status: Status | null }) {
  if (!status) return <span className="pm-status-none inline-block size-3.5" aria-hidden />;
  return <StatusDot shape={status.shape} progress={status.progress} label={status.label} className="pm-status" />;
}
