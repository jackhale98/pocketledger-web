import { createHash } from 'node:crypto';
import { expect, type Locator, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type { GitHubRepo } from '../helpers/github-git';

export const rows = (page: Page) => page.locator('main li button.row');

/** The newest entries on Home, where the app opens. */
export const recent = (page: Page) => page.locator('main .recent li button');

export async function openDemo(page: Page) {
  await page.goto('app/');
  // The engine compiles, parses the demo journal, then the list renders.
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  await go(page, 'transactions');
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible();
  await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
}

/** Change page inside the running app (a full load would start the engine again). */
export async function go(page: Page, hash: string) {
  // A sheet that has just closed is still stepping back in the history.
  await page.waitForFunction(() => !!document.querySelector('dialog[open]') || !(history.state as { plSheet?: string } | null)?.plSheet);
  await page.evaluate((h) => {
    location.hash = `#/${h}`;
  }, hash);
}

/** Let the page finish loading its figures. */
export async function settled(page: Page) {
  await page.waitForFunction(() => !document.querySelector('main .skeleton') && ![...document.querySelectorAll('main *')].some((e) => !e.children.length && e.textContent!.trim() === '…'));
}

export async function noAxeViolations(page: Page, scope?: string) {
  // Colours are judged as they end up, not halfway through a fade.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => null))));
  let axe = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('#pl-loader');
  if (scope) axe = axe.include(scope);
  const { violations } = await axe.analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}

export async function fits(page: Page, what: string) {
  const { sw, vw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }));
  expect(sw, `${what} is wider than the screen`).toBeLessThanOrEqual(vw);
}

/** Open a journal from files, as someone importing their own would. */
export async function openFiles(page: Page, files: Record<string, string>) {
  await openDemo(page);
  await go(page, 'settings?add=1');
  await page.getByLabel(/^Copy files into this browser/).setInputFiles(Object.entries(files).map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })));
  await expect(page.getByText(/Imported \d+ file/)).toBeVisible();
}

export const newEntry = (page: Page) => page.getByRole('button', { name: 'New transaction' }).locator('visible=true').first();

/** From the simple form to the one with every field. */
export const allFields = (d: Locator) => d.getByRole('button', { name: 'All fields' }).click();

export async function add(page: Page, e: { desc: string; to: string; amount: string; from: string; file?: string }) {
  await newEntry(page).click();
  const d = page.getByRole('dialog', { name: 'New transaction' });
  await allFields(d);
  await d.getByRole('combobox', { name: 'Description' }).fill(e.desc);
  await d.getByRole('combobox', { name: 'Account 1' }).fill(e.to);
  await d.getByRole('textbox', { name: 'Amount 1' }).fill(e.amount);
  await d.getByRole('combobox', { name: 'Account 2' }).fill(e.from);
  if (e.file) await d.getByRole('combobox', { name: 'Save to file' }).selectOption(e.file);
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d).toBeHidden();
}

export async function search(page: Page, text: string) {
  const box = page.getByRole('searchbox', { name: 'Search transactions' });
  if (!(await box.isVisible())) await page.getByRole('button', { name: 'Search transactions' }).click();
  await box.fill(text);
}

export async function source(page: Page, file: string): Promise<string> {
  await go(page, `files/${file}`);
  await expect(page.locator('main h2.mono')).toHaveText(file);
  return (await page.locator('main .code td.tx').allInnerTexts()).map((l) => (l === ' ' || l === '\u00a0' ? '' : l)).join('\n');
}

const sha = (t: string) => createHash('sha1').update(t).digest('hex');
/** Just enough of GitHub's API to be the other end of a sync. Nothing leaves the test. */
export class FakeGitHub {
  files: Map<string, string>;
  puts: string[] = [];
  /** Hold uploads back, as a slow connection would. */
  delay = 0;
  /** Answer everything with this status. */
  fail = 0;
  /** The branch is not there any more. */
  gone = false;
  /** Only this token is let in, when set. */
  accept: string | null = null;
  /** How often the list of repositories was asked for. */
  looks = 0;
  /** Every path asked for. */
  asked: string[] = [];
  /** The repository is public, unless `repos` says otherwise. */
  open = false;
  /** Repositories the GitHub App was given. */
  repos: { full_name: string; private?: boolean; push?: boolean }[] = [];
  constructor(files: Record<string, string>) {
    this.files = new Map(Object.entries(files));
  }
  has(words: string) {
    return [...this.files.values()].some((t) => t.includes(words));
  }
  append(file: string, text: string) {
    this.files.set(file, (this.files.get(file) ?? '') + text);
  }
  async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const json = (status: number, body: unknown) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    this.asked.push(url.pathname);
    if (this.fail) return json(this.fail, { message: 'Bad credentials' });
    if (this.accept && req.headers()['authorization'] !== `Bearer ${this.accept}`) return json(401, { message: 'Bad credentials' });
    if (url.pathname === '/user/installations') this.looks++;
    if (url.pathname === '/user/installations') return json(200, { installations: this.repos.length ? [{ id: 7 }] : [] });
    if (url.pathname === '/user/installations/7/repositories')
      return json(200, { repositories: this.repos.map((r) => ({ full_name: r.full_name, name: r.full_name.split('/')[1], default_branch: 'main', private: r.private ?? true, permissions: { push: r.push ?? true } })) });
    const at = /^\/repos\/([^/]+\/[^/]+)$/.exec(url.pathname)?.[1];
    if (at) {
      const given = this.repos.find((r) => r.full_name === at);
      return json(200, { full_name: at, private: given ? (given.private ?? true) : !this.open });
    }
    if (url.pathname.includes('/git/')) {
      if (this.gone) return json(404, { message: 'Not Found' });
      if (url.pathname.includes('/git/trees/')) return json(200, { tree: [...this.files].map(([path, t]) => ({ path, type: 'blob', sha: sha(t) })) });
      return json(200, { object: { sha: sha([...this.files].flat().join('')) } });
    }
    const m = /\/contents\/(.+)$/.exec(url.pathname);
    if (!m) return json(200, {});
    const path = decodeURIComponent(m[1]!);
    if (req.method() === 'GET') {
      const t = this.files.get(path);
      return t == null ? json(404, {}) : json(200, { type: 'file', sha: sha(t), encoding: 'base64', content: Buffer.from(t).toString('base64') });
    }
    const body = JSON.parse(req.postData() ?? '{}') as { sha?: string; content?: string };
    if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
    const now = this.files.get(path);
    if (now != null && body.sha !== sha(now)) return json(409, { message: 'sha does not match' });
    if (req.method() === 'DELETE') {
      this.files.delete(path);
      return json(200, {});
    }
    const text = Buffer.from(body.content ?? '', 'base64').toString();
    this.files.set(path, text);
    this.puts.push(path);
    return json(200, { content: { sha: sha(text) } });
  }
}

/** A real git repository behind GitHub's API, for commits, pulls and pushes. */
export async function serve(page: Page, repo: GitHubRepo) {
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  await page.route('https://api.github.com/**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const r = repo.handle(req.method(), new URL(req.url()), JSON.parse(req.postData() ?? 'null'), req.headers());
    return route.fulfill({ status: r.status, headers, contentType: 'application/json', body: r.text ?? JSON.stringify(r.body) });
  });
}

export async function connect(page: Page, gh: FakeGitHub | GitHubRepo, byHand = false) {
  if (gh instanceof FakeGitHub) await page.route('https://api.github.com/**', (r) => gh.handle(r));
  else await serve(page, gh);
  await openDemo(page);
  await go(page, 'settings?connect=github');
  const d = page.getByRole('dialog', { name: 'Connect GitHub' });
  await d.getByRole('button', { name: 'Use an access token instead' }).click();
  await d.getByLabel('Repository').fill('someone/finances');
  await d.getByLabel('Personal access token').fill('not-a-real-token');
  if (byHand) await d.getByRole('radio', { name: /By hand/ }).check();
  await d.getByRole('button', { name: 'Connect' }).click();
}
export async function connected(page: Page, files: Record<string, string>, entries: number) {
  const gh = new FakeGitHub(files);
  await connect(page, gh);
  await expect(page.getByText(/Connected “/)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible();
  await expect(rows(page)).toHaveCount(entries);
  return gh;
}
/** Ask for a sync now, and wait for it to finish. */
export async function sync(page: Page) {
  await go(page, 'sync');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.locator('#sync-h')).toContainText('Connected');
}
