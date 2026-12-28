// Signing in with GitHub, against a pretend github.com, sign-in helper and API.
// Needs a build made with `npm run build:test`.
import { expect, test, type Page } from '@playwright/test';
import { add, FakeGitHub, fits, go, noAxeViolations, openDemo, recent, rows, sync } from './helpers';

// WebKit sends a page's requests on through its service worker, past page.route and out to the real network.
test.use({ serviceWorkers: 'block' });

const JOURNAL = `2026-01-02 Green Market
    expenses:food        $12.00
    assets:checking
`;

/** github.com's pages and the helper that adds the client secret. Each refresh token works once. */
class SignIn {
  n = 0;
  refresh = '';
  exchanges: Record<string, string>[] = [];
  constructor(
    readonly page: Page,
    readonly gh: FakeGitHub,
  ) {}
  async start() {
    const { page, gh } = this;
    await page.route('https://api.github.com/**', (r) => gh.handle(r));
    const to = (url: string) => ({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(url)})</script>` });
    let callback = '';
    await page.route('https://github.com/login/oauth/authorize?**', (r) => {
      const q = new URL(r.request().url()).searchParams;
      callback = q.get('redirect_uri')!;
      return r.fulfill(to(`${callback}?code=c1&state=${q.get('state')}`));
    });
    // Choosing repositories; GitHub then returns to the app's setup address.
    await page.route('https://github.com/apps/pocketledger-test/installations/new', (r) => {
      gh.repos = [{ full_name: 'sam/finances' }, { full_name: 'alex/household' }, { full_name: 'club/books', push: false }, { full_name: 'sam/website', private: false }];
      return r.fulfill(to(`${callback}?installation_id=7&setup_action=install`));
    });
    await page.route('https://signin.test/oauth/github**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
      const body = r.request().postDataJSON() as Record<string, string>;
      this.exchanges.push(body);
      if (r.request().url().endsWith('/refresh') && body.refresh_token !== this.refresh) return r.fulfill({ headers, json: { error: 'bad_refresh_token' } });
      return r.fulfill({ headers, json: this.issue() });
    });
  }
  issue() {
    this.n++;
    this.gh.accept = `token-${this.n}`;
    this.refresh = `refresh-${this.n}`;
    return { access_token: this.gh.accept, refresh_token: this.refresh, expires_in: 28800 };
  }
  /** GitHub stops taking the token handed out last. */
  expire() {
    this.gh.accept = 'something newer';
  }
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Connect GitHub' });
async function signedIn(page: Page) {
  const gh = new FakeGitHub({ 'main.journal': JOURNAL });
  const github = new SignIn(page, gh);
  await github.start();
  await openDemo(page);
  await go(page, 'settings?add=1');
  await page.getByRole('button', { name: /^GitHub/ }).click();
  await dialog(page).getByRole('button', { name: 'Sign in with GitHub' }).click();
  await dialog(page).getByRole('link', { name: 'Choose repositories on GitHub' }).click();
  return { gh, github };
}
async function connected(page: Page) {
  const both = await signedIn(page);
  await dialog(page).getByRole('button', { name: /household/ }).click();
  await expect(page.getByText('Connected “household”')).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  return both;
}

test('sign in, choose repositories on GitHub, and open the one a partner shared', async ({ page }) => {
  const { gh, github } = await signedIn(page);
  const d = dialog(page);
  await expect(d.getByRole('listitem')).toHaveCount(4);
  expect(gh.looks).toBe(2); // before and after the visit to GitHub
  await expect(d.getByRole('button', { name: /books/ })).toBeDisabled();
  await expect(d.getByRole('button', { name: /website/ })).toContainText('public: anyone can read it');
  await fits(page, 'the list of repositories');
  await noAxeViolations(page, 'dialog[open]');
  expect(github.exchanges[0]).toMatchObject({ code: 'c1', code_verifier: expect.stringMatching(/^.{43,}$/) });

  await d.getByRole('button', { name: /household/ }).click();
  await expect(page.getByText('Connected “household”')).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  // The tokens belong to the journal now and are nowhere else.
  expect(await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]))).not.toContain('token-1');

  await add(page, { desc: 'Bakery', to: 'expenses:food', amount: '4', from: 'assets:checking' });
  await sync(page);
  expect(gh.has('Bakery')).toBe(true);
  await expect(page.getByText('alex/household')).toBeVisible();
});

test('choosing a public repository stops to ask, and it can still be used', async ({ page }) => {
  const { gh } = await signedIn(page);
  const d = dialog(page);
  await d.getByRole('button', { name: /website/ }).click();
  await expect(d.getByRole('heading', { name: 'sam/website is public' })).toBeFocused();
  await fits(page, 'the public repository warning');
  await noAxeViolations(page, 'dialog[open]');
  expect(gh.asked.filter((p) => p.startsWith('/repos/'))).toEqual(['/repos/sam/website']);
  await d.getByRole('button', { name: 'Choose another' }).click();
  await expect(d.getByRole('listitem')).toHaveCount(4);
  // The list may be older than the truth: GitHub is asked about the chosen one.
  gh.repos.find((r) => r.full_name === 'alex/household')!.private = false;
  await d.getByRole('button', { name: /household/ }).click();
  await expect(d.getByRole('heading', { name: 'alex/household is public' })).toBeVisible();
  await d.getByRole('button', { name: 'Use it although it is public' }).click();
  await expect(page.getByText('Connected “household”')).toBeVisible();
});

test('a token that ran out is renewed without a word', async ({ page }) => {
  const { gh, github } = await connected(page);
  github.expire();
  gh.append('main.journal', '\n2026-01-03 Added elsewhere\n    expenses:food  $1.00\n    assets:checking\n');
  await sync(page);
  await go(page, 'transactions');
  await expect(rows(page)).toHaveCount(2);
  expect(github.exchanges[1]).toEqual({ refresh_token: 'refresh-1' });
  await expect(page.getByText('sign in again')).toHaveCount(0);
});

test('when GitHub signs someone out, their entries wait until they sign in again', async ({ page }) => {
  const { gh, github } = await connected(page);
  github.expire();
  github.refresh = 'withdrawn';
  await add(page, { desc: 'Bakery', to: 'expenses:food', amount: '4', from: 'assets:checking' });
  await page.getByText('GitHub needs you to sign in again. Your changes are kept on this device.').getByRole('link', { name: 'Sign in' }).click();
  expect(gh.has('Bakery')).toBe(false);
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await expect(page.locator('#sync-h')).toContainText('Connected');
  await expect.poll(() => gh.has('Bakery')).toBe(true);
  await expect(page.getByText('sign in again')).toHaveCount(0);
});

test('a pasted token that stopped working can be replaced', async ({ page }) => {
  const { gh, github } = await connected(page);
  github.expire();
  github.refresh = 'withdrawn';
  await go(page, 'sync');
  await page.getByRole('button', { name: 'Sync now' }).click();
  gh.accept = 'pasted';
  await page.getByLabel('New access token').fill('pasted');
  await page.getByRole('button', { name: 'Use this token' }).click();
  await expect(page.locator('#sync-h')).toContainText('Connected');
});

test('turning the sign-in down on GitHub says so and changes nothing', async ({ page }) => {
  await new SignIn(page, new FakeGitHub({})).start();
  await page.route('https://github.com/login/oauth/authorize?**', (r) => {
    const q = new URL(r.request().url()).searchParams;
    return r.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(`${q.get('redirect_uri')}?error=access_denied&error_description=The+user+said+no&state=${q.get('state')}`)})</script>` });
  });
  await openDemo(page);
  await go(page, 'settings?connect=github');
  await dialog(page).getByRole('button', { name: 'Sign in with GitHub' }).click();
  await expect(page.getByText('Sign-in failed: The user said no')).toBeVisible();
  await page.getByRole('link', { name: 'Back to PocketLedger' }).click();
  await expect(recent(page).first()).toBeVisible();
});
