import { expect, test, type Page } from '@playwright/test';
import { ask, sql } from './db';

// One set of rules (DD-044 points 7 and 8, TASK-046): the server says what is open, active,
// exploring, in the backlog and what needs Terje, and every page shows that. These tests take real
// records through the real server and compare the same record on Home, on its board and in /needs
// (what `pm needs` prints).
//
// Its board is its own, made here and deleted at the end, so the other specs' counts stay as they are.

const SLUG = 'e2e-facts';
const B = `/${SLUG}`;
const API = `/api/boards/${SLUG}`;

interface Rec {
  key: string;
  kind?: string;
  type?: string;
  title: string;
  stage?: string;
  status?: string;
  priority?: string;
  sprint?: string;
  parent?: string;
  fields?: object;
}
async function add(r: Rec) {
  const kind = r.kind ?? 'item';
  await sql(
    `INSERT INTO records (id, board_id, key, kind, type, title, stage, status, priority, sprint_key, parent_id, position, fields, created_at, updated_at)
     SELECT gen_random_uuid(), b.id, $2, $3, $4, $5, $6, $7, $8, $9,
            (SELECT p.id FROM records p WHERE p.board_id = b.id AND p.key = $10),
            CASE WHEN $10::text IS NULL THEN NULL ELSE (SELECT count(*) FROM records t JOIN records p ON p.id = t.parent_id WHERE p.board_id = b.id AND p.key = $10) END,
            $11, now(), now()
     FROM boards b WHERE b.slug = $1`,
    [SLUG, r.key, kind, kind === 'item' ? (r.type ?? 'issue') : null, r.title, r.stage ?? (kind === 'item' ? 'inbox' : null), r.status ?? null, r.priority ?? null, r.sprint ?? null, r.parent ?? null, r.fields ?? {}],
  );
}
const board = `(SELECT id FROM boards WHERE slug = '${SLUG}')`;
const setStage = (key: string, stage: string) => sql(`UPDATE records SET stage = $1 WHERE key = $2 AND board_id = ${board}`, [stage, key]);

async function clear() {
  await sql(`DELETE FROM questions WHERE board_id = ${board}`);
  await sql(`DELETE FROM records WHERE board_id = ${board} AND kind = 'task'`);
  await sql(`DELETE FROM records WHERE board_id = ${board}`);
  await sql(`DELETE FROM boards WHERE slug = '${SLUG}'`);
}

test.beforeEach(async () => {
  await clear();
  await sql(`INSERT INTO boards (id, slug, name, config) VALUES (gen_random_uuid(), '${SLUG}', 'Facts Board', '{}')`);
  await add({ key: 'SPRINT-201', kind: 'sprint', title: 'Planned work', status: 'active' });
  await add({ key: 'SPRINT-202', kind: 'sprint', title: 'Loose issues', status: 'active' });
  // One open plan (1 of 2 tasks done), one done (2 of 2), one closed with a task left.
  await add({ key: 'PLAN-201', kind: 'plan', title: 'The open plan', stage: 'planned', sprint: 'SPRINT-201' });
  await add({ key: 'TASK-201', kind: 'task', title: 'Task 1: fix SB-203', status: 'pending', parent: 'PLAN-201' });
  await add({ key: 'TASK-202', kind: 'task', title: 'Task 2: done', status: 'done', parent: 'PLAN-201' });
  await add({ key: 'PLAN-202', kind: 'plan', title: 'The closed plan', stage: 'closed', sprint: 'SPRINT-201' });
  await add({ key: 'TASK-203', kind: 'task', title: 'Task 1: a leftover', status: 'in_progress', parent: 'PLAN-202' });
  await add({ key: 'PLAN-203', kind: 'plan', title: 'The done plan', stage: 'done', sprint: 'SPRINT-201' });
  await add({ key: 'TASK-204', kind: 'task', title: 'Task 1: one', status: 'done', parent: 'PLAN-203' });
  await add({ key: 'TASK-205', kind: 'task', title: 'Task 2: two', status: 'done', parent: 'PLAN-203' });
  await add({ key: 'SB-201', title: 'An urgent issue', priority: 'urgent' });
  await add({ key: 'SB-202', title: 'An urgent issue, closed', priority: 'urgent', stage: 'closed', sprint: 'SPRINT-202' });
  await add({ key: 'SB-203', title: 'An issue the open plan names', sprint: 'SPRINT-201' });
  await add({ key: 'SB-204', title: 'An exploring issue', fields: { exploring: true } });
  await add({ key: 'SB-205', title: 'A grill label alone', fields: { labels: ['grill'] } });
  await add({ key: 'SB-206', title: 'A plain issue', sprint: 'SPRINT-202' });
  await add({ key: 'SB-207', title: 'Linked to the closed plan', fields: { taskId: 'TASK-203' } });
  await add({ key: 'DD-201', title: 'An urgent decision', type: 'decision', priority: 'urgent' });
});
test.afterAll(clear);

/** The rows of one group, by its header's name, on any page. Home's rows are this board's only. */
const groupIds = async (page: Page, name: string, home = false) => {
  let rows = page.locator('.pm-group-section', { has: page.locator(`> .pm-group[data-group="${name}"]`) }).locator('.list-row');
  if (home) rows = rows.filter({ has: page.locator('[data-chip="board"]', { hasText: 'Facts Board' }) });
  return (await rows.locator('.pm-row-key').allTextContents()).sort();
};
async function home(page: Page) {
  await page.goto('/');
  await expect(page.locator('.pm-summary')).toBeVisible();
}
const progressOf = (page: Page, name: string) => page.locator('.pm-projects .nav-row', { hasText: name });

test('one record has one answer on Home, on its board and in /needs', async ({ page, request }) => {
  await ask(SLUG, 'Q-201', 'TASK-201', 'Which way?', '2026-12-01T10:00:00Z');
  const needs = await (await request.get(`${API}/needs`)).json();
  const waiting = [...needs.questions.map((q: { on: string }) => q.on), ...needs.urgent.map((u: { id: string }) => u.id)].sort();
  expect(waiting).toEqual(['SB-201', 'TASK-201']); // not the closed SB-202, not the decision DD-201

  await home(page);
  expect(await groupIds(page, 'Needs you', true)).toEqual(waiting);
  expect(await groupIds(page, 'Exploring', true)).toEqual(['SB-204']);
  await page.goto(`${B}/activity`);
  await expect(page.locator('.pm-needs .list-row')).toHaveCount(2);
  expect(await groupIds(page, 'Needs you')).toEqual(waiting);
  await expect(page.locator('.pm-nav button', { hasText: 'Activity' })).toContainText('2');

  await page.goto(`${B}/inbox`);
  await expect(page.locator('.pm-content .pm-group')).toHaveText(['Urgent1', 'Active1', 'Exploring1', 'Backlog3']);
  expect(await groupIds(page, 'Urgent')).toEqual(['SB-201']);
  expect(await groupIds(page, 'Active')).toEqual(['SB-203']);
  expect(await groupIds(page, 'Exploring')).toEqual(['SB-204']);
  expect(await groupIds(page, 'Backlog')).toEqual(['SB-205', 'SB-206', 'SB-207']);
  // The cap counts every open issue in no plan: the urgent and the exploring one too.
  expect(needs.backlog.count).toBe(5);
  await expect(page.locator('.pm-nav button', { hasText: 'Tickets' })).toContainText('6');
});

test('a question on a task opens its plan, from Home and from its board', async ({ page }) => {
  await ask(SLUG, 'Q-201', 'TASK-201', 'Which way?', '2026-12-01T10:00:00Z');
  await page.goto(`${B}/activity`);
  await page.locator('.pm-needs .list-row', { hasText: 'TASK-201' }).click();
  await expect(page.locator('.pm-slide')).toContainText('The open plan');
  await home(page);
  await page.locator('.pm-director .list-row', { hasText: 'Which way?' }).click();
  await expect(page).toHaveURL(new RegExp(`${B}/plans\\?open=PLAN-201$`));
});

test('a closed plan is not open on any page', async ({ page }) => {
  await page.goto(`${B}/plans`);
  await expect(page.locator('.pm-topbar-sub')).toHaveText('1 in flight');
  await expect(page.locator('.pm-nav button', { hasText: 'Plans' })).toContainText('1');
  expect(await groupIds(page, 'In flight')).toEqual(['PLAN-201']);
  expect(await groupIds(page, 'Done')).toEqual(['PLAN-202', 'PLAN-203']);
  await page.goto(`${B}/tickets`);
  const column = (name: string) => page.locator('.pm-column', { has: page.locator('.pm-column-title', { hasText: name }) }).locator('.pm-card-id');
  await expect(column('Planned')).toHaveText(['PLAN-201']);
  expect((await column('Done').allTextContents()).sort()).toEqual(['PLAN-202', 'PLAN-203', 'SB-202']);
  // The project's strip: the closed plan is faded, as the done one is.
  await page.goto(`${B}/project/SPRINT-201`);
  const plan = (id: string) => page.locator('.pm-exec-strip button', { hasText: id });
  await expect(plan('PLAN-201')).toHaveCSS('opacity', '1');
  await expect(plan('PLAN-202')).toHaveCSS('opacity', '0.5');
  // Home: no row for the plan or its task that was in progress, and a search finds both as done.
  await home(page);
  expect(await groupIds(page, 'In progress', true)).toEqual([]);
  await expect(page.locator('.pm-director .pm-row-key', { hasText: 'PLAN-202' })).toHaveCount(0);
  await page.locator('#pm-director-search').fill('task-203');
  await expect(page.locator('.pm-group[data-group="Done"] .pm-group-count')).toHaveText('1');
  expect(await groupIds(page, 'Done')).toEqual(['TASK-203']);
});

test('a project has one progress number everywhere', async ({ page }) => {
  // SPRINT-201: PLAN-201 1/2 and PLAN-203 2/2; the closed PLAN-202 counts for nothing.
  await home(page);
  const onHome = page.locator('.pm-subgroup', { has: page.locator('.pm-group-id', { hasText: 'SPRINT-201' }) });
  await expect(onHome.locator('.pm-group-extra')).toContainText('3/4');
  await page.goto(`${B}/project/SPRINT-201?open=SPRINT-201`);
  await expect(progressOf(page, 'Planned work')).toContainText('3/4');
  await expect(page.locator('.pm-strip')).toContainText('3/4 tasks done');
  await expect(page.locator('.pm-slide')).toContainText('3/4 tasks done');
  // SPRINT-202 has no plan: its issues count, the closed one as resolved.
  await page.goto(`${B}/project/SPRINT-202`);
  await expect(progressOf(page, 'Loose issues')).toContainText('1/2');
  await expect(page.locator('.pm-strip')).toContainText('1/2 issues done');
});

test('a project with its tasks done stays in the sidebar while an issue of it is open', async ({ page }) => {
  await sql(`UPDATE records SET status = 'done' WHERE key = 'TASK-201' AND board_id = ${board}`);
  await setStage('PLAN-201', 'done');
  await page.goto(`${B}/plans`);
  await expect(progressOf(page, 'Planned work')).toContainText('4/4');
  await setStage('SB-203', 'done');
  await page.reload();
  await expect(progressOf(page, 'Loose issues')).toBeVisible();
  await expect(progressOf(page, 'Planned work')).toHaveCount(0);
});

const live = (page: Page) => expect(page.locator('[data-live="true"]')).toBeVisible();
const group = (page: Page, name: string) => page.locator(`.pm-content .pm-group[data-group="${name}"] .pm-group-count`);

test('live: a change to one record brings the facts of the others up to date', async ({ page }) => {
  await page.goto(`${B}/inbox`);
  await live(page);
  await expect(page.locator('.list-row', { hasText: 'SB-203' }).locator('[data-chip="plan"]')).toHaveText('PLAN-201');
  await expect(progressOf(page, 'Planned work')).toContainText('3/4');
  // The event names PLAN-201 only. SB-203 goes back to the backlog, and the project counts PLAN-203.
  await setStage('PLAN-201', 'closed');
  await expect(group(page, 'Active')).toHaveCount(0);
  await expect(group(page, 'Backlog')).toHaveText('4');
  await expect(page.locator('.list-row', { hasText: 'SB-203' }).locator('[data-chip="plan"]')).toHaveCount(0);
  await expect(progressOf(page, 'Planned work')).toContainText('2/2');
  await setStage('PLAN-201', 'planned');
  await expect(group(page, 'Active')).toHaveText('1');
  // A task that names an issue for the first time: the event is the plan's.
  await sql(`UPDATE records SET title = 'Task 1: fix SB-203 and SB-206' WHERE key = 'TASK-201' AND board_id = ${board}`);
  await expect(group(page, 'Active')).toHaveText('2');
  // A question, then its answer: what needs Terje.
  const activity = page.locator('.pm-nav button', { hasText: 'Activity' });
  await expect(activity).toContainText('1');
  await ask(SLUG, 'Q-201', 'TASK-201', 'Which way?', '2026-12-01T10:00:00Z');
  await expect(activity).toContainText('2');
  await sql(`UPDATE questions SET answer = 'Left', answered_at = now() WHERE board_id = ${board}`);
  await expect(activity).toContainText('1');
});

const FACTS = `**${API}/items?derived=true&fields=*`;

test('live: a slow answer never replaces a newer one', async ({ page }) => {
  let reads = 0;
  await page.route(FACTS, async (route) => {
    const res = await route.fetch();
    // The first read's answer, made while the plan was closed, comes late.
    if (reads++ === 0) await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ response: res });
  });
  await page.goto(`${B}/inbox`);
  await live(page);
  await setStage('PLAN-201', 'closed');
  await expect.poll(() => reads).toBe(1);
  await page.waitForTimeout(300);
  await setStage('PLAN-201', 'planned');
  await page.waitForTimeout(2500);
  expect(reads).toBe(2);
  await expect(group(page, 'Active')).toHaveText('1');
});

test('live: a read that fails is tried again', async ({ page }) => {
  let reads = 0;
  await page.route(FACTS, (route) => (reads++ === 0 ? route.fulfill({ status: 500, body: 'down' }) : route.continue()));
  await page.goto(`${B}/inbox`);
  await live(page);
  await setStage('PLAN-201', 'closed');
  await expect(group(page, 'Backlog')).toHaveText('4', { timeout: 10_000 });
  expect(reads).toBe(2);
});
