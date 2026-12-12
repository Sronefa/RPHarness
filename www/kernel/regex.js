// SillyTavern-compatible regex scripts (written for RP Harness).
//
// Script shape (ST export format):
//   { id, scriptName, findRegex: "/pattern/flags", replaceString, trimStrings: [],
//     placement: [1=user input, 2=AI output, 5=world info, 6=reasoning],
//     disabled, markdownOnly (display only), promptOnly, runOnEdit,
//     substituteRegex (0 none, 1 raw, 2 escaped), minDepth, maxDepth }
//
// Order: global scripts, then preset scripts, then character (scoped) scripts.

export const PLACEMENT = { MD_DISPLAY: 0, USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 };

const cache = new Map();
export function regexFromString(input) {
  if (cache.has(input)) { const r = cache.get(input); if (r) r.lastIndex = 0; return r; }
  let re = null;
  try {
    const m = /^\/([\w\W]+?)\/([dgimsuvy]*)$/.exec(input);
    re = m ? new RegExp(m[1], m[2]) : new RegExp(input);
  } catch (e) {
    console.warn('Bad regex', input, e.message);
  }
  if (cache.size > 2000) cache.clear();
  cache.set(input, re);
  return re;
}

const escapeForRegex = (s) => String(s ?? '').replace(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/g, (c) =>
  ({ '\n': '\\n', '\r': '\\r', '\t': '\\t', '\v': '\\v', '\f': '\\f', '\0': '\\0' }[c] || '\\' + c));

/**
 * @param {object} script
 * @param {string} text
 * @param {(s:string, post?:(v:string)=>string)=>string} macro  macro substitution function
 */
export function runRegexScript(script, text, macro = (s) => s) {
  if (!script || script.disabled || !script.findRegex || !text) return text;
  let src = script.findRegex;
  const sub = Number(script.substituteRegex);
  if (sub === 1) src = macro(src);
  else if (sub === 2) src = macro(src, escapeForRegex);
  const re = regexFromString(src);
  if (!re) return text;
  re.lastIndex = 0;
  const trims = (script.trimStrings || []).map((t) => macro(t));
  const filter = (s) => trims.reduce((acc, t) => (t ? acc.split(t).join('') : acc), s);
  return text.replace(re, function (...args) {
    const hasGroups = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const groups = hasGroups ? args[args.length - 1] : undefined;
    const tpl = String(script.replaceString ?? '').replace(/{{match}}/gi, '$0');
    const filled = tpl.replace(/\$(\d+)|\$<([^>]+)>/g, (_, n, name) => {
      const v = n !== undefined ? args[Number(n)] : groups?.[name];
      return v ? filter(String(v)) : '';
    });
    return macro(filled);
  });
}

/**
 * Applies every matching script, like ST's getRegexedString.
 * @param {object[]} scripts  global + preset + character, in that order
 * @param {{isMarkdown?:boolean,isPrompt?:boolean,isEdit?:boolean,depth?:number}} opts
 */
export function applyRegex(scripts, text, placement, opts = {}, macro) {
  if (typeof text !== 'string' || !text) return text || '';
  let out = text;
  for (const s of scripts) {
    if (!s || s.disabled) continue;
    const applies = (s.markdownOnly && opts.isMarkdown) || (s.promptOnly && opts.isPrompt)
      || (!s.markdownOnly && !s.promptOnly && !opts.isMarkdown && !opts.isPrompt);
    if (!applies) continue;
    if (opts.isEdit && !s.runOnEdit) continue;
    if (typeof opts.depth === 'number') {
      if (s.minDepth != null && s.minDepth !== '' && !isNaN(s.minDepth) && s.minDepth >= -1 && opts.depth < s.minDepth) continue;
      if (s.maxDepth != null && s.maxDepth !== '' && !isNaN(s.maxDepth) && s.maxDepth >= 0 && opts.depth > s.maxDepth) continue;
    }
    if (!(s.placement || []).includes(placement)) continue;
    out = runRegexScript(s, out, macro);
  }
  return out;
}

/** Accepts an ST regex export: one script object or an array of them. */
export function normalizeScripts(json) {
  const list = Array.isArray(json) ? json : json?.regex_scripts || (json?.findRegex ? [json] : []);
  return list.filter((s) => s && typeof s.findRegex === 'string').map((s) => ({
    id: s.id || crypto.randomUUID(),
    scriptName: s.scriptName || 'Unnamed',
    findRegex: s.findRegex,
    replaceString: s.replaceString ?? '',
    trimStrings: s.trimStrings || [],
    placement: s.placement || [PLACEMENT.AI_OUTPUT],
    disabled: !!s.disabled,
    markdownOnly: !!s.markdownOnly,
    promptOnly: !!s.promptOnly,
    runOnEdit: s.runOnEdit ?? true,
    substituteRegex: Number(s.substituteRegex) || 0,
    minDepth: s.minDepth ?? null,
    maxDepth: s.maxDepth ?? null,
  }));
}
