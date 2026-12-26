// Before the first paint: the chosen theme, and amounts hidden if they should be.
try {
  const t = localStorage.getItem('pl:theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  if (JSON.parse(localStorage.getItem('pl:settings') || '{}').hideAmounts) document.documentElement.setAttribute('data-private', '');
} catch {}
