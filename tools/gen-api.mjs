// Writes the builder's pack API reference from the code, so it never drifts:
//   www/default-workspace/builder/skills/writing-packs/api-reference.md
// Sources: "@section" / "@api" doc comments in www/kernel/api.js, and HOOKS in www/kernel/hooks.js.
// Run: npm run manifest   (a test checks the file is up to date)
import { readFileSync, writeFileSync } from 'node:fs';
import { HOOKS } from '../www/kernel/hooks.js';

const OUT = new URL('../www/default-workspace/builder/skills/writing-packs/api-reference.md', import.meta.url);

export function buildApiReference() {
  const src = readFileSync(new URL('../www/kernel/api.js', import.meta.url), 'utf8');
  const sections = [];
  for (const m of src.matchAll(/\/\*\*\s*@(section|api)\s+([\s\S]*?)\s*\*\//g)) {
    if (m[1] === 'section') sections.push({ title: m[2].trim(), items: [] });
    else sections.at(-1)?.items.push(m[2].replace(/\s+/g, ' ').trim());
  }
  const line = (t) => {
    const i = t.indexOf(': ');
    return i > 0 ? `- \`${t.slice(0, i)}\`: ${t.slice(i + 2)}` : `- ${t}`;
  };
  return [
    '# Pack API reference',
    '',
    'Generated from kernel/api.js and kernel/hooks.js. A pack\'s main.js gets this api: `export default async function (api) { ... }`.',
    '',
    '## Contents',
    ...sections.map((s) => `- ${s.title}`),
    '- Hooks',
    '',
    ...sections.flatMap((s) => [`## ${s.title}`, '', ...s.items.map(line), '']),
    '## Hooks',
    '',
    'Listen with `api.on(name, fn)`. emit: listeners are told. pipe: each listener may return a new value (undefined keeps it), and listeners run in priority order.',
    '',
    '| Hook | Kind | Arguments | When |',
    '| --- | --- | --- | --- |',
    ...Object.entries(HOOKS).map(([n, d]) => `| ${n} | ${d.kind} | \`${d.args.replace(/\|/g, '\\|')}\` | ${d.doc.replace(/\|/g, '\\|')} |`),
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  writeFileSync(OUT, buildApiReference());
  console.log('api reference written');
}
