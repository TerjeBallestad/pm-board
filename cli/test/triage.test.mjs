// DD-043 in the CLI: pm capture, ask, answer, needs and triage against a stub server that records
// each request, and the printers they use.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureBody, gitContext, age, formatTriage, formatNeeds, formatExpire, formatApply, resolvedLine } from '../lib/triage.js';

const PM = fileURLToPath(new URL('../bin/pm', import.meta.url));
const NOW = Date.parse('2026-12-05T12:00:00.000Z');
const requests = [];
// method + path to the answer. The default answer echoes the request body with an id.
const answers = {
  'GET /api/boards/t/config': { stages: ['inbox', 'done'] },
  'POST /api/boards/t/captures': { id: 'CAP-007' },
  'POST /api/boards/t/questions': { id: 'Q-002', on: 'SB-001' },
  'POST /api/boards/t/questions/SB-001/answer': { id: 'Q-002', on: 'SB-001' },
  'POST /api/boards/t/captures/CAP-001/resolve': { id: 'CAP-001', outcome: 'item', target: 'SB-009', title: 'Grey button' },
  'POST /api/boards/t/triage': { resolved: [{ id: 'CAP-001', outcome: 'drop', reason: 'noise' }], nextUp: [], heap: 0 },
  'POST /api/boards/t/items/expire': { dryRun: true, days: 14, archived: 1, items: [{ id: 'SB-002' }], backlog: { count: 3, cap: 30, over: 0 } },
  'PATCH /api/boards/t/items/SB-001': { id: 'SB-001', labels: ['bug', 'idea'], exploring: true, taskId: 'TASK-001' },
  'GET /api/boards/t/captures/CAP-001': { id: 'CAP-001', text: 'x' },
  'GET /api/boards/t/questions/Q-001': { id: 'Q-001', text: 'y' },
};
let server, url;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const key = `${req.method} ${req.url}`;
      requests.push({ key, body: raw ? JSON.parse(raw) : undefined });
      const answer = answers[key];
      res.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answer ?? { error: 'Not found' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function pm(args, { env = {}, input, cwd } = {}) {
  const base = { ...process.env, PM_URL: url, PM_TOKEN: 'test', XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), 'pm-test-')) };
  for (const k of ['PM_SESSION', 'CLAUDE_SESSION_ID', 'PM_PLAN', 'PM_TASK']) delete base[k];
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [PM, ...args, '--board', 't'], { env: { ...base, ...env }, cwd }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

const last = (key) => requests.filter((r) => r.key === key).at(-1);

/** A git repo with an origin and a branch, in a temp folder. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'pm-capture-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'fix-grey-button');
  git('remote', 'add', 'origin', 'git@github.com:someone/makron.git');
  return dir;
}

test('pm capture sends the text with the repo, branch, session, plan and task, and prints the key', async () => {
  const { code, stdout } = await pm(['capture', 'Save button stays grey', '--task', 'TASK-043'], {
    cwd: repo(),
    env: { CLAUDE_SESSION_ID: 'session-a', PM_PLAN: 'PLAN-007' },
  });
  assert.equal(code, 0);
  assert.equal(stdout, 'captured CAP-007\n');
  assert.deepEqual(last('POST /api/boards/t/captures').body, {
    text: 'Save button stays grey', repo: 'makron', branch: 'fix-grey-button', session: 'session-a', planId: 'PLAN-007', taskId: 'TASK-043',
  });
});

test('pm capture takes unquoted words as one text, and --as over the environment', async () => {
  await pm(['capture', 'the', 'cache', 'is', 'cold', '--as', 'me'], { cwd: tmpdir(), env: { PM_SESSION: 'env-label' } });
  const body = last('POST /api/boards/t/captures').body;
  assert.equal(body.text, 'the cache is cold');
  assert.equal(body.session, 'me');
  // An @ among several words is text, not a file to read.
  const at = await pm(['capture', '@terje', 'said', 'the', 'build', 'is', 'red'], { cwd: tmpdir() });
  assert.equal(at.code, 0, at.stderr);
  assert.equal(last('POST /api/boards/t/captures').body.text, '@terje said the build is red');
});

test('pm capture with no text is a usage error and sends nothing', async () => {
  const before = requests.length;
  const { code, stderr } = await pm(['capture']);
  assert.equal(code, 2);
  assert.match(stderr, /Usage: pm capture "text"/);
  assert.equal(requests.filter((r) => r.key.startsWith('POST')).length, requests.slice(0, before).filter((r) => r.key.startsWith('POST')).length);
});

test('pm ask and pm answer send the question and the answer', async () => {
  const asked = await pm(['ask', 'SB-001', 'Ship', 'it?']);
  assert.equal(asked.stdout, 'asked Q-002 on SB-001: it waits in needs you. pm get Q-002 shows the answer\n');
  assert.deepEqual(last('POST /api/boards/t/questions').body, { on: 'SB-001', text: 'Ship it?' });
  const answered = await pm(['answer', 'SB-001', 'Yes']);
  assert.equal(answered.stdout, 'answered Q-002 on SB-001\n');
  assert.deepEqual(last('POST /api/boards/t/questions/SB-001/answer').body, { text: 'Yes' });
  assert.equal((await pm(['ask', 'SB-001'])).code, 2);
});

test('pm get reads a capture and a question by their keys', async () => {
  assert.equal(JSON.parse((await pm(['get', 'CAP-001'])).stdout).text, 'x');
  assert.equal(JSON.parse((await pm(['get', 'Q-001'])).stdout).text, 'y');
});

test('pm triage resolve maps its flags to the resolve fields', async () => {
  const { code, stdout } = await pm(['triage', 'resolve', 'CAP-001', '--as', 'item', '--title', 'Grey button', '--labels', 'bug,polish', '--exploring', '--task', 'TASK-001', '--priority', 'normal']);
  assert.equal(code, 0);
  assert.equal(stdout, 'CAP-001: new item SB-009 "Grey button"\n');
  assert.deepEqual(last('POST /api/boards/t/captures/CAP-001/resolve').body, {
    as: 'item', title: 'Grey button', priority: 'normal', labels: ['bug', 'polish'], exploring: true, taskId: 'TASK-001',
  });
  assert.equal((await pm(['triage', 'resolve', 'CAP-001'])).code, 2);
  // A word that is not true or false goes as text, for the server to refuse.
  await pm(['triage', 'resolve', 'CAP-001', '--as', 'item', '--title', 'T', '--exploring', 'yes']);
  assert.equal(last('POST /api/boards/t/captures/CAP-001/resolve').body.exploring, 'yes');
});

test('pm triage apply sends the run from stdin, and refuses JSON that does not parse', async () => {
  const run = { resolve: [{ id: 'CAP-001', as: 'drop', reason: 'noise' }], nextUp: [] };
  const { stdout } = await pm(['triage', 'apply'], { input: JSON.stringify(run) });
  assert.equal(stdout, 'CAP-001: dropped (noise)\nNext up: none\nHeap: 0 left.\n');
  assert.deepEqual(last('POST /api/boards/t/triage').body, run);
  assert.equal((await pm(['triage', 'apply'], { input: '{ nope' })).code, 2);
});

test('pm triage expire --dry-run asks for a dry run', async () => {
  const { stdout } = await pm(['triage', 'expire', '--dry-run']);
  assert.equal(stdout, 'would archive 1 untouched for 14 days: SB-002. Backlog 3/30.\n');
  assert.deepEqual(last('POST /api/boards/t/items/expire').body, { dryRun: true });
  assert.equal((await pm(['triage', 'expire', '--days', '0'])).code, 2);
});

test('pm patch sends labels as a list, exploring as a boolean and --task as taskId', async () => {
  const { code, stdout } = await pm(['patch', 'SB-001', '--labels', 'bug,idea', '--exploring', 'true', '--task', 'TASK-001']);
  assert.equal(code, 0);
  assert.equal(stdout, 'updated SB-001: labels bug,idea, exploring true, taskId TASK-001\n');
  assert.deepEqual(last('PATCH /api/boards/t/items/SB-001').body, { labels: ['bug', 'idea'], exploring: true, taskId: 'TASK-001' });
});

// --- the printers ---

test('captureBody leaves out what it does not know', () => {
  assert.deepEqual(captureBody('x', { flags: {}, env: {}, git: { repo: null, branch: null } }), { text: 'x' });
  assert.deepEqual(captureBody('x', { flags: { as: 'true' }, env: { CLAUDE_SESSION_ID: 's' }, git: {} }), { text: 'x', session: 's' });
});

test('gitContext names the main repo from a worktree, and nothing outside git', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-wt-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'x');
  git('worktree', 'add', '-q', join(dir, 'wt'), '-b', 'side');
  assert.deepEqual(gitContext(join(dir, 'wt')), { repo: dir.split('/').at(-1), branch: 'side' });
  assert.deepEqual(gitContext('/'), { repo: null, branch: null });
});

test('age is whole days, or today', () => {
  assert.equal(age('2026-12-05T01:00:00.000Z', NOW), 'today');
  assert.equal(age('2026-12-02T11:00:00.000Z', NOW), '3d');
});

test('pm triage prints each capture in full and the items in a line each', () => {
  const text = formatTriage({
    captures: [{ id: 'CAP-001', text: 'line one\nline two', repo: 'makron', branch: 'main', session: 's', taskId: 'TASK-1', author: 'terje', createdAt: '2026-12-03T12:00:00.000Z' }],
    backlog: { count: 32, cap: 30, over: 2 },
    open: [{ id: 'SB-001', type: 'issue', title: 'A', state: 'active', plan: 'PLAN-001', priority: 'high', labels: ['bug'] }, { id: 'SB-002', type: 'issue', title: 'B', state: 'backlog', exploring: true }],
    archived: [{ id: 'SB-003', type: 'issue', title: 'C', state: 'archived' }],
    nextUp: [{ id: 'SB-001', title: 'A', reason: 'r' }],
  }, NOW);
  assert.equal(text, [
    'Triage heap: 1 capture. Backlog 32/30: 2 over, triage merges or archives the weakest.',
    'Next up now: SB-001',
    '',
    'CAP-001  2d  makron@main  s  TASK-1  by terje',
    '  line one',
    '  line two',
    '',
    'Open items (2): id, priority, state, labels, title',
    '  SB-001    high     active PLAN-001   [bug] A',
    '  SB-002    -        exploring         B',
    '',
    'Archived in the last 60 days (1): a capture that matches one brings it back',
    '  SB-003    -        C',
    '',
  ].join('\n'));
});

test('pm needs prints questions, urgent items, next up and the counts', () => {
  const text = formatNeeds({
    questions: [{ id: 'Q-001', on: 'SB-001', onTitle: 'A', text: 'Ship it?', author: 'agent', createdAt: '2026-12-05T10:00:00.000Z' }],
    urgent: [{ id: 'SB-002', title: 'Login broken', state: 'backlog', priority: 'urgent' }],
    nextUp: [{ id: 'SB-003', title: 'C', reason: 'small' }],
    backlog: { count: 12, cap: 30, over: 0 },
    heap: 3,
  }, NOW);
  assert.equal(text, [
    'Needs you (2):',
    '  Q-001     on SB-001 "A", today, by agent',
    '            Ship it?',
    '  SB-002    urgent   backlog           Login broken',
    '',
    'Next up:',
    '  SB-003    C: small',
    '',
    'Backlog 12/30. Heap: 3 captures (pm triage).',
    '',
  ].join('\n'));
  assert.match(formatNeeds({ questions: [], urgent: [], nextUp: [], backlog: { count: 0, cap: 30, over: 0 }, heap: 0 }), /^Needs you: nothing\.\n\nBacklog 0\/30\. Heap: 0 captures\.\n$/);
});

test('each outcome reads as one line', () => {
  assert.equal(resolvedLine({ id: 'CAP-1', outcome: 'comment', target: 'SB-5', restored: true }), 'CAP-1: comment on SB-5, brought back from the archive');
  assert.equal(resolvedLine({ id: 'CAP-2', outcome: 'task', change: 'note', target: 'TASK-1', plan: 'PLAN-1' }), 'CAP-2: progress note on TASK-1 in PLAN-1');
  assert.equal(resolvedLine({ id: 'CAP-3', outcome: 'task', change: 'new-task', target: 'TASK-9', plan: 'PLAN-1' }), 'CAP-3: new task TASK-9 in PLAN-1');
  assert.equal(formatExpire({ dryRun: false, days: 14, items: [], backlog: { count: 1, cap: 30, over: 0 } }), 'archived nothing: no backlog item is untouched for 14 days. Backlog 1/30.\n');
  assert.equal(formatApply({ resolved: [], heap: 2 }), 'Heap: 2 left.\n');
});

test('pm triage rules prints the rules with no board and no server', async () => {
  const env = { ...process.env, PM_URL: 'http://127.0.0.1:9', XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), 'pm-test-')) };
  const r = await new Promise((resolve) => execFile(process.execPath, [PM, 'triage', 'rules'], { env, cwd: tmpdir() }, (err, stdout) => resolve({ code: err ? err.code : 0, stdout })));
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^# Triage\n/);
  assert.match(r.stdout, /## The four outcomes/);
});
