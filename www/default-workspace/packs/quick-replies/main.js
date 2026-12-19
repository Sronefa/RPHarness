// Quick replies: buttons above the message box, configured in the pack's settings.
export default async function (api) {
  const lines = String(api.settings.buttons || '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const i = line.indexOf('|');
    const label = (i < 0 ? line : line.slice(0, i)).trim();
    const text = (i < 0 ? line : line.slice(i + 1)).replace(/^ /, '');
    if (!label) continue;
    api.addChatButton({
      label,
      title: text.trim(),
      run: async (ctx) => {
        const insert = api.settings.insertOnly || /[\s:]$/.test(text);
        if (insert) {
          ctx.input.value = (ctx.input.value ? ctx.input.value + ' ' : '') + text;
          ctx.input.dispatchEvent(new Event('input'));
          ctx.input.focus();
        } else {
          await ctx.send(text);
        }
      },
    });
  }
}
