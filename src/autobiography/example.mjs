// Synthetic, local and deterministic. Run with node example.mjs.
import assert from 'node:assert/strict';
import { recall, citation, checkCitations, evidenceReceipt, checkEvidence } from './index.mjs';

const scope = 'harbor';
const at = d => new Date(Date.UTC(2031, 6, d, 9)).toISOString();
const items = [
  { id: 'a', kind: 'speech', speaker: 'other', text: '我没答应看守码头。', recordedAt: at(1) },
  { id: 'b', kind: 'judgment', speaker: 'self', text: '暂时由我留守。', recordedAt: at(2), sources: ['a'] },
  { id: 'c', kind: 'reflection', speaker: 'self', text: '下周要另找人接替。', recordedAt: at(3), sources: ['b'] },
  { id: 'd', kind: 'speech', speaker: 'other', text: '我现在同意了。', recordedAt: at(4), revises: 'a' },
].map(r => ({ ...r, scope }));

const then = recall(items, { scope, knownAt: at(2), cues: ['码头'] }).matches[0];
const now = recall(items, { scope, cues: ['码头'] }).matches[0];
const review = recall(items, { scope, mode: 'review' });
const cite = citation(then);
const verify = (rows, item) => checkCitations(rows, { scope }, [item]).status;

assert.equal(then.current, true);
assert.equal(now.revision.id, 'd');
assert.deepEqual(review.matches.map(r => r.id), ['c', 'b']);
assert.equal(verify(items, cite), 'historical');
assert.equal(verify(items, { ...cite, text: cite.text.replace('没', '') }), 'unresolved');

const restricted = items.map(r => r.id === 'a' ? { ...r, state: 'withdrawn' } : r);
assert.equal(verify(restricted, cite), 'unresolved');
const earlier = recall(restricted, { scope, knownAt: at(3), mode: 'basis', id: 'c' });
assert.equal(earlier.status, 'none');
console.log('当时的记录', then.text);
console.log('后来的改口', now.revision.text);
console.log('值得重看的两条', review.matches.map(x => x.text));
console.log('今天收回原话后，回到第三天还能交出依赖它的记录吗？', earlier.status);

const after = recall(items, { scope, mode: 'changes', since: at(3) });
const affected = after.matches.filter(m => m.via === 'recheck');
assert.deepEqual(affected.map(m => m.id).sort(), ['b', 'c']);
const branch = recall(items, { scope, mode: 'follow', id: 'a' });
assert.equal(branch.matches.find(m => m.id === 'c').sourceDepth, 2);
assert.equal(branch.matches.find(m => m.id === 'd').sourceDepth, null);
console.log('改口后值得重读的旧判断和反思', affected.map(m => m.text));

const pair = recall(items, { scope, mode: 'compare', parts: [
  { cues: ['码头'], speaker: 'other' },
  { mode: 'revisit', cues: ['谁提过留守？'], favor: 'self', checks: ['留守'] },
] });
assert.equal(pair.parts[0].total, 1);
assert.equal(pair.parts[1].inspection.currentTogether, 1);
assert.ok(pair.matches.some(m => m.id === 'b' && m.hits.some(h => h.part === 2)));
console.log('两问各自的候选数', pair.parts.map(p => p.total));

const days = { scope, mode: 'calendar', unit: 'day', clock: 'recorded', offsetMinutes: 480 };
const index = recall(items, days);
assert.equal(index.activeDays, 4);
const { from, to } = index.periods[2];
const entry = recall(items, { ...days, unit: 'entry', from, to }).matches[0];
assert.equal(entry.id, 'c');
const { receipt } = await evidenceReceipt(items, { scope, knownAt: at(3) }, [entry.id]);
const later = await checkEvidence(items, { scope }, receipt);
assert.equal(later.status, 'matched');
assert.equal(later.entries[0].basisChanged, true);
assert.equal((await checkEvidence(restricted, { scope }, receipt)).status, 'unresolved');
console.log('第三天的字句与来处仍对得上。所依据的旧说法后来有变化吗？', later.entries[0].basisChanged);
