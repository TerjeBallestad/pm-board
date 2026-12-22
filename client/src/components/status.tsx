// A record's status as one of Bob's drawn status shapes (DD-042): the shape before the id on every
// list row, and on the kanban's column heads. A status is never an icon from the set, so it can
// not look like a kind.
//
// The stages map to shapes by what each stage means on a pm board:
//   inbox                 dashed ring: not started, waiting for triage
//   exploring, sdd, ...   ring with a pie that fills with the stage's place in the board's stages:
//                         exploring 0 (an empty ring), sdd 1/3, planned 2/3 with 0.x's stages
//   a plan with tasks     ring with a pie that fills with its tasks done
//   done                  done: Bob's disc with the cut-out check, in the accent
//   closed                canceled: the disc with the cut-out x (closed without being done)
//   a live claim          live: the full pie that pulses, while an agent holds the ticket
// A project (a sprint) is a ring filled by its resolved tickets, or done once it is not active.
import { StatusDot, type StatusShape } from '@terjeballestad/bob';
import type { Item, Plan } from '../api';
import { activePlanOf, computeProjects, isTicket, projectProgress, taskProgress, type Board } from '../model';
import { isExploring } from '../frame/rules';
import { sentence } from './kinds';

export const DEFAULT_STAGES = ['inbox', 'exploring', 'sdd', 'planned', 'done'];

export interface Status {
  shape: StatusShape;
  progress?: number;
  label: string;
}

/** The shape of a stage among the board's stages. */
export function stageStatus(stage: string | undefined, stages: string[] | undefined): Status {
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

/** A claim is a lease: it is live for the board's claimTtlHours after assignedAt (0.x's isClaimLive).
 *  Left out, the TTL is 0.x's default of 4 hours. Null, 0 or less means claims never expire, as in
 *  0.x and the server (BoardConfig.ClaimTtlHours). */
export function isClaimLive(item: Item, ttlHours: number | null | undefined, now = Date.now()): boolean {
  if (!item.assignee || !item.assignedAt) return false;
  if (ttlHours === null) return true;
  const ttl = ttlHours === undefined ? 4 : ttlHours;
  if (!Number.isFinite(ttl) || ttl <= 0) return true;
  return now - Date.parse(item.assignedAt) < ttl * 3600 * 1000;
}

function planStatus(p: Plan, stages: string[]): Status {
  if (p.stage === 'done' || p.stage === 'closed') return stageStatus(p.stage, stages);
  const { done, total } = taskProgress(p);
  if (!total) return stageStatus(p.stage || 'planned', stages);
  return { shape: 'ring', progress: done / total, label: `${sentence(p.stage || 'planned')}, ${done} of ${total} tasks done` };
}

/** The status of any record on the board by its key: an item, a map, a plan or a project. */
export function recordStatus(b: Board, id: string): Status | null {
  const stages = b.config.stages?.length ? b.config.stages : DEFAULT_STAGES;
  const item = b.items.find((i) => i.id === id);
  if (item) {
    if (item.stage !== 'done' && item.stage !== 'closed' && isClaimLive(item, b.config.claimTtlHours)) {
      return { shape: 'live', label: `Claimed by ${item.assignee}` };
    }
    // TASK-047 mockup: an open issue's shape is its DD-043 group, as its group's header shows it, not
    // the old stage, which is inbox for almost every open issue.
    if (item.stage !== 'done' && item.stage !== 'closed' && isTicket(item, b.config)) {
      const active = activePlanOf(b, item);
      if (active) return { shape: 'ring', progress: 0.5, label: 'Active' };
      return isExploring(item) ? { shape: 'ring', progress: 0, label: 'Exploring' } : { shape: 'dashed', label: 'Inbox' };
    }
    return stageStatus(item.stage, stages);
  }
  const design = b.designs.find((d) => d.id === id);
  if (design) return stageStatus(design.stage || 'sdd', stages);
  const plan = b.plans.find((p) => p.id === id);
  if (plan) return planStatus(plan, stages);
  const project = computeProjects(b).find((p) => p.id === id);
  if (project) {
    if (project.status && project.status !== 'active') return { shape: 'done', label: 'Done' };
    const { resolved, total } = projectProgress(project);
    return { shape: 'ring', progress: total ? resolved / total : 0, label: `${resolved} of ${total} resolved` };
  }
  return null;
}

/** A status as Bob's shape. With no status it holds the shape's 14px, so ids stay in line. */
export function StatusMark({ status }: { status: Status | null }) {
  if (!status) return <span className="pm-status-none inline-block size-3.5" aria-hidden />;
  return <StatusDot shape={status.shape} progress={status.progress} label={status.label} className="pm-status" />;
}

/** The status slot for a ListRow: every row of a list gets one, so the ids line up (DD-042). */
export const rowStatus = (b: Board, id: string) => <StatusMark status={recordStatus(b, id)} />;
