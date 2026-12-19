---
name: editing-the-kernel
description: Changes the app's own code in kernel/ (chat flow, screens, prompt assembly, storage, the builder itself) when a pack cannot do it. Use when a change needs new hooks, changes existing kernel behaviour, or fixes a bug in the app.
---
# Editing the kernel

First ask: can a pack do it? Packs can use every hook and registry in the writing-packs skill. Edit the kernel only when they can't, or to add a new hook that packs can then use.

## Map of kernel/

| File | What it does |
| --- | --- |
| app.js | screens, chat flow (sendText, generate, swipes, edit), settings, packs screen, start-up |
| hooks.js | the hook list (HOOKS) and registries packs add to |
| api.js | the api object packs receive |
| packs.js | finding, loading, checking, installing packs |
| builder.js, tools.js | this builder: its prompt, loop and tools |
| skills.js | skill index and loading |
| preset.js | prompt assembly from SillyTavern presets (buildRequest) |
| macros.js, regex.js, worldinfo.js, render.js | SillyTavern engines: macros, regex scripts, lorebooks, message rendering |
| store.js, fs.js | workspace layout and storage; history.js change log and restore points |
| llm.js | OpenAI-compatible streaming client |
| device.js | phone files, HTTP, shell, Termux (native plugin) |
| export.js, zip.js, themes.js, card.js | export/import, zip, themes, card parsing |

## Steps

1. restore_point "before <change>".
2. Read the whole function you will change, and grep its callers with read_file on the files that import it.
3. Make the smallest edit. Keep ES module imports relative (`./x.js`). No build step, no new dependencies.
4. If you add a hook: add it to HOOKS in hooks.js with kind, args and doc, call it with hooks.emit / emitAsync / pipe / pipeSync, and mention it in a pack skill if useful.
5. reload_ui. If the app then fails to start, it falls back to the built-in code (banner) or safe mode, and the user gets an "Undo that turn" button. Check "Recent errors" and fix or rollback.

## Rules

- The kernel copy updates silently with new app versions only while unedited. Once you edit it, new versions ask the user before switching. Mention this when you make a kernel change.
- Never break safe mode: boot.js and the built-in copy are outside the workspace and can't be edited.
- Errors: wrap calls into packs with try/catch and logError so one broken pack can't break the app.
