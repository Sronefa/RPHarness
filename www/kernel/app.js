// RP Harness kernel UI: chat, characters, presets, regex, lorebooks, builder, settings.
import { h } from './dom.js';
import { fs, isNative, workspaceUrl } from './fs.js';
import * as store from './store.js';
import { readCard } from './card.js';
import * as links from './links.js';
import { checkPreset } from './doctor.js';
import { buildRequest, DEFAULT_PRESET, getOrder, isPreset, SRC } from './preset.js';
import { evaluateMacros, makeEnv } from './macros.js';
import { applyRegex, normalizeScripts, PLACEMENT } from './regex.js';
import { normalizeBook, readEntry } from './worldinfo.js';
import { formatMessage, mountHtml, sanitize } from './render.js';
import { streamChat } from './llm.js';
import * as conn from './connections.js';
import { connectionsScreen, setupBox, modelChip, quickSwap, usageBadge } from './connections-ui.js';
import { builderScreen, historyScreen, diffSummary } from './builder.js';
import * as forks from './forks.js';
import { activeFork, chosenFork } from './fs.js';
import * as device from './device.js';
import * as xport from './export.js';
import * as themes from './themes.js';
import * as hooks from './hooks.js';
import * as personas from './personas.js';
import * as chats from './chats.js';
import * as groups from './groups.js';
import * as rpui from './roleplay-ui.js';
import * as editors from './editors.js';
import * as packs from './packs.js';
import * as historyLog from './history.js';
import { makeApi } from './api.js';

const S = {
  settings: null,
  charId: null, card: null, avatar: null,
  chatId: null, msgs: [], chatMeta: {},
  group: null, speaker: null, // group chats (groups.js): S.card is whoever speaks next
  preset: null, presetId: null,
  globalRegex: [],
  worlds: [], // normalised active lorebooks
  vars: { local: {}, global: {} },
  busy: null, // AbortController while generating
  safe: false,
  errors: [],
};

// ---------- errors (shown to the builder so it can fix what it broke) ----------
// Hooks and everything packs add (buttons, screens, commands, tools) live in hooks.js.
const { registry } = hooks;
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
hooks.setErrorHandler(logError);

const root = () => document.getElementById('app');

// ---------- shared helpers ----------
const scripts = () => [
  ...S.globalRegex,
  ...(S.preset?.extensions?.regex_scripts || []),
  ...(S.card?.data?.extensions?.regex_scripts || []),
];
const macroCtx = () => ({ env: makeEnv({ card: S.card, settings: genSettings() }), vars: S.vars, chat: S.msgs, chatId: S.chatId });
const macro = (s, post) => evaluateMacros(s, macroCtx(), post);

// ---------- connections (connections.js): which model answers ----------
const chatScope = () => ({ charId: S.charId, chatId: S.chatId });
/** The roleplay request target for the open chat (a chat's or character's own profile wins). */
const rpConn = () => conn.resolve('roleplay', chatScope());
/** Settings with the roleplay profile on top: its temperature, reply and context sizes win over the preset. */
function genSettings() {
  const r = rpConn(), p = r.profile || {};
  return { ...S.settings, ...personas.toSettings(personas.current(chatScope())), model: r.baseModel || '', temperature: p.temperature ?? null, maxTokens: p.maxTokens ?? null, contextTokens: p.contextTokens ?? null };
}
/** A toast with a button that opens Connections (for errors a user fixes there). */
const toastFix = (text) => toastAction(text, 'Connections', () => go('connections'));
function toastAction(text, label, run, ms = 9000) {
  toast(h('span', text, ' ', h('button.link', { onclick: (e) => { e.currentTarget.closest('.toast')?.remove(); run(); } }, label)), ms);
}
const promptTokens = () => (S.lastPrompt?.messages ? Math.round(JSON.stringify(S.lastPrompt.messages).length / 3.5) : 0);
const groupInfo = () => (S.group ? { names: groups.activeMembers(S.group).map((m) => m.card.data.name) } : null);
/** Everything the screens in roleplay-ui.js and editors.js need. */
const rpUi = () => ({ ...connUi(), send: (t) => sendText(t), rerender: () => render(history.state?.screen || 'chat', history.state?.arg), generate: (o) => generate(undefined, o), impersonate, openCharacter, openChat, persist, sendToBuilder, exportFile, filePicker,
  macro, scripts, books, genSettings, loadWorlds, chatScope, newChat: startNewChat, toastAction, syncPersona, SRC, speak: (id) => { if (!S.busy) groupReply(() => S.redrawChat?.(), [id]); } });
/** Settings keeps a copy of the persona in use, for {{user}} in older extensions. */
function syncPersona() {
  const p = personas.current(chatScope());
  if (p) { S.settings.userName = p.name || 'User'; S.settings.persona = p.description || ''; }
}
const connUi = () => ({ ...ui(), toggle, preset: () => S.preset || DEFAULT_PRESET, promptTokens, onChange: () => { S.settings.model = rpConn().baseModel || ''; } });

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
  document.querySelectorAll('.sheet').forEach((x) => x.remove());
  const el = root();
  const screens = { settings: settingsScreen, characters: charactersScreen, presets: presetsScreen,
    preset: presetScreen, regex: regexScreen, lorebooks: lorebooksScreen,
    builder: () => builderScreen(ui()), history: () => historyScreen(ui()), packs: packsScreen, forks: forksScreen,
    connections: () => connectionsScreen(connUi()), personas: () => rpui.personasScreen(rpUi()), chats: () => rpui.chatsScreen(rpUi()),
    prompt: (a) => rpui.promptScreen(rpUi(), a), group: (a) => rpui.groupScreen(rpUi(), a), character: (a) => editors.characterScreen(rpUi(), a), lorebook: (a) => editors.lorebookScreen(rpUi(), a) };
  const custom = registry.screens.get(screen);
  let node;
  try {
    if (custom && !screens[screen]) {
      node = await custom.render(arg);
      if (!(node instanceof Node)) throw new Error(`${custom.owner}: screen "${screen}" must return a DOM node`);
    } else node = await (screens[screen] || chatScreen)(arg);
  }
  catch (e) { logError(`screen ${screen}`, e); node = h('pre.fatal', `This screen failed: ${e.message}`); }
  const banners = [S.safe && safeBanner(), !S.safe && activeFork() && screen !== 'forks' && forkBanner(), !S.safe && window.RPH?.kernelNotice && kernelBanner(), S.brokenTurn && brokenTurnBanner()].filter(Boolean);
  el.replaceChildren(...banners, node);
  node.onShown?.();
  hooks.emit('screen', screen || 'chat', node);
}

function kernelBanner() {
  const n = window.RPH.kernelNotice;
  return h('div.safe-banner', n.text, ' ', n.action && h('button.link', { onclick: n.action }, n.actionLabel));
}

// Helpers handed to builder.js and to UI extensions.
const ui = () => ({ h, S, loadWorlds, toast, go, render: (sc) => render(sc), header, iconBtn, back, sheet, navMenu, confirmInline, logError, errors: () => S.errors, dryRunPrompt });

// After the builder changes the app, a reload follows. If start-up then fails (safe mode or the
// built-in code takes over), offer to roll back everything the builder's last turn changed.
function brokenTurnBanner() {
  const t = S.brokenTurn;
  return h('div.safe-banner', `The app had trouble starting after the builder's last change (${t.note || 'builder turn'}). `,
    h('button.link', { onclick: async () => {
      const r = await historyLog.rollbackTo(t.seq, 'user');
      localStorage.removeItem('rph.builderTurn');
      toast(`Rolled back ${r.reverted} change${r.reverted === 1 ? '' : 's'}${r.failed.length ? `, ${r.failed.length} failed` : ''}`);
      setTimeout(() => { location.search = ''; }, 800);
    } }, 'Undo that turn'), ' ',
    h('button.link', { onclick: () => { localStorage.removeItem('rph.builderTurn'); S.brokenTurn = null; render(history.state?.screen || 'chat'); } }, 'Dismiss'));
}

function forkBanner() {
  return h('div.fork-banner', `⑂ Fork: ${activeFork().name}`, ' ', h('button.link', { onclick: () => go('forks') }, 'Forks'));
}

function safeBanner() {
  const f = chosenFork();
  return h('div.safe-banner', `Safe mode: workspace UI is off${f ? ` and the original is shown (your fork "${f.name}" is untouched)` : ''}. `,
    f && h('button.link', { onclick: () => go('forks') }, 'Forks'), f && ' ',
    h('button.link', { onclick: () => { location.search = ''; } }, 'Exit safe mode'));
}

function toast(msg, ms = 3500) {
  document.querySelector('.toast')?.remove();
  const t = h('div.toast', { role: 'status', 'aria-live': 'polite' }, msg);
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
  const el = h('div.sheet', { onclick: (e) => { if (e.target === el) close(); } }, h('div.sheet-body', { role: 'dialog', 'aria-modal': 'true' }, ...content));
  document.body.append(el);
  return close;
}

function navMenu() {
  const item = (label, screen) => h('button', { onclick: () => { close(); go(screen); } }, label);
  const close = sheet(
    item('Chat', 'chat'),
    item('Characters', 'characters'),
    S.card && item('Chats', 'chats'),
    item('Personas', 'personas'),
    item('Presets', 'presets'),
    item('Regex scripts', 'regex'),
    item('Lorebooks', 'lorebooks'),
    S.card && item('Prompt inspector', 'prompt'),
    item('Connections and models', 'connections'),
    item('🛠 Builder', 'builder'),
    item('Change history', 'history'),
    item('Packs', 'packs'),
    item(activeFork() ? `Forks (in: ${activeFork().name})` : 'Forks', 'forks'),
    registry.menuItems.map(({ label, run, owner }) => h('button', { onclick: () => { close(); try { run(); } catch (e) { logError(`${owner}: menu item`, e); } } }, label)),
    item('Settings', 'settings'),
    h('button.wide', { onclick: () => close() }, 'Close'));
  document.body.lastElementChild.classList.add('nav');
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
  if (S.busy) S.busy.abort();
  S.charId = id;
  S.group = groups.isGroupId(id) ? await groups.load(id) : null;
  if (S.group) { S.speaker = groups.activeMembers(S.group)[0]?.id || S.group.members[0]; S.card = groups.memberCard(S.group, S.speaker); S.avatar = null; }
  else { S.speaker = null; S.card = await store.getCharacter(id); S.avatar = await store.getAvatar(id); }
  S.background = S.group ? null : await store.getBackground(id);
  S.msgs = [];
  S.chatWindow = 0;
  S.vars.local = {};
  if (!chatId) chatId = (await store.listChats(id))[0];
  const fresh = !chatId;
  if (fresh) { S.chatId = null; chatId = S.group ? await groups.newChat(S.group, macro) : await store.newChat(id, S.card, macro); }
  S.chatId = chatId;
  S.msgs = await store.loadChat(id, chatId);
  S.chatMeta = await chats.meta(id, chatId);
  S.vars.local = await store.loadChatVars(id, chatId);
  S.settings.activeCharacter = id;
  S.settings.activeChat = chatId;
  S.settings.lastChat = { ...(S.settings.lastChat || {}), [id]: Date.now() };
  syncPersona();
  S.settings.model = rpConn().baseModel || '';
  await store.saveSettings(S.settings);
  hooks.emit('chatOpen', { charId: id, chatId, card: S.card, group: S.group, fresh });
}
const openChat = async (charId, chatId, index) => {
  await openCharacter(charId, chatId);
  if (index != null) { S.chatWindow = Math.max(CHAT_WINDOW, S.msgs.length - index + 5); S.scrollTo = index; }
  go('chat');
};
async function startNewChat(greeting) {
  const id = S.charId;
  const make = async (g) => { await openCharacter(id, S.group ? await groups.newChat(S.group, macro) : await store.newChat(id, S.card, macro, g)); go('chat'); };
  const d = S.card.data;
  const all = [d.first_mes, ...(d.alternate_greetings || [])].filter(Boolean);
  if (greeting != null || S.group || all.length < 2) return make(greeting ?? 0);
  rpui.greetingSheet(rpUi(), all, make);
}

const persist = () => (S.chatId ? store.saveChat(S.charId, S.chatId, S.msgs) : null);

const CHAT_WINDOW = 30;

async function chatScreen() {
  if (!S.card) {
    return h('div.screen',
      header('RP Harness', iconBtn('☰', 'Menu', navMenu), iconBtn('⚙', 'Settings', () => go('settings'))),
      h('div.empty',
        h('p', 'No character yet.'),
        h('button.primary', { onclick: () => go('characters') }, 'Import a character card'),
        !conn.isSetUp() && setupBox(connUi(), { compact: true, onDone: () => render('chat') })));
  }
  const name = S.group?.name || S.card.data.name;
  const list = h('div.messages');
  const input = h('textarea.input', { rows: 1, placeholder: 'Message…', enterKeyHint: 'enter' });
  const sendBtn = h(`button.send${S.busy ? '.stop' : ''}`, { 'aria-label': S.busy ? 'Stop' : 'Send' }, S.busy ? '■' : '➤');

  const titleEl = h('div.who', S.avatar && h('img.avatar', { src: S.avatar, alt: '' }), h('div.who-text', h('span', name), h('span.muted.small', chats.chatTitle(S.chatId, S.chatMeta))));
  titleEl.addEventListener('click', () => go('chats'));
  // Long-press the title for 1.5 s to reboot into safe mode.
  let lp;
  titleEl.addEventListener('pointerdown', () => { lp = setTimeout(() => { location.search = '?safe'; }, 1500); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => titleEl.addEventListener(ev, () => clearTimeout(lp)));

  // Only the newest messages are rendered (heavy presets make each one costly on a phone).
  const draw = ({ keepScroll = false } = {}) => {
    const from = Math.max(0, S.msgs.length - (S.chatWindow ||= CHAT_WINDOW));
    // Heights of messages off screen are only estimates, so the place is kept by a message, not by a number.
    const top = list.getBoundingClientRect().top;
    const anchor = keepScroll && [...list.querySelectorAll('.msg')].map((el) => ({ i: el.dataset.i, y: el.getBoundingClientRect() })).find((x) => x.y.bottom > top);
    list.replaceChildren(
      from > 0 ? h('button.load-earlier', { onclick: () => { S.chatWindow += CHAT_WINDOW; draw({ keepScroll: true }); } },
        `Show ${Math.min(from, CHAT_WINDOW)} earlier messages (${from} hidden)`) : '',
      ...S.msgs.slice(from).map((m, k) => messageEl(m, from + k, draw)));
    const settle = (n) => {
      const el = anchor && list.querySelector(`.msg[data-i="${anchor.i}"]`);
      if (el) list.scrollTop += el.getBoundingClientRect().top - anchor.y.top; else list.scrollTop = 1e9;
      if (n > 0) requestAnimationFrame(() => settle(n - 1));
    };
    if (S.scrollTo == null) settle(3);
    if (S.scrollTo != null) {
      const el = list.querySelector(`.msg[data-i="${S.scrollTo}"]`);
      S.scrollTo = null;
      if (el) { el.classList.add('found'); for (const t of [0, 80, 250]) setTimeout(() => el.scrollIntoView({ block: 'center' }), t); }
    }
  };

  const autoGrow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
  // Unsent text is kept per chat, also when Android closes the app.
  const draftKey = `rph.draft.${S.charId}/${S.chatId}`;
  input.value = localStorage.getItem(draftKey) || '';
  input.addEventListener('input', () => { autoGrow(); if (input.value) localStorage.setItem(draftKey, input.value); else localStorage.removeItem(draftKey); });
  requestAnimationFrame(autoGrow); // needs its place on the page to be measured
  S.redrawChat = draw;

  sendBtn.addEventListener('click', async () => {
    if (S.busy) { S.busy.abort(); return; }
    const text = input.value;
    const set = (v) => { input.value = v; input.dispatchEvent(new Event('input')); };
    set('');
    const kept = await sendText(text, { input });
    if (kept != null) set(kept);
  });

  // Buttons packs add above the message box (quick replies, dice...).
  const ctx = { input, send: (t) => sendText(t, { input }), generate: () => generate(draw) };
  const bar = registry.chatButtons.length ? h('div.chat-buttons', registry.chatButtons.map((b) =>
    h('button', { title: b.title, onclick: async () => { try { await b.run(ctx); } catch (e) { logError(`${b.owner}: chat button`, e); toast(e.message); } } }, b.label))) : null;

  const screen = h('div.screen.chat.rp',
    header(titleEl, iconBtn('☰', 'Menu', navMenu), h('span.bar-actions', modelChip(connUi(), chatScope(), () => render('chat')), iconBtn('⋯', 'Chat menu', chatMenu))),
    S.group && rpui.groupBar(rpUi()),
    list,
    bar,
    h('div.composer', h('button.icon.plus', { title: 'More ways to reply', 'aria-label': 'More ways to reply', onclick: () => rpui.composerMenu(rpUi(), input) }, '＋'), input, sendBtn));
  if (S.settings.chatStyle && S.settings.chatStyle !== 'bubbles') screen.classList.add(`style-${S.settings.chatStyle}`);
  if (S.background) { screen.classList.add('with-background'); screen.style.setProperty('--chat-bg', `url("${S.background}")`); }
  screen.onShown = draw; // render() calls it once the screen is on the page
  return screen;
}

/**
 * Sends what the user typed: slash commands first, then the userInput hook, then the reply.
 * Returns text to put back in the box (when a command fails), or null.
 */
async function sendText(raw, { input } = {}) {
  const text = String(raw ?? '').trim();
  const draw = () => S.redrawChat?.();
  const cmd = text.match(/^\/([\w-]+)\s*([\s\S]*)$/);
  if (cmd && (registry.commands.has(cmd[1]) || cmd[1] === 'help')) {
    if (cmd[1] === 'help') {
      toast([...registry.commands].map(([n, c]) => `/${n} ${c.help}`).join('\n') || 'No commands. Packs can add some.', 8000);
      return null;
    }
    const c = registry.commands.get(cmd[1]);
    try {
      const out = await c.run(cmd[2], { input, chat: { messages: () => S.msgs, save: persist, redraw: draw } });
      if (typeof out === 'string' && out) toast(out, 6000);
      return null;
    } catch (e) { logError(`${c.owner}: /${cmd[1]}`, e); toast(`/${cmd[1]} failed: ${e.message}`, 6000); return text; }
  }
  if (text) {
    const piped = await hooks.pipe('userInput', text, { chat: S.msgs, card: S.card });
    if (piped == null || piped === '') return null;
    const stored = applyRegex(scripts(), String(piped), PLACEMENT.USER_INPUT, {}, macro);
    S.msgs.push({ role: 'user', name: genSettings().userName, content: stored, ts: Date.now(), ...(S.group?.presence ? { present: groups.activeMembers(S.group).map((x) => x.id) } : {}) });
    if (!S.chatMeta.title && S.msgs.filter((m) => m.role === 'user').length === 1) {
      S.chatMeta = await chats.setMeta(S.charId, S.chatId, { title: chats.titleFrom(stored) });
      const sub = document.querySelector('.who-text .small'); if (sub) sub.textContent = chats.chatTitle(S.chatId, S.chatMeta);
    }
    await persist();
  }
  if (!S.msgs.length) return null;
  if (S.group) await groupReply(draw); else await generate(draw);
  return null;
}

/** In a group, the members its strategy picks answer one after another. */
async function groupReply(draw, ids = groups.pickSpeakers(S.group, S.msgs)) {
  const { charId, chatId } = S;
  if (!ids.length) toast('Tap a name to choose who speaks.');
  for (const id of ids) {
    setSpeaker(id);
    const m = await generate(draw);
    if (!m || S.charId !== charId || S.chatId !== chatId) return; // stopped, failed or another chat is open
  }
}

function renderInto(el, m, i) {
  const html = formatMessage(m.content, { scripts: scripts(), isUser: m.role === 'user', depth: S.msgs.length - 1 - i, macro });
  // HTML from packs is sanitised again, like the message itself.
  mountHtml(el, hooks.count('messageHtml') ? sanitize(String(hooks.pipeSync('messageHtml', html, m, i) ?? '')).html : html);
}

/** The colour of a character's spoken lines: chosen in the character editor, or by name in a group. */
function dialogueColor(m) {
  const d = (m.charId && S.group?.cards.get(m.charId) || S.card)?.data;
  if (d?.extensions?.dialogue_color) return d.extensions.dialogue_color;
  if (!S.group || !m.charId) return '';
  const i = S.group.members.indexOf(m.charId);
  return `hsl(${(40 + i * 137) % 360} 70% ${/^#[89a-f]/i.test(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()) ? 34 : 72}%)`;
}

function messageEl(m, i, redraw) {
  const isUser = m.role === 'user';
  const body = h('div.text');
  renderInto(body, m, i);
  const last = i === S.msgs.length - 1;
  const swipes = !isUser && m.swipes?.length > 1;
  const tools = h('div.msg-tools',
    S.settings.showUsage !== false && usageBadge(h, m.usage),
    swipes && iconBtn('‹', 'Previous swipe', () => swipeTo(m, -1, redraw)),
    swipes && h('span.muted', `${(m.swipe ?? 0) + 1}/${m.swipes.length}`),
    swipes && iconBtn('›', 'Next swipe', () => swipeTo(m, 1, redraw)),
    !isUser && last && iconBtn('↻', 'Regenerate', () => regenerate(redraw)),
    !isUser && last && iconBtn('⇥', 'Continue', () => generate(redraw, { continueMsg: m })),
    !isUser && last && m.continuedFrom != null && iconBtn('↺', 'Redo only the continued part', () => redoContinue(m, redraw)),
    registry.messageActions.filter((a) => { try { return !a.menu && (!a.show || a.show(m, i)); } catch { return false; } })
      .map((a) => iconBtn(a.icon, a.title, async () => { try { await a.run(m, i); } catch (e) { logError(`${a.owner}: message action`, e); toast(e.message); } })),
    iconBtn('✎', 'Edit', () => editMessage(m, body, redraw)),
    iconBtn('⋯', 'More', () => rpui.messageMenu({ ...rpUi(), regenerate: () => regenerate(redraw, i),
      remove: async () => { S.msgs.splice(i, 1); await persist(); hooks.emit('messageDelete', m, i); redraw(); } }, m, i)));
  const face = S.group && m.charId && S.group.avatars.get(m.charId);
  const el = h(`div.msg.${isUser ? 'user' : 'char'}`, { 'data-i': String(i) },
    h('div.name', face && h('img.avatar.tiny', { src: face, alt: '' }), isUser ? m.name || S.settings.userName : m.role === 'system' ? 'Narrator' : m.name || S.card.data.name),
    m.reasoning && h('details.reasoning', h('summary', 'Reasoning'), h('div', m.reasoning)),
    m.toolLog?.length && h('details.tool-log', h('summary', `⚙ ${m.toolLog.length} tool call${m.toolLog.length > 1 ? 's' : ''}`),
      m.toolLog.map((t) => h('div.small', h('strong', t.name), ' ', JSON.stringify(t.args), ' → ', t.result))),
    body,
    tools);
  if (m.hidden) el.classList.add('hidden-msg');
  const color = !isUser && dialogueColor(m);
  if (color) el.style.setProperty('--quote', color);
  hooks.emit('message', el, m, i);
  return el;
}

/** Opens the builder with a note about this message, so the user can ask for a change to it. */
function sendToBuilder(m, i) {
  const who = m.role === 'user' ? 'my message' : `${S.card?.data?.name || 'the character'}'s message`;
  const draft = `About ${who} #${i} in chats/${S.charId}/${S.chatId}.jsonl (read it with rp_chat): `;
  sessionStorage.setItem('rph.builderDraft', draft);
  go('builder');
}

// Each version of a reply keeps its own reasoning, usage, tool log and pack data (memory, trackers).
const PER_SWIPE = ['extra', 'usage', 'reasoning', 'toolLog', 'wi', 'continuedFrom'];
function stashSwipe(m) {
  const d = {};
  for (const k of PER_SWIPE) if (m[k] !== undefined) d[k] = m[k];
  m.swipeData = { ...(m.swipeData || {}), [m.swipe ?? 0]: d };
}
async function swipeTo(m, dir, redraw) {
  if (S.busy) return;
  stashSwipe(m);
  m.swipe = ((m.swipe ?? 0) + dir + m.swipes.length) % m.swipes.length;
  m.content = m.swipes[m.swipe];
  for (const k of PER_SWIPE) delete m[k];
  Object.assign(m, m.swipeData[m.swipe] || {});
  await persist();
  hooks.emit('swipe', m, S.msgs.indexOf(m));
  redraw();
}

async function regenerate(redraw, i = S.msgs.length - 1) {
  const m = S.msgs[i];
  if (!m || m.role !== 'assistant') return;
  if (S.group && m.charId) setSpeaker(m.charId);
  await generate(redraw, { at: i });
}
function setSpeaker(id) { const card = groups.memberCard(S.group, id); if (card) { S.speaker = id; S.card = card; } }

async function redoContinue(m, redraw) {
  if (S.busy) return;
  m.content = m.continuedFrom;
  if (m.swipes) m.swipes[m.swipe ?? 0] = m.content;
  await generate(redraw, { continueMsg: m });
}

function editMessage(m, body, redraw) {
  const ta = h('textarea.edit', { value: m.content, rows: 8 });
  const save = h('button.primary', { onclick: async () => {
    const placement = m.role === 'user' ? PLACEMENT.USER_INPUT : PLACEMENT.AI_OUTPUT;
    m.content = applyRegex(scripts(), ta.value, placement, { isEdit: true }, macro);
    if (m.swipes) m.swipes[m.swipe ?? 0] = m.content;
    delete m.continuedFrom;
    await persist();
    hooks.emit('messageEdit', m, S.msgs.indexOf(m));
    redraw();
  } }, 'Save');
  const editor = h('div', ta, h('div.row', save, h('button', { onclick: redraw }, 'Cancel')));
  body.replaceWith(editor);
  ta.focus();
}

// ---------- replies ----------
/** What a request is built from: the open chat, or only the messages before one of them. */
async function buildFor(type, chat, vars, { steer = '', dryRun = false } = {}) {
  const r = rpConn();
  const charId = S.group ? S.speaker : S.charId;
  const c = await hooks.pipe('context', { messages: groups.seenBy(S.group, S.speaker, chat).map((m) => ({ ...m })), books: [...books()], inject: [] }, { type, charId, card: S.card, dryRun });
  const req = buildRequest({
    preset: S.preset || DEFAULT_PRESET, card: S.card, settings: genSettings(), chat: c.messages, vars,
    books: c.books.map((b) => (Array.isArray(b.entries) && b.entries[0]?.book ? b : normalizeBook(b, b.name))), inject: c.inject,
    scripts: scripts(), chatId: S.chatId, charId, type, steer, note: S.chatMeta?.note, group: groupInfo(),
  });
  return { req, params: { ...req.params, ...r.params } };
}

/** The request the next reply would send, after packs' "prompt" hooks (for the prompt inspector). */
async function dryRunPrompt(type = 'normal', opts = {}) {
  const { req, params } = await buildFor(type, S.msgs, structuredClone(S.vars), { ...opts, dryRun: true });
  const ctx = { type, chat: S.msgs, history: S.msgs, card: S.card, worldInfo: req.worldInfo, dryRun: true };
  const out = await hooks.pipe('prompt', { messages: req.messages, params }, ctx);
  return { ...out, sources: out.messages.map((m) => m[SRC] || 'Pack'), worldInfo: req.worldInfo, cutMessages: req.cutMessages, contextTokens: req.contextTokens, tools: rpToolSchemas().map((t) => t.function.name) };
}

const rpToolSchemas = () => (S.settings.rpTools === false ? [] : [...registry.rpTools].filter(([, t]) => !t.when || t.when()).map(([name, t]) => {
  const v = (x) => (typeof x === 'function' ? x() : x);
  return { type: 'function', function: { name, description: v(t.description), parameters: v(t.parameters) } };
}));

const MAX_TOOL_STEPS = 4;
const setSendBtn = (busy) => {
  const b = document.querySelector('.screen.rp .send');
  if (b) { b.classList.toggle('stop', busy); b.textContent = busy ? '■' : '➤'; b.setAttribute('aria-label', busy ? 'Stop' : 'Send'); }
};

/**
 * Asks for a reply.
 *   at           regenerate the message at this index (its old text stays as a swipe)
 *   continueMsg  write on from the end of this message
 *   steer        a one-off instruction for this reply, not kept in the chat
 *   override     send exactly these messages (edited in the prompt inspector)
 */
async function generate(redraw = () => S.redrawChat?.(), { at, continueMsg, steer = '', override } = {}) {
  if (S.busy || !S.card) return;
  const ctl = S.busy = new AbortController(); // taken first, so a second call cannot start a second reply
  const signal = ctl.signal;
  const free = () => { if (S.busy === ctl) { S.busy = null; setSendBtn(false); } };
  const previous = at != null ? S.msgs[at] : null;
  const type = continueMsg ? 'continue' : previous ? 'regenerate' : 'normal';
  let r, built, history;
  try {
    await conn.load(); // picks up profile and persona changes made by the builder
    await personas.load(S.settings);
    r = rpConn();
    if (r.problem) { toastFix(r.problem); free(); return; }
    await conn.warm(r.connection.id); // prices, for the cost of this reply
    history = previous ? S.msgs.slice(0, at) : continueMsg ? S.msgs.slice(0, S.msgs.indexOf(continueMsg) + 1) : [...S.msgs];
    built = await buildFor(type, history, S.vars, { steer });
  } catch (e) { free(); toast('Prompt error: ' + e.message, 6000); logError('prompt', e); return; }
  const { req } = built;

  const msg = continueMsg || { role: 'assistant', content: '', ts: Date.now() };
  if (!continueMsg && S.group) { msg.name = S.card.data.name; msg.charId = S.speaker; if (S.group.presence) msg.present = groups.activeMembers(S.group).map((x) => x.id); }
  const startText = msg.content;
  if (previous) {
    stashSwipe(previous);
    msg.swipes = previous.swipes?.length ? [...previous.swipes] : [previous.content];
    msg.swipeData = { ...(previous.swipeData || {}) };
    S.msgs[at] = msg;
  } else if (!continueMsg) S.msgs.push(msg);
  redraw();
  const idx = S.msgs.indexOf(msg);
  const where = { charId: S.charId, chatId: S.chatId, msgs: S.msgs };
  const here = () => S.charId === where.charId && S.chatId === where.chatId;
  const bubble = () => (here() ? document.querySelector(`.screen.rp .msg[data-i="${idx}"] .text`) : null);
  const ctx = { type, chat: S.msgs, history, card: S.card, worldInfo: req.worldInfo, index: idx };
  setSendBtn(true);
  bubble()?.classList.add('typing');
  device.beginWork(`${S.card.data.name} is replying…`);

  let timer = 0, lastSave = Date.now(), lastScroll = true;
  // Smooth streaming: text that arrives in lumps is shown a little at a time, as fast as the phone can draw.
  const smooth = S.settings.smoothStream !== false;
  let shown = startText.length, cost = 0;
  const paint = () => {
    timer = 0;
    const t0 = performance.now();
    const behind = msg.content.length - shown;
    shown = smooth && behind > 0 ? shown + Math.max(3, Math.ceil(behind / 5)) : msg.content.length;
    if (shown < msg.content.length && S.busy === ctl) timer = setTimeout(paint, Math.min(250, Math.max(45, cost * 3)));
    const b = bubble();
    if (b) {
      const box = b.closest('.messages');
      lastScroll = box.scrollHeight - box.scrollTop - box.clientHeight < 160; // don't pull the reader back down
      if (msg.content) b.classList.remove('typing');
      renderInto(b, shown < msg.content.length ? { ...msg, content: msg.content.slice(0, shown) } : msg, idx);
      cost = performance.now() - t0;
      if (lastScroll) box.scrollTop = 1e9;
    }
    // Partial text survives if Android ends the app in the middle of a reply.
    if (Date.now() - lastSave > 4000) { lastSave = Date.now(); store.saveChat(where.charId, where.chatId, where.msgs).catch(() => {}); }
  };
  let failed = null;
  try {
    let { messages, params } = override ? { messages: override, params: built.params }
      : await hooks.pipe('prompt', { messages: req.messages, params: built.params }, ctx);
    let tools = rpToolSchemas();
    let usedBackup = false;
    S.lastPrompt = { ts: Date.now(), type, model: r.model, profile: r.profile.name, messages, params, tools: tools.map((t) => t.function.name),
      sources: messages.map((m) => m[SRC] || (override ? 'Edited' : 'Pack')), worldInfo: req.worldInfo, cutMessages: req.cutMessages, contextTokens: req.contextTokens };
    fs.write('builder/last-prompt.json', JSON.stringify(S.lastPrompt)).catch(() => {});
    hooks.emit('generationStart', msg, ctx);
    for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
      const calls = [];
      const before = msg.content.length;
      try {
        for await (const chunk of streamChat({
          apiBase: r.apiBase, apiKey: r.apiKey, model: r.model, messages, params, tools: step < MAX_TOOL_STEPS ? tools : undefined, signal,
        })) {
          if (chunk.usage) msg.usage = conn.addUsage(msg.usage, await conn.recordUsage(r, chunk.usage, 'roleplay'));
          if (chunk.reasoning) msg.reasoning = (msg.reasoning || '') + chunk.reasoning;
          if (chunk.content) msg.content += chunk.content;
          if (chunk.toolCall) {
            const t = calls[chunk.toolCall.index] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
            if (chunk.toolCall.id) t.id = chunk.toolCall.id;
            if (chunk.toolCall.name) t.function.name += chunk.toolCall.name;
            if (chunk.toolCall.args) t.function.arguments += chunk.toolCall.args;
          }
          if (!timer) timer = setTimeout(paint, 90);
        }
      } catch (e) {
        // Some models refuse requests with tools: try once more without them.
        if (tools.length && step === 0 && e.name !== 'AbortError' && /tool/i.test(e.message) && msg.content.length === before) {
          toast('This model does not accept tools; replying without them.', 5000);
          tools = [];
          step--;
          continue;
        }
        // Rate limit, server down, model gone, no balance: one more try on the profile's backup.
        const backup = !usedBackup && msg.content.length === before && conn.shouldFallback(e) && conn.fallbackOf(r);
        if (backup && !backup.problem) {
          usedBackup = true;
          toast(`${conn.explain(e, r)?.title || e.message}. Using the backup profile "${backup.profile.name}".`, 6000);
          const { reasoning: _r, reasoning_effort: _re, stream_options: _so, ...rest } = params;
          params = { ...rest, ...backup.params };
          r = backup;
          await conn.warm(r.connection.id);
          step--;
          continue;
        }
        throw e;
      }
      const todo = calls.filter(Boolean);
      if (!todo.length) break;
      todo.forEach((t, i) => { t.id ||= `call_${Date.now()}_${i}`; });
      messages = [...messages, { role: 'assistant', content: msg.content.slice(before), tool_calls: todo }];
      for (const call of todo) {
        const tool = registry.rpTools.get(call.function.name);
        let args = {}, result;
        try { args = JSON.parse(call.function.arguments || '{}'); } catch {}
        try {
          if (!tool) throw new Error(`unknown tool ${call.function.name}`);
          result = await tool.run(args, { chat: S.msgs, card: S.card, message: msg, vars: S.vars });
          result = typeof result === 'string' ? result : JSON.stringify(result ?? null);
        } catch (e) { result = `Error: ${e.message}`; logError(`${tool?.owner || 'roleplay'} tool ${call.function.name}`, e); }
        (msg.toolLog ||= []).push({ name: call.function.name, args, result: String(result).slice(0, 2000) });
        messages.push({ role: 'tool', tool_call_id: call.id, content: String(result) });
      }
      paint();
    }
  } catch (e) {
    if (e.name !== 'AbortError') failed = e;
  } finally {
    clearTimeout(timer);
    free();
  }

  const replied = !!msg.content.trim();
  const grew = msg.content.length > startText.length;
  if (!replied) {
    if (previous) where.msgs[idx] = previous; else if (!continueMsg) where.msgs.splice(idx, 1);
  } else if (grew) {
    if (req.worldInfo.timed.length) msg.wi = [...new Set([...(msg.wi || []), ...req.worldInfo.timed])];
    // Group models like to repeat the "Name: " that marks who said what.
    if (msg.charId && !continueMsg && msg.content.trimStart().startsWith(`${msg.name}:`)) msg.content = msg.content.trimStart().slice(msg.name.length + 1).trimStart();
    msg.content = applyRegex(scripts(), msg.content, PLACEMENT.AI_OUTPUT, {}, macro);
    if (continueMsg) msg.continuedFrom = startText; else delete msg.continuedFrom;
    if (msg.swipes && !continueMsg) { msg.swipes.push(msg.content); msg.swipe = msg.swipes.length - 1; }
    else if (msg.swipes) msg.swipes[msg.swipe ?? 0] = msg.content;
  }
  if (failed) {
    logError('generation', failed);
    const why = conn.describeError(failed, r) || failed.message;
    if (grew && !failed.status) toastAction('The connection was cut. The text so far is kept.', 'Continue', () => generate(redraw, { continueMsg: msg }));
    else toastFix(`Generation failed: ${why}`);
  }
  await store.saveChat(where.charId, where.chatId, where.msgs);
  if (here()) await saveVars();
  device.endWork(failed ? { title: 'Reply failed', text: conn.describeError(failed, r) || failed.message }
    : { title: S.card?.data?.name || 'Reply ready', text: msg.content.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 160) });
  if (!here()) return;
  redraw();
  if (grew) {
    if (S.settings.haptics) navigator.vibrate?.(15);
    await hooks.emitAsync('afterReply', msg, ctx);
  }
  return grew ? msg : null;
}

/** The model writes the user's next message into the box; nothing is sent until the user says so. */
async function impersonate(input, steer = '') {
  if (S.busy || !S.card) return;
  S.busy = new AbortController();
  const old = input.value;
  setSendBtn(true);
  try {
    const { req } = await buildFor('impersonate', S.msgs, structuredClone(S.vars), { steer });
    const ctx = { type: 'impersonate', chat: S.msgs, history: S.msgs, card: S.card, worldInfo: req.worldInfo };
    const { messages, params } = await hooks.pipe('prompt', { messages: req.messages, params: req.params }, ctx);
    const show = (t) => { input.value = t; input.dispatchEvent(new Event('input')); };
    const text = await conn.complete({ job: 'roleplay', scope: chatScope(), messages, defaults: params, signal: S.busy.signal, onText: show });
    const name = genSettings().userName;
    show(text.trim().replace(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*`), '') || old);
  } catch (e) {
    if (e.name !== 'AbortError') { logError('impersonate', e); toastFix(e.message); if (!input.value) input.value = old; }
  } finally { S.busy = null; setSendBtn(false); }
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
  const b = (label, run) => h('button', { onclick: () => { close(); run(); } }, label);
  const close = sheet(
    b('New chat', () => startNewChat()),
    b('Chats, branches and search', () => go('chats')),
    b(`Persona: ${personas.current(chatScope())?.name || 'User'}`, () => rpui.personaSheet(rpUi())),
    b(`Author's note${S.chatMeta?.note?.text ? ' ✓' : ''}`, () => rpui.noteSheet(rpUi())),
    b(`Model: ${conn.shortModel(rpConn().baseModel)}`, () => quickSwap(connUi(), chatScope(), () => render('chat'))),
    b(`Preset: ${S.preset?.name || S.presetId || 'Default'}`, () => go('presets')),
    S.worlds.length + (S.card.data.character_book?.entries?.length || 0) > 0 && b('Active lore', () => rpui.loreSheet(rpUi())),
    b('Prompt inspector', () => go('prompt')),
    b(S.group ? 'Edit group' : `Edit ${S.card.data.name}`, () => go(S.group ? 'group' : 'character', S.charId)),
    b('Export chat (SillyTavern .jsonl)', () => exportFile(`${xport.safeName(S.group?.name || S.card.data.name)} - ${chats.chatTitle(S.chatId, S.chatMeta)}.jsonl`.replace(/[\\/:*?"<>|]+/g, '_'),
      xport.chatToST(S.msgs, { userName: S.settings.userName, charName: S.card.data.name, vars: S.vars.local }), 'application/jsonl')),
    b('Import chat (SillyTavern .jsonl)', () => importChatPicker.click()),
    b('Cancel', () => {}));
}

// ---------- characters ----------
/** Saves a card file, with its pictures. Returns { id, note }. */
async function importCardBytes(buf, name, avatar = null) {
  const parsed = await readCard(buf, name);
  if (avatar && !parsed.avatarBase64) parsed.avatarBase64 = xport.toB64(avatar);
  // Pictures are kept as PNG, so the card can be exported as one again.
  if (parsed.avatarBase64 && !parsed.avatarBase64.startsWith('iVBOR')) parsed.avatarBase64 = await editors.imageToPng(new Blob([xport.fromB64(parsed.avatarBase64)])).catch(() => null);
  const id = await store.saveCharacter(parsed);
  const d = parsed.card.data;
  const extras = [d.character_book?.entries?.length && `${d.character_book.entries.length} lore entries`,
    d.extensions?.regex_scripts?.length && `${d.extensions.regex_scripts.length} regex scripts`,
    parsed.assets.length && `${parsed.assets.length} pictures`].filter(Boolean);
  return { id, note: `Imported ${d.name}${extras.length ? ' with ' + extras.join(' and ') : ''}` };
}

function linkSheet() {
  const inp = h('input', { type: 'url', placeholder: 'https://chub.ai/characters/…', 'aria-label': 'Link' });
  const go1 = h('button.primary', { onclick: async () => {
    if (!inp.value.trim()) { inp.focus(); return; }
    go1.disabled = true; go1.textContent = 'Getting it…';
    try {
      const r = await links.download(inp.value);
      if (r.kind === 'lorebook') {
        const id = await store.importWorld(r.name, JSON.parse(new TextDecoder().decode(r.bytes)));
        S.settings.activeWorlds = [...(S.settings.activeWorlds || []), id];
        await store.saveSettings(S.settings); await loadWorlds();
        close(); toast(`Lorebook ${r.name} added and switched on`); go('lorebook', { id });
        return;
      }
      const { id, note } = await importCardBytes(r.bytes, r.name, r.avatar);
      close(); toast(note); await openCharacter(id); go('chat');
    } catch (e) { toast(e.message, 7000); go1.disabled = false; go1.textContent = 'Import'; }
  } }, 'Import');
  const close = sheet(h('h3', 'Import from a link'), h('p.muted.small', 'Works with Chub (characters and lorebooks), JanitorAI, Pygmalion, Risu Realm, AI Character Cards, and direct links to a card file.'), inp,
    h('div.row', go1, h('button', { onclick: () => close() }, 'Cancel')));
  inp.focus();
}

const library = { q: '', sort: 'recent', tags: new Set(), fav: false };
async function charactersScreen() {
  const chars = await store.listCharacters();
  const newest = async (id) => (await store.listChats(id))[0] || '';
  const all = await Promise.all(chars.map(async (c, i) => ({ ...c, i, last: await newest(c.id), av: await store.getAvatar(c.id), fav: !!c.card.data.extensions?.fav })));
  const teams = await Promise.all((await groups.list()).map(async (g) => ({ ...g, last: await newest(g.id) })));
  const importFiles = async (files) => {
    let last;
    for (const f of files) {
      try { const r = await importCardBytes(await f.arrayBuffer(), f.name); last = r.id; toast(r.note); } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
    }
    if (last) { await openCharacter(last); go('chat'); } else render('characters');
  };
  const file = filePicker('.png,.json,.charx,.jpg,.jpeg,image/png,image/jpeg,application/json,application/zip,application/octet-stream', importFiles);

  const groupRow = (g) => h('div.row-item', { onclick: async () => { await openCharacter(g.id); go('chat'); } },
    h('div.avatar.big.placeholder', '👥'),
    h('div.item-info', h('strong', g.name), h('span.muted', `Group · ${g.members.length} members`)),
    iconBtn('✎', 'Edit', (e) => { e.stopPropagation(); go('group', g.id); }));
  const row = (c) => h('div.row-item', { onclick: async () => { await openCharacter(c.id); go('chat'); } },
    c.av ? h('img.avatar.big', { src: c.av, alt: '' }) : h('div.avatar.big.placeholder', c.card.data.name[0]),
    h('div.item-info', h('strong', c.fav && h('span.fav', '★ '), c.card.data.name),
      h('span.muted', (c.card.data.tags || []).slice(0, 4).join(' · ') || (c.last ? `Last chat ${chats.chatDate(c.last)}` : 'No chat yet'))),
    iconBtn('✎', 'Edit', (e) => { e.stopPropagation(); go('character', c.id); }),
    iconBtn('⋯', `More for ${c.card.data.name}`, (e) => { e.stopPropagation(); rowMenu(c); }));
  const rowMenu = (c) => {
    const close = sheet(h('h3', c.card.data.name),
      h('button', { onclick: async () => { close(); (c.card.data.extensions ||= {}).fav = !c.fav; await store.saveCharacterCard(c.id, c.card); render('characters'); } }, c.fav ? 'Remove from favourites' : '★ Favourite'),
      h('button', { onclick: () => { close(); exportCharacterMenu(c.id, c.card); } }, 'Export'),
      h('button', { onclick: async (e) => {
        if (!confirmInline(e.currentTarget)) return;
        close();
        await store.deleteCharacter(c.id);
        if (S.charId === c.id) { S.charId = S.card = null; S.msgs = []; }
        render('characters');
      } }, 'Delete, with all chats'),
      h('button', { onclick: () => close() }, 'Cancel'));
  };

  const listEl = h('div.list');
  const draw = () => {
    const words = library.q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (c) => { const d = c.card.data, t = `${d.name} ${(d.tags || []).join(' ')} ${d.creator || ''} ${d.description || ''}`.toLowerCase(); return words.every((w) => t.includes(w)); };
    const by = { recent: (a, b) => b.last.localeCompare(a.last), name: (a, b) => a.i - b.i, long: (a, b) => (b.card.data.description || '').length - (a.card.data.description || '').length };
    const found = all.filter((c) => (!library.fav || c.fav) && [...library.tags].every((t) => (c.card.data.tags || []).includes(t)) && hit(c)).sort((a, b) => b.fav - a.fav || by[library.sort](a, b) || a.i - b.i);
    const g = library.fav || library.tags.size ? [] : teams.filter((x) => words.every((w) => x.name.toLowerCase().includes(w)));
    listEl.replaceChildren(...g.map(groupRow), ...found.map(row), ...(g.length || found.length ? [] : [h('p.muted.pad', all.length ? 'No character fits.' : 'Import a character card (PNG, JSON or CHARX), or paste a link from Chub or JanitorAI.')]));
  };
  const count = new Map();
  for (const c of all) for (const t of c.card.data.tags || []) count.set(t, (count.get(t) || 0) + 1);
  for (const t of library.tags) if (!count.has(t)) library.tags.delete(t);
  const top = [...count].filter(([t, n]) => n > 1 || library.tags.has(t)).sort((a, b) => b[1] - a[1]).slice(0, 14);
  const chip = (label, on, flip) => { const b = h(`button.chip${on() ? '.on' : ''}`, { 'aria-pressed': String(on()), onclick: () => { flip(); b.classList.toggle('on', on()); b.setAttribute('aria-pressed', String(on())); draw(); } }, label); return b; };
  const search = h('input', { type: 'search', placeholder: 'Search characters', 'aria-label': 'Search characters', value: library.q });
  search.addEventListener('input', () => { library.q = search.value; draw(); });
  const sort = h('select', { 'aria-label': 'Sort by', style: { width: 'auto' }, onchange: (e) => { library.sort = e.target.value; draw(); } }, [['recent', 'Last chat'], ['name', 'Name'], ['long', 'Longest card']].map(([v, l]) => h('option', { value: v, selected: v === library.sort }, l)));
  const twins = duplicates(all);
  draw();

  return h('div.screen',
    header('Characters', back(), iconBtn('🔗', 'Import from a link', linkSheet)),
    all.length > 3 && h('div.pad.tight.form-inline', h('div.row', search, sort),
      h('div.chips', chip('★', () => library.fav, () => { library.fav = !library.fav; }), top.map(([t]) => chip(t, () => library.tags.has(t), () => { if (!library.tags.delete(t)) library.tags.add(t); })),
        twins.length > 0 && h('button.chip', { onclick: () => twinsSheet(twins) }, `${twins.length} duplicate${twins.length > 1 ? 's' : ''}`))),
    listEl,
    h('div.footer.three', file, h('button', { onclick: () => go('group') }, 'New group'), h('button', { onclick: () => editors.newCharacter(rpUi()) }, 'New character'), h('button.primary', { onclick: () => file.click() }, 'Import card')));
}

/** Characters that look like copies of each other: same name, or same description. */
function duplicates(all) {
  const sets = new Map();
  for (const c of all) {
    const d = c.card.data;
    for (const k of [`n:${d.name.trim().toLowerCase()}`, (d.description || '').length > 80 && `d:${d.description.replace(/\s+/g, ' ').trim()}`]) if (k) sets.set(k, [...(sets.get(k) || []), c]);
  }
  const out = [], seen = new Set();
  for (const s of sets.values()) { const key = s.map((c) => c.id).sort().join('|'); if (s.length > 1 && !seen.has(key)) { seen.add(key); out.push(s); } }
  return out;
}
function twinsSheet(sets) {
  const close = sheet(h('h3', 'Possible duplicates'), h('p.muted.small', 'Tap one to look at it. Delete the copy you do not need from its ⋯ menu; its chats go with it.'),
    sets.map((s) => h('div', s.map((c) => h('div.row-item', { onclick: () => { close(); go('character', c.id); } }, c.av ? h('img.avatar', { src: c.av, alt: '' }) : h('div.avatar.placeholder', c.card.data.name[0]),
      h('div.item-info', h('span', c.card.data.name), h('span.muted.small', `${c.last ? `Last chat ${chats.chatDate(c.last)}` : 'No chat'} · ${(c.card.data.description || '').length} characters of description`)))), h('hr'))),
    h('button', { onclick: () => close() }, 'Close'));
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
    header(preset.name || id, back(), iconBtn('🩺', 'Check this preset', () => rpui.findingsSheet(rpUi(), preset.name || id, () => checkPreset(preset, { contextTokens: rpConn().contextTokens }), async () => { await save(); render('preset', id); }))),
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
    save && h('div.pad.tight', h('button', { onclick: () => editors.regexSheet(rpUi(), null, { list, save, done: () => render('regex') }) }, '+ New script')),
    list.length ? list.map((s) => h(`div.row-item${s.disabled ? '.off' : ''}`, { onclick: () => editors.regexSheet(rpUi(), s, { list, save, done: () => render('regex') }) },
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

  const rxOf = (o) => (o ? ((o.extensions ||= {}).regex_scripts ||= []) : []);
  const presetRx = S.presetId ? rxOf(S.preset) : [], cardRx = rxOf(S.card?.data);
  return h('div.screen',
    header('Regex scripts', back()),
    h('div.list',
      section('Global', S.globalRegex, () => store.saveGlobalRegex(S.globalRegex), 'Import ST regex exports to use them with every character.'),
      section(`Preset: ${S.preset?.name || 'Default'}`, presetRx,
        S.presetId && (() => store.savePreset(S.presetId, S.preset)), 'The active preset has no regex scripts.'),
      section(`Character: ${S.card?.data?.name || 'none'}`, cardRx,
        S.card && !S.group && (() => store.saveCharacterCard(S.charId, S.card)), 'The active character has no regex scripts.')),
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
  (cb.entries || []).forEach((e, i) => { entries[i] = { ...readEntry(e, i, true), uid: i, addMemo: true }; });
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
      S.card && !S.group ? h('div.row-item', { onclick: () => go('lorebook', { charId: S.charId }) }, h('div.item-info', h('strong', `${S.card.data.name}'s book`),
        h('span.muted.small', `${cb?.entries?.length || 0} entries · always on with this character`)),
        cb?.entries?.length > 0 && iconBtn('⇩', 'Export', (e) => { e.stopPropagation(); exportFile(`${xport.safeName(cb.name || S.card.data.name)}.json`, jsonText(cardBookToWorld(cb)), 'application/json'); })) : null,
      worlds.length ? worlds.map(({ id, json }) => h('div.row-item', { onclick: () => go('lorebook', { id }) },
        toggle(active.has(id), async (v) => {
          const set = new Set(S.settings.activeWorlds || []);
          v ? set.add(id) : set.delete(id);
          S.settings.activeWorlds = [...set];
          await store.saveSettings(S.settings);
          await loadWorlds();
        }),
        h('div.item-info', h('span', json.name || id),
          h('span.muted.small', `${Object.keys(json.entries || {}).length} entries`)),
        iconBtn('⇩', 'Export', (e) => { e.stopPropagation(); exportFile(`${xport.safeName(json.name || id)}.json`, jsonText(json), 'application/json'); }),
        iconBtn('🗑', 'Delete', async (e) => {
          e.stopPropagation();
          if (!confirmInline(e.currentTarget)) return;
          await store.deleteWorld(id);
          S.settings.activeWorlds = (S.settings.activeWorlds || []).filter((x) => x !== id);
          await store.saveSettings(S.settings);
          await loadWorlds();
          render('lorebooks');
        }))) : h('p.muted.pad.small', 'Import SillyTavern World Info files. Active ones apply to every chat.')),
    h('div.footer.two', file, h('button', { onclick: async () => { const id = await store.importWorld('New lorebook', { entries: {} }); S.settings.activeWorlds = [...(S.settings.activeWorlds || []), id]; await store.saveSettings(S.settings); await loadWorlds(); go('lorebook', { id }); } }, 'New lorebook'), h('button.primary', { onclick: () => file.click() }, 'Import (.json)')));
}

// ---------- packs (milestone 6) ----------
let packsChanged = false;
async function packsScreen() {
  const list = await packs.listPacks();
  const changed = () => { packsChanged = true; render('packs'); };
  const install = async (bytes, from) => {
    try {
      const r = await packs.installZip(bytes, (p, t) => historyLog.writeTracked(p, t, { source: 'user', note: `install pack from ${from}` }));
      toast(`${r.replaced ? 'Updated' : 'Installed'} pack ${r.id}`);
      changed();
    } catch (e) { toast(`Install failed: ${e.message}`, 6000); }
  };
  const file = filePicker('.zip,application/zip', async (files) => { for (const f of files) await install(new Uint8Array(await f.arrayBuffer()), f.name); });
  const urlInput = h('input', { placeholder: 'https://github.com/someone/some-pack or a .zip URL', inputMode: 'url' });
  const fromUrl = async () => {
    const u = packs.zipUrl(urlInput.value);
    if (!/^https?:\/\//.test(u)) { toast('Enter an http(s) URL'); return; }
    try {
      const r = await device.http({ url: u, responseType: 'base64' });
      if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
      await install(xport.fromB64(r.body), u);
    } catch (e) { toast(`Download failed: ${e.message}`, 6000); }
  };

  const row = (p) => {
    const m = p.manifest;
    const st = p.status;
    const hasSettings = Object.keys(m.settings || {}).length > 0;
    return h('div.row-item',
      toggle(p.enabled, async (v) => { await packs.setEnabled(p.id, v); changed(); }),
      h('div.item-info',
        h('span', m.name || p.id, h('span.muted.small', ` ${m.version || ''}`)),
        h('span.muted.small', m.description || ''),
        st && !st.loaded && h('span.small.error-text', `Failed to load: ${st.error}`)),
      hasSettings && iconBtn('⚙', 'Settings', () => packSettingsSheet(p)),
      iconBtn('⇩', 'Export', async () => exportFile(`${p.id}.zip`, await packs.exportPack(p.id), 'application/zip')),
      iconBtn('🗑', 'Delete', async (e) => {
        if (!confirmInline(e.currentTarget)) return;
        const all = [];
        const walk = async (d) => { for (const x of await fs.list(d)) { const q = `${d}/${x.name}`; if (x.dir) await walk(q); else all.push(q); } };
        await walk(`packs/${p.id}`);
        for (const q of all) {
          if ((await historyLog.removeTracked(q, { source: 'user', note: `delete pack ${p.id}` })) == null) await fs.remove(q);
        }
        await fs.remove(`packs/${p.id}`);
        changed();
      }));
  };

  return h('div.screen',
    header('Packs', back()),
    h('p.muted.pad.small', 'Packs add features to the app: buttons, screens, commands, tools, and skills for the builder. Ask the builder to make one, or install one. Changes apply after a reload.'),
    packsChanged && h('div.pad', h('button.primary', { onclick: () => { sessionStorage.setItem('rph.returnTo', 'packs'); location.reload(); } }, 'Reload to apply changes')),
    h('div.list', list.length ? list.map(row) : h('p.muted.pad', 'No packs yet.')),
    h('div.form',
      h('h3', 'Install'),
      h('div.row', urlInput, h('button', { onclick: fromUrl }, 'Get')),
      h('div.row', file, h('button', { onclick: () => file.click() }, 'Install from .zip'))));
}

function packSettingsSheet(p) {
  const schema = p.manifest.settings || {};
  packs.getSettings(p.id, p.manifest).then((values) => {
    const inputs = {};
    const fields = Object.entries(schema).map(([k, d]) => {
      const v = values[k];
      let inp;
      if (d.type === 'boolean') inp = h('input.switch', { type: 'checkbox', checked: !!v });
      else if (d.type === 'select') inp = h('select', (d.options || []).map((o) => h('option', { value: o, selected: o === v }, o)));
      else if (d.type === 'text') inp = h('textarea', { rows: d.rows || 5, value: v ?? '' });
      else inp = h('input', { type: d.type === 'number' ? 'number' : 'text', value: v ?? '', min: d.min, max: d.max, step: d.step });
      inputs[k] = [d, inp];
      return h(`label.field${d.type === 'boolean' ? '.row-switch' : ''}`, h('span', d.label || k, d.type === 'boolean' && d.help && h('span.muted.small', { style: { display: 'block' } }, d.help)), inp, d.type !== 'boolean' && d.help && h('span.muted.small', d.help));
    });
    const close = sheet(
      h('h3', `${p.manifest.name || p.id} settings`),
      fields,
      h('div.row',
        h('button.primary', { onclick: async () => {
          for (const [k, [d, inp]] of Object.entries(inputs)) {
            values[k] = d.type === 'boolean' ? inp.checked : d.type === 'number' ? Number(inp.value) : inp.value;
          }
          await packs.saveSettings(p.id, values);
          close();
          packsChanged = true;
          toast('Saved. Reload to apply.');
          render('packs');
        } }, 'Save'),
        h('button', { onclick: () => close() }, 'Cancel')));
  });
}

// ---------- forks of the roleplay side ----------
async function forksScreen() {
  const list = await forks.listForks();
  const cur = activeFork()?.name || 'main';
  const chosen = chosenFork()?.name || 'main';
  const restart = (name) => { sessionStorage.setItem('rph.returnTo', 'forks'); toast(`Switching to ${name === 'main' ? 'the original' : name}…`); setTimeout(() => location.reload(), 400); };
  const when = (ts) => new Date(ts).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });

  const compare = async (f) => {
    const d = await forks.diffFork(f.name);
    const total = d.changed.length + d.added.length + d.removed.length;
    const fileBtn = (p, kind) => h('button', { onclick: async () => {
      const b = await forks.bothSides(f.name, p);
      sheet(h('h3', `${kind} ${p}`), h('pre.diff', diffSummary(b.main || '', b.fork || '')), h('p.muted.small', '- original   + fork'));
    } }, `${kind} ${p}`);
    const close = sheet(
      h('h3', `${f.name} vs the original`),
      h('p.muted.small', total ? `${d.changed.length} changed, ${d.added.length} new, ${d.removed.length} removed. Tap a file to see the difference.` : 'No differences.'),
      d.changed.map((p) => fileBtn(p, '✎')), d.added.map((p) => fileBtn(p, '+')), d.removed.map((p) => fileBtn(p, '−')),
      total > 0 && h('button.primary', { onclick: async (e) => {
        if (!confirmInline(e.currentTarget)) return;
        const r = await forks.mergeFork(f.name, { source: 'user' });
        close();
        toast(`Merged ${r.files} file${r.files === 1 ? '' : 's'} into the original. Undo with the restore point "${r.point.name}".`, 7000);
        render('forks');
      } }, 'Merge all into the original'),
      h('button', { onclick: () => close() }, 'Close'));
  };

  const row = (f) => h(`div.row-item${f.name === cur ? '.active-fork' : ''}`,
    h('div.item-info',
      h('span', f.name === 'main' ? 'Original' : f.name, f.name === cur ? h('span.muted.small', ' · in use') : f.name === chosen ? h('span.muted.small', ' · chosen (not in safe mode)') : ''),
      h('span.muted.small', f.name === 'main' ? 'Your normal setup' :
        [f.note, `from ${f.from === 'main' ? 'the original' : f.from}`, f.ownChats ? 'own chats' : 'shared chats', when(f.created)].filter(Boolean).join(' · '))),
    f.name !== cur && h('button', { onclick: async () => { await forks.switchTo(f.name); restart(f.name); } }, 'Use'),
    f.name !== 'main' && iconBtn('⇄', 'Compare and merge', () => compare(f)),
    f.name !== 'main' && f.name !== cur && iconBtn('🗑', 'Delete', async (e) => {
      if (!confirmInline(e.currentTarget)) return;
      try { await forks.deleteFork(f.name); toast(`Deleted fork ${f.name}`); } catch (err) { toast(err.message, 6000); }
      render('forks');
    }));

  const name = h('input', { placeholder: 'name, e.g. visual-novel', autocapitalize: 'off' });
  const note = h('input', { placeholder: 'What you want to try (optional)' });
  const own = h('input.switch', { type: 'checkbox' });
  const create = async () => {
    try {
      const f = await forks.createFork({ name: name.value, note: note.value, ownChats: own.checked, chats: S.charId && S.chatId ? [{ charId: S.charId, chatId: S.chatId }] : [] });
      await forks.switchTo(f.name);
      restart(f.name);
    } catch (e) { toast(e.message, 6000); }
  };

  return h('div.screen',
    header('Forks', back()),
    h('p.muted.pad.small', 'A fork is a separate copy of the roleplay side: app code, packs, theme, presets, regex and the builder\'s skills. Try a big change in a fork; the original stays as it is. Characters, lorebooks and settings are shared. Safe mode always starts the original.'),
    h('div.list', [{ name: 'main' }, ...list].map(row)),
    h('div.form',
      h('h3', 'New fork of ' + (cur === 'main' ? 'the original' : cur)),
      name, note,
      h('label.field.row-switch', h('span', 'Give it its own copy of the current chat (otherwise chats are shared)'), own),
      h('button.primary', { onclick: create }, 'Create and use')));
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
  const sw = (label, key) => h('label.field.row-switch', h('span', label), toggle(!!s[key], (v) => { s[key] = v; store.saveSettings(s); }));
  const jobLines = Object.entries(conn.JOBS).map(([job, label]) => {
    const r = conn.resolve(job, job === 'roleplay' ? chatScope() : {});
    return h('div.row.status-line', h('span', label.split(' (')[0]),
      h(`span.small${r.problem ? '.error-text' : ''}`, r.profile ? `${r.profile.name} · ${conn.shortModel(r.baseModel)}${r.problem ? ' ⚠' : ''}` : 'not set up'));
  });
  const p = S.preset || DEFAULT_PRESET;

  return h('div.screen',
    header('Settings', back()),
    h('div.form',
      h('h3', 'Connection'),
      jobLines,
      h('div.row', h('button.primary', { onclick: () => go('connections') }, conn.isSetUp() ? 'Connections and models' : 'Connect a model')),
      h('p.muted.small', `Temperature, reply length and context are set per profile in Connections; what a profile leaves empty comes from the preset (${p.name || 'Default'}: temperature ${p.temperature}, reply ${p.openai_max_tokens} tokens, context ${p.openai_max_context} tokens).`),
      h('label.field.row-switch', h('span', 'Show tokens and cost under each reply'), toggle(s.showUsage !== false, (v) => { s.showUsage = v; store.saveSettings(s); })),
      h('h3', 'You'),
      h('div.row.status-line', h('span', 'Persona'), h('span.small', personas.current(chatScope())?.name || 'User')),
      h('div.row', h('button', { onclick: () => go('personas') }, 'Personas')),
      h('h3', 'Chat'),
      h('label.field', h('span', 'Style'), h('select', { onchange: (e) => { s.chatStyle = e.target.value; store.saveSettings(s); } }, [['bubbles', 'Bubbles'], ['plain', 'Plain, like a book'], ['novel', 'Visual novel: big picture, text below']].map(([v, l]) => h('option', { value: v, selected: v === (s.chatStyle || 'bubbles') }, l)))),
      h('label.field.row-switch', h('span', 'Smooth streaming'), toggle(s.smoothStream !== false, (v) => { s.smoothStream = v; store.saveSettings(s); })),
      sw('Short vibration when a reply is done', 'haptics'),
      h('h3', 'Lorebooks'),
      field('Scan depth (messages)', 'wiScanDepth', { type: 'number', min: '0' }),
      field('Budget (% of context)', 'wiBudgetPercent', { type: 'number', min: '1', max: '100' }),
      sw('Entries can trigger other entries (recursive scan)', 'wiRecursive'),
      sw('Keys are case sensitive', 'wiCaseSensitive'),
      sw('Match whole words only', 'wiWholeWords'),
      h('h3', 'Packs'),
      h('label.field.row-switch', h('span', 'Let the roleplay model use tools from packs'), toggle(s.rpTools !== false, (v) => { s.rpTools = v; store.saveSettings(s); })),
      h('div.row', h('button', { onclick: () => go('packs') }, 'Manage packs')),
      h('h3', 'Builder'),
      h('p.muted.small', 'The builder\'s model is chosen in Connections ("Who does what").'),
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
          const css = await fetch(new URL('default-workspace/ui/theme.css', document.baseURI)).then((r) => r.text());
          await fs.write('ui/theme.css', css); toast('Theme reset'); location.reload();
        } }, 'Reset theme')),
      h('p.muted.small', `Storage: ${isNative ? 'app files (Android)' : 'browser IndexedDB'} · v${window.RPH?.version || 'dev'}`)));
}

// ---------- appearance and backups (milestone 5) ----------
async function appearanceSection() {
  const css = (await fs.read('ui/theme.css')) || '';
  const now = themes.currentTheme(css);
  const size = parseInt(themes.readVars(css)['--font-size'], 10) || 16;
  const sizeLabel = h('span', `Text size: ${size}px`);
  const vars = themes.readVars(css);
  const varSlider = (label, name, min, max, step, def, unit) => {
    const text = h('span'), inp = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(parseFloat(vars[name]) || def) });
    const show = () => { text.textContent = `${label}: ${inp.value}${unit}`; };
    inp.addEventListener('input', show);
    inp.addEventListener('change', () => themes.setVars({ [name]: inp.value + unit }, label.toLowerCase()));
    show();
    return h('label.field', text, inp);
  };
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
    h('label.field', sizeLabel, slider),
    h('label.field', h('span', 'Font'), h('select', { onchange: (e) => themes.setVars({ '--font': themes.FONTS[e.target.value] }, 'font') }, Object.keys(themes.FONTS).map((n) => h('option', { value: n, selected: themes.FONTS[n] === vars['--font'] }, n)))),
    varSlider('Line height', '--line-height', 1.2, 2.2, 0.1, 1.5, ''),
    varSlider('Widest message', '--msg-width', 320, 1100, 20, 1100, 'px'));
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
    }) }, 'Back up now'),
      h('button', { onclick: run('Sync', async () => {
        if (!S.settings.backupRemote) throw new Error('Set the git remote first: the repository both devices use.');
        show('Syncing…');
        const r = await device.syncWorkspace({ folder: S.settings.backupFolder || undefined, remote: S.settings.backupRemote });
        show(r.text);
        if (r.changed) { toast(`${r.changed} files came in. Reloading…`); setTimeout(() => location.reload(), 1500); }
      }) }, 'Sync with my other device')),
    out);
}

// ---------- boot ----------
export async function start({ safe }) {
  S.safe = safe;
  await store.ensureWorkspace();
  S.settings = await store.loadSettings();
  await conn.load(S.settings);
  await personas.load(S.settings);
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
  if (id && (groups.isGroupId(id) ? await groups.load(id) : await store.getCharacter(id))) {
    const chats = await store.listChats(id);
    await openCharacter(id, chats.includes(S.settings.activeChat) ? S.settings.activeChat : undefined);
  }
  S.settings.model = rpConn().baseModel || ''; // kept for {{model}} and older extensions
  if (!safe) {
    await loadExtensions();
    await packs.loadAll((p) => makeApi(p, kernelHelpers), logError);
  }
  // The builder marks each turn that changed files; a start in safe mode or on the built-in code
  // right after such a turn offers to undo it.
  try {
    const turn = JSON.parse(localStorage.getItem('rph.builderTurn') || 'null');
    if (turn && (safe || (window.RPH?.kernelNotice && window.RPH.kernel === 'built-in') || window.RPH?.bootErrors?.length)) S.brokenTurn = turn;
    else if (turn) localStorage.removeItem('rph.builderTurn');
  } catch {}
  // Android's back button closes an open sheet first (MainActivity.java asks this).
  window.RPH.back = () => { const x = [...document.querySelectorAll('.sheet')].pop(); if (!x) return false; x.click(); if (x.isConnected) x.remove(); return true; };
  const returnTo = sessionStorage.getItem('rph.returnTo');
  sessionStorage.removeItem('rph.returnTo');
  history.replaceState({ screen: 'chat' }, '', location.search);
  if (returnTo && returnTo !== 'chat') { await render('chat'); go(returnTo); } else await render('chat');
  hooks.emit('ready');
}

// What api.js needs from the app to build each pack's api.
const kernelHelpers = {
  h, S, toast, go, logError, header, iconBtn, back, sheet, confirmInline, toggle, macro, persist, sendText,
  rerender: () => render(history.state?.screen || 'chat', history.state?.arg),
  redrawChat: (o) => S.redrawChat?.(o),
  generate: (o) => generate(undefined, o), exportFile, filePicker,
};

// UI extensions: ui/extensions/*.js, each `export default async function (api)`.
async function loadExtensions() {
  const api = {
    h, fs, store, toast, go, state: S, device,
    rerender: () => render(history.state?.screen || 'chat', history.state?.arg),
    on: (name, fn) => hooks.on(name, fn, { owner: 'ui/extensions' }),
    addMenuItem: (label, fn) => registry.menuItems.push({ label, run: fn, owner: 'ui/extensions' }),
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
