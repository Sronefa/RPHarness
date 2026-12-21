// Connections and profiles: which API, which key, which model, with which settings, for which job.
//
//   connections/profiles.json   { connections, profiles, jobs, characters, chats, favorites, recent }
//   connections/models/<id>.json  cached model list of a connection (prices, context, capabilities)
//   connections/usage.json      tokens and cost per day
//   secrets.json → keys.<connection id>   the API keys (never in profiles.json)
//
// A connection is an API endpoint + key (NanoGPT, OpenRouter, a local KoboldCpp...).
// A profile is a connection + model + the few settings that matter (temperature, reply length,
// context, reasoning, web search) + an optional backup profile.
// Jobs say which profile does what: roleplay, builder, utility (packs: summaries, trackers).
// A character or a single chat can use its own roleplay profile.
//
// Settings that a profile leaves empty come from the preset. When both set one, the profile wins.

import { fs, readJSON, writeJSON } from './fs.js';
import { joinUrl, requestJSON, listModelsRaw, streamChat } from './llm.js';

export const FILE = 'connections/profiles.json';
const USAGE = 'connections/usage.json';
const SECRETS = 'secrets.json';

export const JOBS = {
  roleplay: 'Roleplay',
  builder: 'Builder',
  utility: 'Utility (packs: summaries, trackers)',
};

/**
 * Known providers. reasoning: how to ask for an effort ("effort" = reasoning_effort, "object" =
 * reasoning: {effort}). webSearch: ":online" model suffix. usage: asks for token counts while streaming.
 */
export const PROVIDERS = [
  { kind: 'nanogpt', name: 'NanoGPT', apiBase: 'https://nano-gpt.com/api/v1', keyUrl: 'https://nano-gpt.com/api', needsKey: true,
    detailed: true, balance: true, reasoning: 'effort', hideReasoning: true, webSearch: true, usage: true },
  { kind: 'openrouter', name: 'OpenRouter', apiBase: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys', needsKey: true,
    balance: true, reasoning: 'object', hideReasoning: true, webSearch: true, usage: true },
  { kind: 'openai', name: 'OpenAI', apiBase: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', needsKey: true, reasoning: 'effort', usage: true },
  { kind: 'deepseek', name: 'DeepSeek', apiBase: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys', needsKey: true, usage: true },
  { kind: 'xai', name: 'xAI', apiBase: 'https://api.x.ai/v1', needsKey: true, reasoning: 'effort', usage: true },
  { kind: 'groq', name: 'Groq', apiBase: 'https://api.groq.com/openai/v1', needsKey: true, usage: true },
  { kind: 'gemini', name: 'Google Gemini', apiBase: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true, reasoning: 'effort' },
  { kind: 'kobold', name: 'KoboldCpp (local)', apiBase: 'http://localhost:5001/v1', needsKey: false, local: true },
  { kind: 'llamacpp', name: 'llama.cpp server (local)', apiBase: 'http://localhost:8080/v1', needsKey: false, local: true },
  { kind: 'ollama', name: 'Ollama (local)', apiBase: 'http://localhost:11434/v1', needsKey: false, local: true },
  { kind: 'lmstudio', name: 'LM Studio (local)', apiBase: 'http://localhost:1234/v1', needsKey: false, local: true },
  { kind: 'custom', name: 'Other (OpenAI-compatible)', apiBase: '', needsKey: false },
];
export const provider = (kind) => PROVIDERS.find((p) => p.kind === kind) || PROVIDERS[PROVIDERS.length - 1];
const LOCAL_PORTS = { 5001: 'kobold', 8080: 'llamacpp', 11434: 'ollama', 1234: 'lmstudio' };

export const REASONING = { '': 'Model default', none: 'Off (if the model allows)', low: 'Low', medium: 'Medium', high: 'High' };

let C = null;
let keys = {};
const empty = () => ({ version: 1, connections: [], profiles: [], jobs: {}, characters: {}, chats: {}, favorites: [], recent: [] });

// ---------- loading, saving, migration ----------

/** Loads profiles.json (and moves the pre-0.8 single connection in Settings into it once). */
export async function load(settings) {
  const j = await readJSON(FILE, null);
  const sec = await readJSON(SECRETS, {});
  keys = { ...(sec.keys || {}) };
  C = { ...empty(), ...(j || {}) };
  if (!j && settings && (sec.apiKey || settings.model)) await migrate(settings, sec);
  return C;
}
export const data = () => C || empty();
export const isSetUp = () => !!C?.profiles.some((p) => p.model && conn(p.connection));

async function migrate(s, sec) {
  const kind = kindFromBase(s.apiBase || provider('nanogpt').apiBase);
  const c = { id: kind, name: provider(kind).name, kind, apiBase: s.apiBase || provider('nanogpt').apiBase };
  C.connections.push(c);
  if (sec.apiKey) keys[c.id] = sec.apiKey;
  const mk = (id, name, model, extra = {}) => { C.profiles.push({ id, name, connection: c.id, model, ...extra }); return id; };
  C.jobs.roleplay = mk('main', 'Main', s.model || '', { temperature: s.temperature ?? null, maxTokens: s.maxTokens ?? null, contextTokens: s.contextTokens ?? null });
  C.jobs.builder = s.builderModel || s.builderContextTokens
    ? mk('builder', 'Builder', s.builderModel || s.model || '', { contextTokens: s.builderContextTokens ?? null }) : 'main';
  C.jobs.utility = s.utilityModel ? mk('utility', 'Utility', s.utilityModel) : 'main';
  await save();
  await saveKeys();
}

export async function save() {
  await writeJSON(FILE, C);
}
async function saveKeys() {
  const sec = await readJSON(SECRETS, {});
  await writeJSON(SECRETS, { ...sec, keys });
}

export function kindFromBase(base) {
  try {
    const u = new URL(base);
    const p = PROVIDERS.find((x) => x.apiBase && !x.local && new URL(x.apiBase).host === u.host);
    if (p) return p.kind;
    return LOCAL_PORTS[u.port] || 'custom';
  } catch { return 'custom'; }
}

// ---------- lookups ----------
export const conn = (id) => C?.connections.find((c) => c.id === id) || null;
export const profile = (id) => C?.profiles.find((p) => p.id === id) || null;
/** The key of a connection, for media.js. Never show it or save it anywhere else. */
export const keyOf = (connId) => keys[connId] || '';
export const hasKey = (connId) => !!keys[connId];
export const shortModel = (m) => String(m || '').split('/').pop() || '(no model)';

const uniqueId = (base, taken) => {
  const b = (String(base).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x').slice(0, 30);
  let id = b, n = 2;
  while (taken.includes(id)) id = `${b}-${n++}`;
  return id;
};

/** Which profile a job uses, most specific first: one-off id, this chat, this character, the job, roleplay, first. */
export function profileFor(job = 'roleplay', { charId, chatId, profileId } = {}) {
  if (!C) return null;
  const ids = [profileId,
    job === 'roleplay' && charId && chatId && C.chats[`${charId}/${chatId}`],
    job === 'roleplay' && charId && C.characters[charId],
    C.jobs[job], C.jobs.roleplay, C.profiles[0]?.id];
  for (const id of ids) { const p = id && profile(id); if (p) return p; }
  return null;
}

/** Where the profile in use for roleplay comes from: "chat", "character" or "default". */
export function roleplaySource({ charId, chatId } = {}) {
  if (charId && chatId && profile(C?.chats[`${charId}/${chatId}`])) return 'chat';
  if (charId && profile(C?.characters[charId])) return 'character';
  return 'default';
}

/**
 * Everything a request needs: { profile, connection, provider, apiBase, apiKey, model, baseModel,
 * params, contextTokens, problem }. problem is a plain sentence when the request cannot be sent.
 */
export function resolve(job = 'roleplay', scope = {}) {
  const p = profileFor(job, scope);
  if (!p) return { problem: 'No connection yet. Open Connections and paste your API key.' };
  return build(p);
}

export function build(p) {
  const c = conn(p.connection);
  if (!c) return { profile: p, problem: `Profile "${p.name}" uses a connection that no longer exists.` };
  const prov = provider(c.kind);
  const apiKey = keys[c.id] || '';
  let model = p.model || '';
  const params = {};
  if (p.temperature != null && p.temperature !== '') params.temperature = Number(p.temperature);
  if (p.maxTokens != null && p.maxTokens !== '') params.max_tokens = Number(p.maxTokens);
  if (p.reasoning && prov.reasoning === 'effort') params.reasoning_effort = p.reasoning;
  if (p.reasoning && prov.reasoning === 'object') params.reasoning = { effort: p.reasoning };
  if (p.hideReasoning && c.kind === 'openrouter') params.reasoning = { ...params.reasoning, exclude: true };
  if (model && p.webSearch && prov.webSearch) model += ':online';
  if (model && p.hideReasoning && c.kind === 'nanogpt') model += ':reasoning-exclude';
  if (prov.usage && c.usage !== false) params.stream_options = { include_usage: true };
  const problem = !model ? `Pick a model for the profile "${p.name}" in Connections.`
    : prov.needsKey && !apiKey ? `Add the API key for ${c.name} in Connections.` : '';
  return { profile: p, connection: c, provider: prov, apiBase: c.apiBase, apiKey, model, baseModel: p.model,
    params, contextTokens: p.contextTokens ?? null, problem };
}

/** The backup profile of a resolved request, if it has one (and it is not itself). */
export function fallbackOf(r) {
  const f = r?.profile?.fallback && profile(r.profile.fallback);
  return f && f.id !== r.profile.id ? build(f) : null;
}

/** Errors worth one more try on the backup profile: rate limits, server errors, a missing model, no balance, no network. */
export function shouldFallback(e) {
  if (!e || e.name === 'AbortError') return false;
  const st = e.status;
  if (!st) return e instanceof TypeError || /fetch|network|load failed/i.test(e.message);
  return st === 402 || st === 404 || st === 408 || st === 429 || st >= 500;
}

// ---------- plain-language errors ----------

/** { title, fix } for an error from llm.js, in words a user can act on. null for a cancel. */
export function explain(e, r) {
  if (!e || e.name === 'AbortError') return null;
  const where = r?.connection?.name || 'the API';
  const st = e.status;
  const code = String(e.code || '');
  const d = String(e.detail || e.message || '').toLowerCase();
  if (!st) {
    const local = /localhost|127\.0\.0\.1|192\.168\.|\/\/10\./.test(r?.apiBase || '');
    return { title: `Could not reach ${where}`,
      fix: local ? 'Is the local server running? On a phone, "localhost" is the phone itself: use your computer\'s network address (like http://192.168.1.20:5001/v1) and start the server so it listens on the network.'
        : 'Check your internet connection and the API address in Connections.' };
  }
  if (st === 401 || st === 403 || /invalid_api_key|missing_api_key|unauthori[sz]ed|invalid api key/.test(code + ' ' + d)) {
    return { title: `${where} refused the API key`, fix: 'Paste the key again in Connections (the whole key, no spaces).' };
  }
  if (st === 402 || /insufficient_balance|insufficient (balance|credits|funds)|out of credits/.test(code + ' ' + d)) {
    return { title: `Your ${where} balance is empty`, fix: 'Top up your account, or switch to a cheaper or free model.' };
  }
  if (st === 429) return { title: 'Too many requests right now', fix: 'Wait a few seconds and try again. A backup profile in Connections takes over automatically.' };
  if (/context.{0,20}(length|window|limit)|too (long|many tokens)|maximum context|exceeds.{0,30}tokens|reduce the length/.test(d)) {
    return { title: 'The prompt is too long for this model', fix: 'Lower the context size in the profile or the preset, or pick a model with a bigger context.' };
  }
  if (st === 404 || /model.{0,40}(not found|does not exist|not available|unknown)|no such model|invalid model/.test(d)) {
    return { title: 'That model was not found', fix: `It may have been renamed or removed. Pick another model in Connections.` };
  }
  if (st === 400 && (/unsupported_parameter/.test(code) || /unsupported|not supported|unrecognized|unknown (parameter|field)/.test(d))) {
    return { title: 'The model rejected a setting', fix: `Turn off ${e.param ? `"${e.param}"` : 'reasoning, web search or roleplay tools'} for this profile, then try again.` };
  }
  if (st >= 500) return { title: `${where} had a server problem (HTTP ${st})`, fix: 'Try again in a moment, or set a backup profile in Connections.' };
  return { title: `The request failed (HTTP ${st})`, fix: String(e.detail || e.message).slice(0, 200) };
}
export const describeError = (e, r) => { const x = explain(e, r); return x ? `${x.title}. ${x.fix}` : ''; };

// ---------- model lists ----------
const modelMem = new Map();
const MODELS_TTL = 24 * 3600e3;
const num = (x) => (x == null || x === '' || Number.isNaN(Number(x)) ? null : Number(x));

/** One model entry in the same shape for every provider. Prices are USD per 1M tokens. */
export function normModel(m, kind) {
  if (!m || typeof m !== 'object') return null;
  const pr = m.pricing || {};
  const mul = kind === 'openrouter' ? 1e6 : 1; // OpenRouter prices are per token
  const pIn = num(pr.prompt ?? pr.input), pOut = num(pr.completion ?? pr.output);
  const caps = m.capabilities || {};
  const sp = m.supported_parameters || [];
  const mods = m.architecture?.input_modalities || [];
  const round = (x) => (x == null ? null : Math.round(x * mul * 10000) / 10000);
  return {
    id: String(m.id || ''), name: String(m.name || m.id || ''),
    ctx: num(m.context_length ?? m.top_provider?.context_length ?? m.max_model_len ?? m.context_window),
    maxOut: num(m.max_output_tokens ?? m.top_provider?.max_completion_tokens),
    in: round(pIn), out: round(pOut),
    vision: !!(caps.vision || mods.includes('image')),
    reasoning: !!(caps.reasoning || sp.includes('reasoning') || sp.includes('reasoning_effort')),
    tools: !!(caps.tool_calling || sp.includes('tools')),
    desc: String(m.description || '').slice(0, 280),
  };
}

/** The model list of a connection (cached for a day; refresh: true fetches it again). */
export async function models(connId, { refresh = false } = {}) {
  const c = conn(connId);
  if (!c) throw new Error(`No connection "${connId}"`);
  const path = `connections/models/${connId}.json`;
  if (!refresh) {
    const m = modelMem.get(connId);
    if (m && Date.now() - m.ts < MODELS_TTL) return m.models;
    const f = await readJSON(path, null);
    if (f?.models && Date.now() - f.ts < MODELS_TTL) { modelMem.set(connId, f); return f.models; }
  }
  const prov = provider(c.kind);
  const raw = await listModelsRaw({ apiBase: c.apiBase, apiKey: keys[c.id], detailed: !!prov.detailed });
  const list = raw.map((m) => normModel(m, c.kind)).filter((m) => m?.id).sort((a, b) => a.name.localeCompare(b.name));
  const entry = { ts: Date.now(), models: list };
  modelMem.set(connId, entry);
  await writeJSON(path, entry).catch(() => {});
  return list;
}
/** Details of one model from the cached list (no network), or null. */
export function modelInfo(connId, id) {
  return modelMem.get(connId)?.models.find((m) => m.id === id) || null;
}
/** Loads the cached list into memory so modelInfo works (prices for usage and estimates). */
export async function warm(connId) {
  if (modelMem.has(connId)) return;
  const f = await readJSON(`connections/models/${connId}.json`, null);
  if (f?.models) modelMem.set(connId, f);
}

/** Filters and sorts a model list for the picker and the builder. */
export function searchModels(list, { query = '', vision, reasoning, tools, maxPrice, minContext, favorites, connId, sort = 'name' } = {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const fav = new Set(C?.favorites || []);
  let out = list.filter((m) => {
    const hay = `${m.id} ${m.name}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) return false;
    if (vision && !m.vision) return false;
    if (reasoning && !m.reasoning) return false;
    if (tools && !m.tools) return false;
    if (maxPrice != null && (m.out == null || m.out > maxPrice)) return false;
    if (minContext && (m.ctx == null || m.ctx < minContext)) return false;
    if (favorites && !fav.has(`${connId}:${m.id}`)) return false;
    return true;
  });
  const price = (m) => (m.in == null ? Infinity : m.in + m.out);
  if (sort === 'price') out = out.sort((a, b) => price(a) - price(b));
  if (sort === 'context') out = out.sort((a, b) => (b.ctx || 0) - (a.ctx || 0));
  return out;
}

export const fmtPrice = (m) => (m?.in == null ? '' : m.in === 0 && m.out === 0 ? 'free' : `$${trim(m.in)} in / $${trim(m.out)} out per 1M`);
export const fmtCtx = (n) => (n ? (n >= 1e6 ? `${trim(n / 1e6)}M` : `${Math.round(n / 1000)}k`) : '');
const trim = (x) => String(Number(Number(x).toPrecision(3)));

// ---------- changing connections and profiles ----------

export async function addConnection({ kind, apiBase, key, name }) {
  const prov = provider(kind);
  const base = String(apiBase || prov.apiBase || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('This connection needs an API address.');
  // A custom address is named after its host ("192.168.1.20:5001") rather than "Other".
  let label = name || prov.name;
  if (!name && kind === 'custom') { try { label = new URL(base).host; } catch {} }
  const c = { id: uniqueId(name || kind, C.connections.map((x) => x.id)), name: label, kind, apiBase: base };
  C.connections.push(c);
  if (key) keys[c.id] = String(key).trim();
  await save();
  await saveKeys();
  return c;
}
export async function updateConnection(id, { name, apiBase, key }) {
  const c = conn(id);
  if (!c) throw new Error(`No connection "${id}"`);
  if (name) c.name = name;
  if (apiBase) c.apiBase = String(apiBase).trim().replace(/\/+$/, '');
  if (key != null) { keys[id] = String(key).trim(); await saveKeys(); }
  modelMem.delete(id);
  await save();
  return c;
}
export async function deleteConnection(id) {
  const used = C.profiles.filter((p) => p.connection === id);
  for (const p of used) await deleteProfile(p.id, { quiet: true });
  C.connections = C.connections.filter((c) => c.id !== id);
  delete keys[id];
  await save();
  await saveKeys();
  await fs.remove(`connections/models/${id}.json`).catch(() => {});
  return used.length;
}

const PROFILE_FIELDS = ['name', 'connection', 'model', 'temperature', 'maxTokens', 'contextTokens', 'reasoning', 'hideReasoning', 'webSearch', 'fallback', 'note'];

/** Creates (no id) or updates (id) a profile. Unknown fields are ignored; null clears a setting. */
export async function saveProfile(fields) {
  let p = fields.id && profile(fields.id);
  if (!p) {
    if (!fields.connection && C.connections.length === 1) fields.connection = C.connections[0].id;
    if (!conn(fields.connection)) throw new Error(`Unknown connection "${fields.connection}". Connections: ${C.connections.map((c) => c.id).join(', ') || 'none'}`);
    p = { id: uniqueId(fields.id || fields.name || 'profile', C.profiles.map((x) => x.id)), name: fields.name || 'Profile', connection: fields.connection, model: '' };
    C.profiles.push(p);
    if (!C.jobs.roleplay) C.jobs.roleplay = p.id;
  }
  for (const k of PROFILE_FIELDS) {
    if (!(k in fields)) continue;
    const v = fields[k];
    if (v === null || v === '') { if (k !== 'name' && k !== 'connection') delete p[k]; continue; }
    if (k === 'connection' && !conn(v)) throw new Error(`Unknown connection "${v}"`);
    if (k === 'fallback' && (!profile(v) || v === p.id)) throw new Error(`Backup profile "${v}" does not exist or is this profile`);
    if (k === 'reasoning' && !(v in REASONING)) throw new Error(`reasoning must be one of: ${Object.keys(REASONING).filter(Boolean).join(', ')}`);
    p[k] = ['temperature', 'maxTokens', 'contextTokens'].includes(k) ? Number(v) : ['hideReasoning', 'webSearch'].includes(k) ? !!v : v;
  }
  if (p.model) pushRecent(p.connection, p.model);
  await save();
  return p;
}

export async function deleteProfile(id, { quiet } = {}) {
  C.profiles = C.profiles.filter((p) => p.id !== id);
  for (const map of [C.jobs, C.characters, C.chats]) for (const k of Object.keys(map)) if (map[k] === id) delete map[k];
  for (const p of C.profiles) if (p.fallback === id) delete p.fallback;
  if (!C.jobs.roleplay && C.profiles[0]) C.jobs.roleplay = C.profiles[0].id;
  if (!quiet) await save();
}

/** Uses a profile for a job, a character or one chat. profileId null removes a character/chat choice. */
export async function assign({ job, charId, chatId, profileId }) {
  if (profileId && !profile(profileId)) throw new Error(`No profile "${profileId}"`);
  if (job) {
    if (!JOBS[job]) throw new Error(`job must be one of: ${Object.keys(JOBS).join(', ')}`);
    if (profileId) C.jobs[job] = profileId; else delete C.jobs[job];
  } else if (charId && chatId) {
    if (profileId) C.chats[`${charId}/${chatId}`] = profileId; else delete C.chats[`${charId}/${chatId}`];
  } else if (charId) {
    if (profileId) C.characters[charId] = profileId; else delete C.characters[charId];
  } else throw new Error('Say which job, character or chat to set.');
  await save();
}

export async function toggleFavorite(connId, model) {
  const k = `${connId}:${model}`;
  C.favorites = C.favorites.includes(k) ? C.favorites.filter((x) => x !== k) : [...C.favorites, k];
  await save();
  return C.favorites.includes(k);
}
export const isFavorite = (connId, model) => !!C?.favorites.includes(`${connId}:${model}`);
function pushRecent(connId, model) {
  const k = `${connId}:${model}`;
  C.recent = [k, ...C.recent.filter((x) => x !== k)].slice(0, 12);
}

// ---------- setup: paste a key or an address, we work out the rest ----------

/** Likely providers for what the user pasted (a key or a server address), most likely first. */
export function detect(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  const asUrl = /^https?:\/\//i.test(t) || /^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(t) || /^[\w-]+(\.[\w-]+)+(:\d+)?\/\S*$/.test(t);
  if (asUrl) {
    let u;
    try { u = new URL(/^https?:/i.test(t) ? t : `http://${t}`); } catch { return []; }
    const known = PROVIDERS.find((p) => p.apiBase && !p.local && new URL(p.apiBase).host === u.host);
    if (known) return [{ kind: known.kind, apiBase: known.apiBase }];
    let base = u.href.replace(/\/+$/, '');
    if (u.pathname === '/' || u.pathname === '') base += '/v1';
    return [{ kind: LOCAL_PORTS[u.port] || 'custom', apiBase: base }];
  }
  const pick = (...kinds) => kinds.map((k) => ({ kind: k, apiBase: provider(k).apiBase, key: t }));
  if (/^sk-or-/i.test(t)) return pick('openrouter');
  if (/^sk-nano-/i.test(t)) return pick('nanogpt');
  if (/^xai-/i.test(t)) return pick('xai');
  if (/^gsk_/i.test(t)) return pick('groq');
  if (/^AIza/.test(t)) return pick('gemini');
  if (/^sk-/i.test(t)) return pick('nanogpt', 'openai', 'deepseek', 'openrouter');
  return pick('nanogpt', 'openrouter', 'openai');
}

/** Checks a key (or a keyless local server). Returns { ok, balance?, models?, error? }. */
export async function verify({ kind, apiBase, key }) {
  const prov = provider(kind);
  try {
    if (kind === 'nanogpt') {
      // NanoGPT lists models without a key, so the balance call is the real key check.
      const b = await balanceRaw({ kind, apiBase }, key);
      return { ok: true, balance: b };
    }
    const raw = await listModelsRaw({ apiBase, apiKey: key, detailed: !!prov.detailed });
    return { ok: true, count: raw.length };
  } catch (e) { return { ok: false, error: e }; }
}

/**
 * One-step setup: what the user pasted → a working connection (tries each likely provider).
 * Returns { connection, balance, tried: [{kind, error}] }. Throws with a readable message if none works.
 */
export async function quickConnect(text, { key } = {}) {
  const cands = detect(text);
  if (!cands.length) throw new Error('Paste an API key, or the address of a server (like http://192.168.1.20:5001).');
  const tried = [];
  for (const cand of cands) {
    const k = cand.key ?? key ?? '';
    const v = await verify({ ...cand, key: k });
    if (v.ok) {
      const existing = C.connections.find((c) => c.kind === cand.kind && c.apiBase === cand.apiBase);
      const c = existing ? await updateConnection(existing.id, { key: k }) : await addConnection({ ...cand, key: k });
      return { connection: c, balance: v.balance || null, tried };
    }
    tried.push({ kind: cand.kind, error: v.error });
  }
  const last = tried[tried.length - 1];
  const x = explain(last.error, { connection: { name: provider(last.kind).name }, apiBase: cands[0].apiBase });
  throw new Error(cands.length > 1
    ? `This key did not work with ${tried.map((t) => provider(t.kind).name).join(', ')}. ${x ? x.fix : ''} If it is for another service, choose it under "Other services".`
    : `${x?.title || 'It did not work'}. ${x?.fix || ''}`);
}

/** After setup: one profile that does every job, using model (or the first model of the list). */
export async function firstProfile(connId, model) {
  const p = await saveProfile({ name: 'Main', connection: connId, model });
  for (const job of Object.keys(JOBS)) if (!profile(C.jobs[job])) C.jobs[job] = p.id;
  await save();
  return p;
}

// ---------- balance, test ----------

async function balanceRaw(c, key) {
  if (c.kind === 'nanogpt') {
    const origin = String(c.apiBase).replace(/\/api\/v1\/?$/, '').replace(/\/v1\/?$/, '');
    const j = await requestJSON('POST', `${origin}/api/check-balance`, { extraHeaders: { 'x-api-key': key || '' } });
    const usd = Number(j.usd_balance);
    return Number.isFinite(usd) ? { usd, text: `$${usd.toFixed(2)}` } : null;
  }
  if (c.kind === 'openrouter') {
    const j = await requestJSON('GET', joinUrl(c.apiBase, '/credits'), { key });
    const d = j.data || {};
    const usd = Number(d.total_credits) - Number(d.total_usage);
    return Number.isFinite(usd) ? { usd, text: `$${usd.toFixed(2)}` } : null;
  }
  return null;
}
/** The account balance, when the provider reports one ({ usd, text }), else null. */
export async function balance(connId) {
  const c = conn(connId);
  if (!c || !provider(c.kind).balance) return null;
  return balanceRaw(c, keys[connId]);
}

/**
 * Tests a profile end to end: the key, then a tiny reply from its model.
 * Returns [{ step, ok, detail }].
 */
export async function test(profileId, { signal } = {}) {
  const p = profile(profileId);
  if (!p) throw new Error(`No profile "${profileId}"`);
  const r = build(p);
  const out = [];
  if (!r.connection) return [{ step: 'Connection', ok: false, detail: r.problem }];
  const v = await verify({ kind: r.connection.kind, apiBase: r.apiBase, key: r.apiKey });
  out.push({ step: r.provider.local ? 'Server reachable' : 'API key accepted', ok: v.ok,
    detail: v.ok ? (v.balance ? `balance ${v.balance.text}` : '') : describeError(v.error, r) });
  if (!v.ok) return out;
  if (!r.model) { out.push({ step: 'Model', ok: false, detail: r.problem }); return out; }
  const t0 = Date.now();
  try {
    let text = '', usage = null, first = 0;
    const { stream_options, ...rest } = r.params;
    for await (const c of streamChat({ apiBase: r.apiBase, apiKey: r.apiKey, model: r.model, signal,
      messages: [{ role: 'user', content: 'Reply with one word: ready' }],
      params: { ...rest, ...(stream_options ? { stream_options } : {}), max_tokens: Math.max(16, Math.min(Number(rest.max_tokens) || 64, 256)) } })) {
      if ((c.content || c.reasoning) && !first) first = Date.now() - t0;
      if (c.content) text += c.content;
      if (c.usage) usage = c.usage;
    }
    const cost = usage ? costOf(r, usage) : null;
    out.push({ step: `${shortModel(r.baseModel)} answers`, ok: true,
      detail: `${text.trim().slice(0, 40) ? `"${text.trim().slice(0, 40)}"` : '(empty reply, the model may only have reasoned)'} · first words after ${((first || Date.now() - t0) / 1000).toFixed(1)} s${cost != null ? ` · cost $${cost.toFixed(5)}` : ''}` });
  } catch (e) {
    out.push({ step: `${shortModel(r.baseModel)} answers`, ok: false, detail: describeError(e, r) || e.message });
  }
  return out;
}

// ---------- usage and cost ----------
let usageData = null, usageTimer = 0;
const today = () => new Date().toLocaleDateString('sv'); // YYYY-MM-DD, local time

async function usageFile() {
  if (!usageData) usageData = await readJSON(USAGE, null) || { days: {} };
  usageData.days ||= {};
  return usageData;
}

/** USD for a reply: what the API reported, else the model list's price, else null. */
export function costOf(r, usage) {
  if (usage?.cost != null && Number.isFinite(Number(usage.cost))) return Number(usage.cost);
  const m = r?.connection && modelInfo(r.connection.id, r.baseModel);
  if (!m || m.in == null) return null;
  return ((usage.prompt_tokens || 0) * m.in + (usage.completion_tokens || 0) * m.out) / 1e6;
}

/** Adds usage reported by the API to today's totals. Returns { in, out, cost, model } for the message. */
export async function recordUsage(r, usage, job = 'roleplay') {
  if (!usage) return null;
  const rec = { in: usage.prompt_tokens || 0, out: usage.completion_tokens || 0, cost: costOf(r, usage), model: r.baseModel || r.model };
  const u = await usageFile();
  const d = u.days[today()] ||= { in: 0, out: 0, cost: 0, requests: 0, jobs: {}, models: {} };
  d.in += rec.in; d.out += rec.out; d.cost += rec.cost || 0; d.requests++;
  d.jobs[job] = (d.jobs[job] || 0) + (rec.cost || 0);
  const mm = d.models[rec.model] ||= { in: 0, out: 0, cost: 0, requests: 0 };
  mm.in += rec.in; mm.out += rec.out; mm.cost += rec.cost || 0; mm.requests++;
  const days = Object.keys(u.days).sort();
  for (const old of days.slice(0, Math.max(0, days.length - 120))) delete u.days[old];
  clearTimeout(usageTimer);
  usageTimer = setTimeout(() => writeJSON(USAGE, u).catch(() => {}), 800);
  return rec;
}
/** Adds two usage records (several requests behind one message: tool calls, continue). */
export const addUsage = (a, b) => (!a ? b : !b ? a : { in: a.in + b.in, out: a.out + b.out, cost: a.cost == null && b.cost == null ? null : (a.cost || 0) + (b.cost || 0), model: b.model });

/** Totals for today, the last 7 days and this month, plus the costliest models this month. */
export async function usageSummary() {
  const u = await usageFile();
  const t = today();
  const sum = (pred) => Object.entries(u.days).filter(([day]) => pred(day)).reduce((a, [, d]) => ({
    in: a.in + d.in, out: a.out + d.out, cost: a.cost + d.cost, requests: a.requests + d.requests }), { in: 0, out: 0, cost: 0, requests: 0 });
  const weekAgo = new Date(Date.now() - 6 * 864e5).toLocaleDateString('sv');
  const models = {};
  for (const [day, d] of Object.entries(u.days)) if (day.slice(0, 7) === t.slice(0, 7)) {
    for (const [m, x] of Object.entries(d.models || {})) models[m] = (models[m] || 0) + x.cost;
  }
  return { today: sum((d) => d === t), week: sum((d) => d >= weekAgo), month: sum((d) => d.slice(0, 7) === t.slice(0, 7)),
    topModels: Object.entries(models).sort((a, b) => b[1] - a[1]).slice(0, 5) };
}

/** What a chat cost so far (messages remember their usage). */
export function chatUsage(msgs) {
  return msgs.reduce((a, m) => (m.usage ? addUsage(a, m.usage) : a), null);
}

export const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n || 0));
export const fmtCost = (c) => (c == null ? '' : c === 0 ? '$0' : c < 0.01 ? `$${c.toFixed(4)}` : `$${c.toFixed(c < 1 ? 3 : 2)}`);

/** Rough cost of the next reply: prompt tokens at the input price + up to maxOut at the output price. */
export function estimate(r, promptTokens, maxOut) {
  const m = r?.connection && modelInfo(r.connection.id, r.baseModel);
  if (!m || m.in == null) return null;
  const inCost = promptTokens * m.in / 1e6;
  return { inCost, maxCost: inCost + (maxOut || 0) * m.out / 1e6 };
}

/**
 * One model call through the profile that does a job, with its backup profile and usage tracking.
 * Returns the text; onText(all) is called while it streams. params override the profile's.
 */
export async function complete({ job = 'utility', scope = {}, messages, model, params = {}, defaults = { temperature: 0.3, max_tokens: 1000 }, signal, onText }) {
  await load();
  const r = resolve(job, scope);
  if (r.problem && !(model && r.connection)) throw new Error(r.problem);
  const call = async (rr, m) => {
    await warm(rr.connection.id);
    let out = '';
    for await (const c of streamChat({ apiBase: rr.apiBase, apiKey: rr.apiKey, model: m || rr.model, messages, params: { ...defaults, ...rr.params, ...params }, signal })) {
      if (c.content) { out += c.content; onText?.(out); }
      if (c.usage) await recordUsage(rr, c.usage, job);
    }
    return out;
  };
  try { return await call(r, model); } catch (e) {
    if (e.name === 'AbortError') throw e;
    const backup = shouldFallback(e) && fallbackOf(r);
    if (!backup || backup.problem) throw new Error(describeError(e, r) || e.message);
    return call(backup);
  }
}
