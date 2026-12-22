// How the dashboard arranges a board, ported from 0.x's dashboard/app.js: ticket kinds from title
// prefixes, the frontier split, projects (sprints), counts and the activity feed. Read-only: nothing
// here writes. What is open, active, exploring or in the backlog, what needs Terje and a project's
// progress are the server's facts (DD-044 point 7; api.ts): this file reads them, with no rule of
// its own.
import type { BoardConfig, Comment, Design, IssueGroup, Item, Needs, Plan, Progress, Question, Sprint } from './api';

export const KINDS = ['research', 'probe', 'grill', 'task', 'gap'] as const;
export type Kind = (typeof KINDS)[number];

// The kinds' colours are in components/kinds.tsx: DD-039 shows them only as a small mark.

const HITL: ReadonlySet<string> = new Set(['grill', 'probe']);

export interface Board {
  slug: string;
  config: BoardConfig;
  items: Item[];
  designs: Design[];
  plans: Plan[];
  sprints: Sprint[];
  /** What waits for Terje, next up and the backlog's count (GET /needs). Null: it did not load, so
   *  what needs Terje is unknown, which is not the same as nothing. */
  needs: Needs | null;
}

/**
 * The gap type, a research, probe or grill label, or the [research]/[probe]/[grill]/[task] title
 * prefix of data from before DD-043's migration, which moved those prefixes to labels.
 */
export function ticketKind(item?: Item | null): Kind | null {
  if (!item) return null;
  if (item.type === 'gap') return 'gap';
  const label = (item.labels || []).find((l): l is Kind => (KINDS as readonly string[]).includes(l));
  if (label) return label;
  const m = /^\[(research|probe|grill|task)\]\s*/i.exec(item.title || '');
  return m ? (m[1].toLowerCase() as Kind) : null;
}

export function isHitl(kind: Kind | null): boolean {
  return kind !== null && HITL.has(kind);
}

/** The title with the [kind] prefix removed. */
export function displayTitle(e: { title?: string; name?: string }): string {
  return (e.title || e.name || '(untitled)').replace(/^\[(research|probe|grill|task)\]\s*/i, '');
}

/** Types with entityTypes.*.frontier = false are reference material, never work. */
export function nonFrontierTypes(config: BoardConfig): Set<string> {
  const out = new Set<string>();
  for (const [prefix, meta] of Object.entries(config.entityTypes || {})) {
    if (meta && meta.frontier === false) out.add(String(meta.label || prefix).toLowerCase());
  }
  return out;
}

export function isTicket(item: Item, config: BoardConfig): boolean {
  return item.type !== 'decision' && !nonFrontierTypes(config).has(item.type);
}

/**
 * Open or resolved, for an item, a design, a plan or a project: the server's fact. Closed is
 * resolved. Every view asks here; none reads `stage` for it. (`stage === 'done'` asks something
 * else: was it finished, not given up.)
 */
export const isOpen = (e: { open: boolean }): boolean => e.open;

/** The board's open issues: every item the server puts in a group. */
export const openIssues = (b: Board): Item[] => b.items.filter((i) => i.group);

export function byId(items: Item[]): Map<string, Item> {
  return new Map(items.map((i) => [i.id, i]));
}

/** Blockers that still block: done, archived and unknown keys do not (the server's frontier rule). */
export function unresolvedBlockers(item: Item, index: Map<string, Item>): string[] {
  const blockers = Array.isArray(item.blockedBy) ? item.blockedBy : [];
  return blockers.filter((id) => {
    const b = index.get(id);
    return b && isOpen(b);
  });
}

const byUpdated = (a: { updatedAt?: string }, b: { updatedAt?: string }) =>
  (b.updatedAt || '').localeCompare(a.updatedAt || '');

export function splitByFrontier(tickets: Item[], all: Item[]) {
  const index = byId(all);
  const frontier: Item[] = [];
  const blocked: Item[] = [];
  const resolved: Item[] = [];
  for (const t of tickets) {
    if (!isOpen(t)) resolved.push(t);
    else if (unresolvedBlockers(t, index).length > 0) blocked.push(t);
    else frontier.push(t);
  }
  frontier.sort(byUpdated);
  blocked.sort(byUpdated);
  resolved.sort(byUpdated);
  return { frontier, blocked, resolved };
}

export interface ProjectView {
  id: string;
  name: string;
  destination: string;
  open: boolean;
  tickets: Item[];
  sprint: Sprint;
}

/** A project is a sprint: the tickets, designs and plans that join it through sprintId. */
export function computeProjects(b: Board): ProjectView[] {
  const projects = b.sprints.map((s) => ({
    id: s.id,
    name: s.name || s.id,
    destination: s.problemStatement || '',
    open: isOpen(s),
    tickets: b.items.filter((i) => i.sprintId === s.id && isTicket(i, b.config)),
    sprint: s,
  }));
  projects.sort((x, y) => {
    const ax = isOpen(x) ? 0 : 1;
    const ay = isOpen(y) ? 0 : 1;
    if (ax !== ay) return ax - ay;
    return (y.sprint.createdAt || '').localeCompare(x.sprint.createdAt || '');
  });
  return projects;
}

/** The open projects with an open ticket or plan, or with nothing in them yet. */
export function projectsInHand(b: Board): ProjectView[] {
  return computeProjects(b).filter((p) => {
    const work = [...p.tickets, ...b.plans.filter((pl) => pl.sprintId === p.id)];
    return isOpen(p) && (!work.length || work.some(isOpen));
  });
}

/** A project's progress in words: "8/9 tasks done". */
export const progressWords = (p: Progress) => `${p.done}/${p.total} ${p.of} done`;

export function navCounts(b: Board) {
  const open = openIssues(b);
  return {
    inbox: open.filter((i) => i.stage === 'inbox').length,
    tickets: open.length,
    documents: b.designs.filter(isOpen).length,
    plans: b.plans.filter(isOpen).length,
    decisions: b.items.filter((i) => i.type === 'decision').length,
    glossary: b.items.filter((i) => i.type === 'term').length,
  };
}

export function matchesSearch(e: { id?: string; title?: string; name?: string }, q: string): boolean {
  if (!q) return true;
  const s = q.toLowerCase();
  return (e.title || e.name || '').toLowerCase().includes(s) || (e.id || '').toLowerCase().includes(s);
}

export function taskProgress(p: Plan) {
  const tasks = p.tasks || [];
  return { done: tasks.filter((t) => t.status === 'done').length, total: tasks.length };
}

/** What kind of record a key is, by which list holds it. */
export type EntityKind = 'item' | 'design' | 'plan' | 'sprint';
export function findEntity(b: Board, id: string): { kind: EntityKind; entity: Item | Design | Plan | Sprint } | null {
  const item = b.items.find((i) => i.id === id);
  if (item) return { kind: 'item', entity: item };
  const design = b.designs.find((d) => d.id === id);
  if (design) return { kind: 'design', entity: design };
  const plan = b.plans.find((p) => p.id === id);
  if (plan) return { kind: 'plan', entity: plan };
  const sprint = b.sprints.find((s) => s.id === id);
  if (sprint) return { kind: 'sprint', entity: sprint };
  return null;
}

/** The copy-to-start command from the board's config ({id}/{title} templates), or null. */
export function startCommand(config: BoardConfig, entity: { id: string; title?: string; name?: string }, type: EntityKind): string | null {
  const cmds = config.commands || {};
  let tpl: string | null | undefined = null;
  if (type === 'item') {
    const t = cmds.ticket || {};
    tpl = t[ticketKind(entity as Item) ?? ''] || t.default || null;
  } else if (type === 'design') tpl = cmds.sdd;
  else if (type === 'plan') tpl = cmds.plan;
  else if (type === 'sprint') tpl = cmds.project;
  if (!tpl) return null;
  return tpl.replaceAll('{id}', entity.id || '').replaceAll('{title}', displayTitle(entity));
}

export type AvatarTone = 'gold' | 'accent' | 'green' | 'neutral';
export function authorAvatar(author?: string): { initial: string; tone: AvatarTone } {
  const a = (author || '').toLowerCase();
  if (/terje/.test(a) || a === 'user') return { initial: 'T', tone: 'gold' };
  if (/claude/.test(a)) return { initial: 'C', tone: 'accent' };
  if (/ralph|agent/.test(a)) return { initial: 'R', tone: 'green' };
  return { initial: (author || '?').charAt(0).toUpperCase(), tone: 'neutral' };
}

export interface ActivityEvent {
  when: string;
  author: string;
  text: string;
  refId: string;
  verb: string;
}

export function collectActivity(b: Board): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  const push = (refId: string, c: Comment) => {
    if (!c?.createdAt) return;
    events.push({ when: c.createdAt, author: c.author || 'unknown', text: (c.text || '').split('\n')[0].slice(0, 120), refId, verb: 'commented on' });
  };
  for (const i of b.items) (i.comments || []).forEach((c) => push(i.id, c));
  for (const d of b.designs) (d.comments || []).forEach((c) => push(d.id, c));
  for (const p of b.plans) {
    (p.comments || []).forEach((c) => push(p.id, c));
    for (const t of p.tasks || []) {
      for (const n of t.progressNotes || []) {
        if (!n?.timestamp) continue;
        events.push({
          when: n.timestamp,
          author: 'agent',
          text: `${t.title ? t.title.split(':')[0] : t.id} — ${(n.text || '').split('\n')[0].slice(0, 110)}`,
          refId: p.id,
          verb: 'progressed',
        });
      }
    }
  }
  for (const i of b.items) {
    // When it was resolved: doneAt. 0.x took updatedAt, so any later patch (the DD-043 migration
    // retitled hundreds of done items) dated it again.
    const when = i.doneAt || i.updatedAt;
    if (isTicket(i, b.config) && !isOpen(i) && when) {
      events.push({ when, author: 'board', text: displayTitle(i).slice(0, 110), refId: i.id, verb: 'resolved' });
    }
  }
  events.sort((x, y) => (y.when || '').localeCompare(x.when || ''));
  return events.slice(0, 30);
}

/** A record that waits for Terje, and why: open questions on it, or it is urgent. */
export interface NeedsYou {
  id: string;
  /** The record to open: a task's is its plan, as the detail panel shows tasks inside their plan. */
  opens: string;
  title: string;
  /** Newest first. */
  questions: Question[];
  urgent: boolean;
  /** When the newest question was asked, or when the urgent item was made. */
  when?: string;
}

/** What the server says waits for Terje (GET /needs), one entry per record, newest first. Null when
 *  /needs did not load: say so, never that nothing needs him. */
export function needsYou(b: Board): NeedsYou[] | null {
  if (!b.needs) return null;
  const time = (t?: string) => (t ? Date.parse(t) || 0 : 0);
  const index = byId(b.items);
  const out = new Map<string, NeedsYou>();
  const entry = (id: string, title: string) => {
    const item = index.get(id);
    const plan = b.plans.find((p) => p.tasks?.some((t) => t.id === id));
    const n = out.get(id) ?? { id, opens: plan?.id ?? id, title: item ? displayTitle(item) : title, questions: [], urgent: false, when: item?.createdAt };
    out.set(id, n);
    return n;
  };
  for (const q of b.needs.questions) entry(q.on, q.onTitle || q.on).questions.push(q);
  for (const u of b.needs.urgent) entry(u.id, u.title).urgent = true;
  for (const n of out.values()) {
    n.questions.sort((x, y) => time(y.createdAt) - time(x.createdAt));
    n.when = n.questions[0]?.createdAt ?? n.when;
  }
  return [...out.values()].sort((x, y) => time(y.when) - time(x.when));
}

/** Decisions grouped as 0.x does: this week, last week, then by month ("fading by design"). */
export function decisionGroups(decisions: Item[]) {
  const now = Date.now();
  const week = 7 * 24 * 3600 * 1000;
  const groups: { thisWeek: Item[]; lastWeek: Item[]; older: [string, Item[]][] } = { thisWeek: [], lastWeek: [], older: [] };
  const older = new Map<string, Item[]>();
  for (const d of decisions) {
    const t = new Date(d.updatedAt || d.createdAt || 0).getTime();
    if (now - t < week) groups.thisWeek.push(d);
    else if (now - t < 2 * week) groups.lastWeek.push(d);
    else {
      const key = new Date(t).toLocaleString(undefined, { month: 'long', year: 'numeric' });
      if (!older.has(key)) older.set(key, []);
      older.get(key)!.push(d);
    }
  }
  groups.older = [...older];
  return groups;
}

/** An issue list's groups (Item.group), in order. */
export const ISSUE_GROUPS: readonly IssueGroup[] = ['urgent', 'active', 'exploring', 'backlog'];
