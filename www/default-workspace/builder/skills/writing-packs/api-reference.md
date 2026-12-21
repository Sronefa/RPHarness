# Pack API reference

Generated from kernel/api.js and kernel/hooks.js. A pack's main.js gets this api: `export default async function (api) { ... }`.

## Contents
- Basics
- Settings and data
- Listening to hooks
- Interface
- Chat
- Models
- Hooks

## Basics

- `api.id`: this pack's id (its folder name under packs/).
- `api.manifest`: the parsed pack.json.
- `api.h(tag, props, ...children)`: DOM helper. h('div.card.big', { onclick, style: {...} }, 'text', childNode).
- `api.toast(text, ms?)`: short message at the bottom of the screen.
- `api.state`: live app state { settings, charId, card, group, speaker, chatId, chatMeta: { title, note }, msgs, preset, presetId, vars: { local, global }, worlds, safe }. Read freely; change msgs through api.chat.
- `api.log(...args)`: console.log prefixed with the pack id. api.error(where, err) records an error the builder can see.

## Settings and data

- `api.settings`: this pack's settings (defaults from pack.json "settings", overridden by the user's values). The Packs screen shows a form for them.
- `api.saveSettings(values?)`: saves api.settings (or the given values) to packs/<id>/settings.json.
- `api.data.read(name) / write(name, text) / readJSON(name, fallback) / writeJSON(name, value) / list(dir?) / remove(name)`: files in packs/<id>/data/.
- `api.chatData.read(key, fallback) / write(key, value)`: JSON data kept per chat (chats/<char>/<chat>.<packId>.json), for trackers, memory and other chat state.
- `api.fs`: the whole workspace: read(path), write(path, text), readBase64, writeBase64, list(dir) → [{ name, dir }], remove(path). Paths are relative to the workspace root.
- `api.fileUrl(path) → a URL for a workspace file (await it), for <img src>, <audio src>. api.saveToPhone(name, bytes or text, mime)`: the download folder. api.filePicker(accept, onFiles) → a hidden file input; put it in the page and call its click().
- `api.setAvatar(charId, path), api.setBackground(charId, path or null)`: use a picture of the workspace as the character's picture, or behind the chat with them.
- `api.lore.normalize(book, name) → { name, entries`: [{ key, keysecondary, content, comment, constant, position, ... }] }: a lorebook of either SillyTavern shape in one form. api.state.worlds are already in it.
- `api.writeTracked(path, text, source = "user")`: like fs.write, but recorded in the change history, so it can be undone. Use source "builder" inside builder tools.
- `api.store`: workspace data helpers (characters, chats, presets, lorebooks, settings). See kernel/store.js.
- `api.device`: the phone (Android app only): readFile, writeFile, list, stat, http({ url, method, headers, body }) without CORS limits, exec(cmd), termux(script). Packs are trusted code: these do not ask the user.

## Listening to hooks

- `api.on(hook, fn, { priority }?)`: listen to a hook (list below). Lower priority runs first. Returns a function that removes the listener.

## Interface

- `api.addMenuItem(label, run)`: adds an entry to the ☰ menu.
- `api.addChatButton({ label, title?, run })`: a button in the bar above the message box (quick replies, tools). run(ctx) gets { input, send(text), generate() }.
- `api.addComposerItem({ label, run })`: an entry in the ＋ menu beside the message box, for things used now and then. run gets { input, send(text) }.
- `api.addMessageAction({ icon, title, run(msg, index), show?(msg, index), menu? })`: a button under each chat message, or with menu: true an entry in the message's ⋯ menu (better for things used now and then; title may be a function of msg). show decides where it appears.
- `api.addScreen(name, render, { title }?)`: a full screen. render(api) returns a Node (use api.ui.header + api.ui.back). Open it with api.go(name); add a menu item to reach it.
- `api.addCommand(name, { help, run(args, ctx) })`: a slash command typed in the chat ("/name args"). ctx = { chat: api.chat, input }. Return text to show it as a toast.
- `api.go(screen, arg?)`: open a screen ("chat", "settings", "builder", "packs", or one added with addScreen).
- `api.rerender()`: draws the current screen again.
- `api.ui`: header(title, left, right), iconBtn(label, title, onclick), back(), sheet(...nodes) → close(), confirmInline(button) → true on the second tap, toggle(checked, onchange).
- `api.html(el, html)`: shows HTML (with its own <style>) inside el, sanitised and in a shadow root, so its CSS stays inside. Scripts do not run; for taps, listen on el and look at event.composedPath().
- `api.askBuilder(text)`: opens the builder chat with text ready in the box (the user sends it).

## Chat

- `api.chat.messages()`: the open chat's messages [{ role: "user"|"assistant"|"system", name?, charId? (who spoke, in groups), content, swipes?, swipe?, reasoning?, hidden?, extra? }].
- `api.chat.append({ role, content, hidden? }), api.chat.save(), api.chat.redraw({ keepScroll? })`: change the chat. hidden messages are shown but left out of the prompt. Put your own fields in msg.extra[packId]: each swipe keeps its own extra.
- `api.chat.send(text)`: sends text as the user and asks for a reply. api.chat.generate({ steer?, at?, continueMsg? }?): asks for a reply now; steer is a one-off instruction, at regenerates that message. api.chat.busy(): true while a reply streams.
- `api.macro(text)`: evaluates SillyTavern macros ({{char}}, {{getvar::x}}...) with the open chat.
- `api.prompt.inject(messages, { content, role = "system", depth = 0 })`: returns messages with one added at a depth (0 = after the last message), for use in the "prompt" hook.
- `api.addTool({ name, description, parameters, run(args, ctx), when?() })`: a tool the ROLEPLAY model may call while replying (dice, state updates...). run returns text for the model. when: offer it only while this returns true; description and parameters may be functions too. Needs a model with tool calls; turn off in Settings if the model rejects tools.
- `api.addBuilderTool({ name, description, parameters, run(args, api) })`: a tool for the builder (the builder sees it from its next step).

## Models

- `api.llm.complete({ messages, job = "utility", model?, params?, signal? }) → text`: one non-roleplay call through the profile that does the job (Connections → Who does what; utility falls back to roleplay). model replaces the profile's model for this call. Uses the backup profile once if the call fails. Counts in usage. For summaries, trackers, classification.
- `api.llm.profile(job = "utility") → { name, model, connection, problem }`: which profile a job uses (no key).
- api.media.embed(texts, { model }) → vectors; speech(text, { model, voice, speed, instructions }) → audio Blob; transcribe(blob, { model, language }) → text; image(prompt, { model, size, n, images }) → [Blob]. They pick a connection that offers the service (NanoGPT first) and its default model.
- api.media.service(kind) → { connection, model } or null when no connection offers "embed", "speech", "transcribe" or "image"; api.media.models(kind) → [{ id, name, voices, sizes, price }].

## Hooks

Listen with `api.on(name, fn)`. emit: listeners are told. pipe: each listener may return a new value (undefined keeps it), and listeners run in priority order.

| Hook | Kind | Arguments | When |
| --- | --- | --- | --- |
| ready | emit | `()` | All packs are loaded and the first screen is drawn. |
| screen | emit | `(name, node)` | A screen was drawn. name is "chat", "settings", "builder", a pack screen name... |
| chatOpen | emit | `({ charId, chatId, card, group, fresh })` | A character, group or chat was opened. fresh: the chat was just created. |
| message | emit | `(el, msg, index)` | A chat message element was drawn. Add buttons, badges, panels to el. |
| messageHtml | pipe | `(html, msg, index) → html` | Change the HTML of a message before it is shown (runs on every draw and while streaming). The result is sanitised again. |
| userInput | pipe | `(text, ctx) → text \| null` | Change what the user typed before it is added to the chat. Return null or "" to cancel sending. Slash commands run before this. |
| context | pipe | `(c, ctx) → c` | Before a prompt is built: c = { messages, books, inject }. messages: copies of the chat messages; set hidden: true on one to leave it out of this prompt only (the array keeps its length). books: lorebooks for this prompt; push SillyTavern World Info objects ({ name, entries }). inject: push { content, label, role = "system", depth, order } to add text: with a depth it goes that many messages from the end, without one right before the chat history. All of it counts in the context budget, so the chat is cut to fit. ctx = { type, charId, card, dryRun }. The place for memory, trackers and extra lore. |
| prompt | pipe | `(req, ctx) → req` | Change the request just before it is sent: req = { messages, params }. ctx = { type: "normal"\|"continue"\|"regenerate"\|"impersonate", chat, history (the messages this reply builds on), card, worldInfo, dryRun }. dryRun is true when the prompt inspector builds it: no side effects then. Like SillyTavern's generate_interceptor. |
| generationStart | emit | `(msg, ctx)` | A reply started streaming into msg. |
| afterReply | emit | `(msg, ctx)` | A reply finished and was saved (awaited, one listener after another). ctx.index is its position. |
| swipe | emit | `(msg, index)` | The user swiped to another version of a message. |
| messageEdit | emit | `(msg, index)` | A message was edited and saved. |
| messageDelete | emit | `(msg, index)` | A message was deleted (index is where it was). |
