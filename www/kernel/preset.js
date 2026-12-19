// SillyTavern Chat Completion presets: import and prompt assembly (written for RP Harness).
//
// A preset holds `prompts` (identifier, name, role, content, marker, injection_position,
// injection_depth, injection_order, forbid_overrides) and `prompt_order`
// ([{character_id, order:[{identifier, enabled}]}]), plus sampler settings and
// optional `extensions.regex_scripts`.

import { evaluateMacros, makeEnv } from './macros.js';
import { applyRegex, PLACEMENT } from './regex.js';
import { activateWorldInfo } from './worldinfo.js';

export const GLOBAL_ORDER_ID = 100001;

export const DEFAULT_PRESET = {
  name: 'Default',
  prompts: [
    { identifier: 'main', name: 'Main Prompt', system_prompt: true, role: 'system', content: "Write {{char}}'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}." },
    { identifier: 'nsfw', name: 'Auxiliary Prompt', system_prompt: true, role: 'system', content: '' },
    { identifier: 'dialogueExamples', name: 'Chat Examples', marker: true },
    { identifier: 'jailbreak', name: 'Post-History Instructions', system_prompt: true, role: 'system', content: '' },
    { identifier: 'chatHistory', name: 'Chat History', marker: true },
    { identifier: 'worldInfoAfter', name: 'World Info (after)', marker: true },
    { identifier: 'worldInfoBefore', name: 'World Info (before)', marker: true },
    { identifier: 'enhanceDefinitions', name: 'Enhance Definitions', role: 'system', content: "If you have more knowledge of {{char}}, add to the character's lore and personality to enhance them but keep the Character Sheet's definitions absolute." },
    { identifier: 'charDescription', name: 'Char Description', marker: true },
    { identifier: 'charPersonality', name: 'Char Personality', marker: true },
    { identifier: 'scenario', name: 'Scenario', marker: true },
    { identifier: 'personaDescription', name: 'Persona Description', marker: true },
  ],
  prompt_order: [{ character_id: GLOBAL_ORDER_ID, order: [
    ['main', true], ['worldInfoBefore', true], ['personaDescription', true], ['charDescription', true],
    ['charPersonality', true], ['scenario', true], ['enhanceDefinitions', false], ['nsfw', true],
    ['worldInfoAfter', true], ['dialogueExamples', true], ['chatHistory', true], ['jailbreak', true],
  ].map(([identifier, enabled]) => ({ identifier, enabled })) }],
  new_chat_prompt: '[Start a new Chat]',
  new_example_chat_prompt: '[Example Chat]',
  continue_nudge_prompt: '[Continue your last message without repeating its original content.]',
  wi_format: '{0}',
  scenario_format: '{{scenario}}',
  personality_format: '{{personality}}',
  squash_system_messages: false,
  assistant_prefill: '',
  temperature: 1, top_p: 1, top_k: 0, min_p: 0, frequency_penalty: 0, presence_penalty: 0, repetition_penalty: 1,
  openai_max_tokens: 800, openai_max_context: 16000, seed: -1,
  extensions: {},
};

export function isPreset(json) {
  return json && Array.isArray(json.prompts) && Array.isArray(json.prompt_order);
}

/** The order list this harness edits and uses (ST's global one, else the first). */
export function getOrder(preset) {
  const po = preset.prompt_order || [];
  let o = po.find((x) => Number(x.character_id) === GLOBAL_ORDER_ID) || po[0];
  if (!o) { o = { character_id: GLOBAL_ORDER_ID, order: preset.prompts.map((p) => ({ identifier: p.identifier, enabled: true })) }; po.push(o); preset.prompt_order = po; }
  return o.order;
}

const tok = (s) => Math.ceil((s || '').length / 3.5);
const fmt = (template, value) => (template || '{0}').replace(/\{0\}/g, value);

function parseExamples(text, env) {
  if (!text || !text.trim()) return [];
  const blocks = text.split(/<START>/i).map((b) => b.trim()).filter(Boolean);
  const user = env.user, char = env.char;
  return blocks.map((b) => {
    const msgs = [];
    for (const line of b.split('\n')) {
      if (line.startsWith(`${user}:`)) msgs.push({ role: 'system', name: 'example_user', content: line.slice(user.length + 1).trim() });
      else if (line.startsWith(`${char}:`)) msgs.push({ role: 'system', name: 'example_assistant', content: line.slice(char.length + 1).trim() });
      else if (msgs.length) msgs[msgs.length - 1].content += '\n' + line;
      else msgs.push({ role: 'system', name: 'example_assistant', content: line });
    }
    return msgs;
  });
}

/**
 * Inserts depth injections into history (history is oldest-first). Depth 0 = after the last message.
 * Same grouping as ST: per depth, higher injection_order first, roles system → user → assistant.
 */
function injectAtDepth(history, injections) {
  const rev = [...history].reverse();
  const maxDepth = Math.max(-1, ...injections.map((x) => x.depth));
  let inserted = 0;
  for (let d = 0; d <= maxDepth; d++) {
    const here = injections.filter((x) => x.depth === d && x.content);
    if (!here.length) continue;
    const orders = [...new Set(here.map((x) => x.order ?? 100))].sort((a, b) => b - a);
    const msgs = [];
    for (const o of orders) {
      for (const role of ['system', 'user', 'assistant']) {
        const c = here.filter((x) => (x.order ?? 100) === o && x.role === role).map((x) => x.content.trim()).join('\n');
        if (c) msgs.push({ role, content: c });
      }
    }
    rev.splice(d + inserted, 0, ...msgs);
    inserted += msgs.length;
  }
  return rev.reverse();
}

function squash(messages) {
  const out = [];
  for (const m of messages) {
    const prev = out[out.length - 1];
    if (prev && prev.role === 'system' && m.role === 'system' && !prev.name && !m.name) prev.content += '\n' + m.content;
    else out.push({ ...m });
  }
  return out;
}

/**
 * Builds the request for one generation.
 * @returns {{messages:object[], params:object, vars:object}}
 */
export function buildRequest({
  preset = DEFAULT_PRESET, card, settings = {}, chat = [], vars = { local: {}, global: {} },
  books = [], scripts = [], chatId = '', type = 'normal',
}) {
  const ctxTokens = Number(settings.contextTokens) || Number(preset.openai_max_context) || 16000;
  const maxTokens = Number(settings.maxTokens) || Number(preset.openai_max_tokens) || 800;
  const env = makeEnv({ card, settings, extra: { maxContext: ctxTokens, maxResponse: maxTokens } });
  const macroCtx = { env, vars, chat, chatId };
  const macro = (s, post) => evaluateMacros(s, macroCtx, post);
  const d = card?.data || {};

  // Lorebooks: scan raw chat text.
  const wi = activateWorldInfo({
    books, messages: chat.map((m) => m.content), macro,
    scanDepth: settings.wiScanDepth ?? 2, budget: Math.floor(ctxTokens * (settings.wiBudgetPercent ?? 25) / 100),
    recursive: !!settings.wiRecursive,
  });

  const byId = new Map(preset.prompts.map((p) => [p.identifier, p]));
  const before = []; // messages before chat history
  const after = [];  // messages after chat history
  const injections = wi.depth.map((x) => ({ ...x }));
  let examples = [];
  let seenHistory = false;
  const push = (m) => { if (m.content && String(m.content).trim()) (seenHistory ? after : before).push(m); };

  for (const { identifier, enabled } of getOrder(preset)) {
    if (!enabled) continue;
    const p = byId.get(identifier);
    if (!p) continue;
    const role = p.role || 'system';
    if (identifier === 'chatHistory') { seenHistory = true; continue; }
    if (identifier === 'dialogueExamples') {
      examples = parseExamples(macro(d.mes_example || ''), env);
      for (const block of examples) {
        if (preset.new_example_chat_prompt) push({ role: 'system', content: macro(preset.new_example_chat_prompt) });
        block.forEach(push);
      }
      continue;
    }
    if (p.marker) {
      const map = {
        worldInfoBefore: () => wi.before.length ? fmt(preset.wi_format, wi.before.join('\n')) : '',
        worldInfoAfter: () => wi.after.length ? fmt(preset.wi_format, wi.after.join('\n')) : '',
        charDescription: () => env.description && macro(env.description),
        charPersonality: () => env.personality && macro(preset.personality_format || '{{personality}}'),
        scenario: () => env.scenario && macro(preset.scenario_format || '{{scenario}}'),
        personaDescription: () => env.persona && macro(env.persona),
      };
      push({ role: 'system', content: map[identifier]?.() || '' });
      continue;
    }
    let content = p.content || '';
    if (identifier === 'main' && d.system_prompt && !p.forbid_overrides && settings.preferCharPrompt !== false) {
      content = d.system_prompt.replace(/{{original}}/gi, content);
    }
    if (identifier === 'jailbreak' && d.post_history_instructions && !p.forbid_overrides && settings.preferCharJailbreak !== false) {
      content = d.post_history_instructions.replace(/{{original}}/gi, content);
    }
    const text = macro(content); // runs setvar/getvar even when the result is empty
    if (Number(p.injection_position) === 1) {
      injections.push({ role, content: text, depth: Number(p.injection_depth ?? 4), order: Number(p.injection_order ?? 100) });
    } else {
      push({ role, content: text });
    }
  }

  // Chat history: prompt-only regex with depth, newest kept first within budget.
  const fixed = [...before, ...after, ...injections].reduce((n, m) => n + tok(m.content) + 4, 0);
  let budget = ctxTokens - maxTokens - fixed - tok(preset.new_chat_prompt);
  const hist = [];
  const usable = chat.filter((m) => !m.hidden);
  for (let i = usable.length - 1; i >= 0; i--) {
    const m = usable[i];
    const depth = usable.length - 1 - i;
    const placement = m.role === 'user' ? PLACEMENT.USER_INPUT : PLACEMENT.AI_OUTPUT;
    const content = applyRegex(scripts, m.content, placement, { isPrompt: true, depth }, macro);
    const cost = tok(content) + 4;
    if (cost > budget && hist.length) break;
    budget -= cost;
    hist.unshift({ role: m.role === 'user' || m.role === 'system' ? m.role : 'assistant', content });
  }
  let history = injectAtDepth(hist, injections);
  if (preset.new_chat_prompt) history.unshift({ role: 'system', content: macro(preset.new_chat_prompt) });

  let messages = [...before, ...history, ...after];
  if (type === 'continue' && preset.continue_nudge_prompt) messages.push({ role: 'system', content: macro(preset.continue_nudge_prompt) });
  if (preset.assistant_prefill && settings.usePrefill) messages.push({ role: 'assistant', content: macro(preset.assistant_prefill) });
  if (preset.squash_system_messages) messages = squash(messages);

  const params = { temperature: Number(settings.temperature ?? preset.temperature ?? 1), max_tokens: maxTokens };
  const opt = (k, v, skip) => { const n = Number(v); if (v !== undefined && v !== null && v !== '' && Number.isFinite(n) && n !== skip) params[k] = n; };
  opt('top_p', preset.top_p, 1);
  opt('top_k', preset.top_k, 0);
  opt('min_p', preset.min_p, 0);
  opt('frequency_penalty', preset.frequency_penalty, 0);
  opt('presence_penalty', preset.presence_penalty, 0);
  opt('repetition_penalty', preset.repetition_penalty, 1);
  if (Number(preset.seed) >= 0) params.seed = Number(preset.seed);

  return { messages, params, vars, worldInfo: wi };
}
