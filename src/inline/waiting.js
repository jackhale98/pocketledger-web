// The cover over a starting app (src/pages/app.astro). Works even if the rest of the app never
// arrives: after a while without any progress, it offers a way out.
(() => {
  const slow = document.getElementById('pl-slow');
  let timer;
  const wait = () => {
    clearTimeout(timer);
    slow.hidden = true;
    timer = setTimeout(() => (slow.hidden = false), 12000);
  };
  new MutationObserver(wait).observe(document.getElementById('pl-step'), { childList: true, characterData: true, subtree: true });
  document.getElementById('pl-reload').addEventListener('click', () => location.reload());
  wait();
})();
