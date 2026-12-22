import { expect, test, type Page } from '@playwright/test';
import { expectTooltip, MOD, tooltip } from './tooltips';
import { withQuestion } from './db';

// SB-038: Bob 2.3's Tooltip in place of native title text. A control with a key shows its label
// and one chip per key; the sidebar's rows and the list rows wait Bob's rail delay (1s), Search,
// the top bar and the panel the toolbar delay (370ms); keyboard focus shows it at once; and no element in the main views keeps a
// native title, except the glossary terms that the 0.x markdown renderer writes as HTML.
//
// ## Verified red-green: 2026-12-04. Each break failed its test, at its own line. See the SB-038
//   comments on the board for the list.
// ## Verified red-green: 2026-12-04 (review). Search on the rail delay, Search at 0ms, the Activity
//   row's button with no aria-describedby, "+ N more" with no click, the live mark with no tab stop,
//   and no z-index rule: each failed its test.

const B = '/e2e';

// SB-002 has a question, so the Activity view has a Needs you section.
test.beforeEach(({ page }) => withQuestion(page));

// Bob's delays, less 10ms for the page clock's rounding: still far from 0, and from each other.
const TOOLBAR = 360;
const RAIL = 990;

/**
 * Rests the pointer on the element and returns the ms, in the page, from the pointer entering it
 * to its tooltip showing. The page's own clock leaves out Playwright's waits, so the time is the
 * delay plus a frame or two, and it is never under the real delay.
 */
async function rest(page: Page, el: ReturnType<Page['locator']>) {
  await page.mouse.move(1, 1);
  await expect(tooltip(page)).toHaveCount(0);
  await el.scrollIntoViewIfNeeded();
  const box = (await el.boundingBox())!;
  await page.evaluate(() => {
    const at = ((window as unknown as { tipAt: { enter: number; shown: number } }).tipAt = { enter: 0, shown: 0 });
    document.addEventListener('pointerover', () => (at.enter = performance.now()), { once: true, capture: true });
    const seen = new MutationObserver(() => {
      if (!document.querySelector('[role="tooltip"]:not([data-closed])')) return;
      at.shown = performance.now();
      seen.disconnect();
    });
    seen.observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  // One step, from the corner straight onto the element: the first pointerover is the element's.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(tooltip(page)).toBeVisible();
  return page.evaluate(() => {
    const { enter, shown } = (window as unknown as { tipAt: { enter: number; shown: number } }).tipAt;
    return shown - enter;
  });
}

/** Presses Tab until the element has focus. */
async function tabTo(page: Page, el: ReturnType<Page['locator']>) {
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    if (await el.evaluate((e) => e === document.activeElement)) return;
  }
  throw new Error('Tab never reached the element');
}

test('hover shows the label and its key chips after the toolbar delay, and names the tooltip', async ({ page }) => {
  await page.goto(`${B}/inbox`);
  const search = page.locator('.pm-sidebar button.pm-search');
  // The toolbar delay, 370ms: not at once, and not the rail's 1s.
  const ms = await rest(page, search);
  expect(ms).toBeGreaterThan(TOOLBAR);
  expect(ms).toBeLessThan(RAIL);
  await expectTooltip(page, 'Search', [MOD, 'K']);
  // While it shows, the button's aria-describedby names it.
  const id = await tooltip(page).getAttribute('id');
  await expect(search).toHaveAttribute('aria-describedby', id!);
  // Leaving hides it at once.
  await page.mouse.move(700, 600);
  await expect(tooltip(page)).toHaveCount(0, { timeout: 100 });
});

test('the sidebar rows wait the rail delay, and a row hint sits on its title', async ({ page }) => {
  await page.goto(`${B}/inbox`);
  // Activity's count, in words, after the rail delay, 1s.
  expect(await rest(page, page.locator('.pm-nav button', { hasText: 'Activity' }))).toBeGreaterThan(RAIL);
  await expectTooltip(page, '1 needs you');
  // A row's priority mark names itself (TASK-042): the rows' rail delay too.
  expect(await rest(page, page.locator('.pm-content .list-row', { hasText: 'SB-001' }).locator('.pm-priority-slot'))).toBeGreaterThan(RAIL);
  await expectTooltip(page, 'High priority');
  // Activity: what was said, on the row's title; who did it is the row's chip.
  await page.goto(`${B}/activity`);
  expect(await rest(page, page.locator('.pm-activity .list-row', { hasText: 'SB-001' }).locator('.pm-row-hint'))).toBeGreaterThan(RAIL);
  await expectTooltip(page, 'First note');
});

test('keyboard focus shows the tooltip at once', async ({ page }) => {
  await page.goto(`${B}/inbox`);
  await tabTo(page, page.locator('.pm-sidebar button.pm-search'));
  await expectTooltip(page, 'Search', [MOD, 'K']);
  // The live mark is a tab stop: its state in words, with the focus ring.
  await page.goto(`${B}/inbox`);
  await expect(page.locator('.pm-live[data-live="true"]')).toBeVisible();
  const live = page.locator('.pm-live');
  await tabTo(page, live);
  await expectTooltip(page, 'Live: changes appear as they happen');
  await expect(live).toHaveCSS('outline-style', 'solid');
  // A sidebar row: the Tooltip wraps NavRow itself (Bob 2.4), so focus on the row's button shows
  // the tooltip, and the button names the hint, so a screen reader reads it.
  const activity = page.locator('.pm-nav button', { hasText: 'Activity' });
  await tabTo(page, activity);
  await expectTooltip(page, '1 needs you');
  const described = await activity.getAttribute('aria-describedby');
  expect(described).toBeTruthy();
  await expect(page.locator(`[id="${described}"]`)).toHaveText('1 needs you');
  await expect(page.locator('.pm-nav button', { hasText: 'Inbox' })).not.toHaveAttribute('aria-describedby');
  // The top bar's read-only chip is a tab stop, so a keyboard reads its description.
  await tabTo(page, page.locator('.pm-readonly'));
  await expectTooltip(page, 'pm 1.x shows boards read-only until the write API (PLAN-001 Task 6). Use the pm CLI to change things.');
  // The project map's hinted column heads are tab stops; Resolved has no hint and is not.
  await page.goto(`${B}/project/SPRINT-001`);
  const head = (name: string) => page.locator('.pm-pcol-title', { hasText: name });
  await tabTo(page, head('Frontier'));
  await expectTooltip(page, 'Unblocked · unclaimed');
  await expect(head('Frontier')).toHaveCSS('outline-style', 'solid');
  await tabTo(page, head('Blocked'));
  await expectTooltip(page, 'Behind the fog');
  await expect(head('Resolved')).not.toHaveAttribute('tabindex');
});

test('"+ N more" projects is a button that names itself and opens search', async ({ page }) => {
  // Thirteen more open projects than the fixture's one: the sidebar shows twelve.
  await page.route('**/api/boards/e2e/sprints?derived=true', async (route) => {
    const sprints = await (await route.fetch()).json();
    const more = Array.from({ length: 13 }, (_, i) => ({ ...sprints[0], id: `SPRINT-${100 + i}`, name: `Extra ${i + 1}`, createdAt: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` }));
    await route.fulfill({ json: [...sprints, ...more] });
  });
  await page.goto(`${B}/inbox`);
  const more = page.locator('.pm-sidebar').getByRole('button', { name: '+ 2 more' });
  await expect(more).toBeVisible();
  expect(await rest(page, more)).toBeGreaterThan(RAIL);
  await expectTooltip(page, 'Search the others', [MOD, 'K']);
  await more.click();
  await expect(page.locator('.pm-qo-input')).toBeFocused();
});

test("a frontier card's claim shows how long ago it was claimed, on hover", async ({ page }) => {
  await page.route('**/api/boards/e2e/items?derived=true', async (route) => {
    const items = await (await route.fetch()).json();
    const at = new Date(Date.now() - 2 * 3600_000).toISOString();
    await route.fulfill({ json: items.map((i: { id: string }) => (i.id === 'SB-001' ? { ...i, assignee: 'claude', assignedAt: at } : i)) });
  });
  await page.goto(`${B}/project/SPRINT-001`);
  await page.locator('.pm-pcol .pm-claim', { hasText: 'claude' }).hover();
  await expectTooltip(page, 'Claimed 2h ago');
});

test('the detail panel: Close shows Esc, Start names its command, and both draw over the panel', async ({ page }) => {
  await page.goto(`${B}/inbox?open=SB-001`);
  const close = page.locator('.pm-slide').getByRole('button', { name: 'Close' });
  await close.hover();
  await expectTooltip(page, 'Close', ['Esc']);
  // The tooltip is the top layer at its own centre, not under the panel (z-40). It takes no
  // pointer, so the check lets it take one for the hit test.
  const box = (await tooltip(page).boundingBox())!;
  const top = await page.evaluate(([x, y]) => {
    const tip = document.querySelector<HTMLElement>('[role="tooltip"]:not([data-closed])')!;
    for (const el of [tip, tip.parentElement!]) el.style.pointerEvents = 'auto';
    return document.elementFromPoint(x, y)?.closest('[role="tooltip"]') != null;
  }, [box.x + box.width / 2, box.y + box.height / 2]);
  expect(top).toBe(true);
  await page.locator('.pm-slide').getByRole('button', { name: 'Start' }).hover();
  await expect(tooltip(page)).toContainText(/^Copy: \S/);
});

test('no element in the main views has a native title, except glossary terms in markdown', async ({ page }) => {
  const views = ['inbox', 'tickets', 'documents', 'plans', 'decisions', 'glossary', 'archive', 'activity', 'project/SPRINT-001', 'project/SPRINT-001?mode=board', 'inbox?open=SB-001', 'tickets?open=PLAN-001'];
  for (const v of views) {
    await page.goto(`${B}/${v}`);
    await expect(page.locator('.pm-content')).toBeVisible();
    await page.waitForLoadState('networkidle');
    const titled = await page.evaluate(() =>
      [...document.querySelectorAll('[title]')].filter((e) => !e.matches('.md-term')).map((e) => `${e.tagName.toLowerCase()}.${e.className}: ${e.getAttribute('title')}`),
    );
    expect(titled, v).toEqual([]);
  }
  // The kept one: a glossary term in a record body (written by the 0.x renderer).
  await page.goto(`${B}/inbox?open=SB-001`);
  await expect(page.locator('.pm-slide .md-term', { hasText: 'widget' })).toHaveAttribute('title', /./);
});
