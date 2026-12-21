// The logic of trackers, without any interface.
//
// trackers/<id>.json   { id, name, enabled, characters?, fields, prompt?, html?, update, every, show, inject }
//   fields   { "<key>": { type: "number"|"text"|"boolean"|"choice"|"list"|"map", label?, description?, default?, min?, max?, options? } }
//   update   "separate" (utility model, after the reply) | "inline" (the roleplay model adds a hidden block) | "tool" (it calls a tool) | "manual"
//   show     "last" (under the newest reply) | "all" (under every reply) | "panel" (above the chat) | "none"
//   inject   { depth, role } or null: puts the values back in the prompt
//
// Values sit on the messages (msg.extra.trackers[id]), each time complete, so swipes, edits and
// branches always show the state of that moment.

export const TYPES = ['number', 'text', 'boolean', 'choice', 'list', 'map'];
export const UPDATE = { separate: 'The utility model, after each reply', inline: 'The roleplay model, inside its reply', tool: 'The roleplay model, with a tool', manual: 'Only me' };
export const SHOW = { last: 'Under the newest reply', all: 'Under every reply', panel: 'Above the chat', none: 'Nowhere' };

export function normalize(t) {
  const out = { enabled: true, update: 'separate', every: 1, show: 'last', inject: { depth: 1, role: 'system' }, prompt: '', html: '', ...t };
  out.fields = Object.fromEntries(Object.entries(t.fields || {}).map(([k, f]) => [k, typeof f === 'string' ? { type: f } : { ...f, type: f.type || 'text' }]));
  return out;
}
/** Problems a person or the builder should fix. */
export function check(t) {
  const out = [];
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(t.id || '')) out.push('id must be lowercase letters, digits and dashes');
  if (!t.name) out.push('name is missing');
  const keys = Object.keys(t.fields || {});
  if (!keys.length) out.push('fields is empty');
  for (const [k, f] of Object.entries(t.fields || {})) {
    if (!/^[A-Za-z_]\w*$/.test(k)) out.push(`field "${k}": use letters, digits and _ only`);
    if (!TYPES.includes(f.type || 'text')) out.push(`field "${k}": type "${f.type}" is not one of ${TYPES.join(', ')}`);
    if (f.type === 'choice' && !f.options?.length) out.push(`field "${k}": a choice needs options`);
  }
  if (t.update && !UPDATE[t.update]) out.push(`update must be one of ${Object.keys(UPDATE).join(', ')}`);
  if (t.show && !SHOW[t.show]) out.push(`show must be one of ${Object.keys(SHOW).join(', ')}`);
  for (const m of String(t.html || '').matchAll(/{{\s*(#each|#if|#unless|percent|raw)?\s*([\w@.]+)?\s*}}/g)) {
    const k = m[2];
    if (k && !k.startsWith('@') && k !== 'this' && k !== 'else' && !keys.includes(k)) out.push(`the html uses {{${k}}}, which is not a field`);
  }
  for (const b of ['each', 'if', 'unless']) if ((t.html || '').split(`{{#${b}`).length !== (t.html || '').split(`{{/${b}}}`).length) out.push(`the html has an unclosed {{#${b}}}`);
  return out;
}

const EMPTY = { number: 0, text: '', boolean: false, choice: '', list: [], map: {} };
export function defaults(t, macro = (x) => x) {
  return Object.fromEntries(Object.entries(t.fields).map(([k, f]) => {
    const d = f.default ?? (f.type === 'choice' ? f.options?.[0] : f.type === 'number' ? f.min ?? 0 : EMPTY[f.type]);
    return [k, coerce(f, typeof d === 'string' ? macro(d) : structuredClone(d), EMPTY[f.type])];
  }));
}

/** Makes a value from a model fit its field; what cannot be understood leaves the old value. */
export function coerce(f, v, old) {
  if (v === undefined) return old;
  switch (f.type) {
    case 'number': {
      let n = v;
      if (typeof v === 'string') {
        const rel = v.trim().match(/^([+-])\s*(\d+(?:\.\d+)?)$/); // "+5" is a change; negative numbers in range are values
        if (rel && (rel[1] === '+' || (f.min ?? 0) >= 0)) n = Number(old || 0) + Number(rel[1] + rel[2]);
        else n = parseFloat(v.replace(/,(?=\d{3}\b)/g, ''));
      }
      if (!Number.isFinite(n)) return old;
      if (f.min != null) n = Math.max(f.min, n);
      if (f.max != null) n = Math.min(f.max, n);
      return Math.round(n * 100) / 100;
    }
    case 'boolean': return typeof v === 'string' ? /^(true|yes|on|1)$/i.test(v.trim()) : !!v;
    case 'choice': return f.options.find((o) => String(o).toLowerCase() === String(v).trim().toLowerCase()) ?? old;
    case 'list': return (Array.isArray(v) ? v : v == null || v === '' ? [] : String(v).split(/\s*,\s*/)).map((x) => (x && typeof x === 'object' ? Object.values(x).join(' ') : String(x))).filter(Boolean);
    case 'map': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return old;
      const out = { ...(old || {}) };
      for (const [k, x] of Object.entries(v)) if (x == null || x === '') delete out[k]; else out[k] = typeof x === 'object' ? Object.values(x).join(' ') : x;
      return out;
    }
    default: return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}
export const merge = (t, old, changes) => Object.fromEntries(Object.entries(t.fields).map(([k, f]) => [k, coerce(f, changes?.[k], old[k] ?? EMPTY[f.type])]));

/** The state of a tracker as of message i: the newest one saved at or before it. */
export function stateAt(t, msgs, i = msgs.length - 1, macro) {
  for (let k = Math.min(i, msgs.length - 1); k >= 0; k--) {
    const v = msgs[k].extra?.trackers?.[t.id];
    if (v) return { ...defaults(t, macro), ...v };
  }
  return defaults(t, macro);
}
export const setState = (m, id, values) => { const e = (m.extra ||= {}); e.trackers = { ...(e.trackers || {}), [id]: values }; };

// ---------- talking to the models ----------

const nice = (k) => k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ');
const label = (t, k) => t.fields[k].label || nice(k);
const show = (v) => (Array.isArray(v) ? v.join(', ') || 'none' : v && typeof v === 'object' ? Object.entries(v).map(([a, b]) => `${a}: ${b}`).join('; ') || 'none' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v));
export const asText = (t, values) => `[${t.name}]\n${Object.keys(t.fields).map((k) => `${label(t, k)}: ${show(values[k])}${t.fields[k].type === 'number' && t.fields[k].max != null ? `/${t.fields[k].max}` : ''}`).join('\n')}`;

export const describe = (t) => Object.entries(t.fields).map(([k, f]) => `- "${k}": ${{ number: `number${f.min != null || f.max != null ? ` from ${f.min ?? 'any'} to ${f.max ?? 'any'}` : ''}`, text: 'short text', boolean: 'true or false', choice: `one of ${JSON.stringify(f.options)}`, list: 'the full list of short texts', map: 'object of name → value; give only changed names, null removes one' }[f.type]}${f.description ? `. ${f.description}` : ''}`).join('\n');

export function updateRequest(t, values, recent) {
  return [
    { role: 'system', content: `You keep a tracker for a roleplay story up to date. Read the newest messages and work out what changed.\nTracker: ${t.name}\nFields:\n${describe(t)}\n${t.prompt ? `\n${t.prompt}\n` : ''}\nAnswer with one JSON object that holds only the fields that changed, with their new values. Answer {} when nothing changed. Change only what the story shows or clearly implies. No other text.` },
    { role: 'user', content: `Values so far:\n${JSON.stringify(values)}\n\nNewest messages:\n${recent}` },
  ];
}
/** The first JSON object in a model's answer, or null. */
export function readJSON(text) {
  const t = String(text).replace(/<think>[\s\S]*?<\/think>/g, '');
  for (let i = t.indexOf('{'); i >= 0; i = t.indexOf('{', i + 1)) {
    let depth = 0, str = false;
    for (let j = i; j < t.length; j++) {
      const c = t[j];
      if (str) { if (c === '\\') j++; else if (c === '"') str = false; continue; }
      if (c === '"') str = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) {
        try { return JSON.parse(t.slice(i, j + 1).replace(/,\s*([}\]])/g, '$1').replace(/:\s*\+(\d)/g, ': $1')); } catch { break; }
      }
    }
  }
  return null;
}

// Inline: the roleplay model ends its reply with <tracker>{ "id": { changes } }</tracker>.
export const INLINE = /\s*<tracker>([\s\S]*?)(?:<\/tracker>|$)\s*/i;
export const inlinePrompt = (list) => `[After your reply, on a new line, write what changed as <tracker>{"tracker id": {"field": new value}}</tracker>. It is hidden from the reader. Give only changed fields; write <tracker>{}</tracker> when nothing changed.\n${list.map((t) => `Tracker "${t.id}" (${t.name}):\n${describe(t)}${t.prompt ? `\n${t.prompt}` : ''}`).join('\n')}]`;

// ---------- showing ----------

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const percent = (f, v) => { const min = f.min ?? 0, max = f.max ?? 100; return Math.round(Math.max(0, Math.min(1, (Number(v) - min) / (max - min || 1))) * 100); };

/**
 * A small template language: {{field}}, {{percent field}} (place between min and max, 0-100),
 * {{raw field}} (value only, not tappable), {{#if field}}…{{else}}…{{/if}}, {{#unless field}}…{{/unless}},
 * {{#each field}}{{@key}} {{this}}{{/each}} for lists and maps, {{#if field=value}} for choices.
 */
export function render(t, values) {
  return fill(t.html?.trim() || autoHtml(t), t, values, {});
}
function block(src, tag) { // finds the matching close tag, with nesting
  let depth = 0;
  for (const m of src.matchAll(new RegExp(`{{\\s*(#|/)${tag}\\b[^}]*}}`, 'g'))) {
    depth += m[1] === '#' ? 1 : -1;
    if (depth === 0) return { inner: src.slice(0, m.index), end: m.index + m[0].length };
  }
  return { inner: src, end: src.length };
}
function fill(src, t, values, local) {
  let out = '';
  const get = (k) => (k in local ? local[k] : values[k]);
  const truthy = (x) => (Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : x && x !== '0');
  for (let rest = src; rest;) {
    const m = rest.match(/{{\s*(#each|#if|#unless|percent|raw)?\s*([\w@.]+)?(?:\s*=\s*([^}]*?))?\s*}}/);
    if (!m) { out += rest; break; }
    out += rest.slice(0, m.index);
    rest = rest.slice(m.index + m[0].length);
    const [, op, k, eq] = m;
    if (op === '#each') {
      const first = `{{#each}}${rest}`, b = block(first, 'each');
      const inner = b.inner.slice(9), v = get(k) || [];
      rest = first.slice(b.end);
      out += (Array.isArray(v) ? v.map((x, i) => [i + 1, x]) : Object.entries(v)).map(([key, x]) => fill(inner, t, values, { ...local, this: x, '@key': key })).join('');
    } else if (op === '#if' || op === '#unless') {
      const tag = op.slice(1), first = `{{#${tag}}}${rest}`, b = block(first, tag);
      const inner = b.inner.slice(tag.length + 5);
      rest = first.slice(b.end);
      let yes = eq != null ? String(get(k)).toLowerCase() === eq.trim().replace(/^["']|["']$/g, '').toLowerCase() : !!truthy(get(k));
      if (op === '#unless') yes = !yes;
      const [a, z = ''] = splitElse(inner);
      out += fill(yes ? a : z, t, values, local);
    } else if (op === 'percent') out += t.fields[k] ? percent(t.fields[k], get(k)) : '';
    else if (k != null) {
      const v = get(k), text = v === undefined ? '' : esc(show(v));
      const inTag = out.lastIndexOf('<') > out.lastIndexOf('>') || out.lastIndexOf('<style') > out.lastIndexOf('</style>');
      out += op === 'raw' || inTag || k in local || !t.fields[k] ? text : `<span data-field="${k}">${text || '–'}</span>`;
    }
  }
  return out;
}
function splitElse(s) {
  let depth = 0;
  for (const m of s.matchAll(/{{\s*(#if|\/if|else)\b[^}]*}}/g)) {
    if (m[1] === '#if') depth++; else if (m[1] === '/if') depth--;
    else if (depth === 0) return [s.slice(0, m.index), s.slice(m.index + m[0].length)];
  }
  return [s];
}

/** A plain, theme-coloured look for trackers without their own html. */
export function autoHtml(t) {
  const row = ([k, f]) => {
    const name = esc(label(t, k));
    if (f.type === 'number' && f.max != null) return `<div class="r"><b>${name}</b><i class="bar"><i style="width:{{percent ${k}}}%"></i></i>{{${k}}}</div>`;
    if (f.type === 'list') return `<div class="r" data-field="${k}"><b>${name}</b><span class="tags">{{#if ${k}}}{{#each ${k}}}<u>{{this}}</u>{{/each}}{{else}}none{{/if}}</span></div>`;
    if (f.type === 'map') return `<div class="r" data-field="${k}"><b>${name}</b><span class="tags">{{#if ${k}}}{{#each ${k}}}<u>{{@key}}: {{this}}</u>{{/each}}{{else}}none{{/if}}</span></div>`;
    return `<div class="r"><b>${name}</b><span>{{${k}}}</span></div>`;
  };
  return `<style>.r{display:flex;gap:8px;align-items:center;margin:3px 0;font-size:.85em}.r b{color:var(--muted);font-weight:500;min-width:84px}.bar{flex:1;height:6px;border-radius:3px;background:var(--panel-2);overflow:hidden}.bar i{display:block;height:100%;background:var(--accent)}.tags{display:flex;flex-wrap:wrap;gap:4px}.tags u{text-decoration:none;background:var(--panel-2);border-radius:8px;padding:1px 8px}</style>${Object.entries(t.fields).map(row).join('')}`;
}

// ---------- fields as lines of text, for editing by hand ----------
// "Health | number 0-100 | 100 | drops when hurt"

export const fieldsToText = (t) => Object.entries(t.fields).map(([k, f]) => [f.label && f.label !== k && f.label !== nice(k) ? `${k} (${f.label})` : k,
  f.type === 'number' && (f.min != null || f.max != null) ? `number ${f.min ?? ''}-${f.max ?? ''}` : f.type === 'choice' ? `choice ${f.options.join(', ')}` : f.type,
  f.default == null ? '' : typeof f.default === 'object' ? show(f.default).replace(/^none$/, '') : String(f.default), f.description || ''].join(' | ').replace(/( \| )+$/, '')).join('\n');
export function textToFields(text) {
  const out = {};
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [name, type = 'text', def = '', ...desc] = line.split('|').map((x) => x.trim());
    const n = name.match(/^(.*?)\s*\((.*)\)$/) || [null, name, null];
    const key = n[1].trim().replace(/[^\w]+/g, '_').replace(/^(\d)/, '_$1');
    const f = {};
    const num = type.match(/^number\s*(-?[\d.]+)?\s*(?:-|to)\s*(-?[\d.]+)?$/i);
    if (/^number/i.test(type)) { f.type = 'number'; if (num?.[1]) f.min = Number(num[1]); if (num?.[2]) f.max = Number(num[2]); }
    else if (/^choice/i.test(type)) { f.type = 'choice'; f.options = type.slice(6).split(',').map((x) => x.trim()).filter(Boolean); }
    else f.type = /^(yes|bool)/i.test(type) ? 'boolean' : TYPES.includes(type.toLowerCase()) ? type.toLowerCase() : 'text';
    const lab = n[2] || (n[1].trim() !== key ? n[1].trim() : '');
    if (lab) f.label = lab;
    if (def) f.default = f.type === 'number' ? Number(def) : f.type === 'boolean' ? /^(yes|true)$/i.test(def) : f.type === 'list' ? def.split(/\s*,\s*/) : f.type === 'map' ? Object.fromEntries(def.split(/\s*;\s*/).map((x) => x.split(/\s*:\s*/))) : def;
    if (desc.join(' | ')) f.description = desc.join(' | ');
    out[key] = f;
  }
  return out;
}

export const READY = [
  { id: 'scene', name: 'Scene', show: 'panel', fields: {
    time: { type: 'text', default: 'unknown', description: 'day and time of day' }, place: { type: 'text', default: 'unknown' }, weather: { type: 'text', default: 'unknown' },
    outfit: { type: 'text', default: 'unknown', description: 'what {{char}} wears now' }, present: { type: 'list', description: 'who is there' } } },
  { id: 'feelings', name: 'Feelings', show: 'last', prompt: 'Feelings change slowly: a few points per reply, more only for big moments.', fields: {
    affection: { type: 'number', min: 0, max: 100, default: 20, description: "{{char}}'s affection for {{user}}" }, trust: { type: 'number', min: 0, max: 100, default: 20 },
    mood: { type: 'text', default: 'calm', description: 'one or two words' }, thought: { type: 'text', description: 'what {{char}} thinks but does not say, one short sentence' } } },
  { id: 'adventure', name: 'Adventure', show: 'last', prompt: 'Follow the story strictly: remove used items and spent money.', fields: {
    health: { type: 'number', min: 0, max: 100, default: 100, description: 'health of {{user}}' }, stamina: { type: 'number', min: 0, max: 100, default: 100 }, money: { type: 'number', min: 0, default: 10 },
    inventory: { type: 'list', description: 'what {{user}} carries' }, quest: { type: 'text', label: 'Goal', default: 'none yet' }, relations: { type: 'map', description: 'character name → one word' } } },
];
