import { expect, test, type Locator, type Page } from '@playwright/test';

// DD-039's layout in pm-board, on Bob 2.0's tokens: the frame and the inset panel, no rail, the
// kanban's columns, the floating detail panel and its motion, quick open, kind marks, done items
// and reduced motion. Values are read from the computed style, so a token that stops resolving
// (Bob 2.0 removed many) fails here too.
//
// ## Verified red-green: 2026-11-30 (Bob 2.0) — seven breaks at once fail all seven tests, each at
//   its own line: the panel without its right inset; the kanban back on minmax(240px, 1fr)
//   columns; the card's mark at 8px; done cards at full opacity; the detail panel closing with
//   slide-in (no animation starts: 'none'); quick open's selected row on bg-card-hover; and the
//   reduced-motion close rendering one closing frame.

const B = '/e2e';
/** The kanban card whose own id is this key (another card can name it as a blocker). */
const cardOf = (page: Page, id: string) => page.locator('.pm-card', { has: page.locator('.pm-card-id', { hasText: new RegExp(`^${id}$`) }) });
const css = (l: Locator, prop: string) => l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

test('the content sits on a panel inset 8px in the frame, with no divider and no rail', async ({ page }) => {
  await page.goto(`${B}/tickets`);
  const panel = page.locator('.pm-panel');
  await expect(panel).toBeVisible();
  await expect(page.locator('.pm-app')).toHaveCSS('background-color', 'rgb(15, 15, 18)');
  await expect(panel).toHaveCSS('background-color', 'rgb(24, 24, 26)');
  await expect(panel).toHaveCSS('border-radius', '12px');
  for (const side of ['top', 'right', 'bottom']) await expect(panel).toHaveCSS(`margin-${side}`, '8px');
  await expect(page.locator('.pm-sidebar')).toHaveCSS('border-right-width', '0px');
  await expect(page.locator('.pm-rail')).toHaveCount(0);
  await expect(page.locator('.pm-topbar')).toHaveCSS('height', '44px');
  // What the rail held is a view in the sidebar.
  await page.locator('.pm-nav').getByText('Activity').click();
  await expect(page).toHaveURL(/\/e2e\/activity$/);
  await expect(page.locator('.pm-needs')).toContainText('SB-002');
  await expect(page.locator('.pm-activity .list-row').first()).toBeVisible();
});

test('kanban columns are 272px with a 12px gap, and lists use the full panel width', async ({ page }) => {
  await page.goto(`${B}/tickets`);
  const column = page.locator('.pm-column').first();
  await expect(column).toBeVisible();
  expect((await column.boundingBox())!.width).toBe(272);
  await expect(page.locator('.pm-kanban')).toHaveCSS('column-gap', '12px');
  await page.goto(`${B}/inbox`);
  const content = page.locator('.pm-content');
  const row = page.locator('.pm-content .list-row').first();
  await expect(row).toBeVisible();
  const [c, r] = [(await content.boundingBox())!, (await row.boundingBox())!];
  expect(r.width).toBe(c.width - 32); // the content's 16px padding each side
});

test('a card shows its kind as a 7px mark, with a grey id, and hovers with a fill', async ({ page }) => {
  await page.goto(`${B}/tickets`);
  const card = cardOf(page, 'SB-002');
  const mark = card.locator('.pm-kind-mark');
  await expect(mark).toHaveAttribute('data-kind', 'grill');
  expect((await mark.boundingBox())!.width).toBe(7);
  await expect(card.locator('.pm-card-id')).toHaveCSS('color', 'rgb(144, 145, 147)');
  await expect(card).toHaveCSS('border-top-width', '0px');
  const shadow = await css(card, 'box-shadow');
  await card.hover();
  await expect(card).toHaveCSS('background-color', 'rgb(40, 41, 43)');
  expect(await css(card, 'box-shadow')).toBe(shadow);
  // High priority is grey; the blocked chip keeps its orange.
  const sb1 = cardOf(page, 'SB-001');
  await expect(sb1.getByText('high', { exact: true })).toHaveCSS('color', 'rgb(144, 145, 147)');
});

test('a done card is at 50% opacity, and full under the pointer', async ({ page }) => {
  await page.goto(`${B}/tickets`);
  const done = page.locator('.pm-column', { has: page.locator('.pm-column-title', { hasText: 'Done' }) }).locator('.pm-card').first();
  await expect(done).toHaveCSS('opacity', '0.5');
  await done.hover();
  await expect(done).toHaveCSS('opacity', '1');
  await page.goto(`${B}/project/SPRINT-001`);
  const resolved = page.locator('.pm-pcol', { has: page.locator('.pm-pcol-title', { hasText: 'Resolved' }) }).locator('.pm-card').first();
  await expect(resolved).toHaveCSS('opacity', '0.5');
});

test('the detail panel floats inset 8px, slides in over 180ms and out over 120ms', async ({ page }) => {
  await page.goto(`${B}/tickets?open=SB-002`);
  const panel = page.locator('.pm-slide');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveCSS('border-radius', '12px');
  await expect(panel).toHaveCSS('margin-right', '8px');
  await expect(panel).toHaveCSS('margin-top', '8px');
  await expect(panel).toHaveCSS('border-top-color', 'rgba(255, 255, 243, 0.08)');
  await expect(panel).toHaveCSS('animation-name', 'slide-in');
  await expect(panel).toHaveCSS('animation-duration', '0.18s');
  const mark = panel.locator('.pm-kind-mark');
  await expect(mark).toHaveAttribute('data-kind', 'grill');
  expect((await mark.boundingBox())!.width).toBe(8);
  await expect(panel.locator('.pm-detail-id')).toHaveCSS('color', 'rgb(144, 145, 147)');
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

test('quick open fades in from 98% scale, and the selected row takes the selected fill', async ({ page }) => {
  await page.goto(`${B}/tickets`);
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
  await page.goto(`${B}/tickets?open=SB-001`);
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
