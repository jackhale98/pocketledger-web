// A made-up household's bank statement, as messy as real ones: terminals, towns, reference numbers, cut-off names,
// shops that sell everything, shops visited once. Same seed, same journal.
import type { Example } from '../../src/lib/learn/memory';

const SHOPS: [name: string, bank: string[], where: [category: string, share: number][], price: [number, number], visits: number][] = [
  ['Corner Cafe', ['SQ *CORNER CAFE', 'SQ *CORNER CAFE PORTLAND OR'], [['expenses:coffee', 1]], [3, 9], 90],
  ['Blue Bottle', ['BLUE BOTTLE COFFEE', 'TST* BLUE BOTTLE COF'], [['expenses:coffee', 1]], [4, 12], 25],
  ['Trader Joe’s', ["TRADER JOE'S #146 PORTLAND OR", 'TRADER JOE S #211'], [['expenses:groceries', 1]], [20, 140], 80],
  ['Green Market', ['GREEN MARKET INC', 'POS DEBIT GREEN MARKET'], [['expenses:groceries', 1]], [10, 90], 60],
  ['Costco', ['COSTCO WHSE #0123', 'COSTCO WHSE #0123 PORTLAND OR'], [['expenses:groceries', 0.85], ['expenses:household', 0.15]], [60, 320], 24],
  ['Costco Gas', ['COSTCO GAS #0123'], [['expenses:fuel', 1]], [30, 70], 24],
  ['Amazon', ['AMZN Mktp US*{ref}', 'Amazon.com*{ref} Amzn.com/bill WA'], [['expenses:household', 0.4], ['expenses:books', 0.25], ['expenses:clothes', 0.2], ['expenses:gifts', 0.15]], [6, 150], 60],
  ['Target', ['TARGET 00012345 PORTLAND OR'], [['expenses:household', 0.6], ['expenses:clothes', 0.4]], [10, 130], 22],
  ['Shell', ['SHELL OIL 5744{ref}', 'SHELL SERVICE STATION'], [['expenses:fuel', 1]], [30, 75], 26],
  ['Chevron', ['CHEVRON 0093{ref}'], [['expenses:fuel', 1]], [30, 75], 9],
  ['Netflix', ['NETFLIX.COM', 'Netflix.com 866-579-7172 CA'], [['expenses:subscriptions', 1]], [15.49, 15.49], 24],
  ['Spotify', ['Spotify USA', 'SPOTIFY P1{ref}'], [['expenses:subscriptions', 1]], [10.99, 10.99], 24],
  ['City Power', ['CITY POWER & LIGHT WEB PMT', 'CITYPOWER BILLPAY'], [['expenses:utilities', 1]], [60, 190], 24],
  ['Water Bureau', ['PORTLAND WATER BUREAU'], [['expenses:utilities', 1]], [40, 90], 8],
  ['Fiber Net', ['FIBERNET INTERNET SVC'], [['expenses:utilities', 1]], [55, 55], 24],
  ['Rent', ['ZELLE TO OAK STREET PROPERTIES', 'Zelle payment to Oak Street Prop'], [['expenses:rent', 1]], [1650, 1650], 24],
  ['Babysitter', ['ZELLE TO MARIA L', 'Zelle payment to Maria L'], [['expenses:childcare', 1]], [60, 140], 20],
  ['Walgreens', ['WALGREENS #7744', 'WALGREENS STORE 7744 PORTLAND'], [['expenses:health', 0.8], ['expenses:household', 0.2]], [5, 60], 18],
  ['CVS Pharmacy', ['CVS/PHARMACY #08812'], [['expenses:health', 1]], [5, 60], 9],
  ['Thai Basil', ['TST* THAI BASIL KITCHEN', 'THAI BASIL KITCH PORTLAND OR'], [['expenses:dining', 1]], [22, 70], 20],
  ['Pizza Corner', ['PIZZA CORNER PORTLAND OR'], [['expenses:dining', 1]], [18, 48], 14],
  ['TriMet', ['TRIMET HOP FASTPASS'], [['expenses:transport', 1]], [2.8, 100], 40],
  ['Uber', ['UBER *TRIP HELP.UBER.COM', 'UBER   *TRIP'], [['expenses:transport', 1]], [9, 48], 18],
  ['Uber Eats', ['UBER *EATS HELP.UBER.COM', 'UBER   *EATS'], [['expenses:dining', 1]], [18, 60], 16],
  ['Bookshop', ['POWELLS BOOKS INC'], [['expenses:books', 0.7], ['expenses:gifts', 0.3]], [8, 60], 12],
  ['Employer', ['ACME CORP PAYROLL PPD ID: {ref}'], [['income:salary', 1]], [-3200, -3200], 48],
  ['Savings interest', ['INTEREST PAYMENT'], [['income:interest', 1]], [-22, -8], 24],
  ['Transfer to savings', ['ONLINE TRANSFER TO SAV ...{ref}', 'Online Transfer to SAV'], [['assets:savings', 1]], [400, 400], 24],
];
const ONCE: [string, string][] = [
  ['HARBOR SEAFOOD GRILL', 'expenses:dining'], ['TST* NOODLE HOUSE', 'expenses:dining'], ['SUNRISE CAFE', 'expenses:dining'], ['ALPINE PHARMACY', 'expenses:health'],
  ['DR LEE DENTAL', 'expenses:health'], ['PORTLAND ART MUSEUM', 'expenses:fun'], ['REGAL CINEMAS 0344', 'expenses:fun'], ['ACE HARDWARE PORTLAND OR', 'expenses:household'], ['IKEA PORTLAND', 'expenses:household'],
  ['REI #44 PORTLAND', 'expenses:clothes'], ['ALASKA AIR 027{ref}', 'expenses:travel'], ['HOTEL MARLOW', 'expenses:travel'], ['GOODWILL PORTLAND', 'expenses:clothes'], ['FEDEX OFFICE', 'expenses:household'],
  ['STATE FARM INSURANCE', 'expenses:insurance'], ['PDX PARKING', 'expenses:transport'], ['KITCHEN KABOODLE', 'expenses:household'], ['FRED MEYER FUEL #9', 'expenses:fuel'], ['SQ *FARM STAND', 'expenses:groceries'], ['WHOLEFDS PTL 10148', 'expenses:groceries'],
];

/** `typed`: the share a person typed by hand, with the shop's own name. */
export function household(seed: number, typed = 0.25): Example[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const ref = () => Math.floor(rnd() * 1e9).toString(36).toUpperCase();
  const cents = (n: number) => Math.round(n * 100) / 100;
  const out: Example[] = [];
  const when = () => new Date(Date.UTC(2025, 0, 1) + Math.floor(rnd() * 730) * 86_400_000).toISOString().slice(0, 10);
  for (const [name, bank, where, [lo, hi], visits] of SHOPS)
    for (let i = 0; i < visits; i++) {
      let r = rnd();
      const category = where.find(([, share]) => (r -= share) < 0)?.[0] ?? where[0]![0];
      const text = (rnd() < typed ? name : bank[Math.floor(rnd() * bank.length)]!).replace('{ref}', ref);
      const card = !/^(assets|income)/.test(category) && rnd() < 0.7;
      out.push({ text, account: card ? 'liabilities:card' : 'assets:checking', category, commodity: '$', amount: -cents(lo + rnd() * (hi - lo)), date: when() });
    }
  for (const [text, category] of ONCE) out.push({ text: text.replace('{ref}', ref), account: 'liabilities:card', category, commodity: '$', amount: -cents(8 + rnd() * 120), date: when() });
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
