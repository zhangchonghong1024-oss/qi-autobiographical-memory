// Independent oracle. Build every interval, remove each endpoint to check
// minimality, then compare original ids, windows, offsets and pagination.
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { recall } = await import(pathToFileURL(process.argv[2]));
const date = n => new Date(Date.UTC(2035, 4, 3) + n).toISOString();
const terms = ['🏮灯笼', '贝壳', '琥珀', '白帆'];
const row = (i, mask, ms = i * 1000, episode = 'quay') => ({
  id: 's' + String(i).padStart(5, '0'), scope: 'shore', kind: 'speech',
  recordedAt: date(ms), episode, speaker: mask & 16 ? 'self' : 'other',
  text: '风' + terms.filter((_, bit) => mask & (1 << bit)).join('\n') + '声'
});
const visible = (a, q) => q.cues.some(t => a.text.includes(t)) && (!q.speaker || a.speaker === q.speaker)
  && (!q.from || a.recordedAt >= q.from) && (!q.to || a.recordedAt <= q.to);
function oracle(rows, q) {
  const list = [];
  const stamps = rows.map(a => a.recordedAt);
  for (let i = 0; i < rows.length; i++) {
    for (let j = i; j < rows.length; j++) {
      const span = rows.slice(i, j + 1);
      const ms = Date.parse(stamps[j]) - Date.parse(stamps[i]);
      if (ms > 300000 || i !== j && span.some(x => x.episode !== rows[i].episode ||
        stamps.indexOf(x.recordedAt) !== stamps.lastIndexOf(x.recordedAt))) continue;
      function covers(set, both) {
        const hits = set.filter(x => visible(x, q));
        return (!both || new Set(hits.map(x => x.speaker)).size === 2) &&
          q.cues.every(term => hits.some(x => x.text.includes(term)));
      }
      const hit = span.filter(x => visible(x, q));
      const useful = [false, true].some(both => covers(span, both) &&
        !covers(span.slice(1), both) && !covers(span.slice(0, -1), both));
      if (useful) list.push({ ms, hit, twoSides: new Set(hit.map(x => x.speaker)).size === 2 });
    }
  }
  list.sort((a, b) => a.ms - b.ms || b.hit.at(-1).recordedAt.localeCompare(a.hit.at(-1).recordedAt) ||
    a.hit.at(-1).id.localeCompare(b.hit.at(-1).id));
  const slot = list.findIndex(x => x.twoSides);
  if (slot > 1) list.splice(1, 0, list.splice(slot, 1)[0]);
  return list;
}
const result = { exhaustive: 0, generated: 0, spans: 0, twoSides: 0, mentions: 0, pageReads: 0,
  empty: 0, multi: 0, overlap: 0, large: 0 };
function check(rows, n, options, detailed) {
  const q = { scope: 'shore', mode: 'timeline', clock: 'recorded', cues: terms.slice(0, n), ...options };
  const expected = oracle(rows, q);
  const actual = [], items = expected.flatMap(x => x.hit);
  const input = detailed ? [...rows].reverse() : rows;
  for (let offset = 0; offset !== null;) {
    const p = recall(input, { ...q, offset, limit: detailed ? 1 + (result.pageReads % 4) : 100 });
    result.pageReads++;
    assert.equal(p.windows, expected.length);
    assert.equal(p.total, items.length);
    assert.equal(p.offset, actual.length);
    actual.push(...p.matches);
    offset = p.nextOffset;
  }
  assert.deepEqual(actual.map(x => x.id), items.map(r => r.id));
  let at = 0;
  for (const [position, group] of expected.entries()) {
    const { hit, ms, twoSides } = group;
    result.spans++;
    result.twoSides += Number(twoSides);
    for (const [index, r] of hit.entries()) {
      const entry = actual[at++];
      assert.equal(r.text, entry.text);
      assert.equal(r.speaker, entry.speaker);
      assert.deepEqual(entry.window, { number: position + 1, item: index + 1, hits: hit.length,
        ms, twoSides, start: hit[0].recordedAt, end: hit.at(-1).recordedAt });
      const present = q.cues.flatMap((t, cue) => {
        const start = r.text.indexOf(t);
        return start < 0 ? [] : [{ cue, start, end: start + t.length }];
      });
      assert.deepEqual(entry.locations, present);
    }
  }
  result.mentions += items.length;
  if (expected.length === 0) result.empty++;
  if (expected.length > 1) result.multi++;
  if (new Set(items).size < items.length) result.overlap++;
}
for (let v = 0; v < 8 ** 5; v++) {
  const rows = Array.from({ length: 5 }, (_, i) => {
    const state = (v >> (3 * i)) & 7;
    return row(i, (state & 3) + (state & 4 ? 16 : 0));
  });
  check(rows, 2, {}, false);
  result.exhaustive++;
}
let seed = 5368021;
function pick(n) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 4294967296 * n); }
for (let trial = 0; trial < 8192; trial++) {
  const rows = [];
  let ms = 0, book = 0;
  const size = 3 + pick(11);
  for (let i = 0; i < size; i++) {
    if (pick(7) === 0) book++;
    ms += [0, 1, 2, 500, 1000, 7000, 300000, 300001][pick(8)];
    rows.push(row(i, pick(32), ms, 's' + book));
  }
  check(rows, 2 + pick(3), { speaker: [undefined, undefined, 'self', 'other'][pick(4)],
    from: rows[pick(2)].recordedAt, to: rows[size - 1 - pick(2)].recordedAt }, true);
  result.generated++;
}
const many = Array.from({ length: 32768 }, (_, i) => row(i, i % 2 ? 1 : 18, i));
const q = { scope: 'shore', mode: 'timeline', clock: 'recorded', cues: terms.slice(0, 2) };
const last = recall(many, { ...q, offset: 65533 });
assert.equal(last.windows, 32767);
assert.equal(last.total, 65534);
assert.equal(last.matches[0].id, many[1].id);
assert.equal(last.nextOffset, null);
result.large = many.length;
console.log(JSON.stringify(result));
