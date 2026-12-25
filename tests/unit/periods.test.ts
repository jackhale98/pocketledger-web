import { afterEach, describe, expect, it } from 'vitest';
import { presetRange, setTaxYearStart, startWithData, taxYear } from '../../src/app/lib/periods';

afterEach(() => setTaxYearStart('01-01'));

describe('startWithData', () => {
  it('skips whole empty periods before the first entry, keeping where periods start', () => {
    expect(startWithData('2026-01-01', '2026-07-01', 'monthly')).toBe('2026-07-01');
    expect(startWithData('2026-01-01', '2026-07-19', 'monthly')).toBe('2026-07-01');
    expect(startWithData('2025-04-06', '2026-07-19', 'yearly')).toBe('2026-04-06');
    expect(startWithData('2026-01-01', '2026-07-19', 'quarterly')).toBe('2026-07-01');
    expect(startWithData('2026-07-06', '2026-07-19', 'weekly')).toBe('2026-07-13');
    expect(startWithData('2026-07-06', '2026-07-19', 'daily')).toBe('2026-07-19');
    expect(startWithData('2026-07-01', '2020-01-01', 'monthly')).toBe('2026-07-01');
  });
});
describe('tax years', () => {
  it('follow the chosen first day', () => {
    setTaxYearStart('04-06');
    expect(taxYear('2026-04-05')).toEqual({ begin: '2025-04-06', end: '2026-04-06' });
    expect(taxYear('2026-04-06')).toEqual({ begin: '2026-04-06', end: '2027-04-06' });
    expect(taxYear('2026-04-06', 1)).toEqual({ begin: '2025-04-06', end: '2026-04-06' });
  });
  it('an unset range is all time', () => expect(presetRange('all')).toEqual({}));
});
