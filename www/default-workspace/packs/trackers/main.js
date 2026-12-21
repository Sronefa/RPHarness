// Trackers: see core.js for the format and the logic. This file updates, shows and edits them.
import * as core from './core.js';

const DIR = 'trackers';

export default async function (api) {
  const { h, settings, state: S } = api;
  let all = [];
  const problems = {}; // tracker id -> last error
  const macro = (x) => api.macro(x);

  async function load() {
    all = [];
    for (const e of await api.fs.list(DIR)) {
      if (e.dir || !e.name.endsWith('.json')) continue;
      try { all.push(core.normalize({ ...JSON.parse(await api.fs.read(`${DIR}/${e.name}`)), id: e.name.slice(0, -5) })); } catch (err) { api.error(`${DIR}/${e.name}`, err); }
    }
    return all;
  }
  await load();
  const save = async (t, source = 'user') => { const { id, ...rest } = t; await api.writeTracked(`${DIR}/${id}.json`, JSON.stringify({ id, ...rest }, null, 2), source); await load(); };
  const active = () => (S.charId ? all.filter((t) => t.enabled && (!t.characters?.length || t.characters.includes(S.charId) || t.characters.includes(S.speaker))) : []);
  const msgs = () => api.chat.messages();
  // Descriptions may use {{user}} and {{char}}.
  const live = (t) => ({ ...t, prompt: macro(t.prompt || ''), fields: Object.fromEntries(Object.entries(t.fields).map(([k, f]) => [k, { ...f, description: f.description && macro(f.description) }])) });

  // ---------- updating ----------

  const who = (m) => m.name || (m.role === 'user' ? macro('{{user}}') : macro('{{char}}'));
  /** Asks the utility model for the changes shown by the messages up to i. Saves nothing. */
  async function ask(t, i) {
    const list = msgs();
    const before = core.stateAt(t, list, i - 1, macro);
    const recent = list.slice(0, i + 1).filter((m) => !m.hidden).slice(-Math.max(1, Number(settings.messages) || 4)).map((m) => `${who(m)}: ${m.content.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').slice(0, 6000)}`).join('\n\n');
    const raw = await api.llm.complete({ messages: core.updateRequest(live(t), before, recent), params: { max_tokens: 1200, temperature: 0.2 } });
    const changes = core.readJSON(raw);
    return { before, raw, changes, after: changes ? core.merge(t, before, changes[t.id] && typeof changes[t.id] === 'object' && !t.fields[t.id] ? changes[t.id] : changes) : null };
  }
  const updating = new Set();
  async function update(t, m) {
    updating.add(t.id); draw();
    const text = m.content;
    try {
      const r = await ask(t, msgs().indexOf(m));
      if (!r.after) throw new Error('The model did not answer with JSON. Try another model for the Utility job.');
      if (m.content !== text || !msgs().includes(m)) return; // swiped, edited or deleted meanwhile
      core.setState(m, t.id, r.after);
      delete problems[t.id];
      await api.chat.save();
    } catch (e) { problems[t.id] = e.message; api.log(t.id, e.message); } finally { updating.delete(t.id); draw(); }
  }

  api.on('afterReply', async (m) => {
    // Inline: take the hidden block out of the reply.
    const list = active(), inline = list.filter((t) => t.update === 'inline');
    const found = m.content.match(core.INLINE);
    if (found && inline.length) {
      const j = core.readJSON(found[1]) || {};
      m.content = m.content.replace(core.INLINE, '\n').trimEnd();
      if (m.swipes) m.swipes[m.swipe ?? 0] = m.content;
      const i = msgs().indexOf(m);
      for (const t of inline) core.setState(m, t.id, core.merge(t, core.stateAt(t, msgs(), i, macro), j[t.id] || (inline.length === 1 ? j : null)));
      await api.chat.save();
      api.chat.redraw({ keepScroll: true });
    }
    const n = msgs().filter((x) => x.role === 'assistant').length;
    const due = list.filter((t) => t.update === 'separate' && n % Math.max(1, t.every || 1) === 0);
    setTimeout(() => Promise.all(due.map((t) => update(t, m))), 50); // the next message never waits for this
    draw();
  });
  api.on('messageHtml', (html) => (/&lt;tracker&gt;|<tracker>/i.test(html) ? html.replace(/(&lt;|<)tracker(&gt;|>)[\s\S]*$/i, '') : html));

  api.on('context', (c) => {
    const list = active();
    for (const t of list) if (t.inject) c.inject.push({ label: `Tracker: ${t.name}`, content: core.asText(t, core.stateAt(t, c.messages, undefined, macro)), depth: Number(t.inject.depth ?? 1), role: t.inject.role || 'system' });
    const inline = list.filter((t) => t.update === 'inline');
    if (inline.length) c.inject.push({ label: 'Tracker instructions', content: core.inlinePrompt(inline.map(live)), depth: 0, order: 500 });
    return c;
  });

  const toolList = () => active().filter((t) => t.update === 'tool');
  api.addTool({
    name: 'update_tracker', when: () => toolList().length > 0,
    description: () => `Record what changed in the story. Call it in the same turn as your reply whenever a value changes. Trackers:\n${toolList().map((t) => `"${t.id}" (${t.name}):\n${core.describe(live(t))}${t.prompt ? `\n${macro(t.prompt)}` : ''}`).join('\n')}`,
    parameters: () => ({ type: 'object', properties: { tracker: { type: 'string', enum: toolList().map((t) => t.id) }, changes: { type: 'object', description: 'Only the changed fields' } }, required: ['tracker', 'changes'] }),
    run: ({ tracker, changes }, { message }) => {
      const t = toolList().find((x) => x.id === tracker);
      if (!t) return `There is no tracker "${tracker}".`;
      const list = msgs(), i = list.indexOf(message);
      core.setState(message, t.id, core.merge(t, core.stateAt(t, list, i < 0 ? undefined : i, macro), typeof changes === 'string' ? core.readJSON(changes) : changes));
      return `Saved. ${core.asText(t, core.stateAt(t, [message], 0, macro))}`;
    },
  });

  // ---------- showing ----------

  function view(t, i) {
    const list = msgs();
    const box = h('div.tracker', { 'data-tracker': t.id });
    const body = h('div');
    try { api.html(body, macro(core.render(t, core.stateAt(t, list, i, macro)))); } catch (e) { body.textContent = `This tracker cannot be shown: ${e.message}`; }
    body.addEventListener('click', (e) => { const el = e.composedPath().find((x) => x.dataset?.field); if (el) { e.stopPropagation(); editValue(t, el.dataset.field, i); } });
    box.append(h('details', { open: !settings.small }, h('summary.small.muted', t.name, updating.has(t.id) ? ' · updating…' : problems[t.id] && i === list.length - 1 ? ' · ⚠ not updated' : ''), body));
    return box;
  }
  api.on('message', (el, m, i) => {
    if (m.role === 'user') return;
    const last = msgs().findLastIndex((x) => x.role === 'assistant') === i;
    for (const t of active()) if ((t.show === 'last' && last) || (t.show === 'all' && (m.extra?.trackers?.[t.id] || last))) el.querySelector('.msg-tools')?.before(view(t, i));
  });
  /** Redraws what is on screen, without touching the messages themselves. */
  function draw() {
    const screen = document.querySelector('.screen.rp');
    if (!screen) return;
    screen.querySelectorAll('.tracker-panel').forEach((x) => x.remove());
    const panel = active().filter((t) => t.show === 'panel');
    if (panel.length) screen.querySelector('.messages')?.before(h('div.tracker-panel', panel.map((t) => view(t, msgs().length - 1))));
    screen.querySelectorAll('.msg .tracker').forEach((x) => { const t = all.find((y) => y.id === x.dataset.tracker); const i = Number(x.closest('.msg').dataset.i); if (t && msgs()[i]) x.replaceWith(view(t, i)); });
  }
  api.on('screen', (name) => { if (name === 'chat') draw(); });
  for (const e of ['swipe', 'messageDelete', 'messageEdit', 'chatOpen']) api.on(e, () => setTimeout(draw, 0));

  /** Tap a value to correct it, from that message on. */
  function editValue(t, k, i) {
    const f = t.fields[k], list = msgs();
    const values = core.stateAt(t, list, i, macro), v = values[k];
    const inp = f.type === 'choice' ? h('select', f.options.map((o) => h('option', { value: o, selected: o === v }, o)))
      : f.type === 'boolean' ? api.ui.toggle(!!v, () => {})
        : f.type === 'number' ? h('input', { type: 'number', value: v, min: f.min, max: f.max })
          : h('textarea', { rows: f.type === 'text' ? 2 : 5, value: f.type === 'list' ? v.join('\n') : f.type === 'map' ? Object.entries(v).map(([a, b]) => `${a}: ${b}`).join('\n') : v });
    const read = () => (f.type === 'boolean' ? inp.checked : f.type === 'number' ? Number(inp.value) : f.type === 'list' ? inp.value.split('\n').map((x) => x.trim()).filter(Boolean)
      : f.type === 'map' ? Object.fromEntries(inp.value.split('\n').filter((x) => x.includes(':')).map((x) => [x.slice(0, x.indexOf(':')).trim(), x.slice(x.indexOf(':') + 1).trim()])) : inp.value);
    const close = api.ui.sheet(h('h3', `${t.name}: ${f.label || k}`), inp, ['list', 'map'].includes(f.type) && h('p.muted.small', f.type === 'map' ? 'One per line, as name: value' : 'One per line'),
      h('div.row', h('button.primary', { onclick: async () => {
        const x = read(); close();
        core.setState(list[i], t.id, { ...values, [k]: f.type === 'map' ? x : core.coerce(f, x, v) });
        await api.chat.save(); draw();
      } }, 'Save'), h('button', { onclick: () => close() }, 'Cancel')));
  }

  // ---------- the screen ----------

  const askFor = 'Make me a tracker for my roleplay that keeps track of ';
  api.addScreen('trackers', () => {
    const last = msgs().length - 1;
    return h('div.screen', api.ui.header('Trackers', api.ui.back(), api.ui.iconBtn('⚙', 'Settings', () => api.go('packs'))),
      h('p.muted.pad.small', 'A tracker holds values of the story and updates them as you play. Tap a value in the chat to correct it.'),
      h('div.list', all.map((t) => h(`div.row-item${t.enabled ? '' : '.off'}`, { onclick: () => editSheet(t) },
        api.ui.toggle(t.enabled, async (v) => { await save({ ...t, enabled: v }); api.rerender(); }),
        h('div.item-info', h('strong', t.name), h('span.muted.small', problems[t.id] ? `⚠ ${problems[t.id]}` : `${Object.keys(t.fields).length} values · ${core.UPDATE[t.update]}`)),
        S.card && t.enabled && t.update !== 'manual' && last >= 0 && api.ui.iconBtn('↻', 'Update now', async (e) => { e.stopPropagation(); api.toast(`Updating ${t.name}…`); await update(t, msgs()[last]); api.toast(problems[t.id] || `${t.name} is up to date`); api.rerender(); }))),
      !all.length && h('p.muted.pad', 'No trackers yet. Start from one of these, or describe your own to the builder.')),
      h('div.form', h('h3', 'Add'), h('div.row', core.READY.map((r) => h('button', { onclick: async () => {
        const id = all.some((t) => t.id === r.id) ? `${r.id}-${all.length + 1}` : r.id;
        await save({ ...core.normalize(r), id }); api.toast(`${r.name} added`); api.rerender();
      } }, r.name)), h('button', { onclick: () => editSheet(core.normalize({ id: '', name: '', fields: {} })) }, 'Empty')),
      h('button.primary', { onclick: () => api.askBuilder(askFor) }, '🛠 Ask the builder for one')));
  }, { title: 'Trackers' });
  api.addMenuItem('Trackers', () => api.go('trackers'));

  function editSheet(t) {
    const isNew = !t.id;
    const name = h('input', { value: t.name }), fields = h('textarea', { rows: 7, spellcheck: false, value: core.fieldsToText(t), placeholder: 'Health | number 0-100 | 100 | drops when hurt' });
    const pick = (map, v) => h('select', Object.entries(map).map(([k, l]) => h('option', { value: k, selected: k === v }, l)));
    const upd = pick(core.UPDATE, t.update), shown = pick(core.SHOW, t.show);
    const prompt = h('textarea', { rows: 3, value: t.prompt, placeholder: 'e.g. Trust changes slowly.' }), html = h('textarea', { rows: 6, spellcheck: false, value: t.html, placeholder: 'Empty: a simple look' });
    const every = h('input', { type: 'number', min: 1, value: t.every }), depth = h('input', { type: 'number', min: 0, value: t.inject ? t.inject.depth ?? 1 : 1 });
    const inj = api.ui.toggle(!!t.inject, () => {}), only = api.ui.toggle(!!(S.charId && t.characters?.includes(S.charId)), () => {});
    const preview = h('div'), warn = h('p.small.error-text');
    const read = () => core.normalize({ ...t, id: t.id || slug(name.value), name: name.value.trim(), fields: core.textToFields(fields.value), update: upd.value, show: shown.value, prompt: prompt.value.trim(), html: html.value.trim(), every: Number(every.value) || 1,
      inject: inj.checked ? { ...(t.inject || {}), depth: Number(depth.value) || 0 } : null, characters: S.charId ? [...(t.characters || []).filter((c) => c !== S.charId), ...(only.checked ? [S.charId] : [])] : t.characters });
    const slug = (x) => { const base = x.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'tracker'; let id = base; for (let n = 2; all.some((y) => y.id === id); n++) id = `${base}-${n}`; return id; };
    const show = () => { const x = read(); warn.textContent = fields.value.trim() ? core.check(x).filter((p) => !/name is missing/.test(p)).join('. ') : ''; try { api.html(preview, macro(core.render(x, core.stateAt(x, msgs(), undefined, macro)))); } catch (e) { warn.textContent = e.message; } };
    for (const x of [fields, html]) x.addEventListener('input', show);
    const close = api.ui.sheet(h('h3', isNew ? 'New tracker' : t.name), h('label.field', h('span', 'Name'), name),
      h('label.field', h('span', 'Values, one per line: name | type | start value | what it means'), fields), h('p.muted.small', 'Types: text, number 0-100, yes/no, choice a, b, c, list, map (name: value)'), preview, warn,
      h('label.field', h('span', 'Who keeps it up to date'), upd), h('label.field', h('span', 'Shown'), shown), h('label.field', h('span', 'Extra rules for updates'), prompt),
      h('label.field.row-switch', h('span', 'The roleplay model sees the values'), inj), S.charId && h('label.field.row-switch', h('span', `Only with ${S.group?.name || S.card?.data.name}`), only),
      h('details', h('summary', 'Look and timing'), h('div.form-inline', h('label.field', h('span', 'HTML template'), html, h('span.muted.small', '{{field}}, {{percent field}}, {{#each list}}{{this}}{{/each}}, {{#if field}}…{{/if}} and a <style> block')),
        h('div.grid2', h('label.field', h('span', 'Update every … replies'), every), h('label.field', h('span', 'Messages from the end'), depth)))),
      h('div.row', h('button.primary', { onclick: async () => { const x = read(), p = core.check(x); if (p.length) { warn.textContent = p.join('. '); api.toast(p[0]); return; } close(); await save(x); api.rerender(); } }, 'Save'), h('button', { onclick: () => close() }, 'Cancel'),
        !isNew && h('button', { onclick: () => { close(); api.askBuilder(`Change my tracker "${t.id}" (${t.name}): `); } }, '🛠'),
        !isNew && h('button', { onclick: async (e) => { if (!api.ui.confirmInline(e.currentTarget)) return; close(); await api.fs.remove(`${DIR}/${t.id}.json`); await load(); api.rerender(); } }, 'Delete')));
    show();
  }

  // ---------- for the builder ----------

  api.addBuilderTool({ name: 'tracker_list', description: 'The user\'s trackers with their definition, whether they are on, the values in the open chat and the last update problem.', parameters: { type: 'object', properties: {} },
    run: async () => { await load(); return all.length ? JSON.stringify(all.map((t) => ({ ...t, active: active().includes(t), valuesNow: S.card ? core.stateAt(t, msgs(), undefined, macro) : undefined, lastProblem: problems[t.id] })), null, 1) : 'There are no trackers yet.'; } });
  api.addBuilderTool({ name: 'tracker_save', description: 'Create a tracker or change parts of one (what you leave out stays). Works at once, without a reload. Load the making-trackers skill first for the format.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, tracker: { type: 'object', description: 'name, enabled, characters, fields, prompt, html, update, every, show, inject' } }, required: ['id', 'tracker'] },
    run: async ({ id, tracker }) => {
      await load();
      const old = all.find((t) => t.id === id);
      const t = core.normalize({ ...(old || {}), ...tracker, id });
      const bad = core.check(t);
      if (bad.length) return `Error: not saved. ${bad.join('; ')}`;
      await save(t, 'builder'); draw();
      return `${old ? 'Changed' : 'Created'} trackers/${id}.json. It shows: ${core.SHOW[t.show]}. Check it with tracker_test.`;
    } });
  api.addBuilderTool({ name: 'tracker_test', description: 'Try a tracker on the open chat: runs one update with the utility model and shows its raw answer, the values before and after, the text the roleplay model gets and the final HTML. Saves nothing unless save is true.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, message: { type: 'integer', description: 'Message index; default the last one' }, save: { type: 'boolean' } }, required: ['id'] },
    run: async ({ id, message, save: keep }) => {
      await load();
      const t = all.find((x) => x.id === id);
      if (!t) return `Error: there is no tracker "${id}".`;
      if (!msgs().length) return 'Error: open a chat with some messages first.';
      const i = Math.min(message ?? msgs().length - 1, msgs().length - 1);
      const r = await ask(t, i);
      if (keep && r.after) { core.setState(msgs()[i], id, r.after); await api.chat.save(); draw(); }
      return [`Raw answer:\n${r.raw.slice(0, 3000)}`, r.after ? `Before: ${JSON.stringify(r.before)}\nAfter: ${JSON.stringify(r.after)}` : 'Problem: no JSON object in the answer.', `In the prompt:\n${core.asText(t, r.after || r.before)}`, `HTML:\n${core.render(t, r.after || r.before).slice(0, 4000)}`, core.check(t).join('; ')].filter(Boolean).join('\n\n');
    } });
}
