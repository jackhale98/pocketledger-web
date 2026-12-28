// The bank connection, against a pretend SimpleFIN.
import { expect, test, type Page } from '@playwright/test';
import { fits, go, noAxeViolations, openFiles, rows, source } from './helpers';

// WebKit sends a page's requests on through its service worker, past page.route and out to the real network.
test.use({ serviceWorkers: 'block' });

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const noon = (ago: number) => Date.parse(`${day(ago)}T12:00:00Z`) / 1000;

interface Entry { id: string; ago: number; amount: string; description: string; payee?: string }
class FakeBank {
  asked: URL[] = [];
  claims = 0;
  status = 200;
  messages: string[] = [];
  checking: Entry[] = [
    { id: 'T1', ago: 12, amount: '-42.10', description: 'GREEN MARKET #113', payee: 'Green Market' },
    { id: 'T2', ago: 9, amount: '-200.00', description: 'CARD PAYMENT' },
    { id: 'T3', ago: 6, amount: '-18.00', description: 'CITY CINEMA 22' },
  ];
  // The same ids as in the other account, which SimpleFIN allows.
  card: Entry[] = [
    { id: 'T1', ago: 20, amount: '-65.40', description: 'BOOKSHOP; DOWNTOWN' },
    { id: 'T2', ago: 8, amount: '200.00', description: 'PAYMENT THANK YOU' },
  ];
  balances = { checking: '739.90', card: '-165.40' };
  constructor(readonly page: Page) {}
  async start() {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization' };
    await this.page.route('https://beta-bridge.simplefin.org/**', (r) => {
      const q = r.request();
      const url = new URL(q.url());
      if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
      if (url.pathname.includes('/claim/')) return this.claims++ ? r.fulfill({ status: 403, headers, body: 'Forbidden' }) : r.fulfill({ headers, body: 'https://user:pass@beta-bridge.simplefin.org/simplefin' });
      this.asked.push(url);
      if (this.status !== 200) return r.fulfill({ status: this.status, headers, json: { errlist: [{ code: 'gen.auth', msg: 'Forbidden' }] } });
      expect(q.headers().authorization).toBe(`Basic ${btoa('user:pass')}`);
      const [from, to] = [Number(url.searchParams.get('start-date')), Number(url.searchParams.get('end-date'))];
      expect(to - from).toBeLessThanOrEqual(45 * 86_400); // it complains about more
      const account = (id: string, name: string, balance: string, entries: Entry[]) => ({
        id, name, conn_id: 'C', currency: 'USD', balance, 'balance-date': noon(0),
        transactions: entries.map((e) => ({ id: e.id, posted: noon(e.ago), amount: e.amount, description: e.description, ...(e.payee ? { payee: e.payee } : {}) })).filter((t) => t.posted >= from && t.posted < to),
      });
      return r.fulfill({ headers, json: {
        errlist: this.messages.map((msg) => ({ code: 'con.auth', msg })),
        connections: [{ conn_id: 'C', name: 'River Bank' }],
        accounts: [account('ACT-1', 'Everyday Checking (4417)', this.balances.checking, this.checking), account('ACT-2', 'Travel Visa (9001)', this.balances.card, this.card), { id: 'P', name: 'Air miles', conn_id: 'C', currency: 'https://miles.test/x', balance: '1200', 'balance-date': noon(0), transactions: [] }],
      } });
    });
  }
}

// The groceries were typed the day before the bank had them.
const JOURNAL = `; our house
${day(60)} * Opening balances
    assets:checking     $1000.00
    equity:opening balances

${day(13)} Market
    expenses:food         $42.10  ; veg
    assets:checking
`;
const TOKEN = btoa('https://beta-bridge.simplefin.org/simplefin/claim/ABC');
const sheet = (page: Page) => page.getByRole('dialog');

async function toAccounts(page: Page) {
  const bank = new FakeBank(page);
  await bank.start();
  await openFiles(page, { 'main.journal': JOURNAL });
  await go(page, 'import');
  await page.getByRole('button', { name: 'Connect your bank' }).click();
  await sheet(page).getByLabel('Setup token').fill(TOKEN);
  await sheet(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sheet(page).getByRole('combobox', { name: 'Account for Everyday Checking (4417)' })).toHaveValue('assets:checking');
  return bank;
}
async function connected(page: Page) {
  const bank = await toAccounts(page);
  await sheet(page).getByRole('combobox', { name: 'Account for Travel Visa (9001)' }).fill('liabilities:visa');
  await page.keyboard.press('Escape');
  await sheet(page).getByLabel('Bring in entries from').fill(day(30));
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Already in your journal' })).toBeVisible();
  return bank;
}
const entry = (page: Page, text: string | RegExp) => page.locator('main .rows li').filter({ hasText: text });

test('connect a bank: entries typed already are matched, a transfer is one entry, and the balances agree', async ({ page }) => {
  const bank = await toAccounts(page);
  await expect(sheet(page).getByRole('combobox', { name: 'Account for Travel Visa (9001)' })).toHaveValue('liabilities:travel visa');
  await expect(sheet(page).getByText('Air miles')).toHaveCount(0);
  await noAxeViolations(page, 'dialog[open]');
  await fits(page, 'choosing accounts');
  await sheet(page).getByLabel('Bring in entries from').fill(day(30));
  await sheet(page).getByRole('button', { name: 'Save' }).click();

  // One typed, one transfer from two sides, two new.
  await expect(entry(page, 'Market')).toContainText('At the bank: Green Market');
  await expect(entry(page, 'CARD PAYMENT')).toContainText('Transfer to travel visa');
  await expect(entry(page, 'PAYMENT THANK YOU')).toHaveCount(0);
  await expect(entry(page, 'BOOKSHOP, DOWNTOWN')).toContainText('Choose a category');
  await expect(entry(page, 'Opening balance')).toContainText('-$300.00');
  await expect(page.getByText('Will match the bank once these are in')).toHaveCount(2);
  await noAxeViolations(page, 'main');
  await fits(page, 'the bank entries');

  await entry(page, 'CITY CINEMA').getByRole('button', { name: 'Choose a category' }).click();
  await page.getByRole('combobox', { name: 'Category' }).fill('expenses:fun');
  await page.getByRole('button', { name: 'Set category' }).click();
  await expect(entry(page, 'CITY CINEMA').getByRole('button', { name: 'fun' })).toBeVisible();
  await page.getByRole('button', { name: 'Add 3 and match 1' }).click();
  await expect(page.getByText('Added 3, matched 1')).toBeVisible();
  await expect(page.getByText('Nothing new.')).toBeVisible();
  await expect(page.getByText('Matches the bank', { exact: true })).toHaveCount(2);
  // Three months to connect; the rest came from what was kept.
  expect(bank.asked).toHaveLength(2);

  const text = await source(page, 'main.journal');
  expect(text).toContain(`${day(13)} * Market\n    expenses:food         $42.10  ; veg\n    assets:checking  ; bank-id: T1\n`);
  expect(text).toMatch(new RegExp(`${day(9)} \\* CARD PAYMENT\\n    assets:checking .*\\$-200.00  ; bank-id: T2\\n    liabilities:travel visa .*\\$200.00  ; bank-id: T2\\n`));
  expect(text).toMatch(new RegExp(`${day(31)} \\* Opening balance\\n    liabilities:travel visa .*\\$-300.00\\n    equity:opening balances`));
  expect(text).toContain('expenses:fun');
  expect(await source(page, 'import/simplefin.csv.rules')).toContain('if %description CITY CINEMA\n  account2 expenses:fun\n');
  // The connection is not in the journal's files.
  expect(text + (await source(page, 'import/simplefin.csv.rules'))).not.toContain('user:pass');

  // Another visit: the bank has one more, and the rule knows it.
  bank.checking.push({ id: 'T9', ago: 1, amount: '-9.00', description: 'CITY CINEMA 7' });
  bank.balances.checking = '730.90';
  await page.reload();
  await go(page, 'transactions');
  await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
  await go(page, 'import');
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(entry(page, 'CITY CINEMA 7').getByRole('button', { name: 'Fun', exact: true })).toBeVisible();
  await go(page, 'transactions');
  await page.getByRole('link', { name: '1 new from your bank' }).click();
  await page.getByRole('button', { name: 'Add 1', exact: true }).click();
  await expect(page.getByText('Matches the bank', { exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect(entry(page, 'CITY CINEMA 7')).toBeVisible();
});

test('leave one out, keep a look-alike apart, and disconnect', async ({ page }) => {
  const bank = await connected(page);
  await entry(page, 'BOOKSHOP').getByRole('button', { name: 'Choose a category' }).click();
  await page.getByRole('button', { name: 'Never add this one' }).click();
  await expect(entry(page, 'BOOKSHOP')).toHaveCount(0);
  await entry(page, 'Market').getByRole('button', { name: 'Not the same' }).click();
  await expect(page.getByRole('heading', { name: 'Already in your journal' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: /Add Green Market/ }).uncheck();
  await page.getByRole('button', { name: 'Add 2', exact: true }).click();
  await expect(entry(page, 'Green Market')).toBeVisible(); // not ticked: still waiting
  await expect(entry(page, 'BOOKSHOP')).toHaveCount(0);
  expect(await source(page, 'import/simplefin.csv.rules')).toContain('if %bank_account ^ACT-2$\n& %bank_id ^(T1)$\n  skip\n');

  await go(page, 'import');
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  await sheet(page).getByRole('button', { name: 'Disconnect your bank' }).click();
  await sheet(page).getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Connect your bank' })).toBeVisible();
  expect(bank.asked).toHaveLength(2);
});

test('what goes wrong is said, and nothing fetched is lost', async ({ page }) => {
  const bank = await connected(page);
  bank.messages = ['River Bank <b>needs</b> you to sign in again'];
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText('River Bank <b>needs</b> you to sign in again')).toBeVisible();
  bank.status = 403;
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByRole('alert')).toContainText('no longer accepts this connection');
  await expect(entry(page, 'CITY CINEMA')).toBeVisible();
  await page.getByRole('button', { name: 'Connect again' }).click();
  await sheet(page).getByLabel('Setup token').fill('nonsense');
  await sheet(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sheet(page).getByRole('alert')).toContainText("isn't a SimpleFIN setup token");
  await sheet(page).getByLabel('Setup token').fill(TOKEN);
  await sheet(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sheet(page).getByRole('alert')).toContainText('already used');
});

test('the same bank entry added on two devices is pointed out, and a copy of an entry is not taken for one', async ({ page }) => {
  const bank = new FakeBank(page);
  await bank.start();
  const one = (what: string) => `\n${day(6)} * CITY CINEMA 22\n    assets:checking      $-18.00  ; bank-id: T3\n    ${what}\n`;
  await openFiles(page, { 'main.journal': JOURNAL + one('expenses:fun') + one('expenses:movies') + `\n${day(12)} * Partner's market\n    expenses:food      $42.10\n    assets:checking  ; bank-id: THEIRS\n` });
  await go(page, 'transactions');
  await rows(page).filter({ hasText: 'CITY CINEMA' }).first().click();
  await page.getByRole('button', { name: 'Duplicate' }).click();
  await page.getByRole('button', { name: /^(Save|Add)/ }).last().click();
  await expect(rows(page).filter({ hasText: 'CITY CINEMA' })).toHaveCount(3);
  expect((await source(page, 'main.journal')).match(/bank-id/g)).toHaveLength(3);

  await go(page, 'import');
  await page.getByRole('button', { name: 'Connect your bank' }).click();
  await sheet(page).getByLabel('Setup token').fill(TOKEN);
  await sheet(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await sheet(page).getByLabel('Bring in entries from').fill(day(30));
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('In your journal twice')).toBeVisible();
  await expect(entry(page, 'CITY CINEMA')).toHaveCount(0); // it is there already
  // A partner's own connection brought this one, under another id.
  await page.getByRole('checkbox', { name: /^Add .* opening|opening balance/ }).uncheck();
  await expect(entry(page, "Partner's market")).toContainText('At the bank: Green Market');
  await page.getByRole('button', { name: /match 1$/ }).click();
  await expect(entry(page, "Partner's market")).toHaveCount(0);
  expect(await source(page, 'main.journal')).toContain('    assets:checking  ; bank-id: THEIRS, bank-id: T1\n');
  await go(page, 'import');
  await page.getByRole('button', { name: 'Show them' }).click();
  await expect(rows(page)).toHaveCount(2);
});

test('suggestions, a split and a rule for entries from the bank', async ({ page }) => {
  const bank = new FakeBank(page);
  bank.checking.push({ id: 'T4', ago: 3, amount: '-31.75', description: 'GREEN MARKET #207' });
  await bank.start();
  const visits = [58, 50, 44, 37, 33].map((ago, i) => `${day(ago)} Green Market\n    expenses:food         $${20 + i}.00\n    assets:checking\n`).join('\n');
  await openFiles(page, { 'main.journal': `account expenses:books\naccount expenses:gifts\n\n${JOURNAL}\n${visits}` });
  await go(page, 'import');
  await page.getByRole('button', { name: 'Connect your bank' }).click();
  await sheet(page).getByLabel('Setup token').fill(TOKEN);
  await sheet(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await sheet(page).getByRole('combobox', { name: 'Account for Travel Visa (9001)' }).fill('liabilities:visa');
  await page.keyboard.press('Escape');
  await sheet(page).getByLabel('Bring in entries from').fill(day(30));
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(sheet(page)).toBeHidden();

  await entry(page, 'GREEN MARKET #207').getByRole('button', { name: /^Use Food for / }).click();
  await entry(page, 'BOOKSHOP').getByRole('button', { name: 'Choose a category' }).click();
  await page.getByRole('combobox', { name: 'Category' }).fill('expenses:books');
  await page.getByRole('button', { name: 'Split between categories' }).click();
  await page.getByRole('textbox', { name: 'Amount 1' }).fill('40');
  await page.getByRole('combobox', { name: 'Category 2' }).fill('expenses:gifts');
  await page.getByRole('button', { name: 'Set categories' }).click();
  await expect(entry(page, 'BOOKSHOP').getByRole('button', { name: 'Books and Gifts' })).toBeVisible();

  const panel = page.getByRole('region', { name: 'Remember for next time' });
  await expect(panel.getByRole('checkbox', { name: /^GREEN MARKET goes to Food/ })).toBeChecked();
  await panel.getByRole('button', { name: 'Make 1 rule' }).click();
  await expect(panel.getByRole('status')).toContainText('1 rule added to import/simplefin.csv.rules');
  await page.getByRole('button', { name: /^Add \d and match 1$/ }).click();
  await expect(page.getByText('Nothing new.')).toBeVisible();
  const text = await source(page, 'main.journal');
  expect(text).toMatch(/BOOKSHOP.*\n {4}liabilities:visa .*\$-65\.40 .*bank-id: T1\n {4}expenses:books +\$40(\.00)?\n {4}expenses:gifts +\$25\.40?\n/);
  expect(await source(page, 'import/simplefin.csv.rules')).toContain('if %description GREEN MARKET\n  account2 expenses:food\n');
});
