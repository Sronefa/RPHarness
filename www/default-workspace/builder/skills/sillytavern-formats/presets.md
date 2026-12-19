# Chat Completion presets

## Contents
- Shape
- How the prompt is assembled
- Common edits

## Shape

```json
{
  "name": "My preset",
  "prompts": [
    { "identifier": "main", "name": "Main Prompt", "role": "system", "content": "Write {{char}}'s next reply...", "system_prompt": true },
    { "identifier": "chatHistory", "name": "Chat History", "marker": true },
    { "identifier": "c3a1...", "name": "Style rules", "role": "system", "content": "...", "injection_position": 1, "injection_depth": 2, "injection_order": 100 }
  ],
  "prompt_order": [ { "character_id": 100001, "order": [ { "identifier": "main", "enabled": true }, { "identifier": "chatHistory", "enabled": true } ] } ],
  "temperature": 1, "top_p": 1, "top_k": 0, "min_p": 0, "frequency_penalty": 0, "presence_penalty": 0, "repetition_penalty": 1,
  "openai_max_tokens": 800, "openai_max_context": 16000, "seed": -1,
  "assistant_prefill": "", "squash_system_messages": false,
  "new_chat_prompt": "[Start a new Chat]", "continue_nudge_prompt": "[Continue your last message...]",
  "wi_format": "{0}", "scenario_format": "{{scenario}}", "personality_format": "{{personality}}",
  "extensions": { "regex_scripts": [] }
}
```

- The app uses the `prompt_order` entry with character_id 100001 (ST's global order), else the first one.
- Markers (`marker: true`) are filled by the app: chatHistory, dialogueExamples, worldInfoBefore, worldInfoAfter, charDescription, charPersonality, scenario, personaDescription.
- `injection_position: 1` puts a prompt inside the chat history at `injection_depth` messages from the end (0 = after the last message) instead of at its place in the order.
- A card's system_prompt replaces "main" and its post_history_instructions replace "jailbreak" (Post-History Instructions), unless the prompt has forbid_overrides. `{{original}}` inside the card text inserts the preset's text.
- Settings in harness.json (temperature, maxTokens, contextTokens) override the preset when not null.

## How the prompt is assembled

In prompt_order: enabled prompts in order, macros evaluated; chatHistory = as many recent messages as fit in (context − reply − everything else), with prompt regex applied; injections at depth; then the continue nudge or prefill; then packs' "prompt" hooks. inspect_prompt shows the result.

## Common edits

- Add an instruction: add a prompt object to `prompts` with a new unique identifier (any string), then add `{ "identifier": "...", "enabled": true }` at the right place in the order.
- Turn a prompt off: set its `enabled` to false in the order (don't delete it).
- Reply length: `openai_max_tokens` (hard cap) plus an instruction in a post-history prompt (style).
- Context: `openai_max_context`, bounded by the model's real context.
