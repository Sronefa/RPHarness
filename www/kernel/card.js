// SillyTavern character card import: PNG (tEXt "ccv3" or "chara", base64 JSON) or JSON.
// CHARX (a zip with card.json and pictures) goes through readCard, which also returns the assets.
// Normalises V1, V2 and V3 cards to the V2/V3 "data" shape.

import { unzip } from './zip.js';

const FIELDS = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example',
  'creator_notes', 'system_prompt', 'post_history_instructions', 'alternate_greetings', 'tags',
  'creator', 'character_version', 'extensions', 'character_book', 'group_only_greetings',
  'nickname', 'assets', 'source', 'creation_date', 'modification_date', 'creator_notes_multilingual'];

function b64ToUtf8(b64) {
  const bin = atob(b64.trim());
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function pngTextChunks(buf) {
  const u8 = new Uint8Array(buf);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((b, i) => u8[i] === b)) throw new Error('Not a PNG file');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = {};
  let i = 8;
  while (i + 8 <= u8.length) {
    const len = dv.getUint32(i);
    const type = String.fromCharCode(...u8.subarray(i + 4, i + 8));
    if (type === 'tEXt') {
      const body = u8.subarray(i + 8, i + 8 + len);
      const z = body.indexOf(0);
      const key = new TextDecoder('latin1').decode(body.subarray(0, z));
      out[key.toLowerCase()] = new TextDecoder('latin1').decode(body.subarray(z + 1));
    }
    if (type === 'IEND') break;
    i += 12 + len;
  }
  return out;
}

export function normalizeCard(json) {
  const isWrapped = json && typeof json.data === 'object' && json.spec;
  const src = isWrapped ? json.data : json; // V1 cards are flat
  const data = {};
  for (const f of FIELDS) if (src[f] !== undefined) data[f] = src[f];
  // V1 field names
  if (data.description === undefined && src.char_persona) data.description = src.char_persona;
  if (data.first_mes === undefined && src.char_greeting) data.first_mes = src.char_greeting;
  if (data.mes_example === undefined && src.example_dialogue) data.mes_example = src.example_dialogue;
  if (data.scenario === undefined && src.world_scenario) data.scenario = src.world_scenario;
  if (!data.name && src.char_name) data.name = src.char_name;
  data.name ||= 'Unnamed';
  data.alternate_greetings ||= [];
  data.extensions ||= {};
  return { spec: isWrapped ? json.spec : 'chara_card_v1', data };
}

/** @returns {{card:{spec,data}, avatarBase64:string|null}} */
export function parseCardBytes(buf, fileName = '') {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0x89 && u8[1] === 0x50) {
    const t = pngTextChunks(buf);
    const raw = t.ccv3 || t.chara;
    if (!raw) throw new Error('This PNG has no character card data');
    const card = normalizeCard(JSON.parse(b64ToUtf8(raw)));
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return { card, avatarBase64: btoa(s) };
  }
  const text = new TextDecoder().decode(u8);
  return { card: normalizeCard(JSON.parse(text)), avatarBase64: null, fileName };
}

const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const IMG = /^(png|jpe?g|webp|gif|avif)$/i;

/**
 * Like parseCardBytes, plus CHARX files and the pictures of V3 cards.
 * @returns {{card, avatarBase64, assets: {type:string, name:string, ext:string, b64:string}[]}} type: "emotion", "background", "icon", "user_icon"...
 */
export async function readCard(buf, fileName = '') {
  const u8 = new Uint8Array(buf);
  const isPng = u8[0] === 0x89 && u8[1] === 0x50;
  let out, embedded; // embedded: asset path → base64
  if (isPng) {
    out = parseCardBytes(buf, fileName);
    embedded = new Map(Object.entries(pngTextChunks(buf)).filter(([k]) => k.startsWith('chara-ext-asset_')).map(([k, v]) => [k.slice(16).replace(/^:/, ''), v]));
  } else if (u8[0] === 0x50 || u8[0] === 0xff) { // a zip, or a JPEG with a zip behind it
    let files;
    try { files = await unzip(u8); } catch (e) { throw new Error(u8[0] === 0xff ? 'This picture has no character card data' : `Not a character file (${e.message})`); }
    const json = files.find((f) => f.name === 'card.json');
    if (!json) throw new Error('This file has no card.json inside');
    out = { card: normalizeCard(JSON.parse(new TextDecoder().decode(json.bytes))), avatarBase64: null };
    embedded = new Map(files.map((f) => [f.name.toLowerCase(), toB64(f.bytes)]));
  } else { out = parseCardBytes(buf, fileName); embedded = new Map(); }

  const assets = [];
  for (const a of out.card.data.assets || []) {
    const uri = String(a.uri || '');
    let b64 = null, ext = String(a.ext || '').replace(/^\./, '').toLowerCase();
    if (/^embed+ed:\/\//i.test(uri)) b64 = embedded.get(uri.replace(/^embed+ed:\/\//i, '').toLowerCase()); // the spec itself spells it "embeded"
    else if (uri.startsWith('__asset:')) b64 = embedded.get(uri.slice(8).toLowerCase());
    else { const m = uri.match(/^data:image\/(\w+)[^,]*;base64,(.*)$/s); if (m) { b64 = m[2]; ext ||= m[1]; } }
    if (!b64) continue;
    if (!IMG.test(ext)) ext = (uri.split('.').pop() || '').toLowerCase();
    if (IMG.test(ext)) assets.push({ type: String(a.type || 'other'), name: String(a.name || 'main'), ext: ext === 'jpeg' ? 'jpg' : ext, b64 });
  }
  const icon = assets.find((a) => a.type === 'icon' && a.name === 'main') || assets.find((a) => a.type === 'icon');
  if (!out.avatarBase64 && icon) out.avatarBase64 = icon.b64;
  delete out.card.data.assets; // they live as files in the character's folder from here on
  return { ...out, assets };
}
