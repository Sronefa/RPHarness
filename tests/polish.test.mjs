// Links to card sites, the doctor, formulas, sync.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLink, download } from '../www/kernel/links.js';
import { checkCard, checkPreset, checkBook } from '../www/kernel/doctor.js';
import { takeMath } from '../www/kernel/render.js';
import { parseChanges } from '../www/kernel/device.js';
import { DEFAULT_PRESET } from '../www/kernel/preset.js';

test('links are recognised', () => {
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  const is = (u, e) => assert.deepEqual(parseLink(u), e, u);
  is('https://chub.ai/characters/anon/mira-1', { site: 'chub', kind: 'characters', id: 'anon/mira-1' });
  is('www.characterhub.org/characters/anon/mira?x=1', { site: 'chub', kind: 'characters', id: 'anon/mira' });
  is('https://chub.ai/lorebooks/anon/sea', { site: 'chub', kind: 'lorebooks', id: 'anon/sea' });
  is(`https://janitorai.com/characters/${id}_character-mira`, { site: 'janitor', id });
  is(`https://realm.risuai.net/character/${id}`, { site: 'risu', id });
  is('https://aicharactercards.com/character-cards/a/b/', { site: 'aicc', id: 'a/b' });
  is('https://example.com/x.png', { site: 'file', id: 'https://example.com/x.png' });
  assert.equal(parseLink('hello'), null); assert.equal(parseLink('javascript:alert(1)'), null); assert.equal(parseLink('https://chub.ai/'), null);
});

test('a Chub character is two requests', async () => {
  const calls = [], real = globalThis.fetch;
  globalThis.fetch = async (u) => { calls.push(u); return u.includes('/api/characters/') ? new Response('{"node":{"max_res_url":"https://avatars.charhub.io/x.png"}}') : new Response(new Uint8Array([1, 2, 3])); };
  try {
    const r = await download('https://chub.ai/characters/anon/mira');
    assert.deepEqual([...r.bytes], [1, 2, 3]); assert.deepEqual(calls, ['https://api.chub.ai/api/characters/anon/mira', 'https://avatars.charhub.io/x.png']);
    globalThis.fetch = async () => new Response('', { status: 404 });
    await assert.rejects(download('https://chub.ai/characters/anon/mira'), /not found/);
  } finally { globalThis.fetch = real; }
});

const texts = (l) => l.map((x) => x.text).join('\n');
test('card doctor', () => {
  const good = { data: { name: 'Mira', description: 'A sailor who trusts {{user}}.', first_mes: '*She waves.* "Hi."', mes_example: '<START>\n{{char}}: Hi', extensions: {} } };
  assert.deepEqual(checkCard(good), []);
  const d = { name: 'Mira', description: 'Sam is her friend. {{nonsense}}', first_mes: '*She waves. {{user}} says hello.', mes_example: 'Mira: Hi', system_prompt: 'Be her.', extensions: { regex_scripts: [{ scriptName: 'x', findRegex: '/(/g' }] }, character_book: { entries: [{ keys: [], content: 'x', enabled: true }] } };
  const card = { data: d }, l = checkCard(card, { userName: 'Sam' });
  for (const re of [/names "Sam"/, /nonsense/, /not closed, so/, /acts for you/, /no <START>/, /replaces your preset/, /pattern of "x"/, /never fire/]) assert.match(texts(l), re);
  for (const f of l) f.fix?.();
  assert.equal(d.description, '{{user}} is her friend. {{nonsense}}'); assert.match(d.mes_example, /^<START>/); assert.match(d.system_prompt, /{{original}}/);
  assert.match(texts(checkCard({ data: { name: 'X' } })), /no first message[\s\S]*no description/);
});

test('preset doctor', () => {
  assert.deepEqual(checkPreset(structuredClone(DEFAULT_PRESET)).filter((x) => x.level === 'problem'), []);
  const p = structuredClone(DEFAULT_PRESET);
  p.temperature = 1.9; p.openai_max_tokens = 9000; p.openai_max_context = 10000;
  const main = p.prompts.find((x) => x.identifier === 'main'); main.content = '{{getvar::mood}} {{char';
  const l = checkPreset(p);
  assert.match(texts(l), /half or more/); assert.match(texts(l), /Temperature 1.9/); assert.match(texts(l), /sets mood/); assert.match(texts(l), /not closed with/);
});

test('lorebook doctor', () => {
  const l = checkBook({ entries: { 0: { uid: 0, key: ['he'], content: 'x', comment: 'A' }, 1: { uid: 1, key: [], content: 'x', comment: 'B' }, 2: { uid: 2, key: ['/a(/i'], content: '', comment: 'C' } } });
  assert.match(texts(l), /never fire.*B/); assert.match(texts(l), /very short.*A/); assert.match(texts(l), /broken pattern in C/);
});

test('formulas are found, prices are not', () => {
  const m = (t) => takeMath(t)[1].map((x) => x.tex);
  assert.deepEqual(m('A $$x^2$$ and \\(a_b\\) and $E=mc^2$.'), ['x^2', 'a_b', 'E=mc^2']);
  assert.deepEqual(m('It costs $5, or $10 for two. $ 3 = x $'), []);
  assert.deepEqual(m('`$x^2$` and\n```js\n$a_b$\n```'), []);
  assert.deepEqual(m('```latex\n\\frac{1}{2}\n```'), ['\\frac{1}{2}']);
  assert.equal(takeMath('`$x^2$` $5')[0], '`$x^2$` $5');
});

test('sync reads what git changed', () => {
  assert.deepEqual(parseChanges(['M\tharness.json', 'A\tchats/a b/c.jsonl', 'D\tworlds/x.json', 'M\tsecrets.json', 'A\t../../evil']),
    [{ gone: false, path: 'harness.json' }, { gone: false, path: 'chats/a b/c.jsonl' }, { gone: true, path: 'worlds/x.json' }]);
});
