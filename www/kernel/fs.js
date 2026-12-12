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

export const fs = isNative ? nativeBackend() : idbBackend();

/** A URL the WebView can load (e.g. import()) for a workspace file or folder ("kernel/"). */
export const workspaceUrl = (p) => fs.url(p);

export async function readJSON(p, fallback = null) {
  const t = await fs.read(p);
  if (t == null) return fallback;
  try { return JSON.parse(t); } catch { return fallback; }
}
export const writeJSON = (p, v) => fs.write(p, JSON.stringify(v, null, 2));
