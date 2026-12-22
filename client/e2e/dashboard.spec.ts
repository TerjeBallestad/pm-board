import { expectTooltip, MOD } from './tooltips';
import { expect, test, type Page } from '@playwright/test';
import { sql } from './db';

// The fixture board is e2e/fixture.json, imported fresh by e2e/stack.mjs.
const B = '/e2e';

const card = (page: Page, id: string) => page.locator('.pm-board').locator(`text=${id}`).first();
/** A kanban column, by its state: a column of cards, or a narrow strip when it has none. */
const column = (page: Page, name: string) => page.locator(`.pm-board > [data-column="${name}"]`);

test('the sidebar lists the boards, and a board opens on its front page', async ({ page }) => {
  await page.goto('/');
  const row = page.locator('.pm-boards').getByText('E2E Board');
  await expect(row).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(/\/e2e$/);
  await expect(page.locator('.pm-topbar')).toContainText('E2E Board');
  await expect(page.locator('.pm-overview')).toBeVisible();
});

test('the kanban puts each issue in the column of its state, and keeps decisions and terms off it', async ({ page }) => {
  await page.goto(`${B}/issues?view=board`);
  await expect(column(page, 'inbox')).toContainText('SB-001');
  await expect(column(page, 'exploring')).toContainText('SB-002');
  await expect(column(page, 'blocked')).toContainText('SB-003');
  await expect(column(page, 'blocked').locator('.chip', { hasText: 'SB-002' }).getByRole('img', { name: 'Blocked by' })).toBeVisible();
  // Done long ago: the column is a strip with its count, and opens.
  await expect(column(page, 'done')).toHaveAttribute('aria-label', 'Done, 1 older');
  await column(page, 'done').click();
  await expect(column(page, 'done')).toContainText('SB-004');
  // The six columns, always in this order, also when they are empty.
  expect(await page.locator('.pm-board > *').evaluateAll((els) => els.map((e) => e.getAttribute('data-column')))).toEqual(['inbox', 'exploring', 'blocked', 'ready', 'progress', 'done']);
  await expect(page.locator('.pm-board').getByText('DD-001', { exact: true })).toHaveCount(0);
  await expect(page.locator('.pm-board').getByText('TERM-001', { exact: true })).toHaveCount(0);
});

test('the counts match the board', async ({ page }) => {
  const count = page.locator('.pm-topbar-sub');
  await page.goto(`${B}/issues`);
  await expect(count).toHaveText('3 open');
  await page.goto(`${B}/decisions`);
  await expect(count).toHaveText('1');
  await page.goto(`${B}/glossary`);
  await expect(count).toHaveText('1 term');
  await page.goto(`${B}/projects`);
  await expect(count).toHaveText('1 active');
  const project = page.locator('.pm-project-row', { hasText: 'Widget project' });
  // DD-044 point 8: the project's plan has one of its two tasks done; its four issues do not count.
  await expect(project).toContainText('1/2');
  await expect(project).toContainText('Every board has a widget');
});

test('a project opens as its board: its plan tasks and its issues in the same columns, under where it goes', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-05T12:00:00.000Z'));
  await page.goto(`${B}/project/SPRINT-001`);
  await expect(page.locator('.pm-project-head')).toContainText('Every board has a widget');
  await expect(column(page, 'inbox')).toContainText('SB-001');
  await expect(column(page, 'exploring')).toContainText('SB-002');
  await expect(column(page, 'blocked')).toContainText('SB-003');
  await expect(column(page, 'ready')).toContainText('TASK-002');
  await expect(column(page, 'ready')).toContainText('PLAN-001');
  await expect(column(page, 'done')).toContainText('TASK-001');
  // SB-004 was done a month before: behind "1 more".
  await expect(column(page, 'done')).not.toContainText('SB-004');
  await column(page, 'done').getByRole('button', { name: '1 more' }).click();
  await expect(column(page, 'done')).toContainText('SB-004');
  // As a list: the plan with its tasks, then the issues.
  await page.locator('.pm-topbar').getByText('List', { exact: true }).click();
  await expect(page.locator('.pm-plan-block')).toContainText('PLAN-001');
  await expect(page.locator('.pm-plan-block .pm-task-row .pm-row-key')).toHaveText(['TASK-002']);
  await page.locator('.pm-plan-block').getByText('1 done task').click();
  await expect(page.locator('.pm-plan-block .pm-task-row .pm-row-key')).toHaveText(['TASK-002', 'TASK-001']);
});

test('each list shows its records', async ({ page }) => {
  for (const [view, text] of [
    ['issues', 'SB-001'],
    ['projects', 'Build the widget'],
    ['decisions', 'Widgets are square'],
    ['glossary', 'A small square thing on the board.'],
    ['activity', 'Wire the frontier'],
  ]) {
    await page.goto(`${B}/${view}`);
    await expect(page.locator('.pm-content')).toContainText(text);
  }
  await page.goto(`${B}/archive`);
  await page.getByText('An old ticket').click();
  await expect(page.locator('.pm-content')).toContainText('Old body text.');
});

test('a detail panel renders the body, links glossary terms and keys, and shows the thread', async ({ page }) => {
  await page.goto(`${B}/issues?open=SB-001`);
  const panel = page.locator('.pm-slide');
  await expect(panel).toContainText('Wire the frontier');
  await expect(panel.locator('.md strong', { hasText: 'widget' })).toBeVisible();
  await expect(panel.locator('.pm-meta-row')).toContainText('high');
  await expect(panel).toContainText('First note');
  // A key in the body opens that record.
  await panel.locator('.md-entity-ref', { hasText: 'SB-002' }).click();
  await expect(page).toHaveURL(/open=SB-002/);
  await expect(panel).toContainText('Rule on the widget');
  // The first mention of a term is a link to it.
  await page.goBack();
  await expect(panel).toContainText('Wire the frontier');
  await panel.locator('.md-term', { hasText: 'widget' }).click();
  await expect(page).toHaveURL(/open=TERM-001/);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('a plan shows its tasks with their notes', async ({ page }) => {
  await page.goto(`${B}/projects?open=PLAN-001`);
  const panel = page.locator('.pm-slide');
  await expect(panel).toContainText('1/2 done');
  await panel.getByText('Task 1: make it').click();
  await expect(panel).toContainText('made it');
  await expect(panel).toContainText('glue');
});

test('Start copies the configured command', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`${B}/issues?open=SB-001`);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  // Bob 1.0's toast (DD-036) is a dialog named by its title, in the Notifications region.
  const notifications = page.getByRole('region', { name: 'Notifications' });
  const copied = notifications.getByRole('dialog', { name: 'Copied: /work SB-001' });
  await expect(copied).toBeVisible();
  await expect(copied).not.toHaveClass(/\btoast-error\b/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('/work SB-001');
  // A success closes after the stack's 3-second timeout.
  await page.mouse.move(0, 0);
  await expect(copied).toHaveCount(0, { timeout: 6_000 });
});

test('a failed copy shows an error toast that stays until closed', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
  });
  await page.goto(`${B}/issues?open=SB-001`);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const failed = page.getByRole('dialog', { name: 'Could not copy to the clipboard' });
  await expect(failed).toBeVisible();
  await expect(failed).toHaveClass(/\btoast-error\b/);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(4_000);
  await expect(failed).toBeVisible();
  await failed.getByRole('button', { name: /close/i }).click();
  await expect(failed).toHaveCount(0);
});

test("Bob's component classes come from the app's Tailwind build and win over its element rules", async ({ page }) => {
  // DD-031: app.css imports @terjeballestad/bob/tailwind.css. Its button rule sits in @layer base;
  // unlayered, `button { font: inherit; color: inherit }` would beat Bob's btn and nav-row classes.
  await page.goto(`${B}/issues?open=SB-001`);
  const start = page.getByRole('button', { name: 'Start', exact: true });
  await expect(start).toHaveClass(/\bbtn btn-sm btn-primary\b/);
  // Bob 2.1 (DD-041): btn-sm is 12px on a 28px control, primary is indigo 8 with white text, its
  // glyph sits in the 14px icon slot (hidden from screen readers, so the name is "Start"), and
  // the selected nav row is 13px and keeps its 500 weight.
  await expect(start).toHaveCSS('font-size', '12px');
  await expect(start).toHaveCSS('height', '28px');
  await expect(start).toHaveCSS('background-color', 'rgb(76, 86, 192)');
  await expect(start).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(start.locator('.btn-icon')).toHaveAttribute('aria-hidden', 'true');
  // DD-042: the glyph is Lucide's play, an outline at 14px.
  await expect(start.locator('.btn-icon svg.icon.lucide-play')).toHaveCSS('fill', 'none');
  expect((await start.locator('.btn-icon svg').boundingBox())!.width).toBe(14);
  const active = page.locator('.pm-board-pages .nav-row-active');
  await expect(active).toHaveCSS('font-size', '13px');
  await expect(active).toHaveCSS('font-weight', '500');
  const css = await page.evaluate(() => [...document.styleSheets].flatMap((s) => [...s.cssRules].map((r) => r.cssText)).join('\n'));
  expect(css).toMatch(/@layer utilities \{[\s\S]*\.btn-sm \{/);
});

test('search finds a record by key or title', async ({ page }) => {
  await page.goto(`${B}/issues?view=board`);
  // The shortcut listens once the board has rendered; a key pressed before that is lost.
  await expect(card(page, 'SB-001')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pm-qo-input').fill('widget lay');
  await expect(page.locator('.pm-qo-row').first()).toContainText('SDD-001');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/open=SDD-001/);
});

test('a change in the database shows on the open board without a reload', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-05T12:00:00.000Z'));
  await page.goto(`${B}/issues?view=board`);
  await expect(card(page, 'SB-002')).toBeVisible();
  // Wait until the event stream is open.
  await expect(page.locator('[data-live="true"]')).toBeVisible();
  await sql("UPDATE records SET title = '[grill] Ruled live', stage = 'done', done_at = '2026-11-05T11:00:00Z' WHERE key = 'SB-002' AND board_id = (SELECT id FROM boards WHERE slug = 'e2e')");
  await expect(column(page, 'done')).toContainText('Ruled live', { timeout: 10_000 });
  // Put it back for any later test.
  await sql("UPDATE records SET title = '[grill] Rule on the widget', stage = 'exploring', done_at = NULL WHERE key = 'SB-002' AND board_id = (SELECT id FROM boards WHERE slug = 'e2e')");
});

test('a live claim shows as the live shape on its row', async ({ page }) => {
  const where = "WHERE key = 'SB-003' AND board_id = (SELECT id FROM boards WHERE slug = 'e2e')";
  await sql(`UPDATE records SET assignee = 'claude', assigned_at = now() ${where}`);
  try {
    await page.goto(`${B}/issues`);
    const row = page.locator('.pm-content .list-row', { hasText: 'SB-003' });
    const status = row.locator('.pm-row-idstatus .pm-status');
    // TASK-042: who holds the claim is a chip, while the claim is live.
    const claim = row.locator('.pm-row-chip[data-chip="claim"]');
    await expect(status).toHaveClass(/status-shape-live/);
    await expect(status).toHaveAttribute('aria-label', 'Claimed by claude');
    await expect(status).toHaveCSS('color', 'rgb(70, 194, 136)');
    await expect(claim).toHaveText('claude');
    // The status shape names the claim, so the chip's flag is decorative: the row says it once.
    await expect(claim.locator('svg.lucide-flag')).toHaveAttribute('aria-hidden', 'true');
    await expect(row.getByRole('img', { name: /Claimed by/ })).toHaveCount(1);
    // The claim in the detail panel: Lucide's flag in the claim chip's colour (yellow 11). The word
    // "claimed" names the chip, so the flag is decorative, and the chip keeps its 18px height.
    await page.goto(`${B}/issues?open=SB-003`);
    const flag = page.locator('.pm-slide .chip svg.lucide-flag');
    await expect(flag).toHaveAttribute('aria-hidden', 'true');
    await expect(flag).not.toHaveAttribute('aria-label');
    await expect(flag).not.toHaveAttribute('role');
    expect((await page.locator('.pm-slide .pm-claim-chip').boundingBox())!.height).toBe(18);
    await expect(flag).toHaveCSS('color', 'rgb(230, 219, 116)');
    await expect(flag).toHaveCSS('fill', 'none');
    await page.goto(`${B}/issues`);
    // A claim older than the board's claimTtlHours (4) is no longer live.
    await sql(`UPDATE records SET assigned_at = now() - interval '5 hours' ${where}`);
    await page.reload();
    // SB-003 waits for SB-002, so it is blocked again, with that column's mark.
    await expect(status).toHaveClass(/lucide-ban/);
    await expect(status).toHaveAttribute('aria-label', 'Blocked');
    await expect(claim).toHaveCount(0);
    // claimTtlHours null: claims never expire, as in 0.x and the server.
    await sql("UPDATE boards SET config = jsonb_set(config, '{claimTtlHours}', 'null') WHERE slug = 'e2e'");
    await page.reload();
    await expect(status).toHaveClass(/status-shape-live/);
  } finally {
    await sql(`UPDATE records SET assignee = NULL, assigned_at = NULL ${where}`);
    await sql("UPDATE boards SET config = jsonb_set(config, '{claimTtlHours}', '4') WHERE slug = 'e2e'");
  }
});

test('an unknown board says so', async ({ page }) => {
  await page.goto('/no-such-board/issues');
  await expect(page.getByText('There is no board called “no-such-board”.')).toBeVisible();
  // The sidebar is there, so another board is one click away.
  await page.locator('.pm-boards').getByText('E2E Board').click();
  await expect(page.locator('.pm-overview')).toBeVisible();
});

test('the detail panel takes focus, keeps Tab inside, and gives focus back on close (SB-029)', async ({ page }) => {
  // Opened from the URL: the panel has focus, and Tab and Shift+Tab stay in it.
  await page.goto(`${B}/issues?open=SB-001`);
  const panel = page.locator('.pm-slide');
  await expect(panel).toBeFocused();
  const inPanel = () => page.evaluate(() => !!document.activeElement?.closest('.pm-slide'));
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    expect(await inPanel()).toBe(true);
  }
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Shift+Tab');
    expect(await inPanel()).toBe(true);
  }
  // Opened from a row with the keyboard: Escape gives focus back to that row.
  await page.goto(`${B}/issues`);
  const row = page.locator('.pm-content .list-row', { hasText: 'SB-003' });
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(row).toBeFocused();
  // Opened with a click on a card, closed with the panel's close button: the card has focus again.
  await page.goto(`${B}/issues?view=board`);
  await card(page, 'SB-001').click();
  await expect(panel).toBeFocused();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.pm-board .pm-card', { hasText: 'SB-001' })).toBeFocused();
});

test('help shows on hover, not all the time (SB-041)', async ({ page }) => {
  await page.goto(`${B}/decisions`);
  // No help line next to the page's count, and no shortcut chip in the search row.
  await expect(page.locator('.pm-topbar')).not.toContainText('newest carry the weight');
  const search = page.locator('.pm-sidebar').getByRole('button', { name: 'Search' });
  await expect(search.locator('.kbd')).toHaveCount(0);
  // SB-038: the shortcut is in Bob's Tooltip, on hover.
  await search.hover();
  await expectTooltip(page, 'Search', [MOD, 'K']);
});

test('search keeps focus while the detail panel is open (SB-029)', async ({ page }) => {
  await page.goto(`${B}/issues?open=SB-001`);
  await expect(page.locator('.pm-slide')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('.pm-qo-input')).toBeFocused();
  await page.keyboard.type('SB-002');
  await expect(page.locator('.pm-qo-input')).toHaveValue('SB-002');
});

test('the panel is named by its title, makes the page behind it inert, and gives focus back without an opener', async ({ page }) => {
  await page.goto(`${B}/issues?open=SB-001`);
  await expect(page.getByRole('dialog', { name: '[task] Wire the frontier' })).toBeFocused();
  await expect(page.locator('.pm-sidebar')).toHaveAttribute('inert', '');
  await expect(page.locator('main.pm-panel')).toHaveAttribute('inert', '');
  // Opened from the URL: no opener, so focus goes to the record's row.
  await page.keyboard.press('Escape');
  await expect(page.locator('.pm-slide')).toHaveCount(0);
  await expect(page.locator('.pm-sidebar')).not.toHaveAttribute('inert');
  await expect(page.locator('main.pm-panel')).not.toHaveAttribute('inert');
  await expect(page.locator('.pm-content .list-row', { hasText: 'SB-001' })).toBeFocused();
  // Opened from ⌘K: the search row is gone on close, so focus goes to the record's row.
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pm-qo-input').fill('SB-003');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pm-slide')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.pm-content .list-row', { hasText: 'SB-003' })).toBeFocused();
  // A record with no row in the view: focus goes to the main content.
  await page.goto(`${B}/issues?open=DD-001`);
  await expect(page.locator('.pm-slide')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('main.pm-panel')).toBeFocused();
});

test('a panel opened again during its close still gives focus back on the next close', async ({ page }) => {
  await page.goto(`${B}/issues`);
  const row = page.locator('.pm-content .list-row', { hasText: 'SB-003' });
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.pm-slide')).toBeFocused();
  // Escape gives focus to the row at once; Enter opens the record again inside the 120ms close.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(page.locator('.pm-slide:not([data-closing])')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.pm-slide')).toHaveCount(0);
  await expect(row).toBeFocused();
});

test('an issue shows its state, priority, blockers and commenters in the panel', async ({ page }) => {
  // What a row keeps on hover is in the panel too, for keyboard and touch.
  await page.goto(`${B}/issues?open=SB-003`);
  await expect(page.locator('.pm-slide .pm-meta-row')).toContainText('StateBlocked');
  await expect(page.locator('.pm-slide')).toContainText('waits on');
  await expect(page.locator('.pm-slide button', { hasText: 'SB-002' })).toBeVisible();
  await page.goto(`${B}/issues?open=SB-001`);
  await expect(page.locator('.pm-slide .pm-meta-row')).toContainText('Priority');
  await expect(page.locator('.pm-slide .pm-meta-row')).toContainText('high');
  await expect(page.locator('.pm-slide')).toContainText('claude');
});
