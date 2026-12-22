// Everyday roleplay (M8) and the lorebook engine: timed effects, groups, recursion, decorators,
// author's note, personas, branches, group chats.
import test from 'node:test';
import assert from 'node:assert/strict';

const files = new Map();
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.Capacitor = { isNativePlatform: () => true, convertFileSrc: (u) => u, Plugins: { Filesystem: {
  async readFile({ path }) { if (!files.has(path)) throw new Error('missing'); return { data: files.get(path) }; },
  async writeFile({ path, data }) { files.set(path, data); },
  async readdir({ path }) {
    const pre = path.replace(/\/$/, '') + '/', seen = new Map();
    for (const k of files.keys()) if (k.startsWith(pre)) { const [n, ...rest] = k.slice(pre.length).split('/'); seen.set(n, rest.length > 0); }
    return { files: [...seen].map(([name, d]) => ({ name, type: d ? 'directory' : 'file' })) };
  },
  async deleteFile({ path }) { if (!files.delete(path)) throw new Error('no'); },
  async rmdir({ path }) { for (const k of [...files.keys()]) if (k.startsWith(path + '/')) files.delete(k); },
  async getUri({ path }) { return { uri: path }; },
} } };

const wi = await import('../www/kernel/worldinfo.js');
const { buildRequest, SRC } = await import('../www/kernel/preset.js');
const personas = await import('../www/kernel/personas.js');
const chats = await import('../www/kernel/chats.js');
const groups = await import('../www/kernel/groups.js');
const store = await import('../www/kernel/store.js');

const book = (...entries) => wi.normalizeBook({ name: 'B', entries: Object.fromEntries(entries.map((e, i) => [i, { uid: i, comment: e.c || `e${i}`, content: e.c || `e${i}`, ...e }])) });
const fire = (b, messages, o = {}) => wi.activateWorldInfo({ books: [b], messages, ...o });
const names = (r) => r.fired.map((e) => e.name).sort();
const chat = (n, f = {}) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x', ...(f[i] || {}) }));

test('sticky and cooldown follow the chat (so swipes and branches are right)', () => {
  const b = book({ c: 'storm', key: ['storm'], sticky: 3, cooldown: 2 });
  const first = fire(b, [{ role: 'user', content: 'a storm' }]);
  assert.deepEqual(first.timed, ['B|0']);
  const at = (n) => fire(b, chat(n, { 1: { wi: ['B|0'] } }), { scanDepth: 1 });
  assert.deepEqual(names(at(3)), ['storm']);
  assert.match(at(3).fired[0].why, /sticky/);
  assert.deepEqual(at(3).timed, [], 'carried over, not triggered again');
  const rest = fire(b, [...chat(4, { 1: { wi: ['B|0'] } }), { role: 'user', content: 'storm' }]);
  assert.deepEqual(names(rest), []);
  assert.match(rest.inactive[0].why, /cooling down/);
  assert.deepEqual(names(fire(b, [...chat(6, { 1: { wi: ['B|0'] } }), { role: 'user', content: 'storm' }])), ['storm']);
});

test('delay, character filter and triggers', () => {
  const b = book({ c: 'late', constant: true, delay: 5 }, { c: 'mira', constant: true, characterFilter: { names: ['Mira'] } }, { c: 'notmira', constant: true, characterFilter: { isExclude: true, names: ['mira'] } }, { c: 'cont', constant: true, triggers: ['continue'] });
  assert.deepEqual(names(fire(b, chat(2), { character: { name: 'Mira' } })), ['mira']);
  assert.deepEqual(names(fire(b, chat(6), { character: { name: 'Bo' }, type: 'continue' })), ['cont', 'late', 'notmira']);
});

test('inclusion groups keep one entry', () => {
  const over = book({ c: 'a', key: ['k'], group: 'g', order: 1, groupOverride: true }, { c: 'b', key: ['k'], group: 'g', order: 9, groupOverride: true });
  assert.deepEqual(names(fire(over, ['k'])), ['b']);
  const score = book({ c: 'one', key: ['k', 'z'], group: 'g', useGroupScoring: true }, { c: 'two', key: ['k', 'l'], group: 'g', useGroupScoring: true });
  assert.deepEqual(names(fire(score, ['k l'])), ['two']);
  const luck = book({ c: 'no', key: ['k'], group: 'g', groupWeight: 0 }, { c: 'yes', key: ['k'], group: 'g', groupWeight: 100 });
  for (let i = 0; i < 20; i++) assert.equal(fire(luck, ['k']).fired.length, 1);
});

test('recursion: other entries trigger, exclude, prevent, delay', () => {
  const b = book({ c: 'castle has a dragon', key: ['castle'] }, { c: 'dragon eats gold', key: ['dragon'] }, { c: 'gold shines', key: ['gold'], excludeRecursion: true }, { c: 'only later', key: ['castle'], delayUntilRecursion: true });
  assert.equal(fire(b, ['the castle']).fired.length, 1);
  assert.deepEqual(names(fire(b, ['the castle'], { recursive: true })), ['castle has a dragon', 'dragon eats gold', 'only later']);
  const stop = book({ c: 'castle has a dragon', key: ['castle'], preventRecursion: true }, { c: 'd', key: ['dragon'] });
  assert.equal(fire(stop, ['castle'], { recursive: true }).fired.length, 1);
});

test('V3 decorators', () => {
  const b = book({ content: '@@depth 2\n@@role assistant\ntext', constant: true }, { content: '@@dont_activate\nno', constant: true }, { content: '@@activate\nyes', key: ['zzz'] },
    { content: '@@activate_only_after 3\nlate', constant: true }, { content: '@@unknown x\n@@@scan_depth 0\nfallback', key: ['hi'] });
  const r = fire(b, ['hi']);
  assert.deepEqual(r.depth.map((x) => [x.content, x.depth, x.role]), [['text', 2, 'assistant']]);
  assert.deepEqual(r.before, ['yes']);
});

test('card entries keep every field when edited', () => {
  const cardBook = { entries: [{ keys: ['a'], content: 'c', enabled: true, insertion_order: 7, extensions: { sticky: 4, foreign: 1 } }] };
  const raw = cardBook.entries[0];
  assert.equal(wi.readEntry(raw, 0, true).sticky, 4);
  wi.writeField(raw, 'cooldown', 3, true); wi.writeField(raw, 'disable', true, true); wi.writeField(raw, 'position', 1, true);
  assert.deepEqual([raw.extensions.cooldown, raw.enabled, raw.position, raw.extensions.foreign], [3, false, 'after_char', 1]);
  assert.equal(wi.addEntry(cardBook, { key: ['n'], content: 'new', constant: true }), '1');
  assert.equal(wi.readEntry(cardBook.entries[1], 1, true).constant, true);
  assert.throws(() => wi.writeField(raw, 'nope', 1), /Unknown lorebook field/);
});

test("author's note, character's note, persona depth, outlets, steering, sources", () => {
  const b = book({ c: 'above', constant: true, position: 2 }, { c: 'out', constant: true, position: 7, outletName: 'here' });
  const { messages } = buildRequest({ books: [b], card: { data: { name: 'Mira', description: 'D {{outlet::here}}', extensions: { depth_prompt: { prompt: 'CN', depth: 1 } } } },
    settings: { userName: 'Sam', persona: 'P', personaPosition: 'depth', personaDepth: 0 }, chat: [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }], note: { text: 'NOTE', depth: 1 }, steer: 'STEER' });
  const text = messages.map((m) => m.content);
  assert.ok(text.includes('D out'));
  assert.ok(text.includes('above\nNOTE\nCN'), text.join('|'));
  assert.equal(messages.filter((m) => m.content === 'P').length, 1);
  assert.ok(text.indexOf('STEER') > text.indexOf('two'));
  assert.match(messages.find((m) => m.content === 'two')[SRC], /Chat #1/);
  assert.ok(!JSON.stringify(messages).includes('Chat #'), 'sources are never sent');
  const imp = buildRequest({ card: { data: { name: 'Mira' } }, settings: { userName: 'Sam' }, chat: [], type: 'impersonate' }).messages.at(-1);
  assert.match(imp.content, /Write Sam's next message/);
});

test('personas: migration, scopes, removal', async () => {
  files.clear();
  await personas.load({ userName: 'Sam', persona: 'A pilot' });
  assert.deepEqual([personas.current().name, personas.current().description], ['Sam', 'A pilot']);
  const k = await personas.savePersona({ name: 'Kay', description: 'Thief', position: 'depth' });
  await personas.use(k.id, { charId: 'mira' });
  assert.equal(personas.current({ charId: 'mira', chatId: 'c' }).id, 'kay');
  await personas.use('me', { charId: 'mira', chatId: 'c' });
  assert.equal(personas.current({ charId: 'mira', chatId: 'c' }).id, 'me');
  assert.equal(personas.toSettings(k).personaPosition, 'depth');
  await personas.removePersona('kay');
  assert.equal(personas.source({ charId: 'mira' }), 'default');
  await assert.rejects(personas.removePersona('me'));
});

test('branches copy messages and side data; tree and search', async () => {
  files.clear();
  const msgs = [{ role: 'user', content: 'Hello harbor' }, { role: 'assistant', content: 'Two' }, { role: 'user', content: 'Three' }];
  await store.saveChat('mira', '2026-01-01T10-00-00-000Z', msgs);
  await store.saveChatVars('mira', '2026-01-01T10-00-00-000Z', { hp: 3 });
  const id = await chats.branch('mira', '2026-01-01T10-00-00-000Z', msgs, 1);
  assert.equal((await store.loadChat('mira', id)).length, 2);
  assert.deepEqual(await store.loadChatVars('mira', id), { hp: 3 });
  const tree = await chats.chatTree('mira');
  assert.deepEqual(tree.map((c) => c.depth), [0, 1]);
  assert.equal((await chats.search('HARBOR', ['mira'])).length, 2);
  await chats.removeChat('mira', id);
  assert.equal((await chats.chatTree('mira')).length, 1);
  assert.equal(chats.titleFrom('*She waves* "Hi there"'), 'She waves Hi there');
});

test('group chats: greetings, who speaks, presence', async () => {
  files.clear();
  const card = (name, extra = {}) => ({ data: { name, first_mes: `{{char}} waves`, extensions: { talkativeness: 0 }, ...extra } });
  const a = await store.saveCharacter({ card: card('Ann Lee') }), b = await store.saveCharacter({ card: card('Bo', { group_only_greetings: ['Group hi'] }) }), c = await store.saveCharacter({ card: card('Cy') });
  const id = await groups.save({ name: 'Crew', members: [a, b, c], muted: [c], presence: true });
  assert.ok(groups.isGroupId(id));
  const g = await groups.load(id);
  const msgs = await store.loadChat(id, await groups.newChat(g));
  assert.deepEqual(msgs.map((m) => [m.name, m.content]), [['Ann Lee', 'Ann Lee waves'], ['Bo', 'Group hi']]);
  const say = (content) => [{ role: 'user', content }];
  assert.deepEqual(groups.pickSpeakers(g, say('Bo, ask Ann'), () => 0.9), [b, a]);
  assert.equal(groups.pickSpeakers(g, say('hm'), () => 0.9).length, 1);
  assert.deepEqual(groups.pickSpeakers({ ...g, cards: g.cards, strategy: 'list' }, say('hm')), [a, b]);
  assert.deepEqual(groups.pickSpeakers({ ...g, cards: g.cards, strategy: 'pooled' }, [...say('hm'), { role: 'assistant', charId: a }]), [b]);
  assert.equal(groups.seenBy(g, c, [{ content: 's', present: [a, b] }, { content: 't' }]).length, 1);
  const { messages } = buildRequest({ card: g.cards.get(b), settings: { userName: 'Sam' }, chat: msgs, group: { names: ['Ann Lee', 'Bo'] } });
  assert.ok(messages.some((m) => m.content === 'Ann Lee: Ann Lee waves'));
  assert.match(messages.at(-1).content, /only as Bo/);
});

test('builder tools: lore and character_save', async () => {
  files.clear();
  const { createTools } = await import('../www/kernel/tools.js');
  const S = { settings: { activeWorlds: [] } };
  const t = await createTools({ ui: { S } });
  const run = (n, a) => (t.tools || t.defs || t)[n] ? (t.tools || t.defs || t)[n].run(a) : t.run(n, a);
  assert.match(await run('character_save', { fields: { name: 'Mira', description: 'x' } }), /Created Mira/);
  assert.match(await run('lore', { action: 'save', book: 'sea', fields: { comment: 'Storm', key: ['storm'], content: 'Wind' } }), /Saved \[0\] Storm/);
  assert.deepEqual(S.settings.activeWorlds, ['sea']);
  assert.match(await run('lore', { action: 'test', book: 'sea', text: 'a storm' }), /fires: Storm/);
  assert.match(await run('lore', { action: 'save', book: 'sea', entry: '0', fields: { nope: 1 } }), /unknown fields nope/);
  assert.match(await run('lore', { action: 'save', book: 'card:mira', fields: { key: ['tea'], content: 'Likes tea' } }), /Saved \[0\]/);
  assert.match(await run('lore', { action: 'list' }), /sea.*\n?card:mira/);
  assert.match(await run('lore', { action: 'delete', book: 'sea', entry: '0' }), /Deleted/);
});
