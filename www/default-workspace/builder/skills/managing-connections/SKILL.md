---
name: managing-connections
description: Sets up and changes connections (API keys, local servers), model profiles and which profile does each job, finds models by price, context or capability, tests them and explains connection errors and costs. Use when the user talks about models, API keys, providers, NanoGPT, cost, balance, errors like 401/402/429, or wants a different model for a character or chat.
---
# Managing connections

## The pieces

- **Connection**: a service + its key, e.g. `nanogpt`, `openrouter`, a local `kobold` server. Keys live in secrets.json under `keys`; you never read them out or repeat them.
- **Profile**: connection + model + optional settings: `temperature`, `maxTokens` (reply), `contextTokens`, `reasoning` (none/low/medium/high), `hideReasoning`, `webSearch`, `fallback` (backup profile id).
- **Jobs**: which profile does `roleplay`, `builder` (you), `utility` (packs: summaries, trackers). A character or one chat can have its own roleplay profile.
- Precedence: a profile setting wins over the preset; empty means the preset decides. For roleplay the most specific choice wins: chat → character → roleplay job.

All of it is in `connections/profiles.json` (plain JSON, but use the tools: they validate and keep keys out of it).

## Tools

| Want | Tool |
|---|---|
| See what exists, usage and cost | connections_list (usage: true) |
| User pasted a key or a server address | connection_add text=… (detects the service and checks it) |
| Find a model | models_search query=…, reasoning/vision/tools, max_price, min_context, sort=price |
| New profile or change one | profile_save (id to change, no id to create) |
| Give it a job / a character / a chat | profile_use |
| Check it works | connection_test profile=… |

## Recipes

- "Use X for this character": models_search → profile_save {name, connection, model} → profile_use {profile, character: "current"} → connection_test.
- "Cheaper model for summaries": models_search sort=price → profile_save → profile_use {job: "utility"}.
- "It keeps failing with 429 / server errors": make or pick a second profile (ideally another model or service) and set it as `fallback` on the first; the app retries once on it.
- "Replies too short / cut off": raise `maxTokens` on the roleplay profile (or clear it so the preset decides).
- "It forgot things": compare inspect_prompt's token total with the context size; raise `contextTokens` up to the model's context (models_search shows it).
- Local server on the phone's network: the address is the computer's LAN IP (http://192.168.x.x:5001/v1), not localhost; the server must listen on the network.

## Errors, in plain words

401/403 key refused → paste the key again. 402 → balance empty (NanoGPT shows balance in Connections). 429 → too many requests; wait or add a backup. 400 "unsupported" → turn off reasoning/web search/roleplay tools for that profile. "Context length" → lower contextTokens. 404 → model renamed; pick another.

## Rules

- Never print, log or put a key in any file other than through connection_add.
- Web search and bigger models cost more: mention the price (models_search shows it) when you switch the user to a pricier model.
- Ask before deleting a connection or profile; there are no tools for that, the user does it in ☰ → Connections and models.
