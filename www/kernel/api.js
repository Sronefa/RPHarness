// The api object each pack receives: export default async function (api) { ... }
//
// Lines starting with "@api" in the doc comments below are collected by tools/gen-api.mjs into
// the builder's API reference (builder/skills/writing-packs/api-reference.md). Keep them accurate.

import { fs, readJSON, writeJSON } from './fs.js';
import * as hooks from './hooks.js';
import * as packs from './packs.js';
import * as device from './device.js';
import * as store from './store.js';
import * as conn from './connections.js';
import * as history from './history.js';
import * as media from './media.js';
import { sanitize, mountHtml } from './render.js';
import { normalizeBook } from './worldinfo.js';
import { imageToPng } from './editors.js';

/**
 * @param {object} pack   { id, manifest }
 * @param {object} k      kernel helpers from app.js
 */
export async function makeApi(pack, k) {
  const owner = `pack ${pack.id}`;
  const dataDir = `packs/${pack.id}/data`;
  const settings = await packs.getSettings(pack.id, pack.manifest);
  const safeName = (n) => { const c = String(n).replace(/^\/+/, ''); if (c.split('/').includes('..')) throw new Error('".." is not allowed'); return `${dataDir}/${c}`; };

  const api = {
    /** @section Basics */
    /** @api api.id: this pack's id (its folder name under packs/). */
    id: pack.id,
    /** @api api.manifest: the parsed pack.json. */
    manifest: pack.manifest,
    /** @api api.h(tag, props, ...children): DOM helper. h('div.card.big', { onclick, style: {...} }, 'text', childNode). */
    h: k.h,
    /** @api api.toast(text, ms?): short message at the bottom of the screen. */
    toast: k.toast,
    /** @api api.state: live app state { settings, charId, card, group, speaker, chatId, chatMeta: { title, note }, msgs, preset, presetId, vars: { local, global }, worlds, safe }. Read freely; change msgs through api.chat. */
    state: k.S,
    /** @api api.log(...args): console.log prefixed with the pack id. api.error(where, err) records an error the builder can see. */
    log: (...a) => console.log(`[${pack.id}]`, ...a),
    error: (where, e) => k.logError(`${owner}: ${where}`, e),

    /** @section Settings and data */
    /** @api api.settings: this pack's settings (defaults from pack.json "settings", overridden by the user's values). The Packs screen shows a form for them. */
    settings,
    /** @api api.saveSettings(values?): saves api.settings (or the given values) to packs/<id>/settings.json. */
    saveSettings: async (values) => { if (values) Object.assign(settings, values); await packs.saveSettings(pack.id, settings); },
    /** @api api.data.read(name) / write(name, text) / readJSON(name, fallback) / writeJSON(name, value) / list(dir?) / remove(name): files in packs/<id>/data/. */
    data: {
      read: (n) => fs.read(safeName(n)),
      write: (n, t) => fs.write(safeName(n), String(t)),
      readJSON: (n, fb = null) => readJSON(safeName(n), fb),
      writeJSON: (n, v) => writeJSON(safeName(n), v),
      list: (d = '') => fs.list(safeName(d)),
      remove: (n) => fs.remove(safeName(n)),
    },
    /** @api api.chatData.read(key, fallback) / write(key, value): JSON data kept per chat (chats/<char>/<chat>.<packId>.json), for trackers, memory and other chat state. */
    chatData: {
      path: () => (k.S.charId && k.S.chatId ? `chats/${k.S.charId}/${k.S.chatId}.${pack.id}.json` : null),
      read: async (key, fb = null) => { const p = api.chatData.path(); if (!p) return fb; const all = await readJSON(p, {}); return key in all ? all[key] : fb; },
      write: async (key, value) => { const p = api.chatData.path(); if (!p) throw new Error('no chat is open'); const all = await readJSON(p, {}); all[key] = value; await writeJSON(p, all); },
    },
    /** @api api.fs: the whole workspace: read(path), write(path, text), readBase64, writeBase64, list(dir) → [{ name, dir }], remove(path). Paths are relative to the workspace root. */
    fs,
    /** @api api.fileUrl(path) → a URL for a workspace file (await it), for <img src>, <audio src>. api.saveToPhone(name, bytes or text, mime): the download folder. api.filePicker(accept, onFiles) → a hidden file input; put it in the page and call its click(). */
    fileUrl: (p) => fs.url(p),
    saveToPhone: k.exportFile,
    filePicker: k.filePicker,
    /** @api api.setAvatar(charId, path), api.setBackground(charId, path or null): use a picture of the workspace as the character's picture, or behind the chat with them. */
    setAvatar: async (id, path) => {
      const b = await fs.readBase64(path);
      await store.saveAvatar(id, await imageToPng(new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))])));
      if (k.S.charId === id) k.S.avatar = await store.getAvatar(id);
    },
    setBackground: async (id, path) => { await store.setBackground(id, path ? { b64: await fs.readBase64(path), ext: path.split('.').pop() } : null); if (k.S.charId === id) k.S.background = await store.getBackground(id); },
    /** @api api.lore.normalize(book, name) → { name, entries: [{ key, keysecondary, content, comment, constant, position, ... }] }: a lorebook of either SillyTavern shape in one form. api.state.worlds are already in it. */
    lore: { normalize: normalizeBook },
    /** @api api.writeTracked(path, text, source = "user"): like fs.write, but recorded in the change history, so it can be undone. Use source "builder" inside builder tools. */
    writeTracked: (path, text, source = 'user') => history.writeTracked(path, text, { source }),
    /** @api api.store: workspace data helpers (characters, chats, presets, lorebooks, settings). See kernel/store.js. */
    store,
    /** @api api.device: the phone (Android app only): readFile, writeFile, list, stat, http({ url, method, headers, body }) without CORS limits, exec(cmd), termux(script). Packs are trusted code: these do not ask the user. */
    device,

    /** @section Listening to hooks */
    /** @api api.on(hook, fn, { priority }?): listen to a hook (list below). Lower priority runs first. Returns a function that removes the listener. */
    on: (name, fn, opts = {}) => {
      if (!hooks.HOOKS[name]) k.logError(owner, new Error(`unknown hook "${name}" (known: ${Object.keys(hooks.HOOKS).join(', ')})`));
      return hooks.on(name, fn, { ...opts, owner });
    },

    /** @section Interface */
    /** @api api.addMenuItem(label, run): adds an entry to the ☰ menu. */
    addMenuItem: (label, run) => { hooks.registry.menuItems.push({ label, run, owner }); },
    /** @api api.addChatButton({ label, title?, run }): a button in the bar above the message box (quick replies, tools). run(ctx) gets { input, send(text), generate() }. */
    addChatButton: ({ label, title, run }) => { hooks.registry.chatButtons.push({ label, title: title || label, run, owner }); },
    /** @api api.addComposerItem({ label, run }): an entry in the ＋ menu beside the message box, for things used now and then. run gets { input, send(text) }. */
    addComposerItem: ({ label, run }) => { hooks.registry.composerItems.push({ label, run, owner }); },
    /** @api api.addMessageAction({ icon, title, run(msg, index), show?(msg, index), menu? }): a button under each chat message, or with menu: true an entry in the message's ⋯ menu (better for things used now and then; title may be a function of msg). show decides where it appears. */
    addMessageAction: ({ icon, title, run, show, menu }) => { hooks.registry.messageActions.push({ icon, title, run, show, menu, owner }); },
    /** @api api.addScreen(name, render, { title }?): a full screen. render(api) returns a Node (use api.ui.header + api.ui.back). Open it with api.go(name); add a menu item to reach it. */
    addScreen: (name, render, { title } = {}) => { hooks.registry.screens.set(name, { render, title: title || name, owner }); },
    /** @api api.addCommand(name, { help, run(args, ctx) }): a slash command typed in the chat ("/name args"). ctx = { chat: api.chat, input }. Return text to show it as a toast. */
    addCommand: (name, { help = '', run }) => { hooks.registry.commands.set(String(name).replace(/^\//, ''), { help, run, owner }); },
    /** @api api.go(screen, arg?): open a screen ("chat", "settings", "builder", "packs", or one added with addScreen). */
    go: k.go,
    /** @api api.rerender(): draws the current screen again. */
    rerender: k.rerender,
    /** @api api.ui: header(title, left, right), iconBtn(label, title, onclick), back(), sheet(...nodes) → close(), confirmInline(button) → true on the second tap, toggle(checked, onchange). */
    ui: { header: k.header, iconBtn: k.iconBtn, back: k.back, sheet: k.sheet, confirmInline: k.confirmInline, toggle: k.toggle },

    /** @api api.html(el, html): shows HTML (with its own <style>) inside el, sanitised and in a shadow root, so its CSS stays inside. Scripts do not run; for taps, listen on el and look at event.composedPath(). */
    html: (el, html) => mountHtml(el, sanitize(html).html),
    /** @api api.askBuilder(text): opens the builder chat with text ready in the box (the user sends it). */
    askBuilder: (text) => { sessionStorage.setItem('rph.builderDraft', text); k.go('builder'); },

    /** @section Chat */
    /** @api api.chat.messages(): the open chat's messages [{ role: "user"|"assistant"|"system", name?, charId? (who spoke, in groups), content, swipes?, swipe?, reasoning?, hidden?, extra? }]. */
    /** @api api.chat.append({ role, content, hidden? }), api.chat.save(), api.chat.redraw({ keepScroll? }): change the chat. hidden messages are shown but left out of the prompt. Put your own fields in msg.extra[packId]: each swipe keeps its own extra. */
    /** @api api.chat.send(text): sends text as the user and asks for a reply. api.chat.generate({ steer?, at?, continueMsg? }?): asks for a reply now; steer is a one-off instruction, at regenerates that message. api.chat.busy(): true while a reply streams. */
    chat: {
      messages: () => k.S.msgs,
      append: async (m) => { k.S.msgs.push({ ts: Date.now(), ...m }); await k.persist(); k.redrawChat(); },
      save: () => k.persist(),
      redraw: (o) => k.redrawChat(o),
      send: (text) => k.sendText(text),
      generate: (o) => k.generate(o),
      busy: () => !!k.S.busy,
    },
    /** @api api.macro(text): evaluates SillyTavern macros ({{char}}, {{getvar::x}}...) with the open chat. */
    macro: (t) => k.macro(t),
    /** @api api.prompt.inject(messages, { content, role = "system", depth = 0 }): returns messages with one added at a depth (0 = after the last message), for use in the "prompt" hook. */
    prompt: {
      inject: (messages, { content, role = 'system', depth = 0 }) => {
        const out = [...messages];
        out.splice(Math.max(0, out.length - Math.max(0, depth)), 0, { role, content });
        return out;
      },
    },
    /** @api api.addTool({ name, description, parameters, run(args, ctx), when?() }): a tool the ROLEPLAY model may call while replying (dice, state updates...). run returns text for the model. when: offer it only while this returns true; description and parameters may be functions too. Needs a model with tool calls; turn off in Settings if the model rejects tools. */
    addTool: ({ name, description, parameters, run, when }) => { hooks.registry.rpTools.set(name, { description, parameters: parameters || { type: 'object', properties: {} }, run, when, owner }); },
    /** @api api.addBuilderTool({ name, description, parameters, run(args, api) }): a tool for the builder (the builder sees it from its next step). */
    addBuilderTool: ({ name, description, parameters, run }) => { hooks.registry.builderTools.set(name, { description, parameters: parameters || { type: 'object', properties: {} }, run, owner }); },

    /** @section Models */
    /** @api api.llm.complete({ messages, job = "utility", model?, params?, signal? }) → text: one non-roleplay call through the profile that does the job (Connections → Who does what; utility falls back to roleplay). model replaces the profile's model for this call. Uses the backup profile once if the call fails. Counts in usage. For summaries, trackers, classification. */
    /** @api api.llm.profile(job = "utility") → { name, model, connection, problem }: which profile a job uses (no key). */
    llm: {
      complete: ({ messages, job = 'utility', model, params, signal } = {}) =>
        conn.complete({ messages, job, model, params, signal, scope: job === 'roleplay' ? { charId: k.S.charId, chatId: k.S.chatId } : {} }),
      profile: (job = 'utility') => {
        const r = conn.resolve(job);
        return { name: r.profile?.name || '', model: r.baseModel || '', connection: r.connection?.name || '', problem: r.problem || '' };
      },
    },
    /** @api api.media.embed(texts, { model }) → vectors; speech(text, { model, voice, speed, instructions }) → audio Blob; transcribe(blob, { model, language }) → text; image(prompt, { model, size, n, images }) → [Blob]. They pick a connection that offers the service (NanoGPT first) and its default model. */
    /** @api api.media.service(kind) → { connection, model } or null when no connection offers "embed", "speech", "transcribe" or "image"; api.media.models(kind) → [{ id, name, voices, sizes, price }]. */
    media,
  };
  return api;
}
