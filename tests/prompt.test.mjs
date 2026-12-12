import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages, macros } from '../www/kernel/prompt.js';

test('macros replace char and user', () => {
  assert.equal(macros('{{char}} waves at {{user}} <BOT>', { char: 'Mira', user: 'Sam' }), 'Mira waves at Sam Mira');
  assert.match(macros('{{roll:1d6}}', { char: '', user: '' }), /^[1-6]$/);
});

test('buildMessages: system first, history, post-history last', () => {
  const card = { data: { name: 'Mira', description: '{{char}} is a mage.', post_history_instructions: 'Stay short.' } };
  const out = buildMessages({ card, settings: { userName: 'Sam', mainPrompt: 'Play {{char}}.' },
    history: [{ role: 'assistant', content: 'Hi' }, { role: 'user', content: 'Hello' }] });
  assert.equal(out[0].role, 'system');
  assert.match(out[0].content, /Play Mira\.\n\nMira is a mage\./);
  assert.deepEqual(out.slice(1, 3).map((m) => m.role), ['assistant', 'user']);
  assert.deepEqual(out.at(-1), { role: 'system', content: 'Stay short.' });
});

test('buildMessages trims oldest history to fit context', () => {
  const history = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: `msg ${i} ` + 'x'.repeat(350) }));
  const out = buildMessages({ card: { data: { name: 'A' } }, settings: { contextTokens: 1200, maxTokens: 200 }, history });
  assert.ok(out.length < 15);
  assert.match(out.at(-1).content, /^msg 49 /);
});
