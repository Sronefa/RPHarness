import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMacros } from '../www/kernel/macros.js';
import { applyRegex, runRegexScript, PLACEMENT } from '../www/kernel/regex.js';
import { activateWorldInfo, normalizeBook } from '../www/kernel/worldinfo.js';
import { buildRequest, DEFAULT_PRESET } from '../www/kernel/preset.js';

test('variables: setvar then getvar in one pass, globals persist', () => {
  const vars = { local: {}, global: {} };
  const out = evaluateMacros('{{getvar::x}}|{{setvar::x::5}}{{setglobalvar::theme::Nord}}{{incvar::x}}|{{getvar::x}}', { vars });
  assert.equal(out, '|6|6'); // document order, like ST's current engine
  assert.equal(vars.global.theme, 'Nord');
  assert.equal(evaluateMacros('{{getglobalvar::theme}}', { vars }), 'Nord');
});

test('nested macros, scoped if/else, shorthands, unknown kept', () => {
  const vars = { local: { b: 'B' }, global: { flag: 'on' } };
  const env = { char: 'Mira', description: 'desc' };
  assert.equal(evaluateMacros('{{setvar::a::{{noop}}}}[{{getvar::a}}]{{setvar::c::x{{getvar::b}}y}}{{getvar::c}}', { vars, env }), '[]xBy');
  assert.equal(evaluateMacros('{{if $flag}}\n  yes {{char}}\n{{else}}no{{/if}}', { vars, env }), 'yes Mira');
  assert.equal(evaluateMacros('{{if !.missing}}none{{/if}}{{if description}}D{{/if}}', { vars, env }), 'noneD');
  assert.equal(evaluateMacros('{{.n = 2}}{{.n++}}{{.n}} {{.n >= 3}}', { vars }), '33 true');
  assert.equal(evaluateMacros('{{Unknown thing {{char}}}}', { env }), '{{Unknown thing Mira}}');
  assert.equal(evaluateMacros('a {{trim}}\n b {{/trim}}c', {}), 'a bc');
});

test('trim, noop, comments, random, roll, char/user', () => {
  const env = { char: 'Mira', user: 'Sam' };
  assert.equal(evaluateMacros('a\n\n{{trim}}\nb{{noop}}{{// hidden }}', { env }), 'ab');
  assert.match(evaluateMacros('{{random::x::y}}', {}), /^[xy]$/);
  assert.match(evaluateMacros('{{random:a, b}}', {}), /^[ab]$/);
  assert.match(evaluateMacros('{{roll:2d6}}', {}), /^([2-9]|1[0-2])$/);
  assert.equal(evaluateMacros('{{Char}} and {{user}} <USER>', { env }), 'Mira and Sam Sam');
});

test('regex: groups, {{match}}, trimStrings, macros in replacement', () => {
  const s = { findRegex: '/<b>(.*?)<\\/b>/g', replaceString: '[$1|{{match}}|{{getglobalvar::c}}]', trimStrings: ['x'], placement: [2], markdownOnly: true };
  const macro = (t) => evaluateMacros(t, { vars: { local: {}, global: { c: 'red' } } });
  assert.equal(runRegexScript(s, '<b>axb</b>', macro), '[ab|<b>ab</b>|red]');
});

test('regex: display-only vs prompt-only vs stored, depth limits', () => {
  const scripts = [
    { findRegex: '/A/g', replaceString: 'D', placement: [2], markdownOnly: true },
    { findRegex: '/A/g', replaceString: 'P', placement: [2], promptOnly: true, maxDepth: 0 },
    { findRegex: '/B/g', replaceString: 'S', placement: [2] },
    { findRegex: '/B/g', replaceString: 'U', placement: [1] },
  ];
  assert.equal(applyRegex(scripts, 'AB', PLACEMENT.AI_OUTPUT, { isMarkdown: true }), 'DB');
  assert.equal(applyRegex(scripts, 'AB', PLACEMENT.AI_OUTPUT, { isPrompt: true, depth: 0 }), 'PB');
  assert.equal(applyRegex(scripts, 'AB', PLACEMENT.AI_OUTPUT, { isPrompt: true, depth: 1 }), 'AB');
  assert.equal(applyRegex(scripts, 'AB', PLACEMENT.AI_OUTPUT, {}), 'AS');
});

test('world info: keys, secondary logic, constant, positions', () => {
  const book = normalizeBook({ entries: {
    0: { uid: 0, key: ['dragon'], content: 'Dragons breathe fire.', order: 10, position: 0 },
    1: { uid: 1, key: ['castle'], keysecondary: ['night'], selective: true, selectiveLogic: 3, content: 'Castle at night.', position: 1 },
    2: { uid: 2, key: [], constant: true, content: 'Always here.', order: 1, position: 0 },
    3: { uid: 3, key: ['/sw(or)d/i'], content: 'Sword lore.', position: 4, depth: 2, role: 1 },
  } });
  const wi = activateWorldInfo({ books: [book], messages: ['A Dragon flies over the castle', 'it is day. SWORD'] });
  assert.deepEqual(wi.before, ['Always here.', 'Dragons breathe fire.']);
  assert.deepEqual(wi.after, []);
  assert.deepEqual(wi.depth.map((x) => [x.content, x.depth, x.role]), [['Sword lore.', 2, 'user']]);
});

test('card book (V2 array) is normalised', () => {
  const b = normalizeBook({ entries: [{ keys: ['k'], content: 'c', enabled: true, insertion_order: 5, position: 'after_char', extensions: {} }] });
  assert.equal(b.entries[0].position, 1);
  assert.equal(b.entries[0].order, 5);
});

test('preset assembly: order, toggles, absolute injections, markers, setvar', () => {
  const preset = {
    ...DEFAULT_PRESET,
    prompts: [
      { identifier: 'vars', role: 'system', content: '{{setvar::mood::calm}}' },
      { identifier: 'main', role: 'system', content: 'Main for {{char}}, mood {{getvar::mood}}.' },
      { identifier: 'off', role: 'system', content: 'DISABLED' },
      { identifier: 'charDescription', marker: true },
      { identifier: 'chatHistory', marker: true },
      { identifier: 'inj', role: 'user', content: 'Injected at depth 1', injection_position: 1, injection_depth: 1 },
      { identifier: 'tail', role: 'system', content: 'After history' },
    ],
    prompt_order: [{ character_id: 100001, order: [
      { identifier: 'vars', enabled: true }, { identifier: 'main', enabled: true }, { identifier: 'off', enabled: false },
      { identifier: 'charDescription', enabled: true }, { identifier: 'chatHistory', enabled: true },
      { identifier: 'inj', enabled: true }, { identifier: 'tail', enabled: true },
    ] }],
    new_chat_prompt: '[Start]',
  };
  const card = { data: { name: 'Mira', description: '{{char}} is a mage.' } };
  const chat = [{ role: 'assistant', content: 'Hi' }, { role: 'user', content: 'Hello' }];
  const vars = { local: {}, global: {} };
  const { messages, params } = buildRequest({ preset, card, settings: { userName: 'Sam' }, chat, vars });
  assert.deepEqual(messages.map((m) => m.content), [
    'Main for Mira, mood calm.', 'Mira is a mage.', '[Start]', 'Hi', 'Injected at depth 1', 'Hello', 'After history',
  ]);
  assert.equal(vars.local.mood, 'calm');
  assert.equal(params.temperature, 1);
});
