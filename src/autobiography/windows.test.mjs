import test from 'node:test';
import assert from 'node:assert/strict';
import { recall } from './index.mjs';
import { readWithIndex } from './recall.mjs';

const stamp = n => new Date(Date.UTC(2034, 3, 9) + n).toISOString();
const item = (id, text, ms, extra) => ({ scope: 'wharf', id, speaker: 'other',
  recordedAt: stamp(ms), kind: 'speech', text, ...extra });
const query = { scope: 'wharf', mode: 'timeline', clock: 'recorded', cues: ['风铃', '贝壳'] };
const find = (rows, opts) => recall(rows, { ...query, ...opts });
const ids = page => page.matches.map(row => row.id);

test('a dated interval is neither a reply nor a continuous quotation', () => {
  const rows = [item('a', '风铃还在。', 0), ...Array.from({ length: 31 }, (_, i) =>
    item('s' + i, '无关的话', i + 1)), item('b', '🌊贝壳送人了。', 300000, { speaker: 'self' })];
  const before = structuredClone(rows), p = find(rows);
  assert.equal(p.windows, 1);
  assert.equal(p.total, 2);
  assert.deepEqual(ids(p), ['a', 'b']);
  assert.deepEqual(p.matches[1].window, { number: 1, item: 2, hits: 2, twoSides: true, ms: 300000,
    start: stamp(0), end: stamp(300000) });
  assert.deepEqual(p.matches[1].locations, [{ cue: 1, start: 2, end: 4 }]);
  assert.equal(p.matches[1].replyTo, undefined);
  assert.deepEqual(find([...rows].reverse()), p);
  for (const options of [{ from: stamp(1) }, { to: stamp(299999) }, { knownAt: stamp(299999) },
    { speaker: 'self' }, { speaker: 'other' }]) assert.equal(find(rows, options).total, 0);
  assert.deepEqual(find(rows, { from: stamp(0), to: stamp(300000) }), p);
  assert.deepEqual(rows, before);
  assert.equal(find([...rows.slice(0, -1), item('b', '贝壳', 300001)]).total, 0);
  assert.equal(recall(rows, { scope: 'wharf', mode: 'find', cues: query.cues }).total, 0);
});

test('one speaker repeating both words must not displace the other speaker', () => {
  const rows = [item('a', '你找到风铃了吗？', 0),
    item('b', '贝壳在岸边，风铃没找到。', 1200, { speaker: 'self' }),
    item('c', '以后再去捡贝壳和听风铃。', 800000, { speaker: 'other' })];
  const x = find(rows);
  assert.equal(x.windows, 3);
  assert.deepEqual(ids(x), ['c', 'a', 'b', 'b']);
  assert.deepEqual(x.matches.map(r => r.window.twoSides), [false, true, true, false]);
  assert.deepEqual(ids(find(rows, { speaker: 'self' })), ['b']);
  assert.deepEqual(ids(find(rows, { speaker: 'other' })), ['c']);
  assert.deepEqual(ids(find(rows, { knownAt: stamp(600) })), []);
  const all = [];
  for (let offset = 0; offset !== null;) {
    const page = find(rows, { limit: 1, offset });
    all.push(...page.matches);
    assert.equal(page.status, 'partial');
    offset = page.nextOffset;
  }
  assert.deepEqual(all, x.matches);
  assert.throws(() => find(rows, { offset: x.total }), /Invalid/);
});

test('only irreducible spans, including overlap, and literal first positions', () => {
  const rows = ['风铃', '风铃', '贝壳', '海星和海星', '椰树', '风铃', '贝壳'].map((t, i) => item(String(i), t, i));
  const req = { cues: [...query.cues, '海星', '椰树'], limit: 20 };
  const x = find(rows, req);
  assert.equal(x.windows, 3);
  assert.deepEqual(ids(x), ['3', '4', '5', '6', '2', '3', '4', '5', '1', '2', '3', '4']);
  for (const row of x.matches) for (const l of row.locations) {
    assert.equal(row.text.slice(l.start, l.end), req.cues[l.cue]);
    assert.equal(l.start, row.text.indexOf(req.cues[l.cue]));
  }
  assert.equal(find([item('a', '贝壳', 0, { cues: ['风铃'] })]).total, 0);
  assert.equal(find([item('a', '风', 0), item('b', '铃和贝壳', 1)]).total, 0);
});

test('ties, relays, distinct episodes, changes of account and review states bound the search', () => {
  const a = item('a', '风铃', 0), b = item('b', '贝壳', 2);
  const barrier = item('c', '不是线索', 1, { speaker: 'self' });
  for (const part of [{ ...barrier, recordedAt: a.recordedAt }, { ...barrier, recordedAt: b.recordedAt },
    { ...barrier, episode: 'away' }, { ...barrier, review: 'tentative' }]) {
    assert.equal(find([a, part, b], { speaker: 'other' }).total, 0);
  }
  for (const f of ['imagined', 'unknown', 'mixed', 'dreamed'])
    assert.equal(find([{ ...a, frame: 'recalled' }, { ...b, frame: f }]).total, 0);
  assert.equal(find([{ ...a, episode: 'one' }, { ...b, episode: 'two' }]).total, 0);
  assert.equal(find([a, { ...b, state: 'withdrawn' }]).total, 0);
  assert.equal(find([a, { ...b, sources: ['c'] }, { ...barrier, state: 'hidden' }]).total, 0);
  assert.throws(() => find([{ ...a, scope: 'foreign' }, b]), /LEDGER_SCOPE/);
  for (const id of ['a', 'b', 'c'])
    assert.equal(readWithIndex([a, barrier, b], { ...query, speaker: 'other' }, undefined, new Set([id])).result.total, 0);
  const same = item('one', '贝壳和风铃', 0);
  assert.deepEqual(ids(find([same, a, b])), ['one']);
  assert.equal(find([a, { ...b, kind: 'judgment' }]).total, 0);
});

test('time words require an explicit recorded clock and distinct literals', () => {
  const rows = [item('a', '风铃和贝壳', 0)];
  for (const bad of [{ clock: 'occurred' }, { clock: undefined }, { mode: 'context' }, { id: 'a' },
    { episode: 's' }, { kind: 'speech' }, { checks: ['风铃'] }, { cues: ['风铃'] }, { cues: ['风铃', '风铃'] },
    { cues: ['风铃', '贝壳', '海星', '椰树', '落日'] }, { cues: ['风铃', '贝'] },
    { currentOnly: false }, { from: stamp(8), to: stamp(4) }])
    assert.throws(() => find(rows, bad));
  let touched = false;
  const cues = ['风铃', '贝壳'];
  Object.defineProperty(cues, '0', { enumerable: true, get() { touched = true; } });
  assert.throws(() => find(rows, { cues }));
  assert.equal(touched, false);
});
