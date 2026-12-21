// Tools for the roleplay model. More of them: dice (dice pack), update_tracker (trackers),
// make_picture (images), remember_fact (memory).
const words = (q) => String(q || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
const score = (text, ws) => { const t = text.toLowerCase(); return ws.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0); };

export default async function (api) {
  const { settings, state: S } = api;
  const entries = () => [...S.worlds, ...(S.card?.data.character_book ? [api.lore.normalize(S.card.data.character_book, 'Character book')] : [])].flatMap((b) => b.entries).filter((e) => !e.disable && e.content);
  if (settings.lore) api.addTool({
    name: 'look_up_lore', when: () => entries().length > 0,
    description: 'Look something up in the lorebooks of this world (people, places, history, rules) before you write about it.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Names or topics' } }, required: ['query'] },
    run: ({ query }) => {
      const ws = words(query);
      const hits = entries().map((e) => ({ e, n: score(`${e.comment} ${e.key.join(' ')}`, ws) * 3 + score(e.content, ws) })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 4);
      return hits.length ? hits.map(({ e }) => `${e.comment || e.key[0]}: ${api.macro(e.content).slice(0, 1500)}`).join('\n\n') : 'Nothing in the lorebooks about that.';
    } });
  if (settings.search) api.addTool({
    name: 'search_chat', when: () => api.chat.messages().length > 20,
    description: 'Find what was said or done earlier in this story, when it matters and you do not see it in the conversation.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    run: ({ query }) => {
      const ws = words(query);
      const hits = api.chat.messages().map((m, i) => ({ m, i, n: score(m.content, ws) })).filter((x) => x.n).sort((a, b) => b.n - a.n || b.i - a.i).slice(0, 5).sort((a, b) => a.i - b.i);
      return hits.length ? hits.map(({ m }) => {
        const t = m.content.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '), at = Math.max(0, Math.min(...ws.map((w) => t.toLowerCase().indexOf(w)).filter((x) => x >= 0)) - 200);
        return `${m.name || (m.role === 'user' ? api.macro('{{user}}') : api.macro('{{char}}'))}: …${t.slice(at, at + 600)}…`;
      }).join('\n\n') : 'Nothing found.';
    } });
  if (settings.vars) api.addTool({
    name: 'set_variable', description: 'Remember a value for this chat under a name, such as a score or a chosen path.',
    parameters: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string' } }, required: ['name', 'value'] },
    run: ({ name, value }) => { S.vars.local[String(name)] = String(value); return `Saved. Variables now: ${JSON.stringify(S.vars.local).slice(0, 1500)}`; } });
}
