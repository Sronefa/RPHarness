// Chats beyond the messages: titles, branches, author's notes, search.
//
//   chats/<charId>/<chatId>.jsonl     the messages (store.js)
//   chats/<charId>/index.json         { "<chatId>": { title, parent, at, note: { text, depth, role } } }
//   chats/<charId>/<chatId>.*.json    variables and pack data of that chat (copied when branching)

import { fs, readJSON, writeJSON } from './fs.js';
import * as store from './store.js';

const file = (charId) => `chats/${charId}/index.json`;
export const readIndex = (charId) => readJSON(file(charId), {});
export const meta = async (charId, chatId) => (await readIndex(charId))[chatId] || {};
export async function setMeta(charId, chatId, patch) {
  const idx = await readIndex(charId);
  const m = { ...(idx[chatId] || {}), ...patch };
  for (const k of Object.keys(m)) if (m[k] == null || m[k] === '') delete m[k];
  idx[chatId] = m;
  await writeJSON(file(charId), idx);
  return m;
}

/** "2026-12-12T18-30-…" → "2026-12-12 18:30". */
export const chatDate = (id) => String(id).replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d).*/, '$1 $2:$3');
export const chatTitle = (id, m) => m?.title || chatDate(id);

/** A short title from the first thing the user wrote. */
export function titleFrom(text) {
  const t = String(text || '').replace(/<[^>]*>/g, ' ').replace(/[*_"“”#`~]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > 48 ? t.slice(0, 46).replace(/\s\S*$/, '') + '…' : t;
}

const newId = () => new Date().toISOString().replace(/[:.]/g, '-');
async function sideFiles(charId, chatId) {
  return (await fs.list(`chats/${charId}`)).filter((e) => !e.dir && e.name.startsWith(`${chatId}.`) && e.name !== `${chatId}.jsonl`).map((e) => e.name);
}

/** Copies messages 0..upTo into a new chat, with the chat's variables and pack data. Returns its id. */
export async function branch(charId, chatId, msgs, upTo) {
  const id = newId();
  await store.saveChat(charId, id, structuredClone(msgs.slice(0, upTo + 1)));
  for (const f of await sideFiles(charId, chatId)) {
    const t = await fs.read(`chats/${charId}/${f}`);
    if (t != null) await fs.write(`chats/${charId}/${id}${f.slice(chatId.length)}`, t);
  }
  const m = await meta(charId, chatId);
  await setMeta(charId, id, { title: `${(m.title || chatDate(chatId)).replace(/ ⑂.*$/, '')} ⑂${upTo}`, parent: chatId, at: upTo, note: m.note });
  return id;
}

export async function removeChat(charId, chatId) {
  for (const f of await sideFiles(charId, chatId)) await fs.remove(`chats/${charId}/${f}`);
  await fs.remove(`chats/${charId}/${chatId}.jsonl`);
  const idx = await readIndex(charId);
  delete idx[chatId];
  await writeJSON(file(charId), idx);
}

/** Chats as a tree, newest first: [{ id, meta, depth }]; branches come under their parent. */
export async function chatTree(charId) {
  const ids = await store.listChats(charId);
  const idx = await readIndex(charId);
  const kids = {};
  const roots = [];
  for (const id of ids) { const p = idx[id]?.parent; if (p && p !== id && ids.includes(p)) (kids[p] ||= []).push(id); else roots.push(id); }
  const out = [], seen = new Set();
  const add = (id, depth) => { if (seen.has(id)) return; seen.add(id); out.push({ id, meta: idx[id] || {}, depth }); (kids[id] || []).forEach((k) => add(k, depth + 1)); };
  roots.forEach((id) => add(id, 0));
  ids.forEach((id) => add(id, 0));
  return out;
}

/** Finds text in chats: [{ charId, chatId, index, snippet, role }], newest chats first. */
export async function search(query, charIds, { max = 60 } = {}) {
  const q = String(query).toLowerCase().trim();
  const out = [];
  if (q.length < 2) return out;
  for (const charId of charIds) {
    for (const chatId of await store.listChats(charId)) {
      const msgs = await store.loadChat(charId, chatId);
      for (let i = msgs.length - 1; i >= 0; i--) {
        const text = String(msgs[i].content || '');
        const at = text.toLowerCase().indexOf(q);
        if (at < 0) continue;
        out.push({ charId, chatId, index: i, role: msgs[i].role, name: msgs[i].name,
          snippet: `${at > 40 ? '…' : ''}${text.slice(Math.max(0, at - 40), at + q.length + 60).replace(/\s+/g, ' ')}…` });
        if (out.length >= max) return out;
      }
    }
  }
  return out;
}
