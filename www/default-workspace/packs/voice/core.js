// Text for a voice: without markup, cut into pieces that can start playing early.
export function readable(text, mode = 'everything') {
  let t = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/<(style|script|think|thinking|details)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div)>/gi, '\n').replace(/<[^>]*>/g, ' ');
  if (mode === 'only dialogue') t = [...t.matchAll(/"([^"\n]+)"|“([^”]+)”|«([^»]+)»|「([^」]+)」/g)].map((m) => m[1] || m[2] || m[3] || m[4]).join('\n');
  else if (mode === 'everything but *actions*') t = t.replace(/(^|[^*])\*(?!\*)[^*\n]+\*(?!\*)/g, '$1 ');
  return t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_~`#>|]+/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n\s*/g, '\n').trim();
}
export function pieces(text, size = 350) {
  const out = [];
  let cur = '';
  for (const s of text.match(/[^.!?…。！？\n]+(?:[.!?…。！？]+["”»」)]*|\n|$)\s*/g) || []) {
    if (cur && cur.length + s.length > size) { out.push(cur.trim()); cur = ''; }
    cur += s;
    // The first piece is short, so the voice starts soon.
    if (!out.length && cur.length > 80) { out.push(cur.trim()); cur = ''; }
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter((x) => /[\p{L}\p{N}]/u.test(x));
}
