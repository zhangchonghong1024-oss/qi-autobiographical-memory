// Compare a short phrase in a retelling with EACH returned body in place.
// No fresh retrieval, source attribution, agreement test or change to rank.
// Offsets refer to the two *unfolded* UTF-16 strings. Do not quote the cue.
const pairs = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"']]);
const closing = new Set(pairs.values());

function fragments(cue) {
  const result = [];
  let from = -1, order = 0, endMark;
  for (let i = 0; i < cue.length; i++) {
    const c = cue[i];
    if (!closing.has(c) && !pairs.has(c)) continue;
    if (cue[i - 1] === '\\') return [];
    if (from < 0) {
      if (!pairs.has(c)) return [];
      from = i + 1;
      endMark = pairs.get(c);
      continue;
    }
    // Skip the whole suggestion on nested or mismatched punctuation.
    if (c !== endMark) return [];
    order++;
    const text = cue.slice(from, i);
    const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    if (letters >= 4 && [...text].length <= 128 && text.trim() === text &&
        !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) {
      result.push({ start: from, end: i, order, text, similar: letters >= 6 });
      if (result.length > 3) return [];
    }
    from = -1;
  }
  return from < 0 ? result : [];
}

function exact(body, phrase) {
  const start = body.indexOf(phrase);
  if (start < 0) return;
  const end = start + phrase.length;
  let count = 1;
  for (let at = start; (at = body.indexOf(phrase, at + 1)) >= 0;) count++;
  return { start, end, count, whole: phrase.length === body.length,
    paired: start > 0 && end < body.length && pairs.get(body[start - 1]) === body[end] };
}

// Prefix match length at each code-point boundary, in linear time even
// for repetitive strings. A non-character sentinel bounds each match.
function runs(pattern, body) {
  const s = [...pattern, null, ...body], z = new Uint16Array(s.length);
  let left = 0, right = 0;
  for (let i = 1; i < s.length; i++) {
    let n = i < right ? Math.min(right - i, z[i - left]) : 0;
    while (i + n < s.length && s[n] === s[i + n]) n++;
    z[i] = n;
    if (i + n > right) { left = i; right = i + n; }
  }
  return z.subarray(pattern.length + 1);
}

function offsets(chars, base = 0) {
  const table = [base];
  for (const c of chars) table.push(base += c.length);
  return table;
}

// A single internal insertion, deletion or substitution. Both ends
// must still match. Never count a shorter slice of an exact occurrence.
// If either the window or the position is ambiguous, do not pick an edit.
function different(body, part) {
  const a = [...part.text], b = [...body], n = a.length, m = b.length;
  if (m < n - 1) return;
  const head = runs(a, b), tail = runs(a.toReversed(), b.toReversed());
  let next = 0, count = 0, window;
  for (let i = 0; i + n - 1 <= m; i++) {
    if (!head[i]) continue;
    while (next < m && (head[next] !== n || next + n <= i)) next++;
    for (let size = n - 1; size <= n + 1 && i + size <= next; size++) {
      const suffix = tail[m - i - size];
      if (!suffix) continue;
      const common = Math.min(size, n) - Number(size === n);
      const lo = Math.max(1, common - suffix);
      const hi = Math.min(head[i], common - 1);
      if (lo > hi) continue;
      count++;
      if (count === 1) window = { i, size, lo, hi };
    }
  }
  if (!count) return;
  if (count > 1) return { count };
  const { i, size, lo, hi } = window;
  const p = offsets(b), q = offsets(a, part.start);
  const one = { count, start: p[i], end: p[i + size] };
  if (lo !== hi) return one;
  one.cue = { start: q[lo], end: q[lo + Number(size <= n)] };
  one.body = { start: p[i + lo], end: p[i + lo + Number(size >= n)] };
  return one;
}

export function compareWording(cue, matches) {
  return fragments(cue).map(part => {
    const { start, end, order } = part;
    const comparisons = matches.map(({ text }) => {
      const same = exact(text, part.text);
      const near = part.similar && text.length <= 8192 && !same?.whole && different(text, part);
      return { ...(same && { exact: same }), ...(near && { near }) };
    });
    return { start, end, order, comparisons };
  });
}
