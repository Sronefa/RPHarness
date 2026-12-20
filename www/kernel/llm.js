// OpenAI-compatible chat client (NanoGPT by default; any compatible API works).
// Streams with fetch + SSE. If the browser blocks the request (CORS) inside the
// Android app, falls back to a native, non-streaming request.
// Connection profiles, model details, balance and plain-language errors live in connections.js.

const Cap = globalThis.Capacitor;
const nativeHttp = () => Cap?.isNativePlatform?.() && Cap.Plugins?.CapacitorHttp;

export const joinUrl = (base, path) => String(base || '').replace(/\/+$/, '') + path;
const headers = (key, extra) => ({ 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...extra });

/** An HTTP error from the API, with the status and the provider's error code when it sent one. */
export class LLMError extends Error {
  constructor(status, body) {
    let detail = body, code = '', type = '', param = '';
    try {
      const j = typeof body === 'string' ? JSON.parse(body) : body;
      const e = j?.error ?? j;
      detail = (typeof e === 'string' ? e : e?.message) || j?.message || JSON.stringify(j);
      code = String(e?.code ?? j?.code ?? ''); type = String(e?.type ?? ''); param = String(e?.param ?? '');
    } catch {}
    super(`HTTP ${status}: ${String(detail ?? '').slice(0, 400)}`);
    this.name = 'LLMError';
    this.status = status; this.code = code; this.type = type; this.param = param === 'null' ? '' : param; this.detail = String(detail ?? '');
  }
}

async function nativeRequest(method, u, hdrs, body) {
  const r = await nativeHttp().request({ method, url: u, headers: hdrs, data: body });
  if (r.status >= 400) throw new LLMError(r.status, r.data);
  return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
}

/** A JSON request with the native fallback. extraHeaders replace the Bearer header when key is null. */
export async function requestJSON(method, u, { key, body, extraHeaders, signal } = {}) {
  const hdrs = headers(key, extraHeaders);
  try {
    const r = await fetch(u, { method, headers: hdrs, body: body == null ? undefined : JSON.stringify(body), signal });
    if (!r.ok) throw new LLMError(r.status, await r.text().catch(() => ''));
    return await r.json();
  } catch (e) {
    if (!nativeHttp() || !(e instanceof TypeError)) throw e;
    return nativeRequest(method, u, hdrs, body);
  }
}

/** Raw model entries from GET /models (NanoGPT: ?detailed=true adds prices and capabilities). */
export async function listModelsRaw({ apiBase, apiKey, detailed = false }) {
  const j = await requestJSON('GET', joinUrl(apiBase, detailed ? '/models?detailed=true' : '/models'), { key: apiKey });
  return Array.isArray(j) ? j : j.data || j.models || [];
}

export async function listModels({ apiBase, apiKey }) {
  return (await listModelsRaw({ apiBase, apiKey })).map((m) => m.id).sort();
}

/**
 * Yields {content?, reasoning?, toolCall?, usage?} chunks. toolCall = {index, id?, name?, args?} pieces
 * that the caller concatenates per index (OpenAI streaming format). usage comes once, at the end,
 * when the API reports it (send params.stream_options = {include_usage: true} to ask for it).
 */
export async function* streamChat({ apiBase, apiKey, model, messages, params = {}, tools, signal }) {
  const u = joinUrl(apiBase, '/chat/completions');
  const body = { model, messages, stream: true, ...params };
  if (tools?.length) { body.tools = tools; body.tool_choice = 'auto'; }
  let res;
  try {
    res = await fetch(u, { method: 'POST', headers: headers(apiKey), body: JSON.stringify(body), signal });
  } catch (e) {
    if (!nativeHttp() || !(e instanceof TypeError)) throw e;
    const { stream_options: _so, ...rest } = body;
    const j = await nativeRequest('POST', u, headers(apiKey), { ...rest, stream: false });
    const msg = j.choices?.[0]?.message || {};
    const reasoning = msg.reasoning ?? msg.reasoning_content;
    if (reasoning) yield { reasoning };
    yield { content: msg.content || '' };
    for (const [index, tc] of (msg.tool_calls || []).entries()) {
      yield { toolCall: { index, id: tc.id, name: tc.function?.name, args: tc.function?.arguments || '' } };
    }
    if (j.usage) yield { usage: j.usage };
    return;
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    // A server that does not know stream_options (asked for token counts): try once without it.
    if (res.status === 400 && body.stream_options && /stream_options|include_usage/i.test(t)) {
      const { stream_options: _so, ...p2 } = params;
      yield* streamChat({ apiBase, apiKey, model, messages, params: p2, tools, signal });
      return;
    }
    throw new LLMError(res.status, t);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new LLMError(Number(j.error.code) || 500, j);
      const d = j.choices?.[0]?.delta || {};
      const reasoning = d.reasoning ?? d.reasoning_content;
      if (reasoning) yield { reasoning };
      if (d.content) yield { content: d.content };
      for (const tc of d.tool_calls || []) {
        yield { toolCall: { index: tc.index ?? 0, id: tc.id, name: tc.function?.name, args: tc.function?.arguments || '' } };
      }
      if (j.usage) yield { usage: j.usage };
    }
  }
}
