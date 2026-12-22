// The logic of the memory pack, without any interface. Everything a chat remembers sits on its
// messages, in msg.extra.memory = { sum, hash, long, facts, scene }, so swipes, edits, deleted
// messages and branches always have the right memory.

export const mem = (m) => m.extra?.memory || {};
export const setMem = (m, patch) => { (m.extra ||= {}).memory = { ...mem(m), ...patch }; };

export const hash = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 0x01000193); return (x >>> 0).toString(36); };
export const tokens = (s) => Math.ceil(s.length / 3.5);
/** Message text without markup, code blocks and hidden thinking. */
export const plain = (s) => String(s || '').replace(/<(style|script|think|thinking)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
/** The summary of a message, unless its text changed since. */
export const summary = (m) => (mem(m).sum && mem(m).hash === hash(m.content) ? mem(m).sum : '');

/** Index of the first message that stays word for word. */
export function cutoff(msgs, keep) {
  let left = Math.max(0, keep);
  for (let i = msgs.length - 1; i >= 0; i--) if (!msgs[i].hidden && left-- <= 0) return i + 1;
  return 0;
}

/** Scenes, oldest first: { ...scene, from, to }. A scene goes from the end of the one before to its own message. */
export function scenes(msgs) {
  const out = [];
  let from = 0;
  msgs.forEach((m, i) => { if (mem(m).scene) { out.push({ ...mem(m).scene, from, to: i }); from = i + 1; } });
  return out;
}

/** Older messages that still need a summary. */
export function pending(msgs, keep) {
  const end = cutoff(msgs, keep);
  const done = scenes(msgs).at(-1)?.to ?? -1;
  return msgs.map((m, i) => i).filter((i) => i > done && i < end && !msgs[i].hidden && msgs[i].role !== 'system' && plain(msgs[i].content) && !summary(msgs[i]));
}

/**
 * What the memory adds to a prompt, and which messages it stands in for.
 * @returns {{ text, hide: Set<number>, book, shown: number[] }}
 */
export function build(msgs, s, recalled = []) {
  const end = cutoff(msgs, s.keep);
  const all = scenes(msgs);
  const covered = (i) => all.some((x) => i >= x.from && i <= x.to);
  const hide = new Set();
  const facts = [], recent = [], shown = [];
  let room = s.budget;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i], sum = summary(m);
    facts.unshift(...(mem(m).facts || []));
    if (mem(m).long && sum) facts.unshift(sum);
    if (i >= end || m.hidden) continue;
    if (covered(i)) { hide.add(i); continue; }
    if (!sum || !s.auto) continue;
    hide.add(i);
    if (mem(m).long) continue;
    const cost = tokens(sum) + 2;
    if (room - cost < 0) { room = 0; continue; }
    room -= cost;
    recent.unshift(sum); shown.unshift(i);
  }
  const entries = {};
  all.forEach((x, n) => { entries[n] = { uid: n, comment: x.title || `Scene ${n + 1}`, key: x.keys || [], content: `[Past scene: ${x.title}]\n${x.text}`, constant: !!x.always || n >= all.length - s.recentScenes, position: 1, order: 50 + n, ignoreBudget: true, preventRecursion: true, excludeRecursion: true }; });
  const text = [
    facts.length && `Facts to remember:\n${facts.map((x) => `- ${x}`).join('\n')}`,
    recalled.length && `Moments from earlier that may matter now:\n${recalled.map((x) => `- ${x}`).join('\n')}`,
    recent.length && `What happened before the messages below, oldest first:\n${recent.map((x) => `- ${x}`).join('\n')}`,
  ].filter(Boolean).join('\n\n');
  return { text: text && `[Memory of the story so far]\n${text}`, hide, shown, book: all.length ? { name: 'Memories', entries } : null };
}

export function summaryRequest(msgs, idx, names, style) {
  const before = msgs.slice(0, idx[0]).map(summary).filter(Boolean).slice(-6);
  const who = (m) => m.name || (m.role === 'user' ? names.user : names.char);
  return [
    { role: 'system', content: `You keep the memory of an ongoing roleplay story. For each numbered message, write one line that starts with its number, like "#12: ...". Say in the past tense and third person, with names, what matters later: actions, decisions, promises, feelings that changed, new facts, places, objects, injuries, time. Leave out style and small talk. At most 35 words a line, in the language of the message. Write only these lines.${style ? `\n${style}` : ''}` },
    { role: 'user', content: `${before.length ? `Earlier:\n${before.map((x) => `- ${x}`).join('\n')}\n\n` : ''}${idx.map((i) => `#${i} ${who(msgs[i])}:\n${plain(msgs[i].content).slice(0, 6000)}`).join('\n\n')}` },
  ];
}
export function readSummaries(text, idx) {
  const out = new Map();
  let at = null;
  for (const line of String(text).replace(/<think>[\s\S]*?<\/think>/g, '').split('\n')) {
    const m = line.match(/^[\s*-]*#(\d+)\W{0,4}\s*(.*)$/);
    if (m) { at = idx.includes(+m[1]) ? +m[1] : null; if (at != null) out.set(at, m[2].trim()); } else if (at != null && line.trim()) out.set(at, `${out.get(at)} ${line.trim()}`.trim());
  }
  for (const [k, v] of out) if (!v) out.delete(k);
  return out;
}

export function sceneRequest(msgs, from, to, names, style) {
  const who = (m) => m.name || (m.role === 'user' ? names.user : names.char);
  let left = 60000; // characters; older parts of a very long scene are given as summaries
  const parts = [];
  for (let i = to; i >= from; i--) {
    const m = msgs[i];
    if (m.role === 'system') continue;
    const full = plain(m.content);
    const t = left > full.length ? full : summary(m) || full.slice(0, 200);
    left -= t.length;
    parts.unshift(`${who(m)}: ${t}`);
  }
  return [
    { role: 'system', content: `You turn a finished roleplay scene into a memory for later. Answer with one JSON object only: {"title": "short name", "keywords": ["5 to 10 names, places, objects or topics that would bring this scene back"], "memory": "120 to 250 words, past tense, third person: what happened, what changed between the characters, promises, secrets, open threads, the state of things at the end"}. Use the language of the story.${style ? `\n${style}` : ''}` },
    { role: 'user', content: parts.join('\n\n') },
  ];
}
export function readScene(text) {
  const t = String(text).replace(/<think>[\s\S]*?<\/think>/g, '');
  const raw = t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1);
  try {
    const j = JSON.parse(raw);
    if (j.memory) return { title: String(j.title || 'Scene'), keys: [].concat(j.keywords || []).map(String), text: String(j.memory) };
  } catch {}
  return { title: 'Scene', keys: [], text: t.replace(/```(json)?/g, '').trim() }; // still useful, the user can edit it
}

// ---------- recall by meaning ----------

/** Pieces of a message, cut at paragraphs, each small enough to put back in a prompt. */
export function chunks(text, size = 700) {
  const out = [];
  let cur = '';
  for (const p of plain(text).split('\n')) {
    for (const part of p.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) || []) {
      if (cur && cur.length + part.length > size) { out.push(cur); cur = ''; }
      cur += (cur ? '\n' : '') + part;
    }
  }
  if (cur) out.push(cur);
  return out.filter((c) => c.length > 30);
}
/** A vector as text: unit length, one byte per number. */
export function pack(v) {
  const len = Math.hypot(...v) || 1;
  let max = 0;
  for (const x of v) max = Math.max(max, Math.abs(x));
  let s = '';
  for (const x of v) s += String.fromCharCode((Math.round((x / max) * 127) + 256) % 256);
  return `${(max / len).toPrecision(6)}:${btoa(s)}`;
}
export function unpack(t) {
  const [k, b] = t.split(':');
  const s = atob(b), out = new Float32Array(s.length), f = Number(k) / 127;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[i] = (c > 127 ? c - 256 : c) * f; }
  return out;
}
export const dot = (a, b) => { let n = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) n += a[i] * b[i]; return n; };
