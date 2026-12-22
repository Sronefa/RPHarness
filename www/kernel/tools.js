// The builder's tools. Each tool: OpenAI function schema + an async run(args) → string.
// File changes go through history.js, so every edit can be undone.

import { fs, workspaceUrl } from './fs.js';
import * as history from './history.js';
import * as device from './device.js';
import * as store from './store.js';
import * as packs from './packs.js';
import * as hooks from './hooks.js';
import { loadSkill } from './skills.js';
import * as forks from './forks.js';
import * as conn from './connections.js';
import { activeFork } from './fs.js';
import { checkCard, checkPreset, checkBook } from './doctor.js';
import { FIELDS, readEntry, writeField, rawEntries, addEntry, normalizeBook, activateWorldInfo, entryLabel } from './worldinfo.js';

const MAX_OUT = 20000;
const cut = (t, n = MAX_OUT) => (t.length > n ? t.slice(0, n) + `\n[cut at ${n} of ${t.length} chars]` : t);
const ACTIONS = 'builder/actions.jsonl';

/** Outside actions (shell, Termux, HTTP writes, phone files) are logged so the user can see what happened. */
async function logAction(kind, detail) {
  try {
    const line = JSON.stringify({ ts: Date.now(), kind, ...detail }) + '\n';
    const old = (await fs.read(ACTIONS)) || '';
    const lines = (old + line).split('\n').filter(Boolean);
    await fs.write(ACTIONS, lines.slice(-300).join('\n') + '\n');
  } catch {}
}

const shellResult = (r) => [
  `exit code ${r.exitCode}${r.timedOut ? ' (timed out, killed)' : ''}${r.err != null && r.err !== -1 ? ` · termux error ${r.err}: ${r.errmsg}` : ''}`,
  r.stdout ? `--- stdout ---\n${cut(r.stdout, 12000)}` : '',
  r.stderr ? `--- stderr ---\n${cut(r.stderr, 6000)}` : '',
].filter(Boolean).join('\n');

/** "" when the JavaScript or JSON of a file can be parsed, otherwise a warning for the builder. Nothing is run. */
async function syntaxWarning(path, text) {
  let bad = '';
  if (/\.json$/i.test(path)) { try { JSON.parse(text); } catch (e) { bad = e.message; } }
  else if (/\.m?js$/i.test(path) && globalThis.document) {
    // The browser parses the whole module before anything runs; the first line then stops it.
    const url = URL.createObjectURL(new Blob([`throw 0;${text}`], { type: 'text/javascript' }));
    try { await import(/* @vite-ignore */ url); } catch (e) { if (e instanceof SyntaxError) bad = e.message; } finally { URL.revokeObjectURL(url); }
  }
  return bad ? ` WARNING: the file no longer parses (${bad}). Fix it now, before anything else.` : '';
}

const clean = (p) => String(p ?? '').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
const guard = (p) => {
  const c = clean(p);
  if (c.split('/').includes('..')) throw new Error('".." is not allowed in paths');
  if (c.startsWith('.history')) throw new Error('.history is managed by the harness; use undo instead');
  return c;
};

async function walk(dir, depth, out, max = 400) {
  for (const e of (await fs.list(dir)).sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= max) return;
    const p = dir ? `${dir}/${e.name}` : e.name;
    if (p === '.history') continue;
    if (e.dir) {
      out.push(p + '/');
      if (depth > 0) await walk(p, depth - 1, out, max);
    } else {
      const t = await fs.read(p);
      out.push(`${p}  (${t == null ? 'binary' : t.length + ' chars'})`);
    }
  }
}

export async function createTools(ctx = {}) {
  const src = { source: 'builder' };
  // Every change to a file outside the workspace needs the user's OK, each time.
  const DENIED = 'The user denied this change. Do not try it another way; ask them what they want instead.';
  const askOutside = async (title, detail) => {
    if (!ctx.confirm) return false;
    return !!(await ctx.confirm(title, detail));
  };
  // Inside the free folder (Settings → Phone access) file changes are pre-approved.
  const askFile = (paths, title, detail) =>
    ([].concat(paths).every((x) => device.inFreeFolder(x)) ? true : askOutside(title, detail));
  const preview = (t, n = 1500) => (t.length > n ? t.slice(0, n) + `\n… (${t.length} chars in total)` : t);
  const existing = async (path) => { try { return await device.stat(path); } catch { return { exists: false }; } };
  const defs = {
    list_files: {
      description: 'List files and folders in the workspace. Folders end with "/".',
      parameters: { type: 'object', properties: {
        path: { type: 'string', description: 'Folder, relative to the workspace root. Empty for the root.' },
        depth: { type: 'integer', description: 'How many folder levels to descend (default 2).' },
      } },
      run: async ({ path = '', depth = 2 }) => {
        const out = [];
        await walk(guard(path), Math.max(0, Math.min(depth, 6)), out);
        return out.length ? out.join('\n') : '(empty)';
      },
    },
    read_file: {
      description: 'Read a text file. Long files are returned in parts: use offset/limit (in lines).',
      parameters: { type: 'object', required: ['path'], properties: {
        path: { type: 'string' },
        offset: { type: 'integer', description: 'First line, starting at 1.' },
        limit: { type: 'integer', description: 'Number of lines (default 400).' },
      } },
      run: async ({ path, offset = 1, limit = 400 }) => {
        const t = await fs.read(guard(path));
        if (t == null) return `Error: ${path} does not exist or is not a text file.`;
        const lines = t.split('\n');
        const a = Math.max(1, offset), b = Math.min(lines.length, a + Math.max(1, limit) - 1);
        const body = lines.slice(a - 1, b).join('\n');
        return (a > 1 || b < lines.length ? `[lines ${a}-${b} of ${lines.length}]\n` : '') + body;
      },
    },
    write_file: {
      description: 'Create or replace a whole text file. Prefer edit_file for small changes to existing files.',
      parameters: { type: 'object', required: ['path', 'content'], properties: {
        path: { type: 'string' }, content: { type: 'string' },
      } },
      run: async ({ path, content }) => {
        const seq = await history.writeTracked(guard(path), String(content ?? ''), src);
        ctx.onChange?.(clean(path));
        return seq ? `Wrote ${path} (${String(content).length} chars, change #${seq}).${await syntaxWarning(path, String(content ?? ''))}` : `${path} unchanged.`;
      },
    },
    edit_file: {
      description: 'Replace one exact piece of text in a file. old_text must appear exactly once; include surrounding lines to make it unique.',
      parameters: { type: 'object', required: ['path', 'old_text', 'new_text'], properties: {
        path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' },
      } },
      run: async ({ path, old_text: oldT, new_text: newT }) => {
        const p = guard(path);
        const t = await fs.read(p);
        if (t == null) return `Error: ${path} does not exist.`;
        const n = oldT ? t.split(oldT).length - 1 : 0;
        if (n !== 1) return `Error: old_text found ${n} times in ${path}; it must match exactly once. Read the file and copy the text exactly.`;
        const seq = await history.writeTracked(p, t.replace(oldT, () => newT ?? ''), src);
        ctx.onChange?.(p);
        return `Edited ${path} (change #${seq}).${await syntaxWarning(path, t.replace(oldT, () => newT ?? ''))}`;
      },
    },
    delete_file: {
      description: 'Delete a file.',
      parameters: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
      run: async ({ path }) => {
        const seq = await history.removeTracked(guard(path), src);
        ctx.onChange?.(clean(path));
        return seq ? `Deleted ${path} (change #${seq}).` : `Error: ${path} does not exist or is not a text file.`;
      },
    },
    undo: {
      description: 'Revert your most recent file change that has not been reverted yet.',
      parameters: { type: 'object', properties: {} },
      run: async () => {
        const r = await history.undoLast('builder');
        if (!r) return 'Nothing to undo.';
        ctx.onChange?.(r.change.path);
        return `Reverted change #${r.change.seq} to ${r.change.path}.`;
      },
    },
    reload_ui: {
      description: 'Reload the app after your turn so changes to the theme, UI extensions or kernel code take effect. The builder screen stays open.',
      parameters: { type: 'object', properties: {} },
      run: async () => { ctx.requestReload?.(); return 'The app will reload when your turn ends.'; },
    },

    // ---------- skills, roleplay insight, packs, restore points (milestone 6) ----------
    skill: {
      description: 'Load a skill: step-by-step know-how for one kind of task (see the Skills list in your instructions). Returns its instructions and the paths of its reference files.',
      parameters: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      run: async ({ name }) => loadSkill(name),
    },
    rp_chat: {
      description: 'Read the open roleplay chat compactly: index, role, flags and text of each message. Use it to see what the user is talking about before changing presets, lore, regex or packs.',
      parameters: { type: 'object', properties: {
        last: { type: 'integer', description: 'How many of the newest messages (default 8).' },
        from: { type: 'integer', description: 'Start at this message index instead.' },
        count: { type: 'integer', description: 'With from: how many messages (default 8).' },
        max_chars: { type: 'integer', description: 'Cut each message at this length (default 1500).' },
      } },
      run: async ({ last = 8, from, count = 8, max_chars: max = 1500 }) => {
        const S = ctx.ui?.S;
        if (!S?.card) return 'No roleplay chat is open.';
        const msgs = S.msgs;
        const a = from != null ? Math.max(0, from) : Math.max(0, msgs.length - Math.max(1, last));
        const b = Math.min(msgs.length, from != null ? a + Math.max(1, count) : msgs.length);
        const lines = [`${S.group?.name || S.card.data.name} · chats/${S.charId}/${S.chatId}.jsonl · ${msgs.length} messages · showing ${a}-${b - 1}`];
        for (let i = a; i < b; i++) {
          const m = msgs[i];
          const flags = [m.hidden && 'hidden', m.swipes?.length > 1 && `swipe ${(m.swipe ?? 0) + 1}/${m.swipes.length}`, m.toolLog?.length && `${m.toolLog.length} tool calls`, m.extra && `extra: ${Object.keys(m.extra).join(',')}`].filter(Boolean);
          const text = String(m.content || '');
          lines.push(`\n#${i} ${m.role === 'user' ? m.name || S.settings.userName || 'user' : m.name || S.card.data.name}${flags.length ? ` (${flags.join(', ')})` : ''}:\n${text.length > max ? text.slice(0, max) + ` [… ${text.length} chars]` : text}`);
        }
        return lines.join('\n');
      },
    },
    inspect_prompt: {
      description: 'See the prompt sent to the roleplay model: each message with role and estimated tokens, the lorebook entries that fired (and those dropped for the budget), samplers and tools. which: "next" builds it now for the open chat (after packs\' prompt hooks); "last" is the one actually sent last time. Pass message to read one prompt message in full.',
      parameters: { type: 'object', properties: {
        which: { type: 'string', enum: ['next', 'last'] },
        message: { type: 'integer', description: 'Index of one prompt message to show in full.' },
      } },
      run: async ({ which = 'next', message }) => {
        let p;
        if (which === 'last') {
          p = ctx.ui?.S?.lastPrompt;
          if (!p) { try { p = JSON.parse((await fs.read('builder/last-prompt.json')) || 'null'); } catch {} }
          if (!p) return 'No reply has been generated since the app started.';
        } else {
          if (!ctx.ui?.dryRunPrompt) return 'Error: the prompt can only be built inside the app.';
          if (!ctx.ui.S.card) return 'No roleplay chat is open.';
          p = await ctx.ui.dryRunPrompt();
        }
        const tok = (t) => Math.ceil(String(t || '').length / 3.5);
        if (message != null) {
          const m = p.messages[message];
          return m ? `[${message}] ${m.role} · ~${tok(m.content)} tokens\n${cut(String(m.content))}` : `Error: no message ${message} (0-${p.messages.length - 1}).`;
        }
        const total = p.messages.reduce((n, m) => n + tok(m.content), 0);
        const wi = p.worldInfo || {};
        return [
          `${which === 'last' ? `Sent ${new Date(p.ts).toISOString()} to ${p.model}` : 'Next request'} · ${p.messages.length} messages · ~${total} tokens`,
          `params: ${JSON.stringify(p.params)}${p.tools?.length ? ` · tools: ${p.tools.join(', ')}` : ''}`,
          `lorebook: ${wi.fired?.length ? wi.fired.map((e) => `${e.name}${e.why ? ` (${e.why})` : ''} ~${e.tokens}t`).join('; ') : 'nothing fired'}${wi.overBudget?.length ? ` · dropped for budget: ${wi.overBudget.map((e) => e.name).join('; ')}` : ''}${wi.inactive?.length ? ` · held back: ${wi.inactive.map((e) => `${e.name} (${e.why})`).join('; ')}` : ''}`,
          p.cutMessages ? `${p.cutMessages} older chat messages did not fit in the ${p.contextTokens} token context.` : '',
          ...p.messages.map((m, i) => `[${i}] ${m.role}${p.sources?.[i] ? ` <${p.sources[i]}>` : ''} ~${tok(m.content)}t: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 160)}`),
          '',
          'Pass message: <index> to read one in full.',
        ].join('\n');
      },
    },
    lore: {
      description: 'Work with lorebooks without editing JSON. action "list" shows the entries of a book (no book: lists the books), "save" adds an entry or changes the given fields of one, "delete" removes one, "test" tells which entries a text would fire and why. Field names are in the sillytavern-formats skill (key, content, constant, position, depth, order, sticky, cooldown, delay, group, ...).',
      parameters: { type: 'object', properties: {
        action: { type: 'string', enum: ['list', 'save', 'delete', 'test'] },
        book: { type: 'string', description: 'worlds/<id> id (a new id with save creates the book and switches it on), or "card:<characterId>" for the book inside a card.' },
        entry: { type: 'string', description: 'Entry id from list. Leave out to add one.' },
        fields: { type: 'object', description: 'save: e.g. {"comment":"The harbor","key":["harbor","docks"],"content":"..."}' },
        text: { type: 'string', description: 'test: the text to scan.' },
      }, required: ['action'] },
      run: async ({ action, book: id, entry, fields = {}, text = '' }) => {
        const active = () => ctx.ui?.S?.settings?.activeWorlds || [];
        if (!id) {
          const worlds = await store.listWorlds();
          const cards = (await store.listCharacters()).filter((c) => c.card.data.character_book?.entries?.length);
          return [...worlds.map((w) => `${w.id}: ${w.name || w.id}${active().includes(w.id) ? ' (on)' : ''}`), ...cards.map((c) => `card:${c.id}: ${c.card.data.name}'s own book, ${c.card.data.character_book.entries.length} entries`)].join('\n') || 'There are no lorebooks yet.';
        }
        const charId = id.startsWith('card:') ? guard(id.slice(5)) : null;
        const path = charId ? `characters/${charId}/card.json` : `worlds/${guard(id)}.json`;
        const old = JSON.parse((await fs.read(path)) || 'null');
        if (!old && (charId || action !== 'save')) return `Error: there is no ${path}.`;
        const root = old || { name: id, entries: {} };
        const data = root.data || root;
        const b = charId ? (data.character_book ||= { name: '', entries: [], extensions: {} }) : root;
        const isCard = Array.isArray(b.entries);
        const all = rawEntries(b);
        const line = ([k, raw]) => { const e = readEntry(raw, k, isCard); return `[${k}] ${entryLabel(e)}${e.disable ? ' (off)' : ''} · ${e.constant ? 'always on' : `keys: ${e.key.join(', ')}`} · ${cut(e.content.replace(/\s+/g, ' '), 140)}`; };
        if (action === 'list') {
          if (entry != null) { const hit = all.find(([k]) => String(k) === String(entry)); return hit ? JSON.stringify(readEntry(hit[1], hit[0], isCard), null, 1) : `Error: no entry ${entry}.`; }
          return cut(all.map(line).join('\n') || 'No entries.');
        }
        if (action === 'test') {
          const st = ctx.ui?.S?.settings || {};
          const r = activateWorldInfo({ books: [normalizeBook(b, id)], messages: [text], scanDepth: 1, budget: 1e9, recursive: !!st.wiRecursive, caseSensitive: !!st.wiCaseSensitive, matchWholeWords: !!st.wiWholeWords });
          return [...r.fired.map((e) => `fires: ${e.name} (${e.why})`), ...r.inactive.map((e) => `held back: ${e.name} (${e.why})`)].join('\n') || 'Nothing fires on this text.';
        }
        let raw = entry != null ? all.find(([k]) => String(k) === String(entry))?.[1] : null;
        if (entry != null && !raw) return `Error: no entry ${entry}.`;
        if (action === 'delete') {
          if (!raw) return 'Error: which entry? Pass its id from list.';
          if (isCard) b.entries.splice(b.entries.indexOf(raw), 1); else delete b.entries[entry];
        } else {
          const bad = Object.keys(fields).filter((k) => !FIELDS[k]);
          if (bad.length) return `Error: unknown fields ${bad.join(', ')}. Known: ${Object.keys(FIELDS).join(', ')}.`;
          if (raw) for (const [k, v] of Object.entries(fields)) writeField(raw, k, v, isCard);
          else entry = addEntry(b, fields);
        }
        await history.writeTracked(path, JSON.stringify(root, null, 2), src);
        const S = ctx.ui?.S;
        if (!charId && !old && S?.settings) { S.settings.activeWorlds = [...active(), id]; await store.saveSettings(S.settings); }
        if (charId && S?.charId === charId) S.card = await store.getCharacter(charId);
        await ctx.ui?.loadWorlds?.();
        return action === 'delete' ? `Deleted entry ${entry}.` : `Saved ${line([entry, isCard ? b.entries[+entry] : b.entries[entry]])}`;
      },
    },
    check_content: {
      description: 'The doctor: finds common mistakes in a character card, preset or lorebook (missing parts, broken macros and patterns, entries that never fire, wasted tokens). Use it when asked to review or improve one, and after big changes.',
      parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['character', 'preset', 'lorebook'] }, id: { type: 'string', description: 'Empty: the one in use (not for lorebooks)' } }, required: ['kind'] },
      run: async ({ kind, id }) => {
        const S = ctx.ui?.S;
        id ||= kind === 'character' ? S?.charId : kind === 'preset' ? S?.presetId : '';
        if (!id) return `Error: which ${kind}? Pass its id.`;
        const path = { character: `characters/${guard(id)}/card.json`, preset: `presets/${guard(id)}.json`, lorebook: `worlds/${guard(id)}.json` }[kind];
        const j = JSON.parse((await fs.read(path)) || 'null');
        if (!j) return `Error: there is no ${path}.`;
        const out = kind === 'character' ? checkCard(j, { userName: S?.settings?.userName }) : kind === 'preset' ? checkPreset(j) : checkBook(j);
        return `${path}\n${out.map((f) => `${f.level === 'problem' ? 'PROBLEM' : 'hint'}: ${f.text}`).join('\n') || 'No problems found.'}`;
      },
    },
    character_save: {
      description: 'Create a character, or change some fields of one, without editing JSON. Fields are the card V2 names: name, description, personality, scenario, first_mes, alternate_greetings (list), mes_example, system_prompt, post_history_instructions, creator_notes, tags (list). Fields you leave out stay as they are.',
      parameters: { type: 'object', properties: {
        id: { type: 'string', description: 'characters/<id> to change. Leave out to create one.' },
        fields: { type: 'object' },
      }, required: ['fields'] },
      run: async ({ id, fields = {} }) => {
        const known = ['name', 'description', 'personality', 'scenario', 'first_mes', 'alternate_greetings', 'mes_example', 'system_prompt', 'post_history_instructions', 'creator_notes', 'tags', 'creator', 'character_version', 'nickname', 'group_only_greetings'];
        const bad = Object.keys(fields).filter((k) => !known.includes(k));
        if (bad.length) return `Error: unknown fields ${bad.join(', ')}. Known: ${known.join(', ')}.`;
        if (!id) {
          if (!fields.name) return 'Error: a new character needs a name.';
          id = await store.saveCharacter({ card: { spec: 'chara_card_v2', data: { name: '', description: '', first_mes: '', alternate_greetings: [], tags: [], extensions: {}, ...fields } } });
          return `Created ${fields.name} (characters/${id}). The user finds the new character under ☰ → Characters.`;
        }
        const path = `characters/${guard(id)}/card.json`;
        const card = JSON.parse((await fs.read(path)) || 'null');
        if (!card) return `Error: there is no ${path}.`;
        Object.assign(card.data || card, fields);
        await history.writeTracked(path, JSON.stringify(card, null, 2), src);
        const S = ctx.ui?.S;
        if (S?.charId === id) S.card = await store.getCharacter(id);
        return `Saved ${Object.keys(fields).join(', ')} of ${(card.data || card).name}.`;
      },
    },
    pack_list: {
      description: 'List packs with their state (on/off, loaded or the error from the last start), description, settings and skills.',
      parameters: { type: 'object', properties: {} },
      run: async () => {
        const list = await packs.listPacks();
        if (!list.length) return 'No packs. Create one with pack_create (load the writing-packs skill first).';
        const out = [];
        for (const p of list) {
          const st = p.status ? (p.status.loaded ? `loaded in ${p.status.ms} ms` : `FAILED: ${p.status.error}`) : 'not loaded this session';
          const skills = (await fs.list(`packs/${p.id}/skills`)).filter((e) => e.dir).map((e) => e.name);
          out.push(`- ${p.id} ${p.manifest.version || ''} (${p.enabled ? 'on' : 'off'}, ${st}): ${p.manifest.description || ''}` +
            `${Object.keys(p.manifest.settings || {}).length ? `\n  settings: ${Object.keys(p.manifest.settings).join(', ')}` : ''}${skills.length ? `\n  skills: ${skills.join(', ')}` : ''}`);
        }
        return out.join('\n');
      },
    },
    pack_create: {
      description: 'Create a new pack folder packs/<id>/ with pack.json and a main.js skeleton. Then edit main.js, run pack_check, and reload_ui.',
      parameters: { type: 'object', required: ['id', 'name', 'description'], properties: {
        id: { type: 'string', description: 'lowercase-with-dashes' }, name: { type: 'string' }, description: { type: 'string', description: 'One line: what it does.' },
      } },
      run: async (a) => {
        const m = await packs.scaffold(a, (p, t) => history.writeTracked(p, t, src));
        ctx.onChange?.(`packs/${m.id}`);
        return `Created packs/${m.id}/pack.json and packs/${m.id}/main.js.`;
      },
    },
    pack_check: {
      description: 'Check a pack without running it: pack.json fields, settings, that main.js loads, skills front matter, and the error from the last start if any. Run it after every edit to a pack.',
      parameters: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      run: async ({ id }) => {
        const problems = await packs.checkPack(id);
        return problems.length ? `Problems in ${id}:\n${problems.map((p) => `- ${p}`).join('\n')}` : `${id} looks good. reload_ui to load it.`;
      },
    },
    pack_enable: {
      description: 'Turn a pack on or off (takes effect after reload_ui).',
      parameters: { type: 'object', required: ['id', 'enabled'], properties: { id: { type: 'string' }, enabled: { type: 'boolean' } } },
      run: async ({ id, enabled }) => {
        if ((await fs.read(`packs/${id}/pack.json`)) == null) return `Error: no pack ${id}.`;
        const before = await fs.read(packs.DIR + '/state.json');
        await packs.setEnabled(id, enabled);
        await history.record(fs.resolve(`${packs.DIR}/state.json`), before, await fs.read(packs.DIR + '/state.json'), { ...src, note: `${enabled ? 'enable' : 'disable'} ${id}` });
        return `${id} is now ${enabled ? 'on' : 'off'}. reload_ui to apply.`;
      },
    },
    restore_point: {
      description: 'Save a named restore point before a risky or multi-file change. rollback can later undo everything changed after it.',
      parameters: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      run: async ({ name }) => { const p = await history.addPoint(name, 'builder'); return `Restore point "${p.name}" saved at change #${p.seq}.`; },
    },
    rollback: {
      description: 'Undo every change made after a restore point (by name, newest with that name) or after a change number. Lists the points when called without arguments.',
      parameters: { type: 'object', properties: { to: { type: 'string', description: 'Restore point name, or a change number.' } } },
      run: async ({ to }) => {
        const points = await history.listPoints();
        if (to == null || to === '') return points.length ? points.map((p) => `- "${p.name}" at #${p.seq} (${new Date(p.ts).toISOString()})`).join('\n') : 'No restore points.';
        const p = [...points].reverse().find((x) => x.name === to);
        const seq = p ? p.seq : Number(String(to).replace('#', ''));
        if (!Number.isFinite(seq)) return `Error: no restore point "${to}".`;
        const r = await history.rollbackTo(seq, 'builder');
        ctx.onChange?.('');
        return `Rolled back ${r.reverted} change${r.reverted === 1 ? '' : 's'} made after #${seq}.${r.failed.length ? `\nCould not revert:\n${r.failed.join('\n')}` : ''} Call reload_ui if code or theme changed.`;
      },
    },

    // ---------- connections and profiles (connections.js; keys are never shown) ----------
    connections_list: {
      description: 'Connections (services and keys), profiles (model + settings), which profile does each job, per-character/per-chat choices, and usage so far. Never shows keys.',
      parameters: { type: 'object', properties: { usage: { type: 'boolean', description: 'Also give token and cost totals (today, 7 days, month).' } } },
      run: async ({ usage = false }) => {
        const d = await conn.load();
        const S = ctx.ui?.S;
        const lines = ['Connections:', ...d.connections.map((c) => `- ${c.id}: ${c.name} (${c.kind}) ${c.apiBase} · ${conn.provider(c.kind).needsKey ? (conn.hasKey(c.id) ? 'key saved' : 'NO KEY') : 'no key needed'}`),
          'Profiles:', ...d.profiles.map((p) => `- ${p.id}: "${p.name}" ${p.connection} / ${p.model || '(no model)'}${['temperature', 'maxTokens', 'contextTokens', 'reasoning', 'hideReasoning', 'webSearch', 'fallback'].filter((k) => p[k] != null).map((k) => ` ${k}=${p[k]}`).join('')}`),
          'Jobs:', ...Object.keys(conn.JOBS).map((j) => `- ${j}: ${conn.profileFor(j)?.id || '(none)'}`),
          Object.keys(d.characters).length ? `Per character: ${JSON.stringify(d.characters)}` : '',
          Object.keys(d.chats).length ? `Per chat: ${JSON.stringify(d.chats)}` : '',
          S?.charId ? `Open chat uses: ${conn.profileFor('roleplay', { charId: S.charId, chatId: S.chatId })?.id} (${conn.roleplaySource({ charId: S.charId, chatId: S.chatId })})` : ''];
        if (usage) {
          const u = await conn.usageSummary();
          const f = (x) => `${conn.fmtCost(x.cost) || '$0'}, ${x.requests} requests, ${x.in} in / ${x.out} out tokens`;
          lines.push(`Usage: today ${f(u.today)}; 7 days ${f(u.week)}; month ${f(u.month)}; top models ${u.topModels.map(([m, c]) => `${m} ${conn.fmtCost(c)}`).join(', ') || 'none'}`);
        }
        return lines.filter(Boolean).join('\n') || 'Nothing set up yet. Ask the user for an API key (or a local server address) and use connection_add.';
      },
    },
    connection_add: {
      description: 'Set up a connection from an API key or a server address the user gave you: detects the service (NanoGPT, OpenRouter, OpenAI, DeepSeek, xAI, Groq, Gemini, local KoboldCpp/llama.cpp/Ollama/LM Studio), checks it and saves the key. With kind + api_base you choose the service yourself. Never repeat the key in your reply.',
      parameters: { type: 'object', properties: {
        text: { type: 'string', description: 'The key or address as the user gave it.' },
        kind: { type: 'string', description: `Optional: ${conn.PROVIDERS.map((p) => p.kind).join(', ')}` },
        api_base: { type: 'string', description: 'Optional, with kind: the API address ending in /v1 or similar.' },
        key: { type: 'string', description: 'Optional, with kind: the key.' },
      } },
      run: async ({ text = '', kind, api_base: apiBase, key = '' }) => {
        await conn.load();
        if (kind) {
          const cand = { kind, apiBase: apiBase || conn.provider(kind).apiBase, key: key || text };
          const v = await conn.verify(cand);
          if (!v.ok) return `Error: ${conn.describeError(v.error, { connection: { name: conn.provider(kind).name }, apiBase: cand.apiBase })}`;
          const c = await conn.addConnection(cand);
          return `Added connection ${c.id} (${c.name}).${v.balance ? ` Balance ${v.balance.text}.` : ''} Next: models_search, then profile_save.`;
        }
        const { connection: c, balance } = await conn.quickConnect(text);
        return `Connected: ${c.id} (${c.name}, ${c.apiBase}).${balance ? ` Balance ${balance.text}.` : ''} Next: models_search connection=${c.id}, then profile_save.`;
      },
    },
    models_search: {
      description: 'Search the models of a connection, with context size, price (USD per 1M tokens in/out) and capabilities. Returns at most 25.',
      parameters: { type: 'object', properties: {
        connection: { type: 'string', description: 'Connection id (default: the one the roleplay profile uses).' },
        query: { type: 'string', description: 'Words that must appear in the id or name, e.g. "claude sonnet", "glm", "deepseek".' },
        reasoning: { type: 'boolean' }, vision: { type: 'boolean' }, tools: { type: 'boolean' },
        max_price: { type: 'number', description: 'Max output price per 1M tokens.' },
        min_context: { type: 'integer' },
        sort: { type: 'string', enum: ['name', 'price', 'context'] },
        refresh: { type: 'boolean', description: 'Fetch the list again instead of the cached one.' },
      } },
      run: async ({ connection, query = '', reasoning, vision, tools: tl, max_price: maxPrice, min_context: minContext, sort = 'name', refresh = false }) => {
        await conn.load();
        const id = connection || conn.resolve('roleplay').connection?.id;
        if (!id) return 'Error: no connection yet. Use connection_add first.';
        const all = await conn.models(id, { refresh });
        const out = conn.searchModels(all, { query, reasoning, vision, tools: tl, maxPrice, minContext, sort });
        return `${out.length} of ${all.length} models on ${id}${out.length > 25 ? ' (first 25)' : ''}:\n` + out.slice(0, 25).map((m) =>
          `- ${m.id}${m.name !== m.id ? ` "${m.name}"` : ''} · ${conn.fmtCtx(m.ctx) || '?'} ctx · ${conn.fmtPrice(m) || 'price unknown'}${m.reasoning ? ' · reasoning' : ''}${m.vision ? ' · images' : ''}${m.tools ? ' · tools' : ''}`).join('\n');
      },
    },
    profile_save: {
      description: 'Create (no id) or change (id) a profile: model + settings. Settings left out stay as they are; null or "" clears one (then the preset decides). Profile values win over the preset.',
      parameters: { type: 'object', properties: {
        id: { type: 'string', description: 'Existing profile id to change. Omit to create.' },
        name: { type: 'string' }, connection: { type: 'string' }, model: { type: 'string', description: 'Exact model id from models_search.' },
        temperature: { type: 'number' }, maxTokens: { type: 'integer', description: 'Max reply tokens.' },
        contextTokens: { type: 'integer' },
        reasoning: { type: 'string', description: 'none, low, medium or high' },
        hideReasoning: { type: 'boolean' }, webSearch: { type: 'boolean', description: 'NanoGPT/OpenRouter web search; costs extra.' },
        fallback: { type: 'string', description: 'Backup profile id, tried once when this one fails.' },
        note: { type: 'string' },
      } },
      run: async (args) => {
        await conn.load();
        if (args.id && !conn.profile(args.id)) return `Error: no profile "${args.id}". Omit id to create one.`;
        const p = await conn.saveProfile(args);
        ctx.ui?.S && (ctx.ui.S.settings.model = conn.resolve('roleplay', { charId: ctx.ui.S.charId, chatId: ctx.ui.S.chatId }).baseModel || '');
        return `Saved profile ${p.id}: ${JSON.stringify(p)}. Use profile_use to give it a job, and connection_test to check it.`;
      },
    },
    profile_use: {
      description: 'Choose which profile does a job (roleplay, builder, utility), or which one a character or a single chat uses for roleplay. profile null removes a character/chat choice.',
      parameters: { type: 'object', properties: {
        profile: { type: 'string' },
        job: { type: 'string', enum: Object.keys(conn.JOBS) },
        character: { type: 'string', description: 'Character id (folder in characters/). "current" = the open one.' },
        chat: { type: 'string', description: 'Chat id, with character. "current" = the open chat.' },
      } },
      run: async ({ profile: profileId = null, job, character, chat }) => {
        await conn.load();
        const S = ctx.ui?.S;
        const charId = character === 'current' ? S?.charId : character;
        const chatId = chat === 'current' ? S?.chatId : chat;
        await conn.assign({ job, charId: job ? undefined : charId, chatId: job ? undefined : chatId, profileId });
        return `Done. ${job ? `${job} → ${profileId}` : `${charId}${chatId ? '/' + chatId : ''} → ${profileId || 'default'}`}. Takes effect on the next reply.`;
      },
    },
    connection_test: {
      description: 'Test a profile end to end: key or server, then a one-word reply from its model (costs a few tokens). Gives plain-language errors with fixes.',
      parameters: { type: 'object', properties: { profile: { type: 'string', description: 'Profile id (default: the roleplay profile).' } } },
      run: async ({ profile: id }) => {
        await conn.load();
        const pid = id || conn.profileFor('roleplay')?.id;
        if (!pid) return 'Error: no profile yet.';
        return (await conn.test(pid)).map((s) => `${s.ok ? '✓' : '✗'} ${s.step}${s.detail ? ': ' + s.detail : ''}`).join('\n');
      },
    },

    // ---------- forks of the roleplay side ----------
    fork_list: {
      description: 'List forks of the roleplay side and which one is in use.',
      parameters: { type: 'object', properties: {} },
      run: async () => {
        const list = await forks.listForks();
        const cur = activeFork()?.name || 'main';
        return [`In use: ${cur === 'main' ? 'the original (main)' : cur}`,
          ...list.map((f) => `- ${f.name}: ${f.note || '(no note)'} · from ${f.from} · ${f.ownChats ? 'own chats' : 'shared chats'} · ${new Date(f.created).toISOString().slice(0, 16)}`)].join('\n') + (list.length ? '' : '\nNo forks yet.');
      },
    },
    fork_create: {
      description: 'Copy the roleplay side in use (app code, packs, theme, presets, regex, your skills and tools) into a new fork and switch to it at once: your next edits go into the fork and the original stays as it is. The app reloads when your turn ends. Use when the user asks for a fork or agrees to one.',
      parameters: { type: 'object', required: ['name'], properties: {
        name: { type: 'string', description: 'lowercase-with-dashes' },
        note: { type: 'string', description: 'What the fork is for.' },
        own_chat: { type: 'boolean', description: 'Give the fork its own copy of the open chat (otherwise chats are shared). Use when the change alters chat data.' },
      } },
      run: async ({ name, note = '', own_chat: own = false }) => {
        const S = ctx.ui?.S;
        const f = await forks.createFork({ name, note, ownChats: own, chats: own && S?.charId && S?.chatId ? [{ charId: S.charId, chatId: S.chatId }] : [] });
        await forks.switchTo(f.name, { now: true });
        ctx.requestReload?.();
        return `Created fork ${f.name} (${f.files} files${own ? `, ${f.chatFiles} chat files` : ''}) and switched to it. Your edits now go into the fork. The app reloads when your turn ends.`;
      },
    },
    fork_switch: {
      description: 'Switch to another fork, or to "main" (the original). Takes effect at once for your file tools; the app reloads when your turn ends.',
      parameters: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      run: async ({ name }) => {
        const f = await forks.switchTo(name, { now: true });
        ctx.requestReload?.();
        return `Now using ${f ? `fork ${f.name}` : 'the original'}. The app reloads when your turn ends.`;
      },
    },
    fork_diff: {
      description: 'What a fork changed compared with the original: changed, new and removed files; with path, the line difference of one file.',
      parameters: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, path: { type: 'string', description: 'A path like kernel/app.js or packs/x/main.js.' } } },
      run: async ({ name, path }) => {
        if (path) {
          const b = await forks.bothSides(name, guard(path));
          const { diffSummary } = await import('./builder.js');
          return `--- original / +++ ${name}: ${path}\n${diffSummary(b.main || '', b.fork || '')}`;
        }
        const d = await forks.diffFork(name);
        const sec = (t, l) => (l.length ? `${t} (${l.length}):\n${l.map((p) => `  ${p}`).join('\n')}` : '');
        return [sec('Changed', d.changed), sec('New', d.added), sec('Removed', d.removed)].filter(Boolean).join('\n') || 'No differences.';
      },
    },
    fork_merge: {
      description: 'Copy a fork\'s changes into the original, all of them or only the listed paths. Saves a restore point first and records every file, so it can be rolled back. Only when the user asks to keep the fork\'s changes.',
      parameters: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } } } },
      run: async ({ name, paths }) => {
        const r = await forks.mergeFork(name, { paths, source: 'builder' });
        return `Merged ${r.files} file${r.files === 1 ? '' : 's'} from ${name} into the original. Restore point: "${r.point.name}".${activeFork() ? ' You are still in a fork; fork_switch main to use the original.' : ' Call reload_ui to load them.'}`;
      },
    },
    fork_delete: {
      description: 'Delete a fork (not the one in use). Cannot be undone; only when the user asks.',
      parameters: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      run: async ({ name }) => { await forks.deleteFork(name); return `Deleted fork ${name}.`; },
    },

    // ---------- beyond the app ----------
    phone_info: {
      description: 'Status of phone access: Android version, workspace folder on disk, shared storage path, whether "All files access", Termux and its permission are available.',
      parameters: { type: 'object', properties: {} },
      run: async () => JSON.stringify(await device.info(), null, 1),
    },
    phone_list: {
      description: 'List a folder anywhere on the phone. Absolute paths (/storage/emulated/0/Download); relative paths and "~/" mean shared storage (/storage/emulated/0).',
      parameters: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
      run: async ({ path }) => {
        const files = await device.list(path);
        return files.length ? files.slice(0, 500).map((f) => f.dir ? `${f.name}/` : `${f.name}  (${f.size} bytes)`).join('\n') : '(empty)';
      },
    },
    phone_read: {
      description: 'Read a text file anywhere on the phone, in parts with offset/limit (lines).',
      parameters: { type: 'object', required: ['path'], properties: {
        path: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' },
      } },
      run: async ({ path, offset = 1, limit = 400 }) => {
        const t = await device.readFile(path);
        const lines = t.split('\n');
        const a = Math.max(1, offset), b = Math.min(lines.length, a + Math.max(1, limit) - 1);
        return (a > 1 || b < lines.length ? `[lines ${a}-${b} of ${lines.length}]\n` : '') + lines.slice(a - 1, b).join('\n');
      },
    },
    phone_write: {
      description: 'Create, replace or append to a text file anywhere on the phone. Recorded in the change history so it can be undone (files up to 2 MB).',
      parameters: { type: 'object', required: ['path', 'content'], properties: {
        path: { type: 'string' }, content: { type: 'string' }, append: { type: 'boolean' },
      } },
      run: async ({ path, content, append = false }) => {
        const st = await existing(path);
        const what = append ? 'append to' : st.exists ? 'replace' : 'create';
        if (!await askFile(path, `Builder wants to ${what} a file on your phone`, `${path}${st.exists ? ` (now ${st.size} bytes)` : ''}\n\n${preview(String(content ?? ''))}`)) return DENIED;
        const r = await history.writePhoneTracked(path, String(content ?? ''), { append, ...src });
        await logAction('phone_write', { path, chars: String(content ?? '').length, append });
        return `Wrote ${path}${r.seq ? ` (change #${r.seq})` : r.undoable ? ' (unchanged)' : ' (too large to keep an undo copy)'}.`;
      },
    },
    phone_delete: {
      description: 'Delete a file, or a folder with recursive: true, anywhere on the phone. Single text files can be undone; folders cannot.',
      parameters: { type: 'object', required: ['path'], properties: { path: { type: 'string' }, recursive: { type: 'boolean' } } },
      run: async ({ path, recursive = false }) => {
        const st = await existing(path);
        if (!st.exists) return `${path} does not exist.`;
        if (!await askFile(path, `Builder wants to delete ${st.dir ? 'a folder' : 'a file'} on your phone`, `${path}${st.dir ? (recursive ? '\nwith everything inside it (cannot be undone)' : '') : ` (${st.size} bytes)`}`)) return DENIED;
        const r = await history.removePhoneTracked(path, { recursive, ...src });
        await logAction('phone_delete', { path, recursive });
        if (!r.deleted) return `${path} does not exist.`;
        return `Deleted ${path}${r.seq ? ` (change #${r.seq}, can be undone)` : ' (no undo copy)'}.`;
      },
    },
    http_request: {
      description: 'HTTP request to any URL (no CORS limits inside the app). Returns status, headers and body (cut at 20k chars). save_to writes the response body to a phone path (absolute) or, prefixed with "workspace:", to a workspace file.',
      parameters: { type: 'object', required: ['url'], properties: {
        url: { type: 'string' }, method: { type: 'string', description: 'GET (default), POST, PUT, PATCH, DELETE, HEAD' },
        headers: { type: 'object', additionalProperties: { type: 'string' } }, body: { type: 'string' },
        save_to: { type: 'string' }, binary: { type: 'boolean', description: 'Treat the body as binary (for save_to of images, zips...).' },
      } },
      run: async ({ url, method = 'GET', headers = {}, body, save_to: saveTo, binary = false }) => {
        const r = await device.http({ url, method, headers, body, responseType: binary ? 'base64' : 'text' });
        if (method.toUpperCase() !== 'GET') await logAction('http', { method, url });
        let saved = '';
        if (saveTo) {
          if (saveTo.startsWith('workspace:')) {
            const p = guard(saveTo.slice(10));
            if (binary) await fs.writeBase64(p, r.body); else await history.writeTracked(p, r.body, src);
            ctx.onChange?.(p);
          } else {
            if (!await askFile(saveTo, 'Builder wants to download a file to your phone', `${url}\n→ ${saveTo} (${r.body.length} ${binary ? 'base64 ' : ''}chars)`)) return DENIED;
            await device.writeFile(saveTo, r.body, { encoding: binary ? 'base64' : 'utf8' });
            await logAction('download', { url, to: saveTo });
          }
          saved = `\nSaved body to ${saveTo}.`;
        }
        const hdr = Object.entries(r.headers || {}).slice(0, 20).map(([k, v]) => `${k}: ${v}`).join('\n');
        return `HTTP ${r.status}\n${hdr}${saved}\n\n${saveTo ? `(${r.body.length} chars)` : cut(r.body)}`;
      },
    },
    shell: {
      description: 'Run a command with the Android shell (/system/bin/sh, toybox tools) as the app\'s own user. Default folder: the app files dir (the workspace is its workspace/ subfolder). For Linux packages (git, python, curl...) use termux instead. The user may have to approve each command.',
      parameters: { type: 'object', required: ['command'], properties: {
        command: { type: 'string' }, cwd: { type: 'string' }, timeout_s: { type: 'integer', description: 'Default 60.' },
      } },
      run: async ({ command, cwd, timeout_s: t = 60 }) => {
        if (device.askCommands() && !await askOutside('Builder wants to run an Android shell command', `${cwd ? `in ${cwd}\n` : ''}${preview(String(command))}`)) return DENIED;
        await logAction('shell', { command, cwd });
        return shellResult(await device.exec(command, { cwd, timeoutMs: Math.min(600, Math.max(1, t)) * 1000 }));
      },
    },
    termux: {
      description: 'Run a bash script inside Termux (full Linux userland: pkg, git, python, node, curl...). Termux cannot read the app\'s private workspace; use files in shared storage (/storage/emulated/0/...) to exchange data. Needs Termux with allow-external-apps = true. The user may have to approve each command.',
      parameters: { type: 'object', required: ['command'], properties: {
        command: { type: 'string', description: 'Bash script.' }, cwd: { type: 'string', description: 'Default: Termux home.' },
        timeout_s: { type: 'integer', description: 'Default 120.' },
      } },
      run: async ({ command, cwd, timeout_s: t = 120 }) => {
        if (device.askCommands() && !await askOutside('Builder wants to run a Termux command', `${cwd ? `in ${cwd}\n` : ''}${preview(String(command))}`)) return DENIED;
        await logAction('termux', { command, cwd });
        return shellResult(await device.termux(command, { cwd, timeoutMs: Math.min(1800, Math.max(5, t)) * 1000, label: 'RP Harness builder' }));
      },
    },
    backup_workspace: {
      description: 'Back up the whole workspace with git (through Termux) to the backup folder in shared storage, and push if a git remote is set in Settings. secrets.json is never included.',
      parameters: { type: 'object', properties: { message: { type: 'string', description: 'Commit message.' } } },
      run: async ({ message }) => {
        const s = await store.loadSettings();
        if (!await askOutside('Builder wants to back up the workspace', `Copies the workspace to ${s.backupFolder || '/storage/emulated/0/RPHarness/workspace'} and commits it with git${s.backupRemote ? ', then pushes it' : ''}.`)) return DENIED;
        const r = await device.backupWorkspace({ folder: s.backupFolder || undefined, remote: s.backupRemote || '', message });
        await logAction('backup', { folder: r.folder });
        return `Mirrored to ${r.folder} (${r.copied} files copied).\n` + shellResult(r);
      },
    },
  };

  // Custom tools see the same device api, but changes to phone files still ask the user.
  const gate = (verb, fn, two = false) => async (path, ...rest) => {
    const paths = two ? [path, rest[0]] : [path];
    if (!await askFile(paths, `A builder tool wants to ${verb} on your phone`, paths.join(' → '))) throw new Error(DENIED);
    return fn(path, ...rest);
  };
  const gateCmd = (what, fn) => async (command, opts) => {
    if (device.askCommands() && !await askOutside(`A builder tool wants to run ${what}`, preview(String(command)))) throw new Error(DENIED);
    return fn(command, opts);
  };
  const gatedDevice = {
    ...device,
    writeFile: gate('write a file', device.writeFile),
    remove: gate('delete', device.remove),
    move: gate('move a file', device.move, true),
    mkdir: gate('create a folder', device.mkdir),
    copyTree: async (from, to, ex) => {
      if (!await askFile(to, 'A builder tool wants to copy a folder on your phone', `${from} → ${to}`)) throw new Error(DENIED);
      return device.copyTree(from, to, ex);
    },
    exec: gateCmd('an Android shell command', device.exec),
    termux: gateCmd('a Termux command', device.termux),
    backupWorkspace: async (o) => { if (!await askOutside('A builder tool wants to back up the workspace', o?.folder || 'default folder')) throw new Error(DENIED); return device.backupWorkspace(o); },
  };

  // ---------- custom tools the builder wrote: builder/tools/<name>.js ----------
  const custom = [];
  for (const e of await fs.list('builder/tools').catch(() => [])) {
    if (e.dir || !e.name.endsWith('.js')) continue;
    const name = e.name.slice(0, -3).replace(/[^a-zA-Z0-9_-]/g, '_');
    if (defs[name]) continue;
    try {
      const mod = await import(/* @vite-ignore */ (await workspaceUrl(`builder/tools/${e.name}`)) + `?t=${Date.now()}`);
      const t = mod.default;
      if (!t || typeof t.run !== 'function') throw new Error('default export needs a run(args, api) function');
      defs[name] = {
        description: String(t.description || name),
        parameters: t.parameters || { type: 'object', properties: {} },
        run: async (args) => {
          const out = await t.run(args, { fs, device: gatedDevice, history, workspaceUrl });
          return typeof out === 'string' ? out : JSON.stringify(out ?? null, null, 1);
        },
      };
      custom.push(name);
    } catch (err) {
      ctx.onToolError?.(e.name, err);
      custom.push(`${name} (failed to load: ${err.message})`);
    }
  }

  // ---------- tools added by packs (api.addBuilderTool) ----------
  for (const [name, t] of hooks.registry.builderTools) {
    if (defs[name]) continue;
    defs[name] = {
      description: `${t.description} (from ${t.owner})`,
      parameters: t.parameters,
      run: async (args) => {
        const out = await t.run(args, { fs, device: gatedDevice, history, ui: ctx.ui });
        return typeof out === 'string' ? out : JSON.stringify(out ?? null, null, 1);
      },
    };
    custom.push(`${name} (${t.owner})`);
  }

  return {
    custom,
    schemas: Object.entries(defs).map(([name, d]) => ({ type: 'function', function: { name, description: d.description, parameters: d.parameters } })),
    async run(name, argsJson) {
      const d = defs[name];
      if (!d) return `Error: unknown tool ${name}`;
      let args;
      try { args = typeof argsJson === 'string' ? JSON.parse(argsJson || '{}') : argsJson || {}; }
      catch { return `Error: arguments for ${name} are not valid JSON.`; }
      try { return await d.run(args); } catch (e) { return `Error: ${e.message}`; }
    },
  };
}
