// One history entry per open sheet, so the phone's Back closes the sheet and
// not the page. Going back is asynchronous: a page change or another sheet
// asked for meanwhile has to wait its turn, or Back would undo that instead.
let leaving: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;
let goingBack = false;
let waiting: (() => void)[] = [];
/** Sheets that closed under another one (Edit opened from an entry): their entry goes when it comes up. */
const covered = new Set<string>();

function settled() {
  goingBack = false;
  const run = waiting;
  waiting = [];
  for (const f of run) f();
}

let step = 0;
/** Leave the entry of a closed sheet. A busy phone can take seconds: going on before then would let this Back undo the next page. */
function stepBack(id: string) {
  const mine = ++step;
  let tries = 10;
  goingBack = true;
  history.back();
  const check = () => {
    if (!goingBack || mine !== step) return;
    if (tries-- > 0 && history.state?.plSheet === id) setTimeout(check, 500);
    else settled(); // never wait for ever
  };
  setTimeout(check, 500);
}

if (typeof window !== 'undefined')
  window.addEventListener('popstate', () => {
    const now: string | undefined = history.state?.plSheet;
    if (now && covered.delete(now)) stepBack(now);
    else if (goingBack) settled();
  });

const afterBack = (f: () => void) => (goingBack ? void waiting.push(f) : f());

export function enterSheet(id: string): void {
  afterBack(() => {
    covered.delete(id);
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
    const now: string | undefined = history.state?.plSheet;
    if (now !== id) {
      if (now) covered.add(id);
      return; // otherwise Back was pressed, or a page opened from the sheet
    }
    leaving = {
      id,
      timer: setTimeout(() => {
        leaving = null;
        if (history.state?.plSheet === id) stepBack(id);
      }, 0),
    };
  });
}

export function openPage(hash: string): void {
  afterBack(() => {
    if (leaving && history.state?.plSheet === leaving.id) {
      clearTimeout(leaving.timer);
      leaving = null;
      history.replaceState(null, ''); // the page is no sheet, whatever the browser keeps
      location.replace(hash);
    } else location.hash = hash;
  });
}

// A link tapped in that moment waits as well.
if (typeof window !== 'undefined')
  window.addEventListener(
    'click',
    (e) => {
      if ((!goingBack && !leaving) || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest('a[href^="#/"]') : null;
      if (!link) return;
      e.preventDefault();
      openPage(link.getAttribute('href')!);
    },
    true,
  );
