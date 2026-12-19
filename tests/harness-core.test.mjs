import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import * as hooks from '../www/kernel/hooks.js';
import { parseSkill } from '../www/kernel/skills.js';
import { zipUrl } from '../www/kernel/packs.js';
import { buildApiReference } from '../tools/gen-api.mjs';
import { buildDefaults } from '../tools/gen-manifest.mjs';

test('hooks: emit, pipe, priority, owners and errors', async () => {
  const errors = [];
  hooks.setErrorHandler((where, e) => errors.push(`${where}: ${e.message}`));
  const seen = [];
  const off = hooks.on('chatOpen', (x) => seen.push(`b${x}`), { owner: 'pack b', priority: 5 });
  hooks.on('chatOpen', (x) => seen.push(`a${x}`), { owner: 'pack a' });
  hooks.on('chatOpen', () => { throw new Error('boom'); }, { owner: 'pack c' });
  hooks.emit('chatOpen', 1);
  assert.deepEqual(seen, ['a1', 'b1']);
  assert.deepEqual(errors, ['pack c: hook "chatOpen": boom']);
  off();
  hooks.emit('chatOpen', 2);
  assert.deepEqual(seen, ['a1', 'b1', 'a2']);

  hooks.on('userInput', (t) => t + '!', { owner: 'x' });
  hooks.on('userInput', () => undefined, { owner: 'y' });
  hooks.on('userInput', async (t) => t.toUpperCase(), { owner: 'z' });
  assert.equal(await hooks.pipe('userInput', 'hi'), 'HI!');
  hooks.on('messageHtml', (html, m) => `${html}<i>${m.n}</i>`, { owner: 'x' });
  assert.equal(hooks.pipeSync('messageHtml', '<p>a</p>', { n: 3 }), '<p>a</p><i>3</i>');
  assert.ok(hooks.describe().some((l) => l.startsWith('hook userInput: x, y, z')));
});

test('skills: front matter is parsed, bad files are ignored', () => {
  const s = parseSkill('---\nname: writing-packs\ndescription: "Creates packs. Use when..."\n---\n# Body\ntext');
  assert.deepEqual(s, { name: 'writing-packs', description: 'Creates packs. Use when...', body: '# Body\ntext' });
  assert.equal(parseSkill('# no front matter'), null);
  assert.equal(parseSkill('---\nname: x\n---\nbody'), null);
});

test('bundled skills follow the rules (name, description, size, links)', () => {
  const dir = new URL('../www/default-workspace/builder/skills/', import.meta.url);
  const names = readdirSync(dir);
  assert.ok(names.length >= 6);
  for (const n of names) {
    const text = readFileSync(new URL(`${n}/SKILL.md`, dir), 'utf8');
    const s = parseSkill(text);
    assert.ok(s, `${n}: front matter`);
    assert.equal(s.name, n, `${n}: name matches the folder`);
    assert.match(s.name, /^[a-z0-9-]{1,64}$/);
    assert.ok(s.description.length <= 1024 && /\bUse\b/.test(s.description), `${n}: description says when to use it`);
    assert.ok(s.body.split('\n').length < 150, `${n}: SKILL.md under 150 lines`);
    for (const [, link] of s.body.matchAll(/\]\(([\w./-]+\.md)\)/g)) {
      assert.ok(existsSync(new URL(`${n}/${link}`, dir)), `${n}: link ${link} exists`);
    }
  }
});

test('builder prompt stays small; detail lives in skills', () => {
  const sys = readFileSync(new URL('../www/default-workspace/builder/system.md', import.meta.url), 'utf8');
  assert.ok(sys.length < 3500, `system.md is ${sys.length} chars`);
});

test('bundled packs have valid manifests', () => {
  const dir = new URL('../www/default-workspace/packs/', import.meta.url);
  for (const id of readdirSync(dir)) {
    const m = JSON.parse(readFileSync(new URL(`${id}/pack.json`, dir), 'utf8'));
    assert.equal(m.id, id);
    assert.ok(m.name && m.description && m.version);
    assert.ok(existsSync(new URL(`${id}/${m.main || 'main.js'}`, dir)));
    for (const [k, d] of Object.entries(m.settings || {})) assert.ok(['boolean', 'number', 'string', 'text', 'select'].includes(d.type), `${id}.${k}`);
  }
});

test('GitHub repo URLs install from their zip', () => {
  assert.equal(zipUrl('https://github.com/a/b'), 'https://codeload.github.com/a/b/zip/HEAD');
  assert.equal(zipUrl('https://github.com/a/b.git'), 'https://codeload.github.com/a/b/zip/HEAD');
  assert.equal(zipUrl('https://github.com/a/b/tree/dev'), 'https://codeload.github.com/a/b/zip/refs/heads/dev');
  assert.equal(zipUrl(' https://x.org/p.zip '), 'https://x.org/p.zip');
});

test('generated files are up to date (run: npm run manifest)', () => {
  const ref = readFileSync(new URL('../www/default-workspace/builder/skills/writing-packs/api-reference.md', import.meta.url), 'utf8');
  assert.equal(ref, buildApiReference());
  const saved = JSON.parse(readFileSync(new URL('../www/default-workspace/manifest.json', import.meta.url)));
  assert.deepEqual(saved, buildDefaults());
  for (const h of Object.keys(hooks.HOOKS)) assert.ok(ref.includes(`| ${h} |`), h);
});

test('every hook the kernel fires is documented', () => {
  const src = readdirSync(new URL('../www/kernel/', import.meta.url)).filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(new URL(`../www/kernel/${f}`, import.meta.url), 'utf8')).join('\n');
  const fired = new Set([...src.matchAll(/hooks\.(?:emit|emitAsync|pipe|pipeSync|count)\('(\w+)'/g)].map((m) => m[1]));
  for (const h of fired) assert.ok(hooks.HOOKS[h], `hook ${h} is fired but not in HOOKS`);
  for (const h of Object.keys(hooks.HOOKS)) assert.ok(fired.has(h), `hook ${h} is documented but never fired`);
});

test('forks: roleplay-side paths are redirected, shared data is not', async () => {
  const { resolve, FORK_ROOTS } = await import('../www/kernel/fs.js');
  const f = { name: 'vn' };
  assert.equal(resolve('kernel/app.js', f), 'forks/vn/kernel/app.js');
  assert.equal(resolve('/packs/dice/main.js', f), 'forks/vn/packs/dice/main.js');
  assert.equal(resolve('builder/system.md', f), 'forks/vn/builder/system.md');
  assert.equal(resolve('builder/skills', f), 'forks/vn/builder/skills');
  assert.equal(resolve('builder/chat.jsonl', f), 'builder/chat.jsonl');
  assert.equal(resolve('characters/mira/card.json', f), 'characters/mira/card.json');
  assert.equal(resolve('kernelx/a.js', f), 'kernelx/a.js');
  assert.equal(resolve('chats/mira/1.jsonl', f), 'chats/mira/1.jsonl');
  assert.equal(resolve('chats/mira/1.jsonl', { name: 'vn', ownChats: true }), 'forks/vn/chats/mira/1.jsonl');
  assert.equal(resolve('kernel/app.js', null), 'kernel/app.js');
  assert.equal(resolve('', f), '');
  assert.ok(!FORK_ROOTS.includes('characters') && !FORK_ROOTS.includes('worlds'));
});
