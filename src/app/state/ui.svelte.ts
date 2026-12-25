// Small bits of screen state shared between the frame and the views.
class UiState {
  /** The search field on Transactions is open (phones hide it behind an icon). */
  searchOpen = $state(false);
}
export const ui = new UiState();
