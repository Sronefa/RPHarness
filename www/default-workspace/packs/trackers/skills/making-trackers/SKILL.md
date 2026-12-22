---
name: making-trackers
description: Makes, changes and repairs trackers, which are values of the story that update as the user plays (health, money, time, place, feelings, inventory, quests) and are shown as a card in the chat. Use when the user asks for a tracker, a stats panel, an infobox, an RPG system or a relationship meter, or says a tracker is wrong.
---
# Making trackers

A tracker is one file, `trackers/<id>.json`. Use the tools, not the file: tracker_list, tracker_save, tracker_test.

```json
{
  "name": "Adventure", "enabled": true,
  "characters": [],
  "fields": {
    "health": { "type": "number", "min": 0, "max": 100, "default": 100, "label": "Health", "description": "health of {{user}}" },
    "mood": { "type": "choice", "options": ["calm", "tense"], "default": "calm" },
    "items": { "type": "list", "description": "what {{user}} carries" },
    "relations": { "type": "map", "description": "character name → one word" }
  },
  "prompt": "Rules for updates, e.g. Trust changes by 5 at most.",
  "update": "separate", "every": 1, "show": "last",
  "inject": { "depth": 1, "role": "system" },
  "html": ""
}
```

- types: number (min, max), text, boolean, choice (options), list, map.
- characters: ids it is limited to; empty is every character.
- update: "separate" = the utility model after each reply (default, works with any roleplay model); "inline" = the roleplay model adds a hidden block to its reply (no extra call, needs a strong model); "tool" = it calls update_tracker (needs tool calls); "manual".
- show: "last" (under the newest reply), "all", "panel" (above the chat), "none".
- inject: null keeps the values from the roleplay model.
- html: empty gives a clean default look. Write one only when the user wants a special look.

## Template

`{{field}}` (the user can tap it to correct it), `{{percent field}}` (0-100, for bars), `{{raw field}}`, `{{#if field}}…{{else}}…{{/if}}`, `{{#if mood=tense}}…{{/if}}`, `{{#unless field}}…{{/unless}}`, `{{#each items}}{{this}}{{/each}}`, `{{#each relations}}{{@key}}: {{this}}{{/each}}`. {{user}} and {{char}} work too.

- Put CSS in one `<style>` block; it stays inside the tracker. Use the theme: var(--panel), var(--panel-2), var(--text), var(--muted), var(--accent). The width is a phone's (about 340px).
- No scripts. For folding use `<details>`.
- Bar: `<div class="bar"><i style="width:{{percent health}}%"></i></div>`

## Steps

1. tracker_list, to change a tracker that exists instead of making a second one.
2. Ask at most one question; otherwise choose sensible fields. 3 to 8 fields is best. Each needs a description when the name does not say it all.
3. tracker_save, then tracker_test. Read the raw answer: wrong values usually mean an unclear description or a missing rule in prompt.
4. Tell the user where it shows and that a tap on a value corrects it.

## Repairs

| Problem | Fix |
| --- | --- |
| "did not answer with JSON" | The utility model is too weak or cut off: suggest another one for the Utility job (managing-connections), or fewer fields |
| Values jump or drift | Rules in prompt ("at most 5 points"), min and max, or a choice instead of text |
| The roleplay ignores the values | inject depth 0 or 1; add a line in prompt or the preset on how to use them |
| Too slow or costly | every: 2 or more, or update "inline" |
