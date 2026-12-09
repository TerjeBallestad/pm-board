import { expect, test, type Locator, type Page } from '@playwright/test';

// TASK-042 (DD-043): glanceable list rows, as Linear's. A row shows its priority mark, its id, its
// status shape and its title, then a chip for each piece of data it has (label, tasks, blocker,
// linked tickets, project, claim, who did what), then its age. A row with no data has no chips.
// The chips stay on one line: on a narrow list the lower ones go, and the row keeps its 44px.
//
// ## Verified red-green: 2026-12-04 (TASK-042). Seven breaks at once failed seven tests, each at
//   its own line: high priority as two bars (inbox), urgent in the grey (urgent), a claim chip for
//   an expired claim (dashboard's live claim), the actor chip as the verb (Activity), plans with no
//   tasks chip (documents and plans), no 760px container rule (narrow), and the id slot with no
//   min-width (layout's ids in line, at its new shapes check). Alone, an empty chip row on a row
//   with no data failed the inbox test.
// ## Verified red-green: 2026-12-04 (round 2, groups). Critical not urgent, and empty groups shown,
//   failed the groups test and the plain-fixture test, each at its headers line. Oldest first
//   inside a group failed both at their order line. A fold that does not fold failed the groups
//   test at aria-expanded. No plan link from a task's text failed it at its headers line.
// ## Verified red-green: 2026-12-04 (review). Four breaks at once failed four tests at their own
//   lines: a plan link by substring (edge data, headers), the urgent header's mark named (groups,
//   button name), "Resolved" named twice (Activity), the ring's arc drawn at 0 (empty ring). Then
//   one at a time in edge data: raw blockedBy (blocked line), a stray priority left unnamed
//   (aria-label line), `in` for the kind colour (dot line), any [..] as a label ("[ ]" line).

const B = '/e2e';
const groups = (page: Page) => page.locator('.pm-content .pm-group');
const groupRows = (page: Page, name: string) => page.locator('.pm-group-section', { has: page.locator(`.pm-group[data-group="${name}"]`) }).locator('.list-row');
const ids = (rows: Locator) => rows.locator('.pm-row-key').allTextContents();
const MUTED = 'rgb(144, 145, 147)';
const DANGER_SOFT = 'rgb(212, 127, 130)'; // red 11: urgent keeps its colour (DD-039)
const ORANGE = 'rgb(240, 136, 62)';

const rowOf = (page: Page, id: string) => page.locator('.pm-content .list-row', { has: page.locator('.pm-row-key', { hasText: new RegExp(`^${id}$`) }) });
const chip = (row: Locator, kind: string) => row.locator(`.pm-row-chip[data-chip="${kind}"]`);
/** What a tasks chip shows ("1/2"); a screen reader reads the words instead. */
const shown = (c: Locator) => c.locator('.pm-chip-text > [aria-hidden]');
/** The kinds of chip on the row, in order. */
async function chipKinds(row: Locator) {
  // evaluateAll does not wait: wait for the row, which renders with its chips.
  await row.waitFor();
  return row.locator('.pm-row-chip').evaluateAll((els) => els.map((e) => e.getAttribute('data-chip')));
}

/** Serves the fixture's items with these changes, and these items added. */
async function withItems(page: Page, change: Record<string, object>, add: object[] = []) {
  await page.route('**/api/boards/e2e/items', async (route) => {
    const items = await (await route.fetch()).json();
    await route.fulfill({ json: [...items.map((i: { id: string }) => ({ ...i, ...(change[i.id] ?? {}) })), ...add] });
  });
}

test('inbox: the priority mark, the label, blocker and project chips, and none on a row with no data', async ({ page }) => {
  // SB-050: an inbox issue with no prefix, priority, blocker, project or claim.
  await withItems(page, {}, [{ id: 'SB-050', type: 'issue', stage: 'inbox', title: 'A bare issue', blockedBy: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }]);
  await page.goto(`${B}/inbox`);
  // SB-001: high priority, three bars in the grey; the [task] prefix is the label, off the title.
  const sb1 = rowOf(page, 'SB-001');
  const prio = sb1.locator('.list-row-status svg.pm-priority');
  await expect(prio).toHaveAttribute('data-priority', 'high');
  await expect(prio).toHaveAttribute('aria-label', 'High priority');
  await expect(prio.locator('rect[data-on]')).toHaveCount(3);
  await expect(prio).toHaveCSS('color', MUTED);
  await expect(sb1.locator('.list-row-title')).toHaveText('Wire the frontier');
  expect(await chipKinds(sb1)).toEqual(['label', 'project', 'comments']);
  await expect(chip(sb1, 'label')).toHaveText('Task');
  await expect(chip(sb1, 'comments')).toHaveText('1');
  await expect(chip(sb1, 'comments').getByRole('img', { name: 'Comments' })).toHaveCount(1);
  // The dot takes the kind's colour from its class (SB-025, DD-037), never an inline style.
  await expect(chip(sb1, 'label').locator('.pm-chip-dot')).toHaveCSS('background-color', 'rgb(96, 187, 131)'); // --color-kind-task
  await expect(chip(sb1, 'label').locator('.pm-chip-dot')).toHaveClass(/(^| )bg-kind-task( |$)/);
  await expect(chip(sb1, 'label').locator('.pm-chip-dot')).not.toHaveAttribute('style');
  await expect(chip(sb1, 'project')).toHaveText('Widget project');
  await expect(chip(sb1, 'project').locator('svg.lucide-box')).toHaveCount(1);
  // SB-003: no priority (three bars in the fill grey, as Linear's grey mark), blocked by SB-002.
  const sb3 = rowOf(page, 'SB-003');
  await expect(sb3.locator('.pm-priority-none')).toHaveCount(1);
  expect((await sb3.locator('.pm-priority-none').boundingBox())!.width).toBe(14);
  expect(await chipKinds(sb3)).toEqual(['label', 'blocked', 'project']);
  await expect(chip(sb3, 'blocked')).toHaveText('SB-002');
  await expect(chip(sb3, 'blocked')).toHaveCSS('color', ORANGE);
  // The chip is an outlined pill on one line, before the age.
  await expect(chip(sb3, 'blocked')).toHaveCSS('border-radius', '9999px');
  await expect(chip(sb3, 'blocked')).toHaveCSS('white-space', 'nowrap');
  // SB-050: no chips at all, and no empty meta: the age keeps the right edge.
  const bare = rowOf(page, 'SB-050');
  await expect(bare.locator('.list-row-meta')).toHaveCount(0);
  await expect(bare.locator('.pm-row-chip')).toHaveCount(0);
  // A row with no data is still a whole row: its no-priority mark, id, status, title and age.
  await expect(bare.locator('.pm-priority-none rect')).toHaveCount(3);
  const [rb, ab] = [(await bare.boundingBox())!, (await bare.locator('.list-row-age').boundingBox())!];
  expect(Math.round(rb.x + rb.width - (ab.x + ab.width))).toBe(12);
});

test('urgent is a filled mark in its colour; a live claim is a chip; an unknown priority is none', async ({ page }) => {
  const now = new Date(Date.now() - 3600_000).toISOString();
  await withItems(page, { 'SB-001': { priority: 'critical', assignee: 'claude', assignedAt: now }, 'SB-003': { priority: 'polish' } });
  await page.goto(`${B}/inbox`);
  const sb1 = rowOf(page, 'SB-001');
  const prio = sb1.locator('svg.pm-priority');
  await expect(prio).toHaveAttribute('data-priority', 'urgent');
  await expect(prio).toHaveAttribute('aria-label', 'Urgent');
  await expect(prio).toHaveCSS('color', DANGER_SOFT);
  expect(await chipKinds(sb1)).toEqual(['label', 'project', 'comments', 'claim']);
  await expect(chip(sb1, 'claim')).toHaveText('claude');
  await expect(rowOf(page, 'SB-003').locator('.pm-priority-none')).toHaveCount(1);
});

test('documents: linked tickets and project; plans: tasks done with a ring, and project', async ({ page }) => {
  await page.goto(`${B}/documents`);
  const map = rowOf(page, 'SDD-001');
  expect(await chipKinds(map)).toEqual(['linked', 'project']);
  await expect(chip(map, 'linked')).toHaveText('2');
  await expect(chip(map, 'linked').getByRole('img', { name: 'Linked tickets' })).toHaveCount(1);
  await page.goto(`${B}/plans`);
  const plan = rowOf(page, 'PLAN-001');
  expect(await chipKinds(plan)).toEqual(['tasks', 'project']);
  await expect(shown(chip(plan, 'tasks'))).toHaveText('1/2');
  await expect(chip(plan, 'tasks').locator('svg.pm-chip-ring')).toHaveCount(1);
  await expect(chip(plan, 'tasks').locator('.sr-only')).toHaveText('1 of 2 tasks done');
  // A plan has no priority: the empty slot keeps the ids in line.
  await expect(plan.locator('.pm-priority-none')).toHaveCount(1);
});

test('Activity: who did what is a chip; needs you shows why, the record chips and an age', async ({ page }) => {
  await page.goto(`${B}/activity`);
  const need = page.locator('.pm-needs .list-row', { hasText: 'SB-002' });
  expect(await chipKinds(need)).toEqual(['reason', 'label', 'project']);
  await expect(chip(need, 'reason')).toHaveText('Grill session');
  await expect(chip(need, 'label')).toHaveText('Grill');
  await expect(need.locator('.list-row-age')).toHaveText(/\S/);
  const sb1 = page.locator('.pm-activity .list-row', { hasText: 'SB-001' });
  expect(await chipKinds(sb1)).toEqual(['actor', 'label', 'project', 'comments']);
  await expect(chip(sb1, 'actor')).toHaveText('claude');
  await expect(chip(sb1, 'actor').getByRole('img', { name: 'Commented' })).toHaveCount(1);
  const sb4 = page.locator('.pm-activity .list-row', { hasText: 'SB-004' });
  await expect(chip(sb4, 'actor')).toHaveText('Resolved');
  // The word names it; the check is not a second "Resolved" for a screen reader.
  await expect(chip(sb4, 'actor').getByRole('img')).toHaveCount(0);
  // A done record has no blocker chip, and the plan its tasks.
  await expect(shown(chip(page.locator('.pm-activity .list-row', { hasText: 'PLAN-001' }), 'tasks'))).toHaveText('1/2');
});

test('Activity dates a resolved ticket by when it was done, not by a later patch', async ({ page }) => {
  // SB-004 was done in October and patched today; SB-063 was done in November.
  await withItems(page, { 'SB-004': { doneAt: '2026-10-05T12:00:00.000Z', updatedAt: '2099-01-01T00:00:00.000Z' } }, [
    { id: 'SB-063', type: 'issue', stage: 'done', title: 'Done in November', blockedBy: [], createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z', doneAt: '2026-11-20T00:00:00.000Z' },
  ]);
  await page.goto(`${B}/activity`);
  const resolved = page.locator('.pm-activity .list-row', { has: page.locator('.pm-row-chip[data-chip="actor"]', { hasText: 'Resolved' }) });
  await expect(resolved).toHaveCount(2);
  expect(await ids(resolved)).toEqual(['SB-063', 'SB-004']);
});

test('the project map cards and the kanban show the priority mark', async ({ page }) => {
  await page.goto(`${B}/project/SPRINT-001`);
  const frontier = page.locator('.pm-pcol', { has: page.locator('.pm-pcol-title', { hasText: 'Frontier' }) });
  await expect(frontier.locator('.pm-card', { hasText: 'SB-001' }).locator('svg.pm-priority')).toHaveAttribute('data-priority', 'high');
  await page.goto(`${B}/tickets`);
  await expect(page.locator('.pm-card', { hasText: 'Wire the frontier' }).locator('svg.pm-priority')).toHaveAttribute('data-priority', 'high');
  // No priority, no mark on a card.
  await expect(page.locator('.pm-card', { hasText: 'Blocked work' }).locator('.pm-priority, .pm-priority-none')).toHaveCount(0);
});

test('on a narrow list the project chips go first, then labels; rows stay 44px on one line', async ({ page }) => {
  const long = 'A very long project name that goes on and on past any chip';
  await page.route('**/api/boards/e2e/sprints', async (route) => {
    const sprints = await (await route.fetch()).json();
    await route.fulfill({ json: sprints.map((s: object) => ({ ...s, name: long })) });
  });
  await page.goto(`${B}/inbox`);
  const sb3 = rowOf(page, 'SB-003');
  // Wide: every chip, and the long name truncates inside its 180px pill.
  await expect(chip(sb3, 'project')).toBeVisible();
  expect((await chip(sb3, 'project').boundingBox())!.width).toBeLessThanOrEqual(180);
  const text = chip(sb3, 'project').locator('.pm-chip-text');
  expect(await text.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // 760px of list or less: the project goes.
  await page.setViewportSize({ width: 960, height: 800 });
  await expect(chip(sb3, 'project')).toBeHidden();
  await expect(chip(sb3, 'label')).toBeVisible();
  await expect(chip(sb3, 'blocked')).toBeVisible();
  // 560px or less: the label goes too; the blocker stays.
  await page.setViewportSize({ width: 760, height: 800 });
  await expect(chip(sb3, 'label')).toBeHidden();
  await expect(chip(sb3, 'blocked')).toBeVisible();
  for (const row of await page.locator('.pm-content .list-row').all()) expect((await row.boundingBox())!.height).toBe(44);
});

test("the inbox groups by DD-043's states, as Linear does: a band with a count, empty groups gone, newest first", async ({ page }) => {
  // Urgent: SB-001 at critical. Active: SB-003, named by PLAN-001's open task. Exploring: SB-051's
  // [probe] prefix. Backlog: SB-050 and SB-052, with SB-052 the newer.
  const item = (id: string, title: string, createdAt: string) => ({ id, type: 'issue', stage: 'inbox', title, blockedBy: [], createdAt, updatedAt: createdAt });
  await withItems(page, { 'SB-001': { priority: 'critical' } }, [
    item('SB-050', 'An older bare issue', '2026-01-01T00:00:00.000Z'),
    item('SB-051', '[probe] Does it feel right', '2026-01-02T00:00:00.000Z'),
    item('SB-052', 'A newer bare issue', '2026-02-01T00:00:00.000Z'),
  ]);
  await page.route('**/api/boards/e2e/plans', async (route) => {
    const plans = await (await route.fetch()).json();
    await route.fulfill({ json: plans.map((p: { tasks: { status: string; title: string }[] }) => ({ ...p, tasks: p.tasks.map((t) => (t.status === 'done' ? t : { ...t, title: `${t.title}, for SB-003` })) })) });
  });
  await page.goto(`${B}/inbox`);
  await expect(groups(page)).toHaveText(['Urgent1', 'Active1', 'Exploring1', 'Backlog2']);
  expect(await ids(groupRows(page, 'Urgent'))).toEqual(['SB-001']);
  expect(await ids(groupRows(page, 'Active'))).toEqual(['SB-003']);
  expect(await ids(groupRows(page, 'Exploring'))).toEqual(['SB-051']);
  expect(await ids(groupRows(page, 'Backlog'))).toEqual(['SB-052', 'SB-050']);
  // The active row names its plan.
  await expect(chip(groupRows(page, 'Active').first(), 'plan')).toHaveText('PLAN-001');
  // The band: 36px, the panel's hover fill, a grey count.
  const band = page.locator('.pm-group[data-group="Urgent"]');
  expect((await band.boundingBox())!.height).toBe(36);
  await expect(band).toHaveCSS('background-color', 'rgb(32, 33, 35)');
  await expect(band.locator('.pm-group-count')).toHaveCSS('color', MUTED);
  // A header is a button named once: its mark does not repeat the name ("Urgent Urgent 1").
  for (const [name, n] of [['Urgent', 1], ['Active', 1], ['Exploring', 1], ['Backlog', 2]] as const) {
    await expect(page.getByRole('button', { name: `${name} ${n}`, exact: true })).toHaveAttribute('aria-expanded', 'true');
  }
  // The keyboard folds it too.
  await page.getByRole('button', { name: 'Exploring 1', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(groupRows(page, 'Exploring')).toHaveCount(0);
  await page.keyboard.press('Space');
  await expect(groupRows(page, 'Exploring')).toHaveCount(1);
  // The header folds its group, and says so.
  await page.locator('.pm-group[data-group="Backlog"]').click();
  await expect(page.locator('.pm-group[data-group="Backlog"]')).toHaveAttribute('aria-expanded', 'false');
  await expect(groupRows(page, 'Backlog')).toHaveCount(0);
  await page.locator('.pm-group[data-group="Backlog"]').click();
  await expect(groupRows(page, 'Backlog')).toHaveCount(2);
});

test('after the DD-043 migration, labels and the exploring flag do what the title prefixes did', async ({ page }) => {
  // SB-060: a grill label, no prefix. SB-061 (newer): the exploring flag only. SB-062: a research label.
  const item = (id: string, title: string, extra: object) => ({ id, type: 'issue', stage: 'inbox', title, blockedBy: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra });
  await withItems(page, {}, [
    item('SB-060', 'Should a frozen week show its chip', { labels: ['grill'] }),
    item('SB-061', 'How the door feels', { exploring: true, createdAt: '2026-01-02T00:00:00.000Z' }),
    item('SB-062', 'Measure the sync cost', { labels: ['research', 'perf'] }),
  ]);
  await page.goto(`${B}/inbox`);
  await expect(groups(page)).toHaveText(['Exploring2', 'Backlog3']);
  expect(await ids(groupRows(page, 'Exploring'))).toEqual(['SB-061', 'SB-060']);
  await expect(chip(rowOf(page, 'SB-060'), 'label')).toHaveText('Grill');
  await expect(chip(rowOf(page, 'SB-062'), 'label')).toHaveText('Research');
  await expect(chip(rowOf(page, 'SB-061'), 'label')).toHaveCount(0);
});

test('with the plain fixture the inbox shows only its groups that have rows', async ({ page }) => {
  // SB-001 and SB-003: no critical priority, no open task names them, no grill or probe prefix.
  await page.goto(`${B}/inbox`);
  await expect(groups(page)).toHaveText(['Backlog2']);
  expect(await ids(groupRows(page, 'Backlog'))).toEqual(['SB-003', 'SB-001']);
});

test('edge data: whole keys link plans, done blockers do not block, a stray priority keeps its name', async ({ page }) => {
  // SB-12 and SB-123: an open task names SB-123 only. A key inside a longer key is not a link.
  // SB-003 waits on SB-002 (done) and SB-050 and SB-051 (open): the chip names the first open one, +1.
  const item = (id: string, title: string, extra: object = {}) => ({ id, type: 'issue', stage: 'inbox', title, blockedBy: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra });
  await withItems(page, { 'SB-002': { stage: 'done' }, 'SB-003': { blockedBy: ['SB-002', 'SB-050', 'SB-051'] }, 'SB-001': { priority: 'polish', title: '[constructor] Odd prefix' } }, [
    item('SB-12', 'Short key'),
    item('SB-123', 'Long key'),
    item('SB-050', '[ ] Not a label'),
    item('SB-051', '[bug]'),
  ]);
  await page.route('**/api/boards/e2e/plans', async (route) => {
    const plans = await (await route.fetch()).json();
    await route.fulfill({ json: plans.map((p: { tasks: { status: string; title: string }[] }) => ({ ...p, tasks: p.tasks.map((t) => (t.status === 'done' ? t : { ...t, title: `${t.title}, for SB-123` })) })) });
  });
  await page.goto(`${B}/inbox`);
  await expect(groups(page)).toHaveText(['Active1', 'Backlog5']);
  expect(await ids(groupRows(page, 'Active'))).toEqual(['SB-123']);
  expect(await ids(groupRows(page, 'Backlog'))).toContain('SB-12');
  await expect(chip(rowOf(page, 'SB-12'), 'plan')).toHaveCount(0);
  // Done blockers drop out; the open ones show as the first and a count.
  await expect(chip(rowOf(page, 'SB-003'), 'blocked')).toHaveText('SB-050 +1');
  // A stray priority word draws as no priority, and names itself to a screen reader.
  await expect(rowOf(page, 'SB-001').locator('.pm-priority-none')).toHaveAttribute('aria-label', 'Polish priority');
  await expect(rowOf(page, 'SB-12').locator('.pm-priority-none')).toHaveAttribute('aria-hidden', 'true');
  // A prefix that is an Object key is a grey label, not a broken dot.
  // Its dot reads the --text-muted token through classes (SB-025), so on a selected row, where
  // Bob's list-row-selected makes --text-muted the secondary grey, the dot brightens with it.
  const greyDot = chip(rowOf(page, 'SB-001'), 'label').locator('.pm-chip-dot');
  await expect(greyDot).toHaveCSS('background-color', MUTED);
  await expect(greyDot).toHaveClass(/(^| )bg-current( |$)/);
  await expect(greyDot).toHaveClass(/(^| )text-muted( |$)/);
  await expect(greyDot).not.toHaveAttribute('style');
  // "[ ]" holds no word, and "[bug]" alone leaves no title: neither is a label.
  await expect(rowOf(page, 'SB-050').locator('.list-row-title')).toHaveText('[ ] Not a label');
  await expect(rowOf(page, 'SB-051').locator('.list-row-title')).toHaveText('[bug]');
  await expect(chip(rowOf(page, 'SB-050'), 'label')).toHaveCount(0);
  await expect(chip(rowOf(page, 'SB-051'), 'label')).toHaveCount(0);
  // Ids of different lengths: the status shapes still line up.
  const xs = await Promise.all(['SB-12', 'SB-123', 'SB-003'].map(async (id) => (await rowOf(page, id).locator('.pm-row-idstatus svg.status-shape').boundingBox())!.x));
  expect(new Set(xs.map(Math.round)).size).toBe(1);
  // The grey dot on the selected row (see above).
  await rowOf(page, 'SB-001').click();
  await expect(rowOf(page, 'SB-001')).toHaveClass(/list-row-selected/);
  await expect(greyDot).toHaveCSS('background-color', 'rgb(158, 159, 162)'); // --text-secondary, gray 9
});

test('a plan with no task done draws an empty ring, not a dot', async ({ page }) => {
  await page.route('**/api/boards/e2e/plans', async (route) => {
    const plans = await (await route.fetch()).json();
    await route.fulfill({ json: plans.map((p: { tasks: object[] }) => ({ ...p, tasks: p.tasks.map((t) => ({ ...t, status: 'pending' })) })) });
  });
  await page.goto(`${B}/plans`);
  const tasks = chip(rowOf(page, 'PLAN-001'), 'tasks');
  await expect(shown(tasks)).toHaveText('0/2');
  await expect(tasks.locator('svg.pm-chip-ring circle')).toHaveCount(1);
  await expect(tasks.locator('.pm-chip-ring-arc')).toHaveCount(0);
});
