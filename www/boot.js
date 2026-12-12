// Boot loader. Decides between normal and safe mode, then starts the kernel.
// Safe mode skips everything the workspace contributes to the UI, so a broken
// customisation can always be undone. It is entered with ?safe in the URL,
// by long-pressing the chat title, or automatically if the last boot crashed.

const VERSION = '0.1.0';
const FLAG = 'rph.booting';
const params = new URLSearchParams(location.search);
const crashed = localStorage.getItem(FLAG) === '1';
const safe = params.has('safe') || crashed;
window.RPH = { version: VERSION, safe };

// Keep the layout above the on-screen keyboard on Android WebViews.
const vv = window.visualViewport;
const fit = () => document.documentElement.style.setProperty('--app-h', `${vv ? vv.height : innerHeight}px`);
(vv || window).addEventListener('resize', fit);
fit();

function fatal(err) {
  console.error(err);
  const box = document.getElementById('app');
  box.innerHTML = '';
  const pre = document.createElement('pre');
  pre.className = 'fatal';
  pre.textContent = `RP Harness failed to start${safe ? ' (even in safe mode)' : ''}:\n\n${err?.stack || err}`;
  const btn = document.createElement('button');
  btn.textContent = safe ? 'Retry' : 'Restart in safe mode';
  btn.onclick = () => { location.search = '?safe'; };
  box.append(pre, btn);
}

localStorage.setItem(FLAG, '1');
import('./kernel/app.js')
  .then((m) => m.start({ safe }))
  .then(() => localStorage.removeItem(FLAG))
  .catch((e) => { localStorage.removeItem(FLAG); fatal(e); });
