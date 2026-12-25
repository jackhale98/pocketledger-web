<script lang="ts">
  import type { MixedAmount } from '$lib/contracts/amount';
  import { formatAmount, isNegative, isZero, sumMixed } from '$lib/engine/decimal';

  let {
    value,
    color = false,
    invert = false,
    signed = false,
    precision,
    zero = '0',
    plain = '',
  }: { value: MixedAmount; color?: boolean; invert?: boolean; signed?: boolean; precision?: number; zero?: string; /** Leave this commodity's symbol off (long lists all in one currency). */ plain?: string } = $props();

  // One line per commodity, as hledger displays it (lots with different costs are summed).
  const shown = $derived(sumMixed(value).filter((a) => !isZero(a.quantity)));
  const text = (a: MixedAmount[number]) => (plain && a.commodity === plain ? { ...a, commodity: '' } : a);
</script>

<span class="money amount">
  {#if shown.length === 0}
    <span class="muted">{zero}</span>
  {:else}
    {#each shown as a, i (i)}
      {@const neg = isNegative(a.quantity) !== invert}
      <span class:pos={color && !neg}
        >{formatAmount(text(invert ? { ...a, quantity: a.quantity.startsWith('-') ? a.quantity.slice(1) : '-' + a.quantity } : a), {
          signed,
          ...(precision != null ? { precision } : {}),
        })}</span
      >{#if i < shown.length - 1}<br />{/if}
    {/each}
  {/if}
</span>

<style>
  .money {
    display: inline-block;
    text-align: right;
    max-width: 100%;
  }
  .money > span {
    white-space: nowrap;
  }
</style>
