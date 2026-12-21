// Message rendering, close to SillyTavern's pipeline:
//   display-only regex → quote highlighting → Markdown (showdown, ST's options)
//   → sanitising (DOMPurify; <style> kept) → shown inside the message's own
//   shadow root, so a message's CSS can't leak into the app or other messages.
// Scripts in messages never run.

import { applyRegex, PLACEMENT } from './regex.js';

let converter;
function md() {
  if (converter) return converter;
  const sd = globalThis.showdown;
  if (!sd) return null;
  converter = new sd.Converter({
    emoji: true, literalMidWordUnderscores: true, parseImgDimensions: true, tables: true,
    underline: true, simpleLineBreaks: true, strikethrough: true, disableForced4SpacesIndentedSublists: true,
  });
  return converter;
}

const QUOTES = /<style>[\s\S]*?<\/style>|```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[\s\S]*?`|(".*?")|(“.*?”)|(«.*?»)|(「.*?」)|(『.*?』)|(＂.*?＂)/gim;

function highlightQuotes(mes) {
  mes = mes.replace(/<([^>]+)>/g, (_, c) => '<' + c.replace(/"/g, '￾') + '>');
  mes = mes.replace(QUOTES, (m, p1, p2, p3, p4, p5, p6) => {
    const q = p1 || p2 || p3 || p4 || p5 || p6;
    return q ? `<q>${q}</q>` : m;
  });
  return mes.replace(/￾/g, '"');
}

// ---------- math and diagrams (loaded only when a message has some) ----------
const loading = new Map();
const script = (src, name) => {
  if (globalThis[name]) return Promise.resolve(globalThis[name]);
  if (!loading.has(src)) loading.set(src, new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = new URL(src, document.baseURI).href;
    s.onload = () => ok(globalThis[name]);
    s.onerror = () => { loading.delete(src); no(new Error(`${src} did not load`)); };
    document.head.append(s);
  }));
  return loading.get(src);
};
// $$…$$, \[…\], \(…\), ```latex blocks, and $…$ when it looks like math (not like prices).
const BLOCK = /```(?:latex|tex|math)\n([\s\S]*?)```/g;
const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\w$\\])\$(?![\s\d.,]+\$|\s)([^$\n]*?[\\^_=][^$\n]*?)(?<!\s)\$(?![\w$])/g;
const CODE = /```[\s\S]*?(?:```|$)|(?<!`)`[^`\n]+`(?!`)/g;
/** Takes the formulas out before Markdown can change them. Returns [text, formulas]. */
export function takeMath(text) {
  const found = [], keep = [];
  if (!/\$|\\[([]|```(?:latex|tex|math)/.test(text)) return [text, found];
  const put = (tex, block, raw) => `\uE002${found.push({ tex: tex.trim(), block, raw }) - 1}\uE003`;
  const t = text.replace(BLOCK, (m, a) => put(a, true, m))
    .replace(CODE, (m) => `\uE000${keep.push(m) - 1}\uE001`)
    .replace(MATH, (m, b, c, d, e) => put(b ?? c ?? d ?? e, d == null && e == null, m));
  return [t.replace(/\uE000(\d+)\uE001/g, (_, i) => keep[+i]), found];
}
const mathHtml = ({ tex, block, raw }) => {
  if (globalThis.temml) { try { return globalThis.temml.renderToString(tex, { displayMode: block, throwOnError: false }); } catch {} }
  return `<span data-math="${block ? 'block' : 'inline'}">${escapeHtml(raw)}</span>`; // drawn again once the library is here
};
const diagrams = new Map(); // code → svg, so streaming and redraws do not start over
let nextDiagram = 0;
/** Turns ```mermaid blocks into drawings. Code that is not finished or wrong stays as it is. */
async function drawDiagrams(root) {
  for (const code of root.querySelectorAll('code.mermaid, code.language-mermaid')) {
    const text = code.textContent.trim();
    if (!diagrams.has(text)) {
      try {
        const m = await script('vendor/mermaid.min.js', 'mermaid');
        m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: /^#[0-7]/.test(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()) ? 'dark' : 'default', suppressErrorRendering: true });
        if (await m.parse(text, { suppressErrors: true })) diagrams.set(text, (await m.render(`rph-diagram-${nextDiagram++}`, text)).svg);
      } catch { continue; }
    }
    if (diagrams.has(text) && code.isConnected) { const d = document.createElement('div'); d.className = 'diagram'; d.innerHTML = diagrams.get(text); (code.closest('pre') || code).replaceWith(d); }
  }
}

const escapeHtml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

export function sanitize(html) {
  const P = globalThis.DOMPurify;
  const styles = [];
  // Keep <style> blocks (DOMPurify would drop them); they only apply inside the message.
  html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_, css) => {
    styles.push(css.replace(/<\/?\w[^>]*>/g, ''));
    return `<i data-rph-style="${styles.length - 1}"></i>`;
  });
  if (!P) return { html: escapeHtml(html), styles };
  const clean = P.sanitize(html, {
    ADD_ATTR: ['popover', 'popovertarget', 'popovertargetaction', 'data-rph-style', 'open', 'target'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'meta', 'link'],
  });
  return { html: clean.replace(/<i data-rph-style="(\d+)"><\/i>/g, (_, i) => `<style>${styles[+i]}</style>`), styles };
}

/**
 * @param {string} text   stored message text
 * @param {{scripts?:object[], isUser?:boolean, depth?:number, macro?:Function}} o
 */
export function formatMessage(text, o = {}) {
  if (!text) return '';
  let mes = applyRegex(o.scripts || [], text, o.isUser ? PLACEMENT.USER_INPUT : PLACEMENT.AI_OUTPUT,
    { isMarkdown: true, depth: o.depth }, o.macro);
  let math;
  [mes, math] = takeMath(mes);
  mes = highlightQuotes(mes);
  const c = md();
  mes = c ? c.makeHtml(mes).trim() : escapeHtml(mes).replace(/\n/g, '<br>');
  if (math.length) mes = mes.replace(/\uE002(\d+)\uE003/g, (_, i) => mathHtml(math[+i]));
  return sanitize(mes).html;
}

const BASE_CSS = `
:host { display: block; overflow-wrap: anywhere; }
p { margin: 0 0 .6em; } p:last-child { margin-bottom: 0; }
em { color: var(--action); } q { color: var(--quote); quotes: none; }
img, video { max-width: 100%; height: auto; }
pre, code { white-space: pre-wrap; font-size: .9em; }
table { border-collapse: collapse; max-width: 100%; } td, th { border: 1px solid var(--panel-2); padding: 2px 6px; }
a { color: var(--accent); }
math { font-size: 1.1em; } math[display=block] { overflow-x: auto; margin: .4em 0; }
.diagram svg { max-width: 100%; height: auto; }
blockquote { margin: .4em 0; padding-left: .8em; border-left: 3px solid var(--panel-2); }
`;

/** Renders HTML into an element's shadow root (creates it once). */
export function mountHtml(el, html) {
  const root = el.shadowRoot || el.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${BASE_CSS}</style>${html}`;
  if (root.querySelector('[data-math]')) script('vendor/temml.min.js', 'temml').then(() => { for (const x of root.querySelectorAll('[data-math]')) { const [t, m] = takeMath(x.textContent); if (m.length) x.outerHTML = sanitize(t.replace(/\uE002(\d+)\uE003/g, (_, i) => mathHtml(m[+i]))).html; } }).catch(() => {});
  if (root.querySelector('code.mermaid, code.language-mermaid')) drawDiagrams(root);
  root.querySelectorAll('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
}
