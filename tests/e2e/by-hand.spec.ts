// Commit, pull and push by hand on GitHub with a token alone. The other end is a real git repository.
import { expect, test, type Page } from '@playwright/test';
import { GitHubRepo } from '../helpers/github-git';
import { add, connect, fits, go, noAxeViolations, openDemo, rows, serve, source } from './helpers';

const MAIN = 'include b.journal\n\n2026-12-01 Opening\n    assets:checking   $1000\n    equity:opening\n\n2026-12-02 Shared rent\n    expenses:rent   $500\n    assets:checking\n';
const COFFEE = '2026-12-03 Coffee\n    expenses:coffee   $3\n    assets:checking\n';
const PARTNER = '\n2026-12-10 PARTNER groceries\n    expenses:food   $80\n    assets:checking\n';

// WebKit's requests can't be answered by the test while a service worker runs: they would reach the real GitHub.
test.use({ serviceWorkers: 'block' });

let repo: GitHubRepo;
test.afterEach(() => repo?.close());

const mine = (page: Page, desc: string) => add(page, { desc, to: 'expenses:coffee', amount: '4', from: 'assets:checking', file: 'main.journal' });
const sync = (page: Page) => page.locator('main');
/** The way there, from any page: the icon on a phone, the list of pages on a wide screen. */
const way = (page: Page) => page.getByRole('link', { name: /^Sync/ }).locator('visible=true');
const button = (page: Page, name: string) => sync(page).getByRole('button', { name, exact: true });
async function commit(page: Page, message: string) {
  await go(page, 'sync');
  await sync(page).getByLabel('Commit message').fill(message);
  await button(page, 'Commit').click();
  await expect(sync(page)).toContainText('No uncommitted changes.');
}
async function push(page: Page) {
  await sync(page).getByRole('button', { name: /^Push/ }).click();
  await expect(page.getByText('Pushed to GitHub')).toBeVisible();
  await expect(sync(page)).toContainText('Nothing to pull or push');
}

test('commit, push and pull, together with someone else', async ({ page }) => {
  repo = new GitHubRepo({ 'main.journal': MAIN, 'b.journal': COFFEE, 'README.md': '# ours\n' });
  const elsewhere: string[] = [];
  page.on('request', (r) => !/^(http:\/\/localhost|http:\/\/127|https:\/\/api\.github\.com|data:|blob:)/.test(r.url()) && elsewhere.push(r.url()));
  await connect(page, repo, true);
  await expect(page.getByText('Connected “finances” (2 files)')).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
  // Connecting changes nothing there.
  expect(repo.log()).toEqual(['Start']);

  await mine(page, 'MINE one');
  await expect(way(page)).toHaveAccessibleName(/1 to commit/);
  await way(page).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sync' })).toBeVisible();
  await commit(page, 'Coffee with Sam');
  await expect(sync(page)).toContainText('1 commit to push.');
  await expect(way(page)).toHaveAccessibleName(/1 to push/);
  expect(repo.log()).toEqual(['Start']);
  await push(page);
  expect(repo.log('%s|%an')).toEqual(['Coffee with Sam|Sam Example', 'Start|Partner']);
  expect(repo.text('main.journal')).toContain('MINE one');
  expect(repo.text('README.md')).toBe('# ours\n');

  // Both sides move on; the partner's change is in another place.
  repo.commit({ 'b.journal': COFFEE + PARTNER }, 'Groceries');
  await mine(page, 'MINE two');
  await commit(page, 'More coffee');
  await button(page, 'Push 1').click();
  await expect(sync(page)).toContainText('GitHub has newer commits. Pull first, then push.');
  await expect(sync(page)).toContainText('1 commit to pull, 1 commit to push.');
  await button(page, 'Pull 1').click();
  await expect(sync(page)).toContainText('2 commits to push.');
  await push(page);
  expect(repo.log('%s')).toHaveLength(5);
  expect(repo.git(['log', '--merges', '--format=%s', 'main']).trim()).toBe('Merge origin/main');
  await go(page, 'transactions');
  await expect(rows(page).filter({ hasText: 'PARTNER groceries' })).toHaveCount(1);
  expect(await source(page, 'main.journal')).toContain('MINE two');
  expect(elsewhere).toEqual([]);

  // It is all still there after a restart.
  await page.reload();
  await go(page, 'sync');
  await expect(sync(page)).toContainText('No uncommitted changes.', { timeout: 30_000 });
  await expect(sync(page)).toContainText('Nothing to pull or push');
});

test('what changed: before committing, before pushing and before pulling', async ({ page }) => {
  repo = new GitHubRepo({ 'main.journal': MAIN, 'b.journal': COFFEE });
  await connect(page, repo, true);
  await expect(rows(page)).toHaveCount(3);
  await mine(page, 'MINE one');
  await way(page).click();
  const file = (name: string | RegExp) => sync(page).getByRole('button', { name });
  /** The lines shown, each with its sign. */
  const lines = async () => (await sync(page).locator('.l').all()).length && (await sync(page).locator('.l').evaluateAll((ls) => ls.map((l) => l.querySelector('.sign')!.textContent!.trim() + l.querySelector('.tx')!.textContent!.replace(/ {2,}/g, ' '))));

  // Closed at first: how much changed, and where.
  const main = file(/^main\.journal/);
  await expect(main).toHaveAccessibleName('main.journal +3 lines');
  await expect(main).toHaveAttribute('aria-expanded', 'false');
  expect(await lines()).toBe(0);
  await main.click();
  const added = [expect.stringMatching(/^\+\S+ MINE one$/), expect.stringMatching(/^\+ expenses:coffee \$?4/), expect.stringMatching(/^\+ assets:checking/)];
  await expect.poll(lines).toEqual(added);
  await noAxeViolations(page);
  await fits(page, 'Sync');
  await commit(page, 'Coffee\n');

  // Committed, not pushed. Someone who always wants to see them says so once.
  const push = page.getByRole('heading', { name: 'To push' });
  await push.getByRole('button', { name: 'Show changes' }).click();
  await expect.poll(lines).toEqual(added);

  // New on GitHub: looked at without touching anything here.
  repo.commit({ 'main.journal': MAIN.replace('$500', '$520'), 'b.journal': COFFEE + PARTNER }, 'Rent and groceries');
  await button(page, 'Refresh').click();
  await button(page, 'See what is new').click();
  await expect(sync(page)).toContainText('Rent and groceries');
  await expect(sync(page)).toContainText(/Partner, /);
  await expect.poll(lines).toEqual([
    '+2026-12-10 PARTNER groceries', '+ expenses:food $80', '+ assets:checking',
    '2026-12-02 Shared rent', '− expenses:rent $500', '+ expenses:rent $520', 'assets:checking',
    ...added,
  ].map((l) => (typeof l === 'string' && !/^[+−]/.test(l) ? expect.stringMatching(new RegExp(`^ ?${l}$`)) : l)));
  await expect(sync(page).locator('ins b')).toHaveText('$520');
  // Nothing newer there: it stays open.
  await button(page, 'Refresh').click();
  await expect(button(page, 'Refresh')).toBeEnabled();
  await expect(sync(page)).toContainText('Rent and groceries');
  // Hiding amounts hides them here too, and leaves the rest readable.
  await page.getByRole('button', { name: 'Hide amounts' }).click();
  await expect(sync(page).locator('.tx', { hasText: '$520' })).toHaveCSS('filter', /blur/);
  await expect(sync(page).locator('.tx', { hasText: 'PARTNER groceries' })).toHaveCSS('filter', 'none');
  await page.getByRole('button', { name: 'Show amounts' }).click();
  await noAxeViolations(page);
  await fits(page, 'Sync');
  expect(await source(page, 'main.journal')).toContain('$500');

  // The choice is kept.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await go(page, 'sync');
  await expect.poll(lines, { timeout: 30_000 }).toEqual(added);
  await page.getByRole('heading', { name: 'To push' }).getByRole('button', { name: 'Hide changes' }).click();
  expect(await lines()).toBe(0);
});

test('the icon leaves room for every page title on a small phone', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'the icon is for phones');
  repo = new GitHubRepo({ 'main.journal': MAIN, 'b.journal': COFFEE });
  await connect(page, repo, true);
  await expect(rows(page)).toHaveCount(3);
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 640 });
    for (const view of ['transactions', 'statements', 'recurring', 'reports/investments', 'sync']) {
      await go(page, view);
      await expect(way(page)).toBeVisible();
      await expect.poll(() => page.getByRole('heading', { level: 1 }).evaluate((h) => h.scrollWidth - h.clientWidth), `${view} at ${width}`).toBeLessThanOrEqual(0);
    }
  }
});

test('a journal that is not kept elsewhere: the page says so, and no icon takes up room', async ({ page, isMobile }) => {
  await openDemo(page);
  if (isMobile) await expect(way(page)).toHaveCount(0);
  await go(page, 'sync');
  await expect(sync(page)).toContainText('The demo is made up and not kept anywhere.');
  await sync(page).getByRole('link', { name: 'Open or create your journal' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
});

test('the same entry changed on both sides', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'the same code runs on both; once is enough');
  repo = new GitHubRepo({ 'main.journal': MAIN, 'b.journal': COFFEE });
  await connect(page, repo, true);
  await expect(rows(page)).toHaveCount(3);
  await rows(page).filter({ hasText: 'Shared rent' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
  const d = page.getByRole('dialog', { name: 'Edit' });
  await d.getByRole('textbox', { name: 'Amount 1' }).fill('510');
  await d.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(d).toBeHidden();
  repo.commit({ 'main.journal': MAIN.replace('$500', '$520') }, 'Rent went up');

  // Not committed yet: a pull would overwrite it, so it says so.
  await go(page, 'sync');
  await button(page, 'Pull').click();
  await expect(sync(page)).toContainText('Commit your changes to main.journal before pulling.');
  await commit(page, 'Rent');
  await button(page, 'Pull 1').click();
  await sync(page).getByRole('button', { name: 'Choose' }).click();
  const c = page.getByRole('dialog', { name: 'Changed in two places' });
  await c.getByRole('radio', { name: /The other version/ }).check();
  await c.getByRole('button', { name: 'Save' }).click();
  await expect(c).toBeHidden();
  await expect(sync(page)).toContainText('2 commits to push.');
  await push(page);
  expect(repo.text('main.journal')).toMatch(/expenses:rent +\$520/);
});

test('offline: commit now, push later', async ({ page, context, isMobile }) => {
  test.skip(!!isMobile, 'the same code runs on both; once is enough');
  repo = new GitHubRepo({ 'main.journal': MAIN, 'b.journal': COFFEE });
  await connect(page, repo, true);
  await expect(rows(page)).toHaveCount(3);
  await go(page, 'sync');
  await expect(sync(page)).toContainText('Nothing to pull or push');
  await context.setOffline(true);
  await page.unroute('https://api.github.com/**');
  await go(page, 'transactions');
  await mine(page, 'ON THE TRAIN');
  await commit(page, 'Train');
  await button(page, 'Push 1').click();
  await expect(sync(page)).toContainText('You are offline. Commits wait here until you can push them.');
  await expect(sync(page)).toContainText('1 commit to push.');
  await context.setOffline(false);
  await serve(page, repo);
  await push(page);
  expect(repo.text('main.journal')).toContain('ON THE TRAIN');
});

test('from saving every change by itself to by hand, and back', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'the same code runs on both; once is enough');
  repo = new GitHubRepo({ 'main.journal': MAIN, 'b.journal': COFFEE });
  await connect(page, repo);
  await expect(rows(page)).toHaveCount(3);
  await mine(page, 'BY ITSELF');
  await expect.poll(() => repo.text('main.journal'), { timeout: 20_000 }).toContain('BY ITSELF');

  await go(page, 'sync');
  await button(page, 'Commit by hand instead').click();
  await expect(page.getByText('From now on you commit, pull and push')).toBeVisible();
  await expect(sync(page)).toContainText('Nothing to pull or push');
  const before = repo.log().length;
  await go(page, 'transactions');
  await mine(page, 'WAITS');
  await commit(page, 'By hand');
  // Unpushed commits would be lost as such.
  await button(page, 'Save every change by itself instead').click();
  await expect(page.getByText('Push your commits first.')).toBeVisible();
  expect(repo.log()).toHaveLength(before);
  await push(page);
  await go(page, 'transactions');
  await mine(page, 'LEFT OVER');
  await go(page, 'sync');
  await button(page, 'Save every change by itself instead').click();
  await expect(button(page, 'Sync now')).toBeVisible();
  await expect.poll(() => repo.text('main.journal'), { timeout: 20_000 }).toContain('LEFT OVER');
  expect(repo.text('main.journal')).toContain('WAITS');
});

test('a new repository: the first file is there at once, the rest waits for a push', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'the same code runs on both; once is enough');
  repo = new GitHubRepo({ 'README.md': '# finances' });
  await connect(page, repo, true);
  const d = page.getByRole('dialog', { name: 'Connect GitHub' });
  await expect(d.getByRole('alert')).toContainText('No journal was found there.');
  await d.getByRole('button', { name: 'Start a new journal there' }).click();
  await expect(page.getByText(/Connected “finances”/)).toBeVisible();
  expect(repo.text('main.journal')).toBeTruthy();
  await go(page, 'sync');
  await expect(sync(page)).toContainText('No uncommitted changes.');
});
