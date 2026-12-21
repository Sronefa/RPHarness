# RP Harness (working name)

A lightweight roleplay front end for Android, in the spirit of SillyTavern but much smaller,
built so an LLM can reshape its own environment: prompts, characters, UI, tools and more.

- **Standalone APK** (Capacitor shell + plain-JS web app, no build step for the app code)
- **Connections that just work**: paste a key or a local server address and the app detects the
  service (NanoGPT, OpenRouter, OpenAI, DeepSeek, xAI, Groq, Gemini, KoboldCpp, llama.cpp, Ollama,
  LM Studio, any OpenAI-compatible URL), checks it and lists the models with prices, context and
  capabilities. Profiles per job (roleplay, builder, utility), per character or per chat, a
  one-tap model swap in the chat header, backup profiles, plain-language errors, balance, and
  tokens and cost per reply, chat, day and month
- **Everyday roleplay**: prompt inspector (every block with its source and tokens, which lore
  fired and why, edit once before sending), character, lorebook and regex editors with live tests,
  personas per chat or character, branches, search in chats, author's note, steering one reply,
  writing your own message, groups, and replies that go on with the screen off
- **Memory**: summaries, facts, scene memories and recall by meaning, so long chats stay cheap
  and nothing important is lost
- **Trackers**: health, feelings, inventory, scene or anything else, updated as you play; describe
  one to the builder and it makes it
- **Voice and pictures**: replies read aloud, voice input, pictures of the scene, expressions
- **SillyTavern formats**: character cards V1/V2/V3 (PNG, JSON or CHARX, with embedded lorebook and
  regex), Chat Completion presets (prompt order, toggles, in-chat injections, samplers),
  regex scripts, HTML/CSS in messages, lorebooks (World Info) and ST's macro language
  (nested macros, `{{if}}`/`{{else}}`, variables)
- **Builder**: a separate chat where the LLM edits the app itself (theme, UI extensions, its
  own code, presets, cards...) with file tools; every change is in a revertible history
- **Beyond the app**: the builder and extensions can use files anywhere on the phone, HTTP to
  any site, the Android shell and Termux, write their own tools, and back up the workspace with git
- **Export** cards (PNG/JSON), chats, presets, lorebooks and regex back to SillyTavern formats,
  plus whole-workspace zip backups, built-in themes and a text size setting
- **Packs**: features as folders the builder can write, change and turn off: hooks on the chat,
  prompt and rendering, chat buttons, slash commands, screens, tools the roleplay model can call,
  builder tools and settings forms. Quick replies, chat commands and dice ship as packs
- **Builder skills**: know-how the builder loads only when a task needs it, so its prompt stays small
- **Forks**: try a big idea in a separate copy of the roleplay side, switch back in one tap,
  compare and merge what you want to keep
- **Safe mode**, restore points and a built-in copy of the code to recover from any broken change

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
www/vendor/              showdown (Markdown, as in ST), DOMPurify, Temml and Mermaid, unmodified
www/default-workspace/   files every workspace starts with: theme, builder prompt and skills,
                         bundled packs (unedited copies update with the app)
android/                 Capacitor Android project
```

Workspace (on the phone, in app storage):

```
harness.json  secrets.json  variables.json  ui/theme.css
characters/<id>/card.json|avatar.png  personas/personas.json|<id>.png  groups/<id>.json
chats/<charId>/<chatId>.jsonl|.vars.json
presets/<id>.json  regex/global.json  worlds/<id>.json
packs/<id>/pack.json|main.js|settings.json|skills/|data/   packs/state.json (on/off)
builder/system.md  builder/skills/<name>/SKILL.md  builder/tools/*.js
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

After changing anything in `www/kernel/` or `www/default-workspace/`, run `npm run manifest`
(a test checks it). It also regenerates the builder's pack API reference from `kernel/api.js`
and `kernel/hooks.js`.

## Packs and skills (the harness core)

A pack is `packs/<id>/` with a `pack.json` (name, description, version, settings schema) and a
`main.js` that exports `default async function (api)`. The api (documented in
`builder/skills/writing-packs/api-reference.md`, generated from the code) gives hooks
(`prompt`, `userInput`, `messageHtml`, `message`, `afterReply`, `chatOpen`, `swipe`...), chat
buttons, message actions, slash commands, screens, menu items, tools for the roleplay model and
for the builder, per-pack and per-chat data, settings, and side LLM calls. ☰ → Packs turns packs
on and off, shows their settings as a form, exports them as zips and installs them from a zip or
a GitHub URL. Packs load after start-up and are skipped in safe mode.

The builder's prompt holds only the rules and a one-line index of skills
(`builder/skills/<name>/SKILL.md`, plus skills shipped inside enabled packs). It loads a skill
with the `skill` tool when a task needs it, following Anthropic's progressive disclosure pattern
for agent skills. Bundled skills: writing-packs, styling-the-app, editing-the-kernel,
sillytavern-formats, debugging-roleplay, using-the-phone, writing-skills. Tool results from
earlier turns are cut short in the prompt to save context.

Builder tools added for this: `skill`, `rp_chat` (read the roleplay chat), `inspect_prompt`
(the prompt actually sent: messages, tokens, which lorebook entries fired), `pack_list`,
`pack_create`, `pack_check`, `pack_enable`, `restore_point` and `rollback`. Every message in the
roleplay has "Ask the builder" in its ⋯ menu, which opens the builder with a note pointing at it. If the app fails to
start after a builder turn, a banner offers to undo that whole turn.

`ui/extensions/*.js` still load for compatibility; new features should be packs.

## Forks

☰ → Forks (or ask the builder) copies the roleplay side (`kernel/`, `packs/`, `ui/`, `presets/`,
`regex/`, `builder/skills/`, `builder/tools/`, `builder/system.md`) into `forks/<name>/`. While a
fork is in use, `fs.js` redirects those paths into it, so the app, packs and the builder work on
the fork and the original is untouched. Characters, lorebooks, settings, variables, the change
history and the builder chat are shared; chats are shared unless the fork gets its own copy of
the current chat. The change history records real paths (`forks/<name>/...`), so reverts hit the
right copy. Compare shows changed, new and removed files with a line diff; merging copies them
into the original after a restore point. Safe mode always starts the original. Builder tools:
`fork_list`, `fork_create`, `fork_switch`, `fork_diff`, `fork_merge`, `fork_delete`, with the
forking-the-roleplay skill.

## Connections

☰ → Connections and models (or the model button in the chat header). The logic is in
`kernel/connections.js`, the screens in `kernel/connections-ui.js`.

- **Connection**: a service and its key. Pasting a key tries the likely services (NanoGPT is
  checked with its balance call, since it lists models without a key); pasting an address
  (`192.168.1.20:5001`) adds `/v1` and recognises KoboldCpp, llama.cpp, Ollama and LM Studio by
  port. Keys live in `secrets.json` under `keys`, never in `connections/profiles.json`.
- **Profile**: connection + model + temperature, reply length, context, reasoning effort, hidden
  reasoning, web search (NanoGPT/OpenRouter) and a backup profile. Empty fields use the preset; a
  profile value wins over the preset.
- **Jobs**: roleplay, builder, utility (packs' `api.llm.complete`). For roleplay a chat's own
  profile wins, then the character's, then the job's.
- **Model picker**: search, favorites, recent, filters (reasoning, images, tools, price, context)
  and sorting; lists are cached a day in `connections/models/`.
- **Errors** are explained with what to do (401, 402, 429, too long, unsupported setting, model
  gone, server down, local server unreachable); 429/5xx/404/402/network errors retry once on the
  backup profile. Test runs a key check plus a one-word reply.
- **Usage**: the app asks for token counts while streaming, takes the cost the service reports or
  computes it from the price list, shows it under each reply and totals per chat, day, week and
  month (`connections/usage.json`).
- Builder tools: `connections_list`, `connection_add`, `models_search`, `profile_save`,
  `profile_use`, `connection_test`, with the managing-connections skill. The old single
  connection in Settings is moved into a "Main" profile on first start.

## Everyday roleplay

- **＋** beside the message box: steer the next reply once, have your message written, let the
  character speak again, continue, change persona, see or edit the prompt.
- **⋯** on a message: copy, another version (of any reply), branch into a new chat, hide from
  the prompt, ask the builder, delete. Tap the title for the chats of this character: names,
  branches as a tree, search.
- **Lorebook engine** (`worldinfo.js`): SillyTavern's sticky, cooldown, delay, inclusion groups,
  scoring, recursion controls, character filters, outlets and V3 decorators. Timed effects are
  read from the chat itself, so swipes and branches stay right.
- **Groups** (`groups.js`): natural, list, pooled or manual turns, muting, presence.
- **Android**: `WorkService` keeps a reply running in the background and a notification says when
  it is ready. If a stream is cut, the text is kept and Continue goes on from there.
- Builder tools: `lore`, `character_save`.

## Memory

The `memory` pack (☰ → Memory). Each older message gets a one-line summary from the Utility
model and leaves the prompt; summaries, marked facts (⋯ → Always remember this, or `/remember`),
saved scenes (＋ → Save this scene as a memory, reviewed before saving) and old passages that are
close in meaning to the current moment (embeddings) go in instead. Everything sits on the
messages themselves (`extra.memory`), so swipes, edits and branches keep the right memory. It is
an ordinary pack on the `context` hook, so the builder can change how it works.

## Trackers

The `trackers` pack (☰ → Trackers). A tracker is one file, `trackers/<id>.json`: fields with types,
rules, an optional HTML template, who updates it (utility model, hidden block in the reply, tool
call, or by hand), where it shows and whether the roleplay model sees it. Values sit on the
messages, so swipes and branches show the state of that moment; tap a value to correct it. Three
are ready-made. The builder makes and repairs them with `tracker_list`, `tracker_save` and
`tracker_test` and its making-trackers skill.

## Voice, pictures, expressions

- `voice` pack: 🔊 on a message or every reply aloud, a voice per character (NanoGPT or OpenAI, or
  the phone's own), 🎤 writes what you say into the box.
- `images` pack: ＋ → Make a picture of the moment, a portrait or the place; use one as the
  character's picture or as the chat background (`characters/<id>/background.*`).
- `sprites` pack: `characters/<id>/expressions/<feeling>.*`, chosen per reply; above the chat, behind
  it or in the corner. CHARX and V3 cards bring their own; missing ones can be painted.
- `story-tools` pack (off by default): the roleplay model looks up lore, searches the older chat
  and sets variables. `kernel/media.js` holds the calls, for packs as `api.media`.

## Library, links, looks, doctor

- **Characters**: search, tags, favourites, sorting by last chat, duplicates, and import from a link
  (`links.js`): Chub (also lorebooks), JanitorAI, Pygmalion, Risu Realm, AI Character Cards.
- **Reading**: bubbles, plain or visual novel style; font, line height and message width; a colour
  for each character's spoken lines; smooth streaming. Formulas (`$$x^2$$`) and ```` ```mermaid ````
  diagrams are drawn; their libraries load only when a message needs them.
- **Doctor** (`doctor.js`, 🩺 in the character and preset editors, `check_content` for the builder):
  finds broken macros and patterns, lore that never fires, greetings that speak for you, parts of
  the preset that are switched off, and repairs what it can.
- **Sync**: Settings → Phone access → Sync with my other device merges through your own git
  repository in Termux. Keys never travel. When both sides changed the same lines, nothing is
  touched and the files are named.
- The builder is told at once when a file it wrote no longer parses.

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
