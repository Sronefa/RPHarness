// Voice: reads messages aloud and turns speech into text.
import { readable, pieces } from './core.js';

export default async function (api) {
  const { h, settings, state: S } = api;
  let voices = await api.data.readJSON('voices.json', {}); // charId -> { engine, model, voice, speed }
  const audio = new Audio();
  const cache = new Map(); // piece → audio URL, the newest 40
  let playing = null; // { stop(), msg }

  const voiceFor = (charId) => ({ engine: settings.engine, model: settings.model, voice: settings.voice, speed: Number(settings.speed) || 1, ...(voices[charId] || {}) });
  const online = (v) => v.engine !== 'phone' && !!api.media.service('speech');

  async function clip(text, v, signal) {
    const key = `${v.model}|${v.voice}|${v.speed}|${v.style || ''}|${text}`;
    if (!cache.has(key)) {
      const p = api.media.speech(text, { model: v.model || undefined, voice: v.voice || undefined, speed: v.speed, instructions: v.style || undefined, signal }).then((b) => URL.createObjectURL(b));
      cache.set(key, p);
      p.catch(() => cache.delete(key));
      if (cache.size > 40) { const [old, u] = cache.entries().next().value; cache.delete(old); u.then((x) => URL.revokeObjectURL(x), () => {}); }
    }
    return cache.get(key);
  }
  const play = (url, signal) => new Promise((ok, no) => {
    audio.src = url;
    audio.onended = ok;
    audio.onerror = () => no(new Error('This sound could not be played'));
    signal.addEventListener('abort', () => { audio.pause(); ok(); }, { once: true });
    audio.play().catch((e) => (signal.aborted ? ok() : no(e.name === 'NotAllowedError' ? new Error('Tap the screen once, then sound can start by itself') : e)));
  });

  const stop = () => playing?.stop();
  async function say(text, v, msg = null) {
    stop();
    const ctl = new AbortController();
    const me = playing = { msg, stop: () => { ctl.abort(); api.device.stopSpeaking().catch(() => {}); if (playing === me) playing = null; mark(); } };
    mark();
    try {
      const parts = pieces(text);
      if (!parts.length) throw new Error('There is nothing to read in this message.');
      for (let i = 0; i < parts.length && !ctl.signal.aborted; i++) {
        if (online(v)) {
          const now = clip(parts[i], v, ctl.signal);
          if (parts[i + 1]) clip(parts[i + 1], v, ctl.signal).catch(() => {}); // the next piece loads while this one plays
          await play(await now, ctl.signal);
        } else await api.device.speak(parts[i], { voice: v.engine === 'phone' ? v.voice : '', rate: v.speed });
      }
    } catch (e) { if (!ctl.signal.aborted) { api.toast(`Voice: ${e.message}`, 6000); api.log(e.message); } }
    finally { if (playing === me) playing = null; mark(); }
  }
  const sayMessage = (m) => say(readable(api.macro(m.content), settings.read), voiceFor(m.charId || S.charId), m);
  const mark = () => document.querySelectorAll('.voice-btn').forEach((b) => { b.textContent = playing?.msg && b.dataset.ts === String(playing.msg.ts) ? '■' : '🔊'; });

  api.on('message', (el, m) => {
    if (m.role !== 'assistant') return;
    const on = playing?.msg === m;
    el.querySelector('.msg-tools')?.prepend(h('button.icon.voice-btn', { title: 'Read aloud', 'aria-label': 'Read aloud', 'data-ts': String(m.ts), onclick: () => (playing?.msg === m ? stop() : sayMessage(m)) }, on ? '■' : '🔊'));
  });
  api.on('afterReply', async (m) => { if (settings.auto && !document.hidden) { if (S.group && playing) return; sayMessage(m); } });
  api.on('chatOpen', stop);
  api.on('userInput', () => { stop(); });

  // ---------- speaking to the app ----------
  let rec = null;
  async function listen(input) {
    if (rec) { rec.stop(); return; }
    if (!api.media.service('transcribe')) { api.toast('Voice input needs a NanoGPT, OpenAI or Groq connection.', 5000); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { api.toast('The microphone is not allowed. You can change this in the app settings of the phone.', 6000); return; }
    const type = ['audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const chunks = [];
    rec = new MediaRecorder(stream, type ? { mimeType: type } : {});
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      const mime = rec.mimeType;
      rec = null; micState();
      stream.getTracks().forEach((t) => t.stop());
      try {
        api.toast('Writing it down…');
        const text = await api.media.transcribe(await forUpload(new Blob(chunks, { type: mime })), { model: settings.sttModel || undefined, language: settings.language || undefined });
        if (!text) { api.toast('No words were heard.'); return; }
        const box = document.querySelector('.composer .input') || input;
        box.value = `${box.value ? `${box.value.trimEnd()} ` : ''}${text}`;
        box.dispatchEvent(new Event('input'));
      } catch (e) { api.toast(`Voice input: ${e.message}`, 6000); }
    };
    rec.start();
    micState();
  }
  /** WebM is not accepted everywhere: send WAV instead, 16 kHz mono, which every service takes. */
  async function forUpload(blob) {
    if (!/webm/.test(blob.type)) return blob;
    const ctx = new AudioContext({ sampleRate: 16000 });
    try {
      const a = await ctx.decodeAudioData(await blob.arrayBuffer());
      const src = a.getChannelData(0), out = new DataView(new ArrayBuffer(44 + src.length * 2));
      const str = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
      str(0, 'RIFF'); out.setUint32(4, 36 + src.length * 2, true); str(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
      out.setUint32(24, a.sampleRate, true); out.setUint32(28, a.sampleRate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, src.length * 2, true);
      for (let i = 0; i < src.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, src[i])) * 32767, true);
      return new Blob([out], { type: 'audio/wav' });
    } finally { ctx.close(); }
  }
  const micState = () => { const b = document.querySelector('.mic-btn'); if (b) { b.textContent = rec ? '⏺' : '🎤'; b.classList.toggle('recording', !!rec); b.setAttribute('aria-label', rec ? 'Stop recording' : 'Speak'); } };
  if (settings.mic) api.on('screen', (name, node) => {
    if (name !== 'chat') return;
    const input = node.querySelector('.composer .input');
    input?.after(h('button.icon.mic-btn', { title: 'Speak', 'aria-label': 'Speak', onclick: () => listen(input) }, '🎤'));
    micState();
  });

  // ---------- voices ----------
  async function voiceSheet() {
    if (!S.card) { api.toast('Open a character first.'); return; }
    const id = S.group ? S.speaker : S.charId, name = S.card.data.name;
    const v = voiceFor(id);
    const engine = h('select', [['online', 'Online voice'], ['phone', "The phone's voice"]].map(([k, l]) => h('option', { value: k, selected: k === v.engine }, l)));
    const model = h('input', { value: v.model || '', placeholder: api.media.service('speech')?.model || 'model', list: 'voice-models' }), voice = h('input', { value: v.voice || '', list: 'voice-names' });
    const speed = h('input', { type: 'number', step: '0.1', min: '0.5', max: '2', value: v.speed }), style = h('input', { value: v.style || '', placeholder: 'e.g. soft, tired, a little mocking' });
    const models = h('datalist#voice-models'), names = h('datalist#voice-names'), modelRow = h('label.field', h('span', 'Model'), model, models);
    let list = [];
    const fill = async () => {
      modelRow.hidden = engine.value !== 'online';
      try {
        if (engine.value === 'phone') names.replaceChildren(...(await api.device.systemVoices()).map((x) => h('option', { value: x.name }, x.language)));
        else {
          if (!list.length) list = await api.media.models('speech');
          models.replaceChildren(...list.map((m) => h('option', { value: m.id }, m.name)));
          const m = list.find((x) => x.id === (model.value || model.placeholder));
          names.replaceChildren(...(m?.voices || []).map((x) => h('option', { value: x })));
        }
      } catch (e) { api.log(e.message); }
    };
    engine.addEventListener('change', () => { voice.value = ''; fill(); }); model.addEventListener('change', fill);
    const read = () => ({ engine: engine.value, model: model.value.trim(), voice: voice.value.trim(), speed: Number(speed.value) || 1, style: style.value.trim() });
    const close = api.ui.sheet(h('h3', `${name}'s voice`), h('label.field', h('span', 'Kind'), engine), modelRow, h('label.field', h('span', 'Voice'), voice, names, h('span.muted.small', 'Tap the empty field to see the list')),
      h('div.grid2', h('label.field', h('span', 'Speed'), speed), h('label.field', h('span', 'Way of speaking'), style)),
      h('div.row', h('button', { onclick: () => say(`Hello, I am ${name}. This is how I sound.`, read()) }, '▶ Try'), h('button.primary', { onclick: async () => { voices[id] = read(); await api.data.writeJSON('voices.json', voices); close(); api.toast('Voice saved'); } }, 'Save'),
        h('button', { onclick: async () => { delete voices[id]; await api.data.writeJSON('voices.json', voices); close(); } }, 'Use the default'), h('button', { onclick: () => { stop(); close(); } }, 'Cancel')));
    fill();
  }
  api.addComposerItem({ label: '🔊 Voice of this character', run: voiceSheet });
  api.addCommand('say', { help: '<text> read a text aloud with the character\'s voice', run: async (t) => { say(t || readable(api.chat.messages().at(-1)?.content), voiceFor(S.charId)); return ''; } });
}
