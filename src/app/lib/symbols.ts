// The small picture next to an account. Nothing is guessed: a picture is used only when the last part of
// the account's name IS one of the words below, or when the person chose one. Anything else shows its
// own first letter. Choices are a preference of this device and are never written into the journal.

export const HUES = ['blue', 'green', 'orange', 'purple', 'yellow', 'cyan', 'pink', 'brown', 'grey'] as const;
export type Hue = (typeof HUES)[number];
/** `icon` is a name in Icon.svelte; without one the letter is shown. */
export interface Sym {
  icon: string;
  letter: string;
  hue: Hue | 'in';
}
/** What a person picked for an account: a symbol, or '' for the letter. */
export interface Choice {
  icon: string;
  hue: Hue;
}

const w = (icon: string, hue: Hue, words: string) => words.split(',').map((x) => [x, { icon, hue }] as const);
const SPENDING = new Map<string, Choice>([
  ...w('home', 'blue', 'rent,mortgage,home,house,housing'),
  ...w('cart', 'green', 'groceries,grocery,supermarket'),
  ...w('utensils', 'orange', 'food,dining,dining out,eating out,restaurant,restaurants,takeaway,takeout'),
  ...w('coffee', 'brown', 'coffee,cafe,cafes'),
  ...w('zap', 'purple', 'utilities,electricity,energy,power'),
  ...w('train', 'yellow', 'transport,transportation,transit,public transport,public transit,train,trains,bus,metro,commute,commuting'),
  ...w('car', 'yellow', 'car,cars,auto,fuel,petrol,parking,taxi,taxis'),
  ...w('repeat', 'cyan', 'subscriptions,subscription,streaming'),
  ...w('gift', 'pink', 'gifts,gift,donations,charity,giving'),
  ...w('phone', 'cyan', 'phone,mobile,cell phone'),
  ...w('plane', 'cyan', 'travel,vacation,vacations,holiday,holidays,flights'),
  ...w('heart', 'pink', 'health,healthcare,medical,doctor,doctors,dentist,pharmacy,medicine'),
  ...w('shirt', 'purple', 'clothes,clothing'),
  ...w('school', 'blue', 'education,school,tuition'),
  ...w('ticket', 'orange', 'entertainment,fun,movies,cinema'),
  ...w('paw', 'brown', 'pets,pet'),
  ...w('child', 'pink', 'children,kids,childcare,baby'),
  ...w('work', 'grey', 'work,office'),
  ...w('umbrella', 'blue', 'insurance'),
]);
const EARNING = new Map<string, Choice>([
  ...w('work', 'green', 'salary,wages,pay,paycheck'),
  ...w('trend', 'green', 'interest,dividends,capital gains,gains'),
]);
/** Where money is kept: the last part of the name, or the group it is in ("liabilities:cards:travel"). */
const KEEPING = new Map<string, string>([
  ...['card', 'cards', 'credit card', 'credit cards'].map((x) => [x, 'card'] as const),
  ...['bank', 'banks', 'checking', 'savings', 'current account'].map((x) => [x, 'bank'] as const),
  ...['cash', 'wallet'].map((x) => [x, 'cash'] as const),
]);

/** What a person can choose from. */
export const CHOICES = [...new Set([...SPENDING.values()].map((c) => c.icon)), 'card', 'bank', 'cash', 'trend'];

/** `type` is hledger's own (X spending, R income, A, C and L money); null when it has none. */
export function symbolOf(account: string, type: string | null, chosen?: Choice | null): Sym {
  const parts = account.toLowerCase().split(':');
  const last = parts[parts.length - 1]!;
  const letter = (account.split(':').pop() ?? '').trim().charAt(0).toUpperCase() || '?';
  if (chosen) return { icon: chosen.icon, letter, hue: chosen.hue };
  const money = type !== null && 'ACL'.includes(type);
  const c = type === 'R' ? EARNING.get(last) : money ? undefined : SPENDING.get(last);
  if (c) return { icon: c.icon, letter, hue: c.hue };
  if (money) return { icon: KEEPING.get(last) ?? KEEPING.get(parts[parts.length - 2] ?? '') ?? '', letter, hue: 'grey' };
  return { icon: '', letter, hue: 'grey' };
}
