// Home, the simple entry form with few and many accounts, symbols, and the panel beside the page.
import { expect, test, type Page } from '@playwright/test';
import { allFields, fits, go, newEntry, noAxeViolations, openDemo, openFiles, rows, settled, source } from './helpers';

const dialog = (page: Page, name = 'New transaction') => page.getByRole('dialog', { name });
const pressed = (page: Page, group: string) => dialog(page).getByRole('group', { name: group }).getByRole('button', { pressed: true });

/** A household with more cards and accounts than fit on the form. */
const CARDS = ['everyday visa', 'travel', 'store', 'business'];
const BANKS = ['joint checking', 'my checking', 'bills', 'holiday savings', 'business'];
const CATS = ['food:groceries', 'food:dining', 'food:school lunches', 'home:rent', 'home:internet', 'transport:fuel', 'transport:bus', 'extras:gifts', 'extras:travel', 'extras:book club'];
const HOUSE =
  [...CARDS.map((c) => `liabilities:cards:${c}`), ...BANKS.map((b) => `assets:bank:${b}`), 'assets:wallet', 'income:pay', ...CATS.map((c) => `expenses:${c}`)].map((a) => `account ${a}\n`).join('') +
  '\n2026-12-01 Corner Shop\n    expenses:food:groceries   $20.00\n    liabilities:cards:everyday visa\n' +
  '\n2026-12-02 Corner Shop\n    expenses:food:groceries   $31.00\n    liabilities:cards:everyday visa\n' +
  '\n2026-12-03 Landlord\n    expenses:home:rent   $900.00\n    assets:bank:joint checking\n' +
  '\n2026-12-04 Big Shop\n    expenses:food:groceries   $40.00\n    expenses:extras:gifts   $10.00\n    liabilities:cards:everyday visa\n' +
  '\n2026-12-05 Employer\n    assets:bank:joint checking   $2000.00\n    income:pay\n';

test('Home adds up to what the other pages say', async ({ page }) => {
  await openDemo(page);
  await go(page, 'home');
  await settled(page);
  const main = page.locator('main');
  const worth = await main.getByRole('region', { name: 'Net worth' }).locator('.big').innerText();
  const left = await main.getByRole('region', { name: /^(Left to spend|Over budget)$/ }).locator('.mid').innerText();
  const spent = (await main.getByRole('region', { name: 'Where it went' }).locator('.note').innerText()).split(' ')[0]!;
  await expect(main.getByRole('region', { name: 'Recent' }).getByRole('button').first()).toBeVisible();
  await noAxeViolations(page);
  await go(page, 'reports');
  await settled(page);
  await expect(page.locator('main .hero')).toHaveText(worth);
  await go(page, 'budget');
  await settled(page);
  await expect(page.locator('main .summary .big').first()).toContainText(left);
  await go(page, 'transactions');
  await expect(page.locator('main .sums')).toContainText(spent);
  // Reports has no place in the phone's bar: Home leads there, and back.
  await go(page, 'home');
  await page.getByRole('link', { name: 'All reports' }).locator('visible=true').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
});

test('adding what was spent takes an amount, a name and a tap', async ({ page }) => {
  await openDemo(page);
  await newEntry(page).click();
  const d = dialog(page);
  await expect(d.getByRole('textbox', { name: 'Amount' })).toBeFocused();
  await expect(d.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await d.getByRole('textbox', { name: 'Amount' }).fill('64.2');
  await expect(d.getByText('Say who it went to')).toBeVisible();
  // A known shop fills in what it was for last time, and leaves the amount alone.
  await d.getByRole('combobox', { name: 'Who' }).fill('Farmers');
  await page.getByRole('option', { name: 'Farmers Market' }).click();
  await expect(d.getByText(/^Filled in like last time, on /)).toBeVisible();
  await expect(pressed(page, 'What for')).toHaveText('Groceries');
  await expect(pressed(page, 'Paid with')).toHaveText('Credit card');
  await expect(d.locator('.preview')).toHaveText(/^\d{4}-\d\d-\d\d Farmers Market\n {4}expenses:groceries +\$64\.20\n {4}liabilities:credit card$/);
  await d.getByRole('group', { name: 'Paid with' }).getByRole('button', { name: 'Cash' }).click();
  await noAxeViolations(page, 'dialog');
  await fits(page, 'the form');
  await d.getByRole('button', { name: 'Add $64.20' }).click();
  await expect(d).toBeHidden();
  await expect(rows(page).filter({ hasText: 'Farmers Market' }).first()).toContainText(/Groceries, cash\s*64\.20/);
});

test('money received and moved are written the right way round', async ({ page }) => {
  await openDemo(page);
  await newEntry(page).click();
  const d = dialog(page);
  await d.getByRole('button', { name: 'Received' }).click();
  await d.getByRole('textbox', { name: 'Amount' }).fill('€12,50');
  await d.getByRole('combobox', { name: 'Who' }).fill('Neighbour');
  await d.getByRole('group', { name: 'Where from' }).getByRole('button', { name: 'Interest' }).click();
  await d.getByRole('group', { name: 'Paid into' }).getByRole('button', { name: 'Cash', exact: true }).click();
  await expect(d.locator('.preview')).toHaveText(/Neighbour\n {4}assets:cash +€12\.50\n {4}income:interest$/);
  await d.getByRole('button', { name: 'Moved' }).click();
  // What is still true stays: the money went into cash.
  await expect(pressed(page, 'To')).toHaveText('Cash');
  await d.getByRole('combobox', { name: 'Description' }).fill('ATM');
  await d.getByRole('combobox', { name: 'Currency' }).selectOption('$');
  await d.getByRole('textbox', { name: 'Amount' }).fill('40');
  await d.getByRole('group', { name: 'From' }).getByRole('button', { name: 'Cash', exact: true }).click();
  await expect(d.getByText('Choose two different accounts')).toBeVisible();
  await d.getByRole('group', { name: 'From' }).getByRole('button', { name: 'Checking' }).click();
  await d.getByRole('button', { name: 'Add $40.00' }).click();
  await expect(d).toBeHidden();
  await expect(rows(page).filter({ hasText: 'ATM' }).first()).toContainText('Checking to cash');
});

test('many cards and categories: the usual ones first, all of them searchable, new ones named as typed', async ({ page }) => {
  await openFiles(page, { 'main.journal': HOUSE });
  await newEntry(page).click();
  const d = dialog(page);
  const what = d.getByRole('group', { name: 'What for' });
  await expect(what.getByRole('button')).toHaveCount(8);
  await expect(what.getByRole('button').first()).toHaveText('Groceries');
  // The same word in two places is told apart by the group it is in; nothing is renamed or guessed.
  await d.getByRole('button', { name: 'All 10 accounts' }).click();
  const with_ = dialog(page, 'Paid with');
  await expect(with_.getByRole('button', { name: /^Business, cards/ })).toContainText('liabilities:cards:business');
  await expect(with_.getByRole('button', { name: /^Everyday visa/ })).toContainText('-$101.00');
  await noAxeViolations(page);
  await with_.getByLabel('Find an account').fill('travel');
  // The card, a category (found by searching only), and the two places a new account could go.
  await expect(with_.getByRole('button', { name: /travel/i })).toHaveText([/^\s*Travel, cards/, /^\s*Travel, extras/, /assets:travel/, /liabilities:travel/]);
  await with_.getByRole('button', { name: /^Travel, cards/ }).click();
  await expect(with_).toBeHidden();
  await expect(pressed(page, 'Paid with')).toHaveText('Travel, cards');

  await d.getByRole('button', { name: 'All 10 categories' }).click();
  const cats = dialog(page, 'What for');
  expect((await cats.getByRole('heading', { level: 3 }).allInnerTexts()).sort()).toEqual(['Extras', 'Food', 'Home', 'Transport']);
  await expect(cats.getByRole('listitem').first()).toContainText('Groceries');
  await cats.getByLabel('Find a category').fill('extras:pets');
  await expect(cats.getByRole('button', { name: 'Use “extras:pets” as a new account' })).toBeVisible();
  await cats.getByLabel('Find a category').fill('Vet');
  await cats.getByRole('button', { name: 'Use “expenses:Vet” as a new account' }).click();
  await expect(pressed(page, 'What for')).toHaveAccessibleName('Vet');
  await d.getByRole('textbox', { name: 'Amount' }).fill('80');
  await d.getByRole('combobox', { name: 'Who' }).fill('Dr Paws');
  await d.getByRole('button', { name: 'Add $80.00' }).click();
  await expect(d).toBeHidden();
  expect(await source(page, 'main.journal')).toMatch(/Dr Paws\n {4}expenses:Vet +\$80\.00\n {4}liabilities:cards:travel\n/);
});

test('a journal in another language, without account types, can still use the form', async ({ page }) => {
  await openFiles(page, { 'main.journal': '2026-12-01 Markt\n    Ausgaben:Essen   20,00 EUR\n    Aktiva:Bank\n' });
  // Home says why it has no figures instead of showing zeros.
  await go(page, 'home');
  await expect(page.getByRole('region', { name: 'Which accounts are which?' })).toContainText('account Ausgaben  ; type: …');
  await expect(page.locator('main .recent li button')).toHaveCount(1);
  await expect(page.locator('main .worth')).toHaveCount(0);
  await newEntry(page).click();
  const d = dialog(page);
  await d.getByRole('textbox', { name: 'Amount' }).fill('7,5');
  await d.getByRole('combobox', { name: 'Who' }).fill('Kiosk');
  await d.getByRole('button', { name: 'Other categories' }).click();
  await dialog(page, 'What for').getByRole('button', { name: /^Essen/ }).click();
  await d.getByRole('button', { name: 'Other account' }).click();
  await dialog(page, 'Paid with').getByRole('button', { name: /^Bank/ }).click();
  await d.getByRole('button', { name: 'Add 7,50 EUR' }).click();
  await expect(d).toBeHidden();
  expect(await source(page, 'main.journal')).toMatch(/Kiosk\n {4}Ausgaben:Essen +7,50 EUR\n {4}Aktiva:Bank\n/);
});

test('a phone’s Back leaves the list of accounts, not the form', async ({ page }) => {
  await openDemo(page);
  await newEntry(page).click();
  const d = dialog(page);
  await d.getByRole('textbox', { name: 'Amount' }).fill('5');
  await d.getByRole('button', { name: /accounts$/ }).click();
  await expect(dialog(page, 'Paid with')).toBeVisible();
  await page.goBack();
  await expect(dialog(page, 'Paid with')).toBeHidden();
  await expect(d).toBeVisible();
  await d.getByRole('button', { name: /^All \d+ categories$/ }).click();
  await page.keyboard.press('Escape');
  await expect(dialog(page, 'What for')).toBeHidden();
  await expect(d.getByRole('textbox', { name: 'Amount' })).toHaveValue('5');
});

test('splitting keeps the total, and a shop that was split last time says so', async ({ page }) => {
  await openFiles(page, { 'main.journal': HOUSE });
  await newEntry(page).click();
  const d = dialog(page);
  await d.getByRole('textbox', { name: 'Amount' }).fill('50');
  await d.getByRole('combobox', { name: 'Who' }).fill('Big Shop');
  await d.getByRole('textbox', { name: 'Amount' }).focus();
  await expect(d.getByText(/^Last time, on .+, this had 3 lines\./)).toBeVisible();
  await d.getByRole('group', { name: 'What for' }).getByRole('button', { name: 'Groceries' }).click();
  await d.getByRole('button', { name: 'Split between categories' }).click();
  await expect(d.getByRole('combobox', { name: 'Account 3' })).toHaveValue('liabilities:cards:everyday visa');
  await expect(d.getByRole('textbox', { name: 'Amount 3' })).toHaveValue('-50');
  await d.getByRole('textbox', { name: 'Amount 1' }).fill('35');
  await d.getByRole('combobox', { name: 'Account 2' }).fill('expenses:extras:gifts');
  await expect(d.getByText('The blank amount will be $15.00')).toBeVisible();
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(d).toBeHidden();
  expect(await source(page, 'main.journal')).toMatch(/Big Shop\n {4}expenses:food:groceries +\$35\.00\n {4}expenses:extras:gifts\n {4}liabilities:cards:everyday visa +\$-50\.00/);
});

test('the simple form, all fields and the text carry each other’s changes', async ({ page }) => {
  await openDemo(page);
  await newEntry(page).click();
  const d = dialog(page);
  await d.getByRole('textbox', { name: 'Amount' }).fill('9');
  await d.getByRole('combobox', { name: 'Who' }).fill('Somewhere');
  await d.getByRole('group', { name: 'What for' }).getByRole('button', { name: 'Coffee' }).click();
  await allFields(d);
  await expect(d.getByRole('combobox', { name: 'Account 1' })).toHaveValue('expenses:coffee');
  await d.getByRole('textbox', { name: 'Amount 1' }).fill('11');
  await d.getByRole('button', { name: 'Fewer fields' }).click();
  await expect(d.getByRole('textbox', { name: 'Amount' })).toHaveValue('11');
  await d.getByRole('button', { name: 'Edit as text' }).click();
  const text = d.getByRole('textbox', { name: 'Journal text' });
  await text.fill((await text.inputValue()).replace('expenses:coffee', 'expenses:dining'));
  await d.getByRole('button', { name: 'Form', exact: true }).click();
  await expect(pressed(page, 'What for')).toHaveText('Dining');
});

test('on a wide screen an entry opens beside the list, which stays in use', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'phones have no room beside the page');
  await openDemo(page);
  await rows(page).nth(1).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => [scrollY, document.querySelector('dialog:modal')])).toEqual([0, null]);
  const second = (await rows(page).nth(3).locator('.title').innerText()).trim();
  await rows(page).nth(3).click();
  await expect(page.getByRole('dialog', { name: second })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  // The form takes the same place; what was typed is kept when an entry is opened instead.
  await newEntry(page).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await dialog(page).getByRole('textbox', { name: 'Amount' }).fill('3');
  await rows(page).nth(1).click();
  await expect(dialog(page)).toBeHidden();
  await newEntry(page).click();
  await expect(dialog(page).getByRole('textbox', { name: 'Amount' })).toHaveValue('3');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('an account’s symbol can be changed, on this device only', async ({ page }) => {
  await openDemo(page);
  await go(page, 'account/expenses:rent');
  await page.getByRole('button', { name: 'Change the symbol of Rent' }).click();
  const d = dialog(page, 'Symbol for Rent');
  await expect(d.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await noAxeViolations(page, 'dialog');
  await d.getByRole('button', { name: 'First letter, R' }).click();
  await d.getByRole('button', { name: 'Pink' }).click();
  await d.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('main .pic')).toHaveText('R');
  await page.getByRole('button', { name: 'Change the symbol of Rent' }).click();
  await d.getByRole('button', { name: /^Back to automatic/ }).click();
  await expect(d.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-pressed', 'true');
});
