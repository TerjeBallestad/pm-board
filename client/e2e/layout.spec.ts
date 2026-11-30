import { expect, test, type Locator, type Page } from '@playwright/test';

// DD-039's layout in pm-board, on Bob 2.0's tokens, with 2.1's selected state and IconButton
// (DD-041): the frame and the inset panel, no rail, the kanban's columns, the floating detail
// panel and its motion, quick open, kind marks, done items and reduced motion. Values are read
// from the computed style, so a token that stops resolving (Bob 2.0 removed many) fails here too.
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

test('the sidebar search hovers with a fill, and the Activity row says what its count is', async ({ page }) => {
  await page.goto(`${B}/tickets`);
  const search = page.locator('.pm-sidebar > button', { hasText: 'Search' });
  const rest = await css(search, 'background-color');
  await search.hover();
  await expect(search).not.toHaveCSS('background-color', rest);
  await expect(page.locator('.pm-nav').getByTitle('1 needs you')).toBeVisible();
});

test('the content sits on a panel inset 8px in the frame, with no divider and no rail', async ({ page }) => {
  await page.goto(`${B}/tickets`);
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
  // What the rail held is a view in the sidebar.
  await page.locator('.pm-nav').getByText('Activity').click();
  await expect(page).toHaveURL(/\/e2e\/activity$/);
  await expect(page.locator('.pm-needs')).toContainText('SB-002');
  // A row names the record, and its meta says who did what.
  const row = page.locator('.pm-activity .list-row', { hasText: 'SB-001' });
  await expect(row.locator('.list-row-title')).toHaveText('Wire the frontier');
  await expect(row.locator('.list-row-meta')).toHaveText('claude commented · First note');
  await expect(page.locator('.pm-topbar')).toContainText('1 needs you');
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
  await expect(card.getByText('Grill', { exact: true })).toBeVisible();
  const shadow = await css(card, 'box-shadow');
  await card.hover();
  await expect(card).toHaveCSS('background-color', 'rgb(40, 41, 43)');
  expect(await css(card, 'box-shadow')).toBe(shadow);
  // High priority is grey; the blocked chip keeps its orange.
  const sb1 = cardOf(page, 'SB-001');
  await expect(sb1.getByText('High', { exact: true })).toHaveCSS('color', 'rgb(144, 145, 147)');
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
  expect((await mark.boundingBox())!.width).toBe(8);
  await expect(panel.locator('.pm-detail-id')).toHaveCSS('color', 'rgb(144, 145, 147)');
  // DD-041: the close × is Bob's IconButton, a 28px ghost square named Close.
  const closeButton = panel.getByRole('button', { name: 'Close', exact: true });
  await expect(closeButton).toHaveClass(/\bicon-btn icon-btn-sm\b/);
  expect((await closeButton.boundingBox())!.width).toBe(28);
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

// DD-041: the record open in the detail panel shows as selected where it sits: Bob's 18% selection
// tint and aria-current, on the kanban, in a list and on the project map. The tint is a background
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
  await page.goto(`${B}/tickets?open=SB-002`);
  await expect(page.locator('.pm-slide')).toBeVisible();
  await expectOnlySelected(page, cardOf(page, 'SB-002'), 'SB-002');
  await expectNotSelected(cardOf(page, 'SB-001'));
  await page.keyboard.press('Escape');
  await expect(page.locator('.pm-slide')).toHaveCount(0);
  await expectNotSelected(cardOf(page, 'SB-002'));
});

test('the open record is selected in each list, and moves with the open key', async ({ page }) => {
  await page.goto(`${B}/inbox?open=SB-001`);
  await expectOnlySelected(page, rowOf(page, 'SB-001'), 'SB-001');
  await expectNotSelected(rowOf(page, 'SB-003'));
  await page.goto(`${B}/inbox?open=SB-003`);
  await expectOnlySelected(page, rowOf(page, 'SB-003'), 'SB-003');
  await expectNotSelected(rowOf(page, 'SB-001'));
  await page.goto(`${B}/documents?open=SDD-001`);
  await expectOnlySelected(page, rowOf(page, 'SDD-001'), 'SDD-001');
  await page.goto(`${B}/plans?open=PLAN-001`);
  await expectOnlySelected(page, rowOf(page, 'PLAN-001'), 'PLAN-001');
  // Decision rows are built by hand, with Bob's list-row-selected class.
  await page.goto(`${B}/decisions?open=DD-001`);
  await expectOnlySelected(page, page.locator('.pm-content button', { hasText: 'DD-001' }), 'DD-001');
  await page.goto(`${B}/glossary?open=TERM-001`);
  await expectOnlySelected(page, page.locator('.pm-content .card', { hasText: 'TERM-001' }), 'TERM-001');
});

test('Activity selects one row for the open record: its newest event', async ({ page }) => {
  // PLAN-001 has two events, the progress notes on its two tasks.
  await page.goto(`${B}/activity?open=PLAN-001`);
  const rows = page.locator('.pm-activity .list-row', { hasText: 'PLAN-001' });
  await expect(rows).toHaveCount(2);
  await expectOnlySelected(page, rows.first(), 'PLAN-001');
  await expectNotSelected(rows.nth(1));
  // A record with a needs-you row: that row is the one.
  await page.goto(`${B}/activity?open=SB-002`);
  await expectOnlySelected(page, page.locator('.pm-needs .list-row', { hasText: 'SB-002' }), 'SB-002');
});

test('the open record is selected on the project map: its card, or its button in the strips', async ({ page }) => {
  await page.goto(`${B}/project/SPRINT-001?open=SB-001`);
  const frontier = page.locator('.pm-pcol', { has: page.locator('.pm-pcol-title', { hasText: 'Frontier' }) });
  const card = (id: string) => frontier.locator('.pm-card', { has: page.locator('.pm-card-id', { hasText: new RegExp(`^${id}$`) }) });
  await expectOnlySelected(page, card('SB-001'), 'SB-001');
  await expectNotSelected(card('SB-002'));
  // The strip buttons are built by hand, with Bob's card-selected class.
  await page.goto(`${B}/project/SPRINT-001?open=SDD-001`);
  await expectOnlySelected(page, page.locator('.pm-exec-strip button', { hasText: 'SDD-001' }), 'SDD-001');
  await page.goto(`${B}/project/SPRINT-001?open=PLAN-001`);
  await expectOnlySelected(page, page.locator('.pm-exec-strip button', { hasText: 'PLAN-001' }), 'PLAN-001');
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
  for (const path of ['/', `${B}/tickets`, `${B}/inbox`, `${B}/activity`, `${B}/glossary`, `${B}/project/SPRINT-001`, `${B}/tickets?open=SB-001`, `${B}/tickets?open=SPRINT-001`, `${B}/plans?open=PLAN-001`]) {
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
  await page.goto(`${B}/inbox`);
  await expect(page.locator('.pm-content .list-row', { hasText: 'SB-001' }).locator('.list-row-meta')).toContainText('Task');
  await expect(page.locator('.pm-content .list-row', { hasText: 'SB-001' }).locator('.list-row-meta')).toContainText('High');
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.pm-qo-input').fill('SB-002');
  await expect(page.locator('.pm-qo-row').first()).toContainText('Grill');
  await page.goto(`${B}/tickets?open=SB-001`);
  await expect(page.locator('.pm-slide .chip').first()).toHaveText('Task');
});
