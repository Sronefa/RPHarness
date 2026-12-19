# Example packs

## Contents
- Message timestamps (message hook + setting)
- Reply length guard (prompt hook)
- Scene tracker (afterReply + llm + chatData + messageHtml)
- Custom screen with a list

## Message timestamps

pack.json settings: `{ "seconds": { "type": "boolean", "label": "Show seconds", "default": false } }`

```js
export default async function (api) {
  const fmt = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(api.settings.seconds ? { second: '2-digit' } : {}) });
  api.on('message', (el, msg) => {
    if (!msg.ts) return;
    el.querySelector('.name')?.append(api.h('span.muted.small', ` · ${fmt(msg.ts)}`));
  });
}
```

## Reply length guard

```js
export default async function (api) {
  api.on('prompt', (req, ctx) => {
    if (ctx.type === 'continue') return; // undefined keeps the request as it is
    return { ...req, messages: api.prompt.inject(req.messages, { role: 'system', depth: 0, content: `[Reply in at most ${api.settings.words || 200} words.]` }) };
  });
}
```

## Scene tracker

Keeps time and place per message with a cheap side call, shows it above each reply and feeds the latest one back into the prompt.

```js
export default async function (api) {
  const { h } = api;
  api.on('afterReply', async (msg, ctx) => {
    const recent = api.chat.messages().slice(-4).map((m) => `${m.role}: ${m.content}`).join('\n\n');
    const text = await api.llm.complete({ messages: [
      { role: 'system', content: 'Return JSON only: {"time": "...", "place": "...", "mood": "..."} for the current scene.' },
      { role: 'user', content: recent },
    ], params: { max_tokens: 200 } });
    try {
      const state = JSON.parse(text.replace(/^```(json)?|```$/g, '').trim());
      msg.extra = { ...msg.extra, [api.id]: state };
      await api.chat.save();
      api.chat.redraw();
    } catch (e) { api.error('tracker parse', e); }
  });
  api.on('messageHtml', (html, msg) => {
    const s = msg.extra?.[api.id];
    return s ? `<div style="font-size:.8em;opacity:.7">🕒 ${s.time} · 📍 ${s.place} · ${s.mood}</div>${html}` : html;
  });
  api.on('prompt', (req) => {
    const last = [...api.chat.messages()].reverse().find((m) => m.extra?.[api.id])?.extra[api.id];
    if (!last) return;
    return { ...req, messages: api.prompt.inject(req.messages, { depth: 2, content: `[Scene: ${last.time}, ${last.place}. Mood: ${last.mood}]` }) };
  });
}
```
The app sanitises what messageHtml returns (scripts and event handlers are removed), like message text.

## Custom screen with a list

```js
export default async function (api) {
  const { h, ui } = api;
  api.addScreen('notes', async () => {
    const notes = await api.data.readJSON('notes.json', []);
    const input = h('textarea', { rows: 3 });
    return h('div.screen',
      ui.header('Notes', ui.back()),
      h('div.list', notes.map((n) => h('div.row-item', h('div.item-info', h('span', n))))),
      h('div.footer', input, h('button.primary', { onclick: async () => {
        notes.push(input.value); await api.data.writeJSON('notes.json', notes); api.rerender();
      } }, 'Add')));
  });
  api.addMenuItem('Notes', () => api.go('notes'));
}
```
