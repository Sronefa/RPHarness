// Character cards from a link: Chub, JanitorAI (through JannyAI), Pygmalion, Risu Realm,
// AI Character Cards, or a direct link to a card file. Returns the file's bytes.
// On the phone this uses Android's own HTTP; in a browser some sites refuse (CORS).

import * as device from './device.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const enc = new TextEncoder();
const bytes = (b64) => Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0));

/** Which site a link belongs to and the id in it: { site, id, kind? } or null when it is not a web link. */
export function parseLink(text) {
  let s = String(text || '').trim();
  if (/^[\w.-]+\.[a-z]{2,}\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^www\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  if (/(^|\.)(chub\.ai|characterhub\.org)$/.test(host) && !/^(avatars|api|gateway)\./.test(host)) {
    const kind = parts[0] === 'lorebooks' ? 'lorebooks' : 'characters';
    const p = ['characters', 'lorebooks'].includes(parts[0]) ? parts.slice(1) : parts;
    return p.length >= 2 ? { site: 'chub', kind, id: `${p[0]}/${p[1]}` } : null;
  }
  const uuid = u.href.match(UUID)?.[0];
  if (/janitorai\.|jannyai\./.test(host) && uuid) return { site: 'janitor', id: uuid };
  if (/pygmalion\.chat$/.test(host) && uuid) return { site: 'pygmalion', id: uuid };
  if (host === 'realm.risuai.net' && parts[0] === 'character' && parts[1]) return { site: 'risu', id: parts[1] };
  if (host === 'aicharactercards.com' && parts[0] === 'character-cards' && parts[2]) return { site: 'aicc', id: `${parts[1]}/${parts[2]}` };
  return { site: 'file', id: u.href };
}

async function get(url, opts = {}) {
  const r = await device.http({ url, responseType: 'base64', ...opts });
  if (r.status === 404) throw new Error('This character was not found. It may be private or deleted.');
  if (r.status === 403 || r.status === 503) throw new Error('The site refused the download. Save the card in your browser and import the file.');
  if (r.status >= 400) throw new Error(`The site answered with error ${r.status}`);
  return bytes(r.body);
}
const json = async (url, opts) => { try { return JSON.parse(new TextDecoder().decode(await get(url, opts))); } catch (e) { throw e instanceof SyntaxError ? new Error('The site gave an answer the app does not understand.') : e; } };
const path = (id) => id.split('/').map(encodeURIComponent).join('/');

/** @returns {Promise<{ bytes: Uint8Array, name: string, kind: 'character'|'lorebook' }>} */
export async function download(link) {
  const l = parseLink(link);
  if (!l) throw new Error('This is not a link to a character.');
  const name = l.id.split('/').pop();
  try {
    switch (l.site) {
      case 'chub': {
        const node = (await json(`https://api.chub.ai/api/${l.kind}/${path(l.id)}`, { headers: { Accept: 'application/json' } })).node;
        if (!node) throw new Error('This character was not found on Chub.');
        if (l.kind === 'lorebooks') return { kind: 'lorebook', name, bytes: await get(`https://api.chub.ai/api/v4/projects/${node.id}/repository/files/raw%252Fsillytavern_raw.json/raw`) };
        return { kind: 'character', name, bytes: await get(node.max_res_url) };
      }
      case 'janitor': {
        const r = await json('https://api.jannyai.com/api/v1/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ characterId: l.id }) });
        if (r.status !== 'ok' || !r.downloadUrl) throw new Error('This character cannot be downloaded. Its maker may have hidden the definition.');
        return { kind: 'character', name, bytes: await get(r.downloadUrl) };
      }
      case 'pygmalion': {
        const c = (await json(`https://server.pygmalion.chat/api/export/character/${l.id}/v2`)).character;
        if (!c || typeof c !== 'object') throw new Error('This character was not found.');
        let avatar = null;
        try { if (c.data?.avatar) avatar = await get(c.data.avatar); } catch { /* the card is worth having without its picture */ }
        return { kind: 'character', name, bytes: enc.encode(JSON.stringify(c)), avatar };
      }
      case 'risu': return { kind: 'character', name, bytes: await get(`https://realm.risuai.net/api/v1/download/png-v3/${encodeURIComponent(l.id)}?non_commercial=true`) };
      case 'aicc': return { kind: 'character', name, bytes: await get(`https://aicharactercards.com/wp-json/pngapi/v1/image/${path(l.id)}`) };
      default: return { kind: 'character', name: name || 'card', bytes: await get(l.id) };
    }
  } catch (e) {
    if (e instanceof TypeError && !device.isNative) throw new Error('This site can only be reached from the Android app, not from a browser.');
    throw e;
  }
}
