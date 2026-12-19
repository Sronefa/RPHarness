// Builder skills: know-how the builder loads only when a task needs it, so its prompt stays small.
//
//   builder/skills/<name>/SKILL.md          built-in and user skills
//   packs/<id>/skills/<name>/SKILL.md       skills shipped by enabled packs
//
// SKILL.md starts with front matter:
//   ---
//   name: writing-packs
//   description: What it covers and when to use it (third person, one or two sentences).
//   ---
// Only name and description go into the builder's prompt. The body, and any other files in the
// skill's folder, are read on demand with the skill tool / read_file.

import { fs, readJSON } from './fs.js';

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function parseSkill(text) {
  const m = String(text || '').match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  if (!meta.name || !meta.description) return null;
  return { name: meta.name, description: meta.description, body: m[2].trim() };
}

async function scan(dir, source, out) {
  for (const e of await fs.list(dir)) {
    if (!e.dir) continue;
    const path = `${dir}/${e.name}/SKILL.md`;
    const s = parseSkill(await fs.read(path));
    if (!s || out.some((x) => x.name === s.name)) continue;
    out.push({ name: s.name, description: s.description, path, folder: `${dir}/${e.name}`, source, valid: NAME_RE.test(s.name) });
  }
}

/** All skills: the builder's own first, then those of enabled packs. */
export async function listSkills() {
  const out = [];
  await scan('builder/skills', 'builder', out);
  const state = await readJSON('packs/state.json', {});
  for (const e of await fs.list('packs')) {
    if (!e.dir) continue;
    const m = await readJSON(`packs/${e.name}/pack.json`);
    if (!m || (state[e.name]?.enabled ?? m.enabled !== false) === false) continue;
    await scan(`packs/${e.name}/skills`, `pack ${e.name}`, out);
  }
  return out;
}

/** The index that goes into the builder's prompt: one line per skill. */
export async function skillIndex() {
  const list = await listSkills();
  if (!list.length) return '';
  return list.map((s) => `- ${s.name}: ${s.description}`).join('\n');
}

async function filesIn(dir, base = dir, out = []) {
  for (const e of await fs.list(dir)) {
    const p = `${dir}/${e.name}`;
    if (e.dir) await filesIn(p, base, out); else if (!p.endsWith('/SKILL.md') || dir !== base) out.push(p);
  }
  return out;
}

/** The full text of one skill, plus the paths of its other files (read them only when needed). */
export async function loadSkill(name) {
  const list = await listSkills();
  const s = list.find((x) => x.name === name) || list.find((x) => x.name === String(name).trim().toLowerCase());
  if (!s) return `Error: no skill named "${name}". Skills: ${list.map((x) => x.name).join(', ') || 'none'}`;
  const parsed = parseSkill(await fs.read(s.path));
  const extra = (await filesIn(s.folder)).filter((p) => p !== s.path);
  return [
    `# Skill: ${s.name} (${s.path})`,
    parsed.body,
    extra.length ? `\n---\nFiles in this skill (read with read_file when the steps above point to them):\n${extra.map((p) => `- ${p}`).join('\n')}` : '',
  ].join('\n');
}
