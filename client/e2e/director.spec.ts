import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

// The director view (DD-043, TASK-045): pm's home, across every board. It reads both fixture
// boards: e2e/fixture.json (E2E Board) and e2e/fixture-director.json (Second Board).
//
// Its sections count from "since yesterday", so the browser runs at a fixed time in a fixed zone:
// Thursday 5 Nov 2026, 13:00 in Oslo. Since yesterday starts on 4 Nov at 00:00 there.
//
// Verified red-green: 2026-12-05 (TASK-045): Capped's cap at 50 in place of 5 fails 'exploring shows
// the newest 5' (it shows every row and no "N more"); the other tests pass. `once` that keeps every
// row fails 'one record, one row' (SB-104 shows in Needs you and in Exploring).
test.use({ timezoneId: 'Europe/Oslo' });
const NOW = new Date('2026-11-05T12:00:00.000Z');

async function sql(text: string, values: unknown[] = []) {
  const db = new pg.Client({ connectionString: process.env.E2E_PG });
  await db.connect();
  try {
    return await db.query(text, values);
  } finally {
    await db.end();
  }
}

// The importer takes no questions, so the spec asks two (as `pm ask` would): one on the exploring
// SB-104, and one on the urgent SB-101.
const board = "(SELECT id FROM boards WHERE slug = 'e2e-two')";
const ask = (key: string, on: string, text: string, at: string) =>
  sql(
    `INSERT INTO questions (id, board_id, key, record_id, text, author, created_at)
     SELECT gen_random_uuid(), ${board}, $1, r.id, $2, 'claude', $3 FROM records r WHERE r.key = $4 AND r.board_id = ${board}`,
    [key, text, at, on],
  );
test.beforeAll(async () => {
  await ask('Q-901', 'SB-104', 'Which glue holds best?', '2026-11-05T10:00:00Z');
  await ask('Q-902', 'SB-101', 'Roll back or patch?', '2026-11-05T09:00:00Z');
});
test.afterAll(async () => {
  await sql(`DELETE FROM questions WHERE key IN ('Q-901', 'Q-902') AND board_id = ${board}`);
});

async function home(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/');
  await expect(page.locator('.pm-summary')).toBeVisible();
}

const section = (page: Page, name: string) => page.locator('.pm-director > .pm-group-section', { has: page.locator(`> button.pm-group[data-group="${name}"]`) });
const rowOf = (page: Page, id: string) => page.locator('.pm-director .list-row', { has: page.locator('.pm-row-key', { hasText: new RegExp(`^${id}$`) }) });

test('the sections come in order, under plain titles, after the date and one summary line', async ({ page }) => {
  await home(page);
  await expect(page.locator('.pm-topbar .pm-date')).toHaveText('Thursday 5 Nov');
  const titles = await page.locator('.pm-director > .pm-group-section > button.pm-group').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-group')));
  expect(titles).toEqual(['Needs you', 'Projects', 'In progress', 'Next up', 'Exploring', 'Done since yesterday']);
  // Needs you: SB-104 (Q-901) and SB-101 (urgent, Q-902). Next up: SB-102. In progress: TASK-102 and
  // the claim on SB-112. Done since yesterday: TASK-001 and TASK-101 by their notes, SB-110 by doneAt.
  await expect(page.locator('.pm-summary')).toHaveText('2 need you. 1 is next up. 2 are in progress. 2 tasks and 1 item done since yesterday.');
});

test('needs you holds questions and urgent items, newest first, one row per record with its reasons', async ({ page }) => {
  await home(page);
  const rows = section(page, 'Needs you').locator('.list-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('.pm-row-key')).toHaveText('SB-104');
  await expect(rows.nth(0).locator('[data-chip="reason"]')).toHaveText(['Question']);
  await expect(rows.nth(0).locator('.pm-row-reason')).toHaveText('Which glue holds best?');
  // SB-101 is urgent and has a question: one row, both reasons, the question after the title.
  await expect(rows.nth(1).locator('.pm-row-key')).toHaveText('SB-101');
  await expect(rows.nth(1).locator('[data-chip="reason"]')).toHaveText(['Question', 'Urgent']);
  await expect(rows.nth(1).locator('.pm-row-reason')).toHaveText('Roll back or patch?');
  // SB-114 is urgent and still picked, but closed: it waits for nobody.
  await expect(rowOf(page, 'SB-114')).toHaveCount(0);
});

test('one record, one row: a section skips a record a section above it shows', async ({ page }) => {
  await home(page);
  // SB-104 is exploring and has a question: it shows in Needs you only.
  await expect(rowOf(page, 'SB-104')).toHaveCount(1);
  await expect(section(page, 'Needs you').locator('.pm-row-key', { hasText: 'SB-104' })).toHaveCount(1);
  await section(page, 'Exploring').locator('.pm-more-row').click();
  await expect(section(page, 'Exploring').locator('.pm-row-key', { hasText: 'SB-104' })).toHaveCount(0);
});

test('every row names its board, and opening a row goes to the record on its board', async ({ page }) => {
  await home(page);
  await expect(rowOf(page, 'SB-101').locator('[data-chip="board"]')).toHaveText('Second Board');
  await expect(rowOf(page, 'SB-002').locator('[data-chip="board"]')).toHaveText('E2E Board');
  await rowOf(page, 'SB-101').click();
  await expect(page).toHaveURL(/\/e2e-two\/inbox\?open=SB-101$/);
  await expect(page.locator('.pm-slide')).toContainText('The gadget crashes on start');
});

test('projects group their open plans; a plan under its project has no project chip', async ({ page }) => {
  await home(page);
  const projects = section(page, 'Projects');
  await expect(projects.locator('button.pm-group')).toHaveCount(4); // the section, two projects, no project
  const gadget = projects.locator('.pm-subgroup', { has: page.locator('.pm-group-id', { hasText: 'SPRINT-101' }) });
  await expect(gadget.locator('.pm-group-name')).toHaveText('Gadget project');
  await expect(gadget.locator('.pm-group-extra')).toContainText('1/3');
  await expect(gadget.locator('.pm-group-extra [data-chip="board"]')).toHaveText('Second Board');
  const plan = gadget.locator('.list-row');
  await expect(plan.locator('.pm-row-key')).toHaveText('PLAN-101');
  await expect(plan.locator('[data-chip="next"]')).toContainText('TASK-102');
  await expect(plan.locator('[data-chip="project"]')).toHaveCount(0);
  const none = projects.locator('.pm-subgroup', { has: page.locator('button.pm-group[data-group="No project"]') });
  await expect(none.locator('.pm-row-key')).toHaveText('PLAN-102');
});

test('in progress holds the live claims and the tasks in progress', async ({ page }) => {
  await home(page);
  const rows = section(page, 'In progress').locator('.list-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('.pm-row-key')).toHaveText('SB-112');
  await expect(rows.nth(0).locator('[data-chip="claim"]')).toHaveText('coder: build the lamp');
  await expect(rows.nth(1).locator('.pm-row-key')).toHaveText('TASK-102');
  await expect(rows.nth(1).locator('[data-chip="plan"]')).toHaveText('PLAN-101');
  await expect(rows.nth(1)).toContainText('glue the parts');
  // SB-113's claim is older than the board's claimTtlHours (4): it has lapsed.
  await expect(rowOf(page, 'SB-113')).toHaveCount(0);
});

test('next up shows triage reason after the title', async ({ page }) => {
  await home(page);
  const row = section(page, 'Next up').locator('.list-row');
  await expect(row.locator('.pm-row-key')).toHaveText('SB-102');
  await expect(row.locator('.pm-row-reason')).toHaveText('small and ready');
  await expect(row).toHaveCount(1); // not SB-114, closed with a stale pick
});

test('exploring shows the newest 5, and "2 more" opens the rest in place', async ({ page }) => {
  await home(page);
  const explore = section(page, 'Exploring');
  await expect(explore.locator('.list-row .pm-row-key')).toHaveText(['SB-002', 'SB-109', 'SB-108', 'SB-107', 'SB-106']);
  await expect(explore.locator('.pm-more-row')).toHaveText('2 more');
  await explore.locator('.pm-more-row').click();
  await expect(explore.locator('.list-row .pm-row-key')).toHaveText(['SB-002', 'SB-109', 'SB-108', 'SB-107', 'SB-106', 'SB-105', 'SB-103']);
  await expect(explore.locator('.pm-more-row')).toHaveCount(0);
});

test('done is folded, with its count, and opens', async ({ page }) => {
  await home(page);
  const header = page.locator('button.pm-group[data-group="Done since yesterday"]');
  await expect(header).toHaveAttribute('aria-expanded', 'false');
  await expect(header.locator('.pm-group-count')).toHaveText('3');
  await expect(rowOf(page, 'SB-110')).toHaveCount(0);
  await header.click();
  // SB-110 by its doneAt; the done tasks TASK-001 and TASK-101 by their newest notes.
  await expect(section(page, 'Done since yesterday').locator('.pm-row-key')).toHaveText(['SB-110', 'TASK-001', 'TASK-101']);
  // SB-111 was done a month ago.
  await expect(rowOf(page, 'SB-111')).toHaveCount(0);
});

test('search reaches every board and the archive; the archive is no section', async ({ page }) => {
  await home(page);
  await expect(rowOf(page, 'SB-120')).toHaveCount(0);
  await page.locator('#pm-director-search').fill('gizmo');
  const archive = section(page, 'Archive');
  await expect(archive.locator('.pm-row-key')).toHaveText('SB-120');
  await expect(archive.locator('[data-chip="board"]')).toHaveText('Second Board');
  await page.locator('#pm-director-search').fill('widget');
  await expect(section(page, 'Open').locator('[data-chip="board"]').first()).toHaveText('E2E Board');
});

test('search finds a plan task by its id and a project by its name, and a task opens its plan', async ({ page }) => {
  await home(page);
  await page.locator('#pm-director-search').fill('gadget project');
  await expect(section(page, 'Open').locator('.pm-row-key')).toHaveText(['SPRINT-101']);
  await page.locator('#pm-director-search').fill('task-102');
  const task = section(page, 'Open').locator('.list-row');
  await expect(task.locator('.pm-row-key')).toHaveText('TASK-102');
  await expect(task.locator('[data-chip="plan"]')).toHaveText('PLAN-101');
  await task.click();
  await expect(page).toHaveURL(/\/e2e-two\/plans\?open=PLAN-101$/);
});

test.describe('three days later', () => {
  // Sunday 8 Nov: nothing is done since yesterday, so Done and the summary line take the week.
  test('done falls back to this week, and the summary line says so', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-08T12:00:00.000Z'));
    await page.goto('/');
    await expect(page.locator('.pm-summary')).toHaveText('2 need you. 1 is next up. 1 is in progress. 2 tasks and 1 item done this week.');
    const header = page.locator('button.pm-group[data-group="Done this week"]');
    await expect(header.locator('.pm-group-count')).toHaveText('3');
    await expect(page.locator('button.pm-group[data-group="Done since yesterday"]')).toHaveCount(0);
  });
});

test('a board or an archive that does not load says so', async ({ page }) => {
  await page.route('**/api/boards/e2e/needs', (route) => route.fulfill({ status: 500, body: 'down' }));
  await page.route('**/api/boards/e2e-two/items/archived', (route) => route.abort());
  await home(page);
  await expect(page.locator('.pm-summary')).toContainText('1 board could not load.');
  await expect(page.locator('.pm-content')).toContainText('Could not load E2E Board');
  await page.locator('#pm-director-search').fill('gizmo');
  await expect(page.locator('.pm-archive-failed')).toHaveText('The archive of Second Board could not load.');
});
