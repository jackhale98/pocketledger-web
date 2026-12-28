// Per-device preferences (localStorage). Journals and tokens never live here.
import type { QueryOpts } from '$lib/contracts/engine';
import { setTaxYearStart } from '../lib/periods';
import type { Choice } from '../lib/symbols';

const KEY = 'pl:settings';

/** How amounts are shown: as written, at cost (-B), market value (-X/-V) or unrealized gain (--gain). */
export type Valuation = '' | 'cost' | 'value' | 'gain';

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  /** Currency for market value and gain (-X); '' = hledger's default valuation commodity (-V). */
  valueIn: string;
  valuation: Valuation;
  addTarget: 'root' | 'last' | string;
  dateOrder: boolean;
  showCleared: boolean;
  strictChecks: string[];
  perfOverlay: boolean;
  /** Blur every amount on screen (privacy in public). */
  hideAmounts: boolean;
  /** Always write whole account names ("expenses:food") instead of the last part. */
  fullNames: boolean;
  /** Open every file on the Sync page to show what changed in it. */
  showChanges: boolean;
  /** Suggest categories from the journal's past entries. */
  suggest: boolean;
  /** The symbols a person chose for accounts, by full account name. */
  symbols: Record<string, Choice>;
  /** First day of the tax or financial year, MM-DD ('01-01' = calendar year). */
  yearStart: string;
}

const defaults: Settings = {
  theme: 'system',
  valueIn: '',
  valuation: '',
  addTarget: 'root',
  dateOrder: false,
  showCleared: true,
  strictChecks: [],
  perfOverlay: false,
  hideAmounts: false,
  fullNames: false,
  showChanges: false,
  suggest: true,
  symbols: {},
  yearStart: '01-01',
};

function read(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    // Before valuation modes existed, choosing a "Value in" commodity meant market value.
    if (saved.valuation === undefined && saved.valueIn) saved.valuation = 'value';
    // An earlier version called this check by a name hledger doesn't have, which refused every save.
    if (saved.strictChecks) saved.strictChecks = saved.strictChecks.map((c) => (c === 'balancednoautoconversion' ? 'balanced' : c));
    return { ...defaults, ...saved };
  } catch {
    return { ...defaults };
  }
}

class SettingsStore {
  v = $state<Settings>(typeof localStorage !== 'undefined' ? read() : { ...defaults });
  constructor() {
    setTaxYearStart(this.v.yearStart);
    if (typeof document !== 'undefined') document.documentElement.toggleAttribute('data-full-names', this.v.fullNames);
  }
  set<K extends keyof Settings>(k: K, value: Settings[K]) {
    this.v[k] = value;
    if (k === 'yearStart') setTaxYearStart(value as string);
    try {
      localStorage.setItem(KEY, JSON.stringify(this.v));
      if (k === 'hideAmounts') document.documentElement.toggleAttribute('data-private', !!value);
      if (k === 'fullNames') document.documentElement.toggleAttribute('data-full-names', !!value);
      if (k === 'theme') {
        if (value === 'system') delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = value as string;
        localStorage.setItem('pl:theme', value as string);
      }
    } catch {
      /* private mode */
    }
  }
}

export const settings = new SettingsStore();

/**
 * QueryOpts for the chosen valuation. `gain: false` treats "Unrealized gain" as market value,
 * for reports where a gain makes no sense (budgets, projections).
 */
export function valuationOpts(v: Pick<Settings, 'valuation' | 'valueIn'> = settings.v, { gain = true } = {}): Pick<QueryOpts, 'valuation' | 'valueIn'> {
  const mode = v.valuation === 'gain' && !gain ? 'value' : v.valuation;
  const vi = v.valueIn ? { valueIn: v.valueIn } : {};
  if (mode === 'cost') return { valuation: 'cost' };
  if (mode === 'value') return { valuation: 'value', ...vi };
  if (mode === 'gain') return { valuation: 'gain', ...vi };
  return {};
}

/** The market-value currency in effect ('' unless the mode is market value or gain). */
export const marketCurrency = (v: Pick<Settings, 'valuation' | 'valueIn'> = settings.v): string =>
  v.valuation === 'value' || v.valuation === 'gain' ? v.valueIn : '';
