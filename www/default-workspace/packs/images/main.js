// Pictures: files in images/<character>/, listed on the message they belong to (extra.images).
export default async function (api) {
  const { h, settings, state: S } = api;
  const files = (m) => m.extra?.images || [];
  const busy = new Set();

  const WHAT = {
    moment: 'the current moment of the scene: who is there, their looks, clothes, pose and expression, the place, the light',
    portrait: 'a portrait of {{char}}, head and shoulders, with a neutral background',
    background: 'the place where the scene happens now, as a wide background without any people',
  };
  async function describe(kind) {
    const recent = api.chat.messages().filter((m) => !m.hidden).slice(-4).map((m) => `${m.name || m.role}: ${m.content.replace(/<[^>]*>/g, ' ').slice(0, 1800)}`).join('\n\n');
    const d = S.card.data;
    const out = await api.llm.complete({ params: { max_tokens: 400, temperature: 0.6 }, messages: [
      { role: 'system', content: 'You write descriptions for an image generator. Answer with one description in English, 40 to 90 words, concrete and visual, no names, no story, no quotes, no comments.' },
      { role: 'user', content: `Looks of the character:\n${api.macro(d.description || '').slice(0, 3000)}\n\nLooks of the other person:\n${api.macro('{{persona}}').slice(0, 1200)}\n\nNewest messages:\n${recent}\n\nDescribe ${api.macro(WHAT[kind])}.` },
    ] });
    return out.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  }
  const b64 = async (blob) => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  const ext = (blob) => ({ 'image/jpeg': 'jpg', 'image/webp': 'webp' }[blob.type] || 'png');

  /** Makes a picture and returns its path in the workspace. */
  async function paint(prompt, { size } = {}) {
    if (!api.media.service('image')) throw new Error('Pictures need a NanoGPT or OpenAI connection.');
    const ref = settings.reference && !S.group && S.avatar ? [S.avatar] : undefined;
    const [blob] = await api.media.image([prompt, settings.style].filter(Boolean).join('. '), { model: settings.model || undefined, size: size || settings.size || undefined, images: ref });
    const path = `images/${S.charId}/${new Date().toISOString().replace(/[:.]/g, '-')}.${ext(blob)}`;
    await api.fs.writeBase64(path, await b64(blob));
    return path;
  }
  async function attach(m, prompt, kind) {
    const chat = S.chatId;
    busy.add(m); api.chat.redraw({ keepScroll: true });
    try {
      const path = await paint(prompt);
      if (S.chatId !== chat || !api.chat.messages().includes(m)) return;
      (m.extra ||= {}).images = [...files(m), { path, prompt, kind }];
      await api.chat.save();
    } catch (e) { api.toast(`Picture: ${e.message}`, 7000); api.log(e.message); } finally { busy.delete(m); if (S.chatId === chat) api.chat.redraw({ keepScroll: true }); }
  }
  function promptSheet(text, run) {
    const ta = h('textarea', { rows: 7, value: text });
    const close = api.ui.sheet(h('h3', 'Description of the picture'), ta, settings.style && h('p.muted.small', `Style added: ${settings.style}`),
      h('div.row', h('button.primary', { onclick: () => { close(); run(ta.value.trim()); } }, 'Make the picture'), h('button', { onclick: () => close() }, 'Cancel')));
  }
  async function make(kind, m = api.chat.messages().at(-1)) {
    if (!m) { api.toast('The chat is empty.'); return; }
    api.toast('Writing the description…');
    const text = await describe(kind);
    const run = (t) => attach(m, t, kind);
    if (settings.ask) promptSheet(text, run); else await run(text);
  }
  const menu = () => {
    const b = (label, run) => h('button', { onclick: async () => { close(); try { await run(); } catch (e) { api.toast(`Picture: ${e.message}`, 6000); } } }, label);
    const close = api.ui.sheet(h('h3', 'Make a picture'), b('Of this moment', () => make('moment')), b(`Portrait of ${S.card.data.name}`, () => make('portrait')), b('Of this place, as a background', () => make('background')), b('From my own words', () => promptSheet('', (t) => t && attach(api.chat.messages().at(-1), t, 'own'))), b('Cancel', () => {}));
  };
  api.addComposerItem({ label: '🎨 Make a picture', run: menu });
  api.addCommand('image', { help: '<description> make a picture (empty: of this moment)', run: async (t) => { if (t.trim()) attach(api.chat.messages().at(-1), t.trim(), 'own'); else await make('moment'); return ''; } });

  async function openPicture(m, x, url) {
    const close = api.ui.sheet(h('img', { src: url, alt: x.prompt || 'Picture', style: { width: '100%', borderRadius: '10px' } }), h('p.muted.small', x.prompt || ''),
      h('div.row',
        h('button', { onclick: () => { close(); promptSheet(x.prompt || '', (t) => attach(m, t, x.kind)); } }, 'Make another'),
        h('button', { onclick: async () => { const b = await api.fs.readBase64(x.path); api.saveToPhone(x.path.split('/').pop(), Uint8Array.from(atob(b), (c) => c.charCodeAt(0)), 'image/png'); } }, 'Save to phone'),
        !S.group && h('button', { onclick: async () => { await api.setAvatar(S.charId, x.path); close(); api.toast('New picture for this character'); api.rerender(); } }, 'Use as character picture'),
        !S.group && h('button', { onclick: async () => { await api.setBackground(S.charId, x.path); close(); api.rerender(); } }, 'Use as chat background'),
        h('button', { onclick: async (e) => {
          if (!api.ui.confirmInline(e.currentTarget)) return;
          m.extra.images = files(m).filter((y) => y !== x);
          await api.chat.save(); close(); api.chat.redraw({ keepScroll: true }); // the file stays: a branch may show it too
        } }, 'Remove'), h('button', { onclick: () => close() }, 'Close')));
  }
  api.on('message', (el, m) => {
    if (busy.has(m)) el.querySelector('.msg-tools')?.before(h('p.muted.small', '🎨 Painting…'));
    if (!files(m).length) return;
    const row = h('div.msg-images');
    el.querySelector('.msg-tools')?.before(row);
    files(m).forEach(async (x) => { const url = await api.fileUrl(x.path); row.append(h('img', { src: url, alt: x.prompt || 'Picture', loading: 'lazy', onclick: () => openPicture(m, x, url) })); });
  });

  if (settings.tool) api.addTool({ name: 'make_picture', description: 'Show the reader a picture of the scene. Use it rarely, at striking moments.', parameters: { type: 'object', properties: { description: { type: 'string', description: 'What is seen, in English, 40 to 90 words, no names' } }, required: ['description'] },
    when: () => !!api.media.service('image'), run: ({ description }, { message }) => { setTimeout(() => attach(message, String(description), 'moment'), 0); return 'The picture is being made and will appear under your reply. Go on with the story.'; } });
}
