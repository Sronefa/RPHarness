// Personas: who the user is in the roleplay. Several, with one-tap switching.
//
//   personas/personas.json   { list: [{ id, name, description, position, depth, role }], active, characters, chats }
//   personas/<id>.png        optional picture (base64)
//
// position: "prompt" (where the preset puts the persona), "depth" (in the chat, depth messages from
// the end, as role) or "none" (name only). A chat's persona wins, then the character's, then active.

import { fs, readJSON, writeJSON } from './fs.js';

export const FILE = 'personas/personas.json';
let P = null;

/** Loads personas; the first time, the single persona from Settings becomes the first one. */
export async function load(settings) {
  const j = await readJSON(FILE, null);
  P = { list: [], active: null, characters: {}, chats: {}, ...(j || {}) };
  if (!P.list.length) {
    P.list.push({ id: 'me', name: settings?.userName || 'User', description: settings?.persona || '', position: 'prompt' });
    P.active = 'me';
    if (settings) await save();
  }
  return P;
}
const save = () => writeJSON(FILE, P);
export const list = () => P?.list || [];
export const get = (id) => list().find((p) => p.id === id) || null;

export function source({ charId, chatId } = {}) {
  if (charId && chatId && get(P?.chats[`${charId}/${chatId}`])) return 'chat';
  if (charId && get(P?.characters[charId])) return 'character';
  return 'default';
}
export function current({ charId, chatId } = {}) {
  return get(P?.chats[`${charId}/${chatId}`]) || get(P?.characters[charId]) || get(P?.active) || list()[0] || null;
}

const FIELDS = ['name', 'description', 'position', 'depth', 'role'];
/** Creates (no id) or changes a persona. */
export async function savePersona(fields) {
  let p = fields.id && get(fields.id);
  if (!p) {
    const base = String(fields.name || 'persona').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'persona';
    let id = base, n = 2;
    while (get(id)) id = `${base}-${n++}`;
    p = { id, name: 'User', description: '', position: 'prompt' };
    P.list.push(p);
  }
  for (const k of FIELDS) if (k in fields) p[k] = fields[k];
  if (!['prompt', 'depth', 'none'].includes(p.position)) p.position = 'prompt';
  await save();
  return p;
}
export async function removePersona(id) {
  if (P.list.length < 2) throw new Error('Keep at least one persona.');
  P.list = P.list.filter((p) => p.id !== id);
  for (const m of [P.characters, P.chats]) for (const k of Object.keys(m)) if (m[k] === id) delete m[k];
  if (P.active === id) P.active = P.list[0].id;
  await save();
  await fs.remove(`personas/${id}.png`).catch(() => {});
}
/** Uses a persona everywhere (id only), for a character (charId) or one chat (charId + chatId). id null clears a character/chat choice. */
export async function use(id, { charId, chatId } = {}) {
  if (id && !get(id)) throw new Error(`No persona "${id}"`);
  const set = (m, k) => { if (id) m[k] = id; else delete m[k]; };
  if (charId && chatId) set(P.chats, `${charId}/${chatId}`);
  else if (charId) set(P.characters, charId);
  else if (id) P.active = id;
  await save();
}
export async function avatar(id) {
  const b64 = await fs.readBase64(`personas/${id}.png`);
  return b64 ? `data:image/png;base64,${b64}` : null;
}
export const saveAvatar = (id, b64) => fs.writeBase64(`personas/${id}.png`, b64);

/** What the prompt builder and macros need from a persona. */
export const toSettings = (p) => (p ? { userName: p.name || 'User', persona: p.position === 'none' ? '' : p.description || '',
  personaPosition: p.position || 'prompt', personaDepth: p.depth ?? 2, personaRole: p.role || 'system' } : {});
