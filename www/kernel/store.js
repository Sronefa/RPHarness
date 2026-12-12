// Workspace layout and data access. Everything here is a plain file the builder
// (milestone 3) can read and edit.
//
//   harness.json                     settings
//   secrets.json                     API key (kept apart so it is easy to exclude from exports)
//   characters/<id>/card.json        normalised SillyTavern card
//   characters/<id>/avatar.png       base64 image
//   chats/<charId>/<chatId>.jsonl    one message per line
//   ui/theme.css                     theme, loaded unless in safe mode

import { fs, readJSON, writeJSON } from './fs.js';

export const DEFAULT_SETTINGS = {
  apiBase: 'https://nano-gpt.com/api/v1',
  model: '',
  temperature: 0.9,
  maxTokens: 800,
  contextTokens: 16000,
  userName: 'User',
  persona: '',
  mainPrompt: "Write {{char}}'s next reply in a fictional roleplay with {{user}}. Stay in character, be vivid and proactive, and never speak or act for {{user}}.",
  activeCharacter: null,
  activeChat: null,
};

export async function loadSettings() {
  const s = { ...DEFAULT_SETTINGS, ...(await readJSON('harness.json', {})) };
  s.apiKey = (await readJSON('secrets.json', {})).apiKey || '';
  return s;
}
export async function saveSettings(s) {
  const { apiKey, ...rest } = s;
  await writeJSON('harness.json', rest);
  await writeJSON('secrets.json', { apiKey: apiKey || '' });
}

const slug = (s) => (String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'char').slice(0, 40);

export async function listCharacters() {
  const out = [];
  for (const e of await fs.list('characters')) {
    if (!e.dir) continue;
    const card = await readJSON(`characters/${e.name}/card.json`);
    if (card) out.push({ id: e.name, card });
  }
  return out.sort((a, b) => a.card.data.name.localeCompare(b.card.data.name));
}

export async function saveCharacter({ card, avatarBase64 }) {
  const existing = new Set((await fs.list('characters')).map((e) => e.name));
  let id = slug(card.data.name), n = 2;
  while (existing.has(id)) id = `${slug(card.data.name)}-${n++}`;
  await writeJSON(`characters/${id}/card.json`, card);
  if (avatarBase64) await fs.writeBase64(`characters/${id}/avatar.png`, avatarBase64);
  return id;
}
export const getCharacter = (id) => readJSON(`characters/${id}/card.json`);
export const getAvatar = async (id) => {
  const b = await fs.readBase64(`characters/${id}/avatar.png`);
  return b ? `data:image/png;base64,${b}` : null;
};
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

export async function newChat(charId, card) {
  const chatId = new Date().toISOString().replace(/[:.]/g, '-');
  const d = card.data;
  const greetings = [d.first_mes, ...(d.alternate_greetings || [])].filter(Boolean);
  const msgs = greetings.length
    ? [{ role: 'assistant', content: greetings[0], swipes: greetings, swipe: 0, ts: Date.now() }]
    : [];
  await saveChat(charId, chatId, msgs);
  return chatId;
}

export async function ensureWorkspace() {
  if ((await fs.read('ui/theme.css')) == null) {
    const css = await fetch('default-workspace/ui/theme.css').then((r) => r.text()).catch(() => '');
    await fs.write('ui/theme.css', css);
  }
}
