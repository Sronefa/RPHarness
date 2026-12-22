// SillyTavern-compatible {{macro}} engine (written for RP Harness, not copied from ST).
//
// Follows ST's current macro engine: macros run in document order, nested macros
// in arguments are resolved first ({{setvar::a::{{getvar::b}}}}), scoped blocks
// ({{if x}}...{{else}}...{{/if}}, {{trim}}...{{/trim}}) and variable shorthands
// ({{.local}}, {{$global}}, {{.x++}}, {{.x = 3}}) are supported. Unknown macros
// are left in the text, like ST does.
//
// ctx = {
//   env:  { char, user, description, personality, scenario, persona, mesExamples, model, ... },
//   vars: { local: {}, global: {} },   // mutated by setvar/addvar/incvar...
//   chat: [{role, content}], chatId
// }

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function addTo(store, name, value) {
  const cur = store[name];
  if (cur !== undefined && cur !== '' && Number.isFinite(Number(cur)) && Number.isFinite(Number(value))) {
    store[name] = String(Number(cur) + Number(value));
  } else {
    store[name] = str(cur) + value;
  }
}


// Dice: "2d6+3", "d20", "20" (=1d20)
export function rollDice(formula) {
  let f = String(formula).replace(/\s+/g, '');
  if (/^\d+$/.test(f)) f = '1d' + f;
  const m = f.match(/^(\d*)d(\d+)([+-]\d+)?$/i);
  if (!m) return '';
  const n = Math.min(+m[1] || 1, 1000), sides = +m[2];
  if (!sides) return '';
  let total = 0;
  for (let i = 0; i < n; i++) total += 1 + Math.floor(Math.random() * sides);
  return String(total + (+m[3] || 0));
}

const splitList = (s) => (s.includes('::')
  ? s.split('::')
  : s.replace(/\\,/g, '\u0001').split(',').map((x) => x.trim().replace(/\u0001/g, ',')));

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h >>> 0;
}
function seeded(seed) { // mulberry32
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n) => String(n).padStart(2, '0');

// ---------------------------------------------------------------------------
// Parser: text with nested {{macros}}, scoped blocks {{x}}...{{/x}}, if/else.
// ---------------------------------------------------------------------------

const ELSE = '\u0000\u001FELSE\u001F\u0000';

/** Finds the "}}" that closes the "{{" at i, honouring nesting. Returns index of "}}" or -1. */
function findClose(text, i) {
  let depth = 0;
  for (let j = i; j < text.length - 1; j++) {
    if (text[j] === '{' && text[j + 1] === '{') { depth++; j++; }
    else if (text[j] === '}' && text[j + 1] === '}') {
      depth--;
      if (depth === 0) return j;
      j++;
    }
  }
  return -1;
}

/** Splits on "::" at nesting level 0. */
function splitArgs(s) {
  const out = [];
  let depth = 0, cur = '';
  for (let j = 0; j < s.length; j++) {
    const two = s.slice(j, j + 2);
    if (two === '{{') { depth++; cur += two; j++; continue; }
    if (two === '}}') { depth--; cur += two; j++; continue; }
    if (two === '::' && depth === 0) { out.push(cur); cur = ''; j++; continue; }
    cur += s[j];
  }
  out.push(cur);
  return out;
}

/** Parses the inside of {{...}} into {flags, name, rest, sep}. */
function parseInner(inner) {
  const m = /^\s*([!?~#>]*)\s*(\/\/|\/?[a-zA-Z_][\w-]*|[.$][a-zA-Z][\w-]*)([\s\S]*)$/.exec(inner);
  if (!m) return null;
  return { flags: m[1], name: m[2], rest: m[3] };
}

function argsOf(rest) {
  if (!rest) return [];
  if (rest.startsWith('::')) return splitArgs(rest.slice(2));
  if (rest.startsWith(':')) return [rest.slice(1)];
  if (/^\s/.test(rest)) return rest.trim() ? splitArgs(rest.trim()) : [];
  return null; // not a valid macro (e.g. "{{a.b}}")
}

/** Finds the matching {{/name}} for a scoped opener ending at `from`. */
function findScopeEnd(text, from, name) {
  const lower = name.toLowerCase();
  let depth = 1, i = from;
  while (i < text.length) {
    const a = text.indexOf('{{', i);
    if (a < 0) return null;
    const b = findClose(text, a);
    if (b < 0) return null;
    const info = parseInner(text.slice(a + 2, b));
    if (info) {
      const n = info.name.toLowerCase();
      if (n === '/' + lower) { depth--; if (depth === 0) return { start: a, end: b + 2 }; }
      else if (n === lower) {
        // Only an "if" with a single argument opens a nested scope; others always count.
        const args = argsOf(info.rest);
        if (lower !== 'if' || (args && args.length <= 1)) depth++;
      }
    }
    i = b + 2;
  }
  return null;
}

function splitElse(content) {
  let depth = 0, i = 0;
  while (i < content.length) {
    const a = content.indexOf('{{', i);
    if (a < 0) break;
    const b = findClose(content, a);
    if (b < 0) break;
    const info = parseInner(content.slice(a + 2, b));
    const n = info?.name.toLowerCase();
    if (n === 'if' && (argsOf(info.rest) || []).length <= 1) depth++;
    else if (n === '/if') depth--;
    else if (n === 'else' && depth === 0) return [content.slice(0, a), content.slice(b + 2)];
    i = b + 2;
  }
  return [content, undefined];
}

const isFalse = (v) => ['', 'false', 'off', '0', 'no', 'n'].includes(String(v).trim().toLowerCase());

function dedentTrim(content) {
  const lines = content.split('\n');
  const first = lines.find((l) => l.trim());
  const base = first ? first.match(/^[ \t]*/)[0].length : 0;
  if (!base) return content.trim();
  return lines.map((l) => (l.match(/^[ \t]*/)[0].length >= base ? l.slice(base) : l.trimStart())).join('\n').trim();
}

export function evaluateMacros(content, ctx = {}, post = (v) => v) {
  if (!content) return '';
  const env = ctx.env || {};
  const vars = ctx.vars || (ctx.vars = { local: {}, global: {} });
  vars.local ||= {}; vars.global ||= {};
  const chat = ctx.chat || [];
  const now = new Date();
  const L = vars.local, G = vars.global;
  const lastOf = (role) => { for (let i = chat.length - 1; i >= 0; i--) if (!role || chat[i].role === role) return chat[i].content; return ''; };
  const envLower = {};
  for (const [k, v] of Object.entries(env)) envLower[k.toLowerCase()] = v;
  const envGet = (k) => { const v = envLower[k]; return typeof v === 'function' ? v() : v; };

  const listOf = (args) => (args.length === 1 ? splitList(args[0]) : args);
  const builtins = {
    setvar: ([n, v = '']) => { L[n] = v; return ''; },
    addvar: ([n, v = '']) => { addTo(L, n, v); return ''; },
    incvar: ([n]) => (L[n] = String(num(L[n]) + 1)),
    decvar: ([n]) => (L[n] = String(num(L[n]) - 1)),
    getvar: ([n]) => str(L[n]),
    hasvar: ([n]) => String(n in L), varexists: ([n]) => String(n in L),
    deletevar: ([n]) => { delete L[n]; return ''; }, flushvar: ([n]) => { delete L[n]; return ''; },
    setglobalvar: ([n, v = '']) => { G[n] = v; return ''; },
    addglobalvar: ([n, v = '']) => { addTo(G, n, v); return ''; },
    incglobalvar: ([n]) => (G[n] = String(num(G[n]) + 1)),
    decglobalvar: ([n]) => (G[n] = String(num(G[n]) - 1)),
    getglobalvar: ([n]) => str(G[n]),
    hasglobalvar: ([n]) => String(n in G), globalvarexists: ([n]) => String(n in G),
    deleteglobalvar: ([n]) => { delete G[n]; return ''; }, flushglobalvar: ([n]) => { delete G[n]; return ''; },
    newline: ([c]) => '\n'.repeat(Number(c ?? 1) || 1),
    space: ([c]) => ' '.repeat(Number(c ?? 1) || 1),
    noop: () => '',
    trim: (args, scoped) => (scoped ? args.at(-1) ?? '' : '{{trim}}'),
    else: () => ELSE,
    input: () => str(env.input),
    lastmessage: () => lastOf(),
    lastusermessage: () => lastOf('user'),
    lastcharmessage: () => lastOf('assistant'),
    lastmessageid: () => (chat.length ? String(chat.length - 1) : ''),
    maxprompt: () => str(env.maxContext), maxprompttokens: () => str(env.maxContext),
    maxcontext: () => str(env.maxContext), maxcontexttokens: () => str(env.maxContext),
    maxresponse: () => str(env.maxResponse), maxresponsetokens: () => str(env.maxResponse),
    reverse: ([v = '']) => Array.from(v).reverse().join(''),
    roll: ([f = '']) => rollDice(f),
    random: (args) => { const l = listOf(args); return l.length ? l[Math.floor(Math.random() * l.length)] : ''; },
    pick: (args, _s, offset) => {
      const l = listOf(args);
      if (!l.length) return '';
      const rnd = seeded(hash(`${ctx.chatId || ''}-${hash(String(content))}-${offset}`));
      return l[Math.floor(rnd() * l.length)];
    },
    time: () => now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
    date: () => now.toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' }),
    weekday: () => now.toLocaleDateString([], { weekday: 'long' }),
    isotime: () => `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    isodate: () => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    idle_duration: () => 'just now', idleduration: () => 'just now',
    ismobile: () => 'true',
    banned: () => '',
    outlet: ([name = '']) => str(env.outlets?.[name.trim()]),
    original: () => str(env.original),
    chardescription: () => str(envGet('description')),
    charpersonality: () => str(envGet('personality')),
    charscenario: () => str(envGet('scenario')),
    charcreatornotes: () => str(envGet('creatornotes')),
  };

  function varShorthand(name, rest) {
    const store = name[0] === '.' ? L : G;
    const key = name.slice(1);
    const r = rest.trim();
    const m = /^(\+\+|--|\?\?=|\|\|=|\+=|-=|\?\?|\|\||==|!=|>=|<=|>|<|=)?\s*([\s\S]*)$/.exec(r);
    const op = m[1] || '', val = () => evaluate(m[2]).trim();
    const cur = store[key];
    switch (op) {
      case '': return str(cur);
      case '=': store[key] = val(); return '';
      case '++': store[key] = String(num(cur) + 1); return store[key];
      case '--': store[key] = String(num(cur) - 1); return store[key];
      case '+=': addTo(store, key, val()); return '';
      case '-=': store[key] = String(num(cur) - num(val())); return '';
      case '??': return cur === undefined || cur === '' ? val() : str(cur);
      case '||': return isFalse(cur ?? '') ? val() : str(cur);
      case '??=': if (cur === undefined || cur === '') store[key] = val(); return '';
      case '||=': if (isFalse(cur ?? '')) store[key] = val(); return '';
      case '==': return String(str(cur) === val());
      case '!=': return String(str(cur) !== val());
      case '>': return String(num(cur) > num(val()));
      case '>=': return String(num(cur) >= num(val()));
      case '<': return String(num(cur) < num(val()));
      case '<=': return String(num(cur) <= num(val()));
    }
    return '';
  }

  function run(name, rawArgs, scopedContent, flags, offset) {
    const lower = name.toLowerCase();
    if (lower === 'if') {
      let cond = rawArgs[0] ?? '';
      let inverted = false;
      if (/^\s*!/.test(cond)) { inverted = true; cond = cond.replace(/^\s*!\s*/, ''); }
      cond = evaluate(cond).trim();
      const sh = /^([.$])([a-zA-Z][\w-]*)$/.exec(cond);
      if (sh) cond = str((sh[1] === '.' ? L : G)[sh[2]]);
      else if (/^[a-zA-Z_][\w]*$/.test(cond) && (cond.toLowerCase() in envLower || cond.toLowerCase() in builtins)) {
        cond = evaluate(`{{${cond}}}`);
      }
      let falsy = isFalse(cond);
      if (inverted) falsy = !falsy;
      const body = scopedContent ?? rawArgs[1] ?? '';
      const [thenB, elseB] = splitElse(body);
      const chosen = falsy ? elseB : thenB;
      if (chosen === undefined) return '';
      const r = evaluate(chosen);
      return flags.includes('#') ? r : dedentTrim(r);
    }
    const args = rawArgs.map((a) => evaluate(a).trim());
    if (scopedContent !== undefined) {
      const c = evaluate(scopedContent);
      args.push(flags.includes('#') ? c : dedentTrim(c));
    }
    if (builtins[lower]) return builtins[lower](args, scopedContent !== undefined, offset);
    if (lower in envLower && !args.length) return str(envGet(lower));
    return null; // unknown
  }

  function evaluate(text) {
    if (!text || !text.includes('{{')) return text || '';
    let out = '', i = 0;
    while (i < text.length) {
      const a = text.indexOf('{{', i);
      if (a < 0) { out += text.slice(i); break; }
      out += text.slice(i, a);
      const b = findClose(text, a);
      if (b < 0) { out += text.slice(a); break; }
      const inner = text.slice(a + 2, b);
      let next = b + 2;
      let result = null;
      if (/^\s*\/\//.test(inner)) result = '';
      else {
        const info = parseInner(inner);
        const rawArgs = info && !info.name.startsWith('/') && !/^[.$]/.test(info.name) ? argsOf(info.rest) : null;
        if (info && /^[.$]/.test(info.name)) result = varShorthand(info.name, info.rest);
        else if (info && rawArgs) {
          let scoped;
          const lower = info.name.toLowerCase();
          const canScope = lower !== 'else' && !(lower === 'if' && rawArgs.length >= 2);
          if (canScope) {
            const end = findScopeEnd(text, next, info.name);
            if (end) { scoped = text.slice(next, end.start); next = end.end; }
          }
          result = run(info.name, rawArgs, scoped, info.flags, a);
          if (result !== null) result = post(String(result));
          else if (scoped !== undefined) { next = b + 2; }
        }
      }
      // Unknown macro: keep it, with nested macros resolved.
      out += result !== null ? result : '{{' + evaluate(inner) + '}}';
      i = next;
    }
    return out;
  }

  let pre = String(content)
    .replace(/{{time_(UTC[+-]\d+)}}/gi, '{{time::$1}}')
    .replace(/<USER>/gi, '{{user}}').replace(/<BOT>|<CHAR>/gi, '{{char}}')
    .replace(/<GROUP>/gi, '{{group}}').replace(/<CHARIFNOTGROUP>/gi, '{{charIfNotGroup}}');
  return evaluate(pre)
    .replace(/\\([{}])/g, '$1')
    .replace(/(?:\r?\n)*{{trim}}(?:\r?\n)*/gi, '')
    .replaceAll(ELSE, '');
}

/** Builds the standard env for a character + settings. */
export function makeEnv({ card, settings = {}, extra = {} }) {
  const d = card?.data || {};
  const char = d.name || 'Assistant';
  const user = settings.userName || 'User';
  const sub = (t) => String(t || '').replace(/{{char}}|<BOT>/gi, char).replace(/{{user}}|<USER>/gi, user);
  return {
    char, user,
    charIfNotGroup: char, group: char, notChar: user,
    description: sub(d.description),
    personality: sub(d.personality),
    scenario: sub(d.scenario),
    persona: sub(settings.persona),
    mesExamples: sub(d.mes_example),
    mesExamplesRaw: d.mes_example || '',
    charPrompt: sub(d.system_prompt),
    charInstruction: sub(d.post_history_instructions),
    charJailbreak: sub(d.post_history_instructions),
    charVersion: d.character_version || '',
    char_version: d.character_version || '',
    creatorNotes: d.creator_notes || '',
    model: settings.model || '',
    isMobile: 'true',
    ...extra,
  };
}
