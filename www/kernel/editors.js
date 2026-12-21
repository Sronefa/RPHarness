// Editors for characters, lorebooks and regex scripts, each with a way to try the result.

import * as store from './store.js';
import { FIELDS, POS, readEntry, writeField, rawEntries, addEntry, normalizeBook, activateWorldInfo, entryLabel } from './worldinfo.js';
import { checkCard } from './doctor.js';
import { findingsSheet } from './roleplay-ui.js';
import { runRegexScript, regexFromString } from './regex.js';

/** Any image file → base64 PNG (cards keep their data in a PNG), at most max px wide or high. */
export async function imageToPng(file, max = 1024) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('This picture could not be read')); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png').split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}

const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
const tall = () => document.body.lastElementChild.classList.add('tall');

// ---------- characters ----------

export async function newCharacter(ui) {
  const id = await store.saveCharacter({ card: { spec: 'chara_card_v2', data: { name: 'New character', description: '', first_mes: '', alternate_greetings: [], tags: [], extensions: {} } } });
  ui.go('character', id);
}

export async function characterScreen(ui, id) {
  const { h, S } = ui;
  const card = await store.getCharacter(id);
  if (!card) return h('div.screen', ui.header('Character', ui.back()), h('p.muted.pad', 'This character no longer exists.'));
  const d = card.data;
  const note = d.extensions?.depth_prompt || {};
  const f = {};
  const area = (key, label, rows, help, value = d[key]) => { f[key] = h('textarea', { rows, value: value || '' }); return h('label.field', h('span', label), f[key], help && h('span.muted.small', help)); };
  const line = (key, label, value = d[key]) => { f[key] = h('input', { value: value ?? '' }); return h('label.field', h('span', label), f[key]); };

  const greets = [...(d.alternate_greetings || [])];
  const box = h('div.form-inline');
  const drawGreets = () => box.replaceChildren(...greets.map((g, i) => {
    const ta = h('textarea', { rows: 4, value: g });
    ta.addEventListener('input', () => { greets[i] = ta.value; });
    return h('div', h('div.row.status-line', h('span.small', `Other greeting ${i + 1}`), ui.iconBtn('✕', 'Remove', () => { greets.splice(i, 1); drawGreets(); })), ta);
  }), h('button', { onclick: () => { greets.push(''); drawGreets(); } }, '+ Another greeting'));
  drawGreets();

  const av = await store.getAvatar(id);
  const img = av ? h('img.edit-avatar', { src: av, alt: '' }) : h('div.edit-avatar.avatar.placeholder', d.name[0]);
  const holder = h('div', img);
  let pic = null;
  const file = ui.filePicker('image/*', async ([x]) => {
    if (!x) return;
    try { pic = await imageToPng(x); holder.replaceChildren(h('img.edit-avatar', { src: `data:image/png;base64,${pic}`, alt: '' })); } catch (e) { ui.toast(e.message); }
  });

  const bg = ui.filePicker('image/*', async ([x]) => {
    if (!x) return;
    try { await store.setBackground(id, { b64: await imageToPng(x, 1600), ext: 'png' }); if (S.charId === id) S.background = await store.getBackground(id); ui.toast('Background set'); } catch (e) { ui.toast(e.message); }
  });

  const save = async (then) => {
    if (!f.name.value.trim()) { ui.toast('The character needs a name'); return; }
    for (const k of ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions', 'creator_notes', 'creator', 'character_version']) d[k] = f[k].value;
    d.name = d.name.trim();
    d.tags = list(f.tags.value);
    d.alternate_greetings = greets.filter((g) => g.trim());
    d.extensions ||= {};
    d.extensions.talkativeness = Number(f.talk.value);
    if (useColor.checked) d.extensions.dialogue_color = color.value; else delete d.extensions.dialogue_color;
    if (f.note.value.trim()) d.extensions.depth_prompt = { prompt: f.note.value, depth: Math.max(0, +f.noteDepth.value || 0), role: note.role || 'system' };
    else delete d.extensions.depth_prompt;
    await store.saveCharacterCard(id, card);
    if (pic) await store.saveAvatar(id, pic);
    if (S.charId === id) { S.card = card; S.avatar = await store.getAvatar(id); }
    ui.toast(`Saved ${d.name}`);
    if (then) { await ui.openCharacter(id); ui.go('chat'); }
  };
  f.talk = h('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(d.extensions?.talkativeness ?? 0.5) });
  const color = h('input', { type: 'color', value: d.extensions?.dialogue_color || '#f2c66d', 'aria-label': 'Dialogue colour' }), useColor = ui.toggle(!!d.extensions?.dialogue_color, () => {});
  color.addEventListener('input', () => { useColor.checked = true; });
  const noteArea = area('note', "Character's note (put into the chat near the end)", 2, null, note.prompt);
  f.noteDepth = h('input', { type: 'number', min: '0', value: note.depth ?? 4 });

  return h('div.screen', ui.header(d.name, ui.back(), ui.iconBtn('✓', 'Save', () => save())),
    h('div.form',
      h('div.row', holder, file, h('button', { onclick: () => file.click() }, 'Change picture'), bg, h('button', { onclick: async (e) => { if (!await store.getBackground(id)) { bg.click(); return; } await store.setBackground(id, null); if (S.charId === id) S.background = null; e.target.textContent = 'Chat background'; ui.toast('Background removed'); } }, await store.getBackground(id) ? 'Remove background' : 'Chat background')),
      line('name', 'Name'),
      area('description', 'Description', 9, 'Looks, personality, history. Sent with every reply.'),
      area('personality', 'Personality summary', 2), area('scenario', 'Scenario', 3),
      area('first_mes', 'First message', 7), box,
      area('mes_example', 'Example dialogue', 5, 'Start each example with <START>, then lines like {{user}}: … and {{char}}: …'),
      line('tags', 'Tags, separated by commas', (d.tags || []).join(', ')),
      h('div.row', h('button', { onclick: async () => { await save(); ui.go('lorebook', { charId: id }); } }, `Character's lorebook (${d.character_book?.entries?.length || 0})`)),
      h('label.field.row-switch', h('span', 'Own colour for spoken lines'), h('span.row', color, useColor)),
      h('details', h('summary', 'Advanced'), h('div.form-inline',
        area('system_prompt', 'System prompt', 4, 'Replaces the preset\'s main prompt. {{original}} puts it back in.'),
        area('post_history_instructions', 'Post-history instructions', 3),
        noteArea, h('label.field', h('span', 'Messages from the end'), f.noteDepth),
        h('label.field', h('span', 'Talkativeness in groups'), f.talk),
        area('creator_notes', 'Creator notes (never sent)', 3), line('creator', 'Creator'), line('character_version', 'Version'),
        h('button', { onclick: async () => { const copy = structuredClone(card); copy.data.name += ' (copy)'; const nid = await store.saveCharacter({ card: copy, avatarBase64: await store.rawAvatar(id) }); ui.go('character', nid); } }, 'Duplicate this character'))),
      h('button', { onclick: async () => { await save(); findingsSheet(ui, d.name, () => checkCard(card, { userName: ui.genSettings().userName }), async () => { await store.saveCharacterCard(id, card); if (S.charId === id) S.card = card; ui.render('character', id); }); } }, '🩺 Check this character'),
      h('div.row', h('button.primary', { onclick: () => save() }, 'Save'), h('button', { onclick: () => save(true) }, 'Save and chat'))));
}

// ---------- lorebooks ----------

/** where: { id } for a world file, { charId } for a card's own book. */
export async function lorebookScreen(ui, where = {}) {
  const { h, S } = ui;
  const card = where.charId && await store.getCharacter(where.charId);
  const book = card ? (card.data.character_book ||= { name: '', entries: [], extensions: {} }) : await store.getWorld(where.id);
  if (!book) return h('div.screen', ui.header('Lorebook', ui.back()), h('p.muted.pad', 'This lorebook no longer exists.'));
  book.entries ||= {};
  const isCard = Array.isArray(book.entries);
  const save = async () => {
    if (card) { await store.saveCharacterCard(where.charId, card); if (S.charId === where.charId) S.card = card; }
    else { await store.saveWorld(where.id, book); await ui.loadWorlds(); }
  };
  const title = card ? `${card.data.name}'s book` : book.name || where.id;
  const rows = h('div.list');
  const q = h('input', { type: 'search', placeholder: 'Find an entry' });
  const draw = () => {
    const needle = q.value.toLowerCase();
    const all = rawEntries(book).map(([k, raw]) => ({ k, raw, e: readEntry(raw, k, isCard) }))
      .filter(({ e }) => !needle || `${e.comment} ${e.key.join(' ')} ${e.content}`.toLowerCase().includes(needle));
    rows.replaceChildren(...(all.length ? all.map(({ k, raw, e }) => h(`div.row-item${e.disable ? '.off' : ''}`, { onclick: () => entrySheet(ui, { raw, isCard, save, done: draw, remove: () => { if (isCard) book.entries.splice(book.entries.indexOf(raw), 1); else delete book.entries[k]; } }) },
      ui.toggle(!e.disable, async (v) => { writeField(raw, 'disable', !v, isCard); await save(); draw(); }),
      h('div.item-info', h('span', entryLabel(e)), h('span.muted.small', `${e.constant ? 'always on' : e.key.join(', ') || 'no keys'} · ~${Math.ceil(e.content.length / 3.5)} tokens`)))) : [h('p.muted.pad', 'No entries yet.')]));
  };
  q.addEventListener('input', draw);
  draw();
  const test = () => {
    const ta = h('textarea', { rows: 5, placeholder: 'Paste or write a message', value: S.msgs.at(-1)?.content || '' });
    const out = h('div.test-box');
    const run = () => {
      const wi = activateWorldInfo({ books: [normalizeBook(book, title)], messages: [ta.value], scanDepth: 1, budget: 1e9, recursive: !!S.settings.wiRecursive, caseSensitive: !!S.settings.wiCaseSensitive, matchWholeWords: !!S.settings.wiWholeWords });
      out.replaceChildren(...(wi.fired.length ? wi.fired.map((e) => h('div', `✓ ${e.name} `, h('span.muted', e.why))) : ['Nothing fires on this text.']), ...wi.inactive.map((e) => h('div.muted', `✕ ${e.name}: ${e.why}`)));
    };
    ta.addEventListener('input', run);
    const close = ui.sheet(h('h3', 'What fires on this text?'), ta, out, h('button', { onclick: () => close() }, 'Close'));
    run();
  };
  const name = !card && h('input', { value: book.name || '', 'aria-label': 'Lorebook name' });
  name && name.addEventListener('change', async () => { book.name = name.value.trim() || where.id; await save(); });
  return h('div.screen', ui.header(title, ui.back(), ui.iconBtn('🔍', 'Test on a text', test)),
    h('div.pad.tight.form-inline', name, q), rows,
    h('div.footer.two', h('button', { onclick: test }, 'Test on a text'), h('button.primary', { onclick: async () => {
      const k = addEntry(book, { comment: 'New entry' });
      await save(); draw();
      const raw = isCard ? book.entries[+k] : book.entries[k];
      entrySheet(ui, { raw, isCard, save, done: draw, remove: () => { if (isCard) book.entries.splice(book.entries.indexOf(raw), 1); else delete book.entries[k]; } });
    } }, 'New entry')));
}

const POSITIONS = [[POS.BEFORE, 'Before the character'], [POS.AFTER, 'After the character'], [POS.AT_DEPTH, 'In the chat, at a depth'], [POS.AN_TOP, "Above the author's note"], [POS.AN_BOTTOM, "Below the author's note"],
  [POS.EM_TOP, 'Before the example dialogue'], [POS.EM_BOTTOM, 'After the example dialogue'], [POS.OUTLET, 'Outlet: where {{outlet::name}} is']];
const LOGICS = [[0, 'any of them'], [3, 'all of them'], [2, 'none of them'], [1, 'not all of them']];

function entrySheet(ui, { raw, isCard, save, done, remove }) {
  const { h } = ui;
  const e = readEntry(raw, 0, isCard);
  const get = {}; // field -> () => value
  const text = (k, label, help) => { const i = h('input', { value: FIELDS[k].list ? e[k].join(', ') : e[k] ?? '' }); get[k] = () => (FIELDS[k].list ? list(i.value) : i.value); return h('label.field', h('span', label), i, help && h('span.muted.small', help)); };
  const num = (k, label, help) => { const i = h('input', { type: 'number', value: e[k] ?? '', placeholder: FIELDS[k].def ?? 'off' }); get[k] = () => (i.value === '' ? FIELDS[k].def : Number(i.value)); return h('label.field', h('span', label), i, help && h('span.muted.small', help)); };
  const bool = (k, label) => { const t = ui.toggle(!!e[k], () => {}); get[k] = () => t.checked; return h('label.field.row-switch', h('span', label), t); };
  const tri = (k, label) => { const s = h('select', [['', 'As in Settings'], ['1', 'Yes'], ['0', 'No']].map(([v, l]) => h('option', { value: v, selected: v === (e[k] == null ? '' : e[k] ? '1' : '0') }, l))); get[k] = () => (s.value === '' ? null : s.value === '1'); return h('label.field', h('span', label), s); };
  const pick = (k, label, opts) => { const s = h('select', opts.map(([v, l]) => h('option', { value: String(v), selected: Number(v) === Number(e[k]) }, l))); get[k] = () => Number(s.value); return h('label.field', h('span', label), s); };
  const content = h('textarea', { rows: 8, value: e.content }); get.content = () => content.value;
  const cf = e.characterFilter || {};
  const names = h('input', { value: (cf.names || []).join(', ') }); const excl = ui.toggle(!!cf.isExclude, () => {});
  get.characterFilter = () => (names.value.trim() || cf.tags?.length ? { isExclude: excl.checked, names: list(names.value), tags: cf.tags || [] } : null);

  const store_ = async () => {
    for (const [k, g] of Object.entries(get)) {
      const v = g();
      if (JSON.stringify(v ?? null) !== JSON.stringify(e[k] ?? null)) writeField(raw, k, v, isCard); // leaves untouched fields as they were
    }
    await save(); close(); done();
  };
  const close = ui.sheet(
    h('h3', 'Lorebook entry'),
    text('comment', 'Title'), text('key', 'Keys, separated by commas', 'Fires when a recent message has one of them. /regex/i works too.'),
    bool('constant', 'Always on (ignore the keys)'),
    h('label.field', h('span', 'Text'), content),
    pick('position', 'Goes', POSITIONS),
    h('div.grid2', num('depth', 'Depth'), pick('role', 'Role at depth', [[0, 'system'], [1, 'user'], [2, 'assistant']]), num('order', 'Priority'), num('probability', 'Chance %')),
    h('details', h('summary', 'Second keys'), h('div.form-inline', text('keysecondary', 'And also'), pick('selectiveLogic', 'Needs', LOGICS))),
    h('details', h('summary', 'Timing'), h('div.form-inline', num('sticky', 'Stays on for (messages)'), num('cooldown', 'Then rests for (messages)'), num('delay', 'Only after the chat has (messages)'))),
    h('details', h('summary', 'Groups: only one entry of a group is used'), h('div.form-inline', text('group', 'Group name'), num('groupWeight', 'Weight'), bool('groupOverride', 'Highest priority wins instead of luck'), tri('useGroupScoring', 'Most matching keys win'))),
    h('details', h('summary', 'Matching'), h('div.form-inline', num('scanDepth', 'Look at the last (messages)', 'Empty: as in Settings'), tri('caseSensitive', 'Case sensitive'), tri('matchWholeWords', 'Whole words'),
      bool('matchPersonaDescription', 'Also look in the persona'), bool('matchCharacterDescription', 'Also look in the description'), bool('matchCharacterPersonality', 'Also look in the personality'), bool('matchScenario', 'Also look in the scenario'),
      h('label.field', h('span', 'Only for these characters'), names), h('label.field.row-switch', h('span', 'All except these'), excl))),
    h('details', h('summary', 'Recursion and more'), h('div.form-inline', bool('excludeRecursion', 'Other entries cannot trigger it'), bool('preventRecursion', 'It does not trigger others'), bool('delayUntilRecursion', 'Only other entries can trigger it'),
      bool('ignoreBudget', 'Ignore the lorebook budget'), text('outletName', 'Outlet name'), text('triggers', 'Only for', 'normal, continue, regenerate, impersonate; empty for all'))),
    h('div.row', h('button.primary', { onclick: store_ }, 'Save'), h('button', { onclick: () => close() }, 'Cancel'),
      h('button', { onclick: async (ev) => { if (!ui.confirmInline(ev.currentTarget)) return; remove(); await save(); close(); done(); } }, 'Delete')));
  tall();
}

// ---------- regex ----------

export function regexSheet(ui, script, { list: all, save, done }) {
  const { h, S } = ui;
  const s = script || { id: crypto.randomUUID(), scriptName: '', findRegex: '', replaceString: '', trimStrings: [], placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null };
  const name = h('input', { value: s.scriptName, placeholder: 'What it does' });
  const find = h('textarea', { rows: 3, value: s.findRegex, placeholder: '/pattern/gi', spellcheck: false });
  const rep = h('textarea', { rows: 5, value: s.replaceString, placeholder: 'Replacement. $1 is the first group, {{match}} the whole match', spellcheck: false });
  const trim = h('textarea', { rows: 2, value: (s.trimStrings || []).join('\n') });
  const places = [[1, 'Your messages'], [2, 'Replies']].map(([v, l]) => ({ v, t: h('input', { type: 'checkbox', checked: s.placement?.includes(v) }), l }));
  const mode = h('select', [['display', 'Only how it looks'], ['prompt', 'Only what the model sees'], ['both', 'Looks and prompt, not the saved text'], ['edit', 'Changes the saved message']].map(([v, l]) =>
    h('option', { value: v, selected: v === (s.markdownOnly && s.promptOnly ? 'both' : s.markdownOnly ? 'display' : s.promptOnly ? 'prompt' : 'edit') }, l)));
  const min = h('input', { type: 'number', value: s.minDepth ?? '' }), max = h('input', { type: 'number', value: s.maxDepth ?? '' });
  const sample = h('textarea', { rows: 4, value: S.msgs.filter((m) => m.role === 'assistant').at(-1)?.content || 'She smiled. "Hello there."' });
  const out = h('div.test-box'), info = h('p.small');
  const read = () => ({ ...s, scriptName: name.value.trim() || 'Unnamed', findRegex: find.value, replaceString: rep.value, trimStrings: trim.value.split('\n').filter(Boolean),
    placement: [...(s.placement || []).filter((v) => v > 2), ...places.filter((p) => p.t.checked).map((p) => p.v)],
    markdownOnly: ['display', 'both'].includes(mode.value), promptOnly: ['prompt', 'both'].includes(mode.value),
    minDepth: min.value === '' ? null : +min.value, maxDepth: max.value === '' ? null : +max.value });
  const run = () => {
    if (!find.value.trim()) { info.textContent = 'Write a pattern to see what it matches.'; out.textContent = sample.value; return; }
    const re = regexFromString(find.value);
    info.classList.toggle('error-text', !re);
    if (!re) { info.textContent = 'This pattern is not valid.'; out.textContent = ''; return; }
    let n = 0;
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    for (const _ of sample.value.matchAll(g)) if (++n >= 999) break;
    info.textContent = n ? `${n} match${n > 1 ? 'es' : ''}${re.flags.includes('g') ? '' : n > 1 ? ', only the first is replaced (add the g flag for all)' : ''}` : 'No match in this text.';
    out.textContent = runRegexScript({ ...read(), disabled: false }, sample.value, ui.macro);
  };
  for (const x of [find, rep, trim, sample]) x.addEventListener('input', run);
  const close = ui.sheet(h('h3', script ? 'Edit script' : 'New regex script'),
    h('label.field', h('span', 'Name'), name), h('label.field', h('span', 'Find'), find), h('label.field', h('span', 'Replace with'), rep),
    h('div.row', places.map((p) => h('label.check', p.t, ' ', p.l))), h('label.field', h('span', 'What it changes'), mode),
    h('h3', 'Try it'), sample, info, out,
    h('details', h('summary', 'More'), h('div.form-inline', h('label.field', h('span', 'Remove from the match (one per line)'), trim), h('div.grid2', h('label.field', h('span', 'Min depth'), min), h('label.field', h('span', 'Max depth'), max)))),
    h('div.row', h('button.primary', { onclick: async () => {
      if (!regexFromString(find.value) || !find.value.trim()) { ui.toast('The pattern is not valid yet'); return; }
      Object.assign(s, read()); if (!script) all.push(s);
      await save(); close(); done();
    } }, 'Save'), h('button', { onclick: () => close() }, 'Cancel'),
    script && h('button', { onclick: async (e) => { if (!ui.confirmInline(e.currentTarget)) return; all.splice(all.indexOf(script), 1); await save(); close(); done(); } }, 'Delete')));
  tall(); run();
}
