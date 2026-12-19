# RP Harness (working name)

A lightweight roleplay front end for Android, in the spirit of SillyTavern but much smaller,
built so an LLM can reshape its own environment: prompts, characters, UI, tools and more.

- **Standalone APK** (Capacitor shell + plain-JS web app, no build step for the app code)
- **OpenAI-compatible backends**, set up for [NanoGPT](https://docs.nano-gpt.com) by default
- **SillyTavern formats**: character cards V1/V2/V3 (PNG or JSON, with embedded lorebook and
  regex), Chat Completion presets (prompt order, toggles, in-chat injections, samplers),
  regex scripts, HTML/CSS in messages, lorebooks (World Info) and ST's macro language
  (nested macros, `{{if}}`/`{{else}}`, variables)
- **Builder**: a separate chat where the LLM edits the app itself (theme, UI extensions, its
  own code, presets, cards...) with file tools; every change is in a revertible history
- **Beyond the app**: the builder and extensions can use files anywhere on the phone, HTTP to
  any site, the Android shell and Termux, write their own tools, and back up the workspace with git
- **Export** cards (PNG/JSON), chats, presets, lorebooks and regex back to SillyTavern formats,
  plus whole-workspace zip backups, built-in themes and a text size setting
- **Safe mode** and a built-in copy of the code to recover from any broken change

## Install on your phone

Every push builds an APK. Open the repo's **Releases** page on your phone, download the
newest `RPHarness-build-N.apk` and install it (allow installs from your browser when asked).
New builds install over old ones and keep your data.

## Develop on a computer

```sh
npm install
npm run serve     # http://localhost:8080, data stored in the browser
npm test
```

The app is plain ES modules in `www/`. `npx cap sync android` copies it into the Android project.

## Layout

```
www/boot.js              boot loader, safe mode
www/kernel/              chat UI, storage, card import, LLM client, and the ST-compatible
                         engines: macros.js, regex.js, preset.js, worldinfo.js, render.js
www/vendor/              showdown (Markdown, as in ST) and DOMPurify, unmodified
www/default-workspace/   files copied into a new workspace (theme.css, ...)
android/                 Capacitor Android project
```

Workspace (on the phone, in app storage):

```
harness.json  secrets.json  variables.json  ui/theme.css
characters/<id>/card.json|avatar.png
chats/<charId>/<chatId>.jsonl|.vars.json
presets/<id>.json  regex/global.json  worlds/<id>.json
```

## Safe mode

Long-press the character name in the chat header, use Settings → Restart in safe mode,
or open with `?safe`. If the app crashes during start-up it boots into safe mode by itself.

## SillyTavern compatibility notes

The engines are written from scratch to behave like SillyTavern (no ST code is included).
Messages render like ST: display regex, quote highlighting, Markdown (showdown with ST's
options), then sanitising. Each message's HTML lives in its own shadow root, so its `<style>`
blocks can't affect the app or other messages. Scripts inside messages never run.

## The builder

Open ☰ → Builder. The builder gets tools to list, read, write, edit and delete workspace files,
undo its last change and reload the app. Its instructions live in `builder/system.md`, which it
(or you) can edit. Every change is recorded in `.history/` and listed under ☰ → Change history,
where any change can be reverted.

The app's code runs from an editable copy in the workspace (`kernel/`). If that copy fails to
load or start, the built-in code runs instead and a banner offers to restore it. When a new APK
ships new built-in code, an unedited copy updates itself; an edited one keeps running and the
banner offers to switch. In a desktop browser, `sw.js` serves workspace files so they can be
loaded as modules; on Android they are real files.

UI extensions go in `ui/extensions/*.js` and export `default async function (api)`. See
`www/default-workspace/builder/system.md` for the api.

After changing anything in `www/kernel/`, run `npm run manifest` (a test checks it).

## Beyond the app

There is no sandbox on purpose: Android's permissions are the only limits. Settings → Phone
access shows what is granted and has the buttons to grant it.

- **Phone files**: `phone_list`, `phone_read`, `phone_write`, `phone_delete` work on absolute
  paths (shared storage is `/storage/emulated/0`) once "All files access" is granted. Writes and
  single-file deletes go into the change history and can be reverted.
- **HTTP**: `http_request` goes through Android's native HTTP stack, so CORS does not apply;
  `save_to` downloads to the phone or the workspace.
- **Android shell**: `shell` runs `/system/bin/sh` as the app's own user.
- **Free folder**: Settings → Phone access → Free folder (default `/storage/emulated/0/RPHarness/free`). File changes inside it need no approval; empty means always ask.
- **Termux**: `termux` runs a bash script through Termux's `RUN_COMMAND` intent and returns
  stdout, stderr and the exit code. One-time setup: allow "Run commands in Termux environment"
  for RP Harness, then in Termux run the command shown in Settings
  (`allow-external-apps = true` in `~/.termux/termux.properties`, plus `pkg install git`).
- **Git backup**: Settings → Back up now (or the `backup_workspace` tool) mirrors the workspace
  to a shared-storage folder, commits it in Termux and pushes when a remote is set.
  `secrets.json` (API key and remote URL) is never copied.
- **Custom tools**: the builder can add `builder/tools/<name>.js`
  (`export default { description, parameters, async run(args, api) }`); it can call them from
  its next step.
- Extensions get the same powers through `api.device`.

Every change to a file outside the workspace (phone writes and deletes, downloads to the phone,
backups, and the same calls from custom tools) shows an Allow / Deny card in the builder chat
first, each time, except inside the free folder. Every shell and Termux command asks too, unless
"Ask before each shell or Termux command" is turned off in Settings.

Every outside action is appended to `builder/actions.jsonl`. The native side is
`android/app/src/main/java/dev/sronefa/rpharness/HarnessPlugin.java`; the JS side is
`www/kernel/device.js`.

## Export, backups and themes

- Characters → ⇩ on a card: PNG card (tEXt `chara` V2 + `ccv3` V3, as SillyTavern writes them),
  JSON card (V2), or all its chats as SillyTavern `.jsonl`.
- Chat menu (⋯): export this chat or import a SillyTavern `.jsonl` chat (with its variables).
- Presets, lorebooks (including a card's embedded book) and global regex have ⇩ export buttons;
  they are written in the same SillyTavern JSON they were imported from.
- Settings → Backup: the whole workspace as one `.zip` (API key and change history only if
  you switch them on), and restore from such a zip. `www/kernel/zip.js` is a small zip
  reader/writer using the platform's deflate.
- On Android exported files go to `Download/RPHarness` (MediaStore, no permission needed);
  in a browser they download.
- Settings → Appearance: six built-in themes and a text size slider. They rewrite only the
  `:root` block of `ui/theme.css` and are recorded in the change history.
- Long chats render only the newest 30 messages ("Show earlier" loads more), and off-screen
  messages skip layout (`content-visibility`).
