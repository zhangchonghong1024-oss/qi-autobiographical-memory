// Enumerate every substring placement exclusively in the unmodified fields.
// This oracle never calls the core's search, scoring or tokenization.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { reflect } = await import(pathToFileURL(process.argv[2]));
const samples = [
  ['星海','海鸥'], ['记得','不记得'], ['🏮灯','灯火'], ['aba','baa'], ['pearl','ear'], ['红叶','落雪'],
];
const time = n => new Date(Date.UTC(2036, 3, 9) + n * 1000).toISOString();
let seed = 711291;
const pick = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
const result = { cases: 0, visible: 0, groups: 0, ties: 0, firstOnly: 0, secondOnly: 0,
  together: 0, overlap: 0, split: 0, marks: 0, hidden: 0, horizon: 0 };
function oracle(row, words) {
  const sets = words.map(word => {
    const hits = [];
    for (const [field, value] of [row.text, ...row.cues].entries())
      for (let i = 0; i + word.length <= value.length; i++)
        if (value.slice(i, i + word.length) === word)
          hits.push({ field, start: i, end: i + word.length });
    return hits;
  });
  const joint = new Set();
  let common = false;
  for (const a of sets[0]) for (const b of sets[1]) if (a.field === b.field) {
    common = true;
    if (a.end <= b.start || b.end <= a.start) joint.add(a.field);
  }
  const hit = joint.size ? { text: joint.has(0), cues: [...joint].filter(x => x > 0).map(x => x - 1) } : null;
  const form = hit ? 'together' : common ? 'overlap' :
    sets[0].length && sets[1].length ? 'split' : sets[0].length ? 'firstOnly' : sets[1].length ? 'secondOnly' : null;
  return { row, sets, hit, form };
}
function run(n) {
  const checks = samples[n % samples.length], [x, y] = checks;
  const both = ['星海鸥','不记得','🏮灯火','abaa','pearl','落雪红叶'][n % samples.length];
  const options = [x, y, both, x + ' ' + y, y + x, both + x, '🌸' + both, '花', '未提及', '🤍'];
  const string = () => options[pick(options.length)] + (pick(4) === 0 ? options[pick(options.length)] : '');
  const data = Array.from({ length: 15 }, (_, i) => ({
    scope: 'paper', id: 's' + i, text: string(), kind: pick(3) ? 'speech' : 'judgment',
    speaker: ['self', 'other', 'unknown'][pick(3)],
    cues: [...new Set(Array.from({ length: pick(3) }, string))],
    recordedAt: time(i ? pick(6) : 1),
    state: i && !pick(7) ? 'withdrawn' : 'visible',
  }));
  const knownAt = time(2 + pick(4));
  const visible = data.filter(r => r.state === 'visible' && r.recordedAt <= knownAt);
  result.cases++;
  result.hidden += data.filter(r => r.state !== 'visible').length;
  result.horizon += data.filter(r => r.state === 'visible' && r.recordedAt > knownAt).length;
  result.visible += visible.length;
  const query = { scope: 'paper', ids: ['s0'], knownAt, checks, separately: true };
  const { mentions, coverage, entries } = reflect(data.reverse(), query);
  const rows = visible.map(row => oracle(row, checks));
  assert.equal(coverage.reduce((sum, g) => sum + g.count, 0), rows.filter(e => e.hit).length);
  let groups = 0;
  for (const kind of ['speech','judgment']) for (const speaker of ['self','other','unknown']) {
    const selected = rows.filter(e => e.form && e.row.kind === kind && e.row.speaker === speaker);
    if (!selected.length) continue;
    groups++;
    const group = mentions.find(g => g.kind === kind && g.speaker === speaker);
    for (const key of ['firstOnly','secondOnly','together','split','overlap']) {
      const count = selected.filter(e => e.form === key).length;
      assert.equal(group.counts[key], count);
      result[key] += count;
    }
    for (let i = 0; i < 3; i++) {
      const all = selected.filter(e => i === 2 ? e.hit : e.sets[i].length);
      const at = all.map(e => e.row.recordedAt).sort()[0];
      const ids = all.filter(e => e.row.recordedAt === at).map(e => e.row.id).sort();
      assert.deepEqual(group.earliest[i], ids.length ? { id: ids[0], at, ties: ids.length } : null);
      if (ids.length) assert.ok(entries.some(e => e.record.id === ids[0]));
      if (ids.length > 1) result.ties++;
    }
  }
  assert.equal(mentions.length, groups);
  result.groups += groups;
  for (const { record, hit, appearance } of entries) {
    const e = rows.find(x => x.row.id === record.id);
    assert.deepEqual(hit, e.hit);
    assert.equal(appearance?.form ?? null, e.form);
    if (appearance) {
      for (let i = 0; i < 2; i++) {
        const p = appearance.positions[i];
        if (!e.sets[i].length) { assert.equal(p, null); continue; }
        assert.ok(e.sets[i].some(t => t.start === p.start && t.end === p.end && t.field === p.field));
        result.marks++;
      }
      if (hit) {
        const [a, b] = appearance.positions;
        assert.equal(a.field, b.field);
        assert.ok(a.end <= b.start || b.end <= a.start);
      }
    }
  }
}
for (let n = 0; n < 8192; n++) run(n);
console.log(JSON.stringify(result));
