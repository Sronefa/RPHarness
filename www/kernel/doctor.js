// The card and preset doctor: finds common mistakes that make roleplay worse, in plain words.
// Each finding: { level: "problem" | "hint", text, fix? }. fix changes the object in place.

import { evaluateMacros, makeEnv } from './macros.js';
import { regexFromString } from './regex.js';
import { rawEntries, readEntry, entryLabel } from './worldinfo.js';
import { tokens, getOrder } from './preset.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const list = (a, n = 5) => `${a.slice(0, n).join(', ')}${a.length > n ? ` and ${a.length - n} more` : ''}`;

/** {{macros}} the app does not know, and braces that never close. */
function macroProblems(text, where, card) {
  const out = [];
  if (!text?.includes('{{')) return out;
  if ((text.match(/{{/g) || []).length > (text.match(/}}/g) || []).length) out.push({ level: 'problem', text: `${where}: a {{macro}} is not closed with }}.` });
  let done = '';
  try { done = evaluateMacros(text, { env: { ...makeEnv({ card }), outlets: new Proxy({}, { get: () => ' ' }) }, vars: { local: {}, global: {} }, chat: [] }); } catch { return out; }
  const left = [...new Set(done.match(/{{[^{}]*}}/g) || [])];
  if (left.length) out.push({ level: 'hint', text: `${where}: the app does not know ${list(left)}. The model will see it as it is.` });
  return out;
}
function regexProblems(scripts, where) {
  return (scripts || []).filter((s) => s.findRegex && !regexFromString(s.findRegex)).map((s) => ({ level: 'problem', text: `${where}: the pattern of "${s.scriptName}" is not valid.` }));
}

export function checkBook(book, where = 'Lorebook') {
  const isCard = Array.isArray(book?.entries), out = [], keys = new Map();
  const all = rawEntries(book || { entries: {} }).map(([k, raw]) => readEntry(raw, k, isCard)).filter((e) => !e.disable);
  const dead = all.filter((e) => !e.constant && !e.key.some((k) => String(k).trim()) && !/^@@/m.test(e.content));
  if (dead.length) out.push({ level: 'problem', text: `${where}: ${dead.length} entr${dead.length > 1 ? 'ies' : 'y'} can never fire, without keys and not always on: ${list(dead.map(entryLabel))}.` });
  const empty = all.filter((e) => !e.content.trim());
  if (empty.length) out.push({ level: 'hint', text: `${where}: no text in ${list(empty.map(entryLabel))}.` });
  const short = all.filter((e) => !e.constant && e.key.some((k) => /^\p{Script=Latin}{1,2}$/u.test(String(k).trim())));
  if (short.length) out.push({ level: 'hint', text: `${where}: very short keys fire inside other words: ${list(short.map(entryLabel))}. Use longer keys, or whole words only.` });
  const bad = all.filter((e) => e.key.some((k) => { const m = /^\/(.+)\/([a-z]*)$/s.exec(String(k).trim()); return m && !regexFromString(String(k).trim()); }));
  if (bad.length) out.push({ level: 'problem', text: `${where}: a key that is a broken pattern in ${list(bad.map(entryLabel))}.` });
  for (const e of all) for (const k of e.key) { const n = String(k).trim().toLowerCase(); if (n) keys.set(n, (keys.get(n) || 0) + 1); }
  const always = all.filter((e) => e.constant).reduce((n, e) => n + tokens(e.content), 0);
  if (always > 2000) out.push({ level: 'hint', text: `${where}: entries that are always on take about ${always} tokens in every prompt.` });
  return out;
}

export function checkCard(card, { userName = '' } = {}) {
  const d = card.data || card, out = [];
  if (!d.first_mes?.trim()) out.push({ level: 'problem', text: 'There is no first message. The chat starts empty and the model has no example of the style.' });
  if (!d.description?.trim() && !d.personality?.trim()) out.push({ level: 'problem', text: 'There is no description. The model can only guess who this is.' });
  const always = ['description', 'personality', 'scenario'].reduce((n, k) => n + tokens(d[k]), 0);
  if (always > 3000) out.push({ level: 'hint', text: `Description, personality and scenario take about ${always} tokens in every prompt. Details that rarely matter fit better in the character's lorebook.` });
  if (d.mes_example?.trim() && !/<START>/i.test(d.mes_example)) out.push({ level: 'hint', text: 'The example dialogue has no <START> line, so all of it counts as one example.', fix: () => { d.mes_example = `<START>\n${d.mes_example.trim()}`; } });
  if (d.mes_example?.trim() && !/{{(char|user)}}:|<BOT>:|<USER>:/i.test(d.mes_example) && !d.mes_example.includes(`${d.name}:`)) out.push({ level: 'hint', text: 'The example dialogue has no "{{char}}:" lines, so the model cannot tell who speaks.' });
  const greets = [d.first_mes, ...(d.alternate_greetings || [])];
  greets.forEach((g, i) => {
    const w = i ? `Other greeting ${i}` : 'First message';
    if (!g?.trim()) { if (i) out.push({ level: 'hint', text: `${w} is empty.`, fix: () => { d.alternate_greetings = d.alternate_greetings.filter((x) => x.trim()); } }); return; }
    if (/(^|\n|[.!?*"] )({{user}}|You) (say|says|said|nod|nods|agree|agrees|reply|replies|answer|answers|decide|decides|feel|feels)\b/i.test(g)) out.push({ level: 'hint', text: `${w} speaks or acts for you. The model learns from it and will do the same.` });
    if ((g.match(/(?<!\*)\*(?!\*)/g) || []).length % 2) out.push({ level: 'hint', text: `${w} has a * that is not closed, so the slanted text can spill over.` });
  });
  if (userName && userName.length > 2 && userName.toLowerCase() !== 'user') {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${esc(userName)}(?![\\p{L}\\p{N}])`, 'gu');
    const hit = ['description', 'personality', 'scenario', 'first_mes', 'mes_example'].filter((k) => re.test(d[k] || '') && ((re.lastIndex = 0), true));
    if (hit.length) out.push({ level: 'hint', text: `The card names "${userName}" directly. {{user}} keeps it right with every persona.`, fix: () => { for (const k of hit) d[k] = d[k].replace(re, '{{user}}'); } });
  }
  for (const k of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions']) out.push(...macroProblems(d[k], { first_mes: 'First message', mes_example: 'Example dialogue', system_prompt: 'System prompt', post_history_instructions: 'Post-history instructions' }[k] || k[0].toUpperCase() + k.slice(1), card));
  if (d.system_prompt?.trim() && !/{{original}}/i.test(d.system_prompt)) out.push({ level: 'hint', text: "The card's system prompt replaces your preset's main prompt. Add {{original}} to it to keep both.", fix: () => { d.system_prompt = `{{original}}\n${d.system_prompt}`; } });
  if (d.character_book?.entries) out.push(...checkBook(d.character_book, "Character's lorebook"));
  out.push(...regexProblems(d.extensions?.regex_scripts, "Character's regex"));
  return out;
}

export function checkPreset(preset, { contextTokens } = {}) {
  const out = [], order = getOrder(preset), on = new Set(order.filter((o) => o.enabled).map((o) => o.identifier));
  const byId = new Map(preset.prompts.map((p) => [p.identifier, p]));
  const enable = (id) => () => { const o = order.find((x) => x.identifier === id); if (o) o.enabled = true; };
  const has = (id) => order.some((o) => o.identifier === id);
  if (!on.has('chatHistory')) out.push({ level: 'problem', text: 'Chat history is off: the model does not see the conversation.', fix: has('chatHistory') ? enable('chatHistory') : undefined });
  if (!on.has('charDescription') && !order.some((o) => o.enabled && /{{description}}/i.test(byId.get(o.identifier)?.content || ''))) out.push({ level: 'problem', text: 'The character description is off: the model does not know who it plays.', fix: has('charDescription') ? enable('charDescription') : undefined });
  if (!on.has('personaDescription') && !order.some((o) => o.enabled && /{{persona}}/i.test(byId.get(o.identifier)?.content || ''))) out.push({ level: 'hint', text: 'Your persona is not in the prompt.', fix: has('personaDescription') ? enable('personaDescription') : undefined });
  if (!on.has('worldInfoBefore') && !on.has('worldInfoAfter')) out.push({ level: 'hint', text: 'Both lorebook places are off: most lorebook entries never reach the model.', fix: has('worldInfoBefore') ? () => { enable('worldInfoBefore')(); enable('worldInfoAfter')(); } : undefined });
  const ctx = Number(contextTokens || preset.openai_max_context) || 0, reply = Number(preset.openai_max_tokens) || 0;
  if (ctx && reply >= ctx * 0.5) out.push({ level: 'problem', text: `The longest reply (${reply} tokens) takes half or more of the context (${ctx}). Little room is left for the story.` });
  if (reply && reply < 150) out.push({ level: 'hint', text: `Replies are cut at ${reply} tokens, about ${Math.round(reply * 0.7)} words.` });
  const t = Number(preset.temperature);
  if (t > 1.4) out.push({ level: 'hint', text: `Temperature ${t} is high. Many models start to ramble above 1.2.` });
  if (t <= 0.2) out.push({ level: 'hint', text: `Temperature ${t} is low. Replies will repeat themselves.` });
  const active = order.filter((o) => o.enabled).map((o) => byId.get(o.identifier)).filter((p) => p && !p.marker && p.content?.trim());
  const size = active.reduce((n, p) => n + tokens(p.content), 0);
  if (size > 6000) out.push({ level: 'hint', text: `The preset's own prompts take about ${size} tokens in every request.` });
  const seen = new Map();
  for (const p of active) { const k = p.content.trim(); if (k.length > 80 && seen.has(k)) out.push({ level: 'hint', text: `"${p.name}" and "${seen.get(k)}" have the same text.` }); else seen.set(k, p.name); }
  const text = active.map((p) => p.content).join('\n');
  const set = new Set([...text.matchAll(/{{\s*(?:set|add|inc|dec)(?:global)?var::\s*([^:}\s]+)/gi)].map((m) => m[1]));
  const lost = [...new Set([...text.matchAll(/{{\s*getvar::\s*([^:}\s]+)/gi)].map((m) => m[1]))].filter((v) => !set.has(v));
  if (lost.length) out.push({ level: 'hint', text: `Nothing that is switched on sets ${list(lost)}. A prompt that sets it may be off.` });
  for (const p of active) out.push(...macroProblems(p.content, `"${p.name || p.identifier}"`));
  out.push(...regexProblems(preset.extensions?.regex_scripts, "Preset's regex"));
  return out;
}
