// Workspace storage. One small API, two backends:
//  - Android (Capacitor): real files under the app's data dir, in workspace/
//  - Browser: IndexedDB, so the app can be developed and tested on a desktop.
// Paths are relative to the workspace root and use "/" (e.g. "characters/mira/card.json").

const Cap = globalThis.Capacitor;
export const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());

const clean = (p) => String(p).replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');

function nativeBackend() {
  const F = Cap.Plugins.Filesystem;
  const dir = 'DATA';
  const at = (p) => 'workspace/' + clean(p);
  return {
    async read(p) {
      try { return (await F.readFile({ path: at(p), directory: dir, encoding: 'utf8' })).data; }
      catch { return null; }
    },
    async write(p, text) {
      await F.writeFile({ path: at(p), directory: dir, data: text, encoding: 'utf8', recursive: true });
    },
    async readBase64(p) {
      try { return (await F.readFile({ path: at(p), directory: dir })).data; } catch { return null; }
    },
    async writeBase64(p, b64) {
      await F.writeFile({ path: at(p), directory: dir, data: b64, recursive: true });
    },
    async list(p = '') {
      try {
        const r = await F.readdir({ path: at(p), directory: dir });
        return r.files.map((f) => ({ name: f.name, dir: f.type === 'directory' }));
      } catch { return []; }
    },
    async remove(p) {
      try { await F.deleteFile({ path: at(p), directory: dir }); return; } catch {}
      try { await F.rmdir({ path: at(p), directory: dir, recursive: true }); } catch {}
    },
    async url(p) {
      const { uri } = await F.getUri({ path: at(p), directory: dir });
      return Cap.convertFileSrc(uri);
    },
  };
}

function idbBackend() {
  let dbp;
  const db = () => dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('rpharness-workspace', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('files', mode);
      const out = fn(t.objectStore('files'));
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
      t.onerror = () => rej(t.error);
    });
  };
  const keys = () => tx('readonly', (s) => s.getAllKeys());
  return {
    async read(p) { const v = await tx('readonly', (s) => s.get(clean(p))); return v?.text ?? null; },
    async write(p, text) { await tx('readwrite', (s) => s.put({ text: String(text) }, clean(p))); },
    async readBase64(p) { const v = await tx('readonly', (s) => s.get(clean(p))); return v?.b64 ?? null; },
    async writeBase64(p, b64) { await tx('readwrite', (s) => s.put({ b64 }, clean(p))); },
    async list(p = '') {
      const pre = clean(p) ? clean(p) + '/' : '';
      const seen = new Map();
      for (const k of await keys()) {
        if (!k.startsWith(pre)) continue;
        const rest = k.slice(pre.length);
        const i = rest.indexOf('/');
        const name = i < 0 ? rest : rest.slice(0, i);
        if (name && !seen.has(name)) seen.set(name, { name, dir: i >= 0 });
      }
      return [...seen.values()];
    },
    // Served by sw.js from this same IndexedDB store.
    async url(p) { return new URL('ws/' + clean(p) + (String(p).endsWith('/') ? '/' : ''), document.baseURI).href; },
    async remove(p) {
      const c = clean(p);
      const all = (await keys()).filter((k) => k === c || k.startsWith(c + '/'));
      await tx('readwrite', (s) => all.forEach((k) => s.delete(k)));
    },
  };
}

const backend = isNative ? nativeBackend() : idbBackend();

// ---------- forks ----------
// A fork is a full copy of the roleplay side (app code, packs, theme, presets, regex, builder
// skills and tools) in forks/<name>/. While a fork is active, those paths are redirected into it,
// so everything (the app, packs, the builder, the change history) works on the fork and the
// original stays untouched. Characters, lorebooks, settings and variables are shared; chats are
// shared unless the fork has its own. Safe mode always uses the original.
export const FORK_ROOTS = ['kernel', 'packs', 'ui', 'presets', 'regex', 'builder/skills', 'builder/tools', 'builder/system.md'];
const FORK_KEY = 'rph.fork';
const ls = globalThis.localStorage;
function startFork() {
  try {
    const f = JSON.parse(ls?.getItem(FORK_KEY) || 'null');
    if (!f?.name) return null;
    // Same rule as boot.js: ?safe, or two unfinished starts in a row, means safe mode.
    const safe = /[?&]safe\b/.test(globalThis.location?.search || '') || Number(ls.getItem('rph.booting')) >= 2;
    return safe ? null : f;
  } catch { return null; }
}
let fork = startFork();
/** The fork in use: { name, ownChats } or null for the original. */
export const activeFork = () => fork;
/** The fork the user chose, even when safe mode is showing the original. */
export const chosenFork = () => { try { return JSON.parse(ls?.getItem(FORK_KEY) || 'null'); } catch { return null; } };
/** Chooses the fork for the next start (null = original). Takes effect after a reload. */
export function chooseFork(f) {
  if (f?.name) ls?.setItem(FORK_KEY, JSON.stringify({ name: f.name, ownChats: !!f.ownChats }));
  else ls?.removeItem(FORK_KEY);
}

/** Switches now (this session's reads and writes go to the new side) and for the next start. */
export function useFork(f) {
  chooseFork(f);
  fork = f?.name ? { name: f.name, ownChats: !!f.ownChats } : null;
}

const forked = (c, roots) => roots.some((r) => c === r || c.startsWith(r + '/'));
/** The real location of a workspace path under the active fork ("kernel/app.js" → "forks/x/kernel/app.js"). */
export function resolve(p, f = fork) {
  const c = clean(p ?? '');
  if (!f?.name || !c) return c;
  const roots = f.ownChats ? [...FORK_ROOTS, 'chats'] : FORK_ROOTS;
  return forked(c, roots) ? `forks/${f.name}/${c}` : c;
}

const wrap = (b) => ({
  read: (p) => b.read(resolve(p)),
  write: (p, t) => b.write(resolve(p), t),
  readBase64: (p) => b.readBase64(resolve(p)),
  writeBase64: (p, d) => b.writeBase64(resolve(p), d),
  list: (p = '') => b.list(resolve(p)),
  remove: (p) => b.remove(resolve(p)),
  url: async (p) => {
    const u = await b.url(resolve(p));
    return String(p).endsWith('/') && !u.endsWith('/') ? u + '/' : u;
  },
  resolve,
  /** The storage without fork redirection: real paths. */
  raw: b,
});

export const fs = wrap(backend);

/** A URL the WebView can load (e.g. import()) for a workspace file or folder ("kernel/"). */
export const workspaceUrl = (p) => fs.url(p);

export async function readJSON(p, fallback = null) {
  const t = await fs.read(p);
  if (t == null) return fallback;
  try { return JSON.parse(t); } catch { return fallback; }
}
export const writeJSON = (p, v) => fs.write(p, JSON.stringify(v, null, 2));
