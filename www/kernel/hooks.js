// Hooks and registries shared by the kernel and packs.
//
// A hook is a named point in the app where packs can listen (emit) or change a value
// (pipe). Registries hold what packs add to the UI: buttons, screens, commands, tools.
// Everything a pack registers is tagged with its owner, so errors name the pack.

/** Every hook the kernel fires. kind: emit = listeners are told; pipe = listeners may return a new value. */
export const HOOKS = {
  ready: { kind: 'emit', args: '()', doc: 'All packs are loaded and the first screen is drawn.' },
  screen: { kind: 'emit', args: '(name, node)', doc: 'A screen was drawn. name is "chat", "settings", "builder", a pack screen name...' },
  chatOpen: { kind: 'emit', args: '({ charId, chatId, card, group, fresh })', doc: 'A character, group or chat was opened. fresh: the chat was just created.' },
  message: { kind: 'emit', args: '(el, msg, index)', doc: 'A chat message element was drawn. Add buttons, badges, panels to el.' },
  messageHtml: { kind: 'pipe', args: '(html, msg, index) → html', doc: 'Change the HTML of a message before it is shown (runs on every draw and while streaming). The result is sanitised again.' },
  userInput: { kind: 'pipe', args: '(text, ctx) → text | null', doc: 'Change what the user typed before it is added to the chat. Return null or "" to cancel sending. Slash commands run before this.' },
  context: { kind: 'pipe', args: '(c, ctx) → c', doc: 'Before a prompt is built: c = { messages, books, inject }. messages: copies of the chat messages; set hidden: true on one to leave it out of this prompt only (the array keeps its length). books: lorebooks for this prompt; push SillyTavern World Info objects ({ name, entries }). inject: push { content, label, role = "system", depth, order } to add text: with a depth it goes that many messages from the end, without one right before the chat history. All of it counts in the context budget, so the chat is cut to fit. ctx = { type, charId, card, dryRun }. The place for memory, trackers and extra lore.' },
  prompt: { kind: 'pipe', args: '(req, ctx) → req', doc: 'Change the request just before it is sent: req = { messages, params }. ctx = { type: "normal"|"continue"|"regenerate"|"impersonate", chat, history (the messages this reply builds on), card, worldInfo, dryRun }. dryRun is true when the prompt inspector builds it: no side effects then. Like SillyTavern\'s generate_interceptor.' },
  generationStart: { kind: 'emit', args: '(msg, ctx)', doc: 'A reply started streaming into msg.' },
  afterReply: { kind: 'emit', args: '(msg, ctx)', doc: 'A reply finished and was saved (awaited, one listener after another). ctx.index is its position.' },
  swipe: { kind: 'emit', args: '(msg, index)', doc: 'The user swiped to another version of a message.' },
  messageEdit: { kind: 'emit', args: '(msg, index)', doc: 'A message was edited and saved.' },
  messageDelete: { kind: 'emit', args: '(msg, index)', doc: 'A message was deleted (index is where it was).' },
};

const listeners = new Map(); // name -> [{ fn, owner, priority }]
let onError = (where, e) => console.error(where, e);
export const setErrorHandler = (fn) => { onError = fn; };

/** Adds a listener. Lower priority runs first (default 0). Returns a function that removes it. */
export function on(name, fn, { owner = 'kernel', priority = 0 } = {}) {
  if (typeof fn !== 'function') throw new Error(`hook "${name}" needs a function`);
  const arr = listeners.get(name) || [];
  const entry = { fn, owner, priority };
  arr.push(entry);
  arr.sort((a, b) => a.priority - b.priority);
  listeners.set(name, arr);
  return () => { const a = listeners.get(name) || []; const i = a.indexOf(entry); if (i >= 0) a.splice(i, 1); };
}

export const count = (name) => (listeners.get(name) || []).length;

/** Tells every listener, synchronously. A failing listener is logged and skipped. */
export function emit(name, ...args) {
  for (const l of listeners.get(name) || []) {
    try { l.fn(...args); } catch (e) { onError(`${l.owner}: hook "${name}"`, e); }
  }
}

/** Like emit, but waits for each listener in turn. */
export async function emitAsync(name, ...args) {
  for (const l of listeners.get(name) || []) {
    try { await l.fn(...args); } catch (e) { onError(`${l.owner}: hook "${name}"`, e); }
  }
}

/** Passes value through every listener; a listener returning undefined keeps the value. */
export async function pipe(name, value, ...args) {
  for (const l of listeners.get(name) || []) {
    try { const r = await l.fn(value, ...args); if (r !== undefined) value = r; }
    catch (e) { onError(`${l.owner}: hook "${name}"`, e); }
  }
  return value;
}

/** Synchronous pipe, for hooks on the drawing path (messageHtml). */
export function pipeSync(name, value, ...args) {
  for (const l of listeners.get(name) || []) {
    try { const r = l.fn(value, ...args); if (r !== undefined) value = r; }
    catch (e) { onError(`${l.owner}: hook "${name}"`, e); }
  }
  return value;
}

// ---------- registries ----------
export const registry = {
  menuItems: [],      // { label, run, owner }
  chatButtons: [],    // { label, title, run, owner }            buttons above the message box
  composerItems: [],  // { label, run(ctx), owner }                  entries in the ＋ menu beside the message box
  messageActions: [], // { icon, title, run(msg, i), show?(msg, i), owner }
  screens: new Map(), // name -> { render, title, owner }
  commands: new Map(),// name -> { help, run(args, ctx), owner }    slash commands typed in the chat
  rpTools: new Map(), // name -> { description, parameters, run(args, ctx), owner }   tools the roleplay model can call
  builderTools: new Map(), // name -> { description, parameters, run(args, api), owner }
};

/** Short summary for the builder: which hooks and registries packs are using. */
export function describe() {
  const out = [];
  for (const [name, arr] of listeners) if (arr.length) out.push(`hook ${name}: ${arr.map((l) => l.owner).join(', ')}`);
  const own = (m) => [...m].map(([k, v]) => `${k} (${v.owner})`).join(', ');
  if (registry.commands.size) out.push(`commands: ${[...registry.commands.keys()].map((k) => '/' + k).join(', ')}`);
  if (registry.screens.size) out.push(`screens: ${own(registry.screens)}`);
  if (registry.rpTools.size) out.push(`roleplay tools: ${own(registry.rpTools)}`);
  if (registry.builderTools.size) out.push(`builder tools from packs: ${own(registry.builderTools)}`);
  if (registry.chatButtons.length) out.push(`chat buttons: ${registry.chatButtons.map((b) => `${b.label} (${b.owner})`).join(', ')}`);
  if (registry.composerItems.length) out.push(`＋ menu: ${registry.composerItems.map((b) => `${b.label} (${b.owner})`).join(', ')}`);
  if (registry.messageActions.length) out.push(`message actions: ${registry.messageActions.map((b) => `${b.icon} ${b.title} (${b.owner})`).join(', ')}`);
  if (registry.menuItems.length) out.push(`menu items: ${registry.menuItems.map((b) => `${b.label} (${b.owner})`).join(', ')}`);
  return out;
}
