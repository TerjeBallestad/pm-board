import { expect, type Page } from '@playwright/test';

/** The command key as Bob's Kbd shows it: ⌘ on a Mac, Ctrl on Linux (CI) and Windows (Bob 2.4). */
export const MOD = process.platform === 'darwin' ? '⌘' : 'Ctrl';

/** The one Bob Tooltip that shows (SB-038). */
export const tooltip = (page: Page) => page.locator('[role="tooltip"]:not([data-closed])');

/** The tooltip shows this label, then " · " and one Kbd chip per key, or no chips with no keys. */
export async function expectTooltip(page: Page, label: string, keys: string[] = []) {
  const tip = tooltip(page);
  await expect(tip).toBeVisible();
  await expect(tip.locator('> span').first()).toHaveText(label);
  await expect(tip.locator('.kbd-md')).toHaveText(keys);
  if (keys.length) await expect(tip).toContainText('·');
}
