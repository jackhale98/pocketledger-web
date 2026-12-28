// Small bits of screen state shared between the frame and the views.
class UiState {
  /** The search field on Transactions is open (phones hide it behind an icon). */
  searchOpen = $state(false);
  /** What Transactions should search for when it opens next. */
  searchFor = '';
  /** There is room to show an entry or the entry form beside the page. */
  dock = $state(false);
  constructor() {
    if (typeof matchMedia === 'undefined') return;
    const wide = matchMedia('(min-width: 1180px)');
    this.dock = wide.matches;
    wide.addEventListener('change', () => (this.dock = wide.matches));
  }
}
export const ui = new UiState();
