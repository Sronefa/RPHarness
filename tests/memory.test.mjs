// The memory pack's logic, and the "context" hook's effect on the prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../www/default-workspace/packs/memory/core.js';
const { buildRequest } = await import('../www/kernel/preset.js');
const { normalizeBook } = await import('../www/kernel/worldinfo.js');

const S = { keep: 2, budget: 1000, auto: true, recentScenes: 0 };
const sum = (m, t, x = {}) => { core.setMem(m, { sum: t, hash: core.hash(m.content), ...x }); return m; };
const chat = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `message ${i}` }));

test('summaries replace only older messages that have one', () => {
  const m = chat(6);
  sum(m[0], 'S0'); sum(m[1], 'S1', { long: true }); sum(m[5], 'S5');
  const r = core.build(m, S);
  assert.deepEqual([...r.hide].sort(), [0, 1]);
  assert.match(r.text, /Facts to remember:\n- S1[\s\S]*oldest first:\n- S0/);
  assert.deepEqual(core.pending(m, 2), [2, 3]);
  m[0].content = 'edited';
  assert.equal(core.summary(m[0]), '', 'an edited message needs a new summary');
  assert.ok(!core.build(m, S).hide.has(0));
});

test('budget drops the oldest summaries, never the facts', () => {
  const m = chat(10);
  for (let i = 0; i < 8; i++) sum(m[i], `S${i} ${'x'.repeat(60)}`, { long: i === 0 });
  const r = core.build(m, { ...S, budget: 60 });
  assert.match(r.text, /S0/); assert.match(r.text, /S7/); assert.ok(!/S2/.test(r.text));
});

test('scenes cover their messages and become lore', () => {
  const m = chat(8);
  core.setMem(m[3], { scene: { title: 'Dock', keys: ['harbor'], text: 'They met.' } });
  const r = core.build(m, S);
  assert.deepEqual([...r.hide].sort(), [0, 1, 2, 3]);
  assert.deepEqual(core.pending(m, 2), [4, 5]);
  const b = normalizeBook(r.book);
  const on = (text) => buildRequest({ books: [b], settings: {}, card: { data: { name: 'M' } }, chat: [{ role: 'user', content: text }] }).messages.some((x) => /They met/.test(x.content));
  assert.equal(on('the harbor'), true); assert.equal(on('hello'), false);
  assert.equal(core.build(m, { ...S, recentScenes: 1 }).book.entries[0].constant, true);
});

test('model answers are read with care', () => {
  assert.deepEqual([...core.readSummaries('<think>#1: no</think>Sure!\n#1: Mira left.\n**#2** - Sam stayed\nand cried.\n#9: x', [1, 2])], [[1, 'Mira left.'], [2, 'Sam stayed and cried.']]);
  assert.deepEqual(core.readScene('Here: {"title":"T","keywords":["a"],"memory":"M"} ok'), { title: 'T', keys: ['a'], text: 'M' });
  assert.equal(core.readScene('just text').text, 'just text');
});

test('vectors survive packing; chunks stay small', () => {
  const v = [0.1, -0.5, 0.3], u = core.unpack(core.pack(v));
  assert.ok(Math.abs(core.dot(u, u) - 1) < 0.02);
  assert.ok(core.chunks(`${'word '.repeat(400)}\nend of it all, a longer line here`).every((c) => c.length <= 700));
});

test('injected context goes before the chat and counts in the budget', () => {
  const big = chat(40).map((m) => ({ ...m, content: 'y'.repeat(300) }));
  const base = { settings: { contextTokens: 3000, maxTokens: 200 }, card: { data: { name: 'M' } }, chat: big };
  const a = buildRequest(base), b = buildRequest({ ...base, inject: [{ label: 'Memory', content: 'z'.repeat(3000) }, { content: 'DEEP', depth: 1 }] });
  assert.ok(b.cutMessages > a.cutMessages);
  const i = b.messages.findIndex((m) => m.content.startsWith('zzz'));
  assert.ok(i >= 0 && b.messages.findIndex((m) => m.content.startsWith('yyy')) > i);
  assert.equal(b.messages.at(-2).content, 'DEEP');
});
