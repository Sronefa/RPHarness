// Everything besides chat that a service offers: embeddings (recall by meaning), speech, voice
// input and pictures. Uses the connections of connections.js; NanoGPT offers all four, OpenAI and
// most compatible servers some. Endpoints are the OpenAI ones, plus NanoGPT's model lists.

import * as conn from './connections.js';
import * as device from './device.js';

/** Default model per kind of service; a pack or the user can choose another. */
const DEFAULTS = {
  nanogpt: { embed: 'BAAI/bge-m3', speech: 'Kokoro-82m', transcribe: 'Whisper-Large-V3', image: 'hidream' },
  openai: { embed: 'text-embedding-3-small', speech: 'gpt-4o-mini-tts', transcribe: 'gpt-4o-mini-transcribe', image: 'gpt-image-1' },
  groq: { transcribe: 'whisper-large-v3-turbo' },
  openrouter: { embed: 'openai/text-embedding-3-small' },
  gemini: { embed: 'gemini-embedding-001' },
};

/** The connection used for one kind ("embed", "speech", "transcribe", "image"), or null. */
export function service(kind) {
  const all = conn.data().connections;
  const usable = (c) => c && (conn.hasKey(c.id) || !conn.provider(c.kind).needsKey);
  const c = Object.keys(DEFAULTS).filter((k) => DEFAULTS[k][kind]).map((k) => all.find((x) => x.kind === k && usable(x))).find(Boolean)
    || all.find((x) => ['custom', 'kobold', 'llamacpp', 'ollama', 'lmstudio'].includes(x.kind) && usable(x));
  return c ? { connection: c, model: DEFAULTS[c.kind]?.[kind] || '' } : null;
}

async function call(kind, path, { body, form, model, signal, timeoutMs = 120000 }) {
  await conn.load();
  const s = service(kind);
  if (!s) throw new Error('No connection offers this. Add a NanoGPT or OpenAI connection in Connections.');
  const use = model || s.model;
  if (!use) throw new Error(`Choose a model for ${s.connection.name} first.`);
  const key = conn.keyOf(s.connection.id);
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  signal?.addEventListener('abort', stop);
  const t = setTimeout(stop, timeoutMs);
  try {
    if (form) form.append('model', use);
    const res = await fetch(`${s.connection.apiBase}${path}`, {
      method: 'POST', signal: ctl.signal,
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(form ? {} : { 'Content-Type': 'application/json' }) },
      body: form || JSON.stringify({ model: use, ...body }),
    });
    if (!res.ok) {
      const text = await res.text();
      let detail = text;
      try { const j = JSON.parse(text); detail = j.error?.message || j.message || (typeof j.error === 'string' ? j.error : text); } catch {}
      const e = new Error(String(detail).slice(0, 300) || `Error ${res.status}`);
      e.status = res.status; e.detail = detail;
      throw new Error(conn.describeError(e, { connection: s.connection, model: use, baseModel: use }) || e.message);
    }
    return { res, connection: s.connection, key };
  } catch (e) {
    if (e.name === 'AbortError' && !signal?.aborted) throw new Error(`${s.connection.name} took too long to answer.`);
    throw e;
  } finally { clearTimeout(t); signal?.removeEventListener('abort', stop); }
}

/** texts → arrays of numbers, in the same order. */
export async function embed(texts, { model, signal, timeoutMs = 30000 } = {}) {
  const out = [];
  for (let i = 0; i < texts.length; i += 64) {
    const { res } = await call('embed', '/embeddings', { model, signal, timeoutMs, body: { input: texts.slice(i, i + 64) } });
    const j = await res.json();
    out.push(...[...j.data].sort((a, b) => a.index - b.index).map((d) => d.embedding));
  }
  return out;
}

const b64blob = (b64, type) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });
/** A file on another site: plain fetch, or the phone's own HTTP when the site does not allow it. */
async function download(url, type) {
  try { const r = await fetch(url); if (r.ok) return await r.blob(); } catch {}
  const r = await device.http({ url, responseType: 'base64' });
  if (r.status >= 400) throw new Error(`Download failed (${r.status})`);
  return b64blob(r.body, type);
}
const pause = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); no(new DOMException('Stopped', 'AbortError')); }, { once: true }); });

/** Text → audio Blob. */
export async function speech(text, { model, voice, speed, instructions, signal } = {}) {
  const { res, connection, key } = await call('speech', '/audio/speech', { model, signal, body: { input: text, ...(voice ? { voice } : {}), ...(speed && speed !== 1 ? { speed } : {}), ...(instructions ? { instructions } : {}), response_format: 'mp3' } });
  if (!/json/.test(res.headers.get('content-type') || '')) return res.blob();
  // Some NanoGPT voices answer with a link, or with a ticket to ask again.
  let j = await res.json();
  for (let i = 0; i < 60 && !j.audioUrl && j.runId; i++) {
    await pause(2500, signal);
    const q = new URLSearchParams({ runId: j.runId, model: j.model || model || '', ...(j.cost != null ? { cost: j.cost } : {}), ...(j.paymentSource ? { paymentSource: j.paymentSource } : {}), ...(j.isApiRequest != null ? { isApiRequest: j.isApiRequest } : {}) });
    const r = await (await fetch(`${connection.apiBase.replace(/\/v1$/, '')}/tts/status?${q}`, { headers: { 'x-api-key': key }, signal })).json();
    if (r.status === 'error' || r.error) throw new Error(r.error?.message || r.error || 'The voice could not be made');
    if (r.audioUrl) j = r;
  }
  if (!j.audioUrl) throw new Error('The voice took too long.');
  return download(j.audioUrl, j.contentType || 'audio/mpeg');
}

/** Audio Blob → text. */
export async function transcribe(blob, { model, language, signal } = {}) {
  const form = new FormData();
  const ext = /mp4|m4a/.test(blob.type) ? 'm4a' : /ogg/.test(blob.type) ? 'ogg' : /wav/.test(blob.type) ? 'wav' : /mpeg/.test(blob.type) ? 'mp3' : 'webm';
  form.append('file', blob, `voice.${ext}`);
  if (language) form.append('language', language);
  const { res } = await call('transcribe', '/audio/transcriptions', { model, signal, form });
  const j = await res.json();
  if (j.text == null) throw new Error('This model does not answer right away. Choose another one for voice input.');
  return j.text.trim();
}

/** Prompt → image Blobs. images: data URLs to start from or refer to. */
export async function image(prompt, { model, size, n = 1, images, signal, params = {} } = {}) {
  const { res } = await call('image', '/images/generations', { model, signal, timeoutMs: 240000, body: {
    prompt, n, ...(size ? { size } : {}), response_format: 'b64_json',
    ...(images?.length === 1 ? { imageDataUrl: images[0] } : images?.length ? { imageDataUrls: images } : {}), ...params } });
  const j = await res.json();
  if (!j.data?.length) throw new Error('No picture came back.');
  return Promise.all(j.data.map((d) => (d.b64_json ? b64blob(d.b64_json, d.b64_json.startsWith('/9j') ? 'image/jpeg' : d.b64_json.startsWith('UklG') ? 'image/webp' : 'image/png') : download(d.url, 'image/png'))));
}

const lists = new Map();
/** Models for one kind: [{ id, name, voices?, sizes?, price? }]. Empty when the service has no list. */
export async function models(kind) {
  await conn.load();
  const s = service(kind);
  if (!s) return [];
  const at = `${s.connection.id}:${kind}`;
  if (lists.has(at)) return lists.get(at);
  const path = { embed: '/embedding-models', speech: '/audio-models?type=tts', transcribe: '/audio-models?type=stt', image: '/image-models' }[kind];
  let out = [];
  if (s.connection.kind === 'nanogpt') {
    const key = conn.keyOf(s.connection.id);
    const r = await fetch(s.connection.apiBase + path, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
    if (r.ok) out = ((await r.json()).data || []).map((m) => ({
      id: m.id, name: m.name || m.id,
      voices: (m.supported_parameters?.voices || m.supported_parameters?.voice?.options || []).map((v) => (typeof v === 'string' ? v : v.id || v.name)).filter(Boolean),
      sizes: m.supported_parameters?.resolutions || [],
      edits: !!m.capabilities?.image_to_image,
      price: m.pricing?.per_image ? Math.min(...Object.values(m.pricing.per_image).map(Number)) : null,
    }));
  }
  lists.set(at, out);
  return out;
}
