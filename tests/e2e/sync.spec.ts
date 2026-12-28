// Two devices and a pretend GitHub: nothing either side writes may be lost.
import { expect, test, type Page } from '@playwright/test';
import { add, connect, connected as connectWith, FakeGitHub, go, openDemo, rows, source, sync } from './helpers';

const COFFEE = '2026-12-03 Coffee\n    expenses:coffee   $3\n    assets:checking\n';
const MAIN = 'include b.journal\n\n2026-12-01 Opening\n    assets:checking   $1000\n    equity:opening\n\n2026-12-02 Shared rent\n    expenses:rent   $500\n    assets:checking\n';
const PARTNER = '\n2026-12-10 PARTNER groceries\n    expenses:food   $80\n    assets:checking\n';

test.skip(({ isMobile }) => !!isMobile, 'the same code runs on both; once is enough');

const connected = (page: Page) => connectWith(page, { 'main.journal': MAIN, 'b.journal': COFFEE }, 3);
async function editRent(page: Page, amount: string) {
  await go(page, 'transactions');
  await rows(page).filter({ hasText: 'Shared rent' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
  const d = page.getByRole('dialog', { name: 'Edit' });
  await d.getByRole('textbox', { name: 'Amount 1' }).fill(amount);
  await d.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(d).toBeHidden();
}

test('saving while a sync is running keeps what the other device added', async ({ page }) => {
  const gh = await connected(page);
  gh.append('main.journal', PARTNER);
  gh.delay = 2500;
  await add(page, { desc: 'MINE one', to: 'expenses:coffee', amount: '4', from: 'assets:checking', file: 'b.journal' });
  await expect.poll(() => page.getByText('PARTNER groceries').count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await add(page, { desc: 'MINE two', to: 'expenses:coffee', amount: '5', from: 'assets:checking', file: 'main.journal' });
  gh.delay = 0;
  await expect.poll(() => ['PARTNER', 'MINE one', 'MINE two'].filter((w) => gh.has(w)), { timeout: 25_000 }).toEqual(['PARTNER', 'MINE one', 'MINE two']);
});

test('undo takes back only this device’s change', async ({ page }) => {
  const gh = await connected(page);
  await add(page, { desc: 'MINE one', to: 'expenses:coffee', amount: '4', from: 'assets:checking', file: 'main.journal' });
  await expect.poll(() => gh.has('MINE one'), { timeout: 20_000 }).toBe(true);
  gh.append('main.journal', PARTNER);
  await sync(page);
  await go(page, 'transactions');
  await expect(rows(page).filter({ hasText: 'PARTNER' })).toHaveCount(1);
  await page.getByRole('button', { name: /^Undo/ }).first().click();
  await expect(rows(page).filter({ hasText: 'MINE one' })).toHaveCount(0);
  await expect.poll(() => gh.has('MINE one'), { timeout: 20_000 }).toBe(false);
  expect(gh.has('PARTNER')).toBe(true);
});

test('entries another device adds don’t disturb a reconciliation, or what gets ticked', async ({ page }) => {
  const gh = await connected(page);
  await go(page, 'reconcile?account=assets:checking');
  const list = page.getByRole('region', { name: 'Not yet cleared' }).getByRole('listitem');
  await list.filter({ hasText: 'Coffee' }).getByRole('checkbox').check();
  // hledger reads this file first, so every entry after it gets another number.
  gh.files.set('b.journal', `2026-12-01 PARTNER first\n    expenses:food   $80\n    assets:checking\n\n${COFFEE}`);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(list.filter({ hasText: 'PARTNER first' })).toBeVisible({ timeout: 20_000 });
  await expect(list).toHaveCount(4);
  await expect(list.filter({ hasText: 'Coffee' }).getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Mark 1 cleared' }).click();
  await expect.poll(() => gh.has('2026-12-03 * Coffee'), { timeout: 20_000 }).toBe(true);
  await go(page, 'account/assets:checking');
  await page.locator('main').getByRole('checkbox', { name: /Shared rent/ }).click();
  await expect.poll(() => gh.has('2026-12-02 * Shared rent'), { timeout: 20_000 }).toBe(true);
  expect(gh.has('* PARTNER')).toBe(false);
  expect(gh.has('* Opening')).toBe(false);
});

test('the file editor saves only what was typed, over a newer file', async ({ page }) => {
  const gh = await connected(page);
  await go(page, 'files/main.journal');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const ta = page.getByRole('textbox', { name: 'Contents of main.journal' });
  await ta.fill((await ta.inputValue()) + '\n; my note\n');
  gh.append('main.journal', PARTNER);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(2500); // time for that sync to bring the newer file in underneath the editor
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => gh.has('my note'), { timeout: 20_000 }).toBe(true);
  expect(gh.has('PARTNER')).toBe(true);
});

test('what is not uploaded yet: counted on every page, and shown line by line', async ({ page, context }) => {
  await connected(page);
  await context.setOffline(true);
  await add(page, { desc: 'MINE offline', to: 'expenses:coffee', amount: '4', from: 'assets:checking', file: 'main.journal' });
  // Every page of the sidebar is in reach on a laptop.
  await expect(page.locator('.sidebar').getByRole('link', { name: 'Settings' })).toBeInViewport({ ratio: 1 });
  const way = page.getByRole('link', { name: 'Sync 1 to upload' });
  await way.click();
  const main = page.locator('main');
  await main.getByRole('button', { name: 'main.journal +3 lines' }).click();
  await expect(main.locator('ins')).toHaveCount(3);
  await expect(main.locator('ins').first()).toContainText('MINE offline');
  await context.setOffline(false);
  await expect(main).toContainText('nothing', { timeout: 20_000 });
  await expect(main.locator('ins')).toHaveCount(0);
  await expect(way).toHaveCount(0);
});

test('the same entry changed in two places: choose one, and only a valid result is uploaded', async ({ page }) => {
  const gh = await connected(page);
  gh.files.set('main.journal', MAIN.replace('$500', '$550'));
  await editRent(page, '520');
  await expect(page.getByRole('alert').filter({ hasText: 'The same entry was changed in two places.' }).first()).toBeVisible({ timeout: 20_000 });
  expect(gh.has('$550')).toBe(true);
  await page.getByRole('link', { name: 'Choose which to keep' }).click();
  await page.getByRole('button', { name: 'Choose', exact: true }).click();
  const d = page.getByRole('dialog', { name: 'Changed in two places' });
  const save = d.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();

  // Text hledger can't accept is explained, not uploaded.
  await d.getByRole('button', { name: 'Edit the text by hand instead' }).click();
  await d.getByLabel('Merged text').fill(MAIN.replace('equity:opening', 'equity:opening  $5'));
  await save.click();
  await expect(d.getByText('hledger can\'t accept this result yet')).toBeVisible();
  expect(gh.has('equity:opening  $5')).toBe(false);
  await d.getByRole('button', { name: 'Back to choosing' }).click();

  await d.getByRole('radio', { name: 'This device' }).check();
  await save.click();
  await expect(d).toBeHidden();
  await expect.poll(() => /\$?520/.test(gh.files.get('main.journal')!), { timeout: 20_000 }).toBe(true);
  expect(gh.has('Opening')).toBe(true);
});

test('a ledger with endings of its own: choose the main file once, and add the others by their ending', async ({ page }) => {
  const gh = new FakeGitHub({ 'README.md': '# My money', 'finances.txt': 'include 2026.lgr\n\n' + COFFEE, '2026.lgr': MAIN.replace('include b.journal\n\n', ''), 'old.txt': COFFEE, 'logo.png': 'x' });
  await connect(page, gh);
  const ask = page.getByRole('dialog', { name: 'Which file is your main journal?' });
  const main = ask.getByLabel('Main journal');
  await expect(main.getByRole('option')).toHaveText(['2026.lgr', 'finances.txt', 'old.txt']);
  await expect(main).toHaveValue('2026.lgr');
  await main.selectOption('finances.txt');
  await ask.getByRole('button', { name: 'Use this file' }).click();
  await expect(page.getByText('Connected “finances” (2 files)')).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
  await add(page, { desc: 'Written here', to: 'expenses:food', amount: '4', from: 'assets:checking' });
  // Into the file for its year, as with the usual endings.
  await expect.poll(() => gh.files.get('2026.lgr'), { timeout: 20_000 }).toContain('Written here');

  // Files nobody includes come along by their ending, and leave with it.
  await go(page, 'settings');
  const endings = page.getByLabel('Other file endings to include');
  await endings.fill('txt');
  await endings.press('Enter');
  await expect(page.getByText('Found 1 more file')).toBeVisible();
  await expect(endings).toHaveValue('.txt');
  await go(page, 'files');
  await expect(page.locator('main .list a')).toContainText(['2026.lgr', 'finances.txt', 'old.txt']);
  await go(page, 'settings');
  await endings.fill('');
  await endings.press('Enter');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await go(page, 'files');
  await expect(page.locator('main .list a')).toHaveCount(2);
  expect(gh.files.has('old.txt')).toBe(true);

  // A new file may end in anything.
  await page.getByLabel('New file').fill('2027.dat');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('main h2.mono')).toHaveText('2027.dat');
  await expect.poll(() => gh.files.has('2027.dat'), { timeout: 20_000 }).toBe(true);
});

test('a new repository with only a README: nothing to choose, start a journal there', async ({ page }) => {
  const gh = new FakeGitHub({ 'README.md': '# finances', '.gitignore': '' });
  await connect(page, gh);
  const d = page.getByRole('dialog', { name: 'Connect GitHub' });
  await expect(d.getByRole('alert')).toContainText('No journal was found there.');
  await d.getByRole('button', { name: 'Start a new journal there' }).click();
  await expect(page.getByText(/Connected “finances”/)).toBeVisible();
  await expect.poll(() => gh.files.has('main.journal'), { timeout: 20_000 }).toBe(true);
});

test('the repository’s address, however it was copied', async ({ page }) => {
  const gh = new FakeGitHub({ 'main.journal': COFFEE });
  await page.route('https://api.github.com/**', (r) => gh.handle(r));
  await openDemo(page);
  await go(page, 'settings?connect=github');
  const d = page.getByRole('dialog', { name: 'Connect GitHub' });
  await d.getByRole('button', { name: 'Use an access token instead' }).click();
  const address = d.getByLabel('Repository address');
  await expect(address).toHaveAccessibleDescription(/Copy it from your browser/);
  await address.fill('finances');
  await d.getByLabel('Personal access token').fill('not-a-real-token');
  await d.getByRole('button', { name: 'Connect' }).click();
  await expect(d.getByRole('alert')).toHaveText('“finances” is not the address of a repository. It looks like https://github.com/you/finances.');
  expect(gh.asked).toEqual([]);
  await address.fill('github.com/someone/finances/tree/main?tab=readme');
  await d.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByText('Connected “finances” (1 file)')).toBeVisible();
  expect(new Set(gh.asked.filter((p) => p.startsWith('/repos/')).map((p) => p.split('/').slice(0, 4).join('/')))).toEqual(new Set(['/repos/someone/finances']));
});

test('a missing branch deletes nothing here', async ({ page }) => {
  const gh = await connected(page);
  gh.gone = true;
  await go(page, 'sync');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.locator('.banner.err, .warnbox, #sync-h mark').first()).toBeVisible({ timeout: 20_000 });
  expect(await source(page, 'main.journal')).toContain('Shared rent');
  await go(page, 'transactions');
  await expect(rows(page)).toHaveCount(3);
});

test('a file deleted on the other device can be brought back', async ({ page }) => {
  const gh = await connected(page);
  gh.files.set('main.journal', MAIN.replace('include b.journal\n\n', ''));
  gh.files.delete('b.journal');
  await sync(page);
  await go(page, 'files');
  const removed = page.getByRole('region', { name: 'Removed by a sync' });
  await expect(removed).toContainText('b.journal');
  await removed.getByRole('button', { name: 'Restore' }).click();
  await expect(removed).toBeHidden();
  await expect.poll(() => gh.files.get('b.journal') ?? '', { timeout: 20_000 }).toContain('Coffee');
});

test('a public repository is asked about before anything is fetched', async ({ page }) => {
  const gh = new FakeGitHub({ 'main.journal': MAIN });
  gh.open = true;
  await connect(page, gh);
  const d = page.getByRole('dialog', { name: 'Connect GitHub' });
  await expect(d.getByRole('heading', { name: 'someone/finances is public' })).toBeFocused();
  expect(gh.asked).toEqual(['/repos/someone/finances']);

  // Another one: what was typed is still there.
  await d.getByRole('button', { name: 'Choose another' }).click();
  await expect(d.getByLabel('Repository')).toHaveValue('someone/finances');
  await d.getByRole('button', { name: 'Connect' }).click();
  await d.getByRole('button', { name: 'Check again' }).click();
  await expect(d.getByRole('alert')).toHaveText('GitHub still says that someone/finances is public.');
  expect(new Set(gh.asked)).toEqual(new Set(['/repos/someone/finances']));

  // Made private on GitHub meanwhile.
  gh.open = false;
  await d.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText(/Connected “/)).toBeVisible();
});

test('by hand: a repository on another host is asked about, and a proxy has to be one’s own', async ({ page }) => {
  await openDemo(page);
  await go(page, 'settings?connect=github');
  const d = page.getByRole('dialog', { name: 'Connect GitHub' });
  await d.getByRole('button', { name: 'Use an access token instead' }).click();
  await d.getByLabel('Repository').fill('https://gitlab.com/someone/finances.git');
  await d.getByLabel('Personal access token').fill('not-a-real-token');
  await d.getByRole('radio', { name: /By hand/ }).check();
  await d.getByRole('button', { name: 'Connect' }).click();
  await expect(d.getByRole('heading', { name: 'Is someone/finances private?' })).toBeVisible();
  await d.getByRole('button', { name: 'Choose another' }).click();

  // The proxy sees the token: without one of their own, nothing is asked of anyone.
  const asked: string[] = [];
  page.on('request', (r) => asked.push(r.url()));
  for (const none of ['', 'https://pocketledger-proxy.example.workers.dev']) {
    await d.getByLabel('CORS proxy').fill(none);
    await d.getByRole('button', { name: 'Connect' }).click();
    await expect(d.getByRole('alert')).toContainText('needs a proxy of your own');
  }
  expect(asked.filter((u) => !u.startsWith(new URL(page.url()).origin))).toEqual([]);
  await d.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('region', { name: 'Journals' }).getByRole('button', { name: /^Remove/ })).toHaveCount(0);
});

test('a mistyped token leaves no broken journal behind', async ({ page }) => {
  const gh = new FakeGitHub({});
  gh.fail = 401;
  await connect(page, gh);
  await expect(page.getByRole('dialog', { name: 'Connect GitHub' }).getByRole('alert')).toBeVisible();
  await page.getByRole('dialog', { name: 'Connect GitHub' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('region', { name: 'Journals' }).getByRole('button', { name: /^Remove/ })).toHaveCount(0);
});

test('a folder on disk whose journal is a .txt file, and a file made here with another ending', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> };
    w.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('plain', { create: true });
    const proto = FileSystemHandle.prototype as unknown as { queryPermission: () => Promise<string> };
    proto.queryPermission = async () => 'granted';
  });
  await openDemo(page);
  await page.evaluate(async (t) => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('plain', { create: true });
    for (const [name, text] of [['money.txt', t], ['todo.txt', 'milk']] as const) {
      const w = await (await d.getFileHandle(name, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    }
  }, COFFEE);
  await go(page, 'settings?add=1');
  await page.getByRole('button', { name: 'A folder on this computer' }).click();
  const ask = page.getByRole('dialog', { name: 'Which file is your main journal?' });
  await expect(ask.getByLabel('Main journal').getByRole('option')).toHaveText(['money.txt', 'todo.txt']);
  await ask.getByRole('button', { name: 'Use this file' }).click();
  await expect(rows(page)).toHaveCount(1);
  await go(page, 'files');
  await expect(page.locator('main .list a')).toHaveCount(1);
  await page.getByLabel('New file').fill('2027.dat');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('main h2.mono')).toHaveText('2027.dat');
  // It is in the folder, and the next look at the folder doesn't take it for a file someone deleted.
  const there = () => page.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle('plain')).getFileHandle('2027.dat').then(() => true, () => false));
  await expect.poll(there, { timeout: 20_000 }).toBe(true);
  await page.evaluate(async (t) => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('plain');
    const w = await (await d.getFileHandle('money.txt')).createWritable();
    await w.write(t);
    await w.close();
    window.dispatchEvent(new Event('online'));
  }, `${COFFEE}\n2026-12-10 EDITED ELSEWHERE\n    expenses:food   $7\n    assets:checking\n`);
  await go(page, 'transactions');
  await expect(rows(page)).toHaveCount(2, { timeout: 20_000 });
  await go(page, 'files');
  await expect(page.locator('main .list a')).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'Removed by a sync' })).toHaveCount(0);
});

test('a folder on disk: edits made in another editor are kept, also after a browser restart', async ({ page }) => {
  // The browser's private file system has the same handles as a real folder.
  await page.addInitScript(() => {
    const w = window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> };
    w.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('books', { create: true });
    let asked = false;
    const proto = FileSystemHandle.prototype as unknown as { queryPermission: () => Promise<string>; requestPermission: () => Promise<string> };
    proto.queryPermission = async () => (window.name === 'restarted' && !asked ? 'prompt' : 'granted');
    proto.requestPermission = async () => {
      asked = true;
      return 'granted';
    };
  });
  const J = '2026-12-01 * Opening\n    assets:checking   $1000\n    equity:opening\n';
  const write = (text: string) =>
    page.evaluate(async (t) => {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('books', { create: true });
      const w = await (await d.getFileHandle('main.journal', { create: true })).createWritable();
      await w.write(t);
      await w.close();
    }, text);
  const read = () =>
    page.evaluate(async () => {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('books');
      for (let n = 1; ; n++) {
        try {
          return await (await (await d.getFileHandle('main.journal')).getFile()).text();
        } catch (e) {
          // The app saved it between opening and reading: read what it saved.
          if ((e as DOMException).name !== 'NotReadableError' || n === 5) throw e;
        }
      }
    });
  await openDemo(page);
  await write(J);
  await go(page, 'settings?add=1');
  await page.getByRole('button', { name: 'A folder on this computer' }).click();
  await go(page, 'transactions');
  await expect(rows(page)).toHaveCount(1);
  await write(J + '\n2026-12-10 EDITED IN VIM\n    expenses:food   $7\n    assets:checking\n');
  await add(page, { desc: 'Added in app', to: 'expenses:food', amount: '1', from: 'assets:checking' });
  await expect.poll(read, { timeout: 20_000 }).toContain('Added in app');
  expect(await read()).toContain('EDITED IN VIM');

  await write((await read()) + '\n2026-12-11 EDITED WHILE CLOSED\n    expenses:food   $8\n    assets:checking\n');
  await page.evaluate(() => {
    window.name = 'restarted';
  });
  await page.reload();
  await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
  await add(page, { desc: 'Second in app', to: 'expenses:food', amount: '1', from: 'assets:checking' });
  // The browser has to be asked again before anything is written over the folder.
  await expect(async () => {
    const allow = page.getByRole('button', { name: /allow|reconnect|open the folder/i }).first();
    if (await allow.isVisible()) await allow.click();
    expect(await read()).toContain('Second in app');
  }).toPass({ timeout: 20_000 });
  expect(await read()).toContain('EDITED WHILE CLOSED');
});
