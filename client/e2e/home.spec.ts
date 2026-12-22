import { expect, test, type Page } from '@playwright/test';
import { ask as askOn, sql } from './db';

// Home (DD-044): the overview of every board. It reads both fixture boards: e2e/fixture.json
// (E2E Board) and e2e/fixture-second.json (Second Board).
//
// Its sections count from "since yesterday", so the browser runs at a fixed time in a fixed zone:
// Thursday 5 Nov 2026, 13:00 in Oslo. Since yesterday starts on 4 Nov at 00:00 there. The server's
// clock is the real one, and it says which claims are live: so SB-112 is claimed now.
//
// Verified red-green: 2026-12-05 (TASK-045, on the first Home): Capped's cap at 50 in place of 5 fails 'exploring shows
// the newest 5' (it shows every row and no "N more"); the other tests pass. `once` that keeps every
// row fails 'one record, one row' (SB-104 shows in Needs you and in Exploring).
test.use({ timezoneId: 'Europe/Oslo' });
const NOW = new Date('2026-11-05T12:00:00.000Z');

// The importer takes no questions, so the spec asks two (as `pm ask` would): one on the exploring
// SB-104, and one on the urgent SB-101.
const board = "(SELECT id FROM boards WHERE slug = 'e2e-two')";
const ask = (key: string, on: string, text: string, at: string) => askOn('e2e-two', key, on, text, at);
const claimed = (at: string) => sql(`UPDATE records SET assigned_at = ${at} WHERE key = 'SB-112' AND board_id = ${board}`);
test.beforeAll(async () => {
  await ask('Q-901', 'SB-104', 'Which glue holds best?', '2026-11-05T10:00:00Z');
  await ask('Q-902', 'SB-101', 'Roll back or patch?', '2026-11-05T09:00:00Z');
  await claimed("now()");
});
test.afterAll(async () => {
  await sql(`DELETE FROM questions WHERE key IN ('Q-901', 'Q-902') AND board_id = ${board}`);
  await claimed("'2026-11-05T11:00:00Z'");
});

async function home(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/');
  await expect(page.locator('.pm-summary')).toBeVisible();
}

const section = (page: Page, name: string) => page.locator('.pm-overview > .pm-group-section', { has: page.locator(`> button.pm-group[data-group="${name}"]`) });
const rowOf = (page: Page, id: string) => page.locator('.pm-overview .list-row', { has: page.locator('.pm-row-key', { hasText: new RegExp(`^${id}$`) }) });

test('the sections come in order, under plain titles, after the date and one summary line', async ({ page }) => {
  await home(page);
  await expect(page.locator('.pm-topbar-sub')).toHaveText('Thursday 5 November');
  const titles = await page.locator('.pm-overview > .pm-group-section > button.pm-group').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-group')));
  expect(titles).toEqual(['Needs you', 'In progress', 'Next up', 'Projects', 'Exploring', 'Done since yesterday']);
  // Needs you: SB-104 (Q-901) and SB-101 (urgent, Q-902). Next up: SB-102. In progress: TASK-102 and
  // the claim on SB-112. Done since yesterday: TASK-001 and TASK-101 by their notes, SB-110 by doneAt.
  await expect(page.locator('.pm-summary')).toHaveText('2 need you. 2 in progress. 1 next up. 2 tasks and 1 issue done since yesterday.');
});

test('needs you holds questions and urgent items, newest first, one row per record with its reasons', async ({ page }) => {
  await home(page);
  const rows = section(page, 'Needs you').locator('.list-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('.pm-row-key')).toHaveText('SB-104');
  await expect(rows.nth(0).locator('[data-chip="reason"]')).toHaveText(['Question']);
  await expect(rows.nth(0).locator('.pm-row-reason')).toHaveText('Which glue holds best?');
  // SB-101 is urgent and has a question: one row, the question after the title, urgent as its mark.
  await expect(rows.nth(1).locator('.pm-row-key')).toHaveText('SB-101');
  await expect(rows.nth(1).locator('[data-chip="reason"]')).toHaveText(['Question']);
  await expect(rows.nth(1).locator('svg.pm-priority')).toHaveAttribute('data-priority', 'urgent');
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

test('every row names its board, and a record opens over Home, read from its board', async ({ page }) => {
  await home(page);
  await expect(rowOf(page, 'SB-101').locator('[data-chip="board"]')).toHaveText('Second Board');
  await expect(rowOf(page, 'SB-002').locator('[data-chip="board"]')).toHaveText('E2E Board');
  await rowOf(page, 'SB-101').click();
  await expect(page).toHaveURL(/\/\?open=SB-101&on=e2e-two$/);
  await expect(page.locator('.pm-slide')).toContainText('The gadget crashes on start');
  await expect(page.locator('.pm-slide .pm-detail-board')).toHaveText('Second Board');
  await expect(rowOf(page, 'SB-101')).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('.pm-slide')).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(rowOf(page, 'SB-101')).toBeFocused();
});

test('a project is one row: where it goes, its next or running task, its progress and its board', async ({ page }) => {
  await home(page);
  const projects = section(page, 'Projects');
  await expect(projects.locator('.list-row')).toHaveCount(2);
  const gadget = projects.locator('.pm-project-row', { hasText: 'SPRINT-101' });
  await expect(gadget).toContainText('Gadget project');
  await expect(gadget.locator('.pm-project-aim')).toHaveText('A gadget that works');
  await expect(gadget.locator('.pm-progress-n')).toHaveText('1/3');
  await expect(gadget.locator('[data-chip="board"]')).toHaveText('Second Board');
  await expect(gadget.locator('[data-chip="running"]')).toHaveText('1 in progress');
  const widget = projects.locator('.pm-project-row', { hasText: 'SPRINT-001' });
  await expect(widget.locator('[data-chip="next"]')).toContainText('Paint it');
  await gadget.click();
  await expect(page).toHaveURL(/\/e2e-two\/project\/SPRINT-101(\?|$)/);
});

test('in progress holds the live claims and the tasks in progress', async ({ page }) => {
  await home(page);
  const rows = section(page, 'In progress').locator('.list-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('.pm-row-key')).toHaveText('SB-112');
  await expect(rows.nth(0).locator('[data-chip="claim"]')).toHaveText('coder: build the lamp');
  await expect(rows.nth(1).locator('.pm-row-key')).toHaveText('TASK-102');
  await expect(rows.nth(1).locator('[data-chip="plan"]')).toHaveText('PLAN-101');
  await expect(rows.nth(1)).toContainText('Glue the parts');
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

/** Opens the search from the sidebar and types. */
async function search(page: Page, text: string) {
  if (!(await page.locator('.pm-qo').isVisible())) await page.locator('.pm-sidebar').getByRole('button', { name: 'Search' }).click();
  await page.locator('.pm-qo-input').fill(text);
}
const found = (page: Page, id: string) => page.locator('.pm-qo-row', { hasText: id });

test('search reaches every board and the archive; the archive is no section', async ({ page }) => {
  await home(page);
  await expect(rowOf(page, 'SB-120')).toHaveCount(0);
  await search(page, 'gizmo');
  await expect(page.locator('.pm-qo-row')).toHaveCount(1);
  await expect(found(page, 'SB-120')).toContainText('Archived');
  await expect(found(page, 'SB-120')).toContainText('Second Board');
  await search(page, 'widget');
  await expect(page.locator('.pm-qo-row').first()).toContainText('E2E Board');
  await search(page, 'gizmo');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/e2e-two\/archive\?find=SB-120$/);
  await expect(page.locator('.pm-content .list-row')).toHaveCount(1);
  await expect(page.locator('.pm-content')).toContainText('A forgotten gizmo');
});

test('search finds a plan task by its id and a project by its name, and a task opens its plan', async ({ page }) => {
  await home(page);
  await search(page, 'gadget project');
  await expect(page.locator('.pm-qo-row')).toHaveCount(1);
  await expect(found(page, 'SPRINT-101')).toBeVisible();
  await search(page, 'task-102');
  await expect(page.locator('.pm-qo-row')).toHaveCount(1);
  await found(page, 'TASK-102').click();
  await expect(page).toHaveURL(/\/e2e-two\/project\/SPRINT-101\?open=PLAN-101(&|$)/);
  await expect(page.locator('.pm-slide')).toContainText('Build the gadget');
});

test.describe('three days later', () => {
  // Sunday 8 Nov: nothing is done since yesterday, so Done and the summary line take the week.
  test('done falls back to this week, and the summary line says so', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-08T12:00:00.000Z'));
    await page.goto('/');
    await expect(page.locator('.pm-summary')).toHaveText('2 need you. 2 in progress. 1 next up. 2 tasks and 1 issue done this week.');
    const header = page.locator('button.pm-group[data-group="Done this week"]');
    await expect(header.locator('.pm-group-count')).toHaveText('3');
    await expect(page.locator('button.pm-group[data-group="Done since yesterday"]')).toHaveCount(0);
  });
});

test('a board or an archive that does not load says so', async ({ page }) => {
  let down = true;
  await page.route('**/api/boards/e2e/items?derived=true', (route) => (down ? route.fulfill({ status: 500, body: 'down' }) : route.continue()));
  await page.route('**/api/boards/e2e-two/items/archived?derived=true', (route) => route.abort());
  await home(page);
  await expect(page.locator('.pm-summary')).toContainText('1 board could not load.');
  await expect(page.locator('.pm-content')).toContainText('Could not load E2E Board');
  // The other board shows meanwhile.
  await expect(rowOf(page, 'SB-102')).toHaveCount(1);
  await search(page, 'gizmo');
  await expect(page.locator('.pm-archive-failed')).toHaveText('The archive of Second Board could not load.');
  await page.keyboard.press('Escape');
  // It is tried again by itself.
  down = false;
  await expect(rowOf(page, 'SB-002')).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator('.pm-content')).not.toContainText('could not load');
});
