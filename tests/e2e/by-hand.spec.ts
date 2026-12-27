// Commit, pull and push by hand on GitHub with a token alone. The other end is a real git repository.
import { expect, test, type Page } from '@playwright/test';
import { GitHubRepo } from '../helpers/github-git';
import { add, connect, fits, go, noAxeViolations, rows, serve, source } from './helpers';

const MAIN = 'include b.journal\n\n2026-12-01 Opening\n    assets:checking   $1000\n    equity:opening\n\n2026-12-02 Shared rent\n    expenses:rent   $500\n    assets:checking\n';
const COFFEE = '2026-12-03 Coffee\n    expenses:coffee   $3\n    assets:checking\n';
const PARTNER = '\n2026-12-10 PARTNER groceries\n    expenses:food   $80\n    assets:checking\n';

// WebKit's requests can't be answered by the test while a service worker runs: they would reach the real GitHub.
test.use({ serviceWorkers: 'block' });

let repo: GitHubRepo;
test.afterEach(() => repo?.close());

const mine = (page: Page, desc: string) => add(page, { desc, to: 'expenses:coffee', amount: '4', from: 'assets:checking', file: 'main.journal' });
const sync = (page: Page) => page.locator('section[aria-labelledby="sync-h"]');
const button = (page: Page, name: string) => sync(page).getByRole('button', { name, exact: true });
async function commit(page: Page, message: string) {
  await go(page, 'settings');
  await sync(page).getByLabel('Commit message').fill(message);
  await button(page, 'Commit').click();
  await expect(sync(page)).toContainText('No uncommitted changes.');
}
async function push(page: Page) {
  await button(page, 'Push').click();
  await expect(page.getByText('Pushed to GitHub')).toBeVisible();
  await expect(sync(page)).toContainText('0 / 0');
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
  await go(page, 'settings');
  await expect(sync(page).getByRole('listitem')).toHaveText(['modified main.journal']);
  await noAxeViolations(page);
  await fits(page, 'Settings');
  await commit(page, 'Coffee with Sam');
  await expect(sync(page)).toContainText('1 / 0');
  expect(repo.log()).toEqual(['Start']);
  await push(page);
  expect(repo.log('%s|%an')).toEqual(['Coffee with Sam|Sam Example', 'Start|Partner']);
  expect(repo.text('main.journal')).toContain('MINE one');
  expect(repo.text('README.md')).toBe('# ours\n');

  // Both sides move on; the partner's change is in another place.
  repo.commit({ 'b.journal': COFFEE + PARTNER }, 'Groceries');
  await mine(page, 'MINE two');
  await commit(page, 'More coffee');
  await button(page, 'Push').click();
  await expect(sync(page)).toContainText('GitHub has newer commits. Pull first, then push.');
  await expect(sync(page)).toContainText('1 / 1');
  await button(page, 'Pull').click();
  await expect(sync(page)).toContainText('2 / 0');
  await push(page);
  expect(repo.log('%s')).toHaveLength(5);
  expect(repo.git(['log', '--merges', '--format=%s', 'main']).trim()).toBe('Merge origin/main');
  await go(page, 'transactions');
  await expect(rows(page).filter({ hasText: 'PARTNER groceries' })).toHaveCount(1);
  expect(await source(page, 'main.journal')).toContain('MINE two');
  expect(elsewhere).toEqual([]);

  // It is all still there after a restart.
  await page.reload();
  await go(page, 'settings');
  await expect(sync(page)).toContainText('No uncommitted changes.', { timeout: 30_000 });
  await expect(sync(page)).toContainText('0 / 0');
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
  await go(page, 'settings');
  await button(page, 'Pull').click();
  await expect(sync(page)).toContainText('Commit your changes to main.journal before pulling.');
  await commit(page, 'Rent');
  await button(page, 'Pull').click();
  await sync(page).getByRole('button', { name: 'Choose' }).click();
  const c = page.getByRole('dialog', { name: 'Changed in two places' });
  await c.getByRole('radio', { name: /The other version/ }).check();
  await c.getByRole('button', { name: 'Save' }).click();
  await expect(c).toBeHidden();
  await expect(sync(page)).toContainText('2 / 0');
  await push(page);
  expect(repo.text('main.journal')).toMatch(/expenses:rent +\$520/);
});

test('offline: commit now, push later', async ({ page, context, isMobile }) => {
  test.skip(!!isMobile, 'the same code runs on both; once is enough');
  repo = new GitHubRepo({ 'main.journal': MAIN, 'b.journal': COFFEE });
  await connect(page, repo, true);
  await expect(rows(page)).toHaveCount(3);
  await go(page, 'settings');
  await expect(sync(page)).toContainText('0 / 0');
  await context.setOffline(true);
  await page.unroute('https://api.github.com/**');
  await go(page, 'transactions');
  await mine(page, 'ON THE TRAIN');
  await commit(page, 'Train');
  await button(page, 'Push').click();
  await expect(sync(page)).toContainText('You are offline. Commits wait here until you can push them.');
  await expect(sync(page)).toContainText('1 / 0');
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

  await go(page, 'settings');
  await button(page, 'Commit by hand instead').click();
  await expect(page.getByText('From now on you commit, pull and push')).toBeVisible();
  await expect(sync(page)).toContainText('0 / 0');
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
  await go(page, 'settings');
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
  await go(page, 'settings');
  await expect(sync(page)).toContainText('No uncommitted changes.');
});
