// The 1.x read API answers with 0.x's JSON (server/Boards/V0Json.cs), so these are 0.x's shapes. The
// client reads every list with ?derived=true, which adds the facts the server derives (BoardFacts in
// server/Boards/States.cs, DD-044 point 7). Show those facts: never work them out again here.

/** The columns of work, left to right: what triage has not picked, what needs a session with Terje,
 *  what waits, what can start, what runs, what is done. The server puts each issue and task in one. */
export const COLUMNS = ['inbox', 'exploring', 'blocked', 'ready', 'progress', 'done'] as const;
export type Column = (typeof COLUMNS)[number];

/** A project's one progress number (DD-044 point 8), and what it counts. */
export interface Progress {
  done: number;
  total: number;
  of: 'tasks' | 'issues';
}

export interface Comment {
  id: string;
  author?: string;
  text: string;
  createdAt?: string;
}

export interface Item {
  id: string;
  type: string;
  title: string;
  stage?: string;
  status?: string;
  priority?: string | null;
  body?: string;
  blockedBy?: string[];
  sprintId?: string | null;
  assignee?: string | null;
  assignedAt?: string | null;
  related?: string[];
  affectedFiles?: string[];
  aliases?: string[];
  comments?: Comment[];
  tests?: TestEntry[];
  createdAt?: string;
  updatedAt?: string;
  doneAt?: string;
  archivedAt?: string;
  /** DD-043: the plan task that works on it (the server's States.cs reads it first). */
  taskId?: string;
  /** DD-043: triage's labels (cli/triage/TRIAGE.md); they replace the [word] title prefixes. */
  labels?: string[];
  /** DD-043: needs a grill or probe session before it can join a plan. */
  exploring?: boolean;
  /** Derived: not done, not closed, not archived. */
  open: boolean;
  /** Triage's pick for next up, and why. A resolved issue can keep a stale one. */
  nextUp?: { reason?: string };
  /** Derived: the column it stands in; absent when it is closed, archived, a decision or a term. */
  column?: Column;
  /** Derived: the open plan it works under. */
  plan?: string;
  /** Derived: the open plan task that carries it. */
  task?: string;
  /** Derived: what it still waits for, its task's blockers too. */
  blockers?: string[];
  /** Derived: the assignee holds it now. */
  claimed?: boolean;
  /** Derived: when that claim lapses. No event says so. Absent on a board whose claims never lapse. */
  claimUntil?: string;
}

export interface TestEntry {
  name?: string;
  file?: string;
  claims?: { text?: string; method?: string }[];
}

export interface Design {
  id: string;
  title: string;
  stage?: string;
  body?: string;
  sprintId?: string | null;
  itemIds?: string[];
  linkedItems?: string[];
  tests?: TestEntry[];
  /** Derived, as an item's. */
  open: boolean;
  comments?: Comment[];
  createdAt?: string;
  updatedAt?: string;
}

export interface Task {
  id: string;
  title?: string;
  status?: string;
  passes?: boolean;
  description?: string;
  steps?: string | string[];
  verification?: string;
  blockedBy?: (string | number)[];
  progressNotes?: { text: string; timestamp?: string }[];
}

export interface Plan {
  id: string;
  title: string;
  stage?: string;
  sprintId?: string | null;
  sddId?: string | null;
  context?: { setupNotes?: string; relevantFiles?: string[]; designDecisions?: string | string[] } | string;
  tasks?: Task[];
  comments?: Comment[];
  /** Derived, as an item's: a closed plan is not open. */
  open: boolean;
  /** Derived: each task's column, and what it waits for. A task that an ended plan left undone was
   *  dropped, and is not here. */
  work: Record<string, { column: Column; blockers?: string[] }>;
  createdAt?: string;
  updatedAt?: string;
}

/** A project: a SPRINT-NNN record inside a board (DD-015). */
export interface Sprint {
  id: string;
  name: string;
  problemStatement?: string;
  body?: string;
  status?: string;
  comments?: Comment[];
  createdAt?: string;
  completedAt?: string | null;
  /** Derived: not completed. */
  open: boolean;
  /** Derived. */
  progress: Progress;
}

export interface EntityTypeMeta {
  label?: string;
  color?: string;
  frontier?: boolean;
  sweep?: boolean;
}

export interface BoardConfig {
  name: string;
  stages: string[];
  entityTypes: Record<string, EntityTypeMeta>;
  commands: { ticket?: Record<string, string>; sdd?: string; plan?: string; project?: string };
  claimTtlHours?: number | null;
}

export interface BoardSummary {
  slug: string;
  name: string;
}

/** A question to Terje (`pm ask`), as /needs and /questions shape it (QuestionRoutes.Shape). */
export interface Question {
  id: string;
  /** The key of the record it is asked on, and that record's title. */
  on: string;
  onTitle?: string;
  text: string;
  author?: string;
  createdAt?: string;
}

/** What waits for Terje on one board (GET /api/boards/{slug}/needs, QuestionRoutes.Needs). */
export interface Needs {
  questions: Question[];
  /** Urgent open items, in a compact shape: the key, title and state are enough to find the record. */
  urgent: { id: string; title: string; type?: string; state?: string; priority?: string; updatedAt?: string }[];
  /** Triage's picks, each with its reason. */
  nextUp: { id: string; title: string; reason?: string }[];
  backlog: { count: number; cap: number; over: number };
  /** Captures that wait for triage. */
  heap: number;
}

export class NotFound extends Error {}

async function answer(path: string, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(path, { signal, headers: { Accept: 'application/json' } });
  if (res.status === 404) throw new NotFound(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res;
}
const get = async <T>(path: string, signal?: AbortSignal): Promise<T> => (await answer(path, signal)).json();

type ListName = 'items' | 'designs' | 'plans' | 'sprints';
/** The derived fields of each list (the server's BoardFacts.Decorate) that this client shows. */
export const DERIVED = {
  items: ['open', 'column', 'plan', 'task', 'blockers', 'claimed', 'claimUntil'],
  designs: ['open'],
  plans: ['open', 'work'],
  sprints: ['open', 'progress'],
} as const satisfies Record<ListName, readonly string[]>;

const list = <T>(slug: string, name: string, signal?: AbortSignal) => get<T[]>(`/api/boards/${slug}/${name}?derived=true`, signal);

export const api = {
  boards: (signal?: AbortSignal) => get<BoardSummary[]>('/api/boards', signal),
  /** The config, and the board's slug as it is now: an old slug still answers, and the server names
   *  the new one in a header (DD-035). */
  config: async (slug: string, signal?: AbortSignal): Promise<{ config: BoardConfig; slug: string }> => {
    const res = await answer(`/api/boards/${slug}/config`, signal);
    return { config: await res.json(), slug: res.headers.get('X-Pm-Board') ?? slug };
  },
  items: (slug: string, signal?: AbortSignal) => list<Item>(slug, 'items', signal),
  archived: (slug: string, signal?: AbortSignal) => list<Item>(slug, 'items/archived', signal),
  designs: (slug: string, signal?: AbortSignal) => list<Design>(slug, 'designs', signal),
  plans: (slug: string, signal?: AbortSignal) => list<Plan>(slug, 'plans', signal),
  sprints: (slug: string, signal?: AbortSignal) => list<Sprint>(slug, 'sprints', signal),
  one: <T>(slug: string, name: ListName, id: string, signal?: AbortSignal) => get<T>(`/api/boards/${slug}/${name}/${encodeURIComponent(id)}?derived=true`, signal),
  /** Only the derived fields of every record in a list. */
  derived: (slug: string, name: ListName, signal?: AbortSignal) => get<{ id: string }[]>(`/api/boards/${slug}/${name}?derived=true&fields=id,${DERIVED[name].join(',')}`, signal),
  needs: (slug: string, signal?: AbortSignal) => get<Needs>(`/api/boards/${slug}/needs`, signal),
  /** Every board's changes, each with its board's slug. */
  eventsUrl: '/api/events',
};
