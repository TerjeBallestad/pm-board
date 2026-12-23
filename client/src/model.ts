// How the dashboard arranges a board, ported from 0.x's dashboard/app.js: ticket kinds, search, the
// start commands and the activity feed. Read-only: nothing here writes. What is open, the column a
// piece of work stands in, what needs Terje and a project's progress are the server's facts (DD-044
// point 7; api.ts): this file reads them, with no rule of its own.
import type { BoardConfig, Column, Comment, Design, Item, Needs, Plan, Progress, Question, Sprint } from './api';

const KINDS = ['research', 'probe', 'grill', 'task', 'gap'] as const;
export type Kind = (typeof KINDS)[number];

// The kinds' colours are in components/kinds.tsx: DD-039 shows them only as a small mark.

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

export const boardName = (b: Board) => b.config.name || b.slug;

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

/** The title with the [kind] prefix removed. */
export function displayTitle(e: { title?: string; name?: string }): string {
  return (e.title || e.name || '(untitled)').replace(/^\[(research|probe|grill|task)\]\s*/i, '');
}

/** Types with entityTypes.*.frontier = false are reference material, never work. */
function nonFrontierTypes(config: BoardConfig): Set<string> {
  const out = new Set<string>();
  for (const [prefix, meta] of Object.entries(config.entityTypes || {})) {
    if (meta && meta.frontier === false) out.add(String(meta.label || prefix).toLowerCase());
  }
  return out;
}

function isTicket(item: Item, config: BoardConfig): boolean {
  return item.type !== 'decision' && !nonFrontierTypes(config).has(item.type);
}

/**
 * Open or resolved, for an item, a design, a plan or a project: the server's fact. Closed is
 * resolved. Every view asks here; none reads `stage` for it. (`stage === 'done'` asks something
 * else: was it finished, not given up.)
 */
export const isOpen = (e: { open: boolean }): boolean => e.open;

/** The board's issues, open and done: every item the server puts in a column. */
export const issues = (b: Board): Item[] => b.items.filter((i) => i.column);
export const openIssues = (b: Board): Item[] => issues(b).filter(isOpen);

/** What a column is called, everywhere Terje reads it. */
export const COLUMN_NAME: Record<Column, string> = { inbox: 'Inbox', exploring: 'Exploring', blocked: 'Blocked', ready: 'Ready', progress: 'In progress', done: 'Done' };

export function byId(items: Item[]): Map<string, Item> {
  return new Map(items.map((i) => [i.id, i]));
}

/** A project's progress in words: "8/9 tasks done". */
export const progressWords = (p: Progress) => `${p.done}/${p.total} ${p.of} done`;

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

/** How many records the Activity page goes back. */
const ACTIVITY_ROWS = 100;

/** The records with the newest events, each once, at its newest event, and how many it has before that one. */
export function collectActivity(b: Board): { ev: ActivityEvent; more: number }[] {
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
  // The cap counts records, not events: one busy plan can have the last 30 events alone.
  const rows = new Map<string, { ev: ActivityEvent; more: number }>();
  for (const ev of events) {
    const row = rows.get(ev.refId);
    if (row) row.more++;
    else rows.set(ev.refId, { ev, more: 0 });
  }
  return [...rows.values()].slice(0, ACTIVITY_ROWS);
}

export const NEEDS_UNKNOWN = 'What needs you could not load.';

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
