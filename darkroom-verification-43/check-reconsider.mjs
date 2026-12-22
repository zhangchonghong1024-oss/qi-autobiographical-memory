// Only fictional records. Each additional step is an explicit test choice.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { reflect, meetsReminder } = await import(pathToFileURL(resolve(process.argv[2])));
const scope = 'exhibition';
const date = n => new Date(Date.UTC(2033, 0, 1 + n)).toISOString();
const stats = { stories: 0, reads: 0, selected: 0, closed: 0, suppressed: 0, wordPairs: 0 };
const terms = ['白帆', '雾灯', '铁桥', '木哨', '小屋', '蝉鸣', '海雁'];
const foldTerms = ['OFFer', 'Grove', 'rEef', 'Lamp', 'fErrY', 'route', 'puFFin'];
let state = 98331;
const rand = n => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) >>> 3) % n;
const shuffle = arr => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
for (let trial = 0; trial < 4096; trial++) {
  const n = 2 + rand(6);
  const lexicon = shuffle(trial % 2 ? terms : foldTerms).slice(0, n);
  const targets = shuffle(Array.from({ length: n }, (_, i) => 'record' + i));
  const conditions = lexicon.map((word, i) =>
    ({ id: targets[i], condition: '有同伴愿意核实画面' + i, words: [word] }));
  const line = i => (rand(2) ? '没看到' : '看到') + lexicon[i].toLowerCase() + '，要不要一起看看？';
  const speech = (id, text) => ({ id, scope, speaker: 'other', kind: 'speech', recordedAt: date(0), text });
  const rows = [speech('start', line(0)), speech('side', '旁枝' + line(1))];
  const tentative = [];
  for (const [i, q] of conditions.entries()) {
    tentative[i] = Boolean(rand(2));
    // Decoys in other fields must not trigger a second hop.
    rows.push({ id: q.id, scope, speaker: 'self', kind: 'judgment', recordedAt: date(i + 1),
      text: line((i + 1) % n), cues: [q.condition, lexicon[(i + 2) % n]],
      ...(tentative[i] ? { review: 'tentative' } : {}) });
  }
  const ids = ['start'];
  const inspect = (expected, extra = {}, cases = rows) => {
    const q = { scope, ids, questions: shuffle(conditions), checks: ['旁枝'], ...extra };
    const v = reflect(shuffle(cases), q);
    stats.reads++;
    assert.equal(v.status, 'ok');
    assert.deepEqual(v.leads, expected);
    assert.deepEqual(v.entries.filter(e => e.selected >= 0).map(e => e.record.id), ids);
  };
  inspect([], { knownAt: date(n) });
  inspect([], { questions: [] });
  const first = rows[2];
  inspect([], {}, [...rows, { ...first, id: 'new', recordedAt: date(n + 2), revises: first.id }]);
  for (const state of ['withdrawn', 'hidden']) {
    inspect([], {}, rows.map(r => r.id === first.id ? { ...r, state } : r));
  }
  stats.suppressed += 5;
  for (let i = 0; i < n; i++) {
    inspect([{ from: ids.at(-1), id: targets[i], tentative: tentative[i] }]);
    ids.push(targets[i]); stats.selected++;
  }
  inspect([]); stats.closed++; stats.stories++;
  const eng = foldTerms[trial % foldTerms.length];
  const wide = [...eng].map(c => String.fromCodePoint(c.codePointAt(0) + 65248)).join('');
  for (const prefix of ['', '甲', '，', 'a', '_', 'β', '8']) {
    for (const suffix of ['', '乙', '。', 's', '9', '_', '𐐀']) {
      assert.equal(meetsReminder(eng, prefix + wide + suffix),
        ['', '甲', '，'].includes(prefix) && ['', '乙', '。'].includes(suffix));
      stats.wordPairs++;
    }
  }
}
console.log(JSON.stringify(stats));
