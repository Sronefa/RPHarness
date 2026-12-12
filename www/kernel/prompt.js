// Builds the chat-completion message list from a card, settings and chat history.
// v1: SillyTavern's default order. Presets (prompt_order) arrive in milestone 2.

export function macros(text, ctx) {
  if (!text) return '';
  return String(text)
    .replace(/\{\{char\}\}|<BOT>/gi, ctx.char)
    .replace(/\{\{user\}\}|<USER>/gi, ctx.user)
    .replace(/\{\{random::(.*?)\}\}/gi, (_, list) => {
      const opts = list.split('::');
      return opts[Math.floor(Math.random() * opts.length)];
    })
    .replace(/\{\{roll:?\s*(\d*)d(\d+)\s*\}\}/gi, (_, n, d) => {
      let t = 0;
      for (let i = 0; i < (+n || 1); i++) t += 1 + Math.floor(Math.random() * +d);
      return String(t);
    })
    .replace(/\{\{newline\}\}/gi, '\n')
    .replace(/\{\{noop\}\}/gi, '');
}

export const estimateTokens = (s) => Math.ceil((s || '').length / 3.5);

export function buildMessages({ card, settings, history }) {
  const d = card?.data || {};
  const ctx = { char: d.name || 'Assistant', user: settings.userName || 'User' };
  const m = (t) => macros(t, ctx);

  const sys = [
    m(d.system_prompt) || m(settings.mainPrompt),
    d.description && m(d.description),
    d.personality && `${ctx.char}'s personality: ${m(d.personality)}`,
    d.scenario && `Scenario: ${m(d.scenario)}`,
    settings.persona && `About ${ctx.user}: ${m(settings.persona)}`,
    d.mes_example && `Example dialogue:\n${m(d.mes_example)}`,
  ].filter(Boolean).join('\n\n');

  const tail = d.post_history_instructions ? m(d.post_history_instructions) : '';
  const budget = (settings.contextTokens || 16000) - (settings.maxTokens || 800)
    - estimateTokens(sys) - estimateTokens(tail);

  const kept = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    const cost = estimateTokens(h.content) + 4;
    if (used + cost > budget && kept.length) break;
    used += cost;
    kept.unshift({ role: h.role === 'user' ? 'user' : 'assistant', content: h.content });
  }

  const out = [{ role: 'system', content: sys }, ...kept];
  if (tail) out.push({ role: 'system', content: tail });
  return out;
}
