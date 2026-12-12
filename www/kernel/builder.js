// The builder: a chat, separate from roleplay, where an LLM edits the workspace
// (theme, extensions, kernel code, presets, cards...) with tools.

import { fs } from './fs.js';
import { streamChat } from './llm.js';
import { createTools } from './tools.js';
import * as device from './device.js';
import * as history from './history.js';
import { formatMessage, mountHtml } from './render.js';

const CHAT = 'builder/chat.jsonl';
const MAX_STEPS = 25;
const MAX_TOOL_RESULT = 20000;

export async function loadBuilderChat() {
  const t = await fs.read(CHAT);
  if (!t) return [];
  return t.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
const saveBuilderChat = (msgs) => fs.write(CHAT, msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');

const BEYOND = `# Beyond the app
You are not limited to the workspace. The user chose no sandbox:
- phone_list / phone_read / phone_write / phone_delete work on any path on the phone (shared storage is /storage/emulated/0; needs "All files access"). phone_write and single-file phone_delete can be undone.
- The user approves each shell and termux command, and each change to a file outside the workspace (phone_write, phone_delete, downloads to the phone, backups), with an Allow/Deny prompt. If they deny, don't work around it; ask what they want instead.
- Exception: file changes inside the free folder need no approval. Use it for your own scratch files, downloads and generated content.`;
const freeLine = () => {
  const f = device.freeFolder();
  return [f ? `- Free folder (no approval needed for file changes): ${f}` : '- Free folder: none (the user turned it off)',
    device.askCommands() ? '- Commands: each one needs approval' : '- Commands: the user lets shell and termux commands run without asking'].join('\n');
};
const BEYOND_END = `
- http_request reaches any URL without CORS limits; save_to downloads into the phone or the workspace.
- shell runs /system/bin/sh as the app; termux runs bash in Termux (pkg, git, python, node...). Termux cannot see the app's private files: exchange data through shared storage.
- backup_workspace commits the workspace with git through Termux.
- You can write your own tools: builder/tools/<name>.js with \`export default { description, parameters /* JSON schema */, async run(args, api) { return 'text' } }\`, where api = { fs (workspace), device (phone files, http, exec, termux), history, workspaceUrl }. New tools are available from your next step.
Outside actions are logged in builder/actions.jsonl. Before deleting or overwriting the user's own files outside the workspace, say what you will do; use phone_info to check permissions when a call fails.`;

async function systemPrompt(ui, tools) {
  const base = (await fs.read('builder/system.md')) || 'You are the builder of RP Harness. Edit workspace files with your tools.';
  const top = (await fs.list('')).filter((e) => e.name !== '.history').map((e) => e.name + (e.dir ? '/' : '')).sort();
  const S = ui.S;
  const errors = (ui.errors?.() || []).slice(-8);
  return [
    base,
    '# Current state',
    `- Workspace root: ${top.join(', ')}`,
    `- Active character: ${S.card ? `${S.card.data.name} (characters/${S.charId})` : 'none'}; chat: ${S.chatId ? `chats/${S.charId}/${S.chatId}.jsonl` : 'none'}`,
    `- Active preset: ${S.presetId ? `presets/${S.presetId}.json` : 'built-in default'}`,
    `- Kernel: ${window.RPH?.kernel || 'built-in'}; app version ${window.RPH?.version}; safe mode ${S.safe ? 'ON (workspace UI is not loaded)' : 'off'}`,
    `- Custom tools: ${tools?.custom?.length ? tools.custom.join(', ') : 'none yet'}`,
    BEYOND, freeLine(), BEYOND_END,
    errors.length ? `# Recent errors in the app\n${errors.map((e) => `- ${new Date(e.ts).toISOString()} ${e.where}: ${e.message}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

/** Keeps the newest messages that fit, never starting on an orphan tool result. */
function trimForContext(msgs, budgetTokens) {
  const tok = (m) => Math.ceil(((m.content || '').length + JSON.stringify(m.tool_calls || '').length) / 3.5) + 4;
  const out = [];
  let used = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    used += tok(msgs[i]);
    if (used > budgetTokens && out.length) break;
    out.unshift(msgs[i]);
  }
  while (out.length && out[0].role === 'tool') out.shift();
  return out;
}

const apiMessage = (m) => {
  const o = { role: m.role, content: m.content ?? '' };
  if (m.tool_calls?.length) o.tool_calls = m.tool_calls;
  if (m.tool_call_id) o.tool_call_id = m.tool_call_id;
  return o;
};

export function builderScreen(ui) {
  const { h, S, toast } = ui;
  const s = S.settings;
  let msgs = [];
  let busy = null;
  let reloadRequested = false;

  const list = h('div.messages.builder');
  const input = h('textarea.input', { rows: 1, placeholder: 'Ask the builder to change the app…' });
  const sendBtn = h('button.send', { 'aria-label': 'Send' }, '➤');
  const autoGrow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
  input.addEventListener('input', autoGrow);

  const results = () => new Map(msgs.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]));

  function toolRow(call, result) {
    let args = {};
    try { args = JSON.parse(call.function?.arguments || '{}'); } catch {}
    const target = args.path ?? '';
    const ok = result == null ? '…' : /^The user denied/.test(result) ? '🚫' : /^Error/.test(result) ? '✗' : '✓';
    return h('details.tool-call',
      h('summary', `${ok} ${call.function?.name || 'tool'} ${target}`),
      h('pre', JSON.stringify(args, null, 2).slice(0, 4000)),
      result != null && h('pre.result', String(result).slice(0, 4000)));
  }

  // Approval card for changes outside the workspace: one at a time, resolved by the user.
  let pending = null;
  function confirm(title, detail) {
    return new Promise((resolve) => {
      pending = { title, detail, resolve };
      draw();
      list.scrollTop = list.scrollHeight;
    });
  }
  function answer(ok) {
    const p = pending; pending = null;
    p?.resolve(ok);
    draw();
  }
  const approvalCard = () => pending && h('div.approval',
    h('div.approval-title', '🔒 ' + pending.title),
    h('pre', pending.detail),
    h('div.row',
      h('button.allow', { onclick: () => answer(true) }, 'Allow'),
      h('button', { onclick: () => answer(false) }, 'Deny')));

  function draw() {
    const res = results();
    list.replaceChildren(...msgs.filter((m) => m.role !== 'tool').map((m) => {
      if (m.role === 'user') return h('div.msg.user', h('div.name', 'You'), h('div.plain', m.content));
      const body = h('div.text');
      if (m.content) mountHtml(body, formatMessage(m.content, {}));
      return h('div.msg.char',
        h('div.name', 'Builder'),
        m.reasoning && h('details.reasoning', h('summary', 'Reasoning'), h('div', m.reasoning)),
        m.content ? body : null,
        (m.tool_calls || []).map((c) => toolRow(c, res.get(c.id))));
    }));
    if (!msgs.length) {
      list.append(h('div.empty.builder-empty',
        h('p', 'Ask for any change to the app. For example:'),
        ['Make the chat use a warm sepia theme with a serif font',
          'Add a word counter under each character message',
          'Show the time each message was sent'].map((t) => h('button', { onclick: () => { input.value = t; autoGrow(); input.focus(); } }, t))));
    }
    if (pending) list.append(approvalCard());
    list.scrollTop = list.scrollHeight;
  }

  async function run() {
    const model = s.builderModel || s.model;
    if (!s.apiKey || !model) { toast('Set your API key and a model in Settings first.'); return; }
    const makeTools = () => createTools({
      requestReload: () => { reloadRequested = true; }, onChange: () => {}, confirm,
      onToolError: (name, e) => ui.logError?.(`builder tool ${name}`, e),
    });
    let tools = await makeTools();
    busy = new AbortController();
    sendBtn.classList.add('stop'); sendBtn.textContent = '■';
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        if (step) tools = await makeTools(); // picks up tools written in builder/tools/ during this turn
        const system = await systemPrompt(ui, tools);
        const ctx = Number(s.builderContextTokens) || 60000;
        const messages = [{ role: 'system', content: system }, ...trimForContext(msgs, ctx).map(apiMessage)];
        const msg = { role: 'assistant', content: '', ts: Date.now() };
        msgs.push(msg);
        const calls = [];
        let timer = 0;
        for await (const c of streamChat({ apiBase: s.apiBase, apiKey: s.apiKey, model, messages, params: { temperature: 0.3, max_tokens: 8000 }, tools: tools.schemas, signal: busy.signal })) {
          if (c.content) msg.content += c.content;
          if (c.reasoning) msg.reasoning = (msg.reasoning || '') + c.reasoning;
          if (c.toolCall) {
            const t = calls[c.toolCall.index] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
            if (c.toolCall.id) t.id = c.toolCall.id;
            if (c.toolCall.name) t.function.name += c.toolCall.name;
            if (c.toolCall.args) t.function.arguments += c.toolCall.args;
            msg.tool_calls = calls.filter(Boolean);
          }
          if (!timer) timer = setTimeout(() => { timer = 0; draw(); }, 150);
        }
        clearTimeout(timer);
        const todo = calls.filter(Boolean);
        todo.forEach((t, i) => { t.id ||= `call_${Date.now()}_${i}`; });
        if (todo.length) msg.tool_calls = todo;
        draw();
        if (!todo.length) break;
        for (const call of todo) {
          let out = await tools.run(call.function.name, call.function.arguments);
          if (out.length > MAX_TOOL_RESULT) out = out.slice(0, MAX_TOOL_RESULT) + `\n[truncated, ${out.length} chars total; read in parts with offset/limit]`;
          msgs.push({ role: 'tool', tool_call_id: call.id, content: out, ts: Date.now() });
          draw();
        }
        await saveBuilderChat(msgs);
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        toast('Builder failed: ' + e.message, 7000);
        msgs.push({ role: 'assistant', content: `*(Request failed: ${e.message})*`, ts: Date.now(), error: true });
      }
    } finally {
      busy = null;
      sendBtn.classList.remove('stop'); sendBtn.textContent = '➤';
      // Drop an empty trailing assistant message (e.g. aborted before any output).
      const last = msgs[msgs.length - 1];
      if (last?.role === 'assistant' && !last.content && !last.tool_calls?.length) msgs.pop();
      await saveBuilderChat(msgs);
      draw();
    }
    if (reloadRequested) {
      sessionStorage.setItem('rph.returnTo', 'builder');
      toast('Reloading…');
      setTimeout(() => location.reload(), 600);
    }
  }

  sendBtn.addEventListener('click', async () => {
    if (busy) { answer(false); busy.abort(); return; }
    const text = input.value.trim();
    if (!text) return;
    msgs.push({ role: 'user', content: text, ts: Date.now() });
    input.value = ''; autoGrow();
    draw();
    await saveBuilderChat(msgs);
    await run();
  });

  const menu = () => {
    const close = ui.sheet(
      h('button', { onclick: async () => {
        close();
        if (msgs.length) await fs.write(`builder/archive/${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`, msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');
        msgs = []; await saveBuilderChat(msgs); draw();
      } }, 'New builder chat'),
      h('button', { onclick: () => { close(); ui.go('history'); } }, 'Change history'),
      h('button', { onclick: () => { close(); ui.go('settings'); } }, 'Builder model and settings'),
      h('button', { onclick: () => close() }, 'Cancel'));
  };

  loadBuilderChat().then((m) => { msgs = m; draw(); });
  return h('div.screen.chat',
    ui.header('Builder', ui.iconBtn('☰', 'Menu', ui.navMenu), ui.iconBtn('⋯', 'Builder menu', menu)),
    list,
    h('div.composer', input, sendBtn));
}

export async function historyScreen(ui) {
  const { h, toast } = ui;
  const changes = await history.listChanges(200);
  const ago = (ts) => {
    const m = Math.round((Date.now() - ts) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(ts).toLocaleDateString();
  };
  const kind = (c) => (c.before == null ? 'created' : c.after == null ? 'deleted' : 'edited');
  const view = (c) => {
    const close = ui.sheet(
      h("h3", `#${c.seq} ${kind(c)} ${c.target === "phone" ? "📱 " : ""}${c.path}`),
      h('p.muted.small', `${c.source}${c.note ? ' · ' + c.note : ''} · ${new Date(c.ts).toLocaleString()}`),
      h('pre.diff', diffSummary(c.before || '', c.after || '')),
      h('button', { onclick: () => close() }, 'Close'));
  };
  return h('div.screen',
    ui.header('Change history', ui.back()),
    h('p.muted.pad.small', 'Every change the builder makes is listed here. Revert puts the file back the way it was before that change.'),
    h('div.list', changes.length ? changes.map((c) => h(`div.row-item${c.revertedBy ? '.off' : ''}`, { onclick: () => view(c) },
      h('div.item-info',
        h("span", `${kind(c)} ${c.target === "phone" ? "📱 " : ""}${c.path}`),
        h('span.muted.small', `#${c.seq} · ${c.source}${c.note ? ' · ' + c.note : ''}${c.revertedBy ? ` · reverted by #${c.revertedBy}` : ''} · ${ago(c.ts)}`)),
      !c.revertedBy && !c.revertOf && h('button', { onclick: async (e) => {
        e.stopPropagation();
        if (!ui.confirmInline(e.currentTarget)) return;
        try { await history.revert(c.seq, 'user'); toast(`Reverted #${c.seq}`); } catch (err) { toast(err.message); }
        ui.render('history');
      } }, 'Revert'))) : h('p.muted.pad', 'No changes yet.')));
}

/** Small line diff for display: changed region with a little context. */
export function diffSummary(a, b) {
  const A = a.split('\n'), B = b.split('\n');
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length - 1, eb = B.length - 1;
  while (ea >= s && eb >= s && A[ea] === B[eb]) { ea--; eb--; }
  const ctx = 2, out = [];
  for (let i = Math.max(0, s - ctx); i < s; i++) out.push('  ' + A[i]);
  for (let i = s; i <= ea; i++) out.push('- ' + A[i]);
  for (let i = s; i <= eb; i++) out.push('+ ' + B[i]);
  for (let i = ea + 1; i <= Math.min(A.length - 1, ea + ctx); i++) out.push('  ' + A[i]);
  const text = out.join('\n');
  return text.length > 12000 ? text.slice(0, 12000) + '\n…' : text || '(no difference)';
}
