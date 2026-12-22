// Screens and sheets around the chat: more ways to reply, message menu, chats and branches,
// personas, author's note, prompt inspector, groups. app.js passes its helpers in as ui (rpUi()).

import * as personas from './personas.js';
import * as chats from './chats.js';
import * as groups from './groups.js';
import * as store from './store.js';
import * as hooks from './hooks.js';
import { tokens } from './preset.js';
import { imageToPng } from './editors.js';

const btn = (h, close, label, run) => h('button', { onclick: () => { close(); run(); } }, label);

// ---------- ways to reply ----------

/** The ＋ button beside the message box. Packs add entries with api.addComposerItem. */
export function composerMenu(ui, input) {
  const { h, S, sheet } = ui;
  const last = S.msgs[S.msgs.length - 1];
  const c = () => close();
  const close = sheet(
    btn(h, c, 'Steer the next reply…', () => steerSheet(ui)),
    btn(h, c, 'Write my message for me', () => ui.impersonate(input)),
    btn(h, c, 'Let them speak again', () => (S.group ? groupSheet(ui) : ui.generate())),
    last?.role === 'assistant' && btn(h, c, 'Continue the last reply', () => ui.generate({ continueMsg: last })),
    hooks.registry.composerItems.map((it) => btn(h, c, it.label, async () => { try { await it.run({ input, send: ui.send }); } catch (e) { ui.logError(`${it.owner}: ${it.label}`, e); ui.toast(e.message); } })),
    btn(h, c, `Persona: ${personas.current(ui.chatScope())?.name || 'User'}`, () => personaSheet(ui)),
    btn(h, c, 'See or edit the prompt before sending', () => ui.go('prompt')),
    btn(h, c, 'Cancel', () => {}));
}

/** A one-off instruction: it shapes one reply and does not stay in the chat. */
function steerSheet(ui) {
  const { h, S } = ui;
  const ta = h('textarea', { rows: 3, placeholder: 'e.g. She refuses, but her voice shakes. Keep it short.', value: S.lastSteer || '' });
  const last = S.msgs[S.msgs.length - 1];
  const go = (opts) => { const t = ta.value.trim(); if (!t) { ta.focus(); return; } S.lastSteer = t; close(); ui.generate({ steer: `[Instruction for the next reply only: ${t}]`, ...opts }); };
  const close = ui.sheet(h('h3', 'Steer the next reply'),
    h('p.muted.small', 'The model sees this once. It is not added to the chat.'), ta,
    h('div.row', h('button.primary', { onclick: () => go() }, 'New reply'),
      last?.role === 'assistant' && h('button', { onclick: () => go({ at: S.msgs.length - 1 }) }, 'Redo the last one'),
      h('button', { onclick: () => close() }, 'Cancel')));
  ta.focus();
}

function groupSheet(ui) {
  const { h, S } = ui;
  const close = ui.sheet(h('h3', 'Who speaks?'), S.group.members.map((id) => btn(h, () => close(), S.group.cards.get(id).data.name, () => ui.speak(id))));
}

export function messageMenu(ui, m, i) {
  const { h, S } = ui;
  const c = () => close();
  const last = i === S.msgs.length - 1;
  const close = ui.sheet(
    h('h3', `Message #${i}`),
    btn(h, c, 'Copy text', async () => { try { await navigator.clipboard.writeText(m.content); ui.toast('Copied'); } catch { ui.toast('Copying is not allowed here'); } }),
    m.role === 'assistant' && !last && btn(h, c, 'Write another version of this one', () => ui.regenerate()),
    btn(h, c, 'Branch: go on from here in a new chat', async () => {
      const id = await chats.branch(S.charId, S.chatId, S.msgs, i);
      await ui.openChat(S.charId, id);
      ui.toast('New branch. The original chat is unchanged.');
    }),
    btn(h, c, m.hidden ? 'Put back in the prompt' : 'Hide from the prompt', async () => { if (m.hidden) delete m.hidden; else m.hidden = true; await ui.persist(); S.redrawChat?.({ keepScroll: true }); }),
    hooks.registry.messageActions.filter((a) => a.menu && (!a.show || a.show(m, i))).map((a) => btn(h, c, `${a.icon ? `${a.icon} ` : ''}${typeof a.title === 'function' ? a.title(m, i) : a.title}`,
      async () => { try { await a.run(m, i); } catch (e) { ui.logError(`${a.owner}: message action`, e); ui.toast(e.message); } })),
    btn(h, c, '🛠 Ask the builder about it', () => ui.sendToBuilder(m, i)),
    h('button', { onclick: (e) => { if (!ui.confirmInline(e.currentTarget)) return; close(); ui.remove(); } }, 'Delete'),
    btn(h, c, 'Cancel', () => {}));
}

// ---------- chats ----------

export function greetingSheet(ui, all, pick) {
  const { h } = ui;
  const close = ui.sheet(h('h3', 'How does it start?'),
    all.map((g, i) => h('button.greeting', { onclick: () => { close(); pick(i); } }, ui.macro(g).replace(/<[^>]*>/g, '').slice(0, 300))),
    h('button', { onclick: () => close() }, 'Cancel'));
}

export async function chatsScreen(ui) {
  const { h, S, iconBtn } = ui;
  if (!S.card) return h('div.screen', ui.header('Chats', ui.back()), h('p.muted.pad', 'Open a character first.'));
  const id = S.charId;
  const tree = await chats.chatTree(id);
  const rerender = () => ui.render('chats');
  const rename = (c) => {
    const inp = h('input', { value: c.meta.title || '' });
    const done = async () => { close(); await chats.setMeta(id, c.id, { title: inp.value.trim() }); if (c.id === S.chatId) S.chatMeta = await chats.meta(id, c.id); rerender(); };
    const close = ui.sheet(h('h3', 'Chat name'), inp, h('div.row', h('button.primary', { onclick: done }, 'Save'), h('button', { onclick: () => close() }, 'Cancel')));
    inp.focus();
  };
  const row = (c) => h(`div.row-item${c.id === S.chatId ? '.active-fork' : ''}`, { style: { paddingLeft: `${12 + Math.min(c.depth, 5) * 18}px` }, onclick: () => ui.openChat(id, c.id) },
    h('div.item-info', h('strong', `${c.depth ? '⑂ ' : ''}${chats.chatTitle(c.id, c.meta)}`),
      h('span.muted.small', `${chats.chatDate(c.id)}${c.meta.parent ? ` · branched at #${c.meta.at}` : ''}${c.id === S.chatId ? ' · open' : ''}`)),
    iconBtn('✎', 'Rename', (e) => { e.stopPropagation(); rename(c); }),
    iconBtn('🗑', 'Delete', async (e) => {
      e.stopPropagation();
      if (!ui.confirmInline(e.currentTarget)) return;
      await chats.removeChat(id, c.id);
      if (c.id === S.chatId) await ui.openCharacter(id);
      rerender();
    }));
  const list = h('div.list', tree.map(row));

  const q = h('input', { type: 'search', placeholder: 'Search messages', 'aria-label': 'Search messages' });
  const all = h('input', { type: 'checkbox' });
  let run = 0;
  const find = async () => {
    const mine = ++run;
    if (q.value.trim().length < 2) { list.replaceChildren(...tree.map(row)); return; }
    const chars = all.checked ? [...(await store.listCharacters()).map((c) => ({ id: c.id, name: c.card.data.name })), ...(await groups.list())] : [{ id, name: S.group?.name || S.card.data.name }];
    const hits = await chats.search(q.value, chars.map((c) => c.id));
    if (mine !== run) return;
    const names = Object.fromEntries(chars.map((c) => [c.id, c.name]));
    list.replaceChildren(...(hits.length ? hits.map((x) => h('div.row-item', { onclick: () => ui.openChat(x.charId, x.chatId, x.index) },
      h('div.item-info', h('strong', `${x.role === 'user' ? x.name || 'You' : x.name || names[x.charId]} · #${x.index}`), h('span.small', { style: { whiteSpace: 'normal' } }, x.snippet),
        h('span.muted.small', `${names[x.charId]} · ${chats.chatDate(x.chatId)}`)))) : [h('p.muted.pad', 'Nothing found.')]));
  };
  let t = 0;
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(find, 250); });
  all.addEventListener('change', find);
  return h('div.screen', ui.header(`Chats with ${S.group?.name || S.card.data.name}`, ui.back()),
    h('div.pad.tight', q, h('label.check.small', all, ' In every character\'s chats')),
    list, h('div.footer', h('button.primary', { onclick: () => ui.newChat() }, 'New chat')));
}

export async function noteSheet(ui) {
  const { h, S } = ui;
  const n = S.chatMeta?.note || {};
  const ta = h('textarea', { rows: 5, value: n.text || '', placeholder: 'e.g. [Tone: slow burn. It is winter. Mira is hiding a letter.]' });
  const depth = h('input', { type: 'number', min: '0', value: n.depth ?? 4 });
  const role = h('select', ['system', 'user', 'assistant'].map((r) => h('option', { value: r, selected: r === (n.role || 'system') }, r)));
  const save = async (note) => { close(); S.chatMeta = await chats.setMeta(S.charId, S.chatId, { note }); ui.toast(note ? 'Note saved' : 'Note removed'); };
  const close = ui.sheet(h('h3', "Author's note"), h('p.muted.small', 'Goes into every prompt of this chat, a few messages from the end, so the model keeps it in mind.'), ta,
    h('div.grid2', h('label.field', h('span', 'Messages from the end'), depth), h('label.field', h('span', 'Role'), role)),
    h('div.row', h('button.primary', { onclick: () => save(ta.value.trim() ? { text: ta.value.trim(), depth: Math.max(0, +depth.value || 0), role: role.value } : null) }, 'Save'), h('button', { onclick: () => close() }, 'Cancel')));
}

// ---------- personas ----------

export function personaSheet(ui) {
  const { h, S } = ui;
  const scope = ui.chatScope();
  const cur = personas.current(scope);
  let where = scope.charId ? personas.source(scope) : 'default';
  const chips = h('div.chips');
  const draw = () => chips.replaceChildren(...[['default', 'Everywhere'], S.card && ['character', S.group ? 'This group' : 'This character'], S.card && ['chat', 'This chat only']].filter(Boolean)
    .map(([k, l]) => h(`button.chip${k === where ? '.on' : ''}`, { onclick: () => { where = k; draw(); } }, l)));
  draw();
  const use = async (id) => {
    const at = where === 'default' ? {} : where === 'character' ? { charId: scope.charId } : scope;
    // "Everywhere" means here too: drop the narrower choices of this chat.
    if (where !== 'chat' && scope.charId) await personas.use(null, scope);
    if (where === 'default' && scope.charId) await personas.use(null, { charId: scope.charId });
    await personas.use(id, at);
    close(); ui.syncPersona(); ui.rerender();
  };
  const close = ui.sheet(h('h3', 'Play as'), chips,
    personas.list().map((p) => h(`button.profile-pick${p.id === cur?.id ? '.active' : ''}`, { onclick: () => use(p.id) }, h('strong', p.name), ' ', h('span.muted.small', (p.description || '').slice(0, 70)))),
    h('div.row', h('button', { onclick: () => { close(); ui.go('personas'); } }, 'Edit personas'), h('button', { onclick: () => close() }, 'Close')));
}

export async function personasScreen(ui) {
  const { h, iconBtn } = ui;
  const cur = personas.current(ui.chatScope());
  const rerender = () => { ui.syncPersona(); ui.render('personas'); };
  const rows = await Promise.all(personas.list().map(async (p) => {
    const av = await personas.avatar(p.id);
    return h(`div.row-item${p.id === cur?.id ? '.active-fork' : ''}`, { onclick: () => personaEditor(ui, p, rerender) },
      av ? h('img.avatar.big', { src: av, alt: '' }) : h('div.avatar.big.placeholder', (p.name || '?')[0]),
      h('div.item-info', h('strong', p.name), h('span.muted.small', `${p.id === cur?.id ? 'In use · ' : ''}${(p.description || 'No description').slice(0, 80)}`)),
      iconBtn('🗑', 'Delete', async (e) => {
        e.stopPropagation();
        if (!ui.confirmInline(e.currentTarget)) return;
        try { await personas.removePersona(p.id); rerender(); } catch (err) { ui.toast(err.message); }
      }));
  }));
  return h('div.screen', ui.header('Personas', ui.back()),
    h('p.muted.pad.small', 'Who you are in the story. Switch from the chat menu, for one chat, one character or everywhere.'),
    h('div.list', rows),
    h('div.footer.two', h('button', { onclick: () => personaSheet(ui) }, 'Switch'), h('button.primary', { onclick: () => personaEditor(ui, null, rerender) }, 'New persona')));
}

function personaEditor(ui, p, done) {
  const { h } = ui;
  const name = h('input', { value: p?.name || '' });
  const desc = h('textarea', { rows: 7, value: p?.description || '', placeholder: 'Looks, personality, history… {{user}} and {{char}} work here.' });
  const pos = h('select', [['prompt', 'Where the preset puts it'], ['depth', 'In the chat, near the end (stronger)'], ['none', 'Name only']].map(([v, l]) => h('option', { value: v, selected: v === (p?.position || 'prompt') }, l)));
  const depth = h('input', { type: 'number', min: '0', value: p?.depth ?? 2 });
  const depthRow = h('label.field', { hidden: pos.value !== 'depth' }, h('span', 'Messages from the end'), depth);
  pos.addEventListener('change', () => { depthRow.hidden = pos.value !== 'depth'; });
  let pic = null;
  const file = ui.filePicker('image/*', async ([f]) => { if (f) { pic = await imageToPng(f, 512); ui.toast('Picture ready, save to keep it'); } });
  const save = async () => {
    if (!name.value.trim()) { name.focus(); ui.toast('Give the persona a name'); return; }
    const saved = await personas.savePersona({ id: p?.id, name: name.value.trim(), description: desc.value, position: pos.value, depth: Math.max(0, +depth.value || 0) });
    if (pic) await personas.saveAvatar(saved.id, pic);
    close(); done();
  };
  const close = ui.sheet(h('h3', p ? `Edit ${p.name}` : 'New persona'), h('label.field', h('span', 'Name'), name), h('label.field', h('span', 'Description'), desc),
    h('label.field', h('span', 'Place in the prompt'), pos), depthRow, file, h('button', { onclick: () => file.click() }, 'Choose a picture'),
    h('div.row', h('button.primary', { onclick: save }, 'Save'), h('button', { onclick: () => close() }, 'Cancel')));
  document.body.lastElementChild.classList.add('tall');
}

// ---------- prompt inspector ----------

export async function promptScreen(ui, which = 'next') {
  const { h, S } = ui;
  const tabs = h('div.chips', [['next', 'Next reply'], ['last', 'Last sent']].map(([k, l]) => h(`button.chip${k === which ? '.on' : ''}`, { onclick: () => ui.render('prompt', k) }, l)));
  const shell = (...kids) => h('div.screen', ui.header('Prompt inspector', ui.back()), h('div.form', tabs, ...kids));
  if (!S.card) return shell(h('p.muted', 'Open a chat first.'));
  const p = which === 'last' ? S.lastPrompt : await ui.dryRunPrompt();
  if (!p) return shell(h('p.muted', 'Nothing has been sent since the app started.'));
  const total = p.messages.reduce((n, m) => n + tokens(m.content), 0);
  const max = p.contextTokens || total;
  const wi = p.worldInfo || {};
  const editable = which === 'next';
  const areas = [];
  let changed = false;
  const send = h('button.primary', { onclick: () => {
    const messages = p.messages.map((m, i) => ({ ...m, content: areas[i]?.value ?? m.content })).filter((m) => m.tool_calls || (Array.isArray(m.content) ? m.content.length : String(m.content).trim()));
    ui.go('chat');
    ui.generate({ override: messages });
  } }, 'Send this prompt');
  const asText = (c) => (typeof c === 'string' ? c : JSON.stringify(c, null, 1));
  const blocks = p.messages.map((m, i) => {
    const box = h(`details.pblock.${m.role}`, h('summary', h('span', p.sources?.[i] || m.role), h('span.muted.small', `${m.role} · ~${tokens(asText(m.content))}`)));
    // Long prompts have hundreds of blocks: fill one in when it is opened.
    box.addEventListener('toggle', () => {
      if (!box.open || box.children.length > 1) return;
      if (editable && typeof m.content === 'string') {
        areas[i] = h('textarea', { value: m.content });
        areas[i].addEventListener('input', () => { if (!changed) { changed = true; send.textContent = 'Send this edited prompt'; } });
        box.append(areas[i]);
      } else box.append(h('pre', asText(m.content)));
    });
    return box;
  });
  const lore = (title, l, f) => l?.length > 0 && h('div', h('strong.small', title), l.map((e) => h('div.small', `${e.name}${e.book ? ` (${e.book})` : ''} `, h('span.muted', f(e)))));
  return shell(
    h('div.meter', h('div', { style: { width: `${Math.min(100, total / max * 100)}%` } })),
    h('p.small', `About ${total} of ${max} tokens, ${p.messages.length} messages${p.cutMessages ? `. ${p.cutMessages} older chat messages did not fit` : ''}${which === 'last' ? `. Sent to ${p.model}` : ''}`),
    h('details', h('summary.small', 'Settings sent'), h('pre.test-box', JSON.stringify(p.params, null, 1) + (p.tools?.length ? `\ntools: ${p.tools.join(', ')}` : ''))),
    h('h3', 'Lorebook'),
    wi.fired?.length ? lore('In the prompt', wi.fired, (e) => `${e.why || ''} · ~${e.tokens}`) : h('p.muted.small', 'No entry fired.'),
    lore('Dropped, over the lorebook budget', wi.overBudget, () => ''),
    lore('Held back', wi.inactive, (e) => e.why),
    h('h3', editable ? 'Messages (tap to read or edit)' : 'Messages (tap to read)'),
    blocks,
    editable && h('p.muted.small', 'Edits here are used once, for this reply. To change every prompt, edit the preset, the character or the lorebook.'),
    editable && send);
}

/** What the lorebooks add right now: worked out for the next reply, with what was sent last time marked. */
export async function loreSheet(ui) {
  const { h, S } = ui;
  const wi = (await ui.dryRunPrompt()).worldInfo;
  const before = new Set((S.lastPrompt?.worldInfo?.fired || []).map((e) => `${e.book}|${e.name}`));
  const line = (e, note, off) => h(`div.row-item${off ? '.off' : ''}`, h('div.item-info', h('span', e.name), h('span.muted.small', [e.book, note].filter(Boolean).join(' · '))));
  const close = ui.sheet(h('h3', 'Active lore'),
    wi.fired.length ? wi.fired.map((e) => line(e, `${e.why || 'fired'} · ~${e.tokens} tokens${before.size && !before.has(`${e.book}|${e.name}`) ? ' · new' : ''}`)) : h('p.muted.small', 'Nothing fires on the newest messages.'),
    (wi.inactive || []).map((e) => line(e, e.why, true)), (wi.overBudget || []).map((e) => line(e, 'dropped, the lorebook budget is full', true)),
    h('div.row', h('button', { onclick: () => { close(); ui.go('lorebooks'); } }, 'Lorebooks'), h('button', { onclick: () => close() }, 'Close')));
}

/** Shows what the doctor found, with a button for what it can repair. check() runs again after each repair. */
export function findingsSheet(ui, title, check, save) {
  const { h } = ui;
  const list = check();
  const close = ui.sheet(h('h3', `Check: ${title}`),
    list.length ? list.map((f) => h(`div.finding.${f.level}`, h('div', f.text), f.fix && h('button', { onclick: async () => { f.fix(); await save(); close(); findingsSheet(ui, title, check, save); } }, 'Fix it'))) : h('p', 'No problems found.'),
    list.length > 0 && h('button', { onclick: () => { close(); sessionStorage.setItem('rph.builderDraft', `Please improve "${title}". The check found:\n${list.map((f) => `- ${f.text}`).join('\n')}\n`); ui.go('builder'); } }, '🛠 Ask the builder to improve it'),
    h('button', { onclick: () => close() }, 'Close'));
}

// ---------- groups ----------

export function groupBar(ui) {
  const { h, S } = ui;
  return h('div.group-bar', S.group.members.map((id) => {
    const face = S.group.avatars.get(id);
    const name = S.group.cards.get(id).data.name;
    return h(`button${S.group.muted.includes(id) ? '.muted-member' : ''}`, { title: `${name} speaks now`, onclick: () => ui.speak(id) }, face && h('img.avatar.tiny', { src: face, alt: '' }), name);
  }), h('button', { title: 'Edit group', 'aria-label': 'Edit group', onclick: () => ui.go('group', S.charId) }, '⚙'));
}

export async function groupScreen(ui, id) {
  const { h, S } = ui;
  const g = id ? await groups.load(id) : { name: '', members: [], muted: [], strategy: 'natural' };
  if (!g) return h('div.screen', ui.header('Group', ui.back()), h('p.muted.pad', 'This group has no characters left.'));
  const chars = await store.listCharacters();
  const name = h('input', { value: g.name, placeholder: 'e.g. The tavern crew' });
  const strat = h('select', Object.entries(groups.STRATEGIES).map(([v, l]) => h('option', { value: v, selected: v === g.strategy }, l)));
  const scen = h('textarea', { rows: 3, value: g.scenario || '', placeholder: 'Empty: each character keeps the scenario of their card' });
  const pres = ui.toggle(!!g.presence, () => {});
  const list = h('div');
  const label = (cid) => chars.find((c) => c.id === cid)?.card.data.name || cid;
  const draw = () => list.replaceChildren(
    ...g.members.map((m, i) => h('div.row-item', h('div.item-info', h('span', label(m)), g.muted.includes(m) && h('span.muted.small', 'muted: only speaks when tapped')),
      i > 0 && ui.iconBtn('↑', 'Move up', () => { g.members.splice(i - 1, 0, g.members.splice(i, 1)[0]); draw(); }),
      ui.iconBtn(g.muted.includes(m) ? '🔇' : '🔊', g.muted.includes(m) ? 'Unmute' : 'Mute', () => { g.muted = g.muted.includes(m) ? g.muted.filter((x) => x !== m) : [...g.muted, m]; draw(); }),
      ui.iconBtn('✕', 'Remove', () => { g.members.splice(i, 1); g.muted = g.muted.filter((x) => x !== m); draw(); }))),
    ...chars.filter((c) => !g.members.includes(c.id)).map((c) => h('div.row-item.off', { onclick: () => { g.members.push(c.id); draw(); } }, h('div.item-info', h('span', c.card.data.name)), h('span', '＋'))));
  draw();
  const save = async () => {
    if (g.members.length < 2) { ui.toast('Pick at least two characters'); return; }
    Object.assign(g, { name: name.value.trim() || g.members.map(label).join(', ').slice(0, 60), strategy: strat.value, scenario: scen.value.trim(), presence: pres.checked });
    const gid = await groups.save(g);
    if (!id) { await ui.openCharacter(gid); ui.go('chat', undefined, false); return; }
    if (S.charId === gid) await ui.openCharacter(gid, S.chatId);
    ui.toast('Saved'); history.back();
  };
  return h('div.screen', ui.header(id ? 'Edit group' : 'New group', ui.back()), h('div.form',
    h('label.field', h('span', 'Name'), name), h('h3', 'Members'), list,
    h('label.field', h('span', 'Who answers'), strat), h('label.field', h('span', 'Shared scenario'), scen),
    h('label.field.row-switch', h('span', 'Muted characters are away: they never see what was said meanwhile'), pres),
    h('div.row', h('button.primary', { onclick: save }, 'Save'), id && h('button', { onclick: async (e) => {
      if (!ui.confirmInline(e.currentTarget)) return;
      await groups.remove(id);
      if (S.charId === id) { S.charId = S.card = S.group = null; S.msgs = []; S.settings.activeCharacter = null; await store.saveSettings(S.settings); }
      ui.go('characters');
    } }, 'Delete group and its chats'))));
}
