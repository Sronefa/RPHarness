// OpenAI-compatible chat client (NanoGPT by default; any compatible API works).
// Streams with fetch + SSE. If the browser blocks the request (CORS) inside the
// Android app, falls back to a native, non-streaming request.

const Cap = globalThis.Capacitor;
const nativeHttp = () => Cap?.isNativePlatform?.() && Cap.Plugins?.CapacitorHttp;

const url = (base, path) => base.replace(/\/+$/, '') + path;
const headers = (key) => ({ 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) });

async function nativeRequest(method, u, key, body) {
  const r = await nativeHttp().request({ method, url: u, headers: headers(key), data: body });
  if (r.status >= 400) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.data).slice(0, 300)}`);
  return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
}

export async function listModels({ apiBase, apiKey }) {
  const u = url(apiBase, '/models');
  let j;
  try {
    const r = await fetch(u, { headers: headers(apiKey) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    j = await r.json();
  } catch (e) {
    if (!nativeHttp() || !(e instanceof TypeError)) throw e;
    j = await nativeRequest('GET', u, apiKey);
  }
  return (j.data || []).map((m) => m.id).sort();
}

/**
 * Yields {content?, reasoning?, toolCall?} chunks. toolCall = {index, id?, name?, args?} pieces
 * that the caller concatenates per index (OpenAI streaming format).
 */
export async function* streamChat({ apiBase, apiKey, model, messages, params = {}, tools, signal }) {
  const u = url(apiBase, '/chat/completions');
  const body = { model, messages, stream: true, ...params };
  if (tools?.length) { body.tools = tools; body.tool_choice = 'auto'; }
  let res;
  try {
    res = await fetch(u, { method: 'POST', headers: headers(apiKey), body: JSON.stringify(body), signal });
  } catch (e) {
    if (!nativeHttp() || !(e instanceof TypeError)) throw e;
    const j = await nativeRequest('POST', u, apiKey, { ...body, stream: false });
    const msg = j.choices?.[0]?.message || {};
    if (msg.reasoning) yield { reasoning: msg.reasoning };
    yield { content: msg.content || '' };
    for (const [index, tc] of (msg.tool_calls || []).entries()) {
      yield { toolCall: { index, id: tc.id, name: tc.function?.name, args: tc.function?.arguments || '' } };
    }
    return;
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${t.slice(0, 400)}`);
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
      if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
      const d = j.choices?.[0]?.delta || {};
      const reasoning = d.reasoning ?? d.reasoning_content;
      if (reasoning) yield { reasoning };
      if (d.content) yield { content: d.content };
      for (const tc of d.tool_calls || []) {
        yield { toolCall: { index: tc.index ?? 0, id: tc.id, name: tc.function?.name, args: tc.function?.arguments || '' } };
      }
    }
  }
}
