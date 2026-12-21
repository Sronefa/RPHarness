// Boot loader.
//
// 1. Decides between normal and safe mode. Safe mode skips everything the workspace
//    contributes (edited app code, theme, extensions), so a broken change can always
//    be undone. It is entered with ?safe in the URL, by long-pressing the chat title,
//    or automatically after two unfinished boots in a row.
// 2. Keeps an editable copy of the kernel (the app's code) in the workspace, at
//    kernel/, and runs that copy. If it fails to load, the built-in copy runs instead.

import { fs, isNative, workspaceUrl } from './kernel/fs.js';

const VERSION = '0.12.0';
const FLAG = 'rph.booting';
const params = new URLSearchParams(location.search);
// Counts boots that never finished; two in a row means something is broken.
const unfinished = Number(localStorage.getItem(FLAG)) || 0;
const safe = params.has('safe') || unfinished >= 2;
window.RPH = { version: VERSION, safe, kernel: 'built-in', bootErrors: [] };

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

// FNV-1a, enough to notice whether a file was edited.
const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16); };
const bundled = (f) => fetch(`kernel/${f}`, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(`missing kernel/${f}`); return r.text(); });

async function copyKernel(manifest, write) {
  const hashes = {};
  for (const f of manifest.files) {
    const text = await bundled(f);
    await write(`kernel/${f}`, text);
    hashes[f] = fnv(text);
  }
  await fs.write('kernel/.base.json', JSON.stringify({ version: manifest.version, hashes }, null, 1));
}

/** Puts the built-in code back (each overwritten file stays revertible in the change history). */
async function resetKernel() {
  const manifest = await fetch('kernel/manifest.json', { cache: 'no-store' }).then((r) => r.json());
  const history = await import('./kernel/history.js');
  await copyKernel(manifest, (p, t) => history.writeTracked(p, t, { source: 'app', note: 'restore built-in code' }));
}
window.RPH.resetKernel = resetKernel;

async function syncKernel() {
  const manifest = await fetch('kernel/manifest.json', { cache: 'no-store' }).then((r) => r.json());
  let base = null;
  try { base = JSON.parse((await fs.read('kernel/.base.json')) || 'null'); } catch {}
  if (!base) return copyKernel(manifest, (p, t) => fs.write(p, t));
  if (base.version === manifest.version) return;
  let edited = false;
  for (const [f, hash] of Object.entries(base.hashes || {})) {
    const cur = await fs.read(`kernel/${f}`);
    if (cur == null || fnv(cur) !== hash) { edited = true; break; }
  }
  if (!edited) return copyKernel(manifest, (p, t) => fs.write(p, t)); // untouched: update silently
  window.RPH.kernelNotice = {
    text: 'This update has new built-in app code, but your edited code is still in use.',
    actionLabel: 'Switch to the new code',
    action: async () => { await resetKernel(); location.reload(); },
  };
}

async function serviceWorkerReady() {
  if (isNative) return true; // Android serves workspace files directly
  if (!('serviceWorker' in navigator)) return false;
  try {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    return !!navigator.serviceWorker.controller; // not yet on the very first visit
  } catch { return false; }
}

function useCss(href) {
  const link = document.querySelector('link[data-kernel-css]');
  if (link) link.href = href;
}

async function loadKernel() {
  if (!safe && localStorage.getItem('rph.liveKernel') !== 'off') {
    try {
      await syncKernel();
      if (await serviceWorkerReady()) {
        const base = await workspaceUrl('kernel/');
        const dir = base.endsWith('/') ? base : base + '/';
        const mod = await import(/* @vite-ignore */ `${dir}app.js?t=${Date.now()}`);
        useCss(`${dir}base.css?t=${Date.now()}`);
        window.RPH.kernel = 'workspace copy (editable)';
        return mod;
      }
    } catch (e) {
      console.error('Workspace kernel failed, using built-in', e);
      window.RPH.bootErrors.push(e);
      window.RPH.kernelNotice = {
        text: `Your edited app code failed to load (${e.message}), so the built-in code is running.`,
        actionLabel: 'Restore built-in code',
        action: async () => { await resetKernel(); location.reload(); },
      };
    }
  }
  useCss('kernel/base.css');
  return import('./kernel/app.js');
}

localStorage.setItem(FLAG, String(unfinished + 1));
(async () => {
  let mod = await loadKernel();
  try {
    await mod.start({ safe });
  } catch (e) {
    if (window.RPH.kernel === 'built-in') throw e;
    // The edited kernel loaded but crashed while starting: fall back to the built-in one.
    window.RPH.bootErrors.push(e);
    window.RPH.kernel = 'built-in';
    window.RPH.kernelNotice = { text: `Your edited app code crashed on start (${e.message}), so the built-in code is running.`,
      actionLabel: 'Restore built-in code', action: async () => { await resetKernel(); location.reload(); } };
    useCss('kernel/base.css');
    mod = await import('./kernel/app.js');
    await mod.start({ safe });
  }
})()
  .then(() => localStorage.removeItem(FLAG))
  .catch((e) => { localStorage.removeItem(FLAG); fatal(e); });
