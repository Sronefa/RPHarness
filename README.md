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
