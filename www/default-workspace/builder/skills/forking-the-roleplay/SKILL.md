---
name: forking-the-roleplay
description: Makes, switches, compares, merges and deletes forks of the roleplay side, which are separate copies of the app code, packs, theme, presets, regex and builder skills where a big idea can be tried without touching the original. Use when the user asks for a fork, a separate version or an experiment, or before a change that would reshape the roleplay if the user agrees to a fork.
---
# Forking the roleplay

## What a fork holds

`forks/<name>/` has its own copy of: kernel/, packs/, ui/, presets/, regex/, builder/skills/, builder/tools/, builder/system.md. While a fork is in use, those paths point into it, so your normal file tools edit the fork. The original is only reachable through fork_diff / fork_merge.

Shared by every side: characters/, worlds/ (lorebooks), harness.json, connections/, secrets.json, variables.json, the change history and this builder chat. Chats are shared unless the fork was made with own_chat. Safe mode always starts the original.

## When to fork

- The user asks for a fork, a "separate version", or to "try something without breaking what I have".
- The user's idea would reshape the roleplay side (new chat flow, big kernel changes, many packs, a full restyle). Then ask once: "This changes a lot. Make a fork first?" Make it only if they agree.
- A small change (one pack, a colour, a lore entry) needs a restore_point, not a fork.

## Steps

1. fork_list: check which side is in use and that the name is free.
2. fork_create with a short name (`visual-novel`, `group-chat-test`) and a note saying what it is for. Add own_chat when the idea changes how chat files are written (trackers that edit messages, new message fields).
3. Make the changes as usual (skills, pack_check, ...). Everything now lands in the fork.
4. reload_ui is implied: the app reloads into the fork when your turn ends. Tell the user they are in the fork, and that ☰ → Forks switches back.
5. Later, when the user wants to keep it: fork_diff to show what changed, then fork_merge (all, or the paths they choose). Merging saves a restore point and records every file, so it can be rolled back. After merging, fork_switch main if they want to leave the fork.
6. fork_delete only when the user asks.

## Rules

- Never merge or delete without the user asking.
- Edits to characters and lorebooks affect every side; say so if you change them inside a fork.
- One fork per idea; don't fork a fork unless the user wants to branch the experiment.
