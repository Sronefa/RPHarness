// The builder: a chat, separate from roleplay, where an LLM edits the workspace
// (theme, extensions, kernel code, presets, cards...) with tools.

import { fs, activeFork } from './fs.js';
import { streamChat } from './llm.js';
import * as conn from './connections.js';
import { createTools } from './tools.js';
import * as device from './device.js';
import * as history from './history.js';
import { formatMessage, mountHtml } from './render.js';
import { skillIndex } from './skills.js';
import * as packs from './packs.js';
import * as hooks from './hooks.js';

/** Starts a stream and waits for its first chunk, so connection errors surface before any output. */
async function firstChunk(gen) {
  const first = await gen.next();
  return (async function* () { if (!first.done) { yield first.value; yield* gen; } })();
}

const CHAT = 'builder/chat.jsonl';
const MAX_STEPS = 25;
const MAX_TOOL_RESULT = 20000;

/** Ready-made requests: a good start that the user finishes or changes. */
const STARTERS = {
  'New tracker': 'Make a tracker for my roleplay. It should keep track of: ',
  'New theme': 'Make a new theme for the app. The mood should be: ',
  'New character': 'Write a new character with me. Ask me what matters first, then save it. The idea: ',
  'Improve this character': 'Check the character of the open chat, tell me what you would improve and do it after I agree.',
  'World from an idea': 'Make a lorebook with 8 to 12 entries for this world: ',
  'Clean up the lorebooks': 'Check my active lorebooks for entries that never fire, fire too often or are too long, and suggest changes.',
  'Improve the preset': 'Check my preset and explain in plain words what it does and what you would change. What I want from replies: ',
  'New button': 'Add a button above the message box that ',
  'New tool for the story': 'Make a pack with a tool the roleplay model can use to ',
  'Something went wrong': 'Something does not work. Look at the recent errors first. What I did and what happened: ',
};

export async function loadBuilderChat() {
  const t = await fs.read(CHAT);
  if (!t) return [];
  return t.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
const saveBuilderChat = (msgs) => fs.write(CHAT, msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');

// Only the rules live in the prompt; how-to for phone tools is in the using-the-phone skill.
const BEYOND = `# Beyond the app
You can reach the whole phone: phone_* files, http_request, shell (Android sh), termux, backup_workspace. Load the using-the-phone skill before using them.
- The user approves each change to a file outside the workspace and, unless they turned it off, each shell or termux command (an Allow/Deny card). If they deny, do not work around it; ask what they want instead.`;
const freeLine = () => {
  const f = device.freeFolder();
  return [f ? `- Free folder (file changes there need no approval): ${f}` : '- Free folder: none (the user turned it off)',
    device.askCommands() ? '- Commands: each one needs approval' : '- Commands: run without asking (the user chose this)'].join('\n');
};

async function systemPrompt(ui, tools) {
  const base = (await fs.read('builder/system.md')) || 'You are the builder of RP Harness. Edit workspace files with your tools.';
  const top = (await fs.list('')).filter((e) => !e.name.startsWith('.')).map((e) => e.name + (e.dir ? '/' : '')).sort();
  const S = ui.S;
  const errors = (ui.errors?.() || []).slice(-8);
  const index = await skillIndex();
  const packList = await packs.listPacks();
  const inUse = hooks.describe();
  return [
    base,
    index && `# Skills\nKnow-how you load on demand with the skill tool. Before a task one of these covers, load it first and follow it; it is not in this prompt.\n${index}`,
    '# Current state',
    `- Workspace root: ${top.join(', ')}`,
    `- Active character: ${S.card ? `${S.card.data.name} (characters/${S.charId})` : 'none'}; chat: ${S.chatId ? `chats/${S.charId}/${S.chatId}.jsonl (${S.msgs.length} messages)` : 'none'}`,
    `- Active preset: ${S.presetId ? `presets/${S.presetId}.json` : 'built-in default'}; lorebooks on: ${(S.settings.activeWorlds || []).join(', ') || 'none'}`,
    `- Side in use: ${activeFork() ? `fork "${activeFork().name}" (your file edits go into forks/${activeFork().name}/; the original is untouched${activeFork().ownChats ? '; this fork has its own chats' : ''})` : 'the original (main)'}`,
    `- Kernel: ${window.RPH?.kernel || 'built-in'}; app version ${window.RPH?.version}; safe mode ${S.safe ? 'ON (workspace UI and packs are not loaded)' : 'off'}`,
    `- Packs: ${packList.length ? packList.map((p) => `${p.id}${p.enabled ? '' : ' (off)'}${p.status && !p.status.loaded ? ' (FAILED to load)' : ''}`).join(', ') : 'none'}`,
    inUse.length ? `- Added by packs: ${inUse.join('; ')}` : '',
    `- Custom builder tools: ${tools?.custom?.length ? tools.custom.join(', ') : 'none'}`,
    BEYOND, freeLine(),
    errors.length ? `# Recent errors in the app\n${errors.map((e) => `- ${new Date(e.ts).toISOString()} ${e.where}: ${e.message.split('\n').slice(0, 3).join(' | ')}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

// Results of tools from earlier turns are cut short in the prompt (the full text stays in the
// chat file): they are rarely needed again, and the builder can re-run a tool when they are.
const OLD_RESULT_KEEP = 400;
function compactOldResults(msgs) {
  let lastUser = -1;
  msgs.forEach((m, i) => { if (m.role === 'user') lastUser = i; });
  return msgs.map((m, i) => (m.role === 'tool' && i < lastUser && (m.content || '').length > OLD_RESULT_KEEP
    ? { ...m, content: m.content.slice(0, OLD_RESULT_KEEP) + `\n[earlier result cut to save context (${m.content.length} chars); run the tool again if you need it]` }
    : m));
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
        h('div.chips', Object.entries(STARTERS).map(([k, t]) => h('button.chip', { onclick: () => { input.value = t; autoGrow(); input.focus(); } }, k))),
        ['Make the chat use a warm sepia theme with a serif font',
          'Make a pack that shows the time and word count under each message',
          'Why did the character forget what happened earlier?',
          'Add quick reply buttons for "Continue" and "Describe the scene"'].map((t) => h('button', { onclick: () => { input.value = t; autoGrow(); input.focus(); } }, t))));
    }
    if (pending) list.append(approvalCard());
    list.scrollTop = list.scrollHeight;
  }

  async function run() {
    await conn.load();
    let r = conn.resolve('builder');
    if (r.problem) { toast(r.problem, 7000); return; }
    await conn.warm(r.connection.id);
    // The builder keeps a low temperature; from the profile it takes reasoning and usage options.
    const extra = () => { const { temperature: _t, max_tokens: _m, ...rest } = r.params; return rest; };
    const makeTools = () => createTools({
      requestReload: () => { reloadRequested = true; }, onChange: () => {}, confirm, ui,
      onToolError: (name, e) => ui.logError?.(`builder tool ${name}`, e),
    });
    let tools = await makeTools();
    const turnStart = await history.currentSeq();
    busy = new AbortController();
    sendBtn.classList.add('stop'); sendBtn.textContent = '■';
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        if (step) tools = await makeTools(); // picks up tools written in builder/tools/ during this turn
        const system = await systemPrompt(ui, tools);
        const ctx = Number(r.contextTokens) || 60000;
        const messages = [{ role: 'system', content: system }, ...trimForContext(compactOldResults(msgs), ctx).map(apiMessage)];
        const msg = { role: 'assistant', content: '', ts: Date.now() };
        msgs.push(msg);
        const calls = [];
        let timer = 0;
        let stream;
        try {
          stream = await firstChunk(streamChat({ apiBase: r.apiBase, apiKey: r.apiKey, model: r.model, messages, params: { temperature: 0.3, max_tokens: 8000, ...extra() }, tools: tools.schemas, signal: busy.signal }));
        } catch (e) {
          // One more try on the builder profile's backup (rate limit, server down...).
          const backup = conn.shouldFallback(e) && conn.fallbackOf(r);
          if (!backup || backup.problem) throw e;
          toast(`${conn.explain(e, r)?.title || e.message}. Using the backup profile "${backup.profile.name}".`, 6000);
          r = backup;
          await conn.warm(r.connection.id);
          stream = await firstChunk(streamChat({ apiBase: r.apiBase, apiKey: r.apiKey, model: r.model, messages, params: { temperature: 0.3, max_tokens: 8000, ...extra() }, tools: tools.schemas, signal: busy.signal }));
        }
        for await (const c of stream) {
          if (c.usage) msg.usage = conn.addUsage(msg.usage, await conn.recordUsage(r, c.usage, 'builder'));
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
        const why = conn.describeError(e, r) || e.message;
        toast('Builder failed: ' + why, 9000);
        msgs.push({ role: 'assistant', content: `*(Request failed: ${why})*`, ts: Date.now(), error: true });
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
      // Remembered so that a failed start after the reload can offer to undo this turn.
      if ((await history.currentSeq()) > turnStart) {
        const note = msgs.filter((m) => m.role === 'user').pop()?.content?.slice(0, 60) || '';
        localStorage.setItem('rph.builderTurn', JSON.stringify({ seq: turnStart, ts: Date.now(), note }));
      }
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
  const draft = sessionStorage.getItem('rph.builderDraft');
  if (draft) { sessionStorage.removeItem('rph.builderDraft'); input.value = draft; setTimeout(() => { autoGrow(); input.focus(); input.setSelectionRange(draft.length, draft.length); }, 0); }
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
  const points = (await history.listPoints()).slice().reverse();
  const pointRow = (p) => h('div.row-item',
    h('div.item-info', h('span', `⚑ ${p.name}`), h('span.muted.small', `after change #${p.seq} · ${p.source} · ${ago(p.ts)}`)),
    h('button', { onclick: async (e) => {
      if (!ui.confirmInline(e.currentTarget)) return;
      const r = await history.rollbackTo(p.seq, 'user');
      toast(`Rolled back ${r.reverted} change${r.reverted === 1 ? '' : 's'}${r.failed.length ? `; ${r.failed.length} could not be reverted` : ''}. Reload if the app's look or code changed.`, 6000);
      ui.render('history');
    } }, 'Roll back to here'));
  const nameInput = h('input', { placeholder: 'Name, e.g. before the new theme' });
  return h('div.screen',
    ui.header('Change history', ui.back()),
    h('p.muted.pad.small', 'Every change the builder makes is listed here. Revert puts the file back the way it was before that change. A restore point lets you undo everything after it at once.'),
    h('div.form', h('div.row', nameInput, h('button', { onclick: async () => {
      const p = await history.addPoint(nameInput.value.trim() || new Date().toLocaleString(), 'user');
      toast(`Restore point "${p.name}" saved`); ui.render('history');
    } }, 'Save restore point'))),
    points.length ? h('div.list', points.slice(0, 10).map(pointRow)) : null,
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
