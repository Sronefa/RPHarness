// Choosing a picture for a reply without a model: words that hint at a feeling.
export const FEELINGS = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'afraid', 'embarrassed', 'loving', 'thoughtful', 'smug'];
const HINTS = {
  happy: 'smil laugh grin giggl joy cheer happ delight beam', sad: 'tear cry cries crying sob sad sorrow griev weep lonely', angry: 'ang(?:er|ry) glar snarl furious rage shout yell growl scowl',
  surprised: 'surpris gasp startl shock wide-eyed stunned blink', afraid: 'afraid fear scar trembl terror panic shiver', embarrassed: 'blush embarrass flush fluster stammer shy',
  loving: 'love kiss tender gentl caress affection embrac', thoughtful: 'think thought ponder wonder consider hum', smug: 'smirk smug tease teasing mischiev wink',
};
/** The available name that fits the text best; neutral (or the first one) when nothing hints. */
export function guess(text, available) {
  let best = null, top = 0;
  for (const name of available) {
    const words = HINTS[name] ? HINTS[name].split(' ') : [name.replace(/-/g, '[ -]').slice(0, 6)];
    let n = 0;
    for (const w of words) n += (text.match(new RegExp(`\\b${w}`, 'gi')) || []).length;
    if (n > top) { top = n; best = name; }
  }
  return best || (available.includes('neutral') ? 'neutral' : available[0]);
}
/** The name a model answered with, if it is one of them. */
export const pick = (answer, available) => { const t = String(answer).replace(/<think>[\s\S]*?<\/think>/g, '').toLowerCase(); return [...available].sort((a, b) => b.length - a.length).find((n) => t.includes(n)) || null; };
