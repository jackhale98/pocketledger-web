// The first open, as from a new icon on the home screen, which starts with nothing on the device.
// Whatever goes wrong, the cover goes away or offers a way out.
import { expect, test, type Page } from '@playwright/test';
import { openDemo, recent, rows } from './helpers';

const cover = (page: Page) => page.locator('#pl-loader');

/** A journal of one's own, as an earlier visit left it. */
async function ownJournal(page: Page) {
  await openDemo(page);
  await page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open('pocketledger');
        open.onsuccess = () => {
          const tx = open.result.transaction(['vaults', 'files'], 'readwrite');
          tx.objectStore('vaults').put({ id: 'mine', name: 'Mine', provider: 'local', rootFile: 'main.journal', createdAt: 1, lastOpenedAt: 1 });
          tx.objectStore('files').put({ vaultId: 'mine', path: 'main.journal', text: '2026-01-01 Corner shop\n    expenses:food  1\n    assets:cash\n', base: null, baseRev: null, dirty: true, modifiedAt: 1 });
          tx.oncomplete = () => (open.result.close(), done());
          tx.onerror = () => fail(tx.error);
        };
      }),
  );
}

test('the first visit downloads hledger once and is not interrupted by a reload', async ({ page, context, browserName }) => {
  let loads = 0;
  const engine: string[] = [];
  page.on('load', () => loads++);
  context.on('request', (r) => r.url().endsWith('.wasm') && engine.push(r.url()));
  await openDemo(page);
  await expect(cover(page)).toHaveCount(0);
  await page.evaluate(() => navigator.serviceWorker.ready);
  // The offline copy takes over a moment later.
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.waitForTimeout(500);
  expect(loads).toBe(1);
  if (browserName === 'chromium') expect(engine).toHaveLength(1);
  // It was kept by the page itself, for the next start.
  await expect.poll(() => page.evaluate(async () => (await (await caches.open('pl-engine')).keys()).some((k) => k.url.endsWith('.wasm')))).toBe(true);
});

test('the chosen look is there before the app is, and the security policy blocks nothing of ours', async ({ page }) => {
  const blocked: string[] = [];
  page.on('console', (m) => /content security policy/i.test(m.text()) && blocked.push(m.text()));
  await page.addInitScript(() => {
    localStorage.setItem('pl:theme', 'dark');
    localStorage.setItem('pl:settings', '{"hideAmounts":true}');
  });
  // The app itself never arrives, so only the page's own script can have done it.
  await page.route(/_astro\/App\.[^/]*\.js/, (r) => r.abort());
  for (const at of ['app/', './']) {
    await page.goto(at);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('html')).toHaveAttribute('data-private', '');
  }
  await page.unroute(/_astro\/App\.[^/]*\.js/);
  await openDemo(page);
  expect(blocked).toEqual([]);
});

test.describe('without the offline copy', () => {
  test.use({ serviceWorkers: 'block' });

  test('a download that stalls shows how far it is, and a way out', async ({ page, browserName }) => {
    test.skip(browserName === 'webkit', 'requests made by a worker can only be held back in Chromium');
    await page.clock.install();
    let hold = true;
    let asked = 0;
    await page.context().route(/\.wasm$/, (r) => {
      asked++;
      return hold ? undefined : r.continue();
    });
    await page.goto('app/');
    await expect(cover(page)).toContainText('Starting hledger…');
    await expect(page.getByRole('button', { name: 'Reload' })).toBeHidden();
    // Asked for by a worker, a moment after that text: it must be the held one.
    await expect.poll(() => asked).toBe(1);
    await page.clock.fastForward(13_000);
    await expect(page.getByText('This is taking longer than it should.')).toBeVisible();
    hold = false;
    await page.getByRole('button', { name: 'Reload' }).click();
    await expect(recent(page).first()).toBeVisible({ timeout: 30_000 });
  });

  test('part of the app that never arrives leaves a way out', async ({ page }) => {
    await page.clock.install();
    await page.route(/_astro\/App\.[^/]*\.js/, (r) => r.abort());
    await page.goto('app/');
    await page.clock.fastForward(13_000);
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    await page.unroute(/_astro\/App\.[^/]*\.js/);
    await page.getByRole('button', { name: 'Reload' }).click();
    await expect(recent(page).first()).toBeVisible({ timeout: 30_000 });
  });

  test('storage that never answers: the demo opens all the same', async ({ page }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => ({}) as IDBOpenDBRequest;
    });
    await openDemo(page);
    await expect(cover(page)).toHaveCount(0);
  });

  test('a journal the browser does not hand over: says so, and does not pretend it is gone', async ({ page }) => {
    await ownJournal(page);
    await page.reload();
    await expect(rows(page)).toHaveCount(1, { timeout: 30_000 });
    await page.addInitScript(() => {
      if (sessionStorage.getItem('broken') === 'no') return;
      IDBObjectStore.prototype.get = () => {
        throw new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError');
      };
    });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('Your journal could not be opened');
    await expect(page.getByText('PocketLedger has not changed or deleted anything.')).toBeVisible();
    await expect(cover(page)).toHaveCount(0);
    await expect(page.getByText('Demo data.')).toHaveCount(0);
    await page.evaluate(() => sessionStorage.setItem('broken', 'no'));
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(rows(page).first()).toContainText('Corner shop', { timeout: 30_000 });
  });

  test('a full device still opens the journal', async ({ page }) => {
    await ownJournal(page);
    await page.addInitScript(() => {
      const begin = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode, options) {
        if (mode === 'readwrite') throw new DOMException('Quota exceeded', 'QuotaExceededError');
        return begin.call(this, stores, mode, options);
      };
    });
    await page.reload();
    await expect(rows(page).first()).toContainText('Corner shop', { timeout: 30_000 });
  });
});
