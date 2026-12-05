#!/usr/bin/env node
// The one-time migration of every board to DD-043 (PLAN-007 TASK-044). It talks to the server's API
// only. The rules are in migrate-dd043-plan.mjs.
//
//   node tools/migrate-dd043.mjs [--server <url>] [--board <slug>]... [--out <dir>] [--now <iso>] [--quiet]
//   node tools/migrate-dd043.mjs --apply --plan <plan file> [--server <url>] [--board <slug>]... [--out <dir>]
//
// The default is a dry run: it reads every board and prints what it would write, per board, with
// every open plan and its last activity, and a table at the end. It writes nothing to the server.
// It saves what it would write in a plan file (plan-<host>-<time>.json in --out) and names it.
//
// --apply writes only what that reviewed dry run showed. It reads every board again with the dry
// run's time (or --now), and refuses before any write when a write is not in the plan file: a
// board changed, or a day passed and more items crossed 14 days. Then run a new dry run. It
// writes board by board, in this order: item patches (labels, titles, types, priorities,
// exploring, stages, plan links), quiet plans closed (stage closed), designs to the archive, a
// capture per newer backlog item and then those items to the archive, and last the expiry: old
// backlog items to the archive. Before the two archive steps it reads the board again and leaves
// alone an item that somebody touched during the run. It stops on the first refused write and
// says which one.
//
// --out (default ~/pm-board-shots/pm2-migrate) holds the plan files, the audit log of every write
// (apply-<time>.jsonl; a patch line has the item's values from before, to undo it) and one state
// file per board (state-<host>-<slug>.json). The state file keeps each item's last touch from
// before the first write, and the touch the migration's own patch gave it: the patches touch
// updatedAt, so a second run after a partial failure judges age as the first did. A person's touch
// after that counts as it is. With no state file but earlier writes to the board in an audit log
// in --out, --apply refuses: the ages are lost. A finished run, run again, writes nothing.
//
// The server and token come from ~/.config/pm/config.json (url, token), or PM_URL and PM_TOKEN,
// or --server. Writes need the server with PATCH type and POST designs/archive (6d828c3).
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { counts, planBoard, reviewed, touchMap, unreviewed } from './migrate-dd043-plan.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const many = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));

let cfg = {};
try {
  cfg = JSON.parse(readFileSync(join(homedir(), '.config/pm/config.json'), 'utf8'));
} catch {
  /* no config: flags and env */
}
const server = (opt('--server') ?? process.env.PM_URL ?? cfg.url ?? '').replace(/\/$/, '');
const token = process.env.PM_TOKEN ?? cfg.token;
const apply = flag('--apply');
const quiet = flag('--quiet');
const out = opt('--out') ?? join(homedir(), 'pm-board-shots/pm2-migrate');
if (!server) fail('no server: pass --server or set url in ~/.config/pm/config.json');
if (apply && !token) fail('--apply needs a token (PM_TOKEN or ~/.config/pm/config.json)');
if (apply && !opt('--plan')) fail('--apply needs --plan <file>: the plan file of the dry run you reviewed');
let planFile = null;
if (opt('--plan')) {
  try {
    planFile = JSON.parse(readFileSync(opt('--plan'), 'utf8'));
  } catch (e) {
    fail(`cannot read the plan file ${opt('--plan')}: ${e.message}`);
  }
  if (planFile.server !== server) fail(`the plan file is for ${planFile.server}, not ${server}`);
}
// --apply judges age at the dry run's time, so it writes what the dry run showed.
const now = opt('--now') ? Date.parse(opt('--now')) : planFile ? Date.parse(planFile.now) : Date.now();
if (Number.isNaN(now)) fail('--now is not a time');

const host = new URL(server).host.replace(/[^\w.-]/g, '_');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const logPath = join(out, `apply-${stamp}.jsonl`);
mkdirSync(out, { recursive: true });

function fail(msg) {
  console.error(`migrate-dd043: ${msg}`);
  process.exit(1);
}

async function get(path) {
  const r = await fetch(server + path);
  if (!r.ok) throw new Error(`GET ${path} -> ${r.status}: ${await r.text()}`);
  return r.json();
}

/** One write, logged before and after. A refusal stops the run. */
async function write(slug, method, path, body, before) {
  const line = { at: new Date().toISOString(), server, board: slug, method, path, body, ...(before ? { before } : {}) };
  appendFileSync(logPath, JSON.stringify({ ...line, phase: 'send' }) + '\n');
  let r;
  try {
    r = await fetch(server + path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    // The write may or may not have landed. A rerun reads the board again and writes what is left.
    throw new Error(`${slug}: ${method} ${path} ${JSON.stringify(body)}: no answer (${e.cause?.message ?? e.message})\nAudit log: ${logPath}`);
  }
  const text = await r.text();
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = text;
  }
  appendFileSync(logPath, JSON.stringify({ ...line, phase: 'done', status: r.status, answer }) + '\n');
  if (!r.ok) {
    const why = typeof answer === 'object' && answer?.error ? answer.error : text.slice(0, 300);
    throw new Error(`${slug}: ${method} ${path} ${JSON.stringify(body)} -> ${r.status}: ${why}\nAudit log: ${logPath}`);
  }
  return answer;
}

async function readBoard(slug) {
  const b = `/api/boards/${slug}`;
  const [config, items, rawItems, designs, plans, captures] = await Promise.all([
    get(`${b}/config`),
    get(`${b}/items?derived=true`),
    get(`${b}/items`),
    get(`${b}/designs`),
    get(`${b}/plans`),
    get(`${b}/captures?all=true`),
  ]);
  return { slug, config, items, rawItems, designs, plans, captures };
}

function statePath(slug) {
  return join(out, `state-${host}-${slug}.json`);
}

const states = new Map();
function saveState(state) {
  writeFileSync(statePath(state.slug), JSON.stringify(state, null, 1));
}

/** Earlier writes to this board on this server, in the audit logs in --out. */
function earlierWrites(slug) {
  let n = 0;
  for (const f of readdirSync(out).filter((x) => /^apply-.*\.jsonl$/.test(x))) {
    for (const l of readFileSync(join(out, f), 'utf8').split('\n')) {
      if (!l.trim()) continue;
      let e;
      try {
        e = JSON.parse(l);
      } catch {
        continue;
      }
      if (e.phase === 'done' && e.board === slug && (e.server ?? server) === server && e.status < 400) n++;
    }
  }
  return n;
}

/**
 * The board's state file: read back, or (on the first --apply) made from the board as it is now,
 * and saved before the first write. A dry run makes none and uses one only if an earlier --apply left it.
 */
function boardState(slug, board) {
  if (states.has(slug)) return states.get(slug);
  const path = statePath(slug);
  let state = null;
  if (existsSync(path)) {
    state = JSON.parse(readFileSync(path, 'utf8'));
    if (state.server !== server) fail(`${path} is for ${state.server}, not ${server}`);
    state.migrated ??= {};
  } else if (apply) {
    const earlier = earlierWrites(slug);
    if (earlier) fail(`${slug}: no state file ${path}, but the audit logs in ${out} have ${earlier} earlier writes to it. The patches moved updatedAt, so ages are lost. Restore the state file, or find out what happened, before you run again.`);
    // Saved once the plan file check passes, before the first write: a refused run leaves none.
    state = { server, slug, savedAt: new Date().toISOString(), touched: Object.fromEntries(board.items.map((i) => [i.id, i.updatedAt ?? i.createdAt ?? null])), migrated: {} };
  }
  states.set(slug, state);
  return state;
}

function planOf(board) {
  return planBoard(board, { now, originalTouch: touchMap(board.items, boardState(board.slug, board)) });
}

function printPlan(plan, c) {
  const p = (s) => console.log(s);
  p(`\n== ${plan.slug}: ${c.items} live items, ${c.designs} live designs, ${c.openPlans} open plans`);
  if (plan.stateMismatch.length) p(`  WARNING state check: ${plan.stateMismatch.map((m) => `${m.id} server ${m.server}, tool ${m.tool}`).join('; ')}`);
  p(`  plans closed        ${c.plansClosed} of ${c.openPlans} open (no activity for 30 days)`);
  for (const pl of plan.plans) p(`    ${pl.close ? 'close' : 'keep '}  ${pl.id.padEnd(9)} last ${pl.last ? pl.last.slice(0, 10) : 'none      '}  ${pl.why.padEnd(13)} ${pl.stage.padEnd(8)} ${(pl.title ?? '').slice(0, 70)}`);
  p(`  items to patch      ${c.patched}`);
  p(`    labels set        ${c.relabelled}`);
  p(`    titles stripped   ${c.retitled}`);
  p(`    retyped to issue  ${c.retyped}`);
  p(`    priority mapped   ${c.priority}`);
  p(`    exploring set     ${c.exploring}`);
  p(`    stage -> inbox    ${c.stage}`);
  p(`    linked to a plan  ${c.linked}  (in an open plan's design)`);
  p(`  items that lose their plan  ${c.lostPlan}  (active before, backlog once its plan closes)`);
  p(`  designs archived    ${c.designsArchived}${plan.keptDesigns.length ? `  (kept: ${plan.keptDesigns.map((d) => `${d.id} for ${d.keep}`).join(', ')})` : ''}`);
  p(`  newer -> heap       ${c.heap}  (a capture each, then archived)`);
  p(`  expired -> archive  ${c.expire}`);
  const spared = {};
  for (const i of plan.items.filter((x) => x.backlog && x.fate === 'kept')) spared[i.spared] = (spared[i.spared] ?? 0) + 1;
  p(`  left in backlog     ${c.backlogLeft}  ${JSON.stringify(spared)}`);
  const words = (list) => {
    const m = {};
    for (const u of list) (m[u.word] ??= []).push(u.id);
    return Object.entries(m).map(([w, ids]) => `${w} (${ids.length}: ${ids.slice(0, 6).join(' ')}${ids.length > 6 ? ' ...' : ''})`).join('; ') || 'none';
  };
  p(`  unknown prefixes    ${words(plan.unknownPrefixes)}`);
  p(`  unknown priorities  ${words(plan.unknownPriorities)}`);
  if (quiet) return;
  const sample = plan.items.filter((i) => i.patch?.title !== undefined || i.patch?.type).slice(0, 6);
  if (sample.length) p('  sample:');
  for (const i of sample) {
    p(`    ${i.id}  "${i.before.title}"`);
    p(`      -> "${i.patch.title ?? i.before.title}"  labels [${(i.patch.labels ?? i.before.labels).join(', ')}]${i.patch.type ? `  type ${i.before.type} -> issue` : ''}${i.patch.exploring ? '  exploring' : ''}${i.patch.priority ? `  priority ${i.before.priority} -> ${i.patch.priority}` : ''}`);
  }
  const list = (name, ids) => ids.length && p(`  ${name}: ${ids.join(' ')}`);
  list('heap', plan.heap);
  list('expire', plan.expire);
  list('designs archived', plan.archiveDesigns);
}

async function applyPlan(plan) {
  const slug = plan.slug;
  const b = `/api/boards/${slug}`;
  const state = states.get(slug);
  for (const { id, body, before } of plan.patches) {
    const answer = await write(slug, 'PATCH', `${b}/items/${id}`, body, before);
    // The touch this patch gave the item: a rerun reads it as the migration's, not a person's.
    if (answer?.updatedAt) {
      state.migrated[id] = answer.updatedAt;
      saveState(state);
    }
  }
  // Closed, not archived: the plan stays readable, and reads as resolved, not as finished.
  for (const id of plan.closePlans) {
    const p = plan.plans.find((x) => x.id === id);
    await write(slug, 'PATCH', `${b}/plans/${id}`, { stage: 'closed' }, { stage: p.stage, updatedAt: p.updatedAt });
  }
  // Live designs: their archived_at was null. No route takes one back; the database can.
  if (plan.archiveDesigns.length) await write(slug, 'POST', `${b}/designs/archive`, { ids: plan.archiveDesigns });
  for (const c of plan.captures) await write(slug, 'POST', `${b}/captures`, { text: c.text, session: 'dd043-migration' });
  // Read the board again: an item somebody touched during the run is left alone.
  const fresh = planOf(await readBoard(slug));
  const heap = plan.heap.filter((id) => fresh.heap.includes(id));
  const expire = plan.expire.filter((id) => fresh.expire.includes(id));
  const left = [...plan.heap, ...plan.expire].filter((id) => !heap.includes(id) && !expire.includes(id));
  if (left.length) console.log(`  left alone, changed during the run: ${left.join(' ')}`);
  if (heap.length) await write(slug, 'POST', `${b}/items/archive`, { ids: heap });
  // Last: the expiry, judged by the touch from before the migration, with the new flags.
  if (expire.length) await write(slug, 'POST', `${b}/items/archive`, { ids: expire });
  return { heap, expire, left };
}

try {
  const known = (await get('/api/boards')).map((x) => x.slug);
  const wanted = many('--board');
  const missing = wanted.filter((x) => !known.includes(x));
  if (missing.length) fail(`no board ${missing.join(', ')} on ${server}`);
  const boards = wanted.length ? wanted : known;
  console.log(`migrate-dd043 ${apply ? 'APPLY' : 'dry run'} against ${server}, ${new Date(now).toISOString()}, boards: ${boards.join(', ')}`);

  // Read and plan every board before any write.
  const planned = [];
  for (const slug of boards) {
    const board = await readBoard(slug);
    const plan = planOf(board);
    planned.push({ slug, board, plan, c: counts(plan, board.designs.length) });
  }
  for (const { plan, c } of planned) printPlan(plan, c);

  if (!apply) {
    const path = join(out, `plan-${host}-${stamp}.json`);
    writeFileSync(path, JSON.stringify({ server, now: new Date(now).toISOString(), boards: Object.fromEntries(planned.map((x) => [x.slug, reviewed(x.plan)])) }, null, 1));
    console.log(`\nplan file: ${path}\nTo apply what this dry run shows: --apply --plan ${path}`);
  } else {
    const problems = planned.flatMap(({ slug, plan }) => unreviewed(plan, planFile.boards?.[slug]));
    if (problems.length) fail(`writes the dry run did not show; nothing written. Run a new dry run and review it.\n  ${problems.join('\n  ')}`);
    for (const state of states.values()) if (state && !existsSync(statePath(state.slug))) saveState(state);
    console.log(`\naudit log: ${logPath}`);
    // The server must have PATCH type and designs/archive (one commit): an empty archive writes nothing.
    await write('-', 'POST', `/api/boards/${boards[0]}/designs/archive`, { ids: [] }).catch((e) => {
      if (/ -> 40[45]:/.test(e.message)) throw new Error(`the server has no POST designs/archive (deploy 6d828c3 or later first)\n${e.message}`);
      throw e;
    });
    for (const { slug, plan } of planned) {
      const done = await applyPlan(plan);
      const after = planOf(await readBoard(slug));
      const left = after.patches.length + after.closePlans.length + after.archiveDesigns.length + after.captures.length + after.heap.length + after.expire.length;
      console.log(`  ${slug} applied: ${plan.patches.length} patches, ${plan.closePlans.length} plans closed, ${plan.archiveDesigns.length} designs, ${plan.captures.length} captures, ${done.heap.length + done.expire.length} items archived; a second run would write ${left}`);
    }
  }

  console.log('\n| board | items | plans closed | patched | labels | titles | retyped | priority | exploring | stage | linked | lost plan | designs archived | heap | expired | backlog left | unknown prefixes | unknown priorities |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const { slug, c: t } of planned) {
    console.log(`| ${slug} | ${t.items} | ${t.plansClosed}/${t.openPlans} | ${t.patched} | ${t.relabelled} | ${t.retitled} | ${t.retyped} | ${t.priority} | ${t.exploring} | ${t.stage} | ${t.linked} | ${t.lostPlan} | ${t.designsArchived}/${t.designs} | ${t.heap} | ${t.expire} | ${t.backlogLeft} | ${t.unknownPrefixes} | ${t.unknownPriorities} |`);
  }
} catch (e) {
  fail(e.message);
}
