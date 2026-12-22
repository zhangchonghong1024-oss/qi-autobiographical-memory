// Compare an explicitly selected body or one visible cue with other bodies.
// The anchor stays intact. No inference of authorship, support or quotation.
import { fields, identifier, projectTable } from './ledger.mjs';

const options = new Set(['scope', 'id', 'knownAt', 'width', 'offset', 'limit', 'fromCue']);
const readable = r => r && ['speech', 'judgment', 'reflection'].includes(r.kind);
const check = ok => {
  if (!ok) throw Object.assign(new TypeError('SHARED_TEXT_QUERY'), { code: 'SHARED_TEXT_QUERY' });
};
const overflow = () => Object.assign(new RangeError('SHARED_TEXT_LIMIT'), { code: 'SHARED_TEXT_LIMIT' });
const letter = /[\p{L}\p{N}]/u;

// Emit every window exactly once, in order of start position. Punctuation,
// white space, combining marks and supplementary characters are literal.
// Count lengths in code points. Offsets returned to the reader are UTF-16.
function windows(text, width, visit) {
  const units = [], points = [];
  let pos = 0, i = 0, count = 0;
  for (const symbol of text) {
    if (letter.test(symbol)) {
      units[count % width] = pos;
      points[count % width] = i;
      const index = ++count % width;
      if (count >= width && i - points[index] < 2 * width) {
        const start = units[index], end = pos + symbol.length;
        if (visit(text.slice(start, end), start, end)) return true;
      }
    }
    pos += symbol.length;
    i++;
  }
  return false;
}

// Extend this one alignment, never cut a surrogate pair. This reports
// additional local context and makes no claim of global optimality.
function extent(a, b, x, y, length) {
  let end = x + length, stop = y + length;
  while (x > 0 && y > 0) {
    const run = a.charCodeAt(x - 1) >= 0xdc00 && a.charCodeAt(x - 1) <= 0xdfff ? 2 : 1;
    if (y < run || a.slice(x - run, x) !== b.slice(y - run, y)) break;
    x -= run;
    y -= run;
  }
  while (end < a.length && stop < b.length && a.codePointAt(end) === b.codePointAt(stop)) {
    const run = a.codePointAt(end) > 0xffff ? 2 : 1;
    end += run;
    stop += run;
  }
  return { anchor: { start: x, end }, body: { start: y, end: stop } };
}

// Internal adapter hook. A negative result lets the streaming reader skip
// a nonmatch as a candidate only, never as a required parent or a revision.
export function windowReader(anchor, width) {
  check(Number.isSafeInteger(width) && width >= 6 && width <= 48);
  if (anchor.length > 32768) throw overflow();
  const first = new Map();
  windows(anchor, width, (text, start) => {
    const old = first.get(text);
    if (old) old.copies++;
    else first.set(text, { start, copies: 1 });
  });
  return {
    empty: !first.size,
    accepts: text => first.size > 0 && windows(text, width, key => first.has(key)),
    compare(text) {
      let chosen, matches = 0;
      if (!first.size) return;
      windows(text, width, (key, start, end) => {
        const slot = first.get(key);
        if (!slot) return;
        matches++;
        if (!chosen) chosen = {
          anchor: { start: slot.start, end: slot.start + key.length },
          body: { start, end }, copies: slot.copies,
          extent: extent(anchor, text, slot.start, start, key.length),
        };
      });
      if (chosen) return { ...chosen, matches, identical: anchor === text };
    }
  };
}

const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export function readSharedText(records, input) {
  const q = fields(input, options);
  const id = identifier(q.id);
  const { width, limit = 8, offset = 0 } = q;
  check(Number.isSafeInteger(width) && width >= 6 && width <= 48);
  check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000000 &&
    Number.isSafeInteger(limit) && limit > 0 && limit <= 100);
  const fromCue = Object.hasOwn(q, 'fromCue');
  if (fromCue) check(Number.isSafeInteger(q.fromCue) && q.fromCue >= 0);
  const byId = projectTable(records, { scope: q.scope, knownAt: q.knownAt });
  const anchor = byId.get(id);
  if (!readable(anchor)) return { result: { status: 'unresolved' } };
  // The index belongs to this version, after checking scope, time, and
  // withdrawal. Never fall back to another field or concatenate two cues.
  if (fromCue && q.fromCue >= anchor.cues.length) return { result: { status: 'unresolved' } };
  const reader = windowReader(fromCue ? anchor.cues[q.fromCue] : anchor.text, width);
  const coverage = { before: 0, sameTime: 0, after: 0 };
  const found = [];
  let units = 0;
  if (!reader.empty) for (const r of byId.values()) {
    if (r === anchor || !readable(r)) continue;
    const span = reader.compare(r.text);
    if (!span) continue;
    if (found.length >= 32768 || (units += r.text.length) > 2_000_000) throw overflow();
    const time = order(r.recordedAt, anchor.recordedAt);
    const when = time < 0 ? 'before' : time > 0 ? 'after' : 'sameTime';
    coverage[when]++;
    found.push({ record: r, when, span });
  }
  found.sort(({ record: a }, { record: b }) => order(a.recordedAt, b.recordedAt) || order(a.id, b.id));
  const total = found.length;
  check(offset === 0 || offset < total);
  const nextOffset = offset + limit < total ? offset + limit : null;
  return { result: { status: reader.empty ? 'noWindow' : !total ? 'none' : offset || nextOffset ? 'partial' : 'ok',
    width, anchor, ...(fromCue && { fromCue: q.fromCue }), total, offset, nextOffset, coverage, matches: found.slice(offset, offset + limit) }, byId };
}

export function sharedText(records, input) {
  return readSharedText(records, input).result;
}
