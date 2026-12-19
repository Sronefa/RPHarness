---
name: styling-the-app
description: Changes how the app looks, such as colours, fonts, sizes, bubbles, spacing, and the layout of the chat and screens, through ui/theme.css or a pack's CSS. Use for any visual request, from "make it darker" to "make the chat look like a visual novel".
---
# Styling the app

## Where styles live

- `ui/theme.css`: the user's theme. Its `:root` block holds every variable the kernel uses. The Settings → Appearance theme picker rewrites only that block, so extra CSS below it survives.
- `kernel/base.css`: layout rules. Don't edit it for looks; override in theme.css instead.
- Packs can add their own `<style>` element for their own elements.
- Message bodies render in shadow roots: page CSS can't reach inside them, except the inherited variables. Style message text with the variables below, or with display regex scripts that add `<style>` to messages (see the sillytavern-formats skill).

## Variables (in :root)

`--bg` page, `--panel` bars and cards, `--panel-2` borders and inputs, `--text`, `--muted`, `--accent` buttons and links, `--user-bubble`, `--char-bubble`, `--quote` "dialogue" colour, `--action` *action* colour, `--radius` corner radius, `--font` font stack, `--font-size` base size.

## Selectors

`.screen` a full screen · `header.bar` top bar, `.bar-title`, `.who` (avatar + name in chat) · `.messages` the chat list · `.msg.user` / `.msg.char` a message, `.msg .name`, `.msg .text` (shadow root host), `.msg-tools` buttons under it · `.composer` input row, `.composer .input`, `.send` · `.chat-buttons` pack buttons above the input · `.list`, `.row-item`, `.item-info` list screens · `.form`, `.field` settings forms · `.sheet`, `.sheet-body` bottom sheets · `.toast`.

## Steps

1. read_file ui/theme.css.
2. For colours or fonts, change variables. For shapes and layout, add rules after the `:root` block, scoped to the selectors above.
3. Fonts: use fonts available on Android (`serif`, `"Noto Serif"`, `monospace`, `cursive`) unless the user wants a web font; a web font needs an `@import` from a CDN and the network.
4. Keep contrast readable (text on `--bg` and on both bubbles) and tap targets at least 40px.
5. reload_ui, then describe the change in one line.

For a big restyle, save a restore_point first.
