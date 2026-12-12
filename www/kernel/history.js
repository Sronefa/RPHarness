// Change history for workspace files: every tracked write is recorded with the
// file's previous and new content, so any change can be reverted.
//
//   .history/index.json      { seq }
//   .history/<seq>.json      { seq, ts, path, before, after, source, note, revertOf?, revertedBy? }
//
// before/after are null when the file did not exist / was deleted.

import { fs, readJSON, writeJSON } from './fs.js';

const DIR = '.history';
const MAX_KEEP = 500;

async function nextSeq() {
  const idx = await readJSON(`${DIR}/index.json`, { seq: 0 });
  idx.seq += 1;
  await writeJSON(`${DIR}/index.json`, idx);
  return idx.seq;
}

export async function record(path, before, after, { source = 'builder', note = '', revertOf } = {}) {
  if (before === after) return null;
  const seq = await nextSeq();
  const change = { seq, ts: Date.now(), path, before, after, source, note, ...(revertOf ? { revertOf } : {}) };
  await writeJSON(`${DIR}/${seq}.json`, change);
  if (seq > MAX_KEEP) await fs.remove(`${DIR}/${seq - MAX_KEEP}.json`);
  return seq;
}

export async function writeTracked(path, text, opts) {
  const before = await fs.read(path);
  await fs.write(path, text);
  return record(path, before, text, opts);
}

export async function removeTracked(path, opts) {
  const before = await fs.read(path);
  if (before == null) return null;
  await fs.remove(path);
  return record(path, before, null, opts);
}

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
  const current = await fs.read(c.path);
  if (c.before == null) await fs.remove(c.path);
  else await fs.write(c.path, c.before);
  const newSeq = await record(c.path, current, c.before, { source, note: `revert #${seq}`, revertOf: seq });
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
