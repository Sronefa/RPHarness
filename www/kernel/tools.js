// The builder's tools. Each tool: OpenAI function schema + an async run(args) → string.
// File changes go through history.js, so every edit can be undone.

import { fs } from './fs.js';
import * as history from './history.js';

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

export function createTools(ctx = {}) {
  const src = { source: 'builder' };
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
  };

  return {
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
