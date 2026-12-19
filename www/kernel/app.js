// RP Harness kernel UI: chat, characters, presets, regex, lorebooks, builder, settings.
import { h } from './dom.js';
import { fs, isNative, workspaceUrl } from './fs.js';
import * as store from './store.js';
import { parseCardBytes } from './card.js';
import { buildRequest, DEFAULT_PRESET, getOrder, isPreset } from './preset.js';
import { evaluateMacros, makeEnv } from './macros.js';
import { applyRegex, normalizeScripts, PLACEMENT } from './regex.js';
import { normalizeBook } from './worldinfo.js';
import { formatMessage, mountHtml } from './render.js';
import { streamChat, listModels } from './llm.js';
import { builderScreen, historyScreen } from './builder.js';
import * as device from './device.js';
import * as xport from './export.js';
import * as themes from './themes.js';

const S = {
  settings: null,
  charId: null, card: null, avatar: null,
  chatId: null, msgs: [],
  preset: null, presetId: null,
  globalRegex: [],
  worlds: [], // normalised active lorebooks
  vars: { local: {}, global: {} },
  busy: null, // AbortController while generating
  safe: false,
  errors: [],
};

// ---------- errors (shown to the builder so it can fix what it broke) ----------
const hooks = { message: [], screen: [] };
const extraMenu = [];
let saveErrTimer = 0;
export function logError(where, err) {
  const message = String(err?.stack || err?.message || err).slice(0, 1500);
  console.error(where, err);
  S.errors.push({ ts: Date.now(), where, message });
  S.errors = S.errors.slice(-30);
  clearTimeout(saveErrTimer);
  saveErrTimer = setTimeout(() => fs.write('builder/errors.json', JSON.stringify(S.errors, null, 1)).catch(() => {}), 500);
}
window.addEventListener('error', (e) => logError('window', e.error || e.message));
window.addEventListener('unhandledrejection', (e) => logError('promise', e.reason));
function runHooks(name, ...args) {
  for (const fn of hooks[name]) { try { fn(...args); } catch (e) { logError(`extension hook "${name}"`, e); } }
}

const root = () => document.getElementById('app');

// ---------- shared helpers ----------
const scripts = () => [
  ...S.globalRegex,
  ...(S.preset?.extensions?.regex_scripts || []),
  ...(S.card?.data?.extensions?.regex_scripts || []),
];
const macroCtx = () => ({ env: makeEnv({ card: S.card, settings: S.settings }), vars: S.vars, chat: S.msgs, chatId: S.chatId });
const macro = (s, post) => evaluateMacros(s, macroCtx(), post);

function books() {
  const out = [...S.worlds];
  const cb = S.card?.data?.character_book;
  if (cb?.entries?.length) { try { out.push(normalizeBook(cb, 'Character book')); } catch {} }
  return out;
}

async function saveVars() {
  await store.saveGlobalVars(S.vars.global);
  if (S.charId && S.chatId) await store.saveChatVars(S.charId, S.chatId, S.vars.local);
}

async function loadPreset() {
  S.presetId = S.settings.activePreset;
  S.preset = S.presetId ? await store.getPreset(S.presetId) : null;
  if (S.presetId && !S.preset) { S.presetId = S.settings.activePreset = null; }
}
async function loadWorlds() {
  S.worlds = [];
  for (const id of S.settings.activeWorlds || []) {
    const w = await store.getWorld(id);
    if (w) { try { S.worlds.push(normalizeBook(w, id)); } catch {} }
  }
}

// ---------- navigation (Android back button walks history) ----------
function go(screen, arg, push = true) {
  if (push) history.pushState({ screen, arg }, '', location.search);
  render(screen, arg);
}
window.addEventListener('popstate', (e) => render(e.state?.screen || 'chat', e.state?.arg));

async function render(screen, arg) {
  if (S.busy && screen !== 'chat') S.busy.abort();
  const el = root();
  const screens = { settings: settingsScreen, characters: charactersScreen, presets: presetsScreen,
    preset: presetScreen, regex: regexScreen, lorebooks: lorebooksScreen,
    builder: () => builderScreen(ui()), history: () => historyScreen(ui()) };
  let node;
  try { node = await (screens[screen] || chatScreen)(arg); }
  catch (e) { logError(`screen ${screen}`, e); node = h('pre.fatal', `This screen failed: ${e.message}`); }
  const banners = [S.safe && safeBanner(), !S.safe && window.RPH?.kernelNotice && kernelBanner()].filter(Boolean);
  el.replaceChildren(...banners, node);
  runHooks('screen', screen || 'chat', node);
}

function kernelBanner() {
  const n = window.RPH.kernelNotice;
  return h('div.safe-banner', n.text, ' ', n.action && h('button.link', { onclick: n.action }, n.actionLabel));
}

// Helpers handed to builder.js and to UI extensions.
const ui = () => ({ h, S, toast, go, render: (sc) => render(sc), header, iconBtn, back, sheet, navMenu, confirmInline, logError, errors: () => S.errors });

function safeBanner() {
  return h('div.safe-banner', 'Safe mode: workspace UI is off. ',
    h('button.link', { onclick: () => { location.search = ''; } }, 'Exit safe mode'));
}

function toast(msg, ms = 3500) {
  document.querySelector('.toast')?.remove();
  const t = h('div.toast', msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

function header(title, left, right) {
  return h('header.bar', left, h('div.bar-title', title), right || h('span.spacer'));
}
const iconBtn = (label, title, onclick) => h('button.icon', { title, 'aria-label': title, onclick }, label);
const back = () => iconBtn('‹', 'Back', () => history.back());

function sheet(...content) {
  const close = () => el.remove();
  const el = h('div.sheet', { onclick: (e) => { if (e.target === el) close(); } }, h('div.sheet-body', ...content));
  document.body.append(el);
  return close;
}

function navMenu() {
  const item = (label, screen) => h('button', { onclick: () => { close(); go(screen); } }, label);
  const close = sheet(
    item('Chat', 'chat'),
    item('Characters', 'characters'),
    item('Presets', 'presets'),
    item('Regex scripts', 'regex'),
    item('Lorebooks', 'lorebooks'),
    item('🛠 Builder', 'builder'),
    item('Change history', 'history'),
    extraMenu.map(([label, fn]) => h('button', { onclick: () => { close(); try { fn(); } catch (e) { logError('menu item', e); } } }, label)),
    item('Settings', 'settings'),
    h('button', { onclick: () => close() }, 'Close'));
}

// First tap arms the button, second tap within 3 s confirms (no blocking dialogs).
function confirmInline(btn) {
  if (btn.dataset.armed) return true;
  btn.dataset.armed = '1';
  btn.classList.add('armed');
  toast('Tap again to confirm');
  setTimeout(() => { delete btn.dataset.armed; btn.classList.remove('armed'); }, 3000);
  return false;
}

function filePicker(accept, onFiles) {
  const input = h('input', { type: 'file', accept, multiple: true, hidden: true });
  input.addEventListener('change', async () => { await onFiles([...input.files]); input.value = ''; });
  return input;
}
const readJsonFile = async (f) => JSON.parse(await f.text());

async function exportFile(name, data, mime) {
  try { toast(`Saved to ${await xport.saveFile(name, data, mime)}`, 5000); }
  catch (e) { toast(`Export failed: ${e.message}`, 6000); }
}
const jsonText = (v) => JSON.stringify(v, null, 2);

function toggle(checked, onchange) {
  const t = h('input.switch', { type: 'checkbox', checked });
  t.addEventListener('click', (e) => e.stopPropagation());
  t.addEventListener('change', () => onchange(t.checked));
  return t;
}

// ---------- chat ----------
async function openCharacter(id, chatId) {
  S.charId = id;
  S.card = await store.getCharacter(id);
  S.avatar = await store.getAvatar(id);
  S.msgs = [];
  S.chatWindow = 0;
  S.vars.local = {};
  if (!chatId) chatId = (await store.listChats(id))[0] || (await store.newChat(id, S.card, macro));
  S.chatId = chatId;
  S.msgs = await store.loadChat(id, chatId);
  S.vars.local = await store.loadChatVars(id, chatId);
  S.settings.activeCharacter = id;
  S.settings.activeChat = chatId;
  await store.saveSettings(S.settings);
}

const persist = () => store.saveChat(S.charId, S.chatId, S.msgs);

const CHAT_WINDOW = 30;

async function chatScreen() {
  if (!S.card) {
    return h('div.screen',
      header('RP Harness', iconBtn('☰', 'Menu', navMenu), iconBtn('⚙', 'Settings', () => go('settings'))),
      h('div.empty',
        h('p', 'No character yet.'),
        h('button.primary', { onclick: () => go('characters') }, 'Import a character card'),
        !S.settings.apiKey && h('p.muted', 'Then add your NanoGPT API key in Settings.')));
  }
  const name = S.card.data.name;
  const list = h('div.messages');
  const input = h('textarea.input', { rows: 1, placeholder: 'Message…', enterKeyHint: 'enter' });
  const sendBtn = h('button.send', { 'aria-label': 'Send' }, '➤');

  const titleEl = h('div.who', S.avatar && h('img.avatar', { src: S.avatar, alt: '' }), h('span', name));
  // Long-press the title for 1.5 s to reboot into safe mode.
  let lp;
  titleEl.addEventListener('pointerdown', () => { lp = setTimeout(() => { location.search = '?safe'; }, 1500); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => titleEl.addEventListener(ev, () => clearTimeout(lp)));

  // Only the newest messages are rendered (heavy presets make each one costly on a phone).
  const draw = ({ keepScroll = false } = {}) => {
    const from = Math.max(0, S.msgs.length - (S.chatWindow ||= CHAT_WINDOW));
    const prevHeight = list.scrollHeight, prevTop = list.scrollTop;
    list.replaceChildren(
      from > 0 ? h('button.load-earlier', { onclick: () => { S.chatWindow += CHAT_WINDOW; draw({ keepScroll: true }); } },
        `Show ${Math.min(from, CHAT_WINDOW)} earlier messages (${from} hidden)`) : '',
      ...S.msgs.slice(from).map((m, k) => messageEl(m, from + k, draw)));
    list.scrollTop = keepScroll ? list.scrollHeight - prevHeight + prevTop : list.scrollHeight;
  };

  const autoGrow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
  input.addEventListener('input', autoGrow);

  sendBtn.addEventListener('click', async () => {
    if (S.busy) { S.busy.abort(); return; }
    const text = input.value.trim();
    if (text) {
      const stored = applyRegex(scripts(), text, PLACEMENT.USER_INPUT, {}, macro);
      S.msgs.push({ role: 'user', content: stored, ts: Date.now() });
      input.value = '';
      autoGrow();
      await persist();
    }
    if (!S.msgs.length) return;
    await generate(draw);
  });

  const screen = h('div.screen.chat',
    header(titleEl, iconBtn('☰', 'Menu', navMenu), iconBtn('⋯', 'Chat menu', chatMenu)),
    list,
    h('div.composer', input, sendBtn));
  queueMicrotask(draw);
  return screen;
}

function renderInto(el, m, i) {
  mountHtml(el, formatMessage(m.content, { scripts: scripts(), isUser: m.role === 'user', depth: S.msgs.length - 1 - i, macro }));
}

function messageEl(m, i, redraw) {
  const isUser = m.role === 'user';
  const body = h('div.text');
  renderInto(body, m, i);
  const last = i === S.msgs.length - 1;
  const swipes = !isUser && m.swipes?.length > 1;
  const tools = h('div.msg-tools',
    swipes && iconBtn('‹', 'Previous swipe', () => swipeTo(m, -1, redraw)),
    swipes && h('span.muted', `${(m.swipe ?? 0) + 1}/${m.swipes.length}`),
    swipes && iconBtn('›', 'Next swipe', () => swipeTo(m, 1, redraw)),
    !isUser && last && iconBtn('↻', 'Regenerate', () => regenerate(redraw)),
    !isUser && last && iconBtn('⇥', 'Continue', () => generate(redraw, { continueMsg: m })),
    iconBtn('✎', 'Edit', () => editMessage(m, body, redraw)),
    iconBtn('🗑', 'Delete', async () => { S.msgs.splice(i, 1); await persist(); redraw(); }));
  const el = h(`div.msg.${isUser ? 'user' : 'char'}`, { 'data-i': String(i) },
    h('div.name', isUser ? S.settings.userName : S.card.data.name),
    m.reasoning && h('details.reasoning', h('summary', 'Reasoning'), h('div', m.reasoning)),
    body,
    tools);
  runHooks('message', el, m, i);
  return el;
}

async function swipeTo(m, dir, redraw) {
  m.swipe = ((m.swipe ?? 0) + dir + m.swipes.length) % m.swipes.length;
  m.content = m.swipes[m.swipe];
  await persist();
  redraw();
}

async function regenerate(redraw) {
  const last = S.msgs[S.msgs.length - 1];
  if (!last || last.role === 'user') return;
  S.msgs.pop();
  await generate(redraw, { previous: last });
}

function editMessage(m, body, redraw) {
  const ta = h('textarea.edit', { value: m.content, rows: 8 });
  const save = h('button.primary', { onclick: async () => {
    const placement = m.role === 'user' ? PLACEMENT.USER_INPUT : PLACEMENT.AI_OUTPUT;
    m.content = applyRegex(scripts(), ta.value, placement, { isEdit: true }, macro);
    if (m.swipes) m.swipes[m.swipe ?? 0] = m.content;
    await persist();
    redraw();
  } }, 'Save');
  const editor = h('div', ta, h('div.row', save, h('button', { onclick: redraw }, 'Cancel')));
  body.replaceWith(editor);
  ta.focus();
}

async function generate(redraw, { previous, continueMsg } = {}) {
  const s = S.settings;
  if (!s.apiKey) { toast('Add your API key in Settings first.'); return; }
  if (!s.model) { toast('Pick a model in Settings first.'); return; }

  let req;
  try {
    req = buildRequest({
      preset: S.preset || DEFAULT_PRESET, card: S.card, settings: s, chat: S.msgs, vars: S.vars,
      books: books(), scripts: scripts(), chatId: S.chatId, type: continueMsg ? 'continue' : 'normal',
    });
  } catch (e) { toast('Prompt error: ' + e.message, 6000); console.error(e); return; }

  const msg = continueMsg || { role: 'assistant', content: '', ts: Date.now() };
  const startLen = msg.content.length;
  if (previous) msg.swipes = previous.swipes?.length ? [...previous.swipes] : [previous.content];
  if (!continueMsg) S.msgs.push(msg);
  redraw();
  const idx = S.msgs.indexOf(msg);
  const bubble = () => document.querySelector(`.messages .msg[data-i="${idx}"] .text`);

  S.busy = new AbortController();
  const sendBtn = document.querySelector('.send');
  sendBtn?.classList.add('stop');
  if (sendBtn) sendBtn.textContent = '■';
  let timer = 0;
  const paint = () => {
    timer = 0;
    const b = bubble();
    if (b) { renderInto(b, msg, idx); b.closest('.messages').scrollTop = 1e9; }
  };
  try {
    for await (const chunk of streamChat({
      apiBase: s.apiBase, apiKey: s.apiKey, model: s.model, messages: req.messages, params: req.params, signal: S.busy.signal,
    })) {
      if (chunk.reasoning) msg.reasoning = (msg.reasoning || '') + chunk.reasoning;
      if (chunk.content) msg.content += chunk.content;
      if (!timer) timer = setTimeout(paint, 120);
    }
  } catch (e) {
    if (e.name !== 'AbortError') toast('Generation failed: ' + e.message, 6000);
  } finally {
    clearTimeout(timer);
    S.busy = null;
    if (sendBtn) { sendBtn.classList.remove('stop'); sendBtn.textContent = '➤'; }
  }
  if (!continueMsg && !msg.content.trim()) {
    S.msgs.pop();
    if (previous) S.msgs.push(previous);
  } else if (msg.content.length > startLen) {
    msg.content = applyRegex(scripts(), msg.content, PLACEMENT.AI_OUTPUT, {}, macro);
    if (msg.swipes && !continueMsg) { msg.swipes.push(msg.content); msg.swipe = msg.swipes.length - 1; }
    else if (msg.swipes) msg.swipes[msg.swipe ?? 0] = msg.content;
  }
  await persist();
  await saveVars();
  redraw();
}

const importChatPicker = filePicker('.jsonl,application/jsonl,application/json,text/plain', async (files) => {
  let last;
  for (const f of files) {
    try {
      const { msgs, vars } = xport.chatFromST(await f.text());
      const chatId = new Date().toISOString().replace(/[:.]/g, '-') + (files.length > 1 ? `-${files.indexOf(f)}` : '');
      await store.saveChat(S.charId, chatId, msgs);
      await store.saveChatVars(S.charId, chatId, vars);
      last = chatId;
      toast(`Imported ${msgs.length} messages`);
    } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
  }
  if (last) { await openCharacter(S.charId, last); render('chat'); }
});

function chatMenu() {
  const close = sheet(
    h('button', { onclick: async () => { close(); await openCharacter(S.charId, await store.newChat(S.charId, S.card, macro)); render('chat'); } }, 'New chat'),
    h('button', { onclick: async () => { close(); await pickChat(); } }, 'Past chats'),
    h('button', { onclick: () => {
      close();
      exportFile(`${xport.safeName(S.card.data.name)} - ${S.chatId}.jsonl`,
        xport.chatToST(S.msgs, { userName: S.settings.userName, charName: S.card.data.name, vars: S.vars.local }), 'application/jsonl');
    } }, 'Export chat (SillyTavern .jsonl)'),
    h('button', { onclick: () => { close(); importChatPicker.click(); } }, 'Import chat (SillyTavern .jsonl)'),
    h('button', { onclick: () => { close(); go('presets'); } }, `Preset: ${S.preset?.name || S.presetId || 'Default'}`),
    h('button', { onclick: () => close() }, 'Cancel'));
}

async function pickChat() {
  const ids = await store.listChats(S.charId);
  const close = sheet(
    h('h3', 'Chats with ' + S.card.data.name),
    ids.map((id) => h('button', { className: id === S.chatId ? 'active' : '',
      onclick: async () => { close(); await openCharacter(S.charId, id); render('chat'); } },
    id.replace(/T(\d\d)-(\d\d).*/, ' $1:$2'))),
    h('button', { onclick: () => close() }, 'Cancel'));
}

// ---------- characters ----------
async function charactersScreen() {
  const chars = await store.listCharacters();
  const file = filePicker('.png,.json,image/png,application/json', async (files) => {
    let last;
    for (const f of files) {
      try {
        const parsed = parseCardBytes(await f.arrayBuffer(), f.name);
        last = await store.saveCharacter(parsed);
        const d = parsed.card.data;
        const extras = [d.character_book?.entries?.length && `${d.character_book.entries.length} lore entries`,
          d.extensions?.regex_scripts?.length && `${d.extensions.regex_scripts.length} regex scripts`].filter(Boolean);
        toast(`Imported ${d.name}${extras.length ? ' with ' + extras.join(' and ') : ''}`);
      } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
    }
    if (last) { await openCharacter(last); go('chat'); } else render('characters');
  });

  const rows = await Promise.all(chars.map(async ({ id, card }) => {
    const av = await store.getAvatar(id);
    return h('div.row-item', { onclick: async () => { await openCharacter(id); go('chat'); } },
      av ? h('img.avatar.big', { src: av, alt: '' }) : h('div.avatar.big.placeholder', card.data.name[0]),
      h('div.item-info', h('strong', card.data.name),
        h('span.muted', (card.data.tags || []).slice(0, 4).join(' · ') || card.spec)),
      iconBtn('⇩', 'Export', (e) => { e.stopPropagation(); exportCharacterMenu(id, card); }),
      iconBtn('🗑', 'Delete', async (e) => {
        e.stopPropagation();
        if (!confirmInline(e.currentTarget)) return;
        await store.deleteCharacter(id);
        if (S.charId === id) { S.charId = S.card = null; S.msgs = []; }
        render('characters');
      }));
  }));

  return h('div.screen',
    header('Characters', back()),
    h('div.list', rows.length ? rows : h('p.muted.pad', 'Import a SillyTavern card (PNG or JSON).')),
    h('div.footer', file, h('button.primary', { onclick: () => file.click() }, 'Import card')));
}

function exportCharacterMenu(id, card) {
  const base = xport.safeName(card.data.name);
  const close = sheet(
    h('h3', `Export ${card.data.name}`),
    h('button', { onclick: async () => {
      close();
      const b64 = await fs.readBase64(`characters/${id}/avatar.png`);
      await exportFile(`${base}.png`, await xport.cardPng(card, b64 ? xport.fromB64(b64) : null), 'image/png');
    } }, 'Card as PNG (SillyTavern V2 + V3)'),
    h('button', { onclick: () => { close(); exportFile(`${base}.json`, jsonText(xport.cardV2(card)), 'application/json'); } }, 'Card as JSON (V2)'),
    h('button', { onclick: async () => {
      close();
      const chats = await store.listChats(id);
      if (!chats.length) { toast('No chats yet'); return; }
      for (const chatId of chats) {
        const vars = await store.loadChatVars(id, chatId);
        const text = xport.chatToST(await store.loadChat(id, chatId), { userName: S.settings.userName, charName: card.data.name, vars });
        await exportFile(`${base} - ${chatId}.jsonl`, text, 'application/jsonl');
      }
    } }, 'All chats (SillyTavern .jsonl)'),
    h('button', { onclick: () => close() }, 'Cancel'));
}

// ---------- presets ----------
async function setActivePreset(id) {
  S.settings.activePreset = id;
  await store.saveSettings(S.settings);
  await loadPreset();
}

async function presetsScreen() {
  const presets = await store.listPresets();
  const file = filePicker('.json,application/json', async (files) => {
    for (const f of files) {
      try {
        const json = await readJsonFile(f);
        if (!isPreset(json)) throw new Error('not a Chat Completion preset (needs prompts and prompt_order)');
        const name = json.name || f.name.replace(/\.json$/i, '');
        const id = await store.importPreset(name, json);
        await setActivePreset(id);
        const rx = json.extensions?.regex_scripts?.length || 0;
        toast(`Imported ${name}: ${json.prompts.length} prompts${rx ? `, ${rx} regex scripts` : ''}`);
      } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
    }
    render('presets');
  });

  const row = (id, name, sub) => h('div.row-item', { onclick: async () => { await setActivePreset(id); render('presets'); } },
    h('input', { type: 'radio', name: 'preset', checked: S.settings.activePreset === id, tabIndex: -1 }),
    h('div.item-info', h('strong', name), h('span.muted', sub)),
    id && iconBtn('✎', 'Edit prompts', (e) => { e.stopPropagation(); go('preset', id); }),
    id && iconBtn('⇩', 'Export', async (e) => {
      e.stopPropagation();
      const json = await store.getPreset(id);
      exportFile(`${xport.safeName(json.name || id)}.json`, jsonText(json), 'application/json');
    }),
    id && iconBtn('🗑', 'Delete', async (e) => {
      e.stopPropagation();
      if (!confirmInline(e.currentTarget)) return;
      await store.deletePreset(id);
      if (S.settings.activePreset === id) await setActivePreset(null);
      render('presets');
    }));

  return h('div.screen',
    header('Presets', back()),
    h('div.list',
      row(null, 'Default', 'Built-in, SillyTavern default prompt order'),
      presets.map(({ id, json }) => row(id, json.name || id,
        `${json.prompts?.length || 0} prompts · ${json.extensions?.regex_scripts?.length || 0} regex`))),
    h('div.footer', file, h('button.primary', { onclick: () => file.click() }, 'Import ST preset (.json)')));
}

async function presetScreen(id) {
  const preset = await store.getPreset(id);
  if (!preset) return presetsScreen();
  const save = async () => { await store.savePreset(id, preset); if (S.presetId === id) S.preset = preset; };
  const byId = new Map(preset.prompts.map((p) => [p.identifier, p]));
  const order = getOrder(preset);

  const rows = order.map((o) => {
    const p = byId.get(o.identifier) || { identifier: o.identifier, name: o.identifier };
    const isHeader = !p.marker && !(p.content || '').trim();
    const badge = p.marker ? 'marker' : Number(p.injection_position) === 1 ? `@${p.injection_depth ?? 4} ${p.role || 'system'}` : p.role || 'system';
    return h(`div.row-item.prompt${isHeader ? '.header' : ''}${o.enabled ? '' : '.off'}`,
      { onclick: () => !p.marker && editPrompt(p, save) },
      toggle(o.enabled, async (v) => { o.enabled = v; await save(); }),
      h('div.item-info', h('span', p.name || p.identifier), h('span.muted.small', badge)));
  });

  return h('div.screen',
    header(preset.name || id, back()),
    h('p.muted.pad.small', 'Toggle prompts on or off, tap one to edit it. Changes are saved into the preset.'),
    h('div.list', rows));
}

function editPrompt(p, save) {
  const ta = h('textarea.edit.tall', { value: p.content || '' });
  const close = sheet(
    h('h3', p.name || p.identifier),
    h('p.muted.small', `Role: ${p.role || 'system'}${Number(p.injection_position) === 1 ? ` · in chat at depth ${p.injection_depth ?? 4}` : ''}`),
    ta,
    h('div.row',
      h('button.primary', { onclick: async () => { p.content = ta.value; await save(); close(); toast('Saved'); } }, 'Save'),
      h('button', { onclick: () => close() }, 'Cancel')));
}

// ---------- regex ----------
async function regexScreen() {
  const section = (title, list, save, empty) => h('div',
    h('h3.section', `${title} (${list.length})`),
    list.length ? list.map((s) => h(`div.row-item${s.disabled ? '.off' : ''}`,
      toggle(!s.disabled, async (v) => { s.disabled = !v; await save(); }),
      h('div.item-info', h('span', s.scriptName || 'Unnamed'),
        h('span.muted.small', [
          s.markdownOnly ? 'display only' : s.promptOnly ? 'prompt only' : 'edits message',
          (s.placement || []).map((p) => ({ 1: 'user', 2: 'AI', 5: 'lore', 6: 'reasoning' }[p] || p)).join('+'),
        ].join(' · '))))) : h('p.muted.pad.small', empty));

  const file = filePicker('.json,application/json', async (files) => {
    for (const f of files) {
      try {
        const add = normalizeScripts(await readJsonFile(f));
        if (!add.length) throw new Error('no regex scripts found');
        S.globalRegex.push(...add);
        await store.saveGlobalRegex(S.globalRegex);
        toast(`Imported ${add.length} script(s)`);
      } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
    }
    render('regex');
  });

  return h('div.screen',
    header('Regex scripts', back()),
    h('div.list',
      section('Global', S.globalRegex, () => store.saveGlobalRegex(S.globalRegex), 'Import ST regex exports to use them with every character.'),
      section(`Preset: ${S.preset?.name || 'Default'}`, S.preset?.extensions?.regex_scripts || [],
        () => store.savePreset(S.presetId, S.preset), 'The active preset has no regex scripts.'),
      section(`Character: ${S.card?.data?.name || 'none'}`, S.card?.data?.extensions?.regex_scripts || [],
        () => store.saveCharacterCard(S.charId, S.card), 'The active character has no regex scripts.')),
    h('div.footer', file,
      h('button', { onclick: () => {
        if (!S.globalRegex.length) { toast('No global scripts'); return; }
        exportFile('regex-global.json', jsonText(S.globalRegex), 'application/json');
      } }, 'Export'),
      h('button.primary', { onclick: () => file.click() }, 'Import global regex (.json)')));
}

// ---------- lorebooks ----------
/** Card-embedded book (V2 array) → SillyTavern World Info file. */
function cardBookToWorld(cb) {
  const entries = {};
  (cb.entries || []).forEach((e, i) => {
    const pos = e.extensions?.position ?? (e.position === 'before_char' ? 0 : 1);
    entries[i] = {
      uid: i, key: e.keys || [], keysecondary: e.secondary_keys || [], comment: e.comment || e.name || '',
      content: e.content || '', constant: !!e.constant, selective: !!e.selective, order: e.insertion_order ?? 100,
      position: pos, disable: e.enabled === false, depth: e.extensions?.depth ?? 4, probability: e.extensions?.probability ?? 100,
      useProbability: e.extensions?.useProbability ?? true, selectiveLogic: e.extensions?.selectiveLogic ?? 0,
      role: e.extensions?.role ?? null, excludeRecursion: !!e.extensions?.exclude_recursion, addMemo: true,
    };
  });
  return { name: cb.name || '', entries };
}

async function lorebooksScreen() {
  const worlds = await store.listWorlds();
  const active = new Set(S.settings.activeWorlds || []);
  const file = filePicker('.json,application/json', async (files) => {
    for (const f of files) {
      try {
        const json = await readJsonFile(f);
        const book = normalizeBook(json, f.name);
        const id = await store.importWorld(json.name || f.name.replace(/\.json$/i, ''), json);
        S.settings.activeWorlds = [...(S.settings.activeWorlds || []), id];
        await store.saveSettings(S.settings);
        toast(`Imported ${book.entries.length} entries`);
      } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
    }
    await loadWorlds();
    render('lorebooks');
  });
  const cb = S.card?.data?.character_book;
  return h('div.screen',
    header('Lorebooks', back()),
    h('div.list',
      cb?.entries?.length ? h('div.row-item', h('div.item-info', h('strong', `${S.card.data.name}'s book`),
        h('span.muted.small', `${cb.entries.length} entries · always on with this character`)),
        iconBtn('⇩', 'Export', () => exportFile(`${xport.safeName(cb.name || S.card.data.name)}.json`, jsonText(cardBookToWorld(cb)), 'application/json'))) : null,
      worlds.length ? worlds.map(({ id, json }) => h('div.row-item',
        toggle(active.has(id), async (v) => {
          const set = new Set(S.settings.activeWorlds || []);
          v ? set.add(id) : set.delete(id);
          S.settings.activeWorlds = [...set];
          await store.saveSettings(S.settings);
          await loadWorlds();
        }),
        h('div.item-info', h('span', json.name || id),
          h('span.muted.small', `${Object.keys(json.entries || {}).length} entries`)),
        iconBtn('⇩', 'Export', () => exportFile(`${xport.safeName(json.name || id)}.json`, jsonText(json), 'application/json')),
        iconBtn('🗑', 'Delete', async (e) => {
          if (!confirmInline(e.currentTarget)) return;
          await store.deleteWorld(id);
          S.settings.activeWorlds = (S.settings.activeWorlds || []).filter((x) => x !== id);
          await store.saveSettings(S.settings);
          await loadWorlds();
          render('lorebooks');
        }))) : h('p.muted.pad.small', 'Import SillyTavern World Info files. Active ones apply to every chat.')),
    h('div.footer', file, h('button.primary', { onclick: () => file.click() }, 'Import lorebook (.json)')));
}

// ---------- settings ----------
async function settingsScreen() {
  const s = S.settings;
  const field = (label, key, attrs = {}) => {
    const { multiline, nullable, ...rest } = attrs;
    const inp = h(multiline ? 'textarea' : 'input', { value: s[key] ?? '', ...rest });
    inp.addEventListener('change', () => {
      const v = inp.value.trim();
      s[key] = rest.type === 'number' ? (v === '' && nullable ? null : +v) : inp.value;
      store.saveSettings(s);
    });
    return h('label.field', h('span', label), inp);
  };
  const modelSel = h('select', h('option', { value: s.model }, s.model || '(none)'));
  modelSel.addEventListener('change', () => { s.model = modelSel.value; store.saveSettings(s); });
  const loadModels = async () => {
    try {
      const ids = await listModels(s);
      modelSel.replaceChildren(...ids.map((id) => h('option', { value: id, selected: id === s.model }, id)));
      if (!s.model && ids.length) { s.model = ids[0]; store.saveSettings(s); }
      toast(`${ids.length} models`);
    } catch (e) { toast('Could not load models: ' + e.message, 6000); }
  };
  const modelManual = h('input', { placeholder: 'or type a model id', value: '' });
  modelManual.addEventListener('change', () => {
    if (!modelManual.value.trim()) return;
    s.model = modelManual.value.trim();
    modelSel.replaceChildren(h('option', { value: s.model }, s.model));
    store.saveSettings(s);
  });
  const p = S.preset || DEFAULT_PRESET;

  return h('div.screen',
    header('Settings', back()),
    h('div.form',
      h('h3', 'Connection'),
      field('API base URL', 'apiBase', { inputMode: 'url' }),
      field('API key', 'apiKey', { type: 'password', autocomplete: 'off' }),
      h('label.field', h('span', 'Model'), h('div.row', modelSel, h('button', { onclick: loadModels }, 'Load'))),
      modelManual,
      h('h3', 'Generation'),
      h('p.muted.small', `Empty fields use the preset (${p.name || 'Default'}): temperature ${p.temperature}, reply ${p.openai_max_tokens} tokens, context ${p.openai_max_context} tokens.`),
      field('Temperature', 'temperature', { type: 'number', step: '0.05', min: '0', max: '2', nullable: true, placeholder: String(p.temperature) }),
      field('Max reply tokens', 'maxTokens', { type: 'number', step: '50', nullable: true, placeholder: String(p.openai_max_tokens) }),
      field('Context size (tokens)', 'contextTokens', { type: 'number', step: '1000', nullable: true, placeholder: String(p.openai_max_context) }),
      h('h3', 'You'),
      field('Your name', 'userName'),
      field('Persona description', 'persona', { multiline: true, rows: 3 }),
      h('h3', 'Lorebooks'),
      field('Scan depth (messages)', 'wiScanDepth', { type: 'number', min: '0' }),
      field('Budget (% of context)', 'wiBudgetPercent', { type: 'number', min: '1', max: '100' }),
      h('h3', 'Builder'),
      field('Builder model (empty = same as chat)', 'builderModel', { placeholder: s.model || 'model id' }),
      field('Builder context (tokens)', 'builderContextTokens', { type: 'number', step: '1000', nullable: true, placeholder: '60000' }),
      h('p.muted.small', `App code in use: ${window.RPH?.kernel || 'built-in'}.`),
      h('div.row', h('button', { onclick: async (e) => {
        if (!confirmInline(e.currentTarget)) return;
        await window.RPH?.resetKernel?.(); toast('Built-in code restored'); setTimeout(() => location.reload(), 500);
      } }, 'Restore built-in app code')),
      await appearanceSection(),
      backupSection(),
      phoneAccessSection(field),
      h('h3', 'Recovery'),
      h('p.muted', 'Safe mode starts the built-in UI without workspace customisations. You can also long-press the character name in the chat header.'),
      h('div.row',
        h('button', { onclick: () => { location.search = '?safe'; } }, 'Restart in safe mode'),
        h('button', { onclick: async (e) => {
          if (!confirmInline(e.currentTarget)) return;
          await fs.remove('ui/theme.css'); await store.ensureWorkspace(); toast('Theme reset'); location.reload();
        } }, 'Reset theme')),
      h('p.muted.small', `Storage: ${isNative ? 'app files (Android)' : 'browser IndexedDB'} · v${window.RPH?.version || 'dev'}`)));
}

// ---------- appearance and backups (milestone 5) ----------
async function appearanceSection() {
  const css = (await fs.read('ui/theme.css')) || '';
  const now = themes.currentTheme(css);
  const size = parseInt(themes.readVars(css)['--font-size'], 10) || 16;
  const sizeLabel = h('span', `Text size: ${size}px`);
  const slider = h('input', { type: 'range', min: '12', max: '24', step: '1', value: String(size) });
  slider.addEventListener('input', () => { sizeLabel.textContent = `Text size: ${slider.value}px`; document.documentElement.style.setProperty('--font-size', slider.value + 'px'); });
  slider.addEventListener('change', async () => {
    await themes.setVars({ '--font-size': slider.value + 'px' }, 'text size');
    document.documentElement.style.removeProperty('--font-size');
  });
  const swatch = (name, v) => h(`button.theme-swatch${name === now ? '.active' : ''}`, {
    style: { background: v['--bg'], color: v['--text'], borderColor: v['--accent'], fontFamily: v['--font'] },
    onclick: async () => { await themes.setVars(v, `theme ${name}`); toast(`${name} theme`); render('settings'); },
  }, h('span.dot', { style: { background: v['--accent'] } }), name);
  return h('div',
    h('h3', 'Appearance'),
    h('div.theme-grid', Object.entries(themes.THEMES).map(([n, v]) => swatch(n, v))),
    h('p.muted.small', now ? '' : 'Custom colours in use (from the builder or your edits). Picking a theme replaces the colours only; any extra CSS stays. It can be reverted in Change history.'),
    h('label.field', sizeLabel, slider));
}

function backupSection() {
  let secrets = false, hist = false;
  const restore = filePicker('.zip,application/zip', async (files) => {
    const f = files[0];
    if (!f) return;
    try {
      toast('Restoring…');
      const n = await xport.restoreZip(await f.arrayBuffer());
      toast(`Restored ${n} files. Reloading…`);
      setTimeout(() => location.reload(), 1200);
    } catch (e) { toast(`Restore failed: ${e.message}`, 7000); }
  });
  return h('div',
    h('h3', 'Backup'),
    h('p.muted.small', 'Everything in one .zip: characters, chats, presets, lorebooks, regex, theme, extensions and app code. On Android it is saved in Download/RPHarness.'),
    h('label.row.status-line', h('span', 'Include API key and git remote'), toggle(false, (v) => { secrets = v; })),
    h('label.row.status-line', h('span', 'Include change history'), toggle(false, (v) => { hist = v; })),
    h('div.row',
      h('button', { onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true;
        try {
          const { bytes, count } = await xport.workspaceZip({ secrets, history: hist });
          const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
          await exportFile(`rpharness-backup-${stamp}.zip`, bytes, 'application/zip');
          toast(`${count} files, ${(bytes.length / 1024).toFixed(0)} KB`, 4000);
        } catch (err) { toast(`Backup failed: ${err.message}`, 6000); } finally { b.disabled = false; }
      } }, 'Export backup (.zip)'),
      h('button', { onclick: (e) => { if (confirmInline(e.currentTarget)) restore.click(); } }, 'Restore from .zip')),
    restore);
}

// ---------- phone access (milestone 4) ----------
const TERMUX_SETUP = 'mkdir -p ~/.termux && grep -q "^allow-external-apps" ~/.termux/termux.properties 2>/dev/null || echo "allow-external-apps = true" >> ~/.termux/termux.properties; termux-reload-settings; pkg install -y git';

function freeFolderField() {
  const inp = h('input', { value: device.freeFolder(), placeholder: 'empty = always ask' });
  inp.addEventListener('change', async () => {
    device.setFreeFolder(inp.value.trim());
    inp.value = device.freeFolder();
    if (inp.value && device.isNative) await device.mkdir(inp.value).catch(() => {});
    toast(inp.value ? 'Free folder saved' : 'The builder will ask for every file change');
  });
  return h('div',
    h('label.field', h('span', 'Free folder (file changes here need no approval)'), inp),
    h('p.muted.small', 'Outside this folder the builder asks before every file change. Leave it empty to be asked every time.'),
    h('label.row.status-line', h('span', 'Ask before each shell or Termux command'),
      toggle(device.askCommands(), (on) => { device.setAskCommands(on); toast(on ? 'Commands will ask first' : 'Commands run without asking'); })));
}

function phoneAccessSection(field) {
  const status = h('div.phone-status', h('p.muted.small', 'Checking…'));
  const out = h('pre.tool-out', { hidden: true });
  const show = (text) => { out.hidden = false; out.textContent = text; };
  const run = (label, fn) => async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { await fn(); } catch (err) { show(`${label} failed: ${err.message}`); } finally { b.disabled = false; refresh(); }
  };
  const line = (ok, text, ...actions) => h('div.row.status-line', h('span', `${ok ? '✅' : '⬜'} ${text}`), ...actions);
  async function refresh() {
    if (!status.isConnected && status.dataset.done) return;
    status.dataset.done = '1';
    const i = await device.info().catch((e) => ({ error: e.message }));
    if (i.browser) { status.replaceChildren(h('p.muted.small', 'Phone files, shell and Termux work in the Android app. Here in the browser only HTTP requests work.')); return; }
    if (i.error) { status.replaceChildren(h('p.muted.small', `Phone access is unavailable: ${i.error}`)); return; }
    status.replaceChildren(
      h('p.muted.small', `${i.device} · Android SDK ${i.sdk}`),
      line(i.allFilesAccess, 'All files access', !i.allFilesAccess && h('button', { onclick: run('Request', () => device.requestAllFilesAccess()) }, 'Grant')),
      line(i.termuxInstalled, i.termuxInstalled ? 'Termux installed' : 'Termux not installed (get it from F-Droid or GitHub, not the Play Store)',
        i.termuxInstalled && h('button', { onclick: run('Open', () => device.openTermux()) }, 'Open')),
      i.termuxInstalled && line(i.termuxPermission, 'Allowed to run Termux commands',
        !i.termuxPermission && h('button', { onclick: run('Request', async () => {
          const r = await device.requestTermuxPermission();
          if (!r.termux && !r.granted) await device.openAppSettings();
        }) }, 'Allow')),
      i.termuxInstalled && h('p.muted.small', 'One-time Termux setup: open Termux, paste this command and press Enter. It lets RP Harness send commands and installs git.'),
      i.termuxInstalled && h('div.row',
        h('code.setup-cmd', TERMUX_SETUP),
        h('button', { onclick: async () => { try { await navigator.clipboard.writeText(TERMUX_SETUP); toast('Copied'); } catch { show(TERMUX_SETUP); } } }, 'Copy')),
      i.termuxPermission && h('div.row', h('button', { onclick: run('Test', async () => {
        show('Running…');
        const r = await device.termux('echo "Termux answers: $(uname -sm)"; command -v git >/dev/null && git --version || echo "git not installed yet"', { timeoutMs: 30000 });
        show(`${r.stdout || ''}${r.stderr || ''}${r.errmsg ? `\n${r.errmsg}` : ''}`.trim() || `exit ${r.exitCode}`);
      }) }, 'Test Termux')));
  }
  // Coming back from Android settings: re-check.
  const onVis = () => { if (document.visibilityState === 'visible') { if (status.isConnected) refresh(); else document.removeEventListener('visibilitychange', onVis); } };
  document.addEventListener('visibilitychange', onVis);
  refresh();

  return h('div',
    h('h3', 'Phone access'),
    h('p.muted.small', 'Lets the builder (and extensions) read and write files anywhere on the phone, call any website, and run commands in the Android shell and Termux. There is no sandbox: every outside action is logged in builder/actions.jsonl.'),
    status,
    freeFolderField(),
    h('h3', 'Backup with git'),
    h('p.muted.small', 'Copies the workspace to a folder in shared storage and commits it with git in Termux. secrets.json (API key, remote) is never copied.'),
    field('Backup folder', 'backupFolder', { placeholder: '/storage/emulated/0/RPHarness/workspace' }),
    field('Git remote (optional, pushes after each backup)', 'backupRemote', { placeholder: 'https://github.com/you/rp-backup.git', autocomplete: 'off' }),
    h('div.row', h('button', { onclick: run('Backup', async () => {
      show('Backing up…');
      const r = await device.backupWorkspace({ folder: S.settings.backupFolder || undefined, remote: S.settings.backupRemote || '' });
      show(`Folder: ${r.folder}\nFiles copied: ${r.copied}\nexit ${r.exitCode}\n${r.stdout || ''}${r.stderr || ''}${r.errmsg ? '\n' + r.errmsg : ''}`);
    }) }, 'Back up now')),
    out);
}

// ---------- boot ----------
export async function start({ safe }) {
  S.safe = safe;
  await store.ensureWorkspace();
  S.settings = await store.loadSettings();
  S.vars.global = await store.loadGlobalVars();
  S.globalRegex = await store.loadGlobalRegex();
  try { S.errors = JSON.parse((await fs.read('builder/errors.json')) || '[]'); } catch { S.errors = []; }
  for (const e of window.RPH?.bootErrors || []) logError('boot', e);
  await loadPreset();
  await loadWorlds();
  if (!safe) {
    const css = await fs.read('ui/theme.css');
    if (css) document.head.append(h('style', { id: 'workspace-theme' }, css));
  }
  const id = S.settings.activeCharacter;
  if (id && (await store.getCharacter(id))) {
    const chats = await store.listChats(id);
    await openCharacter(id, chats.includes(S.settings.activeChat) ? S.settings.activeChat : undefined);
  }
  if (!safe) await loadExtensions();
  const returnTo = sessionStorage.getItem('rph.returnTo');
  sessionStorage.removeItem('rph.returnTo');
  history.replaceState({ screen: 'chat' }, '', location.search);
  if (returnTo && returnTo !== 'chat') { await render('chat'); go(returnTo); } else await render('chat');
}

// UI extensions: ui/extensions/*.js, each `export default async function (api)`.
async function loadExtensions() {
  const api = {
    h, fs, store, toast, go, state: S, device,
    rerender: () => render(history.state?.screen || 'chat', history.state?.arg),
    on: (name, fn) => { (hooks[name] ||= []).push(fn); },
    addMenuItem: (label, fn) => extraMenu.push([label, fn]),
  };
  const files = (await fs.list('ui/extensions')).filter((e) => !e.dir && e.name.endsWith('.js')).map((e) => e.name).sort();
  for (const name of files) {
    try {
      const mod = await import(/* @vite-ignore */ (await workspaceUrl(`ui/extensions/${name}`)) + `?t=${Date.now()}`);
      await mod.default?.(api);
    } catch (e) {
      logError(`extension ${name}`, e);
      toast(`Extension ${name} failed: ${e.message}`, 6000);
    }
  }
}
