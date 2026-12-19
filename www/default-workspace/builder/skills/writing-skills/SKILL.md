---
name: writing-skills
description: Writes or improves builder skills (builder/skills/<name>/SKILL.md or a pack's skills/), the know-how the builder loads on demand. Use when the user asks the builder to remember how to do something, when the same multi-step task keeps coming back, or when a pack needs instructions for the builder.
---
# Writing skills

A skill is know-how you load only when a task needs it. Only its name and description sit in your prompt, so the rest costs nothing until used.

## Layout

```
builder/skills/<name>/SKILL.md      (or packs/<id>/skills/<name>/SKILL.md, listed while the pack is on)
builder/skills/<name>/<topic>.md    optional reference files, linked from SKILL.md
```

SKILL.md:
```
---
name: making-trackers
description: Creates and edits state trackers (time, place, outfits, relationships) shown on messages and fed back to the model. Use when the user wants the app to keep track of something across the roleplay.
---
# Making trackers
<steps, rules, a short example>
```

## Rules

- name: lowercase, digits, dashes, max 64 characters; a gerund or action reads best (writing-packs, debugging-roleplay).
- description: third person, says what the skill does AND when to use it, with the words the user would say. It is the only part you see before loading, so it decides whether the skill gets used. Max about 300 characters.
- Body: only what you wouldn't know without it: this app's paths, formats, conventions, the order of steps, the user's preferences. Skip general knowledge. Aim under 150 lines.
- Put long references (formats, examples, API lists) in separate files linked directly from SKILL.md, one level deep. Give files over 100 lines a contents list at the top.
- One term per concept; one recommended way, with an escape hatch only when needed.
- Include the check step (pack_check, inspect_prompt...) in every workflow that changes something.
- No dates or "new in version" notes.

## Steps

1. Check list: is there a skill for this already (Skills in your instructions)? Improve it instead of adding a second one.
2. Write SKILL.md, then any reference files.
3. Load it with the skill tool to see it as you will later, and trim anything you would not need.
