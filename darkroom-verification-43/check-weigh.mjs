// Generated exercises used in development. No person's history is needed.
// Run beside the four *-near*.json files. See README for scope.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const api = pathToFileURL(process.argv[2]);
const { recall, weigh } = await import(api);
const { observeReading, studyReading } = await import(new URL('./calibration.mjs', api));
const strategies = ['revisit', 'weigh', 'review'];
const report = {}, demonstrations = [];
function run(lang) {
  const data = readFileSync(new URL('./' + lang + '-near.json', import.meta.url));
  const { docs, queries } = JSON.parse(data);
  const score = Object.fromEntries(strategies.map(k =>
    [k, { complete: 0, allWanted: 0, anyForbidden: 0, emptyWhenUnanswered: 0, emptyWhenAnswerable: 0 }]));
  const answered = queries.map(([index, question, limit]) => {
    const snippets = docs[index];
    const rows = snippets.map((text, i) => ({ id: 'r' + String(i).padStart(8, '0'), scope: 'case', text,
      speaker: 'other', kind: 'speech', recordedAt: '2000-01-01T00:00:00Z' }));
    const before = structuredClone(rows);
    const asks = { scope: 'case', cues: [question], limit };
    const hits = (list, mode) => (mode === 'revisit' ? recall(list, { ...asks, mode })
      : weigh(list, mode === 'review' ? { ...asks, withStatements: true } : asks));
    const ranked = {};
    for (const mode of strategies) {
      const result = hits(rows, mode);
      if (mode !== 'revisit') {
        assert.equal(result.weighing.answerSupport, 'unassessed');
        assert.deepEqual(result, hits([...rows].reverse(), mode));
      }
      ranked[mode] = result.matches.map(hit => {
        const i = Number(hit.id.slice(1));
        assert.equal(hit.text, snippets[i]);
        return i;
      });
      assert.ok(ranked[mode].length <= limit);
    }
    const view = observeReading(question, snippets);
    assert.deepEqual(rows, before);
    return { ranked, view };
  });
  const { input, labels } = JSON.parse(readFileSync(new URL('./' + lang + '-near-key.json', import.meta.url)));
  assert.equal(createHash('sha256').update(data).digest('hex'), input);
  assert.equal(labels.length, answered.length);
  let blanks = 0;
  labels.forEach(({ wanted, forbid, group }, j) => {
    const { ranked, view } = answered[j];
    demonstrations.push({ wanted, forbid, group: lang + '-' + group, view });
    if (!wanted.length) blanks++;
    for (const mode of strategies) {
      const stats = score[mode], ids = ranked[mode];
      const all = wanted.every(i => ids.includes(i));
      const bad = forbid.some(i => ids.includes(i));
      stats.complete += Number(all && !bad);
      stats.allWanted += Number(all);
      stats.anyForbidden += Number(bad);
      if (!ids.length) stats[wanted.length ? 'emptyWhenAnswerable' : 'emptyWhenUnanswered']++;
    }
  });
  report[lang] = { questions: queries.length, blanks, score };
}
run('zh');
run('en');
// Smoke check only. Names recur in distractors and wording repeats across
// groups. This split says nothing about generalization to new stories.
const first = row => Number(row.group.slice(3)) < 8;
const train = demonstrations.filter(first), check = demonstrations.filter(row => !first(row));
assert.throws(() => studyReading(train, train), /OVERLAP/);
const { weights, fixed, proposal, improved, regressed } = studyReading(train, check);
assert.ok(weights.length === 17 && weights.every(Number.isFinite));
report.exerciseOnly = { train: train.length, check: check.length, fixed, proposal, improved, regressed };
console.log(JSON.stringify(report));
