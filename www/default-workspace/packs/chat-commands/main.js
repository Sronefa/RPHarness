// Slash commands typed in the chat box. Message numbers are the #index the builder uses (0 = first).
export default async function (api) {
  const msgs = () => api.chat.messages();
  // "5", "3-7", "last" or empty (= last message)
  const range = (arg) => {
    const n = msgs().length;
    const a = String(arg || '').trim();
    if (!a || a === 'last') return n ? [n - 1, n - 1] : null;
    const m = a.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) throw new Error('use a message number, a range like 3-7, or "last"');
    const from = +m[1], to = m[2] != null ? +m[2] : from;
    if (from > to || to >= n) throw new Error(`messages go from 0 to ${n - 1}`);
    return [from, to];
  };
  const setHidden = async (arg, hidden) => {
    const r = range(arg);
    if (!r) return 'No messages.';
    for (let i = r[0]; i <= r[1]; i++) msgs()[i].hidden = hidden || undefined;
    await api.chat.save();
    api.chat.redraw();
    return `${hidden ? 'Hidden' : 'Unhidden'} ${r[1] - r[0] + 1} message${r[0] === r[1] ? '' : 's'}`;
  };
  api.addCommand('hide', { help: '[n | a-b | last] keep messages out of the prompt (still shown)', run: (a) => setHidden(a, true) });
  api.addCommand('unhide', { help: '[n | a-b | last] put hidden messages back in the prompt', run: (a) => setHidden(a, false) });
  api.addCommand('del', { help: '[n | a-b | last] delete messages', run: async (a) => {
    const r = range(a);
    if (!r) return 'No messages.';
    msgs().splice(r[0], r[1] - r[0] + 1);
    await api.chat.save();
    api.chat.redraw();
    return `Deleted ${r[1] - r[0] + 1}`;
  } });
  api.addCommand('sys', { help: '<text> add a narrator note the model sees as a system message', run: async (text) => {
    if (!text.trim()) throw new Error('write the note after /sys');
    await api.chat.append({ role: 'system', content: text.trim() });
    return '';
  } });
  api.addCommand('continue', { help: 'ask the character to go on without your message', run: async () => { await api.chat.generate(); return ''; } });
}
