// One history entry per open sheet, so the phone's Back closes the sheet and
// not the page. Going back is asynchronous: a page change or another sheet
// asked for meanwhile has to wait its turn, or Back would undo that instead.
let leaving: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;
let goingBack = false;
let waiting: (() => void)[] = [];

function settled() {
  goingBack = false;
  const run = waiting;
  waiting = [];
  for (const f of run) f();
}
if (typeof window !== 'undefined') window.addEventListener('popstate', () => goingBack && settled());

const afterBack = (f: () => void) => (goingBack ? void waiting.push(f) : f());

export function enterSheet(id: string): void {
  afterBack(() => {
    // One sheet giving way to another takes over its entry.
    if (leaving) {
      clearTimeout(leaving.timer);
      leaving = null;
      history.replaceState({ plSheet: id }, '');
    } else history.pushState({ plSheet: id }, '');
  });
}

export function leaveSheet(id: string): void {
  afterBack(() => {
    if (history.state?.plSheet !== id) return; // Back was pressed, or a page opened from the sheet
    leaving = {
      id,
      timer: setTimeout(() => {
        leaving = null;
        if (history.state?.plSheet !== id) return;
        goingBack = true;
        history.back();
        setTimeout(() => goingBack && settled(), 500); // never wait for ever
      }, 0),
    };
  });
}

export function openPage(hash: string): void {
  afterBack(() => {
    if (leaving && history.state?.plSheet === leaving.id) {
      clearTimeout(leaving.timer);
      leaving = null;
      location.replace(hash);
    } else location.hash = hash;
  });
}
