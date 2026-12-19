---
name: using-the-phone
description: Works with the phone outside the app, including files in shared storage, downloads over HTTP, the Android shell, Termux (git, python, node, pkg) and workspace backups, within the user's approval rules. Use before calling phone_*, http_request with save_to, shell, termux or backup_workspace.
---
# Using the phone

## Approval rules (always)

- Each change to a file outside the workspace (phone_write, phone_delete, downloads to the phone, backups) shows the user an Allow/Deny card, except inside the free folder named in your instructions.
- Each shell and termux command asks too, unless your instructions say the user turned that off.
- If the user denies, stop and ask what they want. Never try another route to the same result.
- Before deleting or overwriting the user's own files, say what you will do and why.

## Tools

- phone_info first when something fails: Android version, "All files access", Termux installed and allowed.
- Paths: absolute (`/storage/emulated/0/Download/x.txt`); relative and `~/` mean shared storage. Use the free folder for your scratch files and generated content.
- phone_write / single-file phone_delete can be undone from the change history; folders can't.
- http_request reaches any URL without CORS limits. `save_to: "workspace:path"` saves into the workspace, an absolute path saves on the phone. Use `binary: true` for images and zips.
- shell runs /system/bin/sh (toybox) as the app. Default folder: the app files dir; the workspace is its `workspace/` subfolder.
- termux runs bash in Termux. Termux can't read the app's private files: exchange files through shared storage. Needs `allow-external-apps = true` in ~/.termux/termux.properties (phone_info says whether it is allowed).
- backup_workspace mirrors the workspace (without secrets.json) to shared storage and commits it with git through Termux, then pushes if a remote is set.

## Your own builder tools

Write `builder/tools/<name>.js`:
```js
export default {
  description: 'What it does and when to use it',
  parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  async run(args, api) { /* api = { fs, device, history, workspaceUrl } */ return 'text result'; },
};
```
It is available from your next step. Device writes and commands inside it still ask the user. A tool a pack should own goes in the pack with api.addBuilderTool instead.
