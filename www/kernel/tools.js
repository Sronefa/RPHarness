// The builder's tools. Each tool: OpenAI function schema + an async run(args) → string.
// File changes go through history.js, so every edit can be undone.

import { fs, workspaceUrl } from './fs.js';
import * as history from './history.js';
import * as device from './device.js';
import * as store from './store.js';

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
        return seq ? `Wrote ${path} (${String(content).length} chars, change #${seq}).` : `${path} unchanged.`;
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
        return `Edited ${path} (change #${seq}).`;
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
