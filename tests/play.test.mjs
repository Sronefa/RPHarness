// Voice text, expression choice, CHARX and V3 assets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readable, pieces } from '../www/default-workspace/packs/voice/core.js';
import { guess, pick } from '../www/default-workspace/packs/sprites/core.js';
import { readCard } from '../www/kernel/card.js';
import { zip } from '../www/kernel/zip.js';

test('text for the voice', () => {
  const t = '<style>a{}</style>*She waves.* "Hello **there**," she said. “Come in.”';
  assert.equal(readable(t), 'She waves. "Hello there," she said. “Come in.”');
  assert.equal(readable(t, 'only dialogue'), 'Hello there,\nCome in.');
  assert.equal(readable(t, 'everything but *actions*'), '"Hello there," she said. “Come in.”');
  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
  const p = pieces(long);
  assert.ok(p[0].length < 130 && p.every((x) => x.length <= 380));
  assert.equal(p.join(' '), long);
  assert.deepEqual(pieces('no full stop'), ['no full stop']);
  assert.deepEqual(pieces('...'), []);
});

test('expressions', () => {
  assert.equal(guess('She smiled and laughed, a tear in her eye.', ['neutral', 'happy', 'sad']), 'happy');
  assert.equal(guess('Nothing.', ['happy', 'neutral']), 'neutral');
  assert.equal(guess('He is very jealous of that.', ['neutral', 'jealous']), 'jealous');
  assert.equal(pick('The word is **Sad**.', ['happy', 'sad']), 'sad');
  assert.equal(pick('hm', ['happy']), null);
});

test('CHARX: card, icon, emotions, background; also behind a picture', async () => {
  const card = { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Vi', nickname: 'V', first_mes: 'hi', assets: [
    { type: 'icon', name: 'main', uri: 'embeded://assets/icon/main.png', ext: 'png' }, { type: 'emotion', name: 'Happy', uri: 'embeded://assets/emotion/Happy.webp', ext: 'webp' },
    { type: 'background', name: 'main', uri: 'data:image/png;base64,QUJD', ext: 'png' }, { type: 'icon', name: 'x', uri: 'ccdefault:', ext: 'png' }] } };
  const enc = new TextEncoder();
  const z = new Uint8Array(await zip([{ name: 'card.json', data: enc.encode(JSON.stringify(card)), bytes: enc.encode(JSON.stringify(card)) }, { name: 'assets/icon/main.png', data: enc.encode('ICON'), bytes: enc.encode('ICON') }, { name: 'assets/emotion/Happy.webp', data: enc.encode('EMO'), bytes: enc.encode('EMO') }]));
  const check = (r) => {
    assert.equal(r.card.data.nickname, 'V'); assert.equal(r.avatarBase64, btoa('ICON'));
    assert.deepEqual(r.assets.map((a) => [a.type, a.name, a.ext, atob(a.b64)]), [['icon', 'main', 'png', 'ICON'], ['emotion', 'Happy', 'webp', 'EMO'], ['background', 'main', 'png', 'ABC']]);
  };
  check(await readCard(z));
  const jpg = new Uint8Array(500 + z.length); jpg[0] = 0xff; jpg[1] = 0xd8; jpg.set(z, 500);
  check(await readCard(jpg));
  await assert.rejects(readCard(new Uint8Array([0xff, 0xd8, 1, 2])), /no character card data/);
});
