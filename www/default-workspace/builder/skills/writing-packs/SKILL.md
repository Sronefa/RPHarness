---
name: writing-packs
description: Creates and changes extension packs (packs/<id>/), the way to add features to the app such as buttons, screens, slash commands, message panels, prompt changes, roleplay tools and builder tools. Use for any new feature or behaviour change that can be added without editing the kernel.
---
# Writing packs

A pack is a folder `packs/<id>/` (id: lowercase, digits, dashes):

```
packs/<id>/pack.json       manifest (required)
packs/<id>/main.js         export default async function (api) { ... }
packs/<id>/README.md       optional, for the user
packs/<id>/skills/<name>/SKILL.md   optional skills for you, listed when the pack is on
packs/<id>/data/           the pack's own files (api.data)
```

pack.json:
```json
{
  "id": "word-count", "name": "Word count", "version": "1.0.0",
  "description": "Shows the word count under each character message.",
  "main": "main.js", "enabled": true, "order": 100,
  "settings": {
    "minWords": { "type": "number", "label": "Hide below", "default": 0, "help": "Words" },
    "style": { "type": "select", "label": "Style", "options": ["badge", "text"], "default": "badge" }
  }
}
```
Setting types: boolean, number, string, text (multi-line), select (needs options). The Packs screen draws the form; read values from `api.settings`.

## Workflow

1. Check what exists: pack_list. Change an existing pack rather than adding a near-duplicate.
2. For a new pack: restore_point, then pack_create (id, name, description).
3. Write main.js with the api (cheat sheet below; full list in api-reference.md).
4. pack_check <id>. Fix every problem it reports and check again.
5. reload_ui. After the reload, look at "Recent errors" in your instructions; if the pack failed, fix it.
6. Tell the user where to find the feature (button, menu item, setting).

## Cheat sheet

```js
export default async function (api) {
  const { h } = api;
  // Decorate messages
  api.on('message', (el, msg, i) => {
    if (msg.role !== 'assistant') return;
    el.querySelector('.msg-tools')?.prepend(h('span.muted.small', `${msg.content.split(/\s+/).length} words`));
  });
  // Change the prompt before it is sent (like SillyTavern's generate_interceptor)
  api.on('prompt', (req) => ({ ...req, messages: api.prompt.inject(req.messages, { content: '[Keep replies under 150 words]', depth: 1 }) }));
  // Add text or lore, or leave messages out, before the prompt is built (counts in the token budget)
  api.on('context', (c) => { c.inject.push({ label: 'My pack', content: '[It is winter]', depth: 2 }); return c; });
  // React after each reply (summaries, trackers): use api.llm.complete for side calls
  api.on('afterReply', async (msg, ctx) => { /* ... */ });
  // UI
  api.addChatButton({ label: '🎲', title: 'Roll d20', run: (ctx) => ctx.send(`*rolls a d20: ${1 + Math.floor(Math.random() * 20)}*`) });
  api.addMessageAction({ icon: '📌', title: 'Pin', run: (msg) => { msg.extra = { ...msg.extra, [api.id]: { pinned: true } }; api.chat.save(); } });
  api.addCommand('recap', { help: 'Summarise the chat', run: async (args, ctx) => 'text shown as a toast' });
  api.addScreen('my-screen', () => h('div.screen', api.ui.header('Title', api.ui.back()), h('div.pad', '...')));
  api.addMenuItem('My screen', () => api.go('my-screen'));
  // Tools the roleplay model can call, and tools for you
  api.addTool({ name: 'roll_dice', description: 'Roll dice like 2d6+1', parameters: { type: 'object', properties: { formula: { type: 'string' } }, required: ['formula'] }, run: ({ formula }) => '7' });
  api.addBuilderTool({ name: 'my_pack_status', description: '...', parameters: { type: 'object', properties: {} }, run: async () => 'ok' });
}
```

## Rules

- Store per-message data in `msg.extra[api.id]`, per-chat data with `api.chatData`, pack-wide data with `api.data`. Never add top-level fields to chat messages.
- Message bodies live in shadow roots: change their HTML with the `messageHtml` hook, not by querying inside `.text`.
- Hooks on the drawing path (`message`, `messageHtml`) run often and while streaming: keep them fast, no network calls there.
- Wrap risky code in try/catch and report with `api.error(where, err)`; a thrown error in a hook is logged but the app goes on.
- Style with classes and the theme variables (`var(--accent)` etc.); put CSS in a `<style>` you add once, or ask for a theme change.
- Side model calls cost the user money: only when the feature needs them, and say so in the pack description.

## More

- Every api member and hook, with signatures: [api-reference.md](api-reference.md)
- Complete example packs to copy from: [examples.md](examples.md). The bundled packs (quick-replies, chat-commands, dice) are real examples too.
