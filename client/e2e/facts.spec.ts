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
  // SPRINT-201: PLAN-201 1/2 and PLAN-203 2/2; the closed PLAN-202 has no done task to count.
  await home(page);
  const onHome = page.locator('.pm-subgroup', { has: page.locator('.pm-group-id', { hasText: 'SPRINT-201' }) });
  await expect(onHome.locator('.pm-group-extra')).toContainText('3/4');
  await page.goto(`${B}/project/SPRINT-201?open=SPRINT-201`);
  await expect(progressOf(page, 'Planned work')).toContainText('3/4');
  await expect(page.locator('.pm-strip')).toContainText('3/4 tasks done');
  await expect(page.locator('.pm-slide')).toContainText('3/4 tasks done');
  // SPRINT-202 has no plan: its issues count, without the closed one.
  await page.goto(`${B}/project/SPRINT-202`);
  await expect(progressOf(page, 'Loose issues')).toContainText('0/1');
  await expect(page.locator('.pm-strip')).toContainText('0/1 issues done');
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
  // The event names PLAN-201 only. SB-203 goes back to the backlog, and the project drops the task that was left.
  await setStage('PLAN-201', 'closed');
  await expect(group(page, 'Active')).toHaveCount(0);
  await expect(group(page, 'Backlog')).toHaveText('4');
  await expect(page.locator('.list-row', { hasText: 'SB-203' }).locator('[data-chip="plan"]')).toHaveCount(0);
  await expect(progressOf(page, 'Planned work')).toContainText('3/3');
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

// ---------- When reads fail, and when events are missed ----------

const notLive = (page: Page) => expect(page.locator('[data-live="false"]')).toBeVisible();
const ALL = `**${API}/items?derived=true`;
const row = (page: Page, id: string) => page.locator('.list-row', { hasText: id });
/** A change that no event tells of, as one made while nothing listened. */
const silently = (statement: string) => sql(`SET session_replication_role = replica; ${statement}`);
const retitle = (key: string, title: string) => `UPDATE records SET title = '${title}' WHERE key = '${key}' AND board_id = ${board}`;
const resync = () => sql(`SELECT pg_notify('board_changes', json_build_object('board', id, 'entity', 'board', 'id', '', 'action', 'resync')::text) FROM boards WHERE slug = '${SLUG}'`);
const many = (statement: string) => sql(statement.replace('$BOARD', board));
const addMany = () =>
  many(`INSERT INTO records (id, board_id, key, kind, type, title, stage, fields, created_at, updated_at)
        SELECT gen_random_uuid(), $BOARD, 'SB-' || n, 'item', 'issue', 'One of many', 'inbox', '{}', now(), now() FROM generate_series(301, 340) n`);

test('live: a resync loads what no event told of', async ({ page }) => {
  await page.goto(`${B}/inbox`);
  await live(page);
  await silently(retitle('SB-206', 'Changed in silence'));
  await page.waitForTimeout(500);
  await expect(row(page, 'SB-206')).toContainText('A plain issue');
  await resync();
  await expect(row(page, 'SB-206')).toContainText('Changed in silence');
  await live(page);
});

test('live: a stream that comes back after a drop loads what was missed', async ({ page }) => {
  let streams = 0;
  let back = () => {};
  const held = new Promise<void>((r) => (back = r));
  await page.route(`**${API}/events`, async (route) => {
    // The first stream opens and ends at once. The browser asks again after 100 ms.
    if (streams++ === 0) return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 100\n\n' });
    await held;
    await route.continue();
  });
  await page.goto(`${B}/inbox`);
  await expect(row(page, 'SB-206')).toContainText('A plain issue');
  await expect.poll(() => streams).toBe(2);
  await notLive(page);
  await silently(retitle('SB-206', 'Changed during the drop'));
  back();
  await expect(row(page, 'SB-206')).toContainText('Changed during the drop');
  await live(page);
});

test('live: a change made while the board loads is not missed, and the board loads once', async ({ page }) => {
  let loads = 0;
  let early = -1;
  await page.route(`**${API}/events`, async (route) => {
    await new Promise((r) => setTimeout(r, 500));
    early = loads;
    await route.continue();
  });
  await page.route(ALL, async (route) => {
    loads++;
    const res = await route.fetch();
    // The change comes after the server answered, before the page has the answer.
    if (loads === 1) {
      await sql(retitle('SB-206', 'Changed during the load'));
      await new Promise((r) => setTimeout(r, 300));
    }
    await route.fulfill({ response: res });
  });
  await page.goto(`${B}/inbox`);
  await expect(row(page, 'SB-206')).toContainText('Changed during the load');
  await live(page);
  expect(early).toBe(0); // the load waits for the stream
  expect(loads).toBe(1);
});

test('live: a board shows when its stream does not answer', async ({ page }) => {
  await page.route(`**${API}/events`, () => {}); // never answered
  await page.goto(`${B}/inbox`);
  await expect(row(page, 'SB-206')).toBeVisible({ timeout: 10_000 });
  await notLive(page);
});

/** Events come one by one. A slow read of SB-205 holds those that follow, so they are read together. */
async function holdEvents(page: Page) {
  let reading = false;
  await page.route(`**${API}/items/SB-205?derived=true`, async (route) => {
    reading = true;
    await new Promise((r) => setTimeout(r, 1000));
    await route.continue();
  });
  await sql(retitle('SB-205', 'Read slowly'));
  await expect.poll(() => reading).toBe(true);
}

test('live: many changes at once load the board, not each record', async ({ page }) => {
  await addMany();
  let one = 0;
  page.on('request', (r) => /\/items\/SB-3\d\d/.test(r.url()) && one++);
  await page.goto(`${B}/inbox`);
  await live(page);
  await expect(group(page, 'Backlog')).toHaveText('43');
  await holdEvents(page);
  await many(`UPDATE records SET stage = 'done' WHERE board_id = $BOARD AND title = 'One of many'`);
  await expect(group(page, 'Backlog')).toHaveText('3');
  expect(one).toBe(0);
  await live(page);
});

test('live: when a reload fails the board stays, says it is not live, and comes back', async ({ page }) => {
  await addMany();
  await page.goto(`${B}/inbox`);
  await live(page);
  await expect(group(page, 'Backlog')).toHaveText('43');
  let down = true;
  let tries = 0;
  await page.route(ALL, (route) => (tries++, down ? route.fulfill({ status: 500, body: 'down' }) : route.continue()));
  await holdEvents(page);
  await many(`UPDATE records SET archived_at = now() WHERE board_id = $BOARD AND title = 'One of many'`);
  await expect.poll(() => tries, { timeout: 10_000 }).toBeGreaterThan(1);
  await notLive(page);
  await expect(row(page, 'SB-206')).toBeVisible();
  await expect(page.locator('.pm-app')).toBeVisible();
  down = false;
  await expect(group(page, 'Backlog')).toHaveText('3', { timeout: 15_000 });
  await live(page);
});

test('live: a resync whose reload fails keeps the board too', async ({ page }) => {
  await page.goto(`${B}/inbox`);
  await live(page);
  let tries = 0;
  await page.route(ALL, (route) => (tries++ === 0 ? route.fulfill({ status: 500, body: 'down' }) : route.continue()));
  await silently(retitle('SB-206', 'Changed in silence'));
  await resync();
  await notLive(page);
  await expect(row(page, 'SB-206')).toContainText('A plain issue');
  await expect(row(page, 'SB-206')).toContainText('Changed in silence', { timeout: 10_000 });
  await live(page);
});

test('a board whose first load fails shows the error, then the board when it loads', async ({ page }) => {
  let tries = 0;
  await page.route(ALL, (route) => (tries++ === 0 ? route.fulfill({ status: 500, body: 'down' }) : route.continue()));
  await page.goto(`${B}/inbox`);
  await expect(page.locator('body')).toContainText(`Could not load ${SLUG}`);
  await expect(row(page, 'SB-206')).toBeVisible({ timeout: 10_000 });
  await live(page);
});

test('live: one record that never loads holds back no other, and is tried less and less', async ({ page }) => {
  let broken = true;
  const at: number[] = [];
  await page.route(`**${API}/items/SB-206?derived=true`, (route) => {
    at.push(Date.now());
    return broken ? route.fulfill({ status: 500, body: 'poison' }) : route.continue();
  });
  await page.goto(`${B}/inbox`);
  await live(page);
  // Both in one statement, so one read holds both.
  await sql(`UPDATE records SET title = title || ', changed' WHERE key IN ('SB-205', 'SB-206') AND board_id = ${board}`);
  await expect(row(page, 'SB-205')).toContainText('A grill label alone, changed');
  await notLive(page);
  await expect(row(page, 'SB-206')).toContainText('A plain issue');
  // With no other event, the waits grow: about 2 s, then 4 s. The count starts at the last try so far.
  const from = at.length - 1;
  await expect.poll(() => at.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(from + 3);
  expect(at[from + 2] - at[from + 1]).toBeGreaterThan((at[from + 1] - at[from]) * 1.5);
  // The next wait is 8 s. A change to another record does not wait for it.
  await sql(retitle('SB-207', 'Changed meanwhile'));
  await expect(row(page, 'SB-207')).toContainText('Changed meanwhile', { timeout: 3000 });
  await notLive(page);
  broken = false;
  await sql(retitle('SB-207', 'Changed again'));
  await expect(row(page, 'SB-206')).toContainText('A plain issue, changed');
  await live(page);
});

test('a board shows when only its needs fail, and never says that nothing needs you', async ({ page }) => {
  let down = true;
  await page.route(`**${API}/needs`, (route) => (down ? route.fulfill({ status: 500, body: 'down' }) : route.continue()));
  await home(page);
  await expect(page.locator('.pm-content')).toContainText('What needs you on Facts Board could not load.');
  await expect(page.locator('.pm-content')).not.toContainText('Could not load Facts Board');
  expect(await groupIds(page, 'Exploring', true)).toEqual(['SB-204']);
  await page.goto(`${B}/activity`);
  await expect(page.locator('.pm-needs-unknown')).toHaveText('What needs you could not load.');
  await notLive(page);
  await page.locator('.pm-nav button', { hasText: 'Activity' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('What needs you could not load.');
  down = false;
  await expect(page.locator('.pm-needs .list-row')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('.pm-needs-unknown')).toHaveCount(0);
  await live(page);
});

test('home says nothing needs you only when every board answered', async ({ page }) => {
  // Every board but this one answers with nothing.
  const nothing = { questions: [], urgent: [], nextUp: [], backlog: { count: 0, cap: 30, over: 0 }, heap: 0 };
  let down = true;
  await page.route('**/api/boards/*/needs', (route) => (down && route.request().url().includes(SLUG) ? route.fulfill({ status: 500, body: 'down' }) : route.fulfill({ json: nothing })));
  await home(page);
  await expect(page.locator('.pm-needs-unknown')).toBeVisible();
  await expect(page.locator('.pm-content')).not.toContainText('Nothing needs you.');
  down = false;
  await home(page);
  await expect(page.locator('.pm-summary')).toContainText('Nothing needs you.');
});

test('activity fades a closed record as it fades a done one', async ({ page }) => {
  await sql(`UPDATE records SET stage = 'done', done_at = now() WHERE key = 'SB-205' AND board_id = ${board}`);
  await page.goto(`${B}/activity`);
  const faded = page.locator('.pm-activity .pm-activity-done');
  await expect(faded.filter({ hasText: 'SB-205' })).toHaveCount(1);
  await expect(faded.filter({ hasText: 'SB-202' })).toHaveCount(1); // closed
  await expect(faded).toHaveCount(2);
});

test('live: a change that comes during a read that fails does not wait for the retry', async ({ page }) => {
  let reads = 0;
  await page.route(`**${API}/items/SB-206?derived=true`, async (route) => {
    reads++;
    await new Promise((r) => setTimeout(r, 1000));
    await route.fulfill({ status: 500, body: 'poison' });
  });
  await page.goto(`${B}/inbox`);
  await live(page);
  await sql(retitle('SB-206', 'Never read'));
  await expect.poll(() => reads).toBe(1);
  await sql(retitle('SB-207', 'Changed during the read'));
  const t = Date.now();
  await expect(row(page, 'SB-207')).toContainText('Changed during the read', { timeout: 10_000 });
  // One second for the read that fails and one for the next. The wait for a retry would add two.
  expect(Date.now() - t).toBeLessThan(3000);
});
