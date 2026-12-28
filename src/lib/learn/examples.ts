import type { AccountType, Txn } from '../contracts/engine';
import type { Example } from './memory';

/**
 * Past entries as a bank would have reported them: its account, the amount there, and where the money went or came
 * from. A transfer is two examples, one from each side. Entries hledger made up, and ones that move nothing in or
 * out of an account, teach nothing.
 */
export function examplesFrom(txns: Txn[], typeOf: (account: string) => AccountType | null): Example[] {
  const out: Example[] = [];
  for (const t of txns) {
    if (!t.source || t.generated || !t.description.trim()) continue;
    const lines = t.postings.filter((p) => !p.generated && p.type === 'regular' && p.amount.length === 1);
    const kind = lines.map((p) => typeOf(p.account));
    if (lines.length < 2 || kind.some((k) => !k || k === 'E' || k === 'V')) continue;
    const money = lines.filter((_, i) => 'ACL'.includes(kind[i]!));
    const other = lines.filter((_, i) => !'ACL'.includes(kind[i]!));
    const put = (bank: (typeof lines)[number], category: string) => {
      const a = bank.amount[0]!;
      if (/(^|:)unknown$/.test(category) || category === bank.account) return;
      out.push({ text: t.description, account: bank.account, category, commodity: a.commodity, amount: Number(a.quantity), date: t.date });
    };
    if (money.length === 1) {
      // A split entry counts for what most of it was for, if there is such a thing.
      const size = other.map((p) => Math.abs(Number(p.amount[0]!.quantity)));
      const most = size.indexOf(Math.max(...size));
      if (other.length === 1 || size[most]! >= 0.6 * size.reduce((a, b) => a + b, 0)) put(money[0]!, other[most]!.account);
    } else if (money.length === 2 && !other.length) {
      put(money[0]!, money[1]!.account);
      put(money[1]!, money[0]!.account);
    }
  }
  return out;
}
