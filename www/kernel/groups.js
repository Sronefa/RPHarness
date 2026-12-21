// Group chats: several characters in one chat.
//
//   groups/<id>.json   { id, name, members: [charId], muted: [charId], strategy, presence, scenario, rounds }
//   chats/<id>/...     its chats, like a character's. Group ids start with "group." (character ids never have a dot).
//
// Messages carry name and charId of who spoke. While a member replies, S.card is that member's card.
// strategy (who answers the user): natural (whoever is mentioned, then by talkativeness),
// list (everyone, in order), pooled (one who has not spoken since the user), manual (tap a name).
// presence: each message remembers who was unmuted (msg.present); the others never see it.

import { fs, readJSON, writeJSON } from './fs.js';
import * as store from './store.js';

export const STRATEGIES = { natural: 'Natural: whoever is mentioned, then the talkative ones', list: 'List: everyone, in order', pooled: 'Pooled: one at a time, nobody twice', manual: 'Manual: you tap who speaks' };
export const isGroupId = (id) => String(id || '').startsWith('group.');

export async function list() {
  const out = [];
  for (const e of await fs.list('groups')) if (e.name.endsWith('.json')) { const g = await readJSON(`groups/${e.name}`); if (g?.id) out.push(g); }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Loads a group with its members' cards and pictures (cards and avatars are not saved in the file). */
export async function load(id) {
  const g = await readJSON(`groups/${id}.json`);
  if (!g) return null;
  const cards = new Map(), avatars = new Map();
  for (const m of g.members || []) {
    const c = await store.getCharacter(m);
    if (c) { cards.set(m, c); avatars.set(m, await store.getAvatar(m)); }
  }
  if (!cards.size) return null;
  const out = { muted: [], strategy: 'natural', ...g, members: g.members.filter((m) => cards.has(m)) };
  Object.defineProperty(out, 'cards', { value: cards });
  Object.defineProperty(out, 'avatars', { value: avatars });
  return out;
}

export async function save(g) {
  if (!g.id) {
    const taken = new Set((await fs.list('groups')).map((e) => e.name));
    const base = `group.${store.slug(g.name || 'group')}`;
    g.id = base;
    for (let n = 2; taken.has(`${g.id}.json`); n++) g.id = `${base}-${n}`;
  }
  await writeJSON(`groups/${g.id}.json`, g);
  return g.id;
}
export async function remove(id) { await fs.remove(`groups/${id}.json`); await fs.remove(`chats/${id}`); }

/** The card a member speaks with; the group's own scenario replaces the card's. */
export function memberCard(g, id) {
  const c = g.cards.get(id);
  return c && g.scenario ? { ...c, data: { ...c.data, scenario: g.scenario } } : c;
}
export const activeMembers = (g) => g.members.filter((m) => !g.muted.includes(m)).map((id) => ({ id, card: g.cards.get(id) }));

/** A new chat opens with each member's greeting (V3 group_only_greetings first). */
export async function newChat(g, macro = (s) => s) {
  const chatId = new Date().toISOString().replace(/[:.]/g, '-');
  const msgs = [];
  for (const { id, card } of activeMembers(g)) {
    const d = card.data;
    const all = [...(d.group_only_greetings || []), d.first_mes, ...(d.alternate_greetings || [])].filter(Boolean)
      .map((t) => macro(t.replace(/{{char}}|<BOT>/gi, d.name)));
    if (all.length) msgs.push({ role: 'assistant', name: d.name, charId: id, content: all[0], ...(all.length > 1 ? { swipes: all, swipe: 0 } : {}), ts: Date.now() });
  }
  await store.saveChat(g.id, chatId, msgs);
  return chatId;
}

const wordIn = (text, name) => {
  const first = name.split(/\s+/)[0];
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])(${esc(name)}|${esc(first)})(?![\\p{L}\\p{N}])`, 'iu').exec(text)?.index ?? -1;
};

/** Who answers now, in order. */
export function pickSpeakers(g, msgs, rnd = Math.random) {
  const on = activeMembers(g);
  if (!on.length || g.strategy === 'manual') return [];
  if (g.strategy === 'list') return on.map((m) => m.id);
  const last = msgs[msgs.length - 1];
  if (g.strategy === 'pooled') {
    const since = new Set();
    for (let i = msgs.length - 1; i >= 0 && msgs[i].role !== 'user'; i--) since.add(msgs[i].charId);
    let pool = on.filter((m) => !since.has(m.id));
    if (!pool.length) pool = on.filter((m) => m.id !== last?.charId);
    if (!pool.length) pool = on;
    return [pool[Math.floor(rnd() * pool.length)].id];
  }
  const others = on.filter((m) => m.id !== last?.charId);
  const cands = others.length ? others : on;
  const text = String(last?.content || '');
  const named = cands.map((m) => ({ id: m.id, at: wordIn(text, m.card.data.name) })).filter((m) => m.at >= 0).sort((a, b) => a.at - b.at).map((m) => m.id);
  const talk = cands.filter((m) => !named.includes(m.id) && rnd() < Number(m.card.data.extensions?.talkativeness ?? 0.5) * (named.length ? 0.5 : 1)).map((m) => m.id);
  const out = [...named, ...talk];
  return out.length ? out : [cands[Math.floor(rnd() * cands.length)].id];
}

/** The messages a member knows about (all of them unless the group uses presence). */
export const seenBy = (g, id, msgs) => (g?.presence ? msgs.filter((m) => !m.present || m.present.includes(id) || m.charId === id) : msgs);
