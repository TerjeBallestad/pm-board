import { expect, test, type Page } from '@playwright/test';
import { expectTooltip, tooltip } from './tooltips';

// SB-038: Bob 2.3's Tooltip in place of native title text. A control with a key shows its label
// and one chip per key; the sidebar waits Bob's rail delay (1s), the top bar and the panel the
// toolbar delay (370ms); keyboard focus shows it at once; and no element in the main views keeps a
// native title, except the glossary terms that the 0.x markdown renderer writes as HTML.
//
// ## Verified red-green: 2026-12-04 — each break failed its test, at its own line. See the SB-038
//   comment on the board for the list.

const B = '/e2e';

/** Rests the pointer on the element and checks the tooltip is still shut `early` ms in. */
async function rest(page: Page, selector: ReturnType<Page['locator']>, early: number) {
  await page.mouse.move(1, 1);
  await selector.hover();
  await page.waitForTimeout(early);
  await expect(tooltip(page)).toHaveCount(0);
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
  // Not at 200ms: the toolbar delay is 370ms.
  await rest(page, search, 200);
  await expectTooltip(page, 'Search', ['⌘', 'K']);
  // While it shows, the button's aria-describedby names it.
  const id = await tooltip(page).getAttribute('id');
  await expect(search).toHaveAttribute('aria-describedby', id!);
  // Leaving hides it at once.
  await page.mouse.move(700, 600);
  await expect(tooltip(page)).toHaveCount(0, { timeout: 100 });
});

test('the sidebar rows wait the rail delay, and a row hint sits on its title', async ({ page }) => {
  await page.goto(`${B}/inbox`);
  // Activity's count, in words: not at 600ms, since the rail delay is 1s.
  await rest(page, page.locator('.pm-nav button', { hasText: 'Activity' }), 600);
  await expectTooltip(page, '1 needs you');
  // A row's kind, priority and blockers (SB-041), on its title text.
  await rest(page, page.locator('.pm-content .list-row', { hasText: 'SB-003' }).locator('.pm-row-hint'), 600);
  await expectTooltip(page, 'Task · Blocked by SB-002');
  // Activity: who did what, on the row's title.
  await page.goto(`${B}/activity`);
  await page.locator('.pm-activity .list-row', { hasText: 'SB-001' }).locator('.pm-row-hint').hover();
  await expectTooltip(page, 'claude commented · First note');
});

test('keyboard focus shows the tooltip at once', async ({ page }) => {
  await page.goto(`${B}/inbox`);
  await tabTo(page, page.locator('.pm-sidebar button.pm-search'));
  await expectTooltip(page, 'Search', ['⌘', 'K']);
  // A sidebar row: its focus reaches the tooltip on the row's wrapper.
  await tabTo(page, page.locator('.pm-nav button', { hasText: 'Activity' }));
  await expectTooltip(page, '1 needs you');
  // The top bar's read-only chip is a tab stop, so a keyboard reads its description.
  await tabTo(page, page.locator('.pm-readonly'));
  await expectTooltip(page, 'pm 1.x shows boards read-only until the write API (PLAN-001 Task 6). Use the pm CLI to change things.');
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
