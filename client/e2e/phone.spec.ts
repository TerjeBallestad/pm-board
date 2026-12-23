import { expect, test, type Locator, type Page } from '@playwright/test';

// A phone (CAP-041): at 720px or less a bar at the bottom opens the one sidebar (DD-044) as a sheet, the
// top bar always says where Terje is, and no page scrolls sideways but the kanban.
//
// ## Verified red-green: 2026-12-23 — each break alone, and what it failed. The reach test: no Menu
//   button; the open board's pages left out of the sheet; sheet rows at 28px; a page that does not
//   close the sheet. The sideways test: the filter and layout back in the top bar; rows on one line;
//   no overflow-wrap in a record; no table rules; a table that is not its own scroller; a record over
//   the top bar. The kanban test: no scroll snap. The sheet tests: no focus back to Menu before the
//   search; a backdrop that lets the wheel through; a width that is read once.
//   The review's fixes, 23 Dec, also each alone: the sheet open after Back; ⌘K that leaves it open; the
//   filter cleared when its field goes, and never cleared; inert set once, and without the bar; no snap
//   at the first empty column; 720px left out of narrow.ts, and out of app.css; no 16px rule; a scrim
//   that starts under the top bar. In WebKit only (run by hand): a Menu button that takes no focus.

const B = '/e2e';
const PAGES: [name: string, path: string][] = [['Issues', '/issues'], ['Projects', '/projects'], ['Decisions', '/decisions'], ['Glossary', '/glossary'], ['Activity', '/activity']];
const bar = (page: Page, name: 'Menu' | 'Search') => page.locator('.pm-bar').getByRole('button', { name, exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Menu' });
const row = (page: Page, name: string) => sheet(page).locator('.nav-row', { has: page.getByText(name, { exact: true }) });
async function choose(page: Page, name: string) {
  await bar(page, 'Menu').tap();
  await row(page, name).tap();
  await expect(sheet(page)).toHaveCount(0);
}
/** The top bar's text, with its place in view. */
async function expectPlace(page: Page, ...names: string[]) {
  const top = page.locator('.pm-topbar');
  await expect(top).toBeInViewport({ ratio: 1 });
  for (const name of names) await expect(top.getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
}
async function expectTarget(l: Locator, what: string) {
  const box = (await l.boundingBox())!;
  expect(Math.min(box.width, box.height), what).toBeGreaterThanOrEqual(40);
}

/** Real records hold long paths, wide tables and long titles; the fixture's are short. */
const PATH = 'server/tests/PmBoard.Api.Tests/a_very_long_path_with_no_place_to_break_it/ActivityExecutorComputesDifficultyTests.cs';
async function longRecords(page: Page) {
  const table = `| ${'a wide column | '.repeat(8)}\n|${' --- |'.repeat(8)}\n| ${'some words | '.repeat(8)}`;
  const long = (r: { id: string }) => ({ ...r, title: 'A title of many words that does not fit on one line of a phone, whatever its size is', body: `See ${PATH}.\n\n${table}\n\n\`\`\`\n${PATH}\n\`\`\``, affectedFiles: [PATH], tests: [{ name: 'A claim with a name', file: PATH, claims: [] }] });
  await page.route('**/api/boards/e2e/items?derived=true', async (route) => route.fulfill({ json: (await (await route.fetch()).json()).map(long) }));
  await page.route('**/api/boards/e2e/plans?derived=true', async (route) => {
    const plans = await (await route.fetch()).json();
    await route.fulfill({ json: plans.map((p: { tasks: object[] }) => ({ ...long(p as never), tasks: p.tasks.map((t) => ({ ...t, verification: PATH, blockedBy: ['TASK-001', 'TASK-002', 'TASK-003', 'TASK-004'] })) })) });
  });
}
/** What is wider than its box and could scroll or be cut off, by name. */
const tooWide = (page: Page) =>
  page.evaluate(() =>
    ['html', '.pm-app', '.pm-topbar', '.pm-content', '.pm-tools', '.pm-slide', '.pm-slide-head', '.pm-slide-body', '.pm-bar', '.pm-qo', '.pm-sheet'].flatMap((s) => {
      const el = document.querySelector(s);
      return el && (el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > window.innerWidth) ? [`${s} ${el.scrollWidth} > ${el.clientWidth}`] : [];
    }),
  );

for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 740 }]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: true });

    test('the menu reaches Home, every board and every page of the open board, from any page', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('.pm-overview')).toBeVisible();
      await expectPlace(page, 'Home');
      await choose(page, 'E2E Board');
      await expect(page).toHaveURL(new RegExp(`${B}$`));
      await expectPlace(page, 'E2E Board');
      for (const [name, path] of PAGES) {
        await choose(page, name);
        await expect(page).toHaveURL(new RegExp(`${B}${path}(\\?|$)`));
        await expectPlace(page, 'E2E Board', name);
      }
      for (const path of ['/', B, ...PAGES.map(([, p]) => B + p), `${B}/issues?view=board`, `${B}/project/SPRINT-001`, `${B}/archive`]) {
        await page.goto(path);
        await expect(page.locator('.pm-content')).not.toContainText('Loading');
        for (const name of ['Menu', 'Search'] as const) {
          await expect(bar(page, name), path).toBeInViewport({ ratio: 1 });
          await expectTarget(bar(page, name), `${name} on ${path}`);
        }
        await choose(page, 'Second Board');
        await expect(page, path).toHaveURL(/\/e2e-two$/);
      }
      await choose(page, 'Home');
      await expect(page).toHaveURL(/\/$/);
      // Every row takes a thumb, and the page that shows is marked.
      await page.goto(`${B}/decisions`);
      await bar(page, 'Menu').tap();
      const rows = sheet(page).locator('.nav-row');
      await expect(rows).toHaveCount(9);
      for (const r of await rows.all()) await expectTarget(r, (await r.textContent())!);
      await expect(sheet(page).locator('.nav-row-active')).toHaveText('Decisions');
      expect(await tooWide(page)).toEqual([]);
    });

    test('no page scrolls sideways, and a record breaks its long lines', async ({ page }) => {
      // At rest: a record slides in from 8px to the right.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await longRecords(page);
      for (const path of ['/', B, `${B}/issues?view=list`, `${B}/projects`, `${B}/project/SPRINT-001?view=list`, `${B}/decisions`, `${B}/glossary`, `${B}/activity`, `${B}/archive`]) {
        await page.goto(path);
        await expect(page.locator('.pm-content')).not.toContainText('Loading');
        for (const fold of await page.locator('.pm-group[aria-expanded="false"]').elementHandles()) await fold.click();
        expect(await tooWide(page), path).toEqual([]);
        // A row's title has the row's width, not what its chips leave.
        const title = page.locator('.pm-rows .list-row-title').first();
        if (await title.count()) expect((await title.boundingBox())!.width, path).toBeGreaterThan(viewport.width - 60);
      }
      for (const path of [`${B}/issues?open=SB-001`, `${B}/decisions?open=DD-001`, `${B}/projects?open=PLAN-001`, `${B}/projects?open=SPRINT-001`, `/?open=SB-001&on=e2e`]) {
        await page.goto(path);
        await expect(page.locator('.pm-slide')).toBeVisible();
        if (path.includes('PLAN')) await page.locator('.pm-task-line').first().tap();
        expect(await tooWide(page), path).toEqual([]);
        // A wide table scrolls in its own box, with columns wide enough to read.
        const cell = page.locator('.pm-slide .md td').first();
        if (path.includes('SB-001')) expect((await cell.boundingBox())!.width, path).toBeGreaterThanOrEqual(96);
        await expectTarget(page.locator('.pm-slide').getByRole('button', { name: 'Close', exact: true }), path);
      }
      // The record leaves the top bar in view.
      await page.goto(`${B}/issues?open=SB-001`);
      expect((await page.locator('.pm-slide').boundingBox())!.y).toBeGreaterThanOrEqual(44);
      await expectPlace(page, 'E2E Board', 'Issues');
      // A tap on it closes the record.
      await page.touchscreen.tap(60, 20);
      await expect(page.locator('.pm-slide')).toHaveCount(0);
      // The search.
      await page.goto(B);
      await bar(page, 'Search').tap();
      await page.locator('.pm-qo-input').fill('sb');
      await expect(page.locator('.pm-qo-row').first()).toBeVisible();
      expect(await tooWide(page)).toEqual([]);
      await page.locator('.pm-qo-close').tap();
      await expect(page.locator('.pm-qo')).toHaveCount(0);
    });

    test('the kanban stops at one column at a time, on Issues and on a project', async ({ page }) => {
      for (const [path, scroller] of [[`${B}/issues?view=board`, '.pm-board'], [`${B}/project/SPRINT-001?view=board`, '.pm-content']]) {
        await page.goto(path);
        const columns = page.locator('.pm-board-col');
        await expect(columns.nth(1)).toBeVisible();
        const first = (await columns.first().boundingBox())!;
        expect(first.x, path).toBe(8);
        expect(first.width, path).toBe(viewport.width - 48);
        // Moved a part of the way, it goes on to the next column, which then starts where the first did.
        await page.locator(scroller).evaluate((el) => el.scrollBy({ left: 230 }));
        await expect.poll(async () => Math.round((await columns.nth(1).boundingBox())!.x), { message: path }).toBe(8);
        // Only the kanban moved: the page's controls and the bars stay.
        expect(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0);
        expect(Math.round((await page.locator('.pm-tools').boundingBox())!.x), path).toBe(8);
        await expect(bar(page, 'Menu')).toBeInViewport({ ratio: 1 });
      }
    });
  });
}

/** Focus, or a tap, reaches it. */
const inert = (l: Locator) => l.evaluate((el) => !!el.closest('[inert]'));

test.describe('the sheet', () => {
  test.use({ viewport: { width: 390, height: 600 }, hasTouch: true });

  test('Escape, a tap outside, and a page close it; focus goes in and comes back', async ({ page }) => {
    await page.goto(`${B}/issues`);
    const inside = () => page.evaluate(() => !!document.activeElement?.closest('.pm-sheet'));
    const open = async () => {
      await bar(page, 'Menu').tap();
      await expect(sheet(page)).toBeVisible();
      await expect.poll(inside).toBe(true);
    };
    const closed = async () => {
      await expect(sheet(page)).toHaveCount(0);
      await expect(bar(page, 'Menu')).toBeFocused();
    };
    await open();
    await page.keyboard.press('Escape');
    await closed();
    // Tab goes round inside it: the close button and the nine rows, more than once.
    await open();
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Tab');
      await expect.poll(inside, { message: `Tab ${i}` }).toBe(true);
    }
    await page.touchscreen.tap(195, 20);
    await closed();
    // The page that shows already, and another one.
    for (const name of ['Issues', 'Glossary']) {
      await open();
      await row(page, name).tap();
      await closed();
    }
    await expect(page).toHaveURL(/\/glossary$/);
    // The search from the sheet takes focus, and gives it back to Menu.
    await open();
    await row(page, 'Search').tap();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.locator('.pm-qo-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.pm-qo')).toHaveCount(0);
    await expect(bar(page, 'Menu')).toBeFocused();
  });

  test('Back closes it, also when Back opens a record', async ({ page }) => {
    await page.goto(`${B}/decisions`);
    await page.goto(`${B}/issues`);
    await page.locator('.pm-content .list-row', { hasText: 'SB-001' }).tap();
    const record = page.locator('.pm-slide:not([data-closing])');
    await record.getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(page.locator('.pm-slide')).toHaveCount(0);
    await bar(page, 'Menu').tap();
    await expect(sheet(page)).toBeVisible();
    await page.goBack();
    await expect(sheet(page)).toHaveCount(0);
    await expect(record).toBeFocused();
    // The menu works again after it, and a plain Back closes it too.
    await page.keyboard.press('Escape');
    await expect(page.locator('.pm-slide')).toHaveCount(0);
    await choose(page, 'Glossary');
    await bar(page, 'Menu').tap();
    await expect(sheet(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/issues/);
    await expect(sheet(page)).toHaveCount(0);
  });

  test('⌘K over it closes it and opens the search', async ({ page }) => {
    await page.goto(`${B}/issues`);
    await bar(page, 'Menu').tap();
    await expect(sheet(page)).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.locator('.pm-qo-input')).toBeFocused();
    await expect(sheet(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.pm-qo')).toHaveCount(0);
    await expect(bar(page, 'Menu')).toBeFocused();
  });

  test('the page behind it does not scroll', async ({ page }) => {
    // A phone's height, so the page shows above the sheet, and a list that is longer than that.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/boards/e2e/items?derived=true', async (route) => {
      const items = await (await route.fetch()).json();
      const one = items.find((i: { id: string }) => i.id === 'SB-001');
      await route.fulfill({ json: [...items, ...Array.from({ length: 30 }, (_, i) => ({ ...one, id: `SB-${900 + i}` }))] });
    });
    await page.goto(`${B}/issues`);
    const top = () => page.locator('.pm-content').evaluate((el) => el.scrollTop);
    const wheel = async (y: number, by: number) => {
      await page.mouse.move(195, y);
      await page.mouse.wheel(0, by);
    };
    await expect(page.locator('.pm-content .list-row', { hasText: 'SB-929' })).toBeAttached();
    // At this place the page scrolls while no sheet covers it.
    await wheel(120, 40);
    await expect.poll(top).toBe(40);
    await bar(page, 'Menu').tap();
    await expect(sheet(page)).toBeVisible();
    expect((await sheet(page).boundingBox())!.y).toBeGreaterThan(130);
    for (const y of [120, 500]) await wheel(y, 400);
    await page.waitForTimeout(300);
    expect(await top()).toBe(40);
    // On a short screen the sheet itself scrolls, to its last row.
    await page.setViewportSize({ width: 390, height: 420 });
    await wheel(300, 1000);
    await expect(row(page, 'Second Board')).toBeInViewport({ ratio: 1 });
  });

  test('a window that grows past a phone closes it and has the sidebar', async ({ page }) => {
    await page.goto(`${B}/issues`);
    await bar(page, 'Menu').tap();
    await expect(sheet(page)).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.locator('.pm-bar')).toHaveCount(0);
    await expect(page.locator('.pm-app > .pm-sidebar')).toBeVisible();
    await expect(page.locator('.pm-topbar .search')).toBeVisible();
  });
});

test.describe('across 720px', () => {
  const phone = { width: 390, height: 844 };
  const wide = { width: 844, height: 390 };
  test.use({ viewport: phone, hasTouch: true });

  test('720px is a phone, and 721px is not', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 800 });
    await page.goto(`${B}/issues`);
    await expect(page.locator('.pm-app > .pm-sidebar')).toHaveCount(0);
    await choose(page, 'Decisions');
    await expectPlace(page, 'E2E Board', 'Decisions');
    // The page has the whole width: the style and the script agree where a phone ends.
    expect((await page.locator('.pm-panel').boundingBox())!.width).toBe(720);
    await page.setViewportSize({ width: 721, height: 800 });
    await expect(page.locator('.pm-bar')).toHaveCount(0);
    await expect(page.locator('.pm-app > .pm-sidebar')).toBeVisible();
    await expect(page.locator('.pm-panel')).toHaveCSS('border-radius', '12px');
  });

  test('the filter stays when the width changes, and goes with its page', async ({ page }) => {
    const field = page.locator('.pm-panel .search');
    const rows = page.locator('.pm-content .list-row');
    for (const [path, text] of [['/issues', 'Blocked'], ['/archive?find=SB-009', 'SB-009']]) {
      await page.setViewportSize(phone);
      await page.goto(B + path);
      if (!path.includes('find')) await field.fill(text);
      for (const size of [phone, wide, phone]) {
        await page.setViewportSize(size);
        await expect(page.locator('.pm-bar')).toHaveCount(size === phone ? 1 : 0);
        await expect(field, path).toHaveValue(text);
        await expect(rows, path).toHaveCount(1);
      }
    }
    await choose(page, 'Decisions');
    await expect(field).toHaveValue('');
    await field.fill('round');
    await choose(page, 'Issues');
    await expect(field).toHaveValue('');
  });

  test('behind a record the bar and the sidebar are inert, whichever shows', async ({ page }) => {
    await page.goto(`${B}/issues?open=SB-001`);
    await expect(page.locator('.pm-slide')).toBeFocused();
    expect(await inert(bar(page, 'Menu'))).toBe(true);
    await page.setViewportSize(wide);
    await expect(page.locator('.pm-app > .pm-sidebar')).toBeVisible();
    await expect.poll(() => inert(page.locator('.pm-app > .pm-sidebar'))).toBe(true);
    await page.setViewportSize(phone);
    await expect.poll(() => inert(page.locator('.pm-bar'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('.pm-slide')).toHaveCount(0);
    expect(await inert(bar(page, 'Menu'))).toBe(false);
    await expect(bar(page, 'Menu')).toBeInViewport({ ratio: 1 });
  });

  test('the fields have 16px text, so iOS does not zoom into them', async ({ page }) => {
    await page.goto(`${B}/issues`);
    await expect(page.locator('.pm-tools .search')).toHaveCSS('font-size', '16px');
    await bar(page, 'Search').tap();
    await expect(page.locator('.pm-qo-input')).toHaveCSS('font-size', '16px');
  });

  test('the kanban starts at its first column, also when that one is empty', async ({ page }) => {
    // Only Ready and Blocked have issues: Inbox and Exploring are empty, and come first.
    await page.route('**/api/boards/e2e/items?derived=true', async (route) => {
      const items = await (await route.fetch()).json();
      await route.fulfill({ json: items.map((i: { column?: string }, n: number) => (i.column ? { ...i, column: n % 2 ? 'ready' : 'blocked' } : i)) });
    });
    await page.goto(`${B}/issues?view=board`);
    const board = page.locator('.pm-board');
    const first = page.locator('.pm-board > :first-child');
    await expect(first).toHaveClass(/pm-board-strip/);
    // To the end, and back.
    for (const by of [2000, -2000]) {
      await board.evaluate((el, left) => el.scrollBy({ left }), by);
      await page.waitForTimeout(300);
    }
    await expect(first).toBeInViewport({ ratio: 1 });
  });
});
