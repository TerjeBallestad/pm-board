#!/usr/bin/env node
// Does the server live within its memory limit? It runs the published server in a container with the
// cluster's limit (384 MiB, homelab k8s/pm-board/deployment.yaml) on generated boards the size of the
// real ones, and loads it as the dashboard's Home does: every list of every board at once, then three
// Homes at once with ten `pm prompt` calls between them. It fails when a read fails, the server dies, or its memory goes over MAX_MIB.
// On 22 Dec 2026 26d0b93 went live with every other check green, and was killed for its memory.
//
//   node tools/memory-check.mjs            needs Docker and the .NET SDK, and nothing else
//   APP=<dir> node tools/memory-check.mjs  checks a server that is published already
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const LIMIT_MIB = 384;
// Below the limit with room to spare: the server took 255 to 275 with the prompts.
const MAX_MIB = 300;

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
// Under the repo, not the system's temp folder: Colima shares only $HOME with its containers.
const work = here('../server/src/PmBoard.Api/bin/memory-check');
const app = process.env.APP || `${work}/app`;
const name = `pmb-memory-${process.pid}`;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const tryDocker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- The boards ----------

// Text that compresses about as prose does: words from a list, picked by a seeded generator.
let seed = 1;
const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
const WORDS = Array.from({ length: 3000 }, () => Array.from({ length: 2 + rnd(9) }, () => String.fromCharCode(97 + rnd(26))).join(''));
const text = (chars) => {
  let s = '';
  while (s.length < chars) s += WORDS[Math.min(rnd(3000), rnd(3000))] + (rnd(12) ? ' ' : '.\n');
  return s;
};
const T = '2026-01-05T00:00:00.000Z';
const comments = (n, chars) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, author: 'claude', text: text(chars), createdAt: T }));

/** The largest real board is lifelines-core-loop: 1061 items, 113 plans, 975 tasks, 5 MB of plans. */
function board(slug, size) {
  const n = (x) => Math.max(1, Math.round(x * size));
  const id = (p, i) => `${p}-${String(i + 1).padStart(3, '0')}`;
  let task = 0;
  return {
    format: 'pm-v0-export',
    board: { slug, name: slug, config: {} },
    items: Array.from({ length: n(1060) }, (_, i) => ({ id: id('SB', i), type: i % 5 ? 'issue' : 'decision', title: text(50), stage: i % 4 ? 'done' : 'inbox', sprintId: id('SPRINT', i % n(20)), body: text(1300), comments: comments(1, 1300), createdAt: T, updatedAt: T })),
    designs: Array.from({ length: n(60) }, (_, i) => ({ id: id('SDD', i), title: text(50), stage: 'sdd', body: text(4000), comments: comments(3, 800), createdAt: T })),
    plans: Array.from({ length: n(113) }, (_, i) => ({
      id: id('PLAN', i), title: text(50), stage: i % 10 ? 'done' : 'planned', sprintId: id('SPRINT', i % n(20)), createdAt: T, comments: [],
      context: { setupNotes: text(6000) },
      tasks: Array.from({ length: 9 }, () => ({ id: id('TASK', task++), title: text(60), status: i % 10 ? 'done' : 'pending', description: text(1500), steps: [text(600), text(600)], verification: text(500), progressNotes: [{ text: text(900), timestamp: T }] })),
    })),
    sprints: Array.from({ length: n(20) }, (_, i) => ({ id: id('SPRINT', i), name: text(30), status: 'active', body: text(2000), createdAt: T })),
    milestones: [], archive: { items: [], designs: [], archivedAt: {} }, quarantined: [], sidecarTests: {}, notRead: [], attachments: [],
  };
}
const BOARDS = [['big', 1], ['mid', 0.35], ['small-a', 0.15], ['small-b', 0.15], ['small-c', 0.15], ['small-d', 0.1]];

// ---------- The load ----------

/** What the dashboard reads for each board (client/src/useBoards.ts, loadBoard). */
const READS = ['config', 'items?derived=true', 'designs?derived=true', 'plans?derived=true', 'sprints?derived=true', 'needs'];
const agent = new http.Agent({ keepAlive: true });
/** One request, a POST when it has a body: null, or what went wrong. */
const read = (base, path, body) =>
  new Promise((done) => {
    http
      .request(base + path, { agent, method: body ? 'POST' : 'GET', headers: { 'Accept-Encoding': 'br' } }, (res) => {
        res.resume();
        res.on('end', () => done(res.statusCode === 200 ? null : `${path}: HTTP ${res.statusCode}`));
        res.on('error', (e) => done(`${path}: ${e.message}`));
      })
      .on('error', (e) => done(`${path}: ${e.message}`))
      .end(body);
  });
/** What `pm prompt` asks for. Each one loads its whole board (Boards/ContextRoutes.cs). */
const PROMPTS = [['item', 'SB-001'], ['plan', 'PLAN-001'], ['sdd', 'SDD-001']].map(([entityType, entityId]) => JSON.stringify({ entityType, entityId }));
const PROMPTS_AT_ONCE = 10;

const started = [];
let failed = true;
try {
  mkdirSync(work, { recursive: true });
  if (!process.env.APP) execFileSync('dotnet', ['publish', here('../server/src/PmBoard.Api/PmBoard.Api.csproj'), '-c', 'Release', '-o', app, '-v', 'quiet', '--nologo'], { stdio: 'inherit' });
  const dumps = BOARDS.map(([slug, size]) => (writeFileSync(`${work}/${slug}.json`, JSON.stringify(board(slug, size))), `/work/${slug}.json`));

  docker('network', 'create', name);
  const run = (as, ...args) => (started.push(as), docker('run', '--name', as, '--network', name, ...args));
  // 50 connections, as the cluster's Postgres has for all its apps.
  run(`${name}-pg`, '-d', '-e', 'POSTGRES_USER=pm_board', '-e', 'POSTGRES_PASSWORD=pm_board', 'postgres:18', '-c', 'max_connections=50');
  for (let i = 0; tryDocker('exec', `${name}-pg`, 'psql', '-h', 'localhost', '-U', 'pm_board', '-c', 'select 1').status !== 0; i++) {
    if (i > 60) throw new Error('Postgres did not start');
    await sleep(500);
  }
  const server = ['-v', `${app}:/app:ro`, '-w', '/app', '-e', `ConnectionStrings__pmboard=Host=${name}-pg;Username=pm_board;Password=pm_board;Database=pm_board`, '-e', 'Logging__LogLevel__Default=Warning'];
  const command = ['mcr.microsoft.com/dotnet/aspnet:10.0', 'dotnet', 'PmBoard.Api.dll'];
  // The import writes a report next to each dump.
  started.push(`${name}-import`);
  const load = tryDocker('run', '--name', `${name}-import`, '--network', name, ...server, '-v', `${work}:/work`, ...command, 'import', ...dumps);
  if (load.status !== 0) throw new Error(`the import failed:\n${load.stdout}${load.stderr}`);
  run(`${name}-app`, '-d', '-m', `${LIMIT_MIB}m`, '--memory-swap', `${LIMIT_MIB}m`, '-p', '127.0.0.1::8080', ...server, ...command);
  const base = `http://${docker('port', `${name}-app`, '8080').split('\n')[0]}`;
  for (let i = 0; await read(base, '/api/health'); i++) {
    if (i > 60) throw new Error('the server did not start');
    await sleep(500);
  }

  const paths = BOARDS.flatMap(([slug]) => READS.map((r) => `/api/boards/${slug}/${r}`));
  const errors = [];
  const times = [];
  for (const homes of [1, 1, 1, 1, 1, 3, 3, 3, 3, 3]) {
    const t = Date.now();
    const prompts = homes === 1 ? [] : Array.from({ length: PROMPTS_AT_ONCE }, (_, i) => read(base, '/api/boards/big/context/prompt', PROMPTS[i % PROMPTS.length]));
    const answers = await Promise.all([...prompts, ...Array.from({ length: homes }, () => paths.map((p) => read(base, p))).flat()]);
    errors.push(...answers.filter(Boolean));
    if (homes === 1) times.push(Date.now() - t);
  }
  const state = docker('inspect', '--format', '{{.State.Running}} {{.State.OOMKilled}}', `${name}-app`);
  const alive = state === 'true false';
  const peak = alive ? Math.round(Number(docker('exec', `${name}-app`, 'cat', '/sys/fs/cgroup/memory.peak')) / 2 ** 20) : null;
  console.log(`one Home: ${times.join(', ')} ms`);
  console.log(alive ? `peak memory: ${peak} MiB of ${LIMIT_MIB}, at most ${MAX_MIB} allowed` : `the server died (running, OOMKilled: ${state})`);
  console.log(`failed reads: ${errors.length}`);
  for (const e of [...new Set(errors)].slice(0, 5)) console.log(`  ${e}`);
  failed = !alive || errors.length > 0 || peak > MAX_MIB;
  if (failed && alive) console.log(tryDocker('logs', '--tail', '20', `${name}-app`).stdout);
} finally {
  if (started.length) tryDocker('rm', '-f', '-v', ...started);
  tryDocker('network', 'rm', name);
}
console.log(failed ? 'FAILED' : 'OK');
process.exit(failed ? 1 : 0);
