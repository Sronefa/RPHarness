// Forks of the roleplay side: create, list, compare, merge back, delete.
// fs.js does the redirection; this module works on real paths (fs.raw).
//
//   forks/<name>/fork.json   { name, note, created, from, ownChats }
//   forks/<name>/kernel/ packs/ ui/ presets/ regex/ builder/skills/ builder/tools/ builder/system.md
//   forks/<name>/chats/      only when the fork has its own chats

import { fs, FORK_ROOTS, activeFork, chooseFork, chosenFork, resolve, useFork } from './fs.js';
import * as history from './history.js';

const raw = fs.raw;
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TEXT_EXT = /\.(js|mjs|css|json|jsonl|md|txt|html|svg|csv|ya?ml)$/i;
const base = (name) => `forks/${name}`;

async function walk(dir, out = []) {
  for (const e of await raw.list(dir)) {
    const p = `${dir}/${e.name}`;
    if (e.dir) await walk(p, out); else out.push(p);
  }
  return out;
}

/** Real paths of every file under the forked roots of a side (null = original), as logical → real. */
async function sideFiles(name, { chats = false } = {}) {
  const f = name ? { name, ownChats: chats } : null;
  const roots = chats ? [...FORK_ROOTS, 'chats'] : FORK_ROOTS;
  const map = new Map();
  for (const r of roots) {
    const real = resolve(r, f);
    if ((await raw.read(real)) != null) { map.set(r, real); continue; } // a single file root
    for (const p of await walk(real)) map.set(r + p.slice(real.length), p);
  }
  return map;
}

async function copyFile(from, to) {
  if (TEXT_EXT.test(from)) {
    const t = await raw.read(from);
    if (t != null) { await raw.write(to, t); return; }
  }
  const b = await raw.readBase64(from);
  if (b != null) await raw.writeBase64(to, b);
  else { const t = await raw.read(from); if (t != null) await raw.write(to, t); }
}

export async function listForks() {
  const out = [];
  for (const e of await raw.list('forks')) {
    if (!e.dir) continue;
    let meta = null;
    try { meta = JSON.parse((await raw.read(`${base(e.name)}/fork.json`)) || 'null'); } catch {}
    if (meta) out.push({ ...meta, name: e.name });
  }
  return out.sort((a, b) => (b.created || 0) - (a.created || 0));
}

export const getFork = async (name) => (await listForks()).find((f) => f.name === name) || null;

/**
 * Copies the side in use now (the original or the active fork) into forks/<name>/.
 * ownChats copies the given chats ([{ charId, chatId }]) so the fork's chats are separate.
 */
export async function createFork({ name, note = '', ownChats = false, chats = [] }) {
  name = String(name || '').trim().toLowerCase();
  if (!NAME_RE.test(name)) throw new Error('fork names use lowercase letters, digits and dashes (max 32)');
  if (await getFork(name)) throw new Error(`a fork named ${name} already exists`);
  const from = activeFork();
  const files = await sideFiles(from?.name || null, { chats: false });
  for (const [logical, real] of files) await copyFile(real, `${base(name)}/${logical}`);
  let copiedChats = 0;
  if (ownChats) {
    for (const { charId, chatId } of chats) {
      const dir = resolve(`chats/${charId}`, from);
      for (const e of await raw.list(dir)) {
        if (e.dir || !e.name.startsWith(chatId + '.')) continue; // the chat, its variables and pack data
        await copyFile(`${dir}/${e.name}`, `${base(name)}/chats/${charId}/${e.name}`);
        copiedChats++;
      }
    }
  }
  const meta = { name, note: String(note).slice(0, 300), created: Date.now(), from: from?.name || 'main', ownChats: !!ownChats };
  await raw.write(`${base(name)}/fork.json`, JSON.stringify(meta, null, 2));
  return { ...meta, files: files.size, chatFiles: copiedChats };
}

/**
 * Chooses the side for the next start: a fork name, or "main"/null for the original. With now,
 * this session's file reads and writes move to that side at once (the app reloads after).
 */
export async function switchTo(name, { now = false } = {}) {
  let f = null;
  if (name && name !== 'main') {
    f = await getFork(name);
    if (!f) throw new Error(`no fork named ${name}`);
  }
  if (now) useFork(f); else chooseFork(f);
  return f;
}

async function same(x, y) {
  if (TEXT_EXT.test(x)) {
    const [t1, t2] = [await raw.read(x), await raw.read(y)];
    if (t1 != null || t2 != null) return t1 === t2;
  }
  return (await raw.readBase64(x)) === (await raw.readBase64(y));
}

/** How a fork differs from the original: { changed, added, removed } lists of logical paths. */
export async function diffFork(name) {
  const f = await getFork(name);
  if (!f) throw new Error(`no fork named ${name}`);
  const a = await sideFiles(null);
  const b = await sideFiles(name);
  const changed = [], added = [], removed = [];
  for (const [p, real] of b) {
    if (!a.has(p)) added.push(p);
    else if (!(await same(real, a.get(p)))) changed.push(p);
  }
  for (const p of a.keys()) if (!b.has(p)) removed.push(p);
  return { changed: changed.sort(), added: added.sort(), removed: removed.sort() };
}

/** Text of one file on both sides, for a diff. */
export async function bothSides(name, path) {
  return { main: await raw.read(resolve(path, null)), fork: await raw.read(resolve(path, { name, ownChats: false })) };
}

/**
 * Copies a fork's changes into the original (all of them, or only `paths`). Every file change is
 * recorded in the change history, so a merge can be undone. Chats are never merged.
 */
export async function mergeFork(name, { paths, source = 'user' } = {}) {
  const d = await diffFork(name);
  const want = paths?.length ? new Set(paths) : null;
  const pick = (list) => list.filter((p) => !want || want.has(p));
  const point = await history.addPoint(`before merging fork ${name}`, source);
  const opts = { source, note: `merge fork ${name}` };
  let n = 0;
  for (const p of [...pick(d.changed), ...pick(d.added)]) {
    const from = resolve(p, { name }), to = resolve(p, null);
    const t = TEXT_EXT.test(p) ? await raw.read(from) : null;
    if (t != null) await history.writeTrackedRaw(to, t, opts); else await copyFile(from, to);
    n++;
  }
  for (const p of pick(d.removed)) { if ((await history.removeTrackedRaw(resolve(p, null), opts)) == null) await raw.remove(resolve(p, null)); n++; }
  return { files: n, point };
}

export async function deleteFork(name) {
  if (activeFork()?.name === name || chosenFork()?.name === name) throw new Error('switch to another side before deleting this fork');
  if (!(await getFork(name))) throw new Error(`no fork named ${name}`);
  await raw.remove(base(name));
}

/** Size of a fork in characters (rough storage use). */
export async function forkSize(name) {
  let n = 0;
  for (const p of await walk(base(name))) n += ((await raw.read(p)) ?? (await raw.readBase64(p)) ?? '').length;
  return n;
}
