// Memory: see core.js for how it works. This file talks to the models and draws the screen.
import * as core from './core.js';

const BATCH = 6;

export default async function (api) {
  const { h, settings, state: S } = api;
  const cfg = () => ({ ...settings, keep: Math.max(2, Number(settings.keep) || 40), budget: Number(settings.budget) || 0, recentScenes: Number(settings.recentScenes) || 0 });
  const names = () => ({ user: api.macro('{{user}}'), char: api.macro('{{char}}') });
  const where = () => `${S.charId}/${S.chatId}`;
  let working = '';
  let problem = '';
  const redrawScreen = () => { if (document.querySelector('.memory-screen')) api.rerender(); };

  // ---------- summaries ----------

  /** Summarises older messages, a few at a time. all: until none is left. */
  async function summarise({ all = false, only } = {}) {
    if (working) return;
    const at = where();
    working = 'Summarising…'; problem = '';
    try {
      for (let round = 0; all || round < 4; round++) {
        const msgs = api.chat.messages();
        const todo = only ? (round ? [] : only) : core.pending(msgs, cfg().keep);
        if (!todo.length || (!all && !only && todo.length < 4)) break;
        // Very short messages are their own summary.
        const idx = [];
        for (const i of todo) {
          const t = core.plain(msgs[i].content).replace(/\n/g, ' ');
          if (t.length < 160) core.setMem(msgs[i], { sum: `${msgs[i].name || (msgs[i].role === 'user' ? names().user : names().char)}: ${t}`, hash: core.hash(msgs[i].content) });
          else if (idx.push(i) >= BATCH) break;
        }
        if (idx.length) {
          working = all ? `Summarising… ${todo.length} left` : 'Summarising…'; redrawScreen();
          const were = idx.map((i) => ({ i, m: msgs[i], hash: core.hash(msgs[i].content) }));
          const out = core.readSummaries(await api.llm.complete({ messages: core.summaryRequest(msgs, idx, names(), settings.style), params: { max_tokens: 1500 } }), idx);
          if (where() !== at) return; // another chat was opened meanwhile
          let got = 0;
          for (const w of were) if (out.has(w.i) && core.hash(w.m.content) === w.hash) { core.setMem(w.m, { sum: out.get(w.i), hash: w.hash }); got++; }
          if (!got) throw new Error('The utility model did not answer in the expected form. Try another model for this job.');
        }
        await api.chat.save();
      }
      if (settings.show) api.chat.redraw({ keepScroll: true });
    } catch (e) { problem = e.message; api.log('summaries', e.message); if (all || only) api.toast(`Memory: ${e.message}`, 6000); }
    finally { working = ''; redrawScreen(); }
  }

  // ---------- scenes ----------

  const sceneRange = (to) => {
    const msgs = api.chat.messages();
    const from = (core.scenes(msgs).filter((x) => x.to < to).at(-1)?.to ?? -1) + 1;
    return { msgs, from, to };
  };
  async function writeScene(to) {
    const { msgs, from } = sceneRange(to);
    return core.readScene(await api.llm.complete({ messages: core.sceneRequest(msgs, from, to, names(), settings.style), params: { max_tokens: 2000 } }));
  }
  async function saveSceneSheet(to = api.chat.messages().length - 1) {
    const { msgs, from } = sceneRange(to);
    if (to - from < 1) { api.toast('Nothing new since the last saved scene.'); return; }
    const at = where();
    api.toast('Writing the memory of this scene…', 4000);
    let scene;
    try { scene = await writeScene(to); } catch (e) { api.toast(`Memory: ${e.message}`, 6000); return; }
    if (where() !== at || !msgs[to]) return;
    editScene(scene, `Messages ${from} to ${to}. Once they are older than the ${cfg().keep} newest, this text takes their place in the prompt.`, async (x) => { core.setMem(msgs[to], { scene: x }); await api.chat.save(); api.chat.redraw({ keepScroll: true }); redrawScreen(); api.toast('Scene saved'); });
  }
  function editScene(x, info, save, remove) {
    const title = h('input', { value: x.title }), keys = h('input', { value: (x.keys || []).join(', ') }), text = h('textarea', { rows: 9, value: x.text });
    const always = api.ui.toggle(!!x.always, () => {});
    const close = api.ui.sheet(h('h3', 'Scene memory'), info && h('p.muted.small', info),
      h('label.field', h('span', 'Title'), title), h('label.field', h('span', 'Keywords that bring it back'), keys), h('label.field', h('span', 'Memory'), text),
      h('label.field.row-switch', h('span', 'Always in the prompt'), always),
      h('div.row', h('button.primary', { onclick: async () => { close(); await save({ title: title.value.trim() || 'Scene', keys: keys.value.split(',').map((k) => k.trim()).filter(Boolean), text: text.value.trim(), ...(always.checked ? { always: true } : {}) }); } }, 'Save'),
        h('button', { onclick: () => close() }, 'Cancel'),
        remove && h('button', { onclick: async (e) => { if (!api.ui.confirmInline(e.currentTarget)) return; close(); await remove(); } }, 'Delete')));
  }

  // ---------- recall ----------

  let index = null; // { charId, file, model, v: { chunkHash: vector text }, live: Map(hash → Float32Array) }
  const modelName = () => settings.embedModel || api.media.service('embed')?.model || '';
  async function loadIndex() {
    const file = `vectors/${String(S.charId).replace(/[^\w.-]/g, '_')}.json`;
    if (index?.file === file && index.model === modelName()) return index;
    const j = await api.data.readJSON(file, {});
    index = { file, model: modelName(), v: j.model === modelName() ? j.v || {} : {}, live: new Map() };
    return index;
  }
  const vec = (ix, k) => { if (!ix.live.has(k)) ix.live.set(k, core.unpack(ix.v[k])); return ix.live.get(k); };
  let indexing = false;
  async function indexOld() {
    if (!settings.recall || indexing || !modelName()) return;
    indexing = true;
    try {
      const ix = await loadIndex();
      const msgs = api.chat.messages();
      const todo = new Map();
      for (const m of msgs.slice(0, core.cutoff(msgs, cfg().keep))) for (const c of core.chunks(m.content)) { const k = core.hash(c); if (!ix.v[k]) todo.set(k, c); }
      const some = [...todo].slice(0, 256);
      if (!some.length) return;
      const out = await api.media.embed(some.map(([, c]) => c), { model: settings.embedModel || undefined });
      some.forEach(([k], i) => { if (out[i]) ix.v[k] = core.pack(out[i]); });
      const all = Object.entries(ix.v);
      if (all.length > 8000) ix.v = Object.fromEntries(all.slice(-7000)); // keeps the file small enough for a phone
      await api.data.writeJSON(ix.file, { model: ix.model, v: ix.v });
      if (todo.size > some.length) setTimeout(indexOld, 1000);
    } catch (e) { problem ||= `Recall: ${e.message}`; api.log('recall', e.message); } finally { indexing = false; }
  }
  let lastQuery = { text: '', v: null };
  /** Old passages closest to what is happening now. */
  async function recall(msgs, hidden) {
    if (!settings.recall || !hidden.length || !modelName()) return [];
    const ix = await loadIndex();
    const pool = new Map();
    for (const i of hidden) for (const c of core.chunks(msgs[i].content)) { const k = core.hash(c); if (ix.v[k]) pool.set(k, { c, i }); }
    if (!pool.size) return [];
    const text = msgs.filter((m) => !m.hidden && m.role !== 'system').slice(-2).map((m) => core.plain(m.content).slice(-1500)).join('\n');
    if (lastQuery.text !== text) lastQuery = { text, v: core.unpack(core.pack((await api.media.embed([text], { model: settings.embedModel || undefined, timeoutMs: 6000 }))[0])) };
    return [...pool].map(([k, x]) => ({ ...x, score: core.dot(vec(ix, k), lastQuery.v) }))
      .filter((x) => x.score >= Number(settings.recallMin)).sort((a, b) => b.score - a.score).slice(0, Number(settings.recallCount) || 0).sort((a, b) => a.i - b.i)
      .map((x) => `${msgs[x.i].name || (msgs[x.i].role === 'user' ? names().user : names().char)}: "${x.c.replace(/\n/g, ' ')}"`);
  }

  api.on('context', async (c) => {
    const s = cfg();
    let r = core.build(c.messages, s);
    const old = s.auto ? [...r.hide] : c.messages.map((m, i) => i).filter((i) => i < core.cutoff(c.messages, s.keep) && !c.messages[i].hidden);
    const found = await recall(c.messages, old.sort((a, b) => a - b)).catch((e) => { api.log('recall', e.message); return []; });
    if (found.length) r = core.build(c.messages, s, found);
    for (const i of r.hide) c.messages[i].hidden = true;
    if (r.text) c.inject.push({ label: 'Memory', content: r.text });
    if (r.book) c.books.push(r.book);
    return c;
  });

  const tidy = async () => {
    if (settings.auto) await summarise();
    const every = Number(settings.autoScene) || 0;
    const msgs = api.chat.messages();
    const to = core.cutoff(msgs, cfg().keep) - 1;
    if (every >= 5 && !working && to - (core.scenes(msgs).at(-1)?.to ?? -1) >= every) {
      const at = where(), m = msgs[to];
      working = 'Saving a scene…';
      try { const x = await writeScene(to); if (where() === at && msgs.includes(m)) { core.setMem(m, { scene: x }); await api.chat.save(); } }
      catch (e) { problem = e.message; } finally { working = ''; }
    }
    await indexOld();
  };
  api.on('afterReply', () => { setTimeout(tidy, 50); }); // the next message never waits for this

  // ---------- in the chat ----------

  api.addComposerItem({ label: '🧠 Save this scene as a memory', run: () => saveSceneSheet() });
  api.addMessageAction({ menu: true, icon: '🧠', title: (m) => (core.mem(m).long ? 'No longer an important fact' : 'Always remember this'), show: (m) => m.role !== 'system',
    run: async (m, i) => {
      if (core.mem(m).long) { core.setMem(m, { long: false }); await api.chat.save(); api.chat.redraw({ keepScroll: true }); return; }
      core.setMem(m, { long: true });
      if (!core.summary(m)) await summarise({ only: [i] });
      await api.chat.save(); api.chat.redraw({ keepScroll: true });
      api.toast(core.summary(m) ? `Remembered: ${core.summary(m)}` : 'Marked. It will be summarised later.');
    } });
  api.on('message', (el, m) => {
    const x = core.mem(m);
    if (x.scene) el.append(h('div.muted.small.memory-line', `🧠 Scene saved: ${x.scene.title}`));
    else if (x.long || (settings.show && core.summary(m))) el.append(h('div.muted.small.memory-line', `${x.long ? '🧠 ' : ''}${core.summary(m) || 'Marked to remember'}`));
  });
  const addFact = async (text) => {
    const m = api.chat.messages().at(-1);
    if (!m) throw new Error('The chat is empty');
    core.setMem(m, { facts: [...(core.mem(m).facts || []), text] });
    await api.chat.save();
  };
  api.addCommand('remember', { help: '<fact> keep something in the prompt for the rest of this chat', run: async (t) => { if (!t.trim()) throw new Error('write the fact after /remember'); await addFact(t.trim()); return 'Remembered'; } });
  if (settings.tool) api.addTool({ name: 'remember_fact', description: 'Save one lasting fact about the story (a promise, a name, a secret, a change) that must not be forgotten. Use rarely.', parameters: { type: 'object', properties: { fact: { type: 'string' } }, required: ['fact'] },
    run: async ({ fact }, { message }) => { core.setMem(message, { facts: [...(core.mem(message).facts || []), String(fact)] }); return 'Saved.'; } });

  // ---------- the screen ----------

  let limit = 40;
  api.addScreen('memory', () => {
    const head = api.ui.header('Memory', api.ui.back(), api.ui.iconBtn('⚙', 'Memory settings', () => api.go('packs')));
    if (!S.card) return h('div.screen.memory-screen', head, h('p.muted.pad', 'Open a chat first.'));
    const msgs = api.chat.messages(), s = cfg();
    const now = core.build(msgs, s);
    const wait = core.pending(msgs, s.keep).length;
    const prof = api.llm.profile('utility');
    const saved = async () => { await api.chat.save(); api.rerender(); };
    const editText = (title, text, save, remove) => {
      const ta = h('textarea', { rows: 5, value: text });
      const close = api.ui.sheet(h('h3', title), ta, h('div.row', h('button.primary', { onclick: async () => { close(); await save(ta.value.trim()); await saved(); } }, 'Save'), h('button', { onclick: () => close() }, 'Cancel'),
        remove && h('button', { onclick: async () => { close(); await remove(); await saved(); } }, 'Remove')));
    };
    const all = core.scenes(msgs).reverse();
    const facts = msgs.flatMap((m, i) => [...(core.mem(m).long ? [{ m, i, text: core.summary(m) || '(to be summarised)' }] : []), ...(core.mem(m).facts || []).map((text, n) => ({ m, i, n, text }))]);
    const sums = msgs.map((m, i) => ({ m, i, text: core.summary(m) })).filter((x) => x.text && !core.mem(x.m).long).reverse();
    return h('div.screen.memory-screen', head, h('div.form',
      h('p.small', working || (problem ? `Last problem: ${problem}` : `The ${s.keep} newest messages stay word for word. ${now.hide.size} older ones are replaced by about ${core.tokens(now.text)} tokens of memory.${wait ? ` ${wait} wait for a summary.` : ''}`)),
      h('p.muted.small', prof.problem ? `Summaries need a model: ${prof.problem}` : `Written by ${prof.model}${prof.model === api.llm.profile('roleplay').model ? '. A cheaper model for the Utility job saves money (Connections).' : ''}`),
      h('div.row', wait > 0 && !working && h('button', { onclick: () => { summarise({ all: true }); api.rerender(); } }, 'Summarise them now'), h('button', { onclick: () => saveSceneSheet() }, 'Save this scene')),
      now.text && h('details', h('summary', 'What the model sees'), h('pre.test-box', now.text)),
      h('h3', `Scenes (${all.length})`),
      all.length ? all.map((x) => h('div.row-item', { onclick: () => { const { from, to, ...scene } = x; editScene(scene, '', async (y) => { core.setMem(msgs[to], { scene: y }); await saved(); }, async () => { core.setMem(msgs[to], { scene: undefined }); await saved(); }); } },
        h('div.item-info', h('strong', x.title), h('span.muted.small', `#${x.from} to #${x.to} · ${(x.keys || []).join(', ')}`)))) : h('p.muted.small', 'When a scene ends, save it from the ＋ menu: a short text and keywords that bring it back.'),
      all.length > 0 && h('button', { onclick: async () => {
        const entries = {};
        all.reverse().forEach((x, n) => { entries[n] = { uid: n, comment: x.title, key: x.keys || [], content: x.text, order: 100, position: 1, constant: !!x.always }; });
        await api.store.importWorld(`Memories of ${names().char}`, { name: `Memories of ${names().char}`, entries });
        api.toast('Copied to a new lorebook, for use in other chats');
      } }, 'Copy scenes to a lorebook'),
      h('h3', `Facts always remembered (${facts.length})`),
      facts.length ? facts.map((x) => h('div.row-item', { onclick: () => editText('Fact', x.text,
        (t) => (x.n == null ? core.setMem(x.m, { sum: t, hash: core.hash(x.m.content) }) : core.setMem(x.m, { facts: core.mem(x.m).facts.map((f, n) => (n === x.n ? t : f)) })),
        () => (x.n == null ? core.setMem(x.m, { long: false }) : core.setMem(x.m, { facts: core.mem(x.m).facts.filter((_, n) => n !== x.n) }))) }, h('div.item-info', h('span.small', { style: { whiteSpace: 'normal' } }, x.text), h('span.muted.small', `#${x.i}`)))) : h('p.muted.small', 'Use ⋯ → Always remember this on a message, or type /remember and a fact.'),
      h('h3', `Summaries (${sums.length})`),
      sums.slice(0, limit).map((x) => h('div.row-item', { onclick: () => editText(`Summary of #${x.i}`, x.text, (t) => core.setMem(x.m, { sum: t, hash: core.hash(x.m.content) })) },
        h('div.item-info', h('span.small', { style: { whiteSpace: 'normal' } }, x.text), h('span.muted.small', `#${x.i}`)))),
      sums.length > limit && h('button', { onclick: () => { limit += 100; api.rerender(); } }, 'Show more')));
  }, { title: 'Memory' });
  api.addMenuItem('Memory', () => api.go('memory'));
}
