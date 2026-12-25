<script lang="ts">
  // Reports: an overview, and one page each for the reports it links to. One line of filters for all.
  import { reportFilters as f, type ReportPage } from '../state/reports.svelte';
  import FilterBar from './reports/FilterBar.svelte';
  import OverviewTab from './reports/OverviewTab.svelte';
  import TableTab from './reports/TableTab.svelte';
  import AccountTab from './reports/AccountTab.svelte';
  import InvestmentsTab from './reports/InvestmentsTab.svelte';
  import PricesTab from './reports/PricesTab.svelte';
  import StatsTab from './reports/StatsTab.svelte';
  import ForecastTab from './reports/ForecastTab.svelte';

  let { page = 'overview', rulesFirst = false }: { page?: string; rulesFirst?: boolean } = $props();
  const p = $derived(page as ReportPage);
</script>

{#if !rulesFirst}
  <!-- Forecast has its own horizon; a date filter would clip the projection. -->
  <FilterBar interval={p === 'overview' || p === 'account'} forecast={p === 'overview'} period={p !== 'forecast'} query={p !== 'prices'} valuation={p === 'table' || p === 'account'} />
{/if}

{#if p === 'table'}<TableTab />
{:else if p === 'account'}<AccountTab />
{:else if p === 'investments'}<InvestmentsTab />
{:else if p === 'forecast'}<ForecastTab query={rulesFirst ? [] : f.words} {rulesFirst} />
{:else if p === 'prices'}<PricesTab />
{:else if p === 'stats'}<StatsTab />
{:else}<OverviewTab />{/if}
