// Lorebooks / World Info, SillyTavern-compatible (written for RP Harness).
// Reads ST World Info files ({entries:{uid:{...}}}) and V2/V3 card books ({entries:[...]}).

export const POS = { BEFORE: 0, AFTER: 1, AN_TOP: 2, AN_BOTTOM: 3, AT_DEPTH: 4, EM_TOP: 5, EM_BOTTOM: 6, OUTLET: 7 };
export const LOGIC = { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 };
export const ROLES = ['system', 'user', 'assistant'];

const arr = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

// Every field of an entry: our name (= SillyTavern's World Info name), where a V2/V3 card book
// keeps it (a top-level field, or extensions.<name>), and its default.
export const FIELDS = {
  comment: { card: 'comment', def: '' },
  key: { card: 'keys', def: [], list: true },
  keysecondary: { card: 'secondary_keys', def: [], list: true },
  content: { card: 'content', def: '' },
  constant: { card: 'constant', def: false },
  selective: { card: 'selective', def: true },
  selectiveLogic: { ext: 'selectiveLogic', def: 0 },
  order: { card: 'insertion_order', def: 100 },
  position: { ext: 'position', def: 0 },
  disable: { def: false },
  depth: { ext: 'depth', def: 4 },
  role: { ext: 'role', def: 0 },
  probability: { ext: 'probability', def: 100 },
  useProbability: { ext: 'useProbability', def: true },
  caseSensitive: { ext: 'case_sensitive', def: null },
  matchWholeWords: { ext: 'match_whole_words', def: null },
  scanDepth: { ext: 'scan_depth', def: null },
  excludeRecursion: { ext: 'exclude_recursion', def: false },
  preventRecursion: { ext: 'prevent_recursion', def: false },
  delayUntilRecursion: { ext: 'delay_until_recursion', def: false },
  sticky: { ext: 'sticky', def: null },
  cooldown: { ext: 'cooldown', def: null },
  delay: { ext: 'delay', def: null },
  group: { ext: 'group', def: '' },
  groupOverride: { ext: 'group_override', def: false },
  groupWeight: { ext: 'group_weight', def: 100 },
  useGroupScoring: { ext: 'use_group_scoring', def: null },
  characterFilter: { ext: 'character_filter', def: null },
  triggers: { ext: 'triggers', def: [], list: true },
  outletName: { ext: 'outlet_name', def: '' },
  ignoreBudget: { ext: 'ignore_budget', def: false },
  matchPersonaDescription: { ext: 'match_persona_description', def: false },
  matchCharacterDescription: { ext: 'match_character_description', def: false },
  matchCharacterPersonality: { ext: 'match_character_personality', def: false },
  matchScenario: { ext: 'match_scenario', def: false },
  matchCreatorNotes: { ext: 'match_creator_notes', def: false },
};

/** Reads an entry of a card book (isCard) or a World Info file into one shape. */
export function readEntry(e, uid = 0, isCard = false) {
  const out = { uid: (isCard ? e.id : e.uid) ?? uid };
  const x = e.extensions || {};
  for (const [k, f] of Object.entries(FIELDS)) {
    let v = isCard ? (f.card ? e[f.card] : f.ext ? x[f.ext] : undefined) : e[k];
    if (v === undefined || (v === null && f.def !== null)) v = f.def;
    out[k] = f.list ? arr(v) : v;
  }
  if (isCard) {
    if (!out.comment) out.comment = e.name || '';
    out.disable = e.enabled === false;
    out.position = x.position ?? (e.position === 'after_char' ? POS.AFTER : POS.BEFORE);
    out.caseSensitive = e.case_sensitive ?? x.case_sensitive ?? null;
  }
  return out;
}

/** Writes one field back into the raw entry, in the place its format uses. */
export function writeField(e, k, v, isCard = false) {
  const f = FIELDS[k];
  if (!f) throw new Error(`Unknown lorebook field "${k}" (known: ${Object.keys(FIELDS).join(', ')})`);
  if (!isCard) { e[k] = v; return; }
  if (k === 'disable') { e.enabled = !v; return; }
  if (f.card) { e[f.card] = v; return; }
  e.extensions = { ...(e.extensions || {}), [f.ext]: v };
  if (k === 'position') e.position = v === POS.AFTER ? 'after_char' : 'before_char';
  if (k === 'caseSensitive') e.case_sensitive = v ?? undefined;
}

/** The raw entries of a book as [key, entry], and whether it is a card book (array). */
export const rawEntries = (book) => (Array.isArray(book.entries) ? book.entries.map((e, i) => [String(i), e]) : Object.entries(book.entries || {}));

/** Adds an entry with the given fields to a raw book. Returns its key. */
export function addEntry(book, fields = {}) {
  const isCard = Array.isArray(book.entries);
  book.entries ||= {};
  const ids = rawEntries(book).map(([k, e]) => Number(e.uid ?? e.id ?? k)).filter(Number.isFinite);
  const uid = ids.length ? Math.max(...ids) + 1 : 0;
  const e = isCard ? { id: uid, keys: [], secondary_keys: [], content: '', enabled: true, insertion_order: 100, position: 'before_char', extensions: {} } : { uid };
  for (const [k, f] of Object.entries(FIELDS)) if (!isCard) e[k] = structuredClone(f.def);
  for (const [k, v] of Object.entries(fields)) writeField(e, k, FIELDS[k]?.list ? arr(v) : v, isCard);
  if (isCard) { book.entries.push(e); return String(book.entries.length - 1); }
  e.addMemo = true;
  book.entries[uid] = e;
  return String(uid);
}

// ---------- V3 decorators: lines like "@@depth 2" at the top of an entry ----------
const DECORATORS = {
  activate: (e) => { e.forceOn = true; }, dont_activate: (e) => { e.forceOff = true; },
  depth: (e, v) => { e.position = POS.AT_DEPTH; e.depth = Number(v) || 0; },
  role: (e, v) => { const i = ROLES.indexOf(v); if (i >= 0) { e.role = i; if (e.position !== POS.AT_DEPTH) { e.position = POS.AT_DEPTH; e.depth ??= 4; } } },
  position: (e, v) => { if (v === 'after_desc') e.position = POS.AFTER; else if (v === 'before_desc') e.position = POS.BEFORE; else return false; },
  scan_depth: (e, v) => { e.scanDepth = Number(v); },
  activate_only_after: (e, v) => { e.onlyAfter = Number(v); },
  activate_only_every: (e, v) => { e.onlyEvery = Number(v); },
  keep_activate_after_match: (e) => { e.sticky = 1e9; },
  dont_activate_after_match: (e) => { e.cooldown = 1e9; },
  additional_keys: (e, v) => { e.requiredKeys = arr(v); },
  exclude_keys: (e, v) => { e.excludeKeys = arr(v); },
  is_greeting: (e, v) => { e.onlyGreeting = Number(v); },
  ignore_on_max_context: (e) => { e.lowPriority = true; },
};
/** Applies and removes the decorators of an entry. "@@@name" lines are fallbacks for an unknown one above. */
export function applyDecorators(entry) {
  if (!/^\s*@@/.test(entry.content || '')) return entry;
  const e = { ...entry };
  const lines = e.content.replace(/^\s+/, '').split('\n');
  let known = true;
  while (lines.length && lines[0].startsWith('@@')) {
    const m = lines.shift().match(/^(@{2,3})(\w+)\s*(.*)$/);
    if (!m) continue;
    if (m[1] === '@@@' && known) continue; // the main decorator worked
    const fn = DECORATORS[m[2]];
    known = !!fn && fn(e, m[3].trim()) !== false;
  }
  e.content = lines.join('\n');
  return e;
}

/** @returns {{name:string, entries:object[]}} */
export function normalizeBook(json, fallbackName = 'Lorebook') {
  if (!json || typeof json !== 'object') throw new Error('Not a lorebook');
  const name = json.name || fallbackName;
  if (Array.isArray(json.entries)) return { name, entries: json.entries.map((e, i) => ({ ...readEntry(e, i, true), book: name })) };
  if (json.entries && typeof json.entries === 'object') {
    return { name, entries: Object.entries(json.entries).map(([k, e]) => ({ ...readEntry(e, k), book: name })) };
  }
  throw new Error('Not a lorebook (no entries)');
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function keyMatches(key, text, entry, defaults) {
  const k = String(key).trim();
  if (!k) return false;
  const m = /^\/([\w\W]+?)\/([gimsuy]*)$/.exec(k);
  if (m) { try { return new RegExp(m[1], m[2]).test(text); } catch { return false; } }
  const cs = entry.caseSensitive ?? defaults.caseSensitive;
  const whole = entry.matchWholeWords ?? defaults.matchWholeWords;
  const hay = cs ? text : text.toLowerCase();
  const needle = cs ? k : k.toLowerCase();
  if (!whole || /\s/.test(needle)) return hay.includes(needle);
  return new RegExp(`(?:^|\\W)(${esc(needle)})(?:$|\\W)`, cs ? '' : 'i').test(text);
}

/** The primary keys that match, or null when the entry does not fire (secondary keys included). */
function entryHit(e, text, defaults) {
  const hit = (k) => keyMatches(k, text, e, defaults);
  if (e.excludeKeys?.some(hit)) return null;
  if (e.requiredKeys?.length && !e.requiredKeys.some(hit)) return null;
  const primary = e.key.filter(hit);
  if (!primary.length) return null;
  if (!e.selective || !e.keysecondary.length) return primary;
  const hits = e.keysecondary.map(hit);
  const ok = { [LOGIC.AND_ALL]: () => hits.every(Boolean), [LOGIC.NOT_ANY]: () => !hits.some(Boolean),
    [LOGIC.NOT_ALL]: () => !hits.every(Boolean) }[e.selectiveLogic] || (() => hits.some(Boolean));
  return ok() ? [...primary, ...e.keysecondary.filter((_, i) => hits[i])] : null;
}

export const entryKey = (e) => `${e.book || ''}|${e.uid}`;
export const entryLabel = (e) => e.comment || e.key?.slice(0, 3).join(', ') || `#${e.uid}`;

/**
 * Sticky and cooldown, worked out from the chat itself: each reply remembers which timed entries
 * it triggered (msg.wi), so swiping, deleting or branching always gives the right state.
 * Same windows as SillyTavern: sticky for the next N messages, then cooldown for N.
 */
function timedState(e, chat) {
  if (!e.sticky && !e.cooldown) return {};
  const k = entryKey(e), L = chat.length;
  for (let i = chat.length - 1; i >= 0; i--) {
    if (!chat[i].wi?.includes(k)) continue;
    const stickyEnd = i + (Number(e.sticky) || 0);
    if (e.sticky && L < stickyEnd) return { sticky: true, left: stickyEnd - L };
    if (e.cooldown && L < stickyEnd + Number(e.cooldown)) return { cooldown: true, left: stickyEnd + Number(e.cooldown) - L };
    return {};
  }
  return {};
}

const split = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

/** Inclusion groups: only one entry per group stays (sticky, then override by order, then score, then weighted luck). */
function filterGroups(cands, active, score, defaults) {
  const drop = new Map();
  const groups = {};
  for (const e of cands) for (const g of split(e.group)) (groups[g] ||= []).push(e);
  for (const [g, list0] of Object.entries(groups)) {
    let list = list0.filter((e) => !drop.has(e));
    const lose = (keep) => { for (const e of list) if (e !== keep) drop.set(e, `group "${g}": ${keep ? `"${entryLabel(keep)}" won` : 'already active'}`); };
    if ([...active.keys()].some((e) => split(e.group).includes(g))) { lose(null); continue; }
    if (list.length < 2) continue;
    if (list.some((e) => e.useGroupScoring ?? defaults.useGroupScoring)) {
      const best = Math.max(...list.map((e) => score.get(e) || 0));
      for (const e of list) if ((score.get(e) || 0) < best && (e.useGroupScoring ?? defaults.useGroupScoring)) drop.set(e, `group "${g}": lower score`);
      list = list.filter((e) => !drop.has(e));
    }
    const over = list.filter((e) => e.groupOverride).sort((a, b) => b.order - a.order)[0];
    if (over) { lose(over); continue; }
    const total = list.reduce((n, e) => n + (Number(e.groupWeight) || 0), 0);
    let r = Math.random() * total, win = list[0];
    for (const e of list) { r -= Number(e.groupWeight) || 0; if (r <= 0) { win = e; break; } }
    lose(win);
  }
  return drop;
}

/**
 * Decides which lorebook entries go into the prompt.
 * @param {object} p
 * @param {{entries:object[]}[]} p.books
 * @param {(string|object)[]} p.messages  chat texts or messages, newest LAST
 * @param {number} [p.scanDepth=2]
 * @param {number} [p.budget]    token budget
 * @param {(s:string)=>string} [p.macro]
 * @param {object} [p.sources]   { persona, description, personality, scenario, creatorNotes } for "also match" options
 * @param {object} [p.character] { id, name, tags } for character filters
 * @param {string} [p.type]      generation type, for entry triggers
 */
export function activateWorldInfo({ books, messages, scanDepth = 2, budget = 2048, macro = (s) => s, recursive = false, caseSensitive = false,
  matchWholeWords = false, useGroupScoring = false, sources = {}, character = {}, type = 'normal' }) {
  const defaults = { caseSensitive, matchWholeWords, useGroupScoring };
  const chat = messages.map((m) => (typeof m === 'string' ? { content: m } : m));
  const L = chat.length;
  const replies = chat.filter((m) => m.role === 'assistant').length;
  const texts = chat.filter((m) => !m.hidden).map((m) => m.content);
  const inactive = []; // for the lore panel: entries that matched but were held back, and why
  const active = new Map(); // entry -> why it fired
  const sticky = new Set();
  const all = [];
  for (const raw of books.flatMap((b) => b.entries)) {
    if (raw.disable || !raw.content) continue;
    const e = applyDecorators(raw);
    if (e.forceOff) continue;
    if (e.triggers?.length && !e.triggers.includes(type)) continue;
    const cf = e.characterFilter;
    if (cf && (cf.names?.length || cf.tags?.length)) {
      const mine = [character.id, character.name].filter(Boolean).map((x) => String(x).toLowerCase());
      const tags = (character.tags || []).map((t) => String(t).toLowerCase());
      const inIt = (cf.names || []).some((n) => mine.includes(String(n).toLowerCase())) || (cf.tags || []).some((t) => tags.includes(String(t).toLowerCase()));
      if (inIt === !!cf.isExclude) continue;
    }
    if (e.onlyAfter && replies < e.onlyAfter) continue;
    if (e.onlyEvery && (replies + 1) % e.onlyEvery !== 0) continue;
    if (e.onlyGreeting != null && (chat[0]?.swipe ?? 0) !== e.onlyGreeting) continue;
    if (e.delay && L < Number(e.delay)) { inactive.push({ name: entryLabel(e), book: e.book || '', why: `waits until the chat has ${e.delay} messages` }); continue; }
    const t = timedState(e, chat);
    if (t.sticky) { active.set(e, `sticky (${t.left} more)`); sticky.add(e); continue; }
    if (t.cooldown) { inactive.push({ name: entryLabel(e), book: e.book || '', why: `cooling down (${t.left} more messages)` }); continue; }
    all.push(e);
  }

  const extra = (e) => [e.matchPersonaDescription && sources.persona, e.matchCharacterDescription && sources.description, e.matchCharacterPersonality && sources.personality,
    e.matchScenario && sources.scenario, e.matchCreatorNotes && sources.creatorNotes].filter(Boolean).join('\n');
  const recent = (e) => { const d = e.scanDepth ?? scanDepth; return [d > 0 ? texts.slice(-d).join('\n') : '', extra(e)].filter(Boolean).join('\n'); };
  const failed = new Set();
  const score = new Map();
  let recursed = '';
  const levels = [...new Set(all.map((e) => Number(e.delayUntilRecursion) || 0).filter(Boolean))].sort((a, b) => a - b);
  let level = 0;
  for (let pass = 0; pass < 12; pass++) {
    const cands = new Map();
    for (const e of all) {
      if (active.has(e) || failed.has(e)) continue;
      const wait = Number(e.delayUntilRecursion) || 0;
      if (wait && (pass === 0 || wait > level)) continue;
      if (e.constant || e.forceOn) { cands.set(e, 'always on'); continue; }
      const base = recent(e);
      let hit = base && entryHit(e, base, defaults), why = '';
      if (hit) why = `key "${hit[0]}"`;
      else if (pass > 0 && !e.excludeRecursion && recursed) {
        hit = entryHit(e, base + '\n' + recursed, defaults);
        if (hit) why = `key "${hit[0]}" in another entry`;
      }
      if (hit) { cands.set(e, why); score.set(e, hit.length); }
    }
    const drop = filterGroups([...cands.keys()], active, score, defaults);
    let added = 0;
    const fresh = [];
    for (const [e, why] of cands) {
      if (drop.has(e)) { failed.add(e); inactive.push({ name: entryLabel(e), book: e.book || '', why: drop.get(e) }); continue; }
      if (e.useProbability && e.probability < 100 && Math.random() * 100 >= e.probability) {
        failed.add(e); inactive.push({ name: entryLabel(e), book: e.book || '', why: `missed its ${e.probability}% chance` }); continue;
      }
      active.set(e, why); fresh.push(e); added++;
    }
    if (pass === 0) fresh.push(...sticky);
    recursed = [recursed, ...fresh.filter((e) => !e.preventRecursion).map((e) => e.content)].filter(Boolean).join('\n');
    if (!recursive) break;
    const next = levels.find((l) => l > level);
    if (added && pass > 0) continue;
    if (added && pass === 0) { level = levels[0] || 0; continue; }
    if (next == null) break;
    level = next; // nothing new: let the next "delay until recursion" level in
  }

  // Budget: higher order wins; output in ascending order.
  const picked = [];
  const overBudget = [];
  let used = 0;
  const rank = (e) => (e.lowPriority ? -1e9 : 0) + Number(e.order || 0);
  for (const e of [...active.keys()].sort((a, b) => rank(b) - rank(a))) {
    const content = macro(e.content);
    const cost = Math.ceil(content.length / 3.5);
    if (used + cost > budget && !e.constant && !e.ignoreBudget) { overBudget.push(e); continue; }
    if (!e.ignoreBudget) used += cost;
    picked.push({ ...e, content, tokens: cost, why: active.get(e), src: e });
  }
  picked.sort((a, b) => a.order - b.order);

  const out = { before: [], after: [], anTop: [], anBottom: [], emTop: [], emBottom: [], depth: [], outlets: {},
    // For the prompt inspector: which entries fired and why, and which were held back or dropped for the budget.
    fired: picked.map((e) => ({ name: entryLabel(e), book: e.book || '', constant: e.constant, position: e.position, order: e.order, tokens: e.tokens, why: e.why })),
    overBudget: overBudget.map((e) => ({ name: entryLabel(e), book: e.book || '' })), inactive, tokens: used,
    // Timed entries triggered now (not carried over): saved on the reply, see timedState.
    timed: picked.filter((e) => (e.sticky || e.cooldown) && !sticky.has(e.src)).map(entryKey) };
  for (const e of picked) {
    switch (Number(e.position)) {
      case POS.AFTER: out.after.push(e.content); break;
      case POS.AN_TOP: out.anTop.push(e.content); break;
      case POS.AN_BOTTOM: out.anBottom.push(e.content); break;
      case POS.EM_TOP: out.emTop.push(e.content); break;
      case POS.EM_BOTTOM: out.emBottom.push(e.content); break;
      case POS.AT_DEPTH: out.depth.push({ content: e.content, depth: Number(e.depth ?? 4), role: ROLES[e.role] || 'system', order: e.order, name: entryLabel(e) }); break;
      case POS.OUTLET: { const n = String(e.outletName || '').trim(); if (n) out.outlets[n] = [out.outlets[n], e.content].filter(Boolean).join('\n'); break; }
      default: out.before.push(e.content);
    }
  }
  return out;
}
