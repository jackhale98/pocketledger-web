// Small bits of screen state shared between the frame and the views.
class UiState {
  /** The search field on Transactions is open (phones hide it behind an icon). */
  searchOpen = $state(false);
  /** What Transactions should search for when it opens next. */
  searchFor = '';
}
export const ui = new UiState();
