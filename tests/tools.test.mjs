import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createTools } from '../www/kernel/tools.js';

test('builder has the beyond-the-app tools', async () => {
  const t = await createTools();
  const names = t.schemas.map((s) => s.function.name);
  for (const n of ['phone_info', 'phone_list', 'phone_read', 'phone_write', 'phone_delete', 'http_request', 'shell', 'termux', 'backup_workspace'])
    assert.ok(names.includes(n), n);
});

test('phone tools explain they need the app outside Android', async () => {
  const t = await createTools();
  assert.match(await t.run('phone_list', '{"path":"/sdcard"}'), /needs the Android app/);
  assert.match(await t.run('shell', '{"command":"ls"}'), /needs the Android app/);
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
