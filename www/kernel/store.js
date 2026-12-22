// Workspace layout and data access. Everything here is a plain file the builder
// (milestone 3) can read and edit.
//
//   harness.json                     settings
//   secrets.json                     API keys (kept apart so it is easy to exclude from exports)
//   connections/profiles.json        connections, profiles, which profile does which job (connections.js)
//   connections/usage.json           tokens and cost per day
//   characters/<id>/card.json        normalised SillyTavern card
//   characters/<id>/avatar.png       base64 image
//   chats/<charId>/<chatId>.jsonl    one message per line
//   chats/<charId>/<chatId>.vars.json  chat (local) variables
//   chats/<charId>/index.json        chat titles, branches, author's notes (chats.js)
//   personas/personas.json           who the user is (personas.js)
//   variables.json                   global variables ({{setglobalvar}})
//   presets/<id>.json                SillyTavern Chat Completion presets, kept as-is
//   regex/global.json                global regex scripts (ST format)
//   worlds/<id>.json                 lorebooks (ST World Info format)
//   ui/theme.css                     theme, loaded unless in safe mode

import { fs, readJSON, writeJSON } from './fs.js';

export const DEFAULT_SETTINGS = {
  apiBase: 'https://nano-gpt.com/api/v1',
  model: '',
  // Generation overrides: null = use the active preset's value.
  temperature: null,
  maxTokens: null,
  contextTokens: null,
  userName: 'User',
  persona: '',
  activeCharacter: null,
  activeChat: null,
  activePreset: null,
  activeWorlds: [],
  wiScanDepth: 2,
  wiBudgetPercent: 25,
  wiRecursive: false,
  settingsVersion: 2,
};

export async function loadSettings() {
  const saved = await readJSON('harness.json', {});
  if (saved && !saved.settingsVersion) { // v0.1 stored fixed generation values
    delete saved.temperature; delete saved.maxTokens; delete saved.contextTokens; delete saved.mainPrompt;
  }
  const s = { ...DEFAULT_SETTINGS, ...saved, settingsVersion: 2 };
  const sec = await readJSON('secrets.json', {});
  s.apiKey = sec.apiKey || '';
  s.backupRemote = sec.backupRemote || ''; // may hold a token, so it lives with the key
  return s;
}
export async function saveSettings(s) {
  const { apiKey, backupRemote, ...rest } = s;
  await writeJSON('harness.json', rest);
  // secrets.json also holds the keys of connections (connections.js): keep them.
  const old = await readJSON('secrets.json', {});
  await writeJSON('secrets.json', { ...old, apiKey: apiKey || '', backupRemote: backupRemote || '' });
}

export const slug = (s) => (String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'char').slice(0, 40);

export async function listCharacters() {
  const out = [];
  for (const e of await fs.list('characters')) {
    if (!e.dir) continue;
    const card = await readJSON(`characters/${e.name}/card.json`);
    if (card) out.push({ id: e.name, card });
  }
  return out.sort((a, b) => a.card.data.name.localeCompare(b.card.data.name));
}

export async function saveCharacter({ card, avatarBase64, assets = [] }) {
  const existing = new Set((await fs.list('characters')).map((e) => e.name));
  let id = slug(card.data.name), n = 2;
  while (existing.has(id)) id = `${slug(card.data.name)}-${n++}`;
  await writeJSON(`characters/${id}/card.json`, card);
  if (avatarBase64) await fs.writeBase64(`characters/${id}/avatar.png`, avatarBase64);
  for (const a of assets) {
    if (a.type === 'emotion') await saveExpression(id, a.name, a.b64, a.ext);
    else if (a.type === 'background') await fs.writeBase64(`characters/${id}/background.${a.ext}`, a.b64);
  }
  return id;
}
// A picture behind the chat with a character: characters/<id>/background.<ext>.
const backgroundFile = async (id) => (await fs.list(`characters/${id}`)).find((e) => /^background\.\w+$/.test(e.name))?.name;
export async function getBackground(id) { const n = await backgroundFile(id); return n ? fs.url(`characters/${id}/${n}`) : null; }
export async function setBackground(id, pic) {
  const old = await backgroundFile(id);
  if (old) await fs.remove(`characters/${id}/${old}`);
  if (pic) await fs.writeBase64(`characters/${id}/background.${pic.ext}`, pic.b64);
}

// Expression pictures: characters/<id>/expressions/<name>.<ext>, one per feeling. Used by the sprites pack.
const exprName = (n) => String(n).toLowerCase().replace(/\.[a-z]+$/, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'neutral';
export async function listExpressions(id) {
  return Promise.all((await fs.list(`characters/${id}/expressions`)).filter((e) => !e.dir).map(async (e) => ({ name: e.name.replace(/\.\w+$/, ''), path: `characters/${id}/expressions/${e.name}`, url: await fs.url(`characters/${id}/expressions/${e.name}`) })));
}
export async function saveExpression(id, name, b64, ext = 'png') {
  const n = exprName(name);
  for (const e of await fs.list(`characters/${id}/expressions`)) if (e.name.replace(/\.\w+$/, '') === n) await fs.remove(`characters/${id}/expressions/${e.name}`);
  await fs.writeBase64(`characters/${id}/expressions/${n}.${ext}`, b64);
  return n;
}
export const getCharacter = (id) => readJSON(`characters/${id}/card.json`);
export const getAvatar = async (id) => {
  const b = await fs.readBase64(`characters/${id}/avatar.png`);
  return b ? `data:image/png;base64,${b}` : null;
};
export const rawAvatar = (id) => fs.readBase64(`characters/${id}/avatar.png`);
export const saveAvatar = (id, b64) => fs.writeBase64(`characters/${id}/avatar.png`, b64);
export const deleteCharacter = async (id) => { await fs.remove(`characters/${id}`); await fs.remove(`chats/${id}`); };

export async function listChats(charId) {
  const files = (await fs.list(`chats/${charId}`)).filter((e) => e.name.endsWith('.jsonl'));
  return files.map((f) => f.name.replace(/\.jsonl$/, '')).sort().reverse();
}
export async function loadChat(charId, chatId) {
  const t = await fs.read(`chats/${charId}/${chatId}.jsonl`);
  if (!t) return [];
  return t.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
export const saveChat = (charId, chatId, msgs) =>
  fs.write(`chats/${charId}/${chatId}.jsonl`, msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');

/** Starts a chat. greeting: index into [first message, ...alternate greetings]. */
export async function newChat(charId, card, macro = (s) => s, greeting = 0) {
  const chatId = new Date().toISOString().replace(/[:.]/g, '-');
  const d = card.data;
  const greetings = [d.first_mes, ...(d.alternate_greetings || [])].filter(Boolean).map((g) => macro(g));
  const msgs = greetings.length
    ? [{ role: 'assistant', content: greetings[greeting] ?? greetings[0], swipes: greetings, swipe: greetings[greeting] ? greeting : 0, ts: Date.now() }]
    : [];
  await saveChat(charId, chatId, msgs);
  return chatId;
}

// Files every workspace starts with (www/default-workspace, listed in its manifest.json).
// A file the user or the builder never edited is updated when a new version of the app ships a
// new one; an edited file is kept. .defaults.json remembers what was installed.
const fnv = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193); } return (x >>> 0).toString(16); };
const DEFAULTS_STATE = '.defaults.json';
const bundledDefault = (f) => fetch(new URL(`default-workspace/${f}`, document.baseURI), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).catch(() => null);

// Defaults go into the original only (real paths); forks keep the copies they were made with.
export async function ensureWorkspace() {
  const manifest = await fetch(new URL('default-workspace/manifest.json', document.baseURI), { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!manifest) return;
  const state = await readJSON(DEFAULTS_STATE, { version: null, hashes: {} });
  if (state.version === manifest.version) return;
  const updated = [];
  for (const [f, info] of Object.entries(manifest.files)) {
    const cur = await fs.raw.read(f);
    const known = [state.hashes[f], ...(info.legacy || [])].filter(Boolean);
    const curHash = cur == null ? null : fnv(cur);
    if (curHash === info.hash) { state.hashes[f] = info.hash; continue; }
    // Never installed, or exactly as an earlier version shipped it: install the new one.
    // (A file that was installed and later deleted stays deleted.)
    if ((cur == null && !state.hashes[f]) || (cur != null && known.includes(curHash))) {
      const text = await bundledDefault(f);
      if (text == null) continue;
      await fs.raw.write(f, text);
      state.hashes[f] = info.hash;
      if (cur != null) updated.push(f);
    }
  }
  state.version = manifest.version;
  await writeJSON(DEFAULTS_STATE, state);
  return updated;
}

// ---------- variables ----------
export const loadGlobalVars = () => readJSON('variables.json', {});
export const saveGlobalVars = (v) => writeJSON('variables.json', v);
export const loadChatVars = (charId, chatId) => readJSON(`chats/${charId}/${chatId}.vars.json`, {});
export const saveChatVars = (charId, chatId, v) => writeJSON(`chats/${charId}/${chatId}.vars.json`, v);

// ---------- generic named JSON collections (presets, worlds) ----------
async function listDir(dir) {
  const out = [];
  for (const e of await fs.list(dir)) {
    if (e.dir || !e.name.endsWith('.json')) continue;
    const json = await readJSON(`${dir}/${e.name}`);
    if (json) out.push({ id: e.name.replace(/\.json$/, ''), json });
  }
  return out.sort((a, b) => String(a.json.name || a.id).localeCompare(String(b.json.name || b.id)));
}
async function saveNamed(dir, name, json) {
  const ids = new Set((await fs.list(dir)).map((e) => e.name.replace(/\.json$/, '')));
  let id = slug(name), n = 2;
  while (ids.has(id)) id = `${slug(name)}-${n++}`;
  await writeJSON(`${dir}/${id}.json`, json);
  return id;
}

export const listPresets = () => listDir('presets');
export const getPreset = (id) => (id ? readJSON(`presets/${id}.json`) : null);
export const savePreset = (id, json) => writeJSON(`presets/${id}.json`, json);
export const importPreset = (name, json) => saveNamed('presets', name, { ...json, name: json.name || name });
export const deletePreset = (id) => fs.remove(`presets/${id}.json`);

export const listWorlds = () => listDir('worlds');
export const getWorld = (id) => readJSON(`worlds/${id}.json`);
export const importWorld = (name, json) => saveNamed('worlds', name, { ...json, name: json.name || name });
export const deleteWorld = (id) => fs.remove(`worlds/${id}.json`);

export const loadGlobalRegex = () => readJSON('regex/global.json', []);
export const saveGlobalRegex = (list) => writeJSON('regex/global.json', list);
export const saveWorld = (id, json) => writeJSON(`worlds/${id}.json`, json);
export const saveCharacterCard = (id, card) => writeJSON(`characters/${id}/card.json`, card);
