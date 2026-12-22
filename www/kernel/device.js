// Beyond the app: files anywhere on the phone, HTTP to any site, the Android
// shell and Termux. No sandbox on purpose: Android's permissions are the limits.
// On a desktop browser only http() works; the rest explain that they need the app.

const Cap = globalThis.Capacitor;
export const isNative = !!Cap?.isNativePlatform?.();

let plugin;
function H() {
  if (!isNative) throw new Error('This needs the Android app (it is not available in a desktop browser).');
  plugin ||= Cap.registerPlugin ? Cap.registerPlugin('Harness') : Cap.Plugins.Harness;
  return plugin;
}

export const info = async () => (isNative ? H().info() : { sdk: 0, browser: true, allFilesAccess: false, termuxInstalled: false, termuxPermission: false });
export const requestAllFilesAccess = () => H().requestAllFilesAccess();
export const requestTermuxPermission = () => H().requestTermuxPermission();
export const openAppSettings = (pkg) => H().openAppSettings(pkg ? { package: pkg } : {});
export const openTermux = () => H().openTermux();

// ---------- replies with the screen off ----------
// A small foreground service keeps the app running while a reply streams, and a notification says
// when it is ready if the app is in the background. Failures here never disturb a reply.
export const beginWork = (text) => { if (isNative) H().beginWork({ text }).catch((e) => console.warn('beginWork', e)); };
export const endWork = ({ title, text } = {}) => { if (isNative) H().endWork({ title, text, notify: document.hidden }).catch((e) => console.warn('endWork', e)); };

// ---------- the phone's own voices ----------
/** Speaks with the system's text-to-speech and resolves when it has finished (or was stopped). */
export async function speak(text, { voice, rate = 1, language } = {}) {
  if (isNative) { await H().ttsSpeak({ text, voice: voice || '', rate, language: language || '' }); return; }
  const syn = globalThis.speechSynthesis;
  if (!syn) throw new Error('This browser has no voices.');
  await new Promise((ok, no) => {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = rate;
    u.voice = syn.getVoices().find((v) => v.name === voice) || null;
    if (language) u.lang = language;
    u.onend = ok;
    u.onerror = (e) => (/cancel|interrupt/.test(e.error) ? ok() : no(new Error(`The system voice failed (${e.error})`)));
    syn.speak(u);
  });
}
export const stopSpeaking = async () => { if (isNative) await H().ttsStop(); else globalThis.speechSynthesis?.cancel(); };
/** [{ name, language }] */
export async function systemVoices() {
  if (isNative) return (await H().ttsVoices()).voices || [];
  return (globalThis.speechSynthesis?.getVoices() || []).map((v) => ({ name: v.name, language: v.lang }));
}

// ---------- the free folder ----------
// File changes inside it need no approval. Kept in localStorage, outside the workspace,
// so the builder's file tools cannot move it.
export const SHARED = '/storage/emulated/0';
export const FREE_DEFAULT = `${SHARED}/RPHarness/free`;
const FREE_KEY = 'rph.freeFolder';

/** Same rules as the native side: "~/x" and relative paths are in shared storage. Removes "." and "..". */
export function resolvePath(p) {
  let s = String(p ?? '').trim();
  if (s.startsWith('file://')) s = decodeURIComponent(s.slice(7));
  if (s.startsWith('~/')) s = SHARED + s.slice(1);
  else if (!s.startsWith('/')) s = `${SHARED}/${s}`;
  s = s.replace(/^\/sdcard(?=\/|$)/, SHARED).replace(/^\/storage\/self\/primary(?=\/|$)/, SHARED);
  const out = [];
  for (const part of s.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop(); else out.push(part);
  }
  return '/' + out.join('/');
}

export function freeFolder() {
  const v = globalThis.localStorage?.getItem(FREE_KEY);
  return v === '' ? '' : resolvePath(v || FREE_DEFAULT);
}
export function setFreeFolder(path) {
  globalThis.localStorage?.setItem(FREE_KEY, path ? resolvePath(path) : '');
}
// Whether shell and Termux commands ask first (default yes).
export const askCommands = () => globalThis.localStorage?.getItem('rph.askCommands') !== 'off';
export const setAskCommands = (on) => globalThis.localStorage?.setItem('rph.askCommands', on ? 'on' : 'off');

/** True when path is the free folder or inside it. */
export function inFreeFolder(path) {
  const f = freeFolder();
  if (!f || f === '/') return false;
  const r = resolvePath(path);
  return r === f || r.startsWith(f + '/');
}

// ---------- files (absolute paths; "~/x" and relative paths mean shared storage, /storage/emulated/0) ----------
export const readFile = async (path, { encoding = 'utf8', maxBytes } = {}) => (await H().readFile({ path, encoding, maxBytes })).data;
export const writeFile = (path, data, { encoding = 'utf8', append = false } = {}) => H().writeFile({ path, data, encoding, append });
export const stat = (path) => H().stat({ path });
export const list = async (path) => (await H().list({ path })).files;
export const mkdir = (path) => H().mkdir({ path });
export const remove = (path, { recursive = false } = {}) => H().delete({ path, recursive });
export const move = (path, to) => H().move({ path, to });
export const copyTree = (path, to, exclude = []) => H().copyTree({ path, to, exclude });
/** Saves base64 data into Download/RPHarness (no permission needed on Android 10+). */
export const saveToDownloads = (name, data, mime) => H().saveToDownloads({ name, data, mime });

/** Reads a text file, or null if it does not exist. */
export async function readText(path) {
  try {
    const s = await stat(path);
    if (!s.exists || s.dir) return null;
    return await readFile(path);
  } catch { return null; }
}

// ---------- shell ----------
/** Runs a command with /system/bin/sh as the app's own Android user. */
export const exec = (command, { cwd, env, stdin, timeoutMs = 60000 } = {}) => H().exec({ command, cwd, env, stdin, timeoutMs });

/** Runs a bash script inside Termux (needs Termux, the permission, and allow-external-apps = true). */
export const termux = (command, { cwd, background = true, timeoutMs = 120000, label } = {}) =>
  H().termux({ command, cwd, background, timeoutMs, label });

// ---------- HTTP ----------
const nativeHttp = () => isNative && Cap.Plugins?.CapacitorHttp;

/**
 * HTTP request to any URL. Inside the app it goes through the native stack, so CORS
 * does not apply. Returns {status, headers, body} with body as text (or base64 when
 * responseType is 'base64').
 */
export async function http({ url, method = 'GET', headers = {}, body, responseType = 'text', timeoutMs = 60000 }) {
  if (!/^https?:\/\//i.test(url || '')) throw new Error('url must start with http:// or https://');
  const m = method.toUpperCase();
  if (nativeHttp()) {
    const r = await nativeHttp().request({
      url, method: m, headers, data: body,
      responseType: responseType === 'base64' ? 'blob' : 'text',
      connectTimeout: timeoutMs, readTimeout: timeoutMs,
    });
    const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
    return { status: r.status, headers: r.headers || {}, body: text };
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: m, headers, body: m === 'GET' || m === 'HEAD' ? undefined : body, signal: ctl.signal });
    const hdr = {};
    r.headers.forEach((v, k) => { hdr[k] = v; });
    let out;
    if (responseType === 'base64') {
      const b = new Uint8Array(await r.arrayBuffer());
      let s = '';
      for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
      out = btoa(s);
    } else out = await r.text();
    return { status: r.status, headers: hdr, body: out };
  } finally { clearTimeout(t); }
}

// ---------- git backup through Termux ----------
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Mirrors the workspace to a shared-storage folder (only changed files, deleted ones
 * pruned, secrets.json never copied), commits it with git in Termux, and pushes when
 * a remote is set.
 */
export async function backupWorkspace({ folder, remote = '', message } = {}) {
  const i = await info();
  if (!i.allFilesAccess) throw new Error('Give RP Harness "All files access" first (Settings → Phone access).');
  const target = folder || `${i.externalStorage}/RPHarness/workspace`;
  const copied = (await copyTree(i.workspaceDir, target, ['.git', 'secrets.json'])).copied;
  await pruneMirror(i.workspaceDir, target);
  const msg = message || `RP Harness backup ${new Date().toISOString()}`;
  const script = [
    'set -e',
    'command -v git >/dev/null || { echo "git is not installed in Termux. Run: pkg install git" >&2; exit 127; }',
    `cd ${q(target)}`,
    `git config --global --get-all safe.directory | grep -qx ${q(target)} || git config --global --add safe.directory ${q(target)}`,
    '[ -d .git ] || git init -q',
    'git config user.name >/dev/null || git config user.name "RP Harness"',
    'git config user.email >/dev/null || git config user.email "rpharness@localhost"',
    'printf "secrets.json\\n" > .gitignore',
    'git add -A',
    `git diff --cached --quiet && echo "Nothing changed since the last backup." || git commit -q -m ${q(msg)}`,
    'git log --oneline -1',
    remote ? `git remote get-url origin >/dev/null 2>&1 && git remote set-url origin ${q(remote)} || git remote add origin ${q(remote)}` : '',
    remote ? 'git push -q -u origin HEAD 2>&1' : '',
  ].filter(Boolean).join('\n');
  const r = await termux(script, { label: 'RP Harness backup', timeoutMs: 180000 });
  return { folder: target, copied, ...r };
}

/**
 * Two-way sync through the backup repository: saves this device's state, merges what the other one
 * pushed, sends the result, and copies only the files that changed back into the workspace. When both
 * sides changed the same lines, nothing is merged and the files are named.
 */
export async function syncWorkspace({ folder, remote } = {}) {
  const b = await backupWorkspace({ folder, message: `RP Harness sync ${new Date().toISOString()}` });
  if (b.exitCode !== 0) throw new Error(b.stderr || b.errmsg || 'The backup step failed');
  const script = [
    `cd ${q(b.folder)}`,
    `git remote get-url origin >/dev/null 2>&1 && git remote set-url origin ${q(remote)} || git remote add origin ${q(remote)}`,
    'branch=$(git rev-parse --abbrev-ref HEAD)',
    'before=$(git rev-parse HEAD)',
    'if [ -n "$(git ls-remote --heads origin "$branch")" ]; then',
    '  git fetch -q origin "$branch" || exit 3',
    '  if ! git merge -q --no-edit --allow-unrelated-histories FETCH_HEAD >/dev/null 2>&1; then',
    '    echo "CONFLICT"; git -c core.quotepath=off diff --name-only --diff-filter=U; git merge --abort; exit 4',
    '  fi',
    'fi',
    'git push -q -u origin HEAD || exit 5',
    'echo "CHANGES"; git -c core.quotepath=off diff --no-renames --name-status "$before" HEAD',
  ].join('\n');
  const r = await termux(script, { label: 'RP Harness sync', timeoutMs: 240000 });
  const lines = String(r.stdout || '').split('\n').filter(Boolean);
  if (r.exitCode === 4) throw new Error(`Both devices changed the same files, so nothing was merged:\n${lines.slice(1).join('\n')}\nYour changes are saved in ${b.folder}. The builder can help to merge them.`);
  if (r.exitCode !== 0) throw new Error(r.stderr || r.errmsg || `git stopped with code ${r.exitCode}`);
  const changes = parseChanges(lines.slice(lines.indexOf('CHANGES') + 1));
  const i = await info();
  for (const { path, gone } of changes) {
    if (gone) await remove(`${i.workspaceDir}/${path}`).catch(() => {});
    else { await mkdir(`${i.workspaceDir}/${path}`.replace(/\/[^/]*$/, '')).catch(() => {}); await copyTree(`${b.folder}/${path}`, `${i.workspaceDir}/${path}`); }
  }
  return { changed: changes.length, text: changes.length ? `Came in:\n${changes.map((c) => `${c.gone ? '-' : '+'} ${c.path}`).join('\n')}` : 'Everything is up to date on both sides.' };
}
/** Lines of git's --name-status → [{ path, gone }]. The key file never travels. */
export const parseChanges = (lines) => lines.map((l) => l.match(/^([A-Z])\d*\t(.+)$/)).filter(Boolean)
  .map(([, s, p]) => ({ gone: s === 'D', path: p.startsWith('"') ? JSON.parse(p) : p })).filter((c) => !['secrets.json', '.gitignore'].includes(c.path) && !c.path.split('/').includes('..'));

async function pruneMirror(src, dst) {
  let kids;
  try { kids = await list(dst); } catch { return; }
  for (const k of kids) {
    if (k.name === '.git' || k.name === '.gitignore') continue;
    if (k.name === 'secrets.json') { await remove(k.path); continue; }
    const s = await stat(`${src}/${k.name}`);
    if (!s.exists || s.dir !== k.dir) await remove(k.path, { recursive: true });
    else if (k.dir) await pruneMirror(`${src}/${k.name}`, k.path);
  }
}
