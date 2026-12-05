// The DD-043 migration (PLAN-007 TASK-044).
//
//   node --test tools/migrate-dd043.test.mjs
//   PMB_PG=postgres://pm_board:pm_board@localhost:55433/pm_board node --test tools/migrate-dd043.test.mjs
//
// The rules run without a server. With PMB_PG set, a 0.x fixture board that holds every case is
// imported there under a new slug (nothing is wiped), migrated through a real server, checked, and
// migrated again to see that the second run writes nothing. Build the server first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lastActivity, mapPriority, planBoard, reviewed, splitTitle, touchMap, unreviewed } from './migrate-dd043-plan.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const NOW = '2026-06-01T12:00:00.000Z';
const OLD = '2026-01-01T10:00:00.000Z';
const NEW = '2026-05-25T10:00:00.000Z';

test('a title loses its known prefixes and keeps an unknown one', () => {
  assert.deepEqual(splitTitle('[grill] Should X?'), { title: 'Should X?', labels: ['grill'], words: ['grill'], unknown: null });
  assert.deepEqual(splitTitle('[TASK] [polish]: Sort the list').title, 'Sort the list');
  assert.deepEqual(splitTitle('[TASK] [polish]: Sort the list').labels, ['polish']);
  assert.deepEqual(splitTitle('[robustness] A pipe splits a row').labels, ['bug']);
  assert.deepEqual(splitTitle('[void] created in error'), { title: '[void] created in error', labels: [], words: [], unknown: 'void' });
  assert.equal(splitTitle('[task]').title, '[task]', 'a title that is only a prefix keeps it');
  assert.equal(splitTitle('Fix [bug] in the middle').title, 'Fix [bug] in the middle');
});

test('old priority words map to the four, and unknown ones are named', () => {
  assert.deepEqual(mapPriority('critical'), { to: 'urgent' });
  assert.deepEqual(mapPriority('medium'), { to: 'normal' });
  assert.deepEqual(mapPriority('feature'), { to: 'low' });
  assert.deepEqual(mapPriority('P1'), { to: 'high' });
  assert.deepEqual(mapPriority('Flavor'), { to: 'low' });
  assert.deepEqual(mapPriority('High'), { to: 'high' });
  assert.deepEqual(mapPriority('high'), {});
  assert.deepEqual(mapPriority(null), {});
  assert.deepEqual(mapPriority('zzz'), { unknown: 'zzz' });
});

const item = (id, o = {}) => ({ id, type: 'issue', title: id, stage: 'inbox', state: 'backlog', updatedAt: OLD, ...o });

test('the expiry is judged with the new flags and the age from before the migration', () => {
  const board = {
    slug: 'b',
    config: { entityTypes: { DD: { label: 'Decision', sweep: false } } },
    items: [
      item('SB-001', { title: '[probe] How does it feel', updatedAt: '2026-04-15T12:00:00.000Z' }),
      item('SB-002', { priority: 'critical' }),
      item('SB-003'),
      item('SB-004', { updatedAt: NEW }),
      item('SB-005', { updatedAt: NOW }),
      item('DD-001', { type: 'decision' }),
      item('SB-006', { stage: 'done', state: 'done', title: '[grill] Old one' }),
      item('SB-007', { nextUp: { reason: 'r' } }),
      item('SB-008', { questions: ['Q-001'] }),
      // Exploring: 60 days. SB-009 is 30 days old, SB-010 61.
      item('SB-009', { title: '[grill] Young question', updatedAt: '2026-05-02T12:00:00.000Z' }),
      item('SB-010', { exploring: true, updatedAt: '2026-03-31T11:00:00.000Z' }),
    ],
    designs: [],
    plans: [],
    captures: [],
  };
  // SB-005 looks fresh because a first run touched it; the state file says it was old.
  const plan = planBoard(board, { now: Date.parse(NOW), originalTouch: { 'SB-005': OLD } });
  const fate = Object.fromEntries(plan.items.map((i) => [i.id, i.fate === 'kept' ? i.spared ?? i.state : i.fate]));
  assert.deepEqual(fate, {
    'SB-001': 'exploring',
    'SB-002': 'needs you',
    'SB-003': 'expire',
    'SB-004': 'heap',
    'SB-005': 'expire',
    'DD-001': 'backlog',
    'SB-006': 'done',
    'SB-007': 'next up',
    'SB-008': 'needs you',
    'SB-009': 'exploring',
    'SB-010': 'expire',
  });
  assert.equal(plan.items.find((i) => i.id === 'SB-006').patch.exploring, undefined, 'a done item is not exploring');
  assert.deepEqual(plan.captures.map((c) => c.id), ['SB-004']);
  assert.match(plan.captures[0].text, /^Re-file SB-004 \(DD-043 migration\)/);
  // A capture made by an earlier run is not made again.
  const again = planBoard({ ...board, captures: [{ text: plan.captures[0].text }] }, { now: Date.parse(NOW), originalTouch: { 'SB-005': OLD } });
  assert.deepEqual(again.captures, []);
  assert.deepEqual(again.heap, ['SB-004']);
});

test('an open plan quiet for 30 days is closed, and its items and design follow', () => {
  const task = (id, o = {}) => ({ id, title: id, status: 'pending', steps: [], progressNotes: [], ...o });
  const board = {
    slug: 'pm-board-cli',
    config: {},
    items: [
      item('SB-001', { state: 'active' }),
      item('SB-002', { state: 'active', related: ['PLAN-002'] }),
      item('SB-003', { state: 'active', taskId: 'TASK-005' }),
      item('SB-004', { state: 'backlog' }),
    ],
    designs: [{ id: 'SDD-001', itemIds: [] }, { id: 'SDD-002', itemIds: ['SB-004'] }],
    plans: [
      // Quiet since January: closed. Its task names SB-001, which then expires.
      { id: 'PLAN-001', stage: 'planned', sddId: 'SDD-001', updatedAt: OLD, tasks: [task('TASK-001', { description: 'Fixes SB-001.' })] },
      // The plan is old, but a progress note is 10 days old: recent.
      { id: 'PLAN-002', stage: 'planned', sddId: 'SDD-002', updatedAt: OLD, tasks: [task('TASK-002', { progressNotes: [{ text: 'x', timestamp: '2026-05-22T12:00:00.000Z' }] })] },
      // Old, but Terje keeps it.
      { id: 'PLAN-005', stage: 'planned', updatedAt: OLD, tasks: [task('TASK-005')] },
      { id: 'PLAN-009', stage: 'done', updatedAt: OLD, tasks: [] },
    ],
    captures: [],
  };
  const plan = planBoard(board, { now: Date.parse(NOW) });
  assert.deepEqual(plan.stateMismatch, []);
  assert.deepEqual(plan.plans.map((p) => [p.id, p.close, p.why]), [['PLAN-001', true, 'quiet'], ['PLAN-002', false, 'recent'], ['PLAN-005', false, 'kept by Terje']]);
  assert.deepEqual(plan.closePlans, ['PLAN-001']);
  assert.equal(lastActivity(board.plans[1]), '2026-05-22T12:00:00.000Z');
  // A comment on the plan is activity too.
  assert.equal(lastActivity({ ...board.plans[0], comments: [{ text: 'still on', createdAt: '2026-05-30T12:00:00.000Z' }] }), '2026-05-30T12:00:00.000Z');
  const by = Object.fromEntries(plan.items.map((i) => [i.id, i]));
  assert.deepEqual([by['SB-001'].lostPlan, by['SB-001'].fate], [true, 'expire']);
  assert.equal(by['SB-002'].state, 'active');
  assert.equal(by['SB-003'].state, 'active');
  // SB-004 is in the design of a plan that stays open: it is linked to it.
  assert.deepEqual([by['SB-004'].state, by['SB-004'].patch.related], ['active', ['PLAN-002']]);
  assert.deepEqual(plan.archiveDesigns, ['SDD-001']);
  // A board's own state reading that differs from the server's is reported.
  const odd = planBoard({ ...board, items: [item('SB-007', { state: 'active' })] }, { now: Date.parse(NOW) });
  assert.deepEqual(odd.stateMismatch, [{ id: 'SB-007', server: 'active', tool: 'backlog' }]);
});

test('age: the touch from before the first run, unless a person touched the item since', () => {
  const state = { touched: { 'SB-001': OLD, 'SB-002': OLD, 'SB-003': OLD }, migrated: { 'SB-001': NEW, 'SB-003': NEW } };
  const items = [
    item('SB-001', { updatedAt: NEW }), // the migration's own patch
    item('SB-002', { updatedAt: NEW }), // a person, after the first run: no patch of the migration
    item('SB-003', { updatedAt: NOW }), // patched by the migration, then touched by a person
    item('SB-004', { updatedAt: NEW }), // new since the first run
    item('SB-005', { updatedAt: undefined, createdAt: OLD }),
  ];
  assert.deepEqual(touchMap(items, state), { 'SB-001': OLD, 'SB-002': NEW, 'SB-003': NOW, 'SB-004': NEW, 'SB-005': OLD });
  assert.deepEqual(touchMap(items, null)['SB-001'], NEW);
});

test('--apply writes only what the reviewed dry run showed', () => {
  const board = { slug: 'b', config: {}, items: [item('SB-001'), item('SB-002', { title: '[bug] x', updatedAt: NEW })], designs: [{ id: 'SDD-001' }], plans: [], captures: [] };
  const plan = planBoard(board, { now: Date.parse(NOW) });
  const seen = reviewed(plan);
  assert.deepEqual([seen.expire, seen.heap, seen.captures, seen.archiveDesigns], [['SB-001'], ['SB-002'], ['SB-002'], ['SDD-001']]);
  assert.deepEqual(unreviewed(plan, seen), []);
  // A rerun after a partial failure: what is left is part of the plan.
  assert.deepEqual(unreviewed({ ...plan, patches: [], captures: [], archiveDesigns: [] }, seen), []);
  // A day later SB-002 is old too: it would expire, and the dry run did not say so.
  const later = planBoard(board, { now: Date.parse('2026-06-10T12:00:00.000Z') });
  assert.deepEqual(unreviewed(later, seen), ['b: expire SB-002 not in the dry run']);
  // The item changed: another patch.
  const changed = planBoard({ ...board, items: [item('SB-001'), item('SB-002', { title: '[perf] x', updatedAt: NEW })] }, { now: Date.parse(NOW) });
  assert.match(unreviewed(changed, seen)[0], /^b: patch SB-002 is .*"perf".* in the dry run$/);
  // A board the plan file does not have.
  assert.deepEqual(unreviewed(plan, undefined), ['b: not in the plan file, and 5 writes']);
});

/** A board server that answers reads and refuses the second item patch. */
function fakeServer(board) {
  const writes = [];
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (status, o) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      const path = req.url.replace(/^\/api\/boards\/b/, '');
      if (req.method === 'GET') {
        if (req.url === '/api/boards') return send(200, [{ slug: 'b' }]);
        const reads = { '/config': board.config, '/items?derived=true': board.items, '/items': board.items, '/designs': board.designs, '/plans': board.plans, '/captures?all=true': [] };
        return path in reads ? send(200, reads[path]) : send(404, { error: 'Not found' });
      }
      writes.push(`${req.method} ${path}`);
      if (req.method === 'PATCH' && writes.filter((w) => w.startsWith('PATCH /items/')).length === 2) return send(400, { error: 'no' });
      return send(200, { updatedAt: new Date().toISOString(), archived: 0, ids: [] });
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ base: `http://127.0.0.1:${srv.address().port}`, writes, close: () => srv.close() })));
}

const runTool = (args, env = {}) =>
  new Promise((ok) => {
    const p = spawn(process.execPath, [here('./migrate-dd043.mjs'), ...args], { env: { ...process.env, PM_TOKEN: 't', ...env } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (c) => (stdout += c));
    p.stderr.on('data', (c) => (stderr += c));
    p.on('close', (status) => ok({ status, stdout, stderr }));
  });

test('a refused write stops the run there, and a missing state file after writes stops it before any', async () => {
  const board = {
    config: {},
    items: [item('SB-001', { title: '[bug] a' }), item('SB-002', { title: '[bug] b' }), item('SB-003', { title: '[bug] c' })],
    designs: [{ id: 'SDD-001' }],
    plans: [],
  };
  const fake = await fakeServer(board);
  const out = mkdtempSync(join(tmpdir(), 'pm-migrate-fake-'));
  try {
    const common = ['--server', fake.base, '--out', out, '--now', NOW];
    assert.equal((await runTool(['--apply', ...common])).stderr.trim(), 'migrate-dd043: --apply needs --plan <file>: the plan file of the dry run you reviewed');
    assert.match((await runTool(['--board', 'nope', ...common])).stderr, /no board nope on /);
    const dry = await runTool(common);
    assert.equal(dry.status, 0, dry.stderr);
    assert.deepEqual(fake.writes, [], 'a dry run writes nothing');
    const planPath = /plan file: (.*)/.exec(dry.stdout)[1];
    const r = await runTool(['--apply', '--plan', planPath, ...common]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /PATCH \/api\/boards\/b\/items\/SB-002 .* -> 400: no/);
    // The preflight, SB-001, SB-002 refused: nothing after it.
    assert.deepEqual(fake.writes, ['POST /designs/archive', 'PATCH /items/SB-001', 'PATCH /items/SB-002']);
    const state = JSON.parse(readFileSync(join(out, readdirSync(out).find((f) => f.startsWith('state-'))), 'utf8'));
    assert.deepEqual([state.touched['SB-001'], Object.keys(state.migrated)], [OLD, ['SB-001']]);

    // The state file is lost: the patches moved updatedAt, so a run now would misjudge ages.
    rmSync(join(out, readdirSync(out).find((f) => f.startsWith('state-'))));
    const lost = await runTool(['--apply', '--plan', planPath, ...common]);
    assert.equal(lost.status, 1);
    assert.match(lost.stderr, /b: no state file .* 1 earlier writes to it/s);
    assert.equal(fake.writes.length, 3, 'nothing written');
  } finally {
    fake.close();
    rmSync(out, { recursive: true, force: true });
  }
});

// --- against a server ---

const fm = (o) =>
  '---\n' +
  Object.entries(o)
    .map(([k, v]) =>
      Array.isArray(v) ? (v.length ? `${k}:\n${v.map((x) => `  - ${JSON.stringify(x)}`).join('\n')}` : `${k}: []`) : `${k}: ${v === null ? 'null' : JSON.stringify(v)}`,
    )
    .join('\n') +
  '\n---\n';

function v0Item(id, o = {}) {
  const { body = '', ...rest } = o;
  return (
    fm({
      type: 'issue', stage: 'inbox', priority: null, pillar: '', related: [], affectedFiles: [], blockedBy: [], aliases: [],
      assignee: null, assignedAt: null, comments: [], createdAt: OLD, updatedAt: OLD, id, title: id, ...rest,
    }) + body
  );
}

/** A 0.x board folder with every case of the migration. */
function fixtureBoard(dir) {
  const d = (p) => join(dir, 'data', p);
  for (const f of ['items', 'designs', 'plans', 'archive', 'sprints', 'milestones']) mkdirSync(d(f), { recursive: true });
  writeFileSync(join(dir, 'pm.config.json'), JSON.stringify({ name: 'Migrate fixture', dataDir: 'data' }));
  const items = {
    'SB-001': { title: '[grill] Should a frozen week show its chip?', updatedAt: '2026-05-01T10:00:00.000Z' },
    'SB-002': { title: '[probe] How the door feels', stage: 'exploring' },
    'SB-015': { title: 'Named by a quiet plan' },
    'SB-003': { title: '[task] Sort the entry list' },
    'SB-004': { title: '[polish] Chips have no Norwegian text', updatedAt: NEW, createdAt: NEW, body: 'Spotted in the week view.' },
    'SB-005': { title: '[void] created in error' },
    'SB-006': { title: '[research] [feature] Measure the sync cost', priority: 'medium' },
    'SB-007': { title: 'The live app drops saves', priority: 'critical' },
    'SB-008': { title: 'Waits for an answer' },
    'SB-009': { title: 'Picked for next up' },
    'SB-010': { title: 'Named by an open task' },
    'SB-011': { title: 'In the open plan design', stage: 'sdd' },
    'SB-012': { title: '[bug] Fixed long ago', stage: 'done', priority: 'feature' },
    'SB-013': { title: 'Planned once', stage: 'planned', priority: 'P1' },
    'SB-014': { title: 'Odd priority', priority: 'zzz' },
    'DC-001': { type: 'concern', title: 'Cookie consent rules' },
    'GAP-001': { type: 'gap', title: 'No path to the door', updatedAt: NEW, createdAt: NEW },
    'DD-001': { type: 'decision', title: 'Cookies last a day', priority: 'balance' },
    'TERM-001': { type: 'term', title: 'Board' },
  };
  for (const [id, o] of Object.entries(items)) writeFileSync(d(`items/${id}.md`), v0Item(id, o));
  writeFileSync(d('archive/DC-002.md'), v0Item('DC-002', { type: 'concern', title: '[task] Archived concern', archivedAt: OLD }));
  const design = (id, title, stage, itemIds) => fm({ id, title, itemIds, stage, comments: [], createdAt: OLD, updatedAt: OLD }) + 'Design text.';
  writeFileSync(d('designs/SDD-001.md'), design('SDD-001', 'Open plan design', 'sdd', ['SB-011']));
  writeFileSync(d('designs/SDD-002.md'), design('SDD-002', 'Old design', 'archived', ['SB-003']));
  writeFileSync(d('designs/SDD-003.md'), design('SDD-003', 'Done plan design', 'done', []));
  writeFileSync(d('designs/SDD-004.md'), design('SDD-004', 'Quiet plan design', 'sdd', []));
  const task = (id, title, status, description = '') => ({ id, title, status, description, steps: [], verification: '', blockedBy: [], passes: status === 'done', progressNotes: [] });
  const plan = (id, title, stage, sddId, tasks) => JSON.stringify({ id, title, sddId, stage, context: {}, tasks, createdAt: OLD, updatedAt: OLD });
  const recent = { ...task('TASK-001', 'Fix it', 'pending', 'Works on SB-010.'), progressNotes: [{ text: 'started', timestamp: NEW }] };
  writeFileSync(d('plans/PLAN-001.json'), plan('PLAN-001', 'Open plan', 'planned', 'SDD-001', [recent]));
  writeFileSync(d('plans/PLAN-003.json'), plan('PLAN-003', 'Quiet plan', 'planned', 'SDD-004', [task('TASK-003', 'Old work', 'pending', 'Works on SB-015.')]));
  writeFileSync(d('plans/PLAN-002.json'), plan('PLAN-002', 'Done plan', 'done', 'SDD-003', [task('TASK-002', 'Old', 'done')]));
}

const pgUrl = process.env.PMB_PG;

test('the migration on a fixture board, applied twice', { skip: !pgUrl && 'set PMB_PG to run against a server' }, async () => {
  const { startV1Board } = await import('./v1-board.mjs');
  const work = mkdtempSync(join(tmpdir(), 'pm-migrate-'));
  const boardDir = join(work, 'board');
  const out = join(work, 'out');
  fixtureBoard(boardDir);
  const slug = `migrate-dd043-${Date.now().toString(36)}`;
  const v1 = await startV1Board({ fixture: boardDir, slug, pgUrl });
  const api = async (method, path, body) => {
    const r = await fetch(`${v1.base}/api/boards/${slug}${path}`, {
      method,
      headers: { authorization: `Bearer ${v1.token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.ok(r.ok, `${method} ${path}: ${r.status} ${await r.clone().text()}`);
    return r.json();
  };
  const run = (...extra) =>
    spawnSync(process.execPath, [here('./migrate-dd043.mjs'), '--server', v1.base, '--board', slug, '--now', NOW, '--out', out, ...extra], {
      env: { ...process.env, PM_TOKEN: v1.token },
      encoding: 'utf8',
    });
  try {
    await api('POST', '/questions', { on: 'SB-008', text: 'Which way?' });
    await api('POST', '/triage', { resolve: [], nextUp: [{ id: 'SB-009', reason: 'ready' }] });

    const dry = run();
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /unknown prefixes {4}void \(1: SB-005\)/);
    assert.match(dry.stdout, /unknown priorities {2}zzz \(1: SB-014\)/);
    assert.match(dry.stdout, /designs archived {4}3 {2}\(kept: SDD-001 for PLAN-001\)/);
    assert.match(dry.stdout, /close {2}PLAN-003 {2}last 2026-01-01 {2}quiet/);
    assert.match(dry.stdout, /keep {3}PLAN-001 {2}last 2026-05-25 {2}recent/);
    assert.doesNotMatch(dry.stdout, /WARNING/);
    const untouched = await api('GET', '/items/SB-003');
    assert.equal(untouched.title, '[task] Sort the entry list', 'a dry run writes nothing');

    const planPath = /plan file: (.*)/.exec(dry.stdout)[1];
    // Somebody touches an item the dry run would expire: it is young now, so the apply refuses.
    await api('PATCH', '/items/SB-014', { priority: 'zzz' });
    const stale = run('--apply', '--plan', planPath);
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /writes the dry run did not show; nothing written/);
    assert.match(stale.stderr, /heap SB-014 not in the dry run/);
    assert.deepEqual(readdirSync(out).filter((f) => f.startsWith('apply-') || f.startsWith('state-')), [], 'nothing written, no state file');
    // A new dry run shows it: SB-014 goes to the heap now.
    const dry2 = run();
    const plan2 = /plan file: (.*)/.exec(dry2.stdout)[1];
    assert.match(dry2.stdout, /heap: .*SB-014/);

    const first = run('--apply', '--plan', plan2);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /a second run would write 0/);

    const live = Object.fromEntries((await api('GET', '/items?derived=true')).map((i) => [i.id, i]));
    const archived = Object.fromEntries((await api('GET', '/items/archived')).map((i) => [i.id, i]));
    const pick = (i) => ({ title: i.title, type: i.type, labels: i.labels ?? [], priority: i.priority ?? null, stage: i.stage, exploring: i.exploring, state: i.state });
    assert.deepEqual(pick(live['SB-001']), { title: 'Should a frozen week show its chip?', type: 'issue', labels: ['grill'], priority: null, stage: 'inbox', exploring: true, state: 'backlog' });
    // SB-002 explored for over 60 days untouched: it expired (below).
    assert.equal(live['SB-007'].priority, 'urgent');
    assert.equal(live['SB-007'].needsYou, true);
    assert.ok(live['SB-008'] && live['SB-009'] && live['SB-010'], 'needs you, next up and active stay');
    assert.deepEqual(pick(live['SB-011']), { title: 'In the open plan design', type: 'issue', labels: [], priority: null, stage: 'inbox', exploring: false, state: 'active' });
    assert.deepEqual(live['SB-011'].related, ['PLAN-001']);
    assert.deepEqual(pick(live['SB-012']), { title: 'Fixed long ago', type: 'issue', labels: ['bug'], priority: 'low', stage: 'done', exploring: false, state: 'done' });
    assert.equal(live['DD-001'].priority, 'normal');
    assert.ok(live['TERM-001'], 'terms never expire');
    assert.deepEqual(Object.keys(live).sort(), ['DD-001', 'SB-001', 'SB-007', 'SB-008', 'SB-009', 'SB-010', 'SB-011', 'SB-012', 'TERM-001']);

    // Expired, and mapped first: a capture that brings one back finds it clean.
    assert.deepEqual(pick(archived['SB-003']), { title: 'Sort the entry list', type: 'issue', labels: [], priority: null, stage: 'inbox', exploring: undefined, state: undefined });
    assert.deepEqual([archived['SB-006'].labels, archived['SB-006'].priority], [['research', 'idea'], 'normal']);
    assert.deepEqual([archived['SB-013'].stage, archived['SB-013'].priority], ['inbox', 'high']);
    assert.deepEqual([archived['DC-001'].id, archived['DC-001'].type, archived['DC-001'].labels], ['DC-001', 'issue', ['research']]);
    assert.equal(archived['SB-005'].title, '[void] created in error');
    assert.deepEqual([archived['SB-002'].labels, archived['SB-002'].stage, archived['SB-002'].exploring], [['probe'], 'inbox', true]);
    // The quiet plan is closed and still readable; its design is archived and its item expired.
    const quiet = await api('GET', '/plans/PLAN-003');
    assert.deepEqual([quiet.stage, quiet.tasks.length], ['closed', 1]);
    assert.equal((await api('GET', '/plans/PLAN-001')).stage, 'planned');
    assert.ok(archived['SB-015']);
    assert.equal(archived['SB-014'].priority, 'zzz');
    // The archive's old concern is left as it was.
    assert.deepEqual([archived['DC-002'].type, archived['DC-002'].title], ['concern', '[task] Archived concern']);

    // Newer items: a capture each, and the item in the archive.
    assert.deepEqual([archived['SB-004'].labels, archived['GAP-001'].type, archived['GAP-001'].labels], [['polish'], 'issue', ['bug']]);
    const heap = await api('GET', '/captures');
    assert.deepEqual(heap.map((c) => c.text.split('\n')[0].slice(0, 16)), ['Re-file GAP-001 ', 'Re-file SB-004 (', 'Re-file SB-014 (']);
    assert.match(heap[1].text, /Chips have no Norwegian text\n\nlabels: polish\n\nSpotted in the week view\./);
    assert.equal(heap[1].session, 'dd043-migration');

    assert.deepEqual((await api('GET', '/designs')).map((x) => x.id), ['SDD-001']);
    assert.equal((await api('GET', '/plans/PLAN-001/context')).sdd.id, 'SDD-001');

    // Every write is in the audit log.
    const [logName] = readdirSync(out).filter((f) => f.startsWith('apply-'));
    const log = readFileSync(join(out, logName), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const done = log.filter((l) => l.phase === 'done' && l.board === slug);
    assert.ok(done.length >= 15 && done.every((l) => l.status < 300));
    const sb1 = done.find((l) => l.path.endsWith('/items/SB-001'));
    assert.deepEqual([sb1.before.title, sb1.before.updatedAt], ['[grill] Should a frozen week show its chip?', '2026-05-01T10:00:00.000Z']);
    // The state file knows the touch of the migration's own patch, as a read gives it.
    const state = JSON.parse(readFileSync(join(out, readdirSync(out).find((f) => f.startsWith('state-'))), 'utf8'));
    assert.equal(state.migrated['SB-001'], live['SB-001'].updatedAt);
    assert.equal(state.touched['SB-001'], '2026-05-01T10:00:00.000Z');

    // A second run writes nothing but the preflight.
    const second = run('--apply', '--plan', plan2);
    assert.equal(second.status, 0, second.stderr);
    const logs = readdirSync(out).filter((f) => f.startsWith('apply-')).sort();
    const log2 = readFileSync(join(out, logs.at(-1)), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(log2.filter((l) => l.board === slug), []);
    assert.equal((await api('GET', '/captures')).length, 3);

    // A person retitles SB-001 after the run: the old plan file does not cover the new patch.
    await api('PATCH', '/items/SB-001', { title: '[task] Again' });
    const third = run('--apply', '--plan', plan2);
    assert.equal(third.status, 1);
    assert.match(third.stderr, /patch SB-001 is \{"title":"Again"\} now/);

    // A new dry run, and a wrong token: the preflight write is refused, and the run stops there.
    const plan3 = /plan file: (.*)/.exec(run().stdout)[1];
    const bad = spawnSync(process.execPath, [here('./migrate-dd043.mjs'), '--server', v1.base, '--board', slug, '--out', out, '--apply', '--plan', plan3], {
      env: { ...process.env, PM_TOKEN: 'pmb_wrong' },
      encoding: 'utf8',
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /migrate-dd043: .*designs\/archive.* -> 401/s);
  } finally {
    v1.close();
    rmSync(work, { recursive: true, force: true });
  }
});
