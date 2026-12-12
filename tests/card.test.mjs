import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { parseCardBytes, normalizeCard } from '../www/kernel/card.js';

function crc32(buf) { return zlib.crc32(buf); }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function pngWith(entries) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = chunk('IHDR', Buffer.from([0,0,0,1, 0,0,0,1, 8, 2, 0, 0, 0]));
  const texts = entries.map(([k, v]) => chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(v, 'latin1')])));
  return Buffer.concat([sig, ihdr, ...texts, chunk('IEND', Buffer.alloc(0))]);
}
const b64 = (o) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');

test('PNG card prefers ccv3 over chara and keeps UTF-8', () => {
  const v2 = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Old', first_mes: 'hi' } };
  const v3 = { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Mira ✨', first_mes: 'Bonjour, ça va ?', alternate_greetings: ['Yo'] } };
  const { card, avatarBase64 } = parseCardBytes(pngWith([['chara', b64(v2)], ['ccv3', b64(v3)]]));
  assert.equal(card.spec, 'chara_card_v3');
  assert.equal(card.data.name, 'Mira ✨');
  assert.equal(card.data.first_mes, 'Bonjour, ça va ?');
  assert.deepEqual(card.data.alternate_greetings, ['Yo']);
  assert.ok(avatarBase64.length > 10);
});

test('PNG without card data is rejected', () => {
  assert.throws(() => parseCardBytes(pngWith([])), /no character card/);
});

test('V1 flat JSON card is normalised', () => {
  const { card } = parseCardBytes(new TextEncoder().encode(JSON.stringify({ char_name: 'Bob', char_persona: 'grumpy', char_greeting: 'What.' })));
  assert.equal(card.data.name, 'Bob');
  assert.equal(card.data.description, 'grumpy');
  assert.equal(card.data.first_mes, 'What.');
});

test('V2 JSON keeps extensions', () => {
  const c = normalizeCard({ spec: 'chara_card_v2', data: { name: 'A', extensions: { regex_scripts: [1] } } });
  assert.deepEqual(c.data.extensions, { regex_scripts: [1] });
});
