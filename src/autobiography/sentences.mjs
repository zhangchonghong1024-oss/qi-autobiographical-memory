// Offset pairs in the original, unnormalized body. A period between word
// characters can be part of an identifier, not the end of a statement.
export function* sentences(text) {
  let at = 0;
  const marks = /[。！？?!；;\r\n\u2028\u2029]+|\.(?![\p{L}\p{N}])/gu;
  for (const m of text.matchAll(marks)) {
    const end = m.index + m[0].length;
    yield { start: at, end, raw: text.slice(at, end) };
    at = end;
  }
  if (at < text.length) yield { start: at, end: text.length, raw: text.slice(at) };
}

export function termOffset(raw, term, from = 0) {
  // Preserve exact verbatim checks. Keep 12 out of 312, and v1.2 out
  // of v1.20 and v1.2.1, even if the version only appears in checks.
  const coded = /[0-9]/u.test(term);
  let at = raw.indexOf(term, from);
  while (at !== -1) {
    if (!coded) return at;
    const end = at + term.length;
    const left = /^[a-z0-9]/iu.test(term) && (/[a-z0-9_]/iu.test(raw.charAt(at - 1)) ||
      raw[at - 1] === '.' && /\d/u.test(raw.charAt(at - 2)));
    const right = /[a-z0-9]$/iu.test(term) && (/[a-z0-9_]/iu.test(raw.charAt(end)) ||
      raw[end] === '.' && /\d/u.test(raw.charAt(end + 1)));
    if (!left && !right) return at;
    at = raw.indexOf(term, at + 1);
  }
  return -1;
}

// Exact offsets within one punctuation-delimited segment, in caller order.
// For a fixed subset of terms, the earliest possible end dominates every
// later end. Keeping only that path still allows any order, including a
// later occurrence of a short word whose first match overlaps a longer one.
function together(id, sentence, terms) {
  const { raw, start } = sentence;
  if (!terms.every(t => raw.includes(t))) return;
  const n = 1 << terms.length;
  const paths = new Array(n);
  paths[0] = { end: 0 };
  for (let mask = 0; mask < n - 1; mask++) {
    if (!paths[mask]) continue;
    for (let i = 0; i < terms.length; i++) {
      const bit = 1 << i;
      if (mask & bit) continue;
      const next = mask | bit;
      const at = termOffset(raw, terms[i], paths[mask].end);
      if (at < 0) continue;
      const end = at + terms[i].length;
      if (!paths[next] || paths[next].end > end)
        paths[next] = { end, at, i, prev: paths[mask] };
    }
  }
  if (!paths[n - 1]) return;
  const result = new Array(terms.length);
  for (let p = paths[n - 1]; p.prev; p = p.prev)
    result[p.i] = { id, field: 'text', start: start + p.at, end: start + p.end };
  return result;
}

// A page for each part. Admission has already been decided for the entire
// ledger. No joining of sentences, reasons, reply endpoints or versions.
// Surface different wordings first while keeping counts of all occurrences.
export function sentenceSelections(parts, rows, order) {
  const pools = parts.map(() => ({
    seen: new Set(), first: [], later: [], total: 0,
    alignment: { bodyOnly: 0, multiple: 0, questionMarks: 0, copies: 0 },
  }));
  let units = 0;
  const active = rows.filter(r => parts.some(p => p.eligible(r)));
  if (active.length > 32768) throw new RangeError('SENTENCE_LIMIT');
  for (const r of active.sort(order)) {
    if ((units += r.text.length) > 2_000_000) throw new RangeError('SENTENCE_LIMIT');
    const possible = parts.map(p => p.eligible(r) && p.cues.every(w => r.text.includes(w)));
    let remaining = possible.filter(Boolean).length;
    if (!remaining) continue;
    const taken = new Set();
    const questionMark = /[?？]/u.test(r.text);
    const quotationMark = /[“”「」『』"«»]/u.test(r.text);
    let key;
    for (const s of sentences(r.text)) {
      const matches = [];
      for (let i = 0; i < parts.length; i++) {
        if (!possible[i]) continue;
        const locations = together(r.id, s, parts[i].cues);
        if (locations) matches.push({ i, locations });
      }
      for (const { i, locations } of matches) {
        if (taken.has(i)) continue;
        taken.add(i);
        remaining--;
        const pool = pools[i];
        const also = matches.filter(m => m.i !== i).map(m => m.i + 1);
        const sentence = { start: s.start, end: s.end, also, questionMark, quotationMark };
        if (also.length) pool.alignment.multiple++;
        if (questionMark) pool.alignment.questionMarks++;
        pool.total++;
        key ??= JSON.stringify([r.speaker, r.kind, r.text, r.basisFrame, r.replyTo, r.quotes, r.sources, r.revises]);
        const copy = pool.seen.has(key);
        if (copy) pool.alignment.copies++;
        else pool.seen.add(key);
        const list = copy ? pool.later : pool.first;
        if (list.length < 8) list.push({ r, via: 'sentence', locations, sentence: { ...sentence, copy } });
      }
      if (!remaining) break;
    }
    for (let i = 0; i < parts.length; i++)
      if (possible[i] && !taken.has(i)) pools[i].alignment.bodyOnly++;
  }
  return pools.map(({ first, later, total, alignment }) =>
    ({ results: first.concat(later).slice(0, 8), total, alignment }));
}
