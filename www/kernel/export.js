// Export to SillyTavern formats, SillyTavern chat import, and whole-workspace zip backups.

import { crc32, zip, unzip } from './zip.js';
import { fs } from './fs.js';
import * as device from './device.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

export const toB64 = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const utf8b64 = (text) => toB64(enc.encode(text));

// ---------- character cards ----------
const V1_FIELDS = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example'];

/** SillyTavern-style V2 card: V1 fields at the top level too, for old readers. */
export function cardV2(card) {
  const data = { ...card.data };
  data.alternate_greetings ||= [];
  data.tags ||= [];
  data.extensions ||= {};
  const top = {};
  for (const f of V1_FIELDS) top[f] = data[f] ?? '';
  return { ...top, spec: 'chara_card_v2', spec_version: '2.0', data };
}

export function cardV3(card) {
  const data = { ...card.data };
  data.alternate_greetings ||= [];
  data.group_only_greetings ||= [];
  data.tags ||= [];
  data.extensions ||= {};
  return { spec: 'chara_card_v3', spec_version: '3.0', data };
}

// 1×1 transparent PNG for cards without an avatar (when no canvas is available).
const BLANK_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function placeholderPng(name) {
  try {
    const c = document.createElement('canvas');
    c.width = 400; c.height = 600;
    const g = c.getContext('2d');
    g.fillStyle = '#2a2140'; g.fillRect(0, 0, 400, 600);
    g.fillStyle = '#c58af9'; g.font = 'bold 220px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText((name || '?')[0].toUpperCase(), 200, 300);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  } catch { return fromB64(BLANK_PNG); }
}

function chunk(type, body) {
  const out = new Uint8Array(12 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, body.length);
  out.set(enc.encode(type), 4);
  out.set(body, 8);
  dv.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}
const textChunk = (key, value) => chunk('tEXt', new Uint8Array([...enc.encode(key), 0, ...enc.encode(value)]));

/** Writes the card into a PNG as ST does: tEXt "chara" (V2) and "ccv3" (V3), replacing old ones. */
export async function cardPng(card, avatarBytes) {
  const png = avatarBytes?.length ? avatarBytes : await placeholderPng(card.data.name);
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const keep = [png.subarray(0, 8)];
  let i = 8, iend = null;
  while (i + 8 <= png.length) {
    const len = dv.getUint32(i);
    const type = dec.decode(png.subarray(i + 4, i + 8));
    const whole = png.subarray(i, i + 12 + len);
    if (type === 'IEND') { iend = whole; break; }
    let drop = false;
    if (type === 'tEXt') {
      const body = png.subarray(i + 8, i + 8 + len);
      const key = dec.decode(body.subarray(0, body.indexOf(0))).toLowerCase();
      drop = key === 'chara' || key === 'ccv3';
    }
    if (!drop) keep.push(whole);
    i += 12 + len;
  }
  if (!iend) throw new Error('Avatar is not a valid PNG');
  keep.push(textChunk('chara', utf8b64(JSON.stringify(cardV2(card)))));
  keep.push(textChunk('ccv3', utf8b64(JSON.stringify(cardV3(card)))));
  keep.push(iend);
  const out = new Uint8Array(keep.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of keep) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- chats (SillyTavern .jsonl) ----------
const stDate = (ts) => new Date(ts || Date.now()).toISOString();

export function chatToST(msgs, { userName = 'User', charName = 'Character', vars = {} } = {}) {
  const head = { user_name: userName, character_name: charName, create_date: stDate(msgs[0]?.ts), chat_metadata: { variables: vars } };
  const lines = msgs.map((m) => {
    const user = m.role === 'user';
    const narrator = m.role === 'system';
    // ST marks messages hidden from the prompt with is_system, and /sys notes with extra.type "narrator".
    const o = { name: user ? userName : narrator ? 'System' : charName, is_user: user, is_system: !!m.hidden, send_date: stDate(m.ts), mes: m.content, extra: narrator ? { type: 'narrator' } : {} };
    if (m.reasoning) o.extra.reasoning = m.reasoning;
    if (m.swipes?.length) { o.swipes = m.swipes; o.swipe_id = m.swipe ?? 0; }
    return o;
  });
  return [head, ...lines].map((l) => JSON.stringify(l)).join('\n') + '\n';
}

export function chatFromST(text) {
  const rows = String(text).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  if (!rows.length) throw new Error('Empty chat file');
  const head = rows[0].mes === undefined ? rows.shift() : {};
  const msgs = rows.filter((r) => r.mes !== undefined).map((r) => {
    const m = { role: r.is_user ? 'user' : r.extra?.type === 'narrator' ? 'system' : 'assistant', content: String(r.mes ?? ''), ts: Date.parse(r.send_date) || Date.now() };
    if (r.is_system) m.hidden = true;
    if (Array.isArray(r.swipes) && r.swipes.length > 1) { m.swipes = r.swipes.map(String); m.swipe = Math.min(r.swipe_id ?? 0, m.swipes.length - 1); m.content = m.swipes[m.swipe]; }
    if (r.extra?.reasoning) m.reasoning = r.extra.reasoning;
    return m;
  });
  return { msgs, vars: head.chat_metadata?.variables || {}, userName: head.user_name, charName: head.character_name };
}

// ---------- saving a file for the user ----------
/**
 * Android: saves into Download/RPHarness (no permission needed). Browser: downloads it.
 * @returns {Promise<string>} where it went
 */
export async function saveFile(name, data, mime = 'application/octet-stream') {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  if (device.isNative) {
    const r = await device.saveToDownloads(name, toB64(bytes), mime);
    return r.path || `Download/RPHarness/${name}`;
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return `your downloads (${name})`;
}

export const safeName = (s) => String(s || 'export').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80).replace(/[.\s]+$/, '') || 'export';

// ---------- whole-workspace backup ----------
// Backups use real paths (fs.raw), so forks/ is saved as it is and nothing is redirected.
const TEXT_EXT = /\.(json|jsonl|js|mjs|css|md|txt|html|svg)$/i;

async function walk(dir, out) {
  for (const e of await fs.raw.list(dir)) {
    const p = dir ? `${dir}/${e.name}` : e.name;
    if (e.dir) await walk(p, out); else out.push(p);
  }
  return out;
}

async function readBytes(p) {
  const b64 = await fs.raw.readBase64(p);
  if (b64 != null) return fromB64(b64);
  const t = await fs.raw.read(p);
  return t == null ? null : enc.encode(t);
}

/** Zips the workspace. secrets.json and .history are left out unless asked for. */
export async function workspaceZip({ secrets = false, history = false } = {}) {
  const files = [];
  for (const p of (await walk('', [])).sort()) {
    if (!secrets && p === 'secrets.json') continue;
    if (!history && p.startsWith('.history/')) continue;
    const bytes = await readBytes(p);
    if (bytes) files.push({ name: p, bytes });
  }
  return { bytes: await zip(files), count: files.length };
}

/** Restores files from a backup zip over the workspace (files not in the zip are kept). */
export async function restoreZip(buf) {
  const files = await unzip(buf);
  if (!files.some((f) => f.name === 'harness.json' || f.name.startsWith('characters/') || f.name.startsWith('kernel/')))
    throw new Error('This zip does not look like an RP Harness backup');
  let n = 0;
  for (const f of files) {
    const p = f.name.replace(/^\/+/, '');
    if (!p || p.split('/').includes('..')) continue;
    if (TEXT_EXT.test(p)) await fs.raw.write(p, dec.decode(f.bytes));
    else await fs.raw.writeBase64(p, toB64(f.bytes));
    n++;
  }
  return n;
}
