// Writes two manifests:
//  - www/kernel/manifest.json: the kernel's file list and a content hash used as its version.
//    The app copies these files into the workspace so the builder can edit them, and uses the
//    version to notice when a new APK ships a newer kernel.
//  - www/default-workspace/manifest.json: files every workspace starts with (theme, builder
//    prompt and skills, bundled packs) with a hash each, so unedited copies update themselves.
// Run: npm run manifest   (a test checks both are up to date)
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';

const dir = new URL('../www/kernel/', import.meta.url);
const defaultsDir = new URL('../www/default-workspace/', import.meta.url);

export function buildManifest() {
  const files = readdirSync(dir).filter((f) => /\.(js|css)$/.test(f)).sort();
  const h = createHash('sha256');
  for (const f of files) h.update(f + '\0' + readFileSync(new URL(f, dir)) + '\0');
  return { version: h.digest('hex').slice(0, 12), files };
}

// Same FNV-1a as boot.js and store.js (over UTF-16 code units).
export const fnv = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193); } return (x >>> 0).toString(16); };

// Hashes of default files shipped by earlier versions, before this manifest existed. A workspace
// file with one of these hashes was never edited, so it can be updated.
const LEGACY = {
  'builder/system.md': ['ded31ee1', '6f9e186f'],
  'ui/extensions/README.md': ['a60104ad'],
};

function walk(base, rel = '', out = []) {
  for (const name of readdirSync(new URL(rel, base)).sort()) {
    const p = rel + name;
    if (statSync(new URL(p, base)).isDirectory()) walk(base, p + '/', out);
    else if (p !== 'manifest.json') out.push(p);
  }
  return out;
}

export function buildDefaults() {
  const files = {};
  const h = createHash('sha256');
  for (const p of walk(defaultsDir)) {
    const text = readFileSync(new URL(p, defaultsDir), 'utf8');
    files[p] = { hash: fnv(text), ...(LEGACY[p] ? { legacy: LEGACY[p] } : {}) };
    h.update(p + '\0' + text + '\0');
  }
  return { version: h.digest('hex').slice(0, 12), files };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  writeFileSync(new URL('manifest.json', dir), JSON.stringify(buildManifest(), null, 2) + '\n');
  writeFileSync(new URL('manifest.json', defaultsDir), JSON.stringify(buildDefaults(), null, 2) + '\n');
  console.log('kernel and default-workspace manifests written');
}
