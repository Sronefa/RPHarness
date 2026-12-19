// Extension packs: packs/<id>/ folders with a pack.json manifest, a main.js module and,
// optionally, builder skills (skills/<name>/SKILL.md), README.md and data/.
//
//   packs/<id>/pack.json     { id, name, version, description, main?, enabled?, order?, settings? }
//   packs/<id>/main.js       export default async function (api) { ... }
//   packs/<id>/settings.json the user's values for the settings declared in pack.json
//   packs/state.json         { "<id>": { "enabled": true|false } }   (missing = pack.json "enabled", default true)
//
// Packs load after start-up and are skipped in safe mode. Changes take effect after a reload.

import { fs, readJSON, writeJSON, workspaceUrl } from './fs.js';
import { zip, unzip } from './zip.js';

export const DIR = 'packs';
const STATE = `${DIR}/state.json`;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SETTING_TYPES = ['boolean', 'number', 'string', 'text', 'select'];
const TEXT_EXT = /\.(js|mjs|css|json|jsonl|md|txt|html|svg|csv|ya?ml)$/i;

/** Load results of this session: id -> { loaded, error?, ms } */
export const status = new Map();

export const readState = () => readJSON(STATE, {});

export async function listPacks() {
  const state = await readState();
  const out = [];
  for (const e of await fs.list(DIR)) {
    if (!e.dir) continue;
    const manifest = await readJSON(`${DIR}/${e.name}/pack.json`);
    if (!manifest) continue;
    const enabled = state[e.name]?.enabled ?? manifest.enabled !== false;
    out.push({ id: e.name, manifest, enabled, status: status.get(e.name) || null });
  }
  return out.sort((a, b) => (a.manifest.order ?? 100) - (b.manifest.order ?? 100) || a.id.localeCompare(b.id));
}

export async function setEnabled(id, enabled) {
  const st = await readState();
  st[id] = { ...(st[id] || {}), enabled: !!enabled };
  await writeJSON(STATE, st);
}

/** Declared defaults merged with the saved values. */
export async function getSettings(id, manifest) {
  manifest ||= await readJSON(`${DIR}/${id}/pack.json`, {});
  const out = {};
  for (const [k, d] of Object.entries(manifest.settings || {})) out[k] = d.default ?? (d.type === 'boolean' ? false : d.type === 'number' ? 0 : '');
  return Object.assign(out, await readJSON(`${DIR}/${id}/settings.json`, {}));
}
export const saveSettings = (id, values) => writeJSON(`${DIR}/${id}/settings.json`, values);

/** Imports and starts every enabled pack, in order. makeApi(pack) builds the api a pack receives. */
export async function loadAll(makeApi, onError) {
  for (const p of await listPacks()) {
    if (!p.enabled) continue;
    const t0 = performance.now();
    try {
      const main = p.manifest.main || 'main.js';
      if (main.split('/').includes('..')) throw new Error('main must stay inside the pack');
      const mod = await import(/* @vite-ignore */ (await workspaceUrl(`${DIR}/${p.id}/${main}`)) + `?t=${Date.now()}`);
      if (typeof mod.default !== 'function') throw new Error(`${main} has no default export function`);
      const api = await makeApi(p);
      await mod.default(api);
      status.set(p.id, { loaded: true, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      status.set(p.id, { loaded: false, error: e.message });
      onError?.(`pack ${p.id}`, e);
    }
  }
}

/** Checks a pack without running it: manifest, settings, main.js syntax, skills. Returns a list of problems. */
export async function checkPack(id) {
  const problems = [];
  const base = `${DIR}/${id}`;
  const raw = await fs.read(`${base}/pack.json`);
  if (raw == null) return [`${base}/pack.json is missing`];
  let m;
  try { m = JSON.parse(raw); } catch (e) { return [`pack.json is not valid JSON: ${e.message}`]; }
  if (!ID_RE.test(id)) problems.push(`folder name "${id}" must be lowercase letters, digits and dashes`);
  if (m.id && m.id !== id) problems.push(`pack.json id "${m.id}" differs from the folder name "${id}"`);
  if (!m.name) problems.push('pack.json needs a "name"');
  if (!m.description) problems.push('pack.json needs a "description" (one line: what the pack does)');
  for (const [k, d] of Object.entries(m.settings || {})) {
    if (!SETTING_TYPES.includes(d?.type)) problems.push(`setting "${k}": type must be one of ${SETTING_TYPES.join(', ')}`);
    if (d?.type === 'select' && !Array.isArray(d.options)) problems.push(`setting "${k}": a select needs "options": [...]`);
  }
  const main = m.main || 'main.js';
  const code = await fs.read(`${base}/${main}`);
  if (code == null) problems.push(`${main} is missing`);
  else {
    try {
      // Importing runs the module's top level but not its default function.
      const mod = await import(/* @vite-ignore */ (await workspaceUrl(`${base}/${main}`)) + `?check=${Date.now()}`);
      if (typeof mod.default !== 'function') problems.push(`${main} must "export default async function (api)"`);
    } catch (e) {
      problems.push(`${main} does not load: ${e.message}`);
    }
  }
  for (const e of await fs.list(`${base}/skills`)) {
    if (!e.dir) continue;
    const t = await fs.read(`${base}/skills/${e.name}/SKILL.md`);
    if (t == null) problems.push(`skills/${e.name}/SKILL.md is missing`);
    else if (!/^---\s*\n[\s\S]*?\bname:\s*\S[\s\S]*?\bdescription:\s*\S[\s\S]*?\n---/.test(t)) problems.push(`skills/${e.name}/SKILL.md needs front matter with name and description`);
  }
  const st = status.get(id);
  if (st && !st.loaded) problems.push(`it failed when the app last started: ${st.error}`);
  return problems;
}

/** Creates a new pack folder with a working skeleton. */
export async function scaffold({ id, name, description }, write = (p, t) => fs.write(p, t)) {
  if (!ID_RE.test(id || '')) throw new Error('id must be lowercase letters, digits and dashes (max 48)');
  if (await fs.read(`${DIR}/${id}/pack.json`) != null) throw new Error(`pack ${id} already exists`);
  const manifest = { id, name: name || id, version: '1.0.0', description: description || '', main: 'main.js', settings: {} };
  await write(`${DIR}/${id}/pack.json`, JSON.stringify(manifest, null, 2));
  await write(`${DIR}/${id}/main.js`, `// ${manifest.name}: ${manifest.description}\nexport default async function (api) {\n  // api.on('message', (el, msg, i) => { ... });\n}\n`);
  return manifest;
}

async function walk(dir, out = []) {
  for (const e of await fs.list(dir)) {
    const p = `${dir}/${e.name}`;
    if (e.dir) await walk(p, out); else out.push(p);
  }
  return out;
}

/** The pack as a .zip (its data/ folder and settings stay out unless asked). */
export async function exportPack(id, { data = false } = {}) {
  const enc = new TextEncoder();
  const files = [];
  for (const p of (await walk(`${DIR}/${id}`)).sort()) {
    const rel = p.slice(DIR.length + 1);
    if (!data && (rel.startsWith(`${id}/data/`) || rel === `${id}/settings.json`)) continue;
    const t = TEXT_EXT.test(p) ? await fs.read(p) : null;
    if (t != null) files.push({ name: rel, bytes: enc.encode(t) });
    else { const b = await fs.readBase64(p); if (b != null) files.push({ name: rel, bytes: Uint8Array.from(atob(b), (c) => c.charCodeAt(0)) }); }
  }
  return zip(files);
}

/**
 * Installs a pack from a .zip (an exported pack, or a GitHub repository zip). The folder that
 * holds pack.json becomes packs/<id>. Returns { id, replaced }.
 */
export async function installZip(buf, write = (p, t) => fs.write(p, t)) {
  const files = await unzip(buf);
  const manifests = files.filter((f) => /(^|\/)pack\.json$/.test(f.name)).sort((a, b) => a.name.length - b.name.length);
  if (!manifests.length) throw new Error('No pack.json in this zip');
  const root = manifests[0].name.replace(/pack\.json$/, '');
  const dec = new TextDecoder();
  const m = JSON.parse(dec.decode(manifests[0].bytes));
  const id = String(m.id || root.split('/').filter(Boolean).pop() || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  if (!ID_RE.test(id)) throw new Error(`Bad pack id "${id}"`);
  const replaced = (await fs.read(`${DIR}/${id}/pack.json`)) != null;
  for (const f of files) {
    if (!f.name.startsWith(root) || f.name.endsWith('/')) continue;
    const rel = f.name.slice(root.length);
    if (!rel || rel.split('/').includes('..')) continue;
    const p = `${DIR}/${id}/${rel}`;
    if (TEXT_EXT.test(rel)) await write(p, dec.decode(f.bytes));
    else await fs.writeBase64(p, btoa(Array.from(f.bytes, (c) => String.fromCharCode(c)).join('')));
  }
  return { id, replaced };
}

/** github.com/owner/repo[/tree/branch] → its zip URL; other URLs are used as they are. */
export function zipUrl(url) {
  const m = String(url).trim().match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?(?:\/tree\/([^#?]+))?\/?$/);
  if (!m) return url.trim();
  return `https://codeload.github.com/${m[1]}/${m[2]}/zip/${m[3] ? `refs/heads/${m[3]}` : 'HEAD'}`;
}
