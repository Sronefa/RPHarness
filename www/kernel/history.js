// Change history for workspace files: every tracked write is recorded with the
// file's previous and new content, so any change can be reverted.
//
//   .history/index.json      { seq }
//   .history/<seq>.json      { seq, ts, path, before, after, source, note, revertOf?, revertedBy? }
//
// before/after are null when the file did not exist / was deleted.
// Changes to files outside the workspace (on the phone) carry target: 'phone' and an
// absolute path; they are reverted through device.js.

import { fs, readJSON, writeJSON } from './fs.js';
import * as device from './device.js';

const PHONE_UNDO_MAX = 2 * 1024 * 1024; // bigger phone files are changed without an undo copy

const DIR = '.history';
const MAX_KEEP = 500;

async function nextSeq() {
  const idx = await readJSON(`${DIR}/index.json`, { seq: 0 });
  idx.seq += 1;
  await writeJSON(`${DIR}/index.json`, idx);
  return idx.seq;
}

export async function record(path, before, after, { source = 'builder', note = '', revertOf, target } = {}) {
  if (before === after) return null;
  const seq = await nextSeq();
  const change = { seq, ts: Date.now(), path, before, after, source, note, ...(revertOf ? { revertOf } : {}), ...(target ? { target } : {}) };
  await writeJSON(`${DIR}/${seq}.json`, change);
  if (seq > MAX_KEEP) await fs.remove(`${DIR}/${seq - MAX_KEEP}.json`);
  return seq;
}

// Changes are recorded under the file's real path: inside an active fork, "kernel/app.js" is
// recorded as "forks/<name>/kernel/app.js", so a revert always hits the copy that was changed.
export const writeTracked = (path, text, opts) => writeTrackedRaw(fs.resolve(path), text, opts);
export const removeTracked = (path, opts) => removeTrackedRaw(fs.resolve(path), opts);

/** Like writeTracked, for a real path (no fork redirection). */
export async function writeTrackedRaw(path, text, opts) {
  const before = await fs.raw.read(path);
  await fs.raw.write(path, text);
  return record(path, before, text, opts);
}
export async function removeTrackedRaw(path, opts) {
  const before = await fs.raw.read(path);
  if (before == null) return null;
  await fs.raw.remove(path);
  return record(path, before, null, opts);
}

// ---------- files on the phone ----------
async function phoneBefore(path) {
  const st = await device.stat(path);
  if (!st.exists) return { before: null, ok: true };
  if (st.dir) throw new Error(`${path} is a folder`);
  if (st.size > PHONE_UNDO_MAX) return { before: undefined, ok: false };
  return { before: await device.readFile(path), ok: true };
}

/** Writes a text file on the phone and records it so it can be undone. */
export async function writePhoneTracked(path, text, { append = false, ...opts } = {}) {
  const { before, ok } = await phoneBefore(path);
  await device.writeFile(path, text, { append });
  if (!ok) return { seq: null, undoable: false };
  const after = append ? (before ?? '') + text : text;
  return { seq: await record(path, before, after, { ...opts, target: 'phone' }), undoable: true };
}

/** Deletes a file (or, with recursive, a folder) on the phone; single text files are recorded. */
export async function removePhoneTracked(path, { recursive = false, ...opts } = {}) {
  const st = await device.stat(path);
  if (!st.exists) return { deleted: false };
  if (st.dir) { await device.remove(path, { recursive }); return { deleted: true, undoable: false }; }
  const { before, ok } = await phoneBefore(path);
  await device.remove(path);
  if (!ok) return { deleted: true, undoable: false };
  return { deleted: true, undoable: true, seq: await record(path, before, null, { ...opts, target: 'phone' }) };
}

const readAt = (c) => (c.target === 'phone' ? device.readText(c.path) : fs.raw.read(c.path));
const writeAt = (c, text) => (c.target === 'phone' ? device.writeFile(c.path, text) : fs.raw.write(c.path, text));
const removeAt = (c) => (c.target === 'phone' ? device.remove(c.path) : fs.raw.remove(c.path));

export async function listChanges(limit = 100) {
  const { seq } = await readJSON(`${DIR}/index.json`, { seq: 0 });
  const out = [];
  for (let s = seq; s > 0 && out.length < limit; s--) {
    const c = await readJSON(`${DIR}/${s}.json`);
    if (c) out.push(c);
    else if (seq - s > MAX_KEEP) break;
  }
  return out;
}

export const getChange = (seq) => readJSON(`${DIR}/${seq}.json`);

/** Restores the file to its state before change `seq`. */
export async function revert(seq, source = 'user') {
  const c = await getChange(seq);
  if (!c) throw new Error(`No change #${seq}`);
  if (c.before === undefined) throw new Error(`Change #${seq} has no undo copy (file too large)`);
  const current = await readAt(c);
  if (c.before == null) await removeAt(c);
  else await writeAt(c, c.before);
  const newSeq = await record(c.path, current, c.before, { source, note: `revert #${seq}`, revertOf: seq, target: c.target });
  c.revertedBy = newSeq;
  await writeJSON(`${DIR}/${seq}.json`, c);
  return { change: c, seq: newSeq };
}

/** Reverts the most recent change from `source` that is not a revert and not yet reverted. */
export async function undoLast(source = 'builder') {
  for (const c of await listChanges(MAX_KEEP)) {
    if (c.revertOf || c.revertedBy) continue;
    if (source && c.source !== source) continue;
    return revert(c.seq, source);
  }
  return null;
}

// ---------- restore points ----------
// A restore point remembers the change number at a moment ("before the group chat experiment").
// Rolling back reverts every change made after it, newest first.
const POINTS = `${DIR}/points.json`;

export const currentSeq = async () => (await readJSON(`${DIR}/index.json`, { seq: 0 })).seq;
export const listPoints = () => readJSON(POINTS, []);

export async function addPoint(name, source = 'builder') {
  const points = await listPoints();
  const p = { name: String(name || 'restore point').slice(0, 80), seq: await currentSeq(), ts: Date.now(), source };
  points.push(p);
  await writeJSON(POINTS, points.slice(-50));
  return p;
}

/** Reverts every change after `seq` that is still in effect. Returns { reverted, failed }. */
export async function rollbackTo(seq, source = 'user') {
  const changes = (await listChanges(MAX_KEEP)).filter((c) => c.seq > seq && !c.revertOf && !c.revertedBy);
  let reverted = 0;
  const failed = [];
  for (const c of changes) { // newest first
    try { await revert(c.seq, source); reverted++; } catch (e) { failed.push(`#${c.seq} ${c.path}: ${e.message}`); }
  }
  return { reverted, failed };
}
