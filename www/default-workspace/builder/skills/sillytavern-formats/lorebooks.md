# Lorebooks (World Info)

Prefer the `lore` tool (list, save, delete, test) to editing this JSON: it knows both file shapes and the field names below.

## Contents
- ST World Info file (worlds/<id>.json)
- Card book entries (data.character_book)
- Activation
- Timing, groups, recursion
- Writing good entries

## ST World Info file

```json
{ "name": "City lore", "entries": {
  "0": { "uid": 0, "key": ["harbor", "docks"], "keysecondary": [], "comment": "The harbor",
         "content": "The harbor of Veyl is ...", "constant": false, "selective": true, "selectiveLogic": 0,
         "order": 100, "position": 0, "depth": 4, "role": 0, "disable": false,
         "probability": 100, "useProbability": true, "scanDepth": null, "caseSensitive": null, "matchWholeWords": null,
         "excludeRecursion": false, "preventRecursion": false }
} }
```
- entries is an object keyed by uid (string). New entry: next free uid.
- position: 0 before character defs, 1 after, 2/3 top/bottom of author's note, 4 at depth (depth + role: 0 system, 1 user, 2 assistant), 5/6 top/bottom of examples, 7 outlet (placed where `{{outlet::name}}` stands; set outletName).
- selectiveLogic with keysecondary: 0 AND ANY, 1 NOT ALL, 2 NOT ANY, 3 AND ALL.
- Active books: harness.json activeWorlds (ids = file names without .json).

## Card book entries

`{ "keys": [], "secondary_keys": [], "content": "", "comment": "", "enabled": true, "constant": false, "insertion_order": 100, "position": "before_char" | "after_char", "extensions": { "position": 0, "depth": 4, "role": 0, "probability": 100, ... } }`

## Activation

An entry fires when one of its keys appears in the last scan-depth messages (harness.json wiScanDepth, default 2), or always when constant. Fired entries are cut by the budget (wiBudgetPercent of the context), highest order kept first; ignoreBudget entries are never cut. inspect_prompt lists what fired and why, what was held back and what was dropped. `lore` action "test" checks keys against a text.

Per entry (null = the setting): scanDepth, caseSensitive, matchWholeWords. Also scanned when true: matchPersonaDescription, matchCharacterDescription, matchCharacterPersonality, matchScenario, matchCreatorNotes. characterFilter `{ "isExclude": false, "names": ["Mira"], "tags": [] }` limits it to characters. triggers `["continue"]` limits it to kinds of reply (normal, continue, regenerate, impersonate).

V3 decorators at the top of content (`@@depth 4`, `@@role user`, `@@activate_only_after 5`, `@@dont_activate`...) are applied and removed.

## Timing, groups, recursion

- sticky N: stays on for N messages after firing. cooldown N: then cannot fire for N messages. delay N: only once the chat has N messages. State comes from the chat itself, so swipes and branches stay right.
- group "name": only one entry of a group is used. groupWeight sets the odds; groupOverride makes the highest order win; useGroupScoring keeps those with the most matching keys. Good for random events.
- Recursion (settings wiRecursive): fired entries can fire others. excludeRecursion: cannot be fired by others. preventRecursion: does not fire others. delayUntilRecursion: only fired by others.

## Writing good entries

- Keys: words the chat really uses, including names, nicknames and plurals. Short keys like "he" fire everywhere.
- Content: facts in short third-person sentences, under ~150 words. One subject per entry.
- Constant only for what must always be there; it spends budget every turn.
