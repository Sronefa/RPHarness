// Connections screen, one-step setup, model picker, quick model swap and usage display.
// The logic (profiles, keys, errors, usage) lives in connections.js; this file is only UI.

import * as conn from './connections.js';
import { DEFAULT_PRESET } from './preset.js';

// ---------- one-step setup ----------

/**
 * "Paste your key or server address" box. onDone(connection) runs after a profile exists.
 * Used on the empty Connections screen, in the "Add connection" sheet and on the empty chat screen.
 */
export function setupBox(ui, { onDone, compact = false } = {}) {
  const { h, toast } = ui;
  const input = h('input', { placeholder: 'sk-… key, or http://192.168.1.20:5001', autocapitalize: 'off', autocomplete: 'off', spellcheck: false });
  const status = h('p.muted.small.setup-status');
  const btn = h('button.primary', 'Connect');
  const busy = (on, text = '') => { btn.disabled = on; btn.textContent = on ? 'Checking…' : 'Connect'; status.textContent = text; };

  const finish = async (c, balance) => {
    status.textContent = `Connected to ${c.name}${balance ? ` · balance ${balance.text}` : ''}. Now pick a model.`;
    const model = await modelPicker(ui, c.id, '', { title: `Pick a model (${c.name})` });
    const d = conn.data();
    let p;
    if (!d.profiles.length) p = await conn.firstProfile(c.id, model || '');
    else p = await conn.saveProfile({ name: c.name, connection: c.id, model: model || '' });
    toast(model ? `Ready: ${p.name} uses ${conn.shortModel(model)}` : `Connected. Pick a model for "${p.name}" in Connections.`, 5000);
    onDone?.(c, p);
  };

  const connect = async () => {
    busy(true, 'Working out which service this is and checking it…');
    try {
      const { connection, balance } = await conn.quickConnect(input.value);
      busy(false);
      await finish(connection, balance);
    } catch (e) { busy(false); status.textContent = e.message; status.classList.add('error-text'); }
  };
  btn.addEventListener('click', connect);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });

  // Manual route: any provider, any address.
  const kindSel = h('select', conn.PROVIDERS.map((p) => h('option', { value: p.kind }, p.name)));
  const base = h('input', { placeholder: 'API address', value: conn.PROVIDERS[0].apiBase, autocapitalize: 'off', inputMode: 'url' });
  const key = h('input', { type: 'password', placeholder: 'API key (empty for local servers)', autocomplete: 'off' });
  kindSel.addEventListener('change', () => { base.value = conn.provider(kindSel.value).apiBase; });
  const manual = h('details.manual',
    h('summary.small', 'Other services, or set the address yourself'),
    h('div.form-inline', kindSel, base, key,
      h('button', { onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true; status.textContent = 'Checking…'; status.classList.remove('error-text');
        const cand = { kind: kindSel.value, apiBase: base.value.trim(), key: key.value.trim() };
        const v = await conn.verify(cand);
        b.disabled = false;
        if (!v.ok) { status.textContent = conn.describeError(v.error, { connection: { name: conn.provider(cand.kind).name }, apiBase: cand.apiBase }); status.classList.add('error-text'); return; }
        await finish(await conn.addConnection(cand), v.balance);
      } }, 'Add')));

  const nano = conn.provider('nanogpt');
  return h(`div.setup-box${compact ? '.compact' : ''}`,
    !compact && h('h2', 'Connect a model'),
    h('p.muted.small', 'Paste an API key (NanoGPT, OpenRouter, OpenAI, DeepSeek, xAI, Groq, Gemini) or the address of a local server (KoboldCpp, llama.cpp, Ollama, LM Studio). The app works out which service it is, checks it and lists the models.'),
    h('div.row', input, btn),
    status,
    !compact && h('p.small', 'No key yet? ', h('a', { href: nano.keyUrl, target: '_blank', rel: 'noopener' }, 'Get a NanoGPT key'), ' (pay as you go, hundreds of models).'),
    manual);
}

export function setupSheet(ui, onDone) {
  let close = () => {};
  close = ui.sheet(h3(ui, 'Add a connection'), setupBox(ui, { compact: true, onDone: (...a) => { close(); onDone?.(...a); } }),
    ui.h('button', { onclick: () => close() }, 'Cancel'));
}
const h3 = (ui, t) => ui.h('h3', t);

// ---------- model picker ----------

const FILTERS = [
  ['favorites', '★ Favorites'], ['recent', 'Recent'], ['reasoning', '🧠 Reasoning'], ['vision', '👁 Images'],
  ['tools', '🔧 Tools'], ['cheap', 'Under $2 / 1M'], ['bigctx', '100k+ context'],
];

/** Opens a searchable model list. Resolves to the chosen model id, or null if closed. */
export function modelPicker(ui, connId, current = '', { title } = {}) {
  const { h } = ui;
  return new Promise((resolve) => {
    let done = false;
    const pick = (id) => { if (done) return; done = true; close(); resolve(id); };
    const on = new Set();
    let sort = 'name', all = null;
    const search = h('input', { type: 'search', placeholder: 'Search models', autocapitalize: 'off' });
    const chips = h('div.chips');
    const list = h('div.model-list', h('p.muted.pad', 'Loading models…'));
    const count = h('span.muted.small');
    const sortSel = h('select.small-select', ['name', 'price', 'context'].map((s) => h('option', { value: s }, `Sort: ${s}`)));
    sortSel.addEventListener('change', () => { sort = sortSel.value; draw(); });
    const typed = h('input', { placeholder: 'or type a model id', autocapitalize: 'off', value: current || '' });

    const drawChips = () => chips.replaceChildren(...FILTERS.map(([k, label]) => h(`button.chip${on.has(k) ? '.on' : ''}`, {
      onclick: () => { on.has(k) ? on.delete(k) : on.add(k); drawChips(); draw(); } }, label)));

    const row = (m) => {
      const fav = conn.isFavorite(connId, m.id);
      const star = h('button.icon.star', { title: 'Favorite', onclick: async (e) => {
        e.stopPropagation();
        star.textContent = (await conn.toggleFavorite(connId, m.id)) ? '★' : '☆';
      } }, fav ? '★' : '☆');
      const bits = [conn.fmtCtx(m.ctx) && `${conn.fmtCtx(m.ctx)} context`, conn.fmtPrice(m), m.reasoning && '🧠', m.vision && '👁', m.tools && '🔧'].filter(Boolean);
      return h(`div.model-row${m.id === current ? '.current' : ''}`, { onclick: () => pick(m.id), title: m.desc || m.id },
        star,
        h('div.item-info', h('strong', m.name), h('span.muted.small', m.id !== m.name ? m.id : ''), h('span.small', bits.join(' · '))));
    };

    const draw = () => {
      if (!all) return;
      const recent = new Set(conn.data().recent.filter((k) => k.startsWith(connId + ':')).map((k) => k.slice(connId.length + 1)));
      let out = conn.searchModels(all, { query: search.value, connId, sort,
        favorites: on.has('favorites'), reasoning: on.has('reasoning'), vision: on.has('vision'), tools: on.has('tools'),
        maxPrice: on.has('cheap') ? 2 : null, minContext: on.has('bigctx') ? 100000 : null });
      if (on.has('recent')) out = out.filter((m) => recent.has(m.id));
      count.textContent = `${out.length} of ${all.length}`;
      list.replaceChildren(...(out.length ? out.slice(0, 120).map(row) : [h('p.muted.pad', 'No model matches.')]),
        out.length > 120 ? h('p.muted.small.pad', `${out.length - 120} more: narrow the search.`) : '');
    };

    const load = async (refresh) => {
      list.replaceChildren(h('p.muted.pad', 'Loading models…'));
      try {
        all = await conn.models(connId, { refresh });
        // Favorites first when there are some, so the usual models are one tap away.
        if (!refresh && conn.data().favorites.some((k) => k.startsWith(connId + ':')) && !on.size) on.add('favorites');
        drawChips(); draw();
      } catch (e) {
        list.replaceChildren(h('p.error-text.pad', `Could not load the models: ${conn.describeError(e, { connection: conn.conn(connId), apiBase: conn.conn(connId)?.apiBase }) || e.message}`));
      }
    };
    search.addEventListener('input', () => { if (on.has('favorites') && search.value) { on.delete('favorites'); drawChips(); } draw(); });

    const close = ui.sheet(
      h('div.picker-head', h('h3', title || 'Pick a model'), count, h('button.icon', { title: 'Reload the list', onclick: () => load(true) }, '↻')),
      search, chips, sortSel, list,
      h('div.row', typed, h('button', { onclick: () => typed.value.trim() && pick(typed.value.trim()) }, 'Use')),
      h('button', { onclick: () => pick(null) }, 'Cancel'));
    // Closing the sheet by tapping outside also resolves.
    const sheetEl = document.body.lastElementChild;
    sheetEl?.addEventListener('click', (e) => { if (e.target === sheetEl && !done) { done = true; resolve(null); } });
    sheetEl?.classList.add('tall');
    drawChips();
    load(false);
  });
}

// ---------- profile editor ----------

export function profileEditor(ui, p, onSaved) {
  const { h, toast } = ui;
  const d = conn.data();
  const isNew = !p;
  p = p ? structuredClone(p) : { name: '', connection: d.connections[0]?.id, model: '' };
  const preset = ui.preset?.() || DEFAULT_PRESET;
  const presetName = preset.name || 'Default preset';

  const name = h('input', { value: p.name || '', placeholder: 'e.g. Creative, Cheap, Local' });
  const connSel = h('select', d.connections.map((c) => h('option', { value: c.id, selected: c.id === p.connection }, c.name)));
  const modelBtn = h('button.model-btn');
  const modelInfo = h('span.muted.small');
  const opts = h('div.form-inline');
  let model = p.model || '';

  const num = (label, key, placeholder, attrs = {}) => {
    const inp = h('input', { type: 'number', value: p[key] ?? '', placeholder, ...attrs });
    inp.addEventListener('change', () => { p[key] = inp.value === '' ? null : Number(inp.value); });
    return h('label.field', h('span', label), inp);
  };
  const sw = (label, key, help) => h('label.field.row-switch', h('span', label, help && h('span.muted.small.block', help)), ui.toggle(!!p[key], (v) => { p[key] = v; }));

  const drawOpts = async () => {
    const c = conn.conn(connSel.value);
    const prov = conn.provider(c?.kind);
    await conn.warm(connSel.value);
    const m = conn.modelInfo(connSel.value, model);
    modelBtn.textContent = model ? conn.shortModel(model) : 'Pick a model';
    modelInfo.textContent = m ? [conn.fmtCtx(m.ctx) && `${conn.fmtCtx(m.ctx)} context`, conn.fmtPrice(m), m.reasoning && 'reasoning', m.vision && 'images', m.tools && 'tools'].filter(Boolean).join(' · ') : model;
    const reasoning = h('select', Object.entries(conn.REASONING).map(([v, l]) => h('option', { value: v, selected: (p.reasoning || '') === v }, l)));
    reasoning.addEventListener('change', () => { p.reasoning = reasoning.value || null; });
    opts.replaceChildren(
      h('p.muted.small', `Empty fields use the preset (${presetName}). A value here wins over the preset.`),
      num('Temperature', 'temperature', `preset: ${preset.temperature ?? 1}`, { step: '0.05', min: '0', max: '2' }),
      num('Max reply tokens', 'maxTokens', `preset: ${preset.openai_max_tokens ?? 800}`, { step: '50', min: '1' }),
      num('Context size (tokens)', 'contextTokens', `preset: ${preset.openai_max_context ?? 16000}${m?.ctx ? ` · model max ${conn.fmtCtx(m.ctx)}` : ''}`, { step: '1000', min: '1000' }),
      prov.reasoning && h('label.field', h('span', 'Reasoning effort'), reasoning,
        m && !m.reasoning && h('span.muted.small', 'This model does not list reasoning support; the setting may be ignored or refused.')),
      prov.hideReasoning && sw('Hide the reasoning text', 'hideReasoning', 'The model still thinks; you just don\'t receive the thoughts.'),
      prov.webSearch && sw('Web search', 'webSearch', 'Lets the model look things up. Costs extra per reply.'),
    );
  };
  modelBtn.addEventListener('click', async () => {
    const id = await modelPicker(ui, connSel.value, model);
    if (id) { model = id; drawOpts(); }
  });
  connSel.addEventListener('change', () => { model = ''; drawOpts(); });

  const others = d.profiles.filter((x) => x.id !== p.id);
  const fb = h('select', h('option', { value: '' }, 'None'), others.map((x) => h('option', { value: x.id, selected: x.id === p.fallback }, `${x.name} (${conn.shortModel(x.model)})`)));
  const jobs = Object.entries(conn.JOBS).map(([job, label]) => {
    const t = h('input', { type: 'checkbox', checked: d.jobs[job] === p.id || (isNew && !d.profiles.length) });
    return { job, t, el: h('label.check', t, ' ', label) };
  });

  const save = async () => {
    try {
      const saved = await conn.saveProfile({ ...p, id: isNew ? undefined : p.id, name: name.value.trim() || conn.shortModel(model), connection: connSel.value, model,
        temperature: p.temperature ?? null, maxTokens: p.maxTokens ?? null, contextTokens: p.contextTokens ?? null,
        reasoning: p.reasoning || null, hideReasoning: p.hideReasoning || null, webSearch: p.webSearch || null, fallback: fb.value || null });
      for (const { job, t } of jobs) {
        if (t.checked && d.jobs[job] !== saved.id) await conn.assign({ job, profileId: saved.id });
      }
      close();
      toast(`Saved "${saved.name}"`);
      onSaved?.(saved);
    } catch (e) { toast(e.message, 6000); }
  };

  const close = ui.sheet(
    h('h3', isNew ? 'New profile' : `Edit "${p.name}"`),
    h('label.field', h('span', 'Name'), name),
    h('label.field', h('span', 'Connection'), connSel),
    h('label.field', h('span', 'Model'), modelBtn, modelInfo),
    opts,
    h('label.field', h('span', 'Backup profile'), fb, h('span.muted.small', 'Used once, automatically, when this one fails (rate limit, server down, model gone, no balance).')),
    h('div.field', h('span', 'Use this profile for'), jobs.map((j) => j.el)),
    h('div.row', h('button.primary', { onclick: save }, 'Save'), h('button', { onclick: () => close() }, 'Cancel')));
  document.body.lastElementChild?.classList.add('tall');
  drawOpts();
}

// ---------- the Connections screen ----------

export async function connectionsScreen(ui) {
  const { h, toast, header, back, iconBtn, confirmInline } = ui;
  const d = conn.data();
  const rerender = () => ui.render('connections');
  if (!d.connections.length) {
    return h('div.screen', header('Connections', back()),
      h('div.form', setupBox(ui, { onDone: rerender })));
  }

  // Which profile does each job.
  const jobRows = Object.entries(conn.JOBS).map(([job, label]) => {
    const sel = h('select', d.profiles.map((p) => h('option', { value: p.id, selected: conn.profileFor(job)?.id === p.id }, `${p.name} · ${conn.shortModel(p.model)}`)));
    sel.addEventListener('change', async () => { await conn.assign({ job, profileId: sel.value }); ui.onChange?.(); toast(`${label.split(' (')[0]} now uses ${conn.profile(sel.value).name}`); });
    return h('label.field', h('span', label), sel);
  });
  const S = ui.S;
  const src = S?.charId ? conn.roleplaySource({ charId: S.charId, chatId: S.chatId }) : 'default';
  const overrideNote = src !== 'default' && h('p.muted.small',
    `${src === 'chat' ? 'This chat' : S.card?.data?.name || 'This character'} uses its own profile: ${conn.profileFor('roleplay', { charId: S.charId, chatId: S.chatId })?.name}. Change it from the model button in the chat header.`);

  // Profiles.
  const profileCard = (p) => {
    const c = conn.conn(p.connection);
    const result = h('div.test-result');
    const jobsOf = Object.entries(d.jobs).filter(([, id]) => id === p.id).map(([j]) => conn.JOBS[j].split(' (')[0]);
    const extras = [p.temperature != null && `temp ${p.temperature}`, p.maxTokens != null && `reply ${p.maxTokens}`, p.contextTokens != null && `context ${conn.fmtCtx(p.contextTokens)}`,
      p.reasoning && `reasoning ${p.reasoning}`, p.webSearch && 'web search', p.hideReasoning && 'reasoning hidden', p.fallback && `backup: ${conn.profile(p.fallback)?.name}`].filter(Boolean);
    return h('div.conn-card',
      h('div.row',
        h('div.item-info', h('strong', p.name), h('span.small', `${conn.shortModel(p.model)} · ${c?.name || 'missing connection'}`),
          jobsOf.length > 0 && h('span.small.jobs', jobsOf.join(' · ')), extras.length > 0 && h('span.muted.small', extras.join(' · '))),
        iconBtn('▶', 'Test', async (e) => {
          const b = e.currentTarget; b.disabled = true;
          result.replaceChildren(h('span.muted.small', 'Testing…'));
          try {
            const steps = await conn.test(p.id);
            result.replaceChildren(...steps.map((s) => h(`div.small.${s.ok ? 'ok-text' : 'error-text'}`, `${s.ok ? '✓' : '✗'} ${s.step}${s.detail ? ': ' + s.detail : ''}`)));
          } catch (err) { result.replaceChildren(h('div.small.error-text', err.message)); }
          b.disabled = false;
        }),
        iconBtn('✎', 'Edit', () => profileEditor(ui, p, () => { ui.onChange?.(); rerender(); })),
        iconBtn('🗑', 'Delete', async (e) => {
          if (!confirmInline(e.currentTarget)) return;
          await conn.deleteProfile(p.id); ui.onChange?.(); rerender();
        })),
      result);
  };

  // Connections with key status and balance.
  const connRow = (c) => {
    const prov = conn.provider(c.kind);
    const bal = h('span.small.balance');
    if (prov.balance && conn.hasKey(c.id)) {
      conn.balance(c.id).then((b) => { if (b) bal.textContent = `Balance ${b.text}`; }).catch((e) => { bal.textContent = conn.explain(e, { connection: c })?.title || ''; bal.classList.add('error-text'); });
    }
    const keyIn = h('input', { type: 'password', placeholder: prov.needsKey ? 'Paste a new key' : 'Key (optional)', autocomplete: 'off' });
    const base = h('input', { value: c.apiBase, inputMode: 'url', autocapitalize: 'off' });
    const edit = h('details.conn-edit', h('summary.small', 'Change key or address'),
      h('div.form-inline', base, keyIn, h('button', { onclick: async () => {
        await conn.updateConnection(c.id, { apiBase: base.value, key: keyIn.value ? keyIn.value : undefined });
        toast('Saved'); ui.onChange?.(); rerender();
      } }, 'Save')));
    return h('div.conn-card',
      h('div.row',
        h('div.item-info', h('strong', c.name), h('span.muted.small', c.apiBase),
          h('span.small', prov.needsKey ? (conn.hasKey(c.id) ? 'Key saved ✓' : '⚠ No key') : 'No key needed', ' ', bal)),
        iconBtn('🗑', 'Delete connection and its profiles', async (e) => {
          if (!confirmInline(e.currentTarget)) return;
          const n = await conn.deleteConnection(c.id);
          toast(`Deleted ${c.name}${n ? ` and ${n} profile${n > 1 ? 's' : ''}` : ''}`); ui.onChange?.(); rerender();
        })),
      edit);
  };

  // Usage.
  const usage = h('div.usage-box', h('span.muted.small', 'Loading usage…'));
  conn.usageSummary().then((u) => {
    const line = (label, x) => h('div.row.status-line', h('span', label), h('span.small', `${conn.fmtCost(x.cost) || '$0'} · ${x.requests} replies · ${conn.fmtTokens(x.in)} in / ${conn.fmtTokens(x.out)} out`));
    const chat = S?.msgs && conn.chatUsage(S.msgs);
    usage.replaceChildren(line('Today', u.today), line('Last 7 days', u.week), line('This month', u.month),
      chat && line('This chat', { ...chat, requests: S.msgs.filter((m) => m.usage).length }),
      u.topModels.length ? h('p.muted.small', 'This month by model: ', u.topModels.map(([m, c]) => `${conn.shortModel(m)} ${conn.fmtCost(c)}`).join(' · ')) : '',
      h('p.muted.small', 'Costs come from what the service reports, or from its price list. Local models count tokens only.'));
  });

  return h('div.screen',
    header('Connections', back()),
    h('div.form',
      h('h3', 'Who does what'),
      jobRows,
      overrideNote,
      h('h3', 'Profiles'),
      h('p.muted.small', 'A profile is a model plus its settings. Make one per use (creative, cheap, local) and switch in one tap from the chat header.'),
      d.profiles.map(profileCard),
      h('button', { onclick: () => profileEditor(ui, null, () => { ui.onChange?.(); rerender(); }) }, '+ New profile'),
      h('h3', 'Connections'),
      d.connections.map(connRow),
      h('button', { onclick: () => setupSheet(ui, () => { ui.onChange?.(); rerender(); }) }, '+ Add a connection'),
      h('h3', 'Usage'),
      usage));
}

// ---------- quick swap from the chat ----------

/** The model button in the chat header: shows the roleplay model, opens quickSwap. */
export function modelChip(ui, scope, onChange) {
  const r = conn.resolve('roleplay', scope);
  const label = r.problem && !r.profile ? 'Connect' : conn.shortModel(r.baseModel);
  return ui.h(`button.model-chip${r.problem ? '.warn' : ''}`, { title: r.problem || `${r.profile.name} · ${r.baseModel}`, onclick: () => quickSwap(ui, scope, onChange) }, label);
}

export function quickSwap(ui, scope, onChange) {
  const { h, toast } = ui;
  const d = conn.data();
  if (!d.connections.length) { setupSheet(ui, onChange); return; }
  const r = conn.resolve('roleplay', scope);
  const src = conn.roleplaySource(scope);
  let where = src === 'default' ? 'default' : src;
  const whereBtns = h('div.chips');
  const drawWhere = () => whereBtns.replaceChildren(...[['default', 'Everywhere'], scope.charId && ['character', 'This character'], scope.charId && scope.chatId && ['chat', 'This chat only']].filter(Boolean)
    .map(([k, l]) => h(`button.chip${where === k ? '.on' : ''}`, { onclick: () => { where = k; drawWhere(); } }, l)));
  drawWhere();

  const choose = async (p) => {
    if (where === 'default') await conn.assign({ job: 'roleplay', profileId: p.id });
    else if (where === 'character') await conn.assign({ charId: scope.charId, profileId: p.id });
    else await conn.assign({ charId: scope.charId, chatId: scope.chatId, profileId: p.id });
    close(); toast(`${p.name} · ${conn.shortModel(p.model)}`); onChange?.();
  };

  const est = h('p.muted.small');
  if (r.connection) conn.warm(r.connection.id).then(() => {
    const tokens = ui.promptTokens?.();
    const e = tokens && conn.estimate(r, tokens, r.profile.maxTokens ?? (ui.preset?.() || DEFAULT_PRESET).openai_max_tokens);
    const chat = ui.S?.msgs && conn.chatUsage(ui.S.msgs);
    est.textContent = [e && `Next reply ≈ ${conn.fmtCost(e.inCost)}–${conn.fmtCost(e.maxCost)} (~${conn.fmtTokens(tokens)} prompt tokens)`,
      chat && `This chat so far: ${conn.fmtCost(chat.cost) || conn.fmtTokens(chat.in + chat.out) + ' tokens'}`].filter(Boolean).join(' · ');
  });

  const close = ui.sheet(
    h('h3', 'Roleplay model'),
    h('p.small', r.profile ? `${r.profile.name} · ${r.baseModel || 'no model'}${src !== 'default' ? ` (set for this ${src})` : ''}` : r.problem),
    est,
    h('span.muted.small', 'Use the profile you tap for:'),
    whereBtns,
    d.profiles.map((p) => h(`button.profile-pick${p.id === r.profile?.id ? '.active' : ''}`, { onclick: () => choose(p) },
      h('strong', p.name), ' ', h('span.muted.small', `${conn.shortModel(p.model)} · ${conn.conn(p.connection)?.name || '?'}`))),
    r.profile && h('button', { onclick: async () => {
      const id = await modelPicker(ui, r.profile.connection, r.baseModel, { title: `Model for "${r.profile.name}"` });
      if (!id) return;
      await conn.saveProfile({ id: r.profile.id, model: id });
      close(); toast(`${r.profile.name} now uses ${conn.shortModel(id)}`); onChange?.();
    } }, `Change the model of "${r.profile?.name}"…`),
    src !== 'default' && h('button', { onclick: async () => {
      await conn.assign(src === 'chat' ? { charId: scope.charId, chatId: scope.chatId, profileId: null } : { charId: scope.charId, profileId: null });
      close(); toast('Back to the default profile'); onChange?.();
    } }, `Stop using a separate profile for this ${src}`),
    h('div.row',
      h('button', { onclick: () => { close(); ui.go('connections'); } }, 'Connections…'),
      h('button', { onclick: () => close() }, 'Close')));
}

/** Small "1.2k→340 · $0.002" line under a message that knows its usage. */
export function usageBadge(h, u) {
  if (!u) return null;
  return h('span.usage.muted.small', { title: `${u.model || ''}: ${u.in} prompt tokens, ${u.out} reply tokens${u.cost != null ? `, ${conn.fmtCost(u.cost)}` : ''}` },
    `${conn.fmtTokens(u.in)}→${conn.fmtTokens(u.out)}${u.cost != null ? ` · ${conn.fmtCost(u.cost)}` : ''}`);
}
