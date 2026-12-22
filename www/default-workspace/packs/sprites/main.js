// Expressions: pictures in characters/<id>/expressions/, one per feeling. The one chosen for a reply
// is kept on it (extra.sprites), so going back in the chat shows the right face.
import { FEELINGS, guess, pick } from './core.js';

export default async function (api) {
  const { h, settings, state: S } = api;
  const who = (m) => m?.charId || (S.group ? S.speaker : S.charId);
  let list = [], listOf = null;
  async function pictures(id, fresh) { if (fresh || listOf !== id) { list = id ? await api.store.listExpressions(id) : []; listOf = id; } return list; }

  async function show() {
    const screen = document.querySelector('.screen.rp');
    if (!screen) return;
    const msgs = api.chat.messages(), m = msgs.findLast((x) => x.role === 'assistant');
    let pics = await pictures(who(m));
    // The visual novel style is nothing without a picture: use the character's own.
    if (!pics.length && S.settings.chatStyle === 'novel' && S.avatar) pics = [{ name: 'neutral', url: S.avatar }];
    let box = screen.querySelector('.sprite');
    if (!pics.length) { box?.remove(); return; }
    const name = m?.extra?.sprites || guess(m?.content || '', pics.map((p) => p.name));
    const p = pics.find((x) => x.name === name) || pics.find((x) => x.name === 'neutral') || pics[0];
    if (!box) {
      const kind = { 'above the chat': 'above', 'behind the chat': 'behind', 'in the corner': 'corner' }[settings.layout] || 'above';
      box = h(`div.sprite.${kind}`, { style: { '--sprite-h': `${Math.max(10, Math.min(90, Number(settings.height) || 32))}vh` } }, h('img', { alt: '' }));
      screen.querySelector('.messages').before(box);
    }
    const img = box.firstChild;
    if (img.getAttribute('src') !== p.url) { img.src = p.url; img.alt = p.name; }
  }
  api.on('screen', (n) => { if (n === 'chat') show(); });
  for (const e of ['swipe', 'messageDelete', 'chatOpen']) api.on(e, () => setTimeout(show, 0));
  api.on('afterReply', async (m) => {
    const names = (await pictures(who(m))).map((p) => p.name);
    if (names.length < 2) return;
    const text = m.content.replace(/<[^>]*>/g, ' ');
    let name = guess(text, names);
    if (settings.chooser === 'utility model') {
      setTimeout(async () => { // the reply does not wait for it
        try {
          const a = await api.llm.complete({ params: { max_tokens: 300, temperature: 0 }, messages: [{ role: 'user', content: `Which one word fits the character's face at the end of this text? Words: ${names.join(', ')}.\n\nText:\n${text.slice(-1500)}\n\nAnswer with the word only.` }] });
          name = pick(a, names) || name;
        } catch (e) { api.log(e.message); }
        (m.extra ||= {}).sprites = name;
        if (api.chat.messages().includes(m)) { await api.chat.save(); show(); }
      }, 0);
    } else { (m.extra ||= {}).sprites = name; await api.chat.save(); show(); }
  });

  // ---------- the pictures of a character ----------
  const b64 = async (blob) => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  let painting = '';
  api.addScreen('expressions', async () => {
    const id = S.group ? S.speaker : S.charId;
    const head = api.ui.header(S.card ? `Expressions of ${S.card.data.name}` : 'Expressions', api.ui.back());
    if (!id) return h('div.screen', head, h('p.muted.pad', 'Open a character first.'));
    const pics = await pictures(id, true);
    const file = api.filePicker('image/*', async (files) => {
      for (const f of files) await api.store.saveExpression(id, f.name, await b64(f), (f.name.split('.').pop() || 'png').toLowerCase().replace('jpeg', 'jpg'));
      api.rerender();
    });
    const rename = (p) => {
      const inp = h('input', { value: p.name });
      const close = api.ui.sheet(h('img', { src: p.url, alt: p.name, style: { maxHeight: '40vh', objectFit: 'contain' } }), h('label.field', h('span', 'Feeling'), inp), h('div.row',
        h('button.primary', { onclick: async () => { close(); const n = inp.value.trim(); if (n && n !== p.name) { const b = await api.fs.readBase64(p.path); await api.fs.remove(p.path); await api.store.saveExpression(id, n, b, p.path.split('.').pop()); } api.rerender(); } }, 'Save'),
        h('button', { onclick: () => close() }, 'Cancel'), h('button', { onclick: async (e) => { if (!api.ui.confirmInline(e.currentTarget)) return; await api.fs.remove(p.path); close(); api.rerender(); } }, 'Delete')));
    };
    const paintAll = async () => {
      if (painting) { painting = ''; return; }
      if (!S.avatar) { api.toast('This character has no picture to start from.'); return; }
      const missing = FEELINGS.filter((f) => !pics.some((p) => p.name === f));
      try {
        for (const f of missing) {
          painting = f; status.textContent = `Painting "${f}"…`; go.textContent = 'Stop';
          const [blob] = await api.media.image(`The same character as in the picture, same clothes, same art style, half body, plain background, with a clear ${f} expression on the face`, { model: settings.model || undefined, images: [S.avatar] });
          await api.store.saveExpression(id, f, await b64(blob), { 'image/jpeg': 'jpg', 'image/webp': 'webp' }[blob.type] || 'png');
          if (!painting) break;
        }
      } catch (e) { api.toast(`Pictures: ${e.message}`, 7000); }
      painting = ''; api.rerender();
    };
    const missing = FEELINGS.filter((f) => !pics.some((p) => p.name === f)).length;
    const status = h('p.muted.small', missing ? `Painting makes the ${missing} missing ones from the character's picture. Each one costs a picture.` : '');
    const go = h('button', { onclick: paintAll }, 'Paint them');
    return h('div.screen', head, h('p.muted.pad.small', 'One picture per feeling. Name the files after the feeling: happy.png, sad.png… "neutral" is shown when nothing else fits.'),
      h('div.sprite-grid', pics.map((p) => h('button', { onclick: () => rename(p) }, h('img', { src: p.url, alt: '' }), p.name))),
      h('div.form', file, h('div.row', h('button.primary', { onclick: () => file.click() }, 'Add pictures'), missing > 0 && api.media.service('image') && go), status));
  }, { title: 'Expressions' });
  api.addComposerItem({ label: '🙂 Expressions of this character', run: () => api.go('expressions') });
}
