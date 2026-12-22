import { expect, test, type Page } from '@playwright/test';

// The one frame (DD-044, TASK-048): the same sidebar on every page, one search everywhere, the
// List/Board switch and what it remembers, and where an address from before goes.

const B = '/e2e';
const active = (page: Page) => page.locator('.pm-sidebar .nav-row-active .nav-row-label');

test('the sidebar is the same on every page, with the open board\'s pages under its name', async ({ page }) => {
  await page.goto(B);
  const labels = page.locator('.pm-sidebar .nav-row-label');
  const all = ['Home', 'Search', 'E2E Board', 'Issues', 'Projects', 'Decisions', 'Glossary', 'Activity', 'Second Board'];
  await expect(labels).toHaveText(all);
  await expect(active(page)).toHaveText(['E2E Board']);
  for (const [name, path] of [['Issues', '/issues'], ['Projects', '/projects'], ['Decisions', '/decisions'], ['Glossary', '/glossary'], ['Activity', '/activity']]) {
    await page.locator('.pm-board-pages').getByText(name).click();
    await expect(page).toHaveURL(new RegExp(`${B}${path}(\\?|$)`));
    await expect(active(page)).toHaveText([name]);
    await expect(page.locator('.pm-topbar')).toContainText(`E2E Board`);
    await expect(labels).toHaveText(all);
  }
  // A project is under Projects, the archive under Issues.
  await page.goto(`${B}/project/SPRINT-001`);
  await expect(active(page)).toHaveText(['Projects']);
  await page.goto(`${B}/archive`);
  await expect(active(page)).toHaveText(['Issues']);
  // Home keeps the board open, so no row moves.
  await page.locator('.pm-sidebar').getByText('Home').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(active(page)).toHaveText(['Home']);
  await expect(labels).toHaveText(all);
  // Another board: its pages show, and the first board's go.
  await page.locator('.pm-boards').getByText('Second Board').click();
  await expect(labels).toHaveText(['Home', 'Search', 'E2E Board', 'Second Board', 'Issues', 'Projects', 'Decisions', 'Glossary', 'Activity']);
});

test('Home and a front page are one overview: the front page has no board chip and only its board', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.pm-overview [data-chip="board"]').first()).toBeVisible();
  await page.goto('/e2e-two');
  await expect(page.locator('.pm-overview .pm-row-key', { hasText: 'SB-102' })).toBeVisible();
  await expect(page.locator('.pm-overview [data-chip="board"]')).toHaveCount(0);
  await expect(page.locator('.pm-overview .pm-row-key', { hasText: 'SB-002' })).toHaveCount(0);
  const groups = await page.locator('.pm-overview .pm-group').evaluateAll((els) => els.map((e) => e.getAttribute('data-group')!.replace(/^(Done|Last done).*/, 'Done')));
  // SB-101 is urgent. In progress: TASK-102.
  expect(groups).toEqual(['Needs you', 'In progress', 'Next up', 'Projects', 'Exploring', 'Done']);
});

test('⌘K opens the search on every page, over every board and its archive', async ({ page }) => {
  for (const path of ['/', B, `${B}/issues`, `${B}/projects`, `${B}/project/SPRINT-001`, `${B}/decisions`, `${B}/glossary`, `${B}/activity`, `${B}/archive`]) {
    await page.goto(path);
    await expect(page.locator('.pm-boards')).toContainText('Second Board');
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('.pm-qo-input').fill('SB-120');
    await expect(page.locator('.pm-qo-row'), path).toContainText(['A forgotten gizmo']);
  }
  // The open board's records come first, then the others'.
  await page.locator('.pm-qo-input').fill('sb');
  await expect(page.locator('.pm-qo-group > div:first-child')).toContainText(['E2E Board', 'Other boards']);
  // Escape closes it, and ⌘K opens and closes it.
  await page.keyboard.press('Escape');
  await expect(page.locator('.pm-qo')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('.pm-qo')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('.pm-qo')).toHaveCount(0);
});

test('the search holds the keyboard: Escape closes it and only it, Tab stays inside, focus goes back', async ({ page }) => {
  const box = page.locator('.pm-qo');
  const inside = () => page.evaluate(() => !!document.activeElement?.closest('.pm-qo'));
  // Over a record: the search closes, and the record stays.
  await page.goto(`${B}/issues?open=SB-001`);
  await expect(page.locator('.pm-slide')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pm-qo-input').fill('widget');
  const rows = page.locator('.pm-qo-row');
  await expect(rows.nth(1)).toBeVisible();
  const n = await rows.count();
  // Once round, both ways: the input, then each result, then the input again.
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i <= n; i++) {
      await page.keyboard.press(key);
      expect(await inside(), `${key} ${i}`).toBe(true);
    }
    await expect(page.locator('.pm-qo-input')).toBeFocused();
  }
  // A result that has focus is the selected one, and Escape works from it.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(rows.nth(1)).toBeFocused();
  await expect(rows.nth(1)).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await expect(page).toHaveURL(/open=SB-001(&|$)/);
  await expect(page.locator('.pm-slide:not([data-closing])')).toBeFocused();
  // Also when focus is on nothing.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('.pm-qo-input')).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await expect(page.locator('.pm-slide:not([data-closing])')).toBeVisible();
  // From a row of the list, and from the sidebar.
  await page.goto(`${B}/issues`);
  const row = page.locator('.pm-content .list-row', { hasText: 'SB-003' });
  await row.focus();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('.pm-qo-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  const nav = page.locator('.pm-sidebar').getByRole('button', { name: 'Search' });
  await nav.click();
  await expect(page.locator('.pm-qo-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(nav).toBeFocused();
});

test('Issues starts as a list and a project as a board; each remembers the last choice', async ({ page }) => {
  const isBoard = () => expect(page.locator('.pm-board')).toBeVisible();
  const isList = async () => {
    await expect(page.locator('.pm-content .list-row').first()).toBeVisible();
    await expect(page.locator('.pm-board')).toHaveCount(0);
  };
  const choose = (name: string) => page.locator('.pm-topbar').getByText(name, { exact: true }).click();
  await page.goto(`${B}/issues`);
  await isList();
  await page.goto(`${B}/project/SPRINT-001`);
  await isBoard();
  await page.goto(`${B}/issues`);
  await choose('Board');
  await isBoard();
  await page.goto(`${B}/project/SPRINT-001`);
  await choose('List');
  await isList();
  // Each has its own, on every board, also after a reload.
  await page.goto('/e2e-two/issues');
  await isBoard();
  await page.goto('/e2e-two/project/SPRINT-101');
  await isList();
  // The address wins, and Back goes to the layout before.
  await page.goto(`${B}/issues?view=list`);
  await isList();
  await choose('Board');
  await isBoard();
  await page.goBack();
  await isList();
});

/** Every address of the dashboard before DD-044, and where it lands. */
const OLD: [string, string, string][] = [
  // from, to, what shows there
  [`${B}/tickets`, `${B}/issues?view=board`, '.pm-board >> text=SB-001'],
  [`${B}/tickets?open=SB-001`, `${B}/issues?open=SB-001&view=board`, '.pm-slide >> text=Wire the frontier'],
  [`${B}/inbox`, `${B}/issues?view=list`, '.list-row >> text=SB-001'],
  [`${B}/inbox?open=SB-003`, `${B}/issues?open=SB-003&view=list`, '.pm-slide >> text=Blocked work'],
  [`${B}/documents`, `${B}/projects`, '.pm-project-row >> text=Widget project'],
  [`${B}/documents?open=SDD-001`, `${B}/projects?open=SDD-001`, '.pm-slide >> text=Widgets sit in a grid.'],
  [`${B}/plans`, `${B}/projects`, '.list-row >> text=Build the widget'],
  [`${B}/plans?open=PLAN-001`, `${B}/projects?open=PLAN-001`, '.pm-slide >> text=1/2 done'],
  [`${B}/project/SPRINT-001?mode=board`, `${B}/project/SPRINT-001?view=board`, '.pm-board >> text=TASK-002'],
  [`${B}/project/SPRINT-001?mode=map`, `${B}/project/SPRINT-001?view=board`, '.pm-project-head >> text=Every board has a widget'],
  [`${B}/project`, `${B}/projects`, '.pm-project-row >> text=Widget project'],
  [`${B}/project/SPRINT-001`, `${B}/project/SPRINT-001?view=board`, '.pm-project-head >> text=Every board has a widget'],
  [`${B}/no-such-view`, B, '.pm-overview'],
  [`${B}/no-such-view?open=SB-001`, `${B}?open=SB-001`, '.pm-slide >> text=Wire the frontier'],
  // The same address as before.
  [`${B}/decisions?open=DD-001`, `${B}/decisions?open=DD-001`, '.pm-slide >> text=Because round widgets roll away.'],
  [`${B}/glossary`, `${B}/glossary`, 'text=A small square thing on the board.'],
  [`${B}/archive`, `${B}/archive`, 'text=An old ticket'],
  [`${B}/activity`, `${B}/activity`, '.pm-activity >> text=SB-001'],
  [B, B, '.pm-overview'],
];
for (const [from, to, shows] of OLD) {
  test(`an address from before: ${from}`, async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.pm-overview')).toBeVisible();
    await page.goto(from);
    await expect(page.locator(shows).first()).toBeVisible();
    await expect.poll(() => page.url().replace(/^https?:\/\/[^/]+/, '')).toBe(to);
    // The old address is not left in the history: Back leaves it.
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });
}

test('an old link does not change the layout Terje chose', async ({ page }) => {
  await page.goto(`${B}/tickets`);
  await expect(page.locator('.pm-board')).toBeVisible();
  await page.locator('.pm-board-pages').getByText('Issues').click();
  await expect(page).toHaveURL(/view=list$/);
});
