// Select from ONE already visible field. Offsets refer to the caller's
// original string. This is lexical evidence only. It cannot resolve a
// contradiction, infer a speaker or decide that an answer is sufficient.
const fold = text => text.replace(/[A-Z]+/g, s => s.toLowerCase());
const terminator = /[。！？!?；;\n\r]/u;
const marker = /\[(?:表情|图片|动画表情|商城表情|转发消息|拍一拍|语音|视频|文件)[^\]\n]{0,30}\]/gu;
let segmenter;
export function boundaries(text) {
  const ok = new Uint8Array(text.length + 1);
  if (/^[\x20-\x7e\u3000-\u3029\u3030-\u303f\u4e00-\u9fff\uff01-\uff60\n]*$/u.test(text)) ok.fill(1);
  else {
    segmenter ??= new Intl.Segmenter('und', { granularity: 'grapheme' });
    for (const item of segmenter.segment(text)) ok[item.index] = 1;
    ok[text.length] = 1;
  }
  for (const m of text.matchAll(marker)) ok.fill(0, m.index + 1, m.index + m[0].length);
  return ok;
}

function check(s, limit) {
  if (typeof s !== 'string' || s.length > limit || !s.isWellFormed()) throw new TypeError('EXCERPT_TEXT');
}

// Primary cues are literal words supplied by the caller. Fragments
// (e.g. overlapping pairs from a long question) are weaker. When none
// of the actual words fit, keep the opening unless enough fragments
// support a different location. Both margins cost one omission sign.
export function selectExcerpt(text, { cues = [], fragments = [], limit = 120 } = {}) {
  check(text, 1048576);
  if (!Array.isArray(cues) || !Array.isArray(fragments) || cues.length + fragments.length > 40 ||
      !Number.isSafeInteger(limit) || limit < 4 || limit > 8192) throw new RangeError('EXCERPT_LIMIT');
  for (const list of [cues, fragments]) for (const word of list) {
    check(word, 512);
    if (!word.trim()) throw new TypeError('EXCERPT_WORD');
  }
  const n = text.length;
  if (n <= limit) return { text, start: 0, end: n, before: false, after: false, more: false };
  const ok = boundaries(text), body = fold(text);
  // Cost is in code units. Context is in readable units. A whole
  // attachment marker, like a joined emoji, counts as one neighbour.
  const rank = ok.includes(0) ? new Uint32Array(ok.length) : null;
  if (rank) for (let i = 1; i <= n; i++) rank[i] = rank[i - 1] + ok[i];
  const primary = new Set(cues.map(fold)), terms = [];
  for (const word of new Set([...primary, ...fragments.map(fold)])) {
    const first = body.indexOf(word);
    if (first !== -1) terms.push({ word, first, at: first, last: body.lastIndexOf(word), exact: primary.has(word) });
  }
  // Consider the widest legal interval at each left boundary. Moving
  // the right boundary inwards can never add another complete cue.
  // Maintain one forward pointer per cue, including overlapping matches.
  let start = 0, end = 0, leading = -1, matches = -1, headEnd = 0, initial = 0;
  let quality = -1, span = Infinity, coverage = -1, scan = 0, right = 0;
  let firstBreak = 0, lastBreak = 0;
  const guard = Math.min(12, limit >>> 2);
  for (let left = 0; left < n; left++) {
    if (!ok[left]) continue;
    const free = limit - Number(left > 0);
    const max = left + free >= n ? n : left + free - 1;
    while (scan < max) {
      scan++;
      if (ok[scan]) right = scan;
      if (terminator.test(text[scan - 1])) lastBreak = scan;
    }
    if (right <= left) continue;
    let exact = 0, hits = 0, lo = n, hi = 0, ends = 0;
    for (const term of terms) {
      if (term.at >= 0 && term.at < left) term.at = body.indexOf(term.word, left);
      const pos = term.at;
      if (pos < 0 || pos + term.word.length > right) continue;
      hits++;
      if (term.exact) {
        exact++;
        // In a tie retain the last occurrence. If the first also fits,
        // preserve the words between them, including possible changes.
        // Later on the page is not necessarily later in time or truer.
        if (term.last + term.word.length <= right) {
          ends += 2;
          hi = Math.max(hi, term.last + term.word.length);
        }
        if (term.first >= left) ends++;
      }
      lo = Math.min(lo, pos);
      hi = Math.max(hi, pos + term.word.length);
    }
    if (!left) { headEnd = right; initial = hits; }
    if (exact < leading || (exact === leading && hits < matches) || (!hits && end)) continue;
    if (firstBreak < left) {
      firstBreak = left;
      while (firstBreak < n && !terminator.test(text[firstBreak - 1])) firstBreak++;
    }
    const open = left === 0 || terminator.test(text[left - 1]);
    const close = right === n || terminator.test(text[right - 1]);
    const whole = (open || firstBreak <= lo) && (close || lastBreak >= hi && lastBreak <= right);
    // A question mark is not the end of the source. Keep room for the
    // following sentence, which may be an answer or a qualification.
    const spare = Math.max(0, limit - 2 - (hi - lo));
    const pre = exact ? Math.min(32, Math.ceil(spare * 0.4)) : guard;
    const post = exact ? Math.min(32, spare - pre) : guard;
    const front = (exact ? left === 0 : open) ? pre : Math.min(pre, rank ? rank[lo] - rank[left] : lo - left);
    const back = (exact ? right === n : close) ? post : Math.min(post, rank ? rank[right] - rank[hi] : right - hi);
    // Prefer the first few neighbours on each side to distant context.
    const near = exact ? Math.min(front, 4) + Math.min(back, 4) : 0;
    const room = (whole ? 400 : 0) + 4 * (front + back + 4 * near) + (open ? 2 : 0) + Number(close);
    // Preserve intact sentences when possible, then space for qualifiers.
    const width = hi - lo;
    if (exact === leading && hits === matches &&
        (ends < coverage || (ends === coverage && (room < quality || (room === quality && width >= span))))) continue;
    start = left; end = right; leading = exact; matches = hits;
    quality = room; span = width; coverage = ends;
    if (!terms.length) break;
  }
  // The prefix is itself a useful baseline. Displace it for a literal,
  // two fragments if it had none, or three more if it already matched.
  if (headEnd && !leading && matches <= initial + (initial ? 2 : 1)) { start = 0; end = headEnd; }
  const more = terms.some(t => (t.exact || leading <= 0) && (t.first < start || t.last + t.word.length > end));
  return { text: text.slice(start, end), start, end, before: start > 0, after: end < n, more };
}
