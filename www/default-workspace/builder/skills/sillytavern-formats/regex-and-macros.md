# Regex scripts and macros

## Contents
- Regex script shape
- Where scripts run
- Macros

## Regex script shape

```json
{ "id": "uuid", "scriptName": "Hide thinking", "findRegex": "/<think>[\\s\\S]*?<\\/think>/g", "replaceString": "",
  "trimStrings": [], "placement": [2], "disabled": false, "markdownOnly": true, "promptOnly": false, "runOnEdit": true,
  "substituteRegex": 0, "minDepth": null, "maxDepth": null }
```
- findRegex is a string "/pattern/flags"; escape backslashes for JSON (`\\s`).
- placement: 1 user input, 2 AI output, 5 world info, 6 reasoning.
- `{{match}}` or `$0` / `$1` in replaceString insert matches. Replacements may contain HTML and `<style>` (display scripts).
- substituteRegex: 0 none, 1 macros in the pattern raw, 2 escaped.

## Where scripts run

- Neither markdownOnly nor promptOnly: changes the stored message when it is sent or received.
- markdownOnly: display only; the stored text and the prompt keep the original. Use for HTML status panels, hiding tags.
- promptOnly: only in what is sent to the model; minDepth/maxDepth limit it by message depth (0 = newest).
- Order: global (regex/global.json), then preset, then the card's scripts.

## Macros

Text: {{char}} {{user}} {{description}} {{personality}} {{scenario}} {{persona}} {{model}} {{newline}} {{space}} {{noop}} {{trim}}…{{/trim}}
Chat: {{input}} {{lastmessage}} {{lastusermessage}} {{lastcharmessage}} {{lastmessageid}} {{maxprompt}} {{maxcontext}} {{maxresponse}}
Random: {{roll::2d6}} {{random::a::b::c}} {{pick::a::b}} (pick is stable per chat)
Time: {{time}} {{date}} {{weekday}} {{isotime}} {{isodate}} {{idle_duration}}
Variables (per chat / global): {{setvar::name::value}} {{getvar::name}} {{addvar::name::n}} {{incvar::name}} {{decvar::name}} {{hasvar::name}} {{deletevar::name}} and the same with globalvar.
Shorthands: {{.name}} chat var, {{$name}} global var, {{.name = 3}}, {{.name++}}.
Blocks: {{if .hp}}…{{else}}…{{/if}}, nested macros resolve first: {{setvar::a::{{getvar::b}}}}.
Unknown macros stay in the text unchanged.
