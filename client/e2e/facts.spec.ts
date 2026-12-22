import { expect, test, type Page } from '@playwright/test';
import { ask, sql, writer } from './db';

// One set of rules (DD-044 points 7 and 8, TASK-046): the server says what is open, active,
// exploring, in which column a piece of work stands and what needs Terje, and every page shows that. These tests take real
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
  blockedBy?: string[];
  /** How long ago it was claimed, as SQL: '1 hour'. */
  claimed?: string;
  fields?: object;
}
async function add(r: Rec) {
  const kind = r.kind ?? 'item';
  await sql(
    `INSERT INTO records (id, board_id, key, kind, type, title, stage, status, priority, sprint_key, parent_id, position, fields, blocked_by, assignee, assigned_at, created_at, updated_at)
     SELECT gen_random_uuid(), b.id, $2, $3, $4, $5, $6, $7, $8, $9,
            (SELECT p.id FROM records p WHERE p.board_id = b.id AND p.key = $10),
            CASE WHEN $10::text IS NULL THEN NULL ELSE (SELECT count(*) FROM records t JOIN records p ON p.id = t.parent_id WHERE p.board_id = b.id AND p.key = $10) END,
            $11, $12, CASE WHEN $13::text IS NULL THEN NULL ELSE 'claude' END, now() - $13::interval, now(), now()
     FROM boards b WHERE b.slug = $1`,
    [SLUG, r.key, kind, kind === 'item' ? (r.type ?? 'issue') : null, r.title, r.stage ?? (kind === 'item' ? 'inbox' : null), r.status ?? null, r.priority ?? null, r.sprint ?? null, r.parent ?? null, r.fields ?? {}, r.blockedBy ?? [], r.claimed ?? null],
  );
}
const board = `(SELECT id FROM boards WHERE slug = '${SLUG}')`;
const setStage = (key: string, stage: string) => sql(`UPDATE records SET stage = $1 WHERE key = $2 AND board_id = ${board}`, [stage, key]);

async function clear() {
  // A test may rename the board, or make another: their slugs all begin the same way.
  const mine = `(SELECT id FROM boards WHERE slug LIKE '${SLUG}%')`;
  await sql(`DELETE FROM questions WHERE board_id IN ${mine}`);
  await sql(`DELETE FROM records WHERE board_id IN ${mine} AND kind = 'task'`);
  await sql(`DELETE FROM records WHERE board_id IN ${mine}`);
  await sql(`DELETE FROM board_aliases WHERE board_id IN ${mine}`);
  await sql(`DELETE FROM boards WHERE slug LIKE '${SLUG}%'`);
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
const projectRow = (page: Page, name: string) => page.locator('.pm-project-row', { hasText: name });
const progressOf = (page: Page, name: string) => projectRow(page, name).locator('.pm-progress-n');
/** What the sidebar says needs Terje on this board, or no count. */
const needsCount = (page: Page) => page.locator('.pm-board-row', { hasText: 'Facts Board' }).locator('.nav-row-count');

test('one record has one answer on Home, on its board and in /needs', async ({ page, request }) => {
  await ask(SLUG, 'Q-201', 'TASK-201', 'Which way?', '2026-12-01T10:00:00Z');
  const needs = await (await request.get(`${API}/needs`)).json();
  const waiting = [...needs.questions.map((q: { on: string }) => q.on), ...needs.urgent.map((u: { id: string }) => u.id)].sort();
  expect(waiting).toEqual(['SB-201', 'TASK-201']); // not the closed SB-202, not the decision DD-201

  await home(page);
  expect(await groupIds(page, 'Needs you', true)).toEqual(waiting);
  expect(await groupIds(page, 'Exploring', true)).toEqual(['SB-204']);
  await page.goto(B);
  await expect(page.locator('.pm-overview')).toBeVisible();
  expect(await groupIds(page, 'Needs you')).toEqual(waiting);
  expect(await groupIds(page, 'Exploring')).toEqual(['SB-204']);
  await expect(needsCount(page)).toHaveText('2');

  await page.goto(`${B}/issues`);
  await expect(page.locator('.pm-content .pm-group')).toHaveText(['In a plan1', 'Exploring1', 'Inbox4']);
  expect(await groupIds(page, 'In a plan')).toEqual(['SB-203']);
  expect(await groupIds(page, 'Exploring')).toEqual(['SB-204']);
  expect(await groupIds(page, 'Inbox')).toEqual(['SB-201', 'SB-205', 'SB-206', 'SB-207']);
  // Urgent first in its group, though it is not the newest.
  await expect(page.locator('.pm-group-section', { has: page.locator('> .pm-group[data-group="Inbox"]') }).locator('.pm-row-key').first()).toHaveText('SB-201');
  // The cap counts every open issue in no plan: the urgent and the exploring one too.
  expect(needs.backlog.count).toBe(5);
  await expect(page.locator('.pm-topbar-sub')).toHaveText('6 open');
});

/** One issue for every way two states can meet. Done, a live claim and a blocker win over next up,
 *  next up wins over exploring, and an open plan's issue is ready, not in the inbox. */
const MEET: (Rec & { column: string })[] = [
  { key: 'SB-221', title: 'Next up', fields: { nextUp: { reason: 'small' } }, column: 'ready' },
  { key: 'SB-222', title: 'Next up and exploring', fields: { nextUp: { reason: 'soon' }, exploring: true }, column: 'ready' },
  { key: 'SB-223', title: 'Next up, exploring and claimed', fields: { nextUp: {}, exploring: true }, claimed: '1 hour', column: 'progress' },
  { key: 'SB-224', title: 'Next up, exploring and blocked', fields: { nextUp: {}, exploring: true }, blockedBy: ['SB-201'], column: 'blocked' },
  { key: 'SB-225', title: 'Next up and done', fields: { nextUp: {} }, stage: 'done', column: 'done' },
  { key: 'SB-226', title: 'Claimed and blocked', claimed: '1 hour', blockedBy: ['SB-201'], column: 'progress' },
  { key: 'SB-227', title: 'A claim that lapsed', claimed: '5 hours', column: 'inbox' },
  { key: 'SB-228', title: 'Blocked by a done issue', blockedBy: ['SB-225'], column: 'inbox' },
];

test('the list and the board agree: every issue in one state, and the same count for each', async ({ page }) => {
  for (const r of MEET) await add(r);
  const expected: Record<string, string[]> = { inbox: ['SB-201', 'SB-205', 'SB-206', 'SB-207'], exploring: ['SB-204'], blocked: [], ready: ['SB-203'], progress: [], done: [] };
  for (const r of MEET) expected[r.column].push(r.key);
  for (const ids of Object.values(expected)) ids.sort();

  await page.goto(`${B}/issues?view=board`);
  await expect(page.locator('.pm-board')).toBeVisible();
  const counts: Record<string, string> = {};
  for (const [name, ids] of Object.entries(expected)) {
    const column = page.locator(`.pm-board > [data-column="${name}"]`);
    expect((await column.locator('.pm-card-id').allTextContents()).sort(), name).toEqual(ids);
    counts[name] = (await column.locator('.pm-board-head > span').textContent())!;
    expect(counts[name], name).toBe(String(ids.length));
  }

  await page.locator('.pm-topbar').getByText('List', { exact: true }).click();
  await expect(page.locator('.pm-content .list-row').first()).toBeVisible();
  // Ready is two groups in the list: what triage picked, and what an open plan carries.
  expect(await groupIds(page, 'Next up')).toEqual(['SB-221', 'SB-222']);
  expect(await groupIds(page, 'In a plan')).toEqual(['SB-203']);
  const inList = async (name: string) => Number((await group(page, name).count()) ? await group(page, name).textContent() : 0);
  const names = { inbox: ['Inbox'], exploring: ['Exploring'], blocked: ['Blocked'], ready: ['Next up', 'In a plan'], progress: ['In progress'], done: ['Done'] };
  await page.locator('.pm-group[data-group="Done"]').click();
  for (const [column, groups] of Object.entries(names)) {
    expect((await Promise.all(groups.map((g) => groupIds(page, g)))).flat().sort(), column).toEqual(expected[column]);
    expect(String((await Promise.all(groups.map(inList))).reduce((a, b) => a + b)), column).toBe(counts[column]);
  }
  // The front page and Home put them in the same states.
  await page.goto(B);
  await expect(page.locator('.pm-overview')).toBeVisible();
  expect(await groupIds(page, 'In progress')).toEqual(expected.progress);
  expect(await groupIds(page, 'Exploring')).toEqual(expected.exploring);
});

test('a question on a task opens its plan, from Home and from its board', async ({ page }) => {
  await ask(SLUG, 'Q-201', 'TASK-201', 'Which way?', '2026-12-01T10:00:00Z');
  await page.goto(B);
  await page.locator('.pm-overview .list-row', { hasText: 'TASK-201' }).click();
  await expect(page).toHaveURL(new RegExp(`${B}\\?open=PLAN-201$`));
  await expect(page.locator('.pm-slide')).toContainText('The open plan');
  await home(page);
  await page.locator('.pm-overview .list-row', { hasText: 'Which way?' }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?open=PLAN-201&on=${SLUG}$`));
  await expect(page.locator('.pm-slide')).toContainText('The open plan');
});

test('a closed plan is not open on any page', async ({ page }) => {
  await page.goto(`${B}/projects`);
  await expect(page.locator('.pm-topbar-sub')).toHaveText('2 active');
  await expect(page.locator('.pm-project-block .pm-row-indent .pm-row-key')).toHaveText(['PLAN-201']);
  // The project's page: as the board, no card for the closed plan's leftover task.
  await page.goto(`${B}/project/SPRINT-201?view=board`);
  const column = (name: string) => page.locator(`.pm-board > [data-column="${name}"]`);
  await expect(column('ready').locator('.pm-card-id')).toHaveText(['TASK-201']);
  await expect(column('progress').locator('.pm-card')).toHaveCount(0);
  await expect(page.locator('.pm-card', { hasText: 'TASK-203' })).toHaveCount(0);
  // As the list: under Done, with the done plan, and marked closed.
  await page.goto(`${B}/project/SPRINT-201?view=list`);
  await expect(page.locator('.pm-plan-block .pm-row-key')).toHaveText(['PLAN-201', 'TASK-201']);
  await page.locator('.pm-group[data-group="Done"]').click();
  expect(await groupIds(page, 'Done')).toEqual(['PLAN-202', 'PLAN-203']);
  await expect(page.locator('.list-row', { hasText: 'PLAN-202' }).locator('[data-chip="closed"]')).toHaveText('Closed');
  // Home: no row for the plan or its task that was in progress, and a search finds both as done.
  await home(page);
  expect(await groupIds(page, 'In progress', true)).toEqual([]);
  await expect(page.locator('.pm-overview .pm-row-key', { hasText: 'PLAN-202' })).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pm-qo-input').fill('task-203');
  await expect(page.locator('.pm-qo-row')).toHaveCount(1);
  await expect(page.locator('.pm-qo-row').getByRole('img', { name: 'Dropped' })).toBeVisible();
});

test('a project has one progress number everywhere', async ({ page }) => {
  // SPRINT-201: PLAN-201 1/2 and PLAN-203 2/2; the closed PLAN-202 has no done task to count.
  // SPRINT-202 has no plan: its issues count, without the closed one.
  for (const path of ['/', B, `${B}/projects`]) {
    await page.goto(path);
    await expect(progressOf(page, 'Planned work'), path).toHaveText('3/4');
    await expect(progressOf(page, 'Loose issues'), path).toHaveText('0/1');
  }
  await page.goto(`${B}/project/SPRINT-201?open=SPRINT-201`);
  await expect(page.locator('.pm-project-progress')).toHaveText('3/4 tasks done');
  await expect(page.locator('.pm-slide')).toContainText('3/4 tasks done');
  await page.goto(`${B}/project/SPRINT-202`);
  await expect(page.locator('.pm-project-progress')).toHaveText('0/1 issues done');
});

test('a project with its tasks done still says that an issue of it is open', async ({ page }) => {
  await sql(`UPDATE records SET status = 'done' WHERE key = 'TASK-201' AND board_id = ${board}`);
  await setStage('PLAN-201', 'done');
  await page.goto(`${B}/projects`);
  await expect(progressOf(page, 'Planned work')).toHaveText('4/4');
  await expect(projectRow(page, 'Planned work').locator('[data-chip="issues"]')).toHaveText('1 open issue');
  await setStage('SB-203', 'done');
  await expect(projectRow(page, 'Planned work').locator('[data-chip="idle"]')).toHaveText('Nothing left open');
  await expect(projectRow(page, 'Planned work').locator('[data-chip="issues"]')).toHaveCount(0);
});

const live = (page: Page) => expect(page.locator('[data-live="true"]')).toBeVisible();
const group = (page: Page, name: string) => page.locator(`.pm-content .pm-group[data-group="${name}"] .pm-group-count`);

test('live: a change to one record brings the facts of the others up to date', async ({ page }) => {
  await page.goto(`${B}/issues`);
  await live(page);
  await expect(page.locator('.list-row', { hasText: 'SB-203' }).locator('[data-chip="plan"]')).toHaveText('PLAN-201');
  // The event names PLAN-201 only. SB-203 goes back to the inbox, and the project drops the task that was left.
  await setStage('PLAN-201', 'closed');
  await expect(group(page, 'In a plan')).toHaveCount(0);
  await expect(group(page, 'Inbox')).toHaveText('5');
  await expect(page.locator('.list-row', { hasText: 'SB-203' }).locator('[data-chip="plan"]')).toHaveCount(0);
  await page.locator('.pm-board-pages').getByText('Projects').click();
  await expect(progressOf(page, 'Planned work')).toHaveText('3/3');
  await setStage('PLAN-201', 'planned');
  await expect(progressOf(page, 'Planned work')).toHaveText('3/4');
  await page.locator('.pm-board-pages').getByText('Issues').click();
  await expect(group(page, 'In a plan')).toHaveText('1');
  // A task that names an issue for the first time: the event is the plan's.
  await sql(`UPDATE records SET title = 'Task 1: fix SB-203 and SB-206' WHERE key = 'TASK-201' AND board_id = ${board}`);
  await expect(group(page, 'In a plan')).toHaveText('2');
  // A question, then its answer: what needs Terje.
  await expect(needsCount(page)).toHaveText('1');
  await ask(SLUG, 'Q-201', 'TASK-201', 'Which way?', '2026-12-01T10:00:00Z');
  await expect(needsCount(page)).toHaveText('2');
  await sql(`UPDATE questions SET answer = 'Left', answered_at = now() WHERE board_id = ${board}`);
  await expect(needsCount(page)).toHaveText('1');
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
  await page.goto(`${B}/issues`);
  await live(page);
  await setStage('PLAN-201', 'closed');
  await expect.poll(() => reads).toBe(1);
  await page.waitForTimeout(300);
  await setStage('PLAN-201', 'planned');
  await page.waitForTimeout(2500);
  expect(reads).toBe(2);
  await expect(group(page, 'In a plan')).toHaveText('1');
});

test('live: a read that fails is tried again', async ({ page }) => {
  let reads = 0;
  await page.route(FACTS, (route) => (reads++ === 0 ? route.fulfill({ status: 500, body: 'down' }) : route.continue()));
  await page.goto(`${B}/issues`);
  await live(page);
  await setStage('PLAN-201', 'closed');
  await expect(group(page, 'Inbox')).toHaveText('5', { timeout: 10_000 });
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
  await page.goto(`${B}/issues`);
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
  await page.route(`**/api/events`, async (route) => {
    // The first stream opens and ends at once. The browser asks again after 100 ms.
    if (streams++ === 0) return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 100\n\n' });
    await held;
    await route.continue();
  });
  await page.goto(`${B}/issues`);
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
  await page.route(`**/api/events`, async (route) => {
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
  await page.goto(`${B}/issues`);
  await expect(row(page, 'SB-206')).toContainText('Changed during the load');
  await live(page);
  expect(early).toBe(0); // the load waits for the stream
  expect(loads).toBe(1);
});

test('live: a board shows when its stream does not answer', async ({ page }) => {
  await page.route(`**/api/events`, () => {}); // never answered
  await page.goto(`${B}/issues`);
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
  await page.goto(`${B}/issues`);
  await live(page);
  await expect(group(page, 'Inbox')).toHaveText('44');
  await holdEvents(page);
  await many(`UPDATE records SET stage = 'done' WHERE board_id = $BOARD AND title = 'One of many'`);
  await expect(group(page, 'Inbox')).toHaveText('4');
  expect(one).toBe(0);
  await live(page);
});

test('live: when a reload fails the board stays, says it is not live, and comes back', async ({ page }) => {
  await addMany();
  await page.goto(`${B}/issues`);
  await live(page);
  await expect(group(page, 'Inbox')).toHaveText('44');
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
  await expect(group(page, 'Inbox')).toHaveText('4', { timeout: 15_000 });
  await live(page);
});

test('live: a resync whose reload fails keeps the board too', async ({ page }) => {
  await page.goto(`${B}/issues`);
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
  await page.goto(`${B}/issues`);
  await expect(page.locator('body')).toContainText('Could not load Facts Board');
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
  await page.goto(`${B}/issues`);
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
  await page.goto(B);
  await expect(page.locator('.pm-needs-unknown')).toHaveText('What needs you could not load.');
  await expect(page.locator('.pm-content')).not.toContainText('Nothing needs you.');
  await notLive(page);
  await page.locator('.pm-board-row', { hasText: 'Facts Board' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('What needs you could not load.');
  down = false;
  await expect.poll(() => groupIds(page, 'Needs you'), { timeout: 15_000 }).toEqual(['SB-201']);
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
  await page.goto(`${B}/issues`);
  await live(page);
  await sql(retitle('SB-206', 'Never read'));
  await expect.poll(() => reads).toBe(1);
  await sql(retitle('SB-207', 'Changed during the read'));
  const t = Date.now();
  await expect(row(page, 'SB-207')).toContainText('Changed during the read', { timeout: 10_000 });
  // One second for the read that fails and one for the next. The wait for a retry would add two.
  expect(Date.now() - t).toBeLessThan(3000);
});

// ---------- Home, and one stream for every board ----------

test('live: Home shows a change on any board, over one event stream', async ({ page }) => {
  const streams: string[] = [];
  page.on('request', (r) => r.url().includes('/events') && streams.push(new URL(r.url()).pathname));
  await home(page);
  await live(page);
  expect(await groupIds(page, 'Exploring', true)).toEqual(['SB-204']);
  await sql(`UPDATE records SET fields = '{"exploring": true}' WHERE key = 'SB-206' AND board_id = ${board}`);
  await expect.poll(() => groupIds(page, 'Exploring', true)).toEqual(['SB-204', 'SB-206']);
  await ask(SLUG, 'Q-201', 'SB-205', 'Which way?', '2026-12-01T10:00:00Z');
  await expect.poll(() => groupIds(page, 'Needs you', true)).toEqual(['SB-201', 'SB-205']);
  // The other board's change too, over the same stream, also after a visit to a board's page.
  await page.locator('.pm-boards').getByText('Facts Board').click();
  await page.locator('.pm-sidebar').getByText('Home').click();
  const other = "WHERE key = 'SB-001' AND board_id = (SELECT id FROM boards WHERE slug = 'e2e')";
  try {
    await sql(`UPDATE records SET priority = 'urgent' ${other}`);
    await expect(page.locator('.pm-group-section', { has: page.locator('> .pm-group[data-group="Needs you"]') })).toContainText('Wire the frontier');
  } finally {
    await sql(`UPDATE records SET priority = 'high' ${other}`);
  }
  expect(streams).toEqual(['/api/events']);
});

test('live: on Home a board that fails after it showed stays, and the others go on', async ({ page }) => {
  await home(page);
  await live(page);
  let down = true;
  await page.route(ALL, (route) => (down ? route.fulfill({ status: 500, body: 'down' }) : route.continue()));
  await silently(retitle('SB-204', 'Changed in silence'));
  await resync();
  await notLive(page);
  const mine = page.locator('.pm-overview .list-row', { hasText: 'SB-204' }).filter({ hasText: 'Facts Board' });
  await expect(mine).toContainText('An exploring issue');
  await expect(page.locator('.pm-content')).not.toContainText('Could not load');
  down = false;
  await expect(mine).toContainText('Changed in silence', { timeout: 10_000 });
  await live(page);
});

test('live: a board added while the page is open joins the sidebar and Home', async ({ page }) => {
  await clear();
  await home(page);
  await live(page);
  await expect(page.locator('.pm-boards')).not.toContainText('Facts Board');
  await sql(`INSERT INTO boards (id, slug, name, config) VALUES (gen_random_uuid(), '${SLUG}', 'Facts Board', '{}')`);
  await add({ key: 'SB-204', title: 'An exploring issue', fields: { exploring: true } });
  await expect(page.locator('.pm-boards')).toContainText('Facts Board');
  await expect.poll(() => groupIds(page, 'Exploring', true)).toEqual(['SB-204']);
  // Nothing runs there, but its issue is new today: that is not "quiet since".
  await page.goto(B);
  await expect(page.locator('.pm-summary')).toHaveText(/^Nothing needs you\.\s*$/);
});

test('live: a stream the server refuses is opened again, and what was missed loads', async ({ page }) => {
  // A 502 closes an EventSource for good: the browser itself does not try again.
  let streams = 0;
  await page.route('**/api/events', (route) => (streams++ === 0 ? route.fulfill({ status: 502, body: 'restarting' }) : route.continue()));
  await page.goto(`${B}/issues`);
  await expect(row(page, 'SB-206')).toContainText('A plain issue');
  await notLive(page);
  await silently(retitle('SB-206', 'Changed during the restart'));
  await expect(row(page, 'SB-206')).toContainText('Changed during the restart', { timeout: 10_000 });
  await live(page);
  expect(streams).toBe(2);
});

test('live: a claim that lapses leaves In progress with no event', async ({ page }) => {
  // The claim ends 3 seconds from now: claims last 4 hours by default.
  await add({ key: 'SB-230', title: 'Claimed long ago', claimed: '3 hours 59 minutes 57 seconds' });
  await page.clock.install();
  await page.goto(`${B}/issues`);
  await expect(group(page, 'In progress')).toHaveText('1');
  await live(page);
  await page.waitForTimeout(3500);
  await page.clock.fastForward(40_000);
  await expect(group(page, 'In progress')).toHaveCount(0);
  await expect(group(page, 'Inbox')).toHaveText('5');
});

// ---------- The review of TASK-048 ----------

const col = (page: Page, name: string) => page.locator(`.pm-board > [data-column="${name}"]`);
const cards = async (page: Page, name: string) => (await col(page, name).locator('.pm-card-id').allTextContents()).sort();

test("a project's board shows an issue's own state, and folds it into its task's card only in the same column", async ({ page }) => {
  await add({ key: 'TASK-206', kind: 'task', title: 'Task 3: fix SB-231, SB-232 and SB-233', status: 'pending', parent: 'PLAN-201' });
  await add({ key: 'SB-231', title: 'Claimed', sprint: 'SPRINT-201', claimed: '1 hour' });
  await add({ key: 'SB-232', title: 'Exploring', sprint: 'SPRINT-201', fields: { exploring: true } });
  await add({ key: 'SB-233', title: 'Blocked', sprint: 'SPRINT-201', blockedBy: ['SB-201'] });
  await page.goto(`${B}/project/SPRINT-201`);
  await expect(page.locator('.pm-board')).toBeVisible();
  // SB-203 is ready, as its task is: that task's chip, and no card.
  expect(await cards(page, 'ready')).toEqual(['TASK-201', 'TASK-206']);
  await expect(col(page, 'ready').locator('.pm-card', { hasText: 'Fix SB-203' }).locator('[data-chip="issue"]')).toHaveText('SB-203');
  await expect(col(page, 'ready').locator('.pm-card', { hasText: 'TASK-206' }).locator('[data-chip="issue"]')).toHaveCount(0);
  expect(await cards(page, 'progress')).toEqual(['SB-231']);
  expect(await cards(page, 'exploring')).toEqual(['SB-232']);
  expect(await cards(page, 'blocked')).toEqual(['SB-233']);
  // The task runs: the claimed issue is in its column now, so it is its chip.
  await sql(`UPDATE records SET status = 'in_progress' WHERE key = 'TASK-206' AND board_id = ${board}`);
  await expect(col(page, 'progress').locator('.pm-card-id')).toHaveText(['TASK-206']);
});

/** What a mark looks like: its shape or icon, and how full it is. */
const look = (el: Element) => [...el.classList].filter((c) => /^(status-shape-|lucide-)/.test(c)).join(' ') + (el.getAttribute('data-progress') ?? '');

test('no two columns share a mark, and a row has the mark of its column', async ({ page }) => {
  for (const r of MEET) await add(r);
  await page.goto(`${B}/issues?view=board`);
  await expect(page.locator('.pm-board')).toBeVisible();
  const head: Record<string, string> = {};
  for (const c of ['inbox', 'exploring', 'blocked', 'ready', 'progress', 'done']) head[c] = await col(page, c).locator('.pm-board-head > .pm-group-mark').evaluate(look);
  expect(Object.values(head).every(Boolean)).toBe(true);
  expect(new Set(Object.values(head)).size).toBe(6);

  await page.goto(`${B}/issues?view=list`);
  await page.locator('.pm-group[data-group="Done"]').click();
  const section = (name: string) => page.locator('.pm-group-section', { has: page.locator(`> .pm-group[data-group="${name}"]`) });
  for (const [name, c] of [['Inbox', 'inbox'], ['Exploring', 'exploring'], ['Blocked', 'blocked'], ['Next up', 'ready'], ['In a plan', 'ready'], ['In progress', 'progress'], ['Done', 'done']]) {
    expect(await section(name).locator('.pm-group-mark').evaluate(look), `${name} head`).toBe(head[c]);
    const rows = await section(name).locator('.pm-status').evaluateAll((els) => els.map((e) => [...e.classList].filter((x) => /^(status-shape-|lucide-)/.test(x)).join(' ') + (e.getAttribute('data-progress') ?? '')));
    expect(new Set(rows), `${name} rows`).toEqual(new Set([head[c]]));
  }
  // A plan's tasks: the one that can start has the arrow too, not the empty ring of Exploring.
  await page.goto(`${B}/project/SPRINT-201?view=list`);
  expect(await row(page, 'TASK-201').locator('.pm-status').evaluate(look)).toBe(head.ready);
  await expect(row(page, 'TASK-201').getByRole('img', { name: 'Ready' })).toBeVisible();
});

test('in progress reads as one state: live while it runs, the same full pie at rest', async ({ page }) => {
  await add({ key: 'TASK-207', kind: 'task', title: 'Task 4: held, with no news', status: 'in_progress', parent: 'PLAN-201' });
  await page.goto(`${B}/project/SPRINT-201?view=list`);
  expect(await row(page, 'TASK-207').locator('.pm-status').evaluate(look)).toBe('status-shape-ring1');
  // The empty column's strip.
  await page.goto(`${B}/issues?view=board`);
  expect(await col(page, 'progress').locator('.pm-group-mark').evaluate(look)).toBe('status-shape-ring1');
});

test('the Done count is every done issue, not the cards that show', async ({ page }) => {
  for (let n = 1; n <= 12; n++) await add({ key: `SB-25${String(n).padStart(2, '0')}`, title: `Done ${n}`, stage: 'done' });
  await page.goto(`${B}/issues?view=board`);
  await expect(col(page, 'done').locator('.pm-card')).toHaveCount(8);
  await expect(col(page, 'done').locator('.pm-board-head > span')).toHaveText('12');
  await col(page, 'done').getByRole('button', { name: '4 more' }).click();
  await expect(col(page, 'done').locator('.pm-card')).toHaveCount(12);
});

test('the blocked chip is on the cards of Blocked only: work that runs is running', async ({ page }) => {
  await add({ key: 'SB-226', title: 'Claimed and blocked', sprint: 'SPRINT-201', claimed: '1 hour', blockedBy: ['SB-201'] });
  await add({ key: 'SB-234', title: 'Blocked', sprint: 'SPRINT-201', blockedBy: ['SB-201'] });
  await add({ key: 'TASK-208', kind: 'task', title: 'Task 5: runs all the same', status: 'in_progress', parent: 'PLAN-201', blockedBy: ['SB-201'] });
  await page.goto(`${B}/project/SPRINT-201`);
  await expect(page.locator('.pm-board')).toBeVisible();
  expect(await cards(page, 'progress')).toEqual(['SB-226', 'TASK-208']);
  await expect(col(page, 'progress').locator('[data-chip="blocked"]')).toHaveCount(0);
  await expect(col(page, 'blocked').locator('[data-chip="blocked"]')).toHaveText(['SB-201']);
});

/** A record on any of this spec's boards, made now. */
const addTo = (slug: string, key: string, title: string, stage: string, archived = false) =>
  sql(
    `INSERT INTO records (id, board_id, key, kind, type, title, stage, fields, blocked_by, created_at, updated_at, archived_at)
     SELECT gen_random_uuid(), id, $2, 'item', 'issue', $3, $4, '{}', '{}', now(), now(), CASE WHEN $5 THEN now() END FROM boards WHERE slug = $1`,
    [slug, key, title, stage, archived],
  );
const newBoard = (slug: string, name: string) => sql(`INSERT INTO boards (id, slug, name, config) VALUES (gen_random_uuid(), $1, $2, '{}')`, [slug, name]);
const search = async (page: Page, text: string) => {
  // The shortcut listens once the app has rendered; a key pressed before that is lost.
  await expect(page.locator('.pm-boards')).toContainText('Second Board');
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pm-qo-input').fill(text);
};

test('search puts open before done, and done before the archive, also for one exact id', async ({ page }) => {
  // SB-102 is open on the Second Board, and the oldest of the three.
  await newBoard(`${SLUG}-old`, 'Old Board');
  await addTo(SLUG, 'SB-102', 'The same key, done', 'done');
  await addTo(`${SLUG}-old`, 'SB-102', 'The same key, archived', 'inbox', true);
  await home(page);
  await search(page, 'sb-102');
  await expect(page.locator('.pm-qo-row')).toHaveCount(3);
  await expect(page.locator('.pm-qo-row')).toContainText(['Second Board', 'The same key, done', 'The same key, archived']);
  await page.keyboard.press('Escape');
  // By word. The later the state, the newer the record and the better its title fits.
  await addTo(SLUG, 'SB-261', 'Paint the zebra', 'inbox');
  await addTo(SLUG, 'SB-262', 'Zebra, painted', 'done');
  await addTo(SLUG, 'SB-263', 'Zebra, long gone', 'inbox', true);
  await page.goto(B);
  await search(page, 'zebra');
  await expect(page.locator('.pm-qo-row')).toHaveCount(3);
  await expect(page.locator('.pm-qo-row')).toContainText(['SB-261', 'SB-262', 'SB-263']);
});

test('a link to a record on Home with no board opens it on its board, or searches for it', async ({ page }) => {
  await page.goto('/?open=SB-203');
  await expect(page).toHaveURL(new RegExp(`/\\?open=SB-203&on=${SLUG}$`));
  await expect(page.locator('.pm-slide')).toContainText('An issue the open plan names');
  // A board that is gone is as no board.
  await page.goto('/?open=SB-203&on=no-such-board');
  await expect(page).toHaveURL(new RegExp(`/\\?open=SB-203&on=${SLUG}$`));
  // Two boards have the key: the search shows both.
  await addTo(SLUG, 'SB-101', 'The same key', 'inbox');
  await page.goto('/?open=SB-101');
  await expect(page.locator('.pm-qo-input')).toHaveValue('SB-101');
  await expect(page.locator('.pm-qo-row')).toHaveCount(2);
  await expect(page).toHaveURL(/\/$/);
  // No board has it, and closing the search does not bring it back.
  await page.goto('/?open=SB-999');
  await expect(page.locator('.pm-qo')).toContainText('No record matches.');
  await page.keyboard.press('Escape');
  await expect(page.locator('.pm-qo')).toHaveCount(0);
});

test('live: a board renamed while its page is open moves to its new slug, and stays live there', async ({ page, request }) => {
  const headers = await writer();
  await page.goto(`${B}/issues?open=SB-203`);
  await live(page);
  const renamed = await request.patch(API, { headers, data: { slug: `${SLUG}-new`, name: 'Renamed Board' } });
  expect(renamed.status()).toBe(200);
  await expect(page).toHaveURL(new RegExp(`/${SLUG}-new/issues\\?open=SB-203(&|$)`));
  await expect(page.locator('.pm-slide')).toContainText('An issue the open plan names');
  await expect(page.locator('.pm-boards')).toContainText('Renamed Board');
  await expect(page.locator('.pm-boards')).not.toContainText('Facts Board');
  await live(page);
  // A change after the rename: its event names the new slug.
  await sql(`UPDATE records SET title = 'Changed after the rename' WHERE key = 'SB-206' AND board_id = (SELECT id FROM boards WHERE slug = '${SLUG}-new')`);
  await expect(row(page, 'SB-206')).toContainText('Changed after the rename');
  // Only the name: the page keeps its address.
  await request.patch(`/api/boards/${SLUG}-new`, { headers, data: { name: 'Named Again' } });
  await expect(page.locator('.pm-boards')).toContainText('Named Again');
  await expect(page).toHaveTitle('Named Again · pm');
});

test('live: an empty board made while the open board still loads joins the sidebar', async ({ page, request }) => {
  const headers = await writer();
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  await page.route(ALL, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${B}/issues`);
  await expect(page.locator('.pm-boards')).toContainText('Facts Board');
  const made = await request.post('/api/boards', { headers, data: { slug: `${SLUG}-empty`, name: 'Empty Board' } });
  expect(made.status()).toBe(201);
  await expect(page.locator('.pm-boards')).toContainText('Empty Board');
  await expect(page.locator('.pm-content')).toContainText('Loading');
  go();
  await expect(row(page, 'SB-206')).toBeVisible();
});

test('live: the other boards wait for the open one, but no longer than 3 seconds', async ({ page }) => {
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  let first = 0;
  let other = 0;
  await page.route(ALL, async (route) => {
    first ||= Date.now();
    await held;
    await route.continue();
  });
  page.on('request', (r) => r.url().endsWith('/api/boards/e2e/items?derived=true') && (other ||= Date.now()));
  await page.goto(`${B}/issues`);
  await expect.poll(() => other, { timeout: 8000 }).toBeGreaterThan(0);
  expect(other - first).toBeGreaterThan(2500);
  expect(other - first).toBeLessThan(4500);
  go();
});

test('live: a board that goes away while it waits for a retry leaves no timer', async ({ page }) => {
  // Only the timer of a claim waits 30 seconds or more here.
  await page.addInitScript(() => {
    const long = new Set<unknown>();
    const [set, clear] = [window.setTimeout, window.clearTimeout];
    window.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => {
      const id = set(f, ms, ...a);
      if ((ms ?? 0) >= 30_000) long.add(id);
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => (long.delete(id), clear(id))) as typeof window.clearTimeout;
    Object.assign(window, { long });
  });
  const long = () => page.evaluate(() => (window as unknown as { long: Set<unknown> }).long.size);
  await add({ key: 'SB-240', title: 'Claimed', claimed: '1 hour' });
  await home(page);
  await live(page);
  await expect.poll(long).toBe(1);
  let failed = 0;
  await page.route(ALL, (route) => (failed++, route.fulfill({ status: 500, body: 'down' })));
  await resync();
  await expect.poll(() => failed).toBe(1);
  await notLive(page);
  await clear();
  await sql("SELECT pg_notify('board_changes', json_build_object('board', id, 'entity', 'board', 'id', '', 'action', 'resync')::text) FROM boards WHERE slug = 'e2e'");
  await expect(page.locator('.pm-boards')).not.toContainText('Facts Board');
  await page.waitForTimeout(300);
  expect(await long()).toBe(0);
});
