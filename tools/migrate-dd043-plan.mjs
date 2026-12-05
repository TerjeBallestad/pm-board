// The DD-043 migration's rules, as pure functions: given one board as the API reads it, what to
// write. migrate-dd043.mjs reads the board, prints this plan (dry run) or applies it.
//
// Plans: an open plan with no activity for 30 days is closed (stage closed), except the ones Terje
// keeps. Then the items, against the plans that stay open. A known [word] title prefix becomes a
// label and leaves the title; a concern or a gap becomes an issue with a label (the key stays); an
// old priority word becomes urgent, high, normal or low; an open item in the exploring stage, or
// labelled grill or probe, gets the exploring flag; the stages exploring, sdd and planned become
// inbox (states are derived now, DD-043 opinion 8). Designs go to the archive, except one an open
// plan names in sddId. Then the backlog: an issue in no open plan that nobody touched for 14 days
// (an exploring one: 60) goes to the archive; a newer one that is not exploring goes to the triage
// heap as a capture and to the archive, so triage can file it again with better words. The mappings
// are Terje's rulings of 5 Dec 2026 (a comment on DD-043).

export const DAYS = 14;
/** Exploring items expire after 60 days untouched (Terje, 5 Dec 2026). The server's rule too. */
export const EXPLORING_DAYS = 60;
/** An open plan with no activity for this many days is closed. */
export const PLAN_DAYS = 30;
/** Open plans that stay open whatever their age (Terje, 5 Dec 2026: both are active now). */
export const KEEP_PLANS = { 'pm-board-cli': ['PLAN-005', 'PLAN-007'] };
export const SESSION = 'dd043-migration';

/** cli/triage/TRIAGE.md's label set. */
export const LABELS = ['bug', 'security', 'perf', 'debt', 'polish', 'idea', 'research', 'grill', 'probe'];

/** Title prefix word (lowercase) to labels. A word not here stays in the title and is listed. */
export const PREFIXES = {
  // An issue is work by default: [task] says nothing a label would.
  task: { labels: [] },
  ...Object.fromEntries(LABELS.map((l) => [l, { labels: [l] }])),
  feature: { labels: ['idea'] },
  defect: { labels: ['bug'] },
  fix: { labels: ['bug'] },
  robustness: { labels: ['bug'] },
  gap: { labels: ['bug'] },
};

/** Item type to the label it keeps as an issue (DD-043 opinion 10: concerns and gaps go). */
export const TYPES = { concern: 'research', gap: 'bug' };

/** Old priority word (lowercase) to DD-043's four. */
export const PRIORITIES = {
  critical: 'urgent',
  medium: 'normal',
  feature: 'low',
  // DD-043 opinion 9: low is an idea or polish.
  polish: 'low',
  flavor: 'low',
  p1: 'high',
  p2: 'normal',
  // Categories, not priorities: normal is the default.
  balance: 'normal',
  robustness: 'normal',
  task: 'normal',
};
const PRIORITY_WORDS = ['urgent', 'high', 'normal', 'low'];

const PREFIX = /^\s*\[([A-Za-z][\w-]*)\]\s*[:\-–—]?\s*/;
const KEY = /\b[A-Z]+-\d+\b/g; // States.cs and the client: whole ASCII keys
const DAY = 86400000;

/** Strips known [word] prefixes from the front of a title. Stops at the first unknown one. */
export function splitTitle(title) {
  let rest = title ?? '';
  const labels = [];
  const words = [];
  let unknown = null;
  for (;;) {
    const m = PREFIX.exec(rest);
    if (!m) break;
    const word = m[1].toLowerCase();
    const rule = PREFIXES[word];
    if (!rule) {
      unknown = word;
      break;
    }
    const next = rest.slice(m[0].length);
    if (!next.trim()) break; // a title that is only a prefix keeps it
    words.push(word);
    labels.push(...rule.labels);
    rest = next;
  }
  return { title: rest, labels, words, unknown };
}

/** The priority to write (`to`), or nothing to leave it. `unknown` names a word with no rule. */
export function mapPriority(p) {
  if (p === null || p === undefined || p === '') return {};
  const w = String(p).toLowerCase();
  if (PRIORITY_WORDS.includes(w)) return w === p ? {} : { to: w };
  return PRIORITIES[w] ? { to: PRIORITIES[w] } : { unknown: String(p) };
}

const uniq = (a) => [...new Set(a)];
const touched = (i) => i.updatedAt ?? i.createdAt ?? null;
const isOpen = (p) => p.stage !== 'done' && p.stage !== 'closed';

/** A plan's last activity: its own times, its comments and its tasks' progress notes. A task write touches the plan. */
export function lastActivity(plan) {
  const times = [plan.updatedAt, plan.createdAt, ...(plan.comments ?? []).map((c) => c.createdAt)];
  for (const t of plan.tasks ?? []) {
    times.push(t.updatedAt, t.createdAt);
    for (const n of t.progressNotes ?? []) times.push(n.timestamp ?? n.createdAt);
  }
  const ms = times.filter(Boolean).map((x) => Date.parse(x)).filter((x) => !Number.isNaN(x));
  return ms.length ? new Date(Math.max(...ms)).toISOString() : null;
}

/** The open plan an item works under among `plans`, as BoardFacts.ActivePlan answers it. */
function planIndex(plans) {
  const tasks = new Map();
  const named = new Map();
  for (const p of [...plans].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    for (const t of p.tasks ?? []) {
      if (t.status === 'done') continue;
      tasks.set(t.id, p.id);
      const steps = Array.isArray(t.steps) ? t.steps.join('\n') : t.steps ?? '';
      for (const m of [t.title, t.description, steps, t.verification].join('\n').matchAll(KEY)) if (!named.has(m[0])) named.set(m[0], p.id);
    }
  }
  const open = new Set(plans.map((p) => p.id));
  return (item) => (item.taskId && tasks.get(item.taskId)) || named.get(item.id) || (item.related ?? []).find((r) => open.has(r)) || null;
}

/**
 * The plan for one board. `board`: { slug, config, items (GET items?derived=true), designs, plans,
 * captures (GET captures?all=true) }. `now`: ms. `originalTouch`: key to the time an item was last
 * touched before the migration first wrote to it (the state file), so a rerun after a partial
 * failure judges age as the first run did.
 */
export function planBoard(board, { now = Date.now(), days = DAYS, originalTouch = {}, keepPlans = KEEP_PLANS[board.slug] ?? [] } = {}) {
  const entityTypes = board.config?.entityTypes ?? {};
  const permanent = new Set(
    Object.entries(entityTypes)
      .filter(([, m]) => m && m.sweep === false)
      .map(([prefix, m]) => String(m.label ?? prefix).toLowerCase()),
  );

  // Plans first: what stays open decides what is active, which designs stay and what expires.
  const plans = (board.plans ?? []).filter(isOpen).map((p) => {
    const last = lastActivity(p);
    const keep = keepPlans.includes(p.id);
    const quiet = last !== null && now - Date.parse(last) > PLAN_DAYS * DAY;
    return { id: p.id, title: p.title, stage: p.stage, updatedAt: p.updatedAt ?? null, last, close: quiet && !keep, why: keep ? 'kept by Terje' : last === null ? 'no time' : quiet ? 'quiet' : 'recent' };
  });
  const closing = new Set(plans.filter((p) => p.close).map((p) => p.id));
  const openBefore = (board.plans ?? []).filter(isOpen);
  const openAfter = openBefore.filter((p) => !closing.has(p.id));
  const activeBefore = planIndex(openBefore);
  const activeAfter = planIndex(openAfter);

  const sddOfOpenPlan = new Map(openAfter.filter((p) => p.sddId).map((p) => [p.sddId, p.id]));
  // An item in an open plan's design works under that plan: related gets the plan, so it reads active.
  const planViaDesign = new Map();
  for (const d of board.designs ?? []) {
    const plan = sddOfOpenPlan.get(d.id);
    if (!plan) continue;
    for (const k of d.itemIds ?? []) if (!planViaDesign.has(k)) planViaDesign.set(k, plan);
  }

  // board.rawItems (GET items, not derived) holds the exploring flag as stored, for the audit log.
  const rawFlag = board.rawItems ? new Set(board.rawItems.filter((i) => i.exploring === true).map((i) => i.id)) : null;
  const items = [];
  const unknownPrefixes = [];
  const unknownPriorities = [];
  const stateMismatch = [];
  for (const item of board.items ?? []) {
    const patch = {};
    const notes = [];
    const open = item.stage !== 'done';
    let labels = [...(item.labels ?? [])];

    // This tool's reading of the state must be the server's before any plan closes.
    const stateBefore = !open ? 'done' : activeBefore(item) ? 'active' : 'backlog';
    if (item.state && item.state !== stateBefore) stateMismatch.push({ id: item.id, server: item.state, tool: stateBefore });

    const t = splitTitle(item.title);
    if (t.words.length) {
      patch.title = t.title;
      labels.push(...t.labels);
      notes.push(`prefix ${t.words.map((w) => `[${w}]`).join(' ')}`);
    }
    if (t.unknown) unknownPrefixes.push({ id: item.id, word: t.unknown, title: item.title });

    if (TYPES[item.type]) {
      patch.type = 'issue';
      labels.push(TYPES[item.type]);
      notes.push(`${item.type} -> issue`);
    }

    const pr = mapPriority(item.priority);
    if (pr.to) {
      patch.priority = pr.to;
      notes.push(`priority ${item.priority} -> ${pr.to}`);
    }
    if (pr.unknown) unknownPriorities.push({ id: item.id, word: pr.unknown });

    labels = uniq(labels);
    if (labels.join() !== (item.labels ?? []).join()) patch.labels = labels;

    // ?derived=true reads exploring as the flag or the exploring stage. Away from that stage, true
    // means the flag is set; in it, the flag is written (again), and the stage leaves below.
    const flagged = item.exploring === true && item.stage !== 'exploring';
    const wantsExploring = open && (item.stage === 'exploring' || labels.includes('grill') || labels.includes('probe'));
    if (wantsExploring && !flagged) {
      patch.exploring = true;
      notes.push('exploring');
    }
    if (open && ['exploring', 'sdd', 'planned'].includes(item.stage)) {
      patch.stage = 'inbox';
      notes.push(`stage ${item.stage} -> inbox`);
    }

    let state = !open ? 'done' : activeAfter(item) ? 'active' : 'backlog';
    const viaDesign = planViaDesign.get(item.id);
    if (state === 'backlog' && viaDesign) {
      patch.related = uniq([...(item.related ?? []), viaDesign]);
      state = 'active';
      notes.push(`related += ${viaDesign} (in its design)`);
    }

    // The backlog after the mapping: the expiry's rule (BoardFacts.Expires), with the new flags.
    const type = patch.type ?? item.type;
    const priority = (patch.priority ?? item.priority ?? '').toLowerCase();
    const exploring = wantsExploring || flagged;
    const urgent = priority === 'urgent' || priority === 'critical';
    const questions = (item.questions ?? []).length > 0;
    const nextUp = !!item.nextUp;
    const backlog = state === 'backlog' && !permanent.has(type);
    const at = originalTouch[item.id] ?? touched(item);
    let fate = 'kept';
    let spared = null;
    if (backlog) {
      spared = urgent || questions ? 'needs you' : nextUp ? 'next up' : !at ? 'no time' : null;
      if (!spared) {
        const age = now - Date.parse(at);
        if (exploring) {
          if (age > Math.max(days, EXPLORING_DAYS) * DAY) fate = 'expire';
          else spared = 'exploring';
        } else {
          fate = age > days * DAY ? 'expire' : 'heap';
        }
      }
    }
    items.push({
      id: item.id,
      // What a patch replaces, for the audit log: enough to undo it through the API.
      before: {
        title: item.title,
        type: item.type,
        priority: item.priority ?? null,
        stage: item.stage,
        labels: item.labels ?? [],
        // The flag as stored (a plain read): ?derived=true also says true for the exploring stage.
        exploring: rawFlag ? rawFlag.has(item.id) : item.stage === 'exploring' ? null : !!item.exploring,
        related: item.related ?? [],
        updatedAt: item.updatedAt ?? null,
      },
      patch: Object.keys(patch).length ? patch : null,
      notes,
      state,
      lostPlan: stateBefore === 'active' && state === 'backlog',
      backlog,
      exploring,
      spared,
      fate,
      touched: at,
    });
  }

  const designs = (board.designs ?? []).map((d) => ({ id: d.id, title: d.title, stage: d.stage, keep: sddOfOpenPlan.get(d.id) ?? null }));

  const markers = new Set(
    (board.captures ?? []).map((c) => /^Re-file ([A-Z]+-\d+) \(DD-043 migration\)/.exec(c.text ?? '')?.[1]).filter(Boolean),
  );
  const heap = items.filter((i) => i.fate === 'heap');
  const captures = heap
    .filter((i) => !markers.has(i.id))
    .map((i) => ({ id: i.id, text: captureText(i, board.items.find((x) => x.id === i.id)) }));

  return {
    slug: board.slug,
    plans,
    closePlans: [...closing],
    items,
    patches: items.filter((i) => i.patch).map((i) => ({ id: i.id, body: i.patch, before: i.before })),
    archiveDesigns: designs.filter((d) => !d.keep).map((d) => d.id),
    keptDesigns: designs.filter((d) => d.keep),
    captures,
    heap: heap.map((i) => i.id),
    expire: items.filter((i) => i.fate === 'expire').map((i) => i.id),
    unknownPrefixes,
    unknownPriorities,
    stateMismatch,
  };
}

/** The capture a newer backlog item becomes. Its first line marks it, so a rerun does not add it twice. */
export function captureText(planned, item) {
  const p = planned.patch ?? {};
  const title = p.title ?? item.title;
  const labels = p.labels ?? item.labels ?? [];
  const priority = p.priority ?? item.priority;
  const body = (item.body ?? '').trim();
  const lines = [
    `Re-file ${item.id} (DD-043 migration). ${item.id} is in the archive now; a comment on it brings it back.`,
    `${title}`,
    [labels.length ? `labels: ${labels.join(', ')}` : null, priority ? `priority: ${priority}` : null].filter(Boolean).join(' · '),
    body ? (body.length > 600 ? body.slice(0, 600).trimEnd() + ` … (more in ${item.id})` : body) : '',
  ];
  return lines.filter((l) => l !== '').join('\n\n');
}

/** Counts for the dry run's table. */
export function counts(plan, liveDesigns) {
  const n = (f) => plan.items.filter(f).length;
  return {
    items: plan.items.length,
    openPlans: plan.plans.length,
    plansClosed: plan.closePlans.length,
    patched: plan.patches.length,
    relabelled: n((i) => i.patch?.labels),
    retitled: n((i) => i.patch?.title !== undefined),
    retyped: n((i) => i.patch?.type),
    priority: n((i) => i.patch?.priority),
    exploring: n((i) => i.patch?.exploring),
    stage: n((i) => i.patch?.stage),
    linked: n((i) => i.patch?.related),
    lostPlan: n((i) => i.lostPlan),
    designs: liveDesigns,
    designsArchived: plan.archiveDesigns.length,
    heap: plan.heap.length,
    expire: plan.expire.length,
    backlogLeft: n((i) => i.backlog && i.fate === 'kept'),
    unknownPrefixes: plan.unknownPrefixes.length,
    unknownPriorities: plan.unknownPriorities.length,
    stateMismatch: plan.stateMismatch.length,
  };
}

/**
 * Each item's last touch for the expiry. `state` is the state file of an earlier --apply: each
 * item's touch before the migration first wrote (touched), and the touch the migration's own patch
 * gave it (migrated). The original counts while the item's touch is one of those two. Any other
 * touch is a person's, after the first run, and counts as it is: a stale state file must not
 * archive an item somebody touched since.
 */
export function touchMap(items, state) {
  return Object.fromEntries(
    items.map((i) => {
      const now = i.updatedAt ?? i.createdAt ?? null;
      const before = state?.touched?.[i.id];
      if (before === undefined) return [i.id, now];
      return [i.id, now === before || now === state.migrated?.[i.id] ? before : now];
    }),
  );
}

/** What a dry run shows for one board, kept in its plan file: --apply writes only this. */
export function reviewed(plan) {
  return {
    patches: plan.patches.map((p) => ({ id: p.id, body: p.body })),
    closePlans: plan.closePlans,
    archiveDesigns: plan.archiveDesigns,
    captures: plan.captures.map((c) => c.id),
    heap: plan.heap,
    expire: plan.expire,
  };
}

const canon = (v) =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;

/**
 * The writes in `plan` that the reviewed dry run (`seen`, from reviewed()) did not show: a patch
 * it did not have or with another body, a plan, design, capture or archive it did not list. A
 * rerun after a partial failure writes a part of the reviewed plan, so it passes. Empty: apply.
 */
export function unreviewed(plan, seen) {
  const now = reviewed(plan);
  if (!seen) {
    const n = now.patches.length + now.closePlans.length + now.archiveDesigns.length + now.captures.length + now.heap.length + now.expire.length;
    return n ? [`${plan.slug}: not in the plan file, and ${n} writes`] : [];
  }
  const out = [];
  const bodies = new Map(seen.patches.map((p) => [p.id, JSON.stringify(canon(p.body))]));
  for (const p of now.patches) {
    if (!bodies.has(p.id)) out.push(`${plan.slug}: patch ${p.id} ${JSON.stringify(p.body)} was not in the dry run`);
    else if (bodies.get(p.id) !== JSON.stringify(canon(p.body))) out.push(`${plan.slug}: patch ${p.id} is ${JSON.stringify(p.body)} now, ${bodies.get(p.id)} in the dry run`);
  }
  for (const what of ['closePlans', 'archiveDesigns', 'captures', 'heap', 'expire']) {
    const ok = new Set(seen[what] ?? []);
    const extra = now[what].filter((id) => !ok.has(id));
    if (extra.length) out.push(`${plan.slug}: ${what} ${extra.join(' ')} not in the dry run`);
  }
  return out;
}
