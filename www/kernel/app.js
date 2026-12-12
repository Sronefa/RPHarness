// RP Harness kernel UI: chat, characters, settings.
import { h, formatMessage } from './dom.js';
import { fs, isNative } from './fs.js';
import * as store from './store.js';
import { parseCardBytes } from './card.js';
import { buildMessages } from './prompt.js';
import { streamChat, listModels } from './llm.js';

const S = {
  settings: null,
  charId: null,
  card: null,
  avatar: null,
  chatId: null,
  msgs: [],
  busy: null, // AbortController while generating
  safe: false,
};

const root = () => document.getElementById('app');

// ---------- navigation (Android back button walks history) ----------
function go(screen, push = true) {
  if (push) history.pushState({ screen }, '', location.search);
  render(screen);
}
window.addEventListener('popstate', (e) => render(e.state?.screen || 'chat'));

async function render(screen) {
  if (S.busy && screen !== 'chat') S.busy.abort();
  const el = root();
  el.replaceChildren();
  if (S.safe) el.append(safeBanner());
  if (screen === 'settings') el.append(await settingsScreen());
  else if (screen === 'characters') el.append(await charactersScreen());
  else el.append(await chatScreen());
}

function safeBanner() {
  return h('div.safe-banner',
    'Safe mode: workspace UI is off. ',
    h('button.link', { onclick: () => { location.search = ''; } }, 'Exit safe mode'));
}

function toast(msg, ms = 3500) {
  document.querySelector('.toast')?.remove();
  const t = h('div.toast', msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

// ---------- chat ----------
async function openCharacter(id, chatId) {
  S.charId = id;
  S.card = await store.getCharacter(id);
  S.avatar = await store.getAvatar(id);
  if (!chatId) chatId = (await store.listChats(id))[0] || (await store.newChat(id, S.card));
  S.chatId = chatId;
  S.msgs = await store.loadChat(id, chatId);
  S.settings.activeCharacter = id;
  S.settings.activeChat = chatId;
  await store.saveSettings(S.settings);
}

const persist = () => store.saveChat(S.charId, S.chatId, S.msgs);

function header(title, left, right) {
  return h('header.bar', left, h('div.bar-title', title), right || h('span.spacer'));
}

function iconBtn(label, title, onclick) {
  return h('button.icon', { title, 'aria-label': title, onclick }, label);
}

async function chatScreen() {
  if (!S.card) {
    return h('div.screen',
      header('RP Harness', iconBtn('☰', 'Characters', () => go('characters')), iconBtn('⚙', 'Settings', () => go('settings'))),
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

  const menu = iconBtn('⋯', 'Chat menu', () => chatMenu());

  const draw = () => {
    list.replaceChildren(...S.msgs.map((m, i) => messageEl(m, i, draw)));
    list.scrollTop = list.scrollHeight;
  };

  const autoGrow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
  input.addEventListener('input', autoGrow);

  const send = async () => {
    if (S.busy) { S.busy.abort(); return; }
    const text = input.value.trim();
    if (text) {
      S.msgs.push({ role: 'user', content: text, ts: Date.now() });
      input.value = '';
      autoGrow();
      await persist();
    }
    if (!S.msgs.length) return;
    await generate(draw, sendBtn);
  };
  sendBtn.addEventListener('click', send);

  const screen = h('div.screen.chat',
    header(titleEl, iconBtn('☰', 'Characters', () => go('characters')), menu),
    list,
    h('div.composer', input, sendBtn));
  queueMicrotask(draw);
  return screen;
}

function messageEl(m, i, redraw) {
  const isUser = m.role === 'user';
  const body = h('div.text');
  body.innerHTML = formatMessage(m.content);
  const last = i === S.msgs.length - 1;
  const swipes = !isUser && m.swipes?.length > 1;
  const tools = h('div.msg-tools',
    swipes && iconBtn('‹', 'Previous swipe', () => swipeTo(m, -1, redraw)),
    swipes && h('span.muted', `${(m.swipe ?? 0) + 1}/${m.swipes.length}`),
    swipes && iconBtn('›', 'Next swipe', () => swipeTo(m, 1, redraw)),
    !isUser && last && iconBtn('↻', 'Regenerate', () => regenerate(redraw)),
    iconBtn('✎', 'Edit', () => editMessage(m, body, redraw)),
    iconBtn('🗑', 'Delete', async () => { S.msgs.splice(i, 1); await persist(); redraw(); }));
  return h(`div.msg.${isUser ? 'user' : 'char'}`,
    h('div.name', isUser ? S.settings.userName : S.card.data.name),
    m.reasoning && h('details.reasoning', h('summary', 'Reasoning'), h('div', m.reasoning)),
    body,
    tools);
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
  await generate(redraw, document.querySelector('.send'), last);
}

function editMessage(m, body, redraw) {
  const ta = h('textarea.edit', { value: m.content, rows: 6 });
  const save = h('button.primary', { onclick: async () => {
    m.content = ta.value;
    if (m.swipes) m.swipes[m.swipe ?? 0] = ta.value;
    await persist();
    redraw();
  } }, 'Save');
  body.replaceChildren(ta, h('div.row', save, h('button', { onclick: redraw }, 'Cancel')));
  ta.focus();
}

async function generate(redraw, sendBtn, previous) {
  const s = S.settings;
  if (!s.apiKey) { toast('Add your API key in Settings first.'); return; }
  if (!s.model) { toast('Pick a model in Settings first.'); return; }

  const messages = buildMessages({ card: S.card, settings: s, history: S.msgs });
  const msg = { role: 'assistant', content: '', ts: Date.now() };
  if (previous) {
    msg.swipes = previous.swipes?.length ? [...previous.swipes] : [previous.content];
  }
  S.msgs.push(msg);
  redraw();
  const bubble = () => document.querySelector('.messages .msg:last-child .text');

  S.busy = new AbortController();
  sendBtn?.classList.add('stop');
  if (sendBtn) sendBtn.textContent = '■';
  let raf = 0;
  const paint = () => {
    raf = 0;
    const b = bubble();
    if (b) { b.innerHTML = formatMessage(msg.content); b.closest('.messages').scrollTop = 1e9; }
  };
  try {
    for await (const chunk of streamChat({
      apiBase: s.apiBase, apiKey: s.apiKey, model: s.model, messages,
      temperature: +s.temperature, maxTokens: +s.maxTokens, signal: S.busy.signal,
    })) {
      if (chunk.reasoning) msg.reasoning = (msg.reasoning || '') + chunk.reasoning;
      if (chunk.content) msg.content += chunk.content;
      if (!raf) raf = requestAnimationFrame(paint);
    }
  } catch (e) {
    if (e.name !== 'AbortError') toast('Generation failed: ' + e.message, 6000);
  } finally {
    S.busy = null;
    if (sendBtn) { sendBtn.classList.remove('stop'); sendBtn.textContent = '➤'; }
  }
  if (!msg.content.trim()) {
    S.msgs.pop();
    if (previous) S.msgs.push(previous);
  } else if (msg.swipes) {
    msg.swipes.push(msg.content);
    msg.swipe = msg.swipes.length - 1;
  }
  await persist();
  redraw();
}

function chatMenu() {
  const close = () => sheet.remove();
  const sheet = h('div.sheet', { onclick: (e) => { if (e.target === sheet) close(); } },
    h('div.sheet-body',
      h('button', { onclick: async () => { close(); await openCharacter(S.charId, await store.newChat(S.charId, S.card)); render('chat'); } }, 'New chat'),
      h('button', { onclick: async () => { close(); await pickChat(); } }, 'Past chats'),
      h('button', { onclick: () => { close(); go('settings'); } }, 'Settings'),
      h('button', { onclick: close }, 'Cancel')));
  document.body.append(sheet);
}

async function pickChat() {
  const ids = await store.listChats(S.charId);
  const close = () => sheet.remove();
  const sheet = h('div.sheet', { onclick: (e) => { if (e.target === sheet) close(); } },
    h('div.sheet-body',
      h('h3', 'Chats with ' + S.card.data.name),
      ids.map((id) => h('button', { className: id === S.chatId ? 'active' : '',
        onclick: async () => { close(); await openCharacter(S.charId, id); render('chat'); } },
        id.replace(/T(\d\d)-(\d\d).*/, ' $1:$2'))),
      h('button', { onclick: close }, 'Cancel')));
  document.body.append(sheet);
}

// ---------- characters ----------
async function charactersScreen() {
  const chars = await store.listCharacters();
  const file = h('input', { type: 'file', accept: '.png,.json,image/png,application/json', multiple: true, hidden: true });
  file.addEventListener('change', async () => {
    let last;
    for (const f of file.files) {
      try {
        const parsed = parseCardBytes(await f.arrayBuffer(), f.name);
        last = await store.saveCharacter(parsed);
        toast(`Imported ${parsed.card.data.name}`);
      } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
    }
    if (last) { await openCharacter(last); go('chat'); } else render('characters');
  });

  const rows = await Promise.all(chars.map(async ({ id, card }) => {
    const av = await store.getAvatar(id);
    return h('div.char-row', { onclick: async () => { await openCharacter(id); go('chat'); } },
      av ? h('img.avatar.big', { src: av, alt: '' }) : h('div.avatar.big.placeholder', card.data.name[0]),
      h('div.char-info', h('strong', card.data.name),
        h('span.muted', (card.data.tags || []).slice(0, 4).join(' · ') || card.spec)),
      iconBtn('🗑', 'Delete', async (e) => {
        e.stopPropagation();
        if (!confirmInline(e.currentTarget)) return;
        await store.deleteCharacter(id);
        if (S.charId === id) { S.charId = S.card = null; S.msgs = []; }
        render('characters');
      }));
  }));

  return h('div.screen',
    header('Characters', iconBtn('‹', 'Back', () => history.back())),
    h('div.list', rows.length ? rows : h('p.muted.pad', 'Import a SillyTavern card (PNG or JSON).')),
    h('div.footer', file, h('button.primary', { onclick: () => file.click() }, 'Import card')));
}

// First tap arms the button, second tap within 3 s confirms (no blocking dialogs).
function confirmInline(btn) {
  if (btn.dataset.armed) return true;
  btn.dataset.armed = '1';
  btn.classList.add('armed');
  toast('Tap again to delete');
  setTimeout(() => { delete btn.dataset.armed; btn.classList.remove('armed'); }, 3000);
  return false;
}

// ---------- settings ----------
async function settingsScreen() {
  const s = S.settings;
  const field = (label, key, attrs = {}) => {
    const inp = h(attrs.multiline ? 'textarea' : 'input', { value: s[key] ?? '', ...attrs, multiline: null });
    inp.addEventListener('change', () => { s[key] = attrs.type === 'number' ? +inp.value : inp.value; store.saveSettings(s); });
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

  return h('div.screen',
    header('Settings', iconBtn('‹', 'Back', () => history.back())),
    h('div.form',
      h('h3', 'Connection'),
      field('API base URL', 'apiBase', { inputMode: 'url' }),
      field('API key', 'apiKey', { type: 'password', autocomplete: 'off' }),
      h('label.field', h('span', 'Model'), h('div.row', modelSel, h('button', { onclick: loadModels }, 'Load'))),
      modelManual,
      h('h3', 'Generation'),
      field('Temperature', 'temperature', { type: 'number', step: '0.05', min: '0', max: '2' }),
      field('Max reply tokens', 'maxTokens', { type: 'number', step: '50' }),
      field('Context size (tokens)', 'contextTokens', { type: 'number', step: '1000' }),
      h('h3', 'You'),
      field('Your name', 'userName'),
      field('Persona description', 'persona', { multiline: true, rows: 3 }),
      field('Main prompt (used when the card has none)', 'mainPrompt', { multiline: true, rows: 4 }),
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

// ---------- boot ----------
export async function start({ safe }) {
  S.safe = safe;
  await store.ensureWorkspace();
  S.settings = await store.loadSettings();
  if (!safe) {
    const css = await fs.read('ui/theme.css');
    if (css) document.head.append(h('style', { id: 'workspace-theme' }, css));
  }
  const id = S.settings.activeCharacter;
  if (id && (await store.getCharacter(id))) {
    const chats = await store.listChats(id);
    await openCharacter(id, chats.includes(S.settings.activeChat) ? S.settings.activeChat : undefined);
  }
  history.replaceState({ screen: 'chat' }, '', location.search);
  await render('chat');
}
