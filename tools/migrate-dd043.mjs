#!/usr/bin/env node
// The one-time migration of every board to DD-043 (PLAN-007 TASK-044). It talks to the server's API
// only. The rules are in migrate-dd043-plan.mjs.
//
//   node tools/migrate-dd043.mjs [--server <url>] [--board <slug>]... [--apply]
//        [--out <dir>] [--now <iso>] [--quiet]
//
// The default is a dry run: it reads every board and prints what it would write, per board, with
// every open plan and its last activity, and a table at the end. --apply writes, board by board, in
// this order: item patches (labels, titles, types, priorities, exploring, stages, plan links), quiet
// plans closed (stage closed), designs to the archive, a capture per newer backlog item and then
// those items to the archive, and last the expiry: old backlog items to the archive. It stops on
// the first refused write and says which one.
//
// --out (default ~/pm-board-shots/pm2-migrate) holds the audit log of every write
// (apply-<time>.jsonl; a patch line has the item's values from before, to undo it) and one state file per board (state-<host>-<slug>.json). The state file keeps
// each item's last touch from before the first write, so a second run after a partial failure
// judges age as the first did: the patches touch updatedAt. A finished run, run again, writes nothing.
//
// The server and token come from ~/.config/pm/config.json (url, token), or PM_URL and PM_TOKEN,
// or --server. Writes need the server with PATCH type and POST designs/archive (6d828c3).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { counts, planBoard } from './migrate-dd043-plan.mjs';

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
const now = opt('--now') ? Date.parse(opt('--now')) : Date.now();
const out = opt('--out') ?? join(homedir(), 'pm-board-shots/pm2-migrate');
if (!server) fail('no server: pass --server or set url in ~/.config/pm/config.json');
if (apply && !token) fail('--apply needs a token (PM_TOKEN or ~/.config/pm/config.json)');

const host = new URL(server).host.replace(/[^\w.-]/g, '_');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const logPath = join(out, `apply-${stamp}.jsonl`);
if (apply) mkdirSync(out, { recursive: true });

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
  const line = { at: new Date().toISOString(), board: slug, method, path, body, ...(before ? { before } : {}) };
  appendFileSync(logPath, JSON.stringify({ ...line, phase: 'send' }) + '\n');
  const r = await fetch(server + path, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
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
  const [config, items, designs, plans, captures] = await Promise.all([
    get(`${b}/config`),
    get(`${b}/items?derived=true`),
    get(`${b}/designs`),
    get(`${b}/plans`),
    get(`${b}/captures?all=true`),
  ]);
  return { slug, config, items, designs, plans, captures };
}

function statePath(slug) {
  return join(out, `state-${host}-${slug}.json`);
}

/** The first apply saves each live item's last touch; later runs read it back. */
function originalTouch(slug, board) {
  const path = statePath(slug);
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')).touched;
  const touched = Object.fromEntries(board.items.map((i) => [i.id, i.updatedAt ?? i.createdAt ?? null]));
  if (apply) writeFileSync(path, JSON.stringify({ server, slug, savedAt: new Date(now).toISOString(), touched }, null, 1));
  return touched;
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
  const b = `/api/boards/${plan.slug}`;
  for (const { id, body, before } of plan.patches) await write(plan.slug, 'PATCH', `${b}/items/${id}`, body, before);
  // Closed, not archived: the plan stays readable, and reads as resolved, not as finished.
  for (const id of plan.closePlans) await write(plan.slug, 'PATCH', `${b}/plans/${id}`, { stage: 'closed' }, { stage: plan.plans.find((x) => x.id === id).stage });
  if (plan.archiveDesigns.length) await write(plan.slug, 'POST', `${b}/designs/archive`, { ids: plan.archiveDesigns });
  for (const c of plan.captures) await write(plan.slug, 'POST', `${b}/captures`, { text: c.text, session: 'dd043-migration' });
  if (plan.heap.length) await write(plan.slug, 'POST', `${b}/items/archive`, { ids: plan.heap });
  // Last: the expiry, judged before the patches touched anything, with the new flags.
  if (plan.expire.length) await write(plan.slug, 'POST', `${b}/items/archive`, { ids: plan.expire });
}

try {
  const wanted = many('--board');
  const boards = wanted.length ? wanted : (await get('/api/boards')).map((x) => x.slug);
  console.log(`migrate-dd043 ${apply ? 'APPLY' : 'dry run'} against ${server}, ${new Date(now).toISOString()}, boards: ${boards.join(', ')}`);
  if (apply) {
    console.log(`audit log: ${logPath}`);
    // The server must have PATCH type and designs/archive: an empty archive writes nothing.
    await write('-', 'POST', `/api/boards/${boards[0]}/designs/archive`, { ids: [] }).catch((e) => {
      if (/ -> 40[45]:/.test(e.message)) throw new Error(`the server has no POST designs/archive (deploy 6d828c3 or later first)\n${e.message}`);
      throw e;
    });
  }
  const table = [];
  for (const slug of boards) {
    const board = await readBoard(slug);
    const plan = planBoard(board, { now, originalTouch: originalTouch(slug, board) });
    const c = counts(plan, board.designs.length);
    printPlan(plan, c);
    if (apply) {
      await applyPlan(plan);
      const after = planBoard(await readBoard(slug), { now, originalTouch: originalTouch(slug, board) });
      const left = after.patches.length + after.closePlans.length + after.archiveDesigns.length + after.captures.length + after.heap.length + after.expire.length;
 console.log(`  applied: ${plan.patches.length} patches, ${plan.closePlans.length} plans closed, ${plan.archiveDesigns.length} designs, ${plan.captures.length} captures, ${plan.heap.length + plan.expire.length} items archived; a second run would write ${left}`);
    }
    table.push({ slug, ...c });
  }
  console.log('\n| board | items | plans closed | patched | labels | titles | retyped | priority | exploring | stage | linked | lost plan | designs archived | heap | expired | backlog left | unknown prefixes | unknown priorities |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const t of table) {
    console.log(`| ${t.slug} | ${t.items} | ${t.plansClosed}/${t.openPlans} | ${t.patched} | ${t.relabelled} | ${t.retitled} | ${t.retyped} | ${t.priority} | ${t.exploring} | ${t.stage} | ${t.linked} | ${t.lostPlan} | ${t.designsArchived}/${t.designs} | ${t.heap} | ${t.expire} | ${t.backlogLeft} | ${t.unknownPrefixes} | ${t.unknownPriorities} |`);
  }
} catch (e) {
  fail(e.message);
}
