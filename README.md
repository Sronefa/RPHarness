# RP Harness (working name)

A lightweight roleplay front end for Android, in the spirit of SillyTavern but much smaller,
built so an LLM can reshape its own environment: prompts, characters, UI, tools and more.

- **Standalone APK** (Capacitor shell + plain-JS web app, no build step for the app code)
- **OpenAI-compatible backends**, set up for [NanoGPT](https://docs.nano-gpt.com) by default
- **SillyTavern formats**: character cards V1/V2/V3 (PNG or JSON) today; presets, regex,
  HTML messages and lorebooks next
- **Workspace of plain files** the builder LLM will edit (milestone 3), with **safe mode** to recover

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
www/kernel/              chat UI, storage, card import, prompt builder, LLM client
www/default-workspace/   files copied into a new workspace (theme.css, ...)
android/                 Capacitor Android project
```

Workspace (on the phone, in app storage):

```
harness.json  secrets.json  characters/<id>/card.json|avatar.png
chats/<charId>/<chatId>.jsonl  ui/theme.css
```

## Safe mode

Long-press the character name in the chat header, use Settings → Restart in safe mode,
or open with `?safe`. If the app crashes during start-up it boots into safe mode by itself.
