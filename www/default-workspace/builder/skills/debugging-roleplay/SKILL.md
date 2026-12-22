---
name: debugging-roleplay
description: Finds out why the roleplay behaves a certain way, such as a character forgetting things, ignoring the card, wrong formatting, repeated phrases or replies that are too long, and fixes it in the preset, card, lorebook, regex or a pack. Use when the user complains about or asks about what the character wrote.
---
# Debugging roleplay

Look before you change anything. Most problems are in what the model receives, not in the model.

## Steps

1. rp_chat (last 6-10) to see the problem the user means. If they used "Ask the builder" on a message, its index is in their message.
2. inspect_prompt which: "last" for the reply in question (what was actually sent), or "next". Check:
   - Is the fact the character forgot still in the prompt? Old messages fall out when the history passes the context budget (the summary line shows total tokens; compare with the context size: the roleplay profile's contextTokens (connections_list) wins over the preset's openai_max_context).
   - Did the lorebook entry fire? "lorebook:" lists what fired and why, what was held back (cooldown, delay, chance, group) and what was dropped for the budget. `lore` action "test" tries keys on a text. No fire usually means its keys don't appear in the last scan-depth messages.
   - Which prompt messages carry the card (description, personality, scenario) and the preset's instructions? Read a suspicious one in full with message: <index>.
   - Are pack prompt hooks adding text? (Packs line in your instructions.)
3. Name the cause to the user in one sentence, then fix it at the source:
   | Cause | Fix |
   | --- | --- |
   | Fact fell out of the context | Raise the context size, add a lorebook entry, or have the user mark it (⋯ → Always remember this, or /remember) |
   | A wrong or missing summary (the Memory block) | packs/memory: summaries sit in each message's extra.memory; the user edits them in ☰ → Memory. Settings: keep, budget, recall |
   | Lore entry didn't fire | Add keys the chat really uses, raise scan depth, or make it constant |
   | Formatting or style | The preset's main or post-history prompt, or a regex script |
   | Display only (looks wrong, prompt fine) | A display regex (markdownOnly) or a pack's messageHtml hook |
   | Too long / too short | max tokens in settings or preset, plus a length line in the post-history prompt |
   | Repetition | Lower temperature or add frequency/presence penalty in the preset; check for repeated text in the prompt |
4. For presets, cards and lorebooks, load the sillytavern-formats skill before editing their JSON.
5. Ask the user to regenerate the reply to check, and inspect_prompt "last" again if it still fails.
