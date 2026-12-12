import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, DEFAULT_PRESET } from '../www/kernel/preset.js';

test('default preset: main, description, history, card post-history override', () => {
  const card = { data: { name: 'Mira', description: '{{char}} is a mage.', post_history_instructions: 'Stay short, {{user}}.' } };
  const { messages } = buildRequest({ card, settings: { userName: 'Sam' },
    chat: [{ role: 'assistant', content: 'Hi' }, { role: 'user', content: 'Hello' }] });
  assert.match(messages[0].content, /Write Mira's next reply/);
  assert.equal(messages[1].content, 'Mira is a mage.');
  assert.deepEqual(messages.slice(-3).map((m) => m.content), ['Hi', 'Hello', 'Stay short, Sam.']);
});

test('history is trimmed oldest-first to fit the context', () => {
  const chat = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: `msg ${i} ` + 'x'.repeat(350) }));
  const { messages } = buildRequest({ preset: DEFAULT_PRESET, card: { data: { name: 'A' } }, settings: { contextTokens: 1200, maxTokens: 200 }, chat });
  assert.ok(messages.length < 15);
  assert.match(messages.at(-1).content, /^msg 49 /);
});

test('sampler params: preset values, settings override', () => {
  const preset = { ...DEFAULT_PRESET, temperature: 0.7, top_k: 40, openai_max_tokens: 500 };
  assert.deepEqual(buildRequest({ preset, card: { data: {} } }).params, { temperature: 0.7, max_tokens: 500, top_k: 40 });
  assert.equal(buildRequest({ preset, card: { data: {} }, settings: { temperature: 1.2 } }).params.temperature, 1.2);
});
