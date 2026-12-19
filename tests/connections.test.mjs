// Connections (M7): detection, profiles, precedence, errors, model lists, usage.
// Runs connections.js on an in-memory "native" file system and a fake fetch.
import test from 'node:test';
import assert from 'node:assert/strict';

const files = new Map();
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.Capacitor = {
  isNativePlatform: () => true,
  convertFileSrc: (u) => u,
  Plugins: {
    Filesystem: {
      async readFile({ path }) { if (!files.has(path)) throw new Error('missing'); return { data: files.get(path) }; },
      async writeFile({ path, data }) { files.set(path, data); },
      async readdir() { return { files: [] }; },
      async deleteFile({ path }) { files.delete(path); },
      async rmdir() {},
      async getUri({ path }) { return { uri: path }; },
    },
  },
};
const ws = (p) => `workspace/${p}`;
const readWs = (p) => JSON.parse(files.get(ws(p)));

// fake API: records requests, answers per URL
const calls = [];
let routes = {};
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url, opts });
  for (const [k, fn] of Object.entries(routes)) if (url.includes(k)) return fn(url, opts);
  return new Response('{"error":{"message":"not found"}}', { status: 404 });
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

const conn = await import('../www/kernel/connections.js');
const { LLMError } = await import('../www/kernel/llm.js');

test('detect: keys and addresses', () => {
  assert.equal(conn.detect('sk-or-v1-abc')[0].kind, 'openrouter');
  assert.equal(conn.detect('sk-nano-123')[0].kind, 'nanogpt');
  assert.deepEqual(conn.detect('sk-abc123').map((c) => c.kind), ['nanogpt', 'openai', 'deepseek', 'openrouter']);
  assert.equal(conn.detect('gsk_xyz')[0].kind, 'groq');
  assert.deepEqual(conn.detect('192.168.1.20:5001')[0], { kind: 'kobold', apiBase: 'http://192.168.1.20:5001/v1' });
  assert.deepEqual(conn.detect('http://localhost:11434')[0], { kind: 'ollama', apiBase: 'http://localhost:11434/v1' });
  assert.deepEqual(conn.detect('https://my.server.net/api/v1/')[0], { kind: 'custom', apiBase: 'https://my.server.net/api/v1' });
  assert.equal(conn.detect('https://openrouter.ai/api/v1')[0].kind, 'openrouter');
  assert.deepEqual(conn.detect('  '), []);
});

test('normModel: NanoGPT per-million and OpenRouter per-token prices', () => {
  const n = conn.normModel({ id: 'a/b', name: 'B', context_length: 128000, max_output_tokens: 8000,
    pricing: { prompt: 2, completion: 10, unit: 'per_million_tokens' }, capabilities: { vision: true, reasoning: true, tool_calling: false } }, 'nanogpt');
  assert.deepEqual([n.in, n.out, n.ctx, n.vision, n.reasoning, n.tools], [2, 10, 128000, true, true, false]);
  const o = conn.normModel({ id: 'x/y', pricing: { prompt: '0.000003', completion: '0.000015' }, context_length: 200000,
    supported_parameters: ['tools', 'reasoning'], architecture: { input_modalities: ['text', 'image'] } }, 'openrouter');
  assert.deepEqual([o.in, o.out, o.tools, o.reasoning, o.vision], [3, 15, true, true, true]);
  const k = conn.normModel({ id: 'local' }, 'kobold');
  assert.equal(k.in, null);
  assert.equal(conn.fmtPrice(n), '$2 in / $10 out per 1M');
  assert.equal(conn.fmtCtx(128000), '128k');
  assert.equal(conn.fmtCtx(1050000), '1.05M');
});

test('explain: plain-language errors', () => {
  const r = { connection: { name: 'NanoGPT' }, apiBase: 'https://nano-gpt.com/api/v1' };
  const e = (st, body) => new LLMError(st, JSON.stringify(body));
  assert.match(conn.explain(e(401, { error: { message: 'bad', code: 'invalid_api_key' } }), r).title, /refused the API key/);
  assert.match(conn.explain(e(402, { error: { message: 'Insufficient balance', code: 'insufficient_balance' } }), r).title, /balance is empty/);
  assert.match(conn.explain(e(429, { error: { message: 'slow down' } }), r).title, /Too many/);
  assert.match(conn.explain(e(400, { error: { message: "This model's maximum context length is 8192 tokens" } }), r).title, /too long/);
  const up = e(400, { error: { message: 'reasoning_effort is not supported', code: 'unsupported_parameter', param: 'reasoning_effort' } });
  assert.equal(up.param, 'reasoning_effort');
  assert.match(conn.explain(up, r).fix, /"reasoning_effort"/);
  assert.match(conn.explain(new TypeError('Failed to fetch'), { apiBase: 'http://localhost:5001/v1' }).fix, /network address/);
  assert.equal(conn.explain({ name: 'AbortError' }), null);
  assert.ok(conn.shouldFallback(e(429, {})));
  assert.ok(conn.shouldFallback(e(503, {})));
  assert.ok(!conn.shouldFallback(e(401, {})));
  assert.ok(conn.shouldFallback(new TypeError('Failed to fetch')));
});

test('migration from the single connection in Settings', async () => {
  files.clear();
  files.set(ws('secrets.json'), JSON.stringify({ apiKey: 'sk-nano-1', backupRemote: '' }));
  await conn.load({ apiBase: 'https://nano-gpt.com/api/v1', model: 'm/rp', temperature: 0.8, builderModel: 'm/build', builderContextTokens: 90000 });
  const d = readWs('connections/profiles.json');
  assert.equal(d.connections[0].kind, 'nanogpt');
  assert.deepEqual(d.jobs, { roleplay: 'main', builder: 'builder', utility: 'main' });
  assert.equal(d.profiles[0].temperature, 0.8);
  assert.equal(readWs('secrets.json').keys.nanogpt, 'sk-nano-1');
  assert.equal(readWs('secrets.json').apiKey, 'sk-nano-1', 'old key kept');
  const b = conn.resolve('builder');
  assert.equal(b.model, 'm/build');
  assert.equal(b.contextTokens, 90000);
  assert.equal(b.apiKey, 'sk-nano-1');
  // a second load does not migrate again
  await conn.load({ model: 'other' });
  assert.equal(conn.data().profiles.length, 2);
});

test('profiles: precedence chat > character > job, params per provider', async () => {
  files.clear();
  await conn.load({});
  assert.ok(!conn.isSetUp());
  assert.match(conn.resolve('roleplay').problem, /No connection/);
  const c = await conn.addConnection({ kind: 'nanogpt', key: 'sk-nano-2' });
  const main = await conn.firstProfile(c.id, 'm/main');
  assert.deepEqual(conn.data().jobs, { roleplay: main.id, builder: main.id, utility: main.id });
  const alt = await conn.saveProfile({ name: 'Alt', connection: c.id, model: 'm/alt', reasoning: 'high', webSearch: true, hideReasoning: true, temperature: 1.1 });
  const r = conn.build(alt);
  assert.equal(r.model, 'm/alt:online:reasoning-exclude');
  assert.equal(r.params.reasoning_effort, 'high');
  assert.equal(r.params.temperature, 1.1);
  assert.deepEqual(r.params.stream_options, { include_usage: true });

  await conn.assign({ charId: 'mira', profileId: alt.id });
  assert.equal(conn.profileFor('roleplay', { charId: 'mira', chatId: 'c1' }).id, alt.id);
  assert.equal(conn.roleplaySource({ charId: 'mira', chatId: 'c1' }), 'character');
  assert.equal(conn.profileFor('builder', { charId: 'mira' }).id, main.id, 'character choice is roleplay only');
  await conn.assign({ charId: 'mira', chatId: 'c1', profileId: main.id });
  assert.equal(conn.profileFor('roleplay', { charId: 'mira', chatId: 'c1' }).id, main.id);
  assert.equal(conn.roleplaySource({ charId: 'mira', chatId: 'c1' }), 'chat');
  await conn.assign({ charId: 'mira', chatId: 'c1', profileId: null });
  assert.equal(conn.profileFor('roleplay', { charId: 'mira', chatId: 'c1' }).id, alt.id);

  // null clears a setting; the preset decides again
  await conn.saveProfile({ id: alt.id, temperature: null, reasoning: '' });
  assert.equal(conn.profile(alt.id).temperature, undefined);
  assert.equal(conn.build(conn.profile(alt.id)).params.reasoning_effort, undefined);
  await assert.rejects(conn.saveProfile({ id: alt.id, reasoning: 'max' }), /reasoning must be/);
  await assert.rejects(conn.saveProfile({ id: alt.id, fallback: alt.id }), /Backup profile/);

  // OpenRouter uses the reasoning object
  const or = await conn.addConnection({ kind: 'openrouter', key: 'sk-or-1' });
  const op = await conn.saveProfile({ name: 'OR', connection: or.id, model: 'x/y', reasoning: 'low', hideReasoning: true });
  assert.deepEqual(conn.build(op).params.reasoning, { effort: 'low', exclude: true });

  // backup profile
  await conn.saveProfile({ id: main.id, fallback: op.id });
  assert.equal(conn.fallbackOf(conn.resolve('builder')).profile.id, op.id);

  // keys never land in profiles.json
  assert.ok(!files.get(ws('connections/profiles.json')).includes('sk-'));
  assert.equal(readWs('secrets.json').keys.openrouter, 'sk-or-1');

  // deleting a profile clears every reference
  await conn.deleteProfile(op.id);
  assert.equal(conn.profile(main.id).fallback, undefined);
  // deleting a connection deletes its profiles
  const n = await conn.deleteConnection(c.id);
  assert.equal(n, 2);
  assert.ok(!conn.data().profiles.length);
});

test('missing key and model are explained before sending', async () => {
  files.clear();
  await conn.load({});
  const c = await conn.addConnection({ kind: 'openai' });
  const p = await conn.saveProfile({ name: 'P', connection: c.id });
  assert.match(conn.build(p).problem, /Pick a model/);
  await conn.saveProfile({ id: p.id, model: 'gpt' });
  assert.match(conn.build(conn.profile(p.id)).problem, /API key for OpenAI/);
  const local = await conn.addConnection({ kind: 'kobold', apiBase: 'http://10.0.0.2:5001/v1' });
  const lp = await conn.saveProfile({ name: 'Local', connection: local.id, model: 'koboldcpp/x' });
  assert.equal(conn.build(lp).problem, '');
});

test('quickConnect tries the likely services and keeps the first that accepts the key', async () => {
  files.clear();
  await conn.load({});
  calls.length = 0;
  routes = {
    'nano-gpt.com/api/check-balance': () => json({ error: { message: 'Invalid API key', code: 'invalid_api_key' } }, 401),
    'api.openai.com/v1/models': (u, o) => (o.headers.Authorization === 'Bearer sk-abc' ? json({ data: [{ id: 'gpt-x' }] }) : json({}, 401)),
  };
  const { connection } = await conn.quickConnect('sk-abc');
  assert.equal(connection.kind, 'openai');
  assert.equal(calls[0].opts.headers['x-api-key'], 'sk-abc', 'NanoGPT checked with its balance call');
  assert.equal(readWs('secrets.json').keys.openai, 'sk-abc');

  routes = { 'check-balance': () => json({}, 401), '/models': () => json({}, 401), '/credits': () => json({}, 401) };
  await assert.rejects(conn.quickConnect('sk-bad'), /did not work with NanoGPT, OpenAI, DeepSeek, OpenRouter/);

  routes = { 'check-balance': () => json({ usd_balance: '12.5', nano_balance: '0' }) };
  const r2 = await conn.quickConnect('sk-nano-ok');
  assert.equal(r2.connection.kind, 'nanogpt');
  assert.equal(r2.balance.text, '$12.50');
});

test('model list cache, search, cost and usage', async () => {
  files.clear();
  await conn.load({});
  const c = await conn.addConnection({ kind: 'nanogpt', key: 'k' });
  let hits = 0;
  routes = { '/models?detailed=true': () => { hits++; return json({ object: 'list', data: [
    { id: 'z/cheap', name: 'Cheap', context_length: 32000, pricing: { prompt: 0.1, completion: 0.2, unit: 'per_million_tokens' }, capabilities: {} },
    { id: 'a/smart', name: 'Smart', context_length: 200000, pricing: { prompt: 3, completion: 15, unit: 'per_million_tokens' }, capabilities: { reasoning: true, vision: true } },
  ] }); } };
  const list = await conn.models(c.id);
  assert.equal(list.length, 2);
  await conn.models(c.id);
  assert.equal(hits, 1, 'cached');
  assert.deepEqual(conn.searchModels(list, { query: 'smart' }).map((m) => m.id), ['a/smart']);
  assert.deepEqual(conn.searchModels(list, { sort: 'price' }).map((m) => m.id), ['z/cheap', 'a/smart']);
  assert.deepEqual(conn.searchModels(list, { reasoning: true, minContext: 100000 }).map((m) => m.id), ['a/smart']);
  assert.deepEqual(conn.searchModels(list, { maxPrice: 1 }).map((m) => m.id), ['z/cheap']);
  await conn.toggleFavorite(c.id, 'z/cheap');
  assert.deepEqual(conn.searchModels(list, { favorites: true, connId: c.id }).map((m) => m.id), ['z/cheap']);

  const p = await conn.firstProfile(c.id, 'a/smart');
  const r = conn.resolve('roleplay');
  assert.equal(conn.costOf(r, { prompt_tokens: 1000, completion_tokens: 100 }), (1000 * 3 + 100 * 15) / 1e6);
  assert.equal(conn.costOf(r, { prompt_tokens: 1000, completion_tokens: 100, cost: 0.5 }), 0.5, 'reported cost wins');
  const e = conn.estimate(r, 10000, 500);
  assert.ok(Math.abs(e.inCost - 0.03) < 1e-9 && Math.abs(e.maxCost - 0.0375) < 1e-9);

  const a = await conn.recordUsage(r, { prompt_tokens: 1000, completion_tokens: 100 });
  const b = await conn.recordUsage(r, { prompt_tokens: 2000, completion_tokens: 50, cost: 0.01 }, 'builder');
  const sum = conn.addUsage(a, b);
  assert.equal(sum.in, 3000);
  assert.ok(Math.abs(sum.cost - (0.0045 + 0.01)) < 1e-9);
  const u = await conn.usageSummary();
  assert.equal(u.today.requests, 2);
  assert.equal(u.today.in, 3000);
  assert.equal(u.topModels[0][0], 'a/smart');
  assert.deepEqual(conn.chatUsage([{ usage: a }, {}, { usage: b }]).in, 3000);
  assert.equal(conn.fmtCost(0.0045), '$0.0045');
  assert.equal(conn.fmtTokens(12345), '12k');
  assert.ok(p);
});

test('streamChat reports usage and retries without stream_options when refused', async () => {
  const { streamChat } = await import('../www/kernel/llm.js');
  let n = 0;
  routes = { '/chat/completions': (u, o) => {
    n++;
    const body = JSON.parse(o.body);
    if (body.stream_options) return json({ error: { message: 'Unrecognized request argument: stream_options' } }, 400);
    const sse = 'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\ndata: [DONE]\n\n';
    return new Response(sse, { status: 200 });
  } };
  const out = [];
  for await (const c of streamChat({ apiBase: 'http://x/v1', apiKey: 'k', model: 'm', messages: [], params: { stream_options: { include_usage: true } } })) out.push(c);
  assert.equal(n, 2);
  assert.deepEqual(out, [{ content: 'Hi' }, { usage: { prompt_tokens: 5, completion_tokens: 1 } }]);
});
