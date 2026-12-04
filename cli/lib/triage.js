// Capture, questions and triage (DD-043): where a capture comes from, and what pm triage, pm needs
// and the resolve receipts print. Pure functions, apart from gitContext, which runs git.
import { execFileSync } from 'child_process';
import { basename, dirname, resolve } from 'path';
import { truncate } from './output.js';

/** The git repo's name and branch of a folder, or nulls outside git. A worktree names its main repo. */
export function gitContext(cwd = process.cwd()) {
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    } catch { return null; }
  };
  const origin = git('config', '--get', 'remote.origin.url');
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir');
  const repo = origin ? basename(origin).replace(/\.git$/, '')
    : common ? basename(basename(common) === '.git' ? dirname(resolve(common)) : resolve(common)) : null;
  // symbolic-ref names the branch before its first commit too; a detached HEAD has none.
  return { repo, branch: git('symbolic-ref', '--short', '-q', 'HEAD') };
}

/** The body of POST /captures: the text, and where the agent was. Empty values are left out. */
export function captureBody(text, { flags = {}, env = process.env, git = gitContext() } = {}) {
  const pick = (...vs) => vs.find(v => typeof v === 'string' && v !== '' && v !== 'true') || undefined;
  const body = {
    text,
    repo: git.repo || undefined,
    branch: git.branch || undefined,
    session: pick(flags.as, env.PM_SESSION, env.CLAUDE_SESSION_ID),
    planId: pick(flags.plan, env.PM_PLAN),
    taskId: pick(flags.task, env.PM_TASK),
  };
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
}

/** Whole days since an ISO time: "today", "1d", "12d". */
export function age(iso, now = Date.now()) {
  const days = Math.floor((now - Date.parse(iso)) / 86400000);
  return Number.isFinite(days) && days > 0 ? `${days}d` : 'today';
}

const backlogLine = (b) => `Backlog ${b.count}/${b.cap}${b.over ? `: ${b.over} over, triage merges or archives the weakest` : ''}.`;

/** One item in a line: id, priority, state, labels, title. */
function itemLine(r, { state = true } = {}) {
  const parts = [r.id.padEnd(9), (r.priority || '-').padEnd(8)];
  if (state) parts.push((r.exploring ? 'exploring' : r.state + (r.plan ? ` ${r.plan}` : '')).padEnd(17));
  parts.push(r.labels?.length ? `[${r.labels.join(',')}] ` : '');
  return `  ${parts.join(' ')}${truncate(r.title, 90)}`.trimEnd();
}

/**
 * pm triage: what a triage agent reads. The heap in full (a capture's text is not cut), then the
 * open items and the recently archived ones in a line each, to dedupe against.
 */
export function formatTriage(t, now = Date.now()) {
  const out = [];
  const caps = t.captures || [];
  out.push(`Triage heap: ${caps.length} capture${caps.length === 1 ? '' : 's'}. ${backlogLine(t.backlog)}`);
  if (t.nextUp?.length) out.push(`Next up now: ${t.nextUp.map(n => n.id).join(', ')}`);
  for (const c of caps) {
    const where = [c.repo && `${c.repo}${c.branch ? `@${c.branch}` : ''}`, c.session, c.planId, c.taskId].filter(Boolean).join('  ');
    out.push('', `${c.id}  ${age(c.createdAt, now)}${where ? `  ${where}` : ''}${c.author ? `  by ${c.author}` : ''}`);
    for (const l of String(c.text).split('\n')) out.push(`  ${l}`);
  }
  out.push('', `Open items (${t.open.length}): id, priority, state, labels, title`);
  for (const r of t.open) out.push(itemLine(r));
  out.push('', `Archived in the last 60 days (${t.archived.length}): a capture that matches one brings it back`);
  for (const r of t.archived) out.push(itemLine(r, { state: false }));
  return out.join('\n') + '\n';
}

/** One resolved capture in a line. */
export function resolvedLine(r) {
  switch (r.outcome) {
    case 'item': return `${r.id}: new item ${r.target}${r.title ? ` "${truncate(r.title, 80)}"` : ''}`;
    case 'comment': return `${r.id}: comment on ${r.target}${r.restored ? ', brought back from the archive' : ''}`;
    case 'task': return r.change === 'note'
      ? `${r.id}: progress note on ${r.target} in ${r.plan}`
      : `${r.id}: new task ${r.target} in ${r.plan}`;
    case 'drop': return `${r.id}: dropped (${truncate(r.reason, 80)})`;
    default: return `${r.id}: ${r.outcome}`;
  }
}

/** pm triage apply: one line per capture, next up, and what is left in the heap. */
export function formatApply(a) {
  const out = (a.resolved || []).map(resolvedLine);
  if (a.nextUp) out.push(`Next up: ${a.nextUp.length ? a.nextUp.map(n => n.id).join(', ') : 'none'}`);
  out.push(`Heap: ${a.heap} left.`);
  return out.join('\n') + '\n';
}

/** pm triage expire: what went to the archive, or would. */
export function formatExpire(e) {
  const verb = e.dryRun ? 'would archive' : 'archived';
  const ids = (e.items || []).map(r => r.id);
  const head = ids.length
    ? `${verb} ${ids.length} untouched for ${e.days} days: ${ids.join(', ')}`
    : `${verb} nothing: no backlog item is untouched for ${e.days} days`;
  return `${head}. ${backlogLine(e.backlog)}\n`;
}

/** pm needs: what waits for Terje, for daily planning. */
export function formatNeeds(n, now = Date.now()) {
  const out = [];
  const waiting = n.questions.length + n.urgent.length;
  out.push(waiting ? `Needs you (${waiting}):` : 'Needs you: nothing.');
  for (const q of n.questions) {
    out.push(`  ${q.id.padEnd(9)} on ${q.on} "${truncate(q.onTitle, 50)}", ${age(q.createdAt, now)}${q.author ? `, by ${q.author}` : ''}`);
    out.push(`            ${truncate(q.text, 200)}`);
  }
  for (const r of n.urgent) out.push(`${itemLine(r)}`);
  if (n.nextUp.length) {
    out.push('', 'Next up:');
    for (const x of n.nextUp) out.push(`  ${x.id.padEnd(9)} ${truncate(x.title, 70)}: ${x.reason}`);
  }
  out.push('', `${backlogLine(n.backlog)} Heap: ${n.heap} capture${n.heap === 1 ? '' : 's'}${n.heap ? ' (pm triage)' : ''}.`);
  return out.join('\n') + '\n';
}
