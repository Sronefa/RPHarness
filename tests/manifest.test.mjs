import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildManifest } from '../tools/gen-manifest.mjs';

test('kernel manifest is up to date (run: npm run manifest)', () => {
  const saved = JSON.parse(readFileSync(new URL('../www/kernel/manifest.json', import.meta.url)));
  assert.deepEqual(saved, buildManifest());
});
