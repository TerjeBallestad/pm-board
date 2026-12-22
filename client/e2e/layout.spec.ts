import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectTooltip } from './tooltips';
import { withQuestion } from './db';

// DD-039's layout in pm-board, on Bob 2.0's tokens, with 2.1's selected state and IconButton
// (DD-041): the frame and the inset panel, no rail, the kanban's columns, the floating detail
// panel and its motion, search, kind marks, done items and reduced motion. Values are read
// from the computed style, so a token that stops resolving (Bob 2.0 removed many) fails here too.
//
// ## Verified red-green: 2026-11-30 (Bob 2.0) — seven breaks at once fail all seven tests, each at
//   its own line: the panel without its right inset; the kanban back on minmax(240px, 1fr)
//   columns; the card's mark at 8px; done cards at full opacity; the detail panel closing with
//   slide-in (no animation starts: 'none'); quick open's selected row on bg-card-hover; and the
//   reduced-motion close rendering one closing frame.
//
// ## Verified red-green: 2026-12-01 (Bob 2.2, DD-042) — seven breaks at once fail the seven icon
//   and shape tests, each at its own line: the kind icon without its colour; the view nav rows
//   without icons; one inbox row with no status (ids out of line); claims never live; the stage
//   pie one step too full; Start's glyph back to text. The done mark drawn as canceled, alone,
//   fails the list and column head tests at their done-shape lines.
//   Terje's rulings, 1 Dec: the Activity done fade off, the blocked chip and the claim back on their
//   text glyphs failed the fade, marks, kanban and claim tests at their lines; the sidebar's live
//   mark on the 2.1 dot, the inbox Ban without its orange and the resolved label back on "✓" each
//   failed the marks test alone.
//
// ## Verified red-green: 2026-12-10 (SB-025) — the kind mark back on an inline style of the same
//   colour (no text-kind-* class) fails the card, detail panel and nav row tests at the mark's
//   'not style' line, while every colour check still passes. rows.spec.ts's inbox and edge data
//   tests fail with the chip dot on an inline style.
//   Review fix: the grey label dot on bg-gray-8 fails rows.spec.ts's edge data test at its
//   bg-current class line; with the class lines removed, at the selected row's colour (meta grey
//   where the secondary grey is due).

const B = '/e2e';

// SB-002 has a question, so the board's front page has a Needs you section.
test.beforeEach(({ page }) => withQuestion(page));

/** The kanban card whose own id is this key (another card can name it as a blocker). */
const cardOf = (page: Page, id: string) => page.locator('.pm-card', { has: page.locator('.pm-card-id', { hasText: new RegExp(`^${id}$`) }) });
const css = (l: Locator, prop: string) => l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

// DD-042: Lucide icons through Bob's Icon, outlines only: no fill, a 2-unit line, in currentColor.
const GRILL = 'rgb(225, 140, 95)'; // --color-kind-grill, #e18c5f
const ACCENT = 'rgb(123, 131, 235)'; // indigo 9, the done mark
const MUTED = 'rgb(144, 145, 147)'; // the meta grey
async function expectOutlineIcon(svg: Locator, px: number) {
  await expect(svg).toHaveCount(1);
  const box = (await svg.boundingBox())!;
  expect([box.width, box.height]).toEqual([px, px]);
  await expect(svg).toHaveCSS('fill', 'none');
  await expect(svg).toHaveAttribute('stroke-width', '2');
  await expect(svg).toHaveAttribute('stroke', 'currentColor');
}
/** A kind mark: the kind's icon, an outline in the kind's colour. SB-025 (DD-037): the colour comes
 *  from the kind's class, text-kind-<kind>, never from an inline style. */
async function expectKindIcon(mark: Locator, px: number, color: string) {
  await expect(mark).not.toHaveAttribute('style');
  await expect(mark).toHaveClass(new RegExp(`(^| )text-kind-${await mark.getAttribute('data-kind')}( |$)`));
  const svg = mark.locator('svg.icon');
  await expectOutlineIcon(svg, px);
  await expect(svg).toHaveCSS('color', color);
  await expect(svg).toHaveCSS('stroke', color);
}

test('the sidebar search hovers with a fill, and a board row says what its count is', async ({ page }) => {
  await page.goto(`${B}/issues`);
  const search = page.locator('.pm-sidebar').getByRole('button', { name: 'Search' });
  const rest = await css(search, 'background-color');
  await search.hover();
  await expect(search).not.toHaveCSS('background-color', rest);
  // SB-038: the board row's count in words, in Bob's Tooltip after the rail delay. The count is
  // what needs Terje, in the state's orange.
  const row = page.locator('.pm-board-row', { hasText: 'E2E Board' });
  await expect(row.locator('.nav-row-count')).toHaveCSS('color', 'rgb(240, 136, 62)');
  await row.hover();
  await expectTooltip(page, '1 needs you');
});

test('the content sits on a panel inset 8px in the frame, with no divider and no rail', async ({ page }) => {
  await page.goto(B);
  const panel = page.locator('.pm-panel');
  await expect(panel).toBeVisible();
  await expect(page.locator('.pm-app')).toHaveCSS('background-color', 'rgb(15, 15, 18)');
  await expect(panel).toHaveCSS('background-color', 'rgb(24, 24, 26)');
  await expect(panel).toHaveCSS('border-radius', '12px');
  // The panel's edge and the top bar's rule are the card level (Terje's accepted set, Q9).
  await expect(panel).toHaveCSS('border-top-width', '1px');
  await expect(panel).toHaveCSS('border-top-color', 'rgb(32, 33, 35)');
  await expect(page.locator('.pm-topbar')).toHaveCSS('border-bottom-color', 'rgb(32, 33, 35)');
  for (const side of ['top', 'right', 'bottom']) await expect(panel).toHaveCSS(`margin-${side}`, '8px');
  await expect(page.locator('.pm-sidebar')).toHaveCSS('border-right-width', '0px');
  await expect(page.locator('.pm-rail')).toHaveCount(0);
  await expect(page.locator('.pm-topbar')).toHaveCSS('height', '44px');
  // What the rail held: what needs Terje is on the front page, and the rest is Activity.
  await expect(page.locator('.pm-group-section', { has: page.locator('> .pm-group[data-group="Needs you"]') })).toContainText('SB-002');
  await page.locator('.pm-board-pages').getByText('Activity').click();
  await expect(page).toHaveURL(/\/e2e\/activity$/);
  // A row names the record, who did what as a chip (TASK-042), and its age; what was said is on hover.
  const row = page.locator('.pm-activity .list-row', { hasText: 'SB-001' });
  await expect(row.locator('.list-row-title')).toHaveText('Wire the frontier');
  await expect(row.locator('.pm-row-chip[data-chip="actor"]')).toHaveText('claude');
  await expect(row.locator('.list-row-age')).toBeVisible();
  // The age keeps the right edge (12px in), after the chips.
  const [rb, ab] = [(await row.boundingBox())!, (await row.locator('.list-row-age').boundingBox())!];
  expect(Math.round(rb.x + rb.width - (ab.x + ab.width))).toBe(12);
  await row.locator('.pm-row-hint').hover();
  await expectTooltip(page, 'First note');
  // No help line in the top bar.
  await expect(page.locator('.pm-topbar-sub')).toHaveCount(0);
  await expect(page.locator('.pm-activity .list-row').first()).toBeVisible();
});

/** The issues with one in each of the six columns. */
async function sixColumns(page: Page) {
  await page.route('**/api/boards/e2e/items?derived=true', async (route) => {
    const items = await (await route.fetch()).json();
    const at = new Date().toISOString();
    const item = (id: string, column: string) => ({ id, type: 'issue', stage: 'inbox', title: 'A title of some words, long enough to take two lines', priority: 'high', labels: ['research'], blockedBy: [], createdAt: at, updatedAt: at, open: true, column });
    await route.fulfill({ json: [...items, item('SB-1001', 'ready'), { ...item('SB-1002', 'progress'), assignee: 'claude', assignedAt: at, claimed: true }, { ...item('SB-1003', 'done'), stage: 'done', open: false, doneAt: at }] });
  });
}
const scrolls = (page: Page) => page.locator('.pm-content').evaluate((el) => el.scrollWidth > el.clientWidth);

test('kanban columns are at most 272px with a 12px gap, and lists use the full panel width', async ({ page }) => {
  await page.goto(`${B}/issues?view=board`);
  const column = page.locator('.pm-board-col').first();
  await expect(column).toBeVisible();
  expect((await column.boundingBox())!.width).toBe(272);
  await expect(page.locator('.pm-board')).toHaveCSS('column-gap', '12px');
  await page.goto(`${B}/issues?view=list`);
  const content = page.locator('.pm-content');
  const row = page.locator('.pm-content .list-row').first();
  await expect(row).toBeVisible();
  const [c, r] = [(await content.boundingBox())!, (await row.boundingBox())!];
  expect(r.width).toBe(c.width - 32); // the content's 16px padding each side
});

test('all six columns fit at 1440 with no sideways scroll; a narrow window scrolls them', async ({ page }) => {
  await sixColumns(page);
  await page.goto(`${B}/issues?view=board`);
  const columns = page.locator('.pm-board-col');
  await expect(columns).toHaveCount(6);
  expect(await scrolls(page)).toBe(false);
  // The last column ends inside the panel, and nothing in a card is cut off or leaves it.
  const content = (await page.locator('.pm-content').boundingBox())!;
  const last = (await columns.last().boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(content.x + content.width - 16);
  const cut = await page.locator('.pm-board .pm-card').evaluateAll((cards) => cards.filter((c) => c.scrollWidth > c.clientWidth).map((c) => c.textContent));
  expect(cut).toEqual([]);
  // The id, the priority and the age stay on one line.
  for (const id of ['SB-1001', 'SB-1002']) expect((await cardOf(page, id).locator('> div').first().boundingBox())!.height).toBeLessThan(24);
  await page.setViewportSize({ width: 900, height: 900 });
  expect(await scrolls(page)).toBe(true);
  expect((await columns.first().boundingBox())!.width).toBe(240);
});

test('a card shows its kind as its 14px icon in the kind colour, with a grey id, and hovers with a fill', async ({ page }) => {
  await page.goto(`${B}/issues?view=board`);
  const card = cardOf(page, 'SB-002');
  const mark = card.locator('.pm-kind-mark');
  await expect(mark).toHaveAttribute('data-kind', 'grill');
  await expectKindIcon(mark, 14, GRILL);
  await expect(card.locator('.pm-card-id')).toHaveCSS('color', 'rgb(144, 145, 147)');
  await expect(card).toHaveCSS('border-top-width', '0px');
  await expect(card.getByText('Grill', { exact: true })).toBeVisible();
  const shadow = await css(card, 'box-shadow');
  await card.hover();
  await expect(card).toHaveCSS('background-color', 'rgb(40, 41, 43)');
  expect(await css(card, 'box-shadow')).toBe(shadow);
  // High priority is Linear's three bars in the grey (TASK-042), not a word.
  const sb1 = cardOf(page, 'SB-001');
  const prio = sb1.getByRole('img', { name: 'High priority' });
  await expect(prio).toHaveAttribute('data-priority', 'high');
  await expect(prio).toHaveCSS('color', 'rgb(144, 145, 147)');
  await expect(sb1.getByText('High', { exact: true })).toHaveCount(0);
});

test('a done card is at 50% opacity, and full under the pointer', async ({ page }) => {
  await page.goto(`${B}/issues?view=board`);
  await page.locator('[data-column="done"]').click();
  const done = page.locator('[data-column="done"] .pm-card').first();
  await expect(done).toHaveCSS('opacity', '0.5');
  await done.hover();
  await expect(done).toHaveCSS('opacity', '1');
  await page.goto(`${B}/project/SPRINT-001`);
  await page.locator('[data-column="done"]').click();
  // A done plan task, as a done issue.
  await expect(cardOf(page, 'TASK-001')).toHaveCSS('opacity', '0.5');
});

test('the detail panel floats inset 8px, slides in over 180ms and out over 120ms', async ({ page }) => {
  await page.goto(`${B}/issues?view=board&open=SB-002`);
  const panel = page.locator('.pm-slide');
  await expect(panel).toBeVisible();
  // The scrim fades in over 150ms, as it fades out.
  await expect(page.locator('.pm-scrim')).toHaveCSS('transition-duration', '0.15s');
  expect(await page.locator('.pm-scrim').evaluate((el) => el.getAnimations().length + (getComputedStyle(el).transitionProperty.includes('opacity') ? 1 : 0))).toBeGreaterThan(0);
  await expect(panel).toHaveCSS('border-radius', '12px');
  await expect(panel).toHaveCSS('margin-right', '8px');
  await expect(panel).toHaveCSS('margin-top', '8px');
  await expect(panel).toHaveCSS('border-top-color', 'rgba(255, 255, 243, 0.08)');
  await expect(panel).toHaveCSS('animation-name', 'slide-in');
  await expect(panel).toHaveCSS('animation-duration', '0.18s');
  const mark = panel.locator('.pm-kind-mark');
  await expect(mark).toHaveAttribute('data-kind', 'grill');
  await expectKindIcon(mark, 14, GRILL);
  await expect(panel.locator('.pm-detail-id')).toHaveCSS('color', 'rgb(144, 145, 147)');
  // DD-041: the close is Bob's IconButton, a 28px ghost square named Close, with Lucide's x at
  // 14px (DD-042).
  const closeButton = panel.getByRole('button', { name: 'Close', exact: true });
  await expect(closeButton).toHaveClass(/\bicon-btn icon-btn-sm\b/);
  expect((await closeButton.boundingBox())!.width).toBe(28);
  await expectOutlineIcon(closeButton.locator('svg.icon'), 14);
  await expect(closeButton).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  // Watch the panel close: it plays slide-out, then goes.
  const seen = page.evaluate(
    () =>
      new Promise<string>((done) => {
        const el = document.querySelector('.pm-slide')!;
        el.addEventListener('animationstart', (e) => done(`${(e as AnimationEvent).animationName} ${getComputedStyle(el).animationDuration}`));
        setTimeout(() => done('none'), 2000);
      }),
  );
  await page.keyboard.press('Escape');
  expect(await seen).toBe('slide-out 0.12s');
  await expect(panel).toHaveCount(0);
});

test('every nav row has its 16px outline icon in the label colour; the active row keeps the outline', async ({ page }) => {
  await page.goto(`${B}/issues`);
  const rows = page.locator('.pm-sidebar .nav-row');
  // Home and Search, the two boards, and the open board's five pages.
  await expect(rows).toHaveCount(9);
  for (const row of await rows.all()) await expectOutlineIcon(row.locator('.nav-row-icon svg.icon'), 16);
  // An icon takes its row's colour: grey at rest, the primary text on the active row.
  const issues = page.locator('.pm-board-pages .nav-row', { hasText: 'Issues' });
  await expect(issues).toHaveClass(/nav-row-active/);
  await expect(page.locator('.pm-sidebar .nav-row-active')).toHaveCount(1);
  await expect(issues.locator('svg.icon')).toHaveCSS('color', await css(issues, 'color'));
  await expect(issues.locator('svg.icon')).toHaveCSS('color', 'rgb(230, 231, 234)');
  const projects = page.locator('.pm-board-pages .nav-row', { hasText: 'Projects' });
  await expect(projects.locator('svg.icon')).toHaveCSS('color', 'rgb(158, 159, 162)');
  // The icon sits 6px from its label.
  const [icon, label] = [(await issues.locator('.nav-row-icon').boundingBox())!, (await issues.locator('.nav-row-label').boundingBox())!];
  expect(label.x - (icon.x + icon.width)).toBe(6);
});

// TASK-042 (DD-043): the status shape sits after the id; ListRow's status slot holds the priority.
// Ready and blocked have their column's icon in its place (TASK-048).
const statusOf = (row: Locator) => row.locator('svg.pm-status');
/** Every row in the list has a status shape, and every id and every shape starts at the same x. */
async function expectIdsInLine(rows: Locator) {
  await expect(rows.first()).toBeVisible();
  // Measure in the loaded fonts. There the browser rounds the id slot's `ch` width and a full id's
  // own width 1/64 px apart, so "in line" is within half a pixel, not the same number.
  await rows.page().evaluate(() => document.fonts.ready.then(() => undefined));
  const all = await rows.all();
  expect(all.length).toBeGreaterThan(1);
  const xs = new Set<number>();
  const shapes = new Set<number>();
  const spread = (ns: Set<number>) => Math.max(...ns) - Math.min(...ns);
  for (const row of all) {
    await expect(statusOf(row)).toHaveCount(1);
    xs.add((await row.locator('.list-row-id').boundingBox())!.x);
    shapes.add((await statusOf(row).boundingBox())!.x);
  }
  expect(spread(xs)).toBeLessThan(0.5);
  expect(spread(shapes)).toBeLessThan(0.5);
}

test('every list row shows its stage as a status shape, and the ids stay in line', async ({ page }) => {
  // Issues: the open states, all in the meta grey; the inbox is a dashed ring, not started.
  await page.goto(`${B}/issues`);
  const inboxRows = page.locator('.pm-content .list-row');
  await expectIdsInLine(inboxRows);
  for (const row of await inboxRows.all()) {
    await expect(statusOf(row)).toHaveCSS('color', MUTED);
  }
  await expect(statusOf(rowOf(page, 'SB-001'))).toHaveClass(/status-shape-dashed/);
  await expect(statusOf(rowOf(page, 'SB-002'))).toHaveAttribute('data-progress', '0');
  // Activity mixes stages, with a done ticket (SB-004) and a plan: its ids still line up.
  await page.goto(`${B}/activity`);
  const activity = page.locator('.pm-activity .list-row');
  await expectIdsInLine(activity);
  const sb4 = activity.filter({ has: page.locator('.list-row-id', { hasText: /^SB-004$/ }) }).first();
  await expect(statusOf(sb4)).toHaveClass(/status-shape-done/);
  await expect(statusOf(sb4)).toHaveAttribute('aria-label', 'Done');
  await expect(statusOf(sb4)).toHaveCSS('color', ACCENT);
  await page.goto(B);
  const sb2 = page.locator('.pm-overview .list-row', { hasText: 'SB-002' });
  await expect(statusOf(sb2)).toHaveClass(/status-shape-ring/);
  await expect(statusOf(sb2)).toHaveAttribute('data-progress', '0');
  await expect(statusOf(sb2)).toHaveAttribute('aria-label', 'Exploring');
  // A plan's ring fills with its tasks: one of two done. Its project's ring too.
  await page.goto(`${B}/projects`);
  await expect(statusOf(rowOf(page, 'SPRINT-001'))).toHaveAttribute('data-progress', '0.5');
  const plan = page.locator('.pm-content .list-row', { hasText: 'PLAN-001' });
  await expect(statusOf(plan)).toHaveClass(/status-shape-ring/);
  await expect(statusOf(plan)).toHaveAttribute('data-progress', '0.5');
  // A map in sdd: a third of the way through the open stages after inbox. Search shows it.
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pm-qo-input').fill('SDD-001');
  await expect(statusOf(page.locator('.pm-qo-row'))).toHaveAttribute('data-progress', String(1 / 3));
  // A done row: the done mark in the accent, the row at 50%, and no strike line.
  await page.goto(`${B}/archive`);
  const old = page.locator('.pm-content .list-row', { hasText: 'SB-009' });
  await expect(statusOf(old)).toHaveClass(/status-shape-done/);
  await expect(statusOf(old)).toHaveCSS('color', ACCENT);
  await expect(old).toHaveCSS('opacity', '0.5');
  await expect(old.locator('.list-row-title')).toHaveCSS('text-decoration-line', 'none');
});

test('the kanban column heads show their marks', async ({ page }) => {
  await sixColumns(page);
  await page.goto(`${B}/issues?view=board`);
  const mark = (name: string) => page.locator(`[data-column="${name}"] .pm-board-head > svg.pm-group-mark`);
  await expect(mark('inbox')).toHaveClass(/status-shape-dashed/);
  await expect(mark('exploring')).toHaveAttribute('data-progress', '0');
  await expect(mark('blocked')).toHaveClass(/lucide-ban/);
  await expect(mark('ready')).toHaveClass(/lucide-arrow-right/);
  await expect(mark('progress')).toHaveClass(/status-shape-live/);
  await expect(mark('done')).toHaveClass(/status-shape-done/);
  await expect(mark('done')).toHaveCSS('color', ACCENT);
  for (const name of ['inbox', 'exploring', 'blocked', 'ready', 'progress', 'done']) expect((await mark(name).boundingBox())!.width, name).toBe(14);
});

test("the board's other marks are Lucide icons at 14px in their label's colour", async ({ page }) => {
  // Blocked: Ban, in the blocked chip's orange, on a card. An inbox row says it on hover (SB-041).
  await page.goto(`${B}/issues?view=board`);
  const ORANGE = 'rgb(240, 136, 62)';
  const chipBan = cardOf(page, 'SB-003').locator('.chip').getByRole('img', { name: 'Blocked by' });
  await expectOutlineIcon(chipBan, 14);
  await expect(chipBan).toHaveClass(/lucide-ban/);
  await expect(chipBan).toHaveCSS('color', ORANGE);
  // The 14px icon does not grow the chip: it is a row chip, 22px.
  expect((await cardOf(page, 'SB-003').locator('.chip[data-chip="blocked"]').boundingBox())!.height).toBe(22);
  // With the event stream open the top bar says nothing: live is the normal state.
  await expect(page.locator('[data-live="true"]')).toBeVisible();
  await expect(page.locator('.pm-offline')).toHaveCount(0);
  // An inbox row says it in its blocked chip (TASK-042): Ban in the chip's orange, then the key.
  await page.goto(`${B}/issues`);
  const blocked = page.locator('.pm-content .list-row', { hasText: 'Blocked work' }).locator('.pm-row-chip[data-chip="blocked"]');
  await expect(blocked).toHaveText('SB-002');
  const rowBan = blocked.getByRole('img', { name: 'Blocked by' });
  await expectOutlineIcon(rowBan, 14);
  await expect(rowBan).toHaveCSS('color', ORANGE);
});

test('an Activity event on a done record fades to 72%, and to full under the pointer', async ({ page }) => {
  await page.goto(`${B}/activity`);
  const faded = page.locator('.pm-activity .pm-activity-done');
  await expect(faded).toHaveCount(1);
  await expect(faded.locator('.list-row-id')).toHaveText('SB-004');
  await expect(faded).toHaveCSS('opacity', '0.72');
  // The open records' rows are not faded.
  const sb1 = page.locator('.pm-activity .list-row', { hasText: 'SB-001' });
  await expect(sb1).toHaveCSS('opacity', '1');
  await expect(page.locator('.pm-activity-done', { hasText: 'SB-001' })).toHaveCount(0);
  await faded.hover();
  await expect(faded).toHaveCSS('opacity', '1');
  // Focused from the keyboard, with the pointer elsewhere, it is at full opacity too.
  await page.mouse.move(0, 0);
  await expect(faded).toHaveCSS('opacity', '0.72');
  for (let i = 0; i < 60 && !(await faded.evaluate((el) => el.contains(document.activeElement))); i++) await page.keyboard.press('Tab');
  await expect(faded.locator('.list-row')).toBeFocused();
  await expect(faded).toHaveCSS('opacity', '1');
});

test('the top bar says Not connected, with a dashed ring, while the event stream is closed', async ({ page }) => {
  await page.route('**/api/events', (route) => route.abort());
  await page.goto(`${B}/issues?view=board`);
  await expect(page.locator('.pm-card').first()).toBeVisible();
  const mark = page.locator('[data-live="false"] .pm-offline');
  await expect(mark).toHaveText('Not connected');
  await expect(mark.locator('svg.status-shape')).toHaveClass(/status-shape-dashed/);
  await expect(mark.locator('svg.status-shape')).toHaveCSS('color', MUTED);
  // Home says it too.
  await page.goto('/');
  await expect(page.locator('[data-live="false"] .pm-offline')).toBeVisible();
  await expect(page.locator('[data-live="true"]')).toHaveCount(0);
});

// DD-041: the record open in the detail panel shows as selected where it sits: Bob's 18% selection
// tint and aria-current, on the kanban, in a list and on a project's page. The tint is a background
// image over the card or row fill, so hover keeps it.
const TINT = 'linear-gradient(rgba(123, 131, 235, 0.18), rgba(123, 131, 235, 0.18))';
async function expectSelected(l: Locator) {
  await expect(l).toHaveAttribute('aria-current', 'true');
  await expect(l).toHaveCSS('background-image', TINT);
}
async function expectNotSelected(l: Locator) {
  await expect(l).not.toHaveAttribute('aria-current', /.*/);
  await expect(l).toHaveCSS('background-image', 'none');
}
/** `l` is the one selected element in the view, and its id takes the secondary grey: on the tint
 *  the meta grey would fail AA. */
async function expectOnlySelected(page: Page, l: Locator, id: string) {
  await expectSelected(l);
  await expect(page.locator('.pm-content [aria-current]')).toHaveCount(1);
  await expect(l.getByText(id, { exact: true })).toHaveCSS('color', 'rgb(158, 159, 162)');
}
const rowOf = (page: Page, id: string) => page.locator('.pm-content .list-row', { has: page.locator('.list-row-id', { hasText: new RegExp(`^${id}$`) }) });

test('the open record is selected on the kanban, and only while it is open', async ({ page }) => {
  await page.goto(`${B}/issues?view=board&open=SB-002`);
  await expect(page.locator('.pm-slide')).toBeVisible();
  await expectOnlySelected(page, cardOf(page, 'SB-002'), 'SB-002');
  await expectNotSelected(cardOf(page, 'SB-001'));
  await page.keyboard.press('Escape');
  await expect(page.locator('.pm-slide')).toHaveCount(0);
  await expectNotSelected(cardOf(page, 'SB-002'));
});

test('the open record is selected in each list, and moves with the open key', async ({ page }) => {
  await page.goto(`${B}/issues?open=SB-001`);
  await expectOnlySelected(page, rowOf(page, 'SB-001'), 'SB-001');
  await expectNotSelected(rowOf(page, 'SB-003'));
  await page.goto(`${B}/issues?open=SB-003`);
  await expectOnlySelected(page, rowOf(page, 'SB-003'), 'SB-003');
  await expectNotSelected(rowOf(page, 'SB-001'));
  await page.goto(`${B}/projects?open=PLAN-001`);
  await expectOnlySelected(page, rowOf(page, 'PLAN-001'), 'PLAN-001');
  // Decision rows are built by hand, with Bob's list-row-selected class.
  await page.goto(`${B}/decisions?open=DD-001`);
  await expectOnlySelected(page, page.locator('.pm-content button', { hasText: 'DD-001' }), 'DD-001');
  await page.goto(`${B}/glossary?open=TERM-001`);
  await expectOnlySelected(page, page.locator('.pm-content .card', { hasText: 'TERM-001' }), 'TERM-001');
});

test('Activity shows a record once, at its newest event, and selects that row', async ({ page }) => {
  // PLAN-001 has two events, the progress notes on its two tasks: one row, newest first (SB-041).
  await page.goto(`${B}/activity`);
  const rows = page.locator('.pm-activity .list-row', { hasText: 'PLAN-001' });
  await expect(rows).toHaveCount(1);
  await expect(page.locator('.pm-activity .list-row-id').first()).toHaveText('PLAN-001');
  // The hover hint, before the panel's scrim covers the list.
  await rows.locator('.pm-row-hint').hover();
  await expectTooltip(page, 'Task 1 — made it · and 1 earlier event');
  await expect(rows.locator('.pm-row-chip[data-chip="actor"]')).toHaveText('agent');
  await expect(rows.locator('.pm-row-chip[data-chip="actor"]').getByRole('img', { name: 'Progressed' })).toHaveCount(1);
  await page.goto(`${B}/activity?open=PLAN-001`);
  await expectOnlySelected(page, rows, 'PLAN-001');
  // On the overview a record has one row, whichever section it is in.
  await page.goto(`${B}?open=SB-002`);
  await expectOnlySelected(page, page.locator('.pm-overview .list-row', { hasText: 'SB-002' }), 'SB-002');
});

test("the open record is selected on a project's page, on its board and in its list", async ({ page }) => {
  await page.goto(`${B}/project/SPRINT-001?view=board&open=SB-001`);
  await expectOnlySelected(page, cardOf(page, 'SB-001'), 'SB-001');
  await expectNotSelected(cardOf(page, 'SB-002'));
  await page.goto(`${B}/project/SPRINT-001?view=list&open=PLAN-001`);
  await expectOnlySelected(page, rowOf(page, 'PLAN-001'), 'PLAN-001');
});

test('the search fades in from 98% scale, and the selected row takes the selected fill', async ({ page }) => {
  await page.goto(`${B}/issues?view=board`);
  await expect(page.locator('.pm-card').first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const box = page.locator('.pm-qo');
  await expect(box).toHaveCSS('animation-name', 'modal-in');
  await expect(box).toHaveCSS('animation-duration', '0.15s');
  await expect(box).toHaveCSS('border-radius', '12px');
  await expect(page.locator('.pm-qo-row[data-selected="true"]')).toHaveCSS('background-color', 'rgba(123, 131, 235, 0.18)');
});

test('with reduced motion the panels open and close at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${B}/issues?view=board&open=SB-001`);
  const panel = page.locator('.pm-slide');
  await expect(panel).toHaveCSS('animation-name', 'none');
  // No close animation: the panel never carries data-closing.
  await page.evaluate(() => {
    const w = window as unknown as { sawClosing: boolean };
    w.sawClosing = false;
    new MutationObserver(() => (w.sawClosing ||= !!document.querySelector('[data-closing]'))).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { sawClosing: boolean }).sawClosing)).toBe(false);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('.pm-qo')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.pm-card').first()).toHaveCSS('transition-duration', '0s');
});

test('reading text sits in a column of at most 700px, on a wide panel and in a card', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto(`${B}/glossary`);
  const md = page.locator('.pm-content .card .md').first();
  await expect(md).toBeVisible();
  expect((await md.boundingBox())!.width).toBeLessThanOrEqual(700);
  await expect(md).toHaveCSS('font-size', '15px');
  await expect(md).toHaveCSS('line-height', '24px');
  await page.goto(`${B}/archive`);
  await page.getByText('An old ticket').click();
  const archived = page.locator('.pm-content .md').first();
  await expect(archived).toBeVisible();
  expect((await archived.boundingBox())!.width).toBeLessThanOrEqual(700);
});

test('no text in any main view is 700', async ({ page }) => {
  const heavy: Record<string, string[]> = {};
  for (const path of ['/', B, `${B}/issues?view=board`, `${B}/issues?view=list`, `${B}/projects`, `${B}/activity`, `${B}/glossary`, `${B}/project/SPRINT-001`, `${B}/project/SPRINT-001?view=list`, `${B}/issues?open=SB-001`, `${B}/issues?open=SPRINT-001`, `${B}/projects?open=PLAN-001`]) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    if (path.includes('PLAN-001')) {
      await page.locator('.pm-slide summary', { hasText: 'Context' }).click();
      await page.getByText('Task 1: make it').click();
    }
    const bad = await page.evaluate(() =>
      [...document.querySelectorAll('body *')]
        .filter((el) => Number(getComputedStyle(el).fontWeight) >= 700 && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
        .map((el) => `${el.tagName} ${el.textContent!.trim().slice(0, 30)}`),
    );
    if (bad.length) heavy[path] = bad;
  }
  // The scan must see bold markup: the detail's meta values and the project's destination.
  expect(heavy).toEqual({});
});

test('kind and priority words are in sentence case wherever they label something', async ({ page }) => {
  await page.goto(`${B}/issues`);
  // TASK-042: an inbox row's label is a chip; its priority is named on the mark.
  const sb1 = page.locator('.pm-content .list-row', { hasText: 'Wire the frontier' });
  await expect(sb1.locator('.pm-row-chip[data-chip="label"]')).toHaveText('Task');
  await expect(sb1.getByRole('img', { name: 'High priority' })).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pm-qo-input').fill('SB-002');
  await expect(page.locator('.pm-qo-row').first()).toContainText('Grill');
  await page.goto(`${B}/issues?open=SB-001`);
  await expect(page.locator('.pm-slide .chip').first()).toHaveText('Task');
});
