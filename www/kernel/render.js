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
  mes = highlightQuotes(mes);
  const c = md();
  mes = c ? c.makeHtml(mes).trim() : escapeHtml(mes).replace(/\n/g, '<br>');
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
blockquote { margin: .4em 0; padding-left: .8em; border-left: 3px solid var(--panel-2); }
`;

/** Renders HTML into an element's shadow root (creates it once). */
export function mountHtml(el, html) {
  const root = el.shadowRoot || el.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${BASE_CSS}</style>${html}`;
  root.querySelectorAll('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
}
