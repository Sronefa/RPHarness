---
name: sillytavern-formats
description: Reads and edits the user's SillyTavern-format data, including Chat Completion presets (prompts and prompt order), character cards (V2/V3), lorebooks (World Info), regex scripts and {{macros}}. Use before changing any of these files, or when the user asks to add a lore entry, tweak a prompt, fix a regex or edit a character.
---
# SillyTavern formats

The app keeps these files in SillyTavern's own formats so they import and export unchanged. Edit the JSON in place; don't reshape it.

| Data | File | Reference |
| --- | --- | --- |
| Presets (prompts, order, samplers, preset regex) | presets/<id>.json; active one in harness.json activePreset | [presets.md](presets.md) |
| Character cards | characters/<id>/card.json (V2/V3 "data" shape) | [cards.md](cards.md) |
| Lorebooks | worlds/<id>.json (ST World Info); a card's own book in data.character_book | [lorebooks.md](lorebooks.md) |
| Personas (who the user plays) | personas/personas.json: list of {id, name, description, position prompt/depth/none, depth}, plus which one each chat or character uses | |
| Groups | groups/<id>.json: name, members (character ids), muted, strategy, scenario, presence; chats in chats/group.<id>/ | |
| Regex scripts | regex/global.json, preset extensions.regex_scripts, card data.extensions.regex_scripts | [regex-and-macros.md](regex-and-macros.md) |
| Macros ({{char}}, {{setvar}}, {{if}}) | anywhere in prompts, cards, lore, regex replacements | [regex-and-macros.md](regex-and-macros.md) |

## Steps

1. Read the reference file for the format you will touch.
2. Read the file; for big presets, read_file in parts and find the prompt by its identifier or name.
3. Cards and lorebooks: use character_save and lore. Presets and regex: edit with edit_file on the exact JSON text. Keep JSON valid: escape quotes and newlines inside strings (`\"`, `\n`).
4. Check the effect with inspect_prompt (next) when the change affects the prompt.
5. Character cards: keep the user's original text unless asked; add rather than rewrite.

Never put the user's private card text into files outside the workspace unless they ask.
