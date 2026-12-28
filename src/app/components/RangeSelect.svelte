<script lang="ts">
  // The dates a view covers, always visible: a plain menu, plus two dates when "Custom".
  import { presetRange, type PresetId, type Range, type RangeOption } from '../lib/periods';
  let {
    value = $bindable(),
    begin = $bindable(''),
    end = $bindable(''),
    options,
    label = 'Dates',
  }: { value: PresetId; begin?: string; end?: string; options: RangeOption[]; label?: string } = $props();
  const id = `rg-${Math.random().toString(36).slice(2)}`;
  // Start "Custom" from the dates that were showing.
  function choose(next: PresetId) {
    if (next === 'custom' && !begin && !end) {
      const r: Range = presetRange(value);
      begin = r.begin ?? '';
      end = r.end ?? '';
    }
    value = next;
  }
</script>

<span class="range">
  <label class="sr-only" for={id}>{label}</label>
  <select {id} {value} onchange={(e) => choose((e.currentTarget as HTMLSelectElement).value as PresetId)}>
    {#each options as o (o.id)}<option value={o.id}>{o.label}</option>{/each}
  </select>
  {#if value === 'custom'}
    <span class="dates">
      <label><span>From</span><input class="input" type="date" bind:value={begin} /></label>
      <label><span>Until</span><input class="input" type="date" value={end ? prev(end) : ''} onchange={(e) => (end = next((e.currentTarget as HTMLInputElement).value))} /></label>
    </span>
  {/if}
</span>

<script lang="ts" module>
  // People mean "until 31 March" inclusive; hledger's end date is the day after.
  const shift = (d: string, n: number) => {
    if (!d) return '';
    const x = new Date(d + 'T00:00:00Z');
    x.setUTCDate(x.getUTCDate() + n);
    return Number.isNaN(x.getTime()) ? '' : x.toISOString().slice(0, 10);
  };
  const next = (d: string) => shift(d, 1);
  const prev = (d: string) => shift(d, -1);
</script>

<style>
  .range { display: contents; }
  select {
    appearance: none; border: 1px solid var(--border-2); border-radius: var(--radius); color: var(--text);
    field-sizing: content; min-height: 38px; padding: 0 30px 0 12px; font-size: var(--fs-s); font-weight: 600; max-width: 100%; cursor: pointer;
    background: linear-gradient(45deg, transparent 50%, currentColor 50%) right 17px center / 6px 6px no-repeat, linear-gradient(-45deg, transparent 50%, currentColor 50%) right 11px center / 6px 6px no-repeat, var(--surface);
  }
  option { background: var(--surface); color: var(--text); }
  .dates { order: 9; flex-basis: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr)); gap: 12px; max-width: 26rem; padding: 6px 0 8px; }
  .dates label { display: grid; gap: 5px; min-width: 0; }
  .dates span { font-size: var(--fs-xs); font-weight: 600; color: var(--text-2); }
</style>
