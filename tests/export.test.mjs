import test from 'node:test';
import assert from 'node:assert/strict';
import { zip, unzip, crc32 } from '../www/kernel/zip.js';
import { cardPng, cardV2, chatToST, chatFromST, fromB64 } from '../www/kernel/export.js';
import { parseCardBytes, pngTextChunks } from '../www/kernel/card.js';
import { withVars, readVars, currentTheme, THEMES } from '../www/kernel/themes.js';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('zip round trip, compressed and stored, UTF-8 names', async () => {
  const big = new TextEncoder().encode('hello world '.repeat(500));
  const files = [
    { name: 'harness.json', bytes: new TextEncoder().encode('{"a":1}') },
    { name: 'characters/mïra/card.json', bytes: big },
    { name: 'characters/mïra/avatar.png', bytes: Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 255) },
  ];
  const z = await zip(files);
  assert.ok(z.length < big.length, 'repetitive text is deflated');
  const back = await unzip(z);
  assert.deepEqual(back.map((f) => f.name), files.map((f) => f.name));
  back.forEach((f, i) => assert.deepEqual(f.bytes, files[i].bytes));
});

test('card PNG export carries V2 and V3 data that the importer reads back', async () => {
  const card = { spec: 'chara_card_v3', data: { name: 'Mira ✨', description: 'A scribe', first_mes: 'Hi {{user}}', alternate_greetings: ['Yo'], extensions: { regex_scripts: [{ scriptName: 'x' }] }, character_book: { entries: [{ keys: ['k'], content: 'c' }] } } };
  // start from a PNG that already has an old card, to check it is replaced
  const old = await cardPng({ data: { name: 'Old' } }, null);
  const png = await cardPng(card, old);
  const chunks = pngTextChunks(png.buffer);
  assert.ok(chunks.chara && chunks.ccv3);
  const v2 = JSON.parse(new TextDecoder().decode(fromB64(chunks.chara)));
  assert.equal(v2.spec, 'chara_card_v2');
  assert.equal(v2.name, 'Mira ✨');
  const parsed = parseCardBytes(png.buffer);
  assert.equal(parsed.card.data.name, 'Mira ✨');
  assert.equal(parsed.card.data.extensions.regex_scripts.length, 1);
  assert.equal(parsed.card.data.character_book.entries.length, 1);
  assert.equal(cardV2(card).data.first_mes, 'Hi {{user}}');
});

test('SillyTavern chat export and import round trip', () => {
  const msgs = [
    { role: 'assistant', content: 'Hello', swipes: ['Hello', 'Hey'], swipe: 0, ts: 1700000000000 },
    { role: 'user', content: 'Hi', ts: 1700000001000 },
    { role: 'assistant', content: 'How are you?', reasoning: 'think', ts: 1700000002000 },
  ];
  const text = chatToST(msgs, { userName: 'Sam', charName: 'Mira', vars: { mood: 'happy' } });
  const lines = text.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].character_name, 'Mira');
  assert.equal(lines[1].mes, 'Hello');
  assert.equal(lines[2].is_user, true);
  assert.equal(lines[2].name, 'Sam');
  const back = chatFromST(text);
  assert.deepEqual(back.vars, { mood: 'happy' });
  assert.deepEqual(back.msgs.map((m) => [m.role, m.content]), msgs.map((m) => [m.role, m.content]));
  assert.deepEqual(back.msgs[0].swipes, ['Hello', 'Hey']);
  assert.equal(back.msgs[2].reasoning, 'think');
});

test('themes replace only the :root colours and keep extra CSS', () => {
  const css = ':root {\n  --bg: #000;\n  --font-size: 18px;\n}\n.msg { border: 1px solid red; }\n';
  const out = withVars(css, THEMES.Sepia);
  assert.match(out, /\.msg \{ border: 1px solid red; \}/);
  assert.equal(readVars(out)['--font-size'], '18px');
  assert.equal(readVars(out)['--bg'], THEMES.Sepia['--bg']);
  assert.equal(currentTheme(out), 'Sepia');
  assert.equal(currentTheme(css), null);
});
