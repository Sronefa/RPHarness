// SillyTavern character card import: PNG (tEXt "ccv3" or "chara", base64 JSON) or JSON.
// Normalises V1, V2 and V3 cards to the V2/V3 "data" shape.

const FIELDS = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example',
  'creator_notes', 'system_prompt', 'post_history_instructions', 'alternate_greetings', 'tags',
  'creator', 'character_version', 'extensions', 'character_book', 'group_only_greetings'];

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
