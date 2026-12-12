// Writes www/kernel/manifest.json: the kernel's file list and a content hash used as
// its version. The app copies these files into the workspace so the builder can edit
// them, and uses the version to notice when a new APK ships a newer kernel.
// Run: npm run manifest   (a test checks it is up to date)
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const dir = new URL('../www/kernel/', import.meta.url);
export function buildManifest() {
  const files = readdirSync(dir).filter((f) => /\.(js|css)$/.test(f)).sort();
  const h = createHash('sha256');
  for (const f of files) h.update(f + '\0' + readFileSync(new URL(f, dir)) + '\0');
  return { version: h.digest('hex').slice(0, 12), files };
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  writeFileSync(new URL('manifest.json', dir), JSON.stringify(buildManifest(), null, 2) + '\n');
  console.log('kernel manifest written');
}
