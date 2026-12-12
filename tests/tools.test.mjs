import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createTools } from '../www/kernel/tools.js';
import { resolvePath, inFreeFolder } from '../www/kernel/device.js';

test('builder has the beyond-the-app tools', async () => {
  const t = await createTools();
  const names = t.schemas.map((s) => s.function.name);
  for (const n of ['phone_info', 'phone_list', 'phone_read', 'phone_write', 'phone_delete', 'http_request', 'shell', 'termux', 'backup_workspace'])
    assert.ok(names.includes(n), n);
});

test('phone tools explain they need the app outside Android', async () => {
  const t = await createTools();
  assert.match(await t.run('phone_list', '{"path":"/sdcard"}'), /needs the Android app/);
  const yes = await createTools({ confirm: async () => true });
  assert.match(await yes.run('shell', '{"command":"ls"}'), /needs the Android app/);
});

test('http_request works and reports status, headers and body', async () => {
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => { res.setHeader('x-test', 'yes'); res.end(`${req.method} ${b}`); });
  });
  await new Promise((r) => srv.listen(0, r));
  try {
    const t = await createTools();
    const out = await t.run('http_request', JSON.stringify({ url: `http://127.0.0.1:${srv.address().port}/`, method: 'POST', body: 'hi' }));
    assert.match(out, /^HTTP 200/);
    assert.match(out, /x-test: yes/);
    assert.match(out, /POST hi/);
    assert.match(await t.run('http_request', '{"url":"ftp://x"}'), /must start with http/);
  } finally { srv.close(); }
});

test('outside file changes need the user each time', async () => {
  const asked = [];
  let answer = false;
  const t = await createTools({ confirm: async (title, detail) => { asked.push(title + ' | ' + detail); return answer; } });
  assert.match(await t.run('phone_write', '{"path":"/sdcard/a.txt","content":"hi"}'), /denied/);
  answer = true;
  assert.match(await t.run('phone_write', '{"path":"/sdcard/a.txt","content":"hi"}'), /needs the Android app/);
  assert.equal(asked.length, 2);
  assert.match(asked[0], /create a file on your phone \| \/sdcard\/a.txt/);
  const none = await createTools();
  assert.match(await none.run('phone_write', '{"path":"/sdcard/a.txt","content":"hi"}'), /denied/);
});

test('free folder skips the prompt for files, never for commands', async () => {
  const asked = [];
  const t = await createTools({ confirm: async (title) => { asked.push(title); return false; } });
  assert.match(await t.run('phone_write', '{"path":"/storage/emulated/0/RPHarness/free/x.txt","content":"hi"}'), /needs the Android app/);
  assert.match(await t.run('phone_write', '{"path":"~/RPHarness/free/../secret.txt","content":"hi"}'), /denied/);
  assert.match(await t.run('shell', '{"command":"ls","cwd":"/storage/emulated/0/RPHarness/free"}'), /denied/);
  assert.match(await t.run('termux', '{"command":"ls"}'), /denied/);
  assert.equal(asked.length, 3);
});

test('paths resolve like the native side', () => {
  assert.equal(resolvePath('~/a/./b/../c'), '/storage/emulated/0/a/c');
  assert.equal(resolvePath('/sdcard/RPHarness/free'), '/storage/emulated/0/RPHarness/free');
  assert.equal(resolvePath('Download/x'), '/storage/emulated/0/Download/x');
  assert.ok(inFreeFolder('/sdcard/RPHarness/free/deep/f.txt'));
  assert.ok(!inFreeFolder('/storage/emulated/0/RPHarness/freedom/f.txt'));
});

test('command prompts can be turned off', async () => {
  const store = {};
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
  try {
    const { setAskCommands } = await import('../www/kernel/device.js');
    let asked = 0;
    const t = await createTools({ confirm: async () => { asked++; return false; } });
    setAskCommands(false);
    assert.match(await t.run('shell', '{"command":"ls"}'), /needs the Android app/);
    assert.match(await t.run('phone_write', '{"path":"/sdcard/Download/x","content":"x"}'), /denied/);
    assert.equal(asked, 1);
  } finally { delete globalThis.localStorage; }
});
