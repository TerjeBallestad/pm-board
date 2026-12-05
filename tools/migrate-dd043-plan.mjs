// The DD-043 migration's rules, as pure functions: given one board as the API reads it, what to
// write. migrate-dd043.mjs reads the board, prints this plan (dry run) or applies it.
//
// Per live item: a known [word] title prefix becomes a label and leaves the title; a concern or a
// gap becomes an issue with a label (the key stays); an old priority word becomes urgent, high,
// normal or low; an open item in the exploring stage, or labelled grill or probe, gets the exploring
// flag; the stages exploring, sdd and planned become inbox (states are derived now, DD-043 opinion
// 8). Designs go to the archive, except one an open plan names in sddId. Then the backlog: an open
// issue in no plan that nobody touched for 14 days goes to the archive; a newer one goes to the
// triage heap as a capture and to the archive, so triage can file it again with better words.

export const DAYS = 14;
export const SESSION = 'dd043-migration';

/** cli/triage/TRIAGE.md's label set. */
export const LABELS = ['bug', 'security', 'perf', 'debt', 'polish', 'idea', 'research', 'grill', 'probe'];

/**
 * Title prefix word (lowercase) to labels. `proposed` marks a mapping that is not in TRIAGE.md's
 * words: Terje confirms it before the live run. A word not here stays in the title and is listed.
 */
export const PREFIXES = {
  // An issue is work by default: [task] says nothing a label would.
  task: { labels: [] },
  ...Object.fromEntries(LABELS.map((l) => [l, { labels: [l] }])),
  feature: { labels: ['idea'], proposed: true },
  defect: { labels: ['bug'], proposed: true },
  fix: { labels: ['bug'], proposed: true },
  robustness: { labels: ['bug'], proposed: true },
  gap: { labels: ['bug'], proposed: true },
};

/** Item type to the label it keeps as an issue (DD-043 opinion 10: concerns and gaps go). */
export const TYPES = {
  concern: { label: 'research', proposed: true },
  gap: { label: 'bug', proposed: true },
};

/** Old priority word (lowercase) to DD-043's four. TRIAGE.md names critical, medium and feature. */
export const PRIORITIES = {
  critical: { to: 'urgent' },
  medium: { to: 'normal' },
  feature: { to: 'low' },
  // DD-043 opinion 9: low is an idea or polish.
  polish: { to: 'low', proposed: true },
  flavor: { to: 'low', proposed: true },
  p1: { to: 'high', proposed: true },
  p2: { to: 'normal', proposed: true },
  // Categories, not priorities: normal is the default.
  balance: { to: 'normal', proposed: true },
  robustness: { to: 'normal', proposed: true },
  task: { to: 'normal', proposed: true },
};
const PRIORITY_WORDS = ['urgent', 'high', 'normal', 'low'];

const PREFIX = /^\s*\[([A-Za-z][\w-]*)\]\s*[:\-–—]?\s*/;

/** Strips known [word] prefixes from the front of a title. Stops at the first unknown one. */
export function splitTitle(title) {
  let rest = title ?? '';
  const labels = [];
  const words = [];
  let unknown = null;
  let proposed = false;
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
    proposed ||= !!rule.proposed;
    rest = next;
  }
  return { title: rest, labels, words, unknown, proposed };
}

/** The priority to write, or undefined to leave it. `unknown` names a word with no rule. */
export function mapPriority(p) {
  if (p === null || p === undefined || p === '') return {};
  const w = String(p).toLowerCase();
  if (PRIORITY_WORDS.includes(w)) return w === p ? {} : { to: w };
  const rule = PRIORITIES[w];
  return rule ? { to: rule.to, proposed: !!rule.proposed } : { unknown: String(p) };
}

const uniq = (a) => [...new Set(a)];
const touched = (i) => i.updatedAt ?? i.createdAt ?? null;

/**
 * The plan for one board. `board`: { slug, config, items (GET items?derived=true), designs, plans,
 * captures (GET captures?all=true) }. `now`: ms. `originalTouch`: key to the time an item was last
 * touched before the migration first wrote to it (the state file), so a rerun after a partial
 * failure judges age as the first run did.
 */
export function planBoard(board, { now = Date.now(), days = DAYS, originalTouch = {} } = {}) {
  const entityTypes = board.config?.entityTypes ?? {};
  const permanent = new Set(
    Object.entries(entityTypes)
      .filter(([, m]) => m && m.sweep === false)
      .map(([prefix, m]) => String(m.label ?? prefix).toLowerCase()),
  );
  const openPlans = (board.plans ?? []).filter((p) => p.stage !== 'done' && p.stage !== 'closed');
  const sddOfOpenPlan = new Map(openPlans.filter((p) => p.sddId).map((p) => [p.sddId, p.id]));
  // An item in an open plan's design works under that plan: related gets the plan, so it reads active.
  const planViaDesign = new Map();
  for (const d of board.designs ?? []) {
    const plan = sddOfOpenPlan.get(d.id);
    if (!plan) continue;
    for (const k of d.itemIds ?? []) if (!planViaDesign.has(k)) planViaDesign.set(k, plan);
  }

  const items = [];
  const unknownPrefixes = [];
  const unknownPriorities = [];
  for (const item of board.items ?? []) {
    const patch = {};
    const notes = [];
    const open = item.stage !== 'done';
    let labels = [...(item.labels ?? [])];

    const t = splitTitle(item.title);
    if (t.words.length) {
      patch.title = t.title;
      labels.push(...t.labels);
      notes.push(`prefix ${t.words.map((w) => `[${w}]`).join(' ')}${t.proposed ? ' (proposed)' : ''}`);
    }
    if (t.unknown) unknownPrefixes.push({ id: item.id, word: t.unknown, title: item.title });

    const retype = TYPES[item.type];
    if (retype) {
      patch.type = 'issue';
      labels.push(retype.label);
      notes.push(`${item.type} -> issue${retype.proposed ? ' (proposed)' : ''}`);
    }

    const pr = mapPriority(item.priority);
    if (pr.to) {
      patch.priority = pr.to;
      notes.push(`priority ${item.priority} -> ${pr.to}${pr.proposed ? ' (proposed)' : ''}`);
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

    let activeAfter = item.state === 'active';
    const viaDesign = planViaDesign.get(item.id);
    if (open && item.state === 'backlog' && viaDesign) {
      patch.related = uniq([...(item.related ?? []), viaDesign]);
      activeAfter = true;
      notes.push(`related += ${viaDesign} (in its design)`);
    }

    // The backlog after the mapping: the expiry's rule (BoardFacts.Expires), with the new flags.
    const type = patch.type ?? item.type;
    const priority = (patch.priority ?? item.priority ?? '').toLowerCase();
    const exploring = wantsExploring || flagged;
    const urgent = priority === 'urgent' || priority === 'critical';
    const questions = (item.questions ?? []).length > 0;
    const nextUp = !!item.nextUp;
    const backlog = item.state === 'backlog' && !activeAfter && !permanent.has(type);
    const at = originalTouch[item.id] ?? touched(item);
    let fate = 'kept';
    let spared = null;
    if (backlog) {
      spared = exploring ? 'exploring' : urgent || questions ? 'needs you' : nextUp ? 'next up' : !at ? 'no time' : null;
      if (!spared) fate = now - Date.parse(at) > days * 86400000 ? 'expire' : 'heap';
    }
    items.push({
      id: item.id,
      // What a patch replaces, for the audit log: enough to undo it through the API.
      before: { title: item.title, type: item.type, priority: item.priority ?? null, stage: item.stage, labels: item.labels ?? [], exploring: item.stage === 'exploring' ? null : !!item.exploring, related: item.related ?? [] },
      patch: Object.keys(patch).length ? patch : null,
      notes,
      state: item.state,
      backlog,
      spared,
      fate,
      touched: at,
    });
  }

  const designs = (board.designs ?? []).map((d) => ({
    id: d.id,
    title: d.title,
    stage: d.stage,
    keep: sddOfOpenPlan.get(d.id) ?? null,
  }));

  const markers = new Set(
    (board.captures ?? []).map((c) => /^Re-file ([A-Z]+-\d+) \(DD-043 migration\)/.exec(c.text ?? '')?.[1]).filter(Boolean),
  );
  const heap = items.filter((i) => i.fate === 'heap');
  const captures = heap
    .filter((i) => !markers.has(i.id))
    .map((i) => ({ id: i.id, text: captureText(i, board.items.find((x) => x.id === i.id)) }));

  return {
    slug: board.slug,
    items,
    patches: items.filter((i) => i.patch).map((i) => ({ id: i.id, body: i.patch, before: i.before })),
    archiveDesigns: designs.filter((d) => !d.keep).map((d) => d.id),
    keptDesigns: designs.filter((d) => d.keep),
    captures,
    heap: heap.map((i) => i.id),
    expire: items.filter((i) => i.fate === 'expire').map((i) => i.id),
    unknownPrefixes,
    unknownPriorities,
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
    patched: plan.patches.length,
    relabelled: n((i) => i.patch?.labels),
    retitled: n((i) => i.patch?.title !== undefined),
    retyped: n((i) => i.patch?.type),
    priority: n((i) => i.patch?.priority),
    exploring: n((i) => i.patch?.exploring),
    stage: n((i) => i.patch?.stage),
    linked: n((i) => i.patch?.related),
    designs: liveDesigns,
    designsArchived: plan.archiveDesigns.length,
    heap: plan.heap.length,
    expire: plan.expire.length,
    backlogLeft: n((i) => i.backlog && i.fate === 'kept'),
    unknownPrefixes: plan.unknownPrefixes.length,
    unknownPriorities: plan.unknownPriorities.length,
  };
}
