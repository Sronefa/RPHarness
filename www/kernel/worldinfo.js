// Lorebooks / World Info, SillyTavern-compatible (written for RP Harness).
// Reads ST World Info files ({entries:{uid:{...}}}) and V2/V3 card books ({entries:[...]}).

export const POS = { BEFORE: 0, AFTER: 1, AN_TOP: 2, AN_BOTTOM: 3, AT_DEPTH: 4, EM_TOP: 5, EM_BOTTOM: 6 };
const LOGIC = { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 };
const ROLES = ['system', 'user', 'assistant'];

const arr = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

function fromCardEntry(e, i) {
  const x = e.extensions || {};
  return {
    uid: e.id ?? i,
    comment: e.comment || e.name || '',
    key: arr(e.keys),
    keysecondary: arr(e.secondary_keys),
    content: e.content || '',
    constant: !!e.constant,
    selective: e.selective ?? true,
    selectiveLogic: x.selectiveLogic ?? LOGIC.AND_ANY,
    order: e.insertion_order ?? 100,
    position: x.position ?? (e.position === 'after_char' ? POS.AFTER : POS.BEFORE),
    disable: e.enabled === false,
    depth: x.depth ?? 4,
    role: x.role ?? 0,
    probability: x.probability ?? 100,
    useProbability: x.useProbability ?? true,
    caseSensitive: e.case_sensitive ?? x.case_sensitive ?? null,
    matchWholeWords: x.match_whole_words ?? null,
    excludeRecursion: !!x.exclude_recursion,
    preventRecursion: !!x.prevent_recursion,
    scanDepth: x.scan_depth ?? null,
  };
}

function fromStEntry(e, uid) {
  return {
    uid: e.uid ?? uid,
    comment: e.comment || '',
    key: arr(e.key),
    keysecondary: arr(e.keysecondary),
    content: e.content || '',
    constant: !!e.constant,
    selective: e.selective ?? true,
    selectiveLogic: e.selectiveLogic ?? LOGIC.AND_ANY,
    order: e.order ?? 100,
    position: e.position ?? POS.BEFORE,
    disable: !!e.disable,
    depth: e.depth ?? 4,
    role: e.role ?? 0,
    probability: e.probability ?? 100,
    useProbability: e.useProbability ?? true,
    caseSensitive: e.caseSensitive ?? null,
    matchWholeWords: e.matchWholeWords ?? null,
    excludeRecursion: !!e.excludeRecursion,
    preventRecursion: !!e.preventRecursion,
    scanDepth: e.scanDepth ?? null,
  };
}

/** @returns {{name:string, entries:object[]}} */
export function normalizeBook(json, fallbackName = 'Lorebook') {
  if (!json || typeof json !== 'object') throw new Error('Not a lorebook');
  const name = json.name || fallbackName;
  if (Array.isArray(json.entries)) return { name, entries: json.entries.map((e, i) => ({ ...fromCardEntry(e, i), book: name })) };
  if (json.entries && typeof json.entries === 'object') {
    return { name, entries: Object.entries(json.entries).map(([k, e]) => ({ ...fromStEntry(e, k), book: name })) };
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

function entryHit(e, text, defaults) {
  const primary = e.key.some((k) => keyMatches(k, text, e, defaults));
  if (!primary) return false;
  if (!e.selective || !e.keysecondary.length) return true;
  const hits = e.keysecondary.map((k) => keyMatches(k, text, e, defaults));
  switch (e.selectiveLogic) {
    case LOGIC.AND_ALL: return hits.every(Boolean);
    case LOGIC.NOT_ANY: return !hits.some(Boolean);
    case LOGIC.NOT_ALL: return !hits.every(Boolean);
    default: return hits.some(Boolean);
  }
}

/**
 * @param {object} p
 * @param {{entries:object[]}[]} p.books
 * @param {string[]} p.messages  chat texts, newest LAST
 * @param {number} [p.scanDepth=2]
 * @param {number} [p.budget]    token budget
 * @param {(s:string)=>string} [p.macro]
 */
export function activateWorldInfo({ books, messages, scanDepth = 2, budget = 2048, macro = (s) => s, recursive = false, caseSensitive = false, matchWholeWords = false }) {
  const defaults = { caseSensitive, matchWholeWords };
  const all = books.flatMap((b) => b.entries).filter((e) => !e.disable && e.content);
  const recent = (depth) => messages.slice(-depth).join('\n');
  const active = new Map();
  let scanText = '';
  for (let pass = 0; pass < (recursive ? 4 : 1); pass++) {
    let added = 0;
    for (const e of all) {
      if (active.has(e)) continue;
      const base = recent(e.scanDepth ?? scanDepth);
      const text = pass === 0 ? base : (e.excludeRecursion ? '' : scanText);
      if (pass === 0 && e.constant) { active.set(e, true); added++; continue; }
      if (text && entryHit(e, text, defaults)) {
        if (e.useProbability && e.probability < 100 && Math.random() * 100 >= e.probability) continue;
        active.set(e, true); added++;
      }
    }
    scanText = [...active.keys()].filter((e) => !e.preventRecursion).map((e) => e.content).join('\n');
    if (!added) break;
  }

  // Budget: higher order wins; output in ascending order.
  const picked = [];
  const overBudget = [];
  let used = 0;
  for (const e of [...active.keys()].sort((a, b) => b.order - a.order)) {
    const content = macro(e.content);
    const cost = Math.ceil(content.length / 3.5);
    if (used + cost > budget && !e.constant) { overBudget.push(e); continue; }
    used += cost;
    picked.push({ ...e, content, tokens: cost });
  }
  picked.sort((a, b) => a.order - b.order);

  const label = (e) => e.comment || e.key?.slice(0, 3).join(', ') || `#${e.uid}`;
  const out = { before: [], after: [], anTop: [], anBottom: [], emTop: [], emBottom: [], depth: [],
    // For the prompt inspector: which entries fired, and which were dropped for the budget.
    fired: picked.map((e) => ({ name: label(e), book: e.book || '', constant: e.constant, position: e.position, order: e.order, tokens: e.tokens })),
    overBudget: overBudget.map((e) => ({ name: label(e), book: e.book || '' })), tokens: used };
  for (const e of picked) {
    switch (e.position) {
      case POS.AFTER: out.after.push(e.content); break;
      case POS.AN_TOP: out.anTop.push(e.content); break;
      case POS.AN_BOTTOM: out.anBottom.push(e.content); break;
      case POS.EM_TOP: out.emTop.push(e.content); break;
      case POS.EM_BOTTOM: out.emBottom.push(e.content); break;
      case POS.AT_DEPTH: out.depth.push({ content: e.content, depth: e.depth ?? 4, role: ROLES[e.role] || 'system', order: e.order }); break;
      default: out.before.push(e.content);
    }
  }
  return out;
}
