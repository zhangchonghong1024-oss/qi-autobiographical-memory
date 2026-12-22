import assert from 'node:assert/strict';
import test from 'node:test';
import { KINDS, SPEAKERS, instant, project } from './ledger.mjs';

const scope = 'room-a';
const t0 = '2032-03-02T00:00:00.000Z';
const t1 = '2032-03-03T00:00:00.000Z';
const t2 = '2032-03-04T00:00:00.000Z';
const t3 = '2032-03-05T00:00:00.000Z';
const row = (id, patch = {}) => ({
  id, scope, recordedAt: t1, kind: 'speech', speaker: 'self', text: '旧码头周末开放吗？', ...patch,
});
const view = (records, knownAt) => project(records, { scope, knownAt });
const history = data => data.map(r => [r.id, r.current]);
function rejects(records, code, options = { scope }) {
  assert.throws(() => project(records, options), e =>
    e instanceof Error && e.code === code && e.message === code);
}

test('Projection keeps original text, separates clocks, copies fields and ignores array order for causality', () => {
  const first = Object.freeze(row('a', {
    recordedAt: '2032-03-03T08:00:00+08:00', occurredAt: t0, text: '  窗边\n留空。\t',
    cues: Object.freeze(['车厢']), episode: '旅途',
  }));
  const reply = Object.freeze(row('b', { sources: Object.freeze(['a']), replyTo: 'a', speaker: 'other' }));
  const records = Object.freeze([reply, first]);
  const normalized = view(records, t1);
  assert.deepEqual(normalized, [
    { ...reply, occurredAt: null, cues: [], state: 'visible', current: true },
    { ...first, recordedAt: t1, sources: [], state: 'visible', current: true },
  ]);
  normalized[0].text = 'changed';
  normalized[0].sources.length = 0;
  normalized[1].cues.push('later');
  assert.equal(reply.text, '旧码头周末开放吗？');
  assert.deepEqual(reply.sources, ['a']);
  assert.deepEqual(first.cues, ['车厢']);
  assert.ok(Object.isFrozen(SPEAKERS) && Object.isFrozen(KINDS));
  assert.equal(instant('1970-01-01T02:30:00+02:30'), 0);
  assert.equal(instant('2032-02-29T12:23:59.1Z'), Date.UTC(2032, 1, 29, 12, 23, 59, 100));
});

test('Retrospective evidence does not appear on the event day; current respects the requested cutoff', () => {
  const early = row('j', { kind: 'judgment', text: '还没有把握。' });
  const late = row('k', { kind: 'judgment', text: '改走陆路。', recordedAt: t3, revises: 'j',
    sources: ['c'], cues: ['渡口停航'] });
  const report = row('c', { kind: 'report', speaker: 'other', text: '那时潮水封了渡口。',
    occurredAt: t0, recordedAt: t2 });
  const list = [late, early, report];
  assert.deepEqual(view(list, t0), []);
  assert.deepEqual(view(list, t1), view([early]));
  assert.deepEqual(history(view(list, t2)), [['j', true], ['c', true]]);
  assert.deepEqual(history(view(list, t3)), [['k', true], ['j', false], ['c', true]]);
});

test('A revision at the same instant is ordered by its explicit edge; an independent account is preserved', () => {
  const before = row('v1', { kind: 'judgment' });
  const after = row('v2', { kind: 'judgment', revises: 'v1', text: '没开。' });
  const other = row('v3', { kind: 'judgment', speaker: 'other', text: '开了。' });
  const result = view([after, other, before], t1);
  assert.deepEqual(history(result), [['v2', true], ['v3', true], ['v1', false]]);
  assert.equal(result[0].revises, 'v1');
  assert.equal(result[2].text, before.text);
});

test('Hiding a revision or losing its basis cannot authorize fallback to an old view', () => {
  const old = row('old', { kind: 'plan', text: '周末出发。' });
  for (const reason of [{ state: 'hidden' }, { state: 'withdrawn', text: '' }, { sources: ['lost'] }]) {
    const next = row('private-id', { kind: 'plan', text: 'secret', revises: 'old', recordedAt: t3, ...reason });
    const list = [old, next, row('private-note', { text: 'secret', recordedAt: t3, sources: ['private-id'] })];
    assert.deepEqual(history(view(list, t2)), [['old', true]]);
    const seen = view(list);
    assert.deepEqual(history(seen), [['old', false]]);
    assert.doesNotMatch(JSON.stringify(seen), /private|secret|lost/);
  }
});

test('All source types obey present permission even on retrospective reads', () => {
  for (const state of ['hidden', 'withdrawn']) {
    const first = row('blocked', { state });
    const direct = row('direct', { replyTo: first.id });
    const revision = row('rev', { revises: direct.id, recordedAt: t2 });
    const cited = row('cited', { kind: 'inference', sources: ['ok', 'rev'], recordedAt: t3 });
    const ok = row('ok', { speaker: 'other', kind: 'hearsay' });
    const list = [cited, revision, direct, first, ok];
    for (const t of [t1, t2, t3]) assert.deepEqual(view(list, t), view([ok]));
    assert.deepEqual(view(list.filter(r => r !== first)), view([ok]));
    // A distinct row with the same words is not a descendant.
    assert.equal(view(list)[0].text, first.text);
  }
});

test('Every mask and cutoff in a small converging graph agree with an explicit truth table', () => {
  const full = [
    row('a'),
    row('b', { speaker: 'other', replyTo: 'a' }),
    row('c', { kind: 'plan', sources: ['a', 'b'], recordedAt: t2 }),
    row('d', { speaker: 'system', kind: 'event', recordedAt: t2 }),
    row('e', { kind: 'plan', revises: 'c', sources: ['d'], recordedAt: t3 }),
    row('f', { kind: 'reflection', sources: ['b', 'e'], recordedAt: t3 }),
  ];
  for (let mask = 0; mask < 3 ** full.length; mask++) {
    const list = full.map((r, i) => ({
      ...r, state: ['visible', 'hidden', 'withdrawn'][Math.floor(mask / (3 ** i)) % 3],
    }));
    const [a, b, c, d, e, f] = list.map(r => r.state === 'visible');
    for (const t of [t1, t2, t3]) {
      const shown = [a, a && b, a && b && c, d, a && b && c && d && e, a && b && c && d && e && f];
      const expected = full.filter((r, i) => shown[i] && r.recordedAt <= t)
        .map(r => [r.id, r.id !== 'c' || t < t3]);
      assert.deepEqual(history(view(list, t)), expected);
    }
  }
});

test('Invalid timestamp, ambiguous authorship, missing authority or malformed fields fail closed without text', () => {
  for (const value of [null, '', '2032-03-03', '2032-03-03T12:00:00', '2032-12-31T24:00:00Z',
    '2032-02-31T00:00:00+08:00', '2031-02-29T00:00:00Z', '2032-03-03T12:00:01-00:00',
    '2032-03-03T12:00:01+14:01', '2032-03-03T12:00:01.0009Z', 0, {}, true]) {
    rejects([row('a', { recordedAt: value })], 'LEDGER_TIME');
    rejects([], 'LEDGER_TIME', { scope, knownAt: value });
    assert.throws(() => instant(value), { code: 'LEDGER_TIME' });
  }
  rejects([], 'LEDGER_ID', {});
  rejects([], 'LEDGER_FIELD', { scope, knowAt: t1 });
  rejects([row('a'), row('b', { scope: 'private' })], 'LEDGER_SCOPE');
  rejects([row('a'), row('a', { state: 'hidden' })], 'LEDGER_DUPLICATE_ID');
  rejects([row('x', { status: 'hidden' })], 'LEDGER_FIELD');
  rejects([row('x', { state: undefined })], 'LEDGER_STATE');
  rejects([row('x', { text: '  ' })], 'LEDGER_TEXT');
  rejects([row('x', { speaker: 'guessed' })], 'LEDGER_ROLE');
  rejects([row('x', { kind: 'guess' })], 'LEDGER_ROLE');
  rejects([row('x\nsecret')], 'LEDGER_ID');
  rejects([row('x', { episode: '' })], 'LEDGER_ID');
  rejects([row('x', { sources: 'a' })], 'LEDGER_ARRAY');
  rejects([row('x', { cues: ['a', 'a'] })], 'LEDGER_DUPLICATE_TOKEN');
  rejects([row('x', { sources: new Array(1) })], 'LEDGER_ARRAY');
  rejects([row('x', { occurredAt: t2 })], 'LEDGER_CAUSALITY');
  const getter = Object.defineProperty(row('a'), 'state', { get() { throw Error('secret'); } });
  rejects([getter], 'LEDGER_FIELD');
  assert.deepEqual(view([row('__proto__')])[0].id, '__proto__');
});

test('Corrupt chains reject the snapshot rather than select a convenient head', () => {
  rejects([row('a', { revises: 'a' })], 'LEDGER_CYCLE');
  rejects([row('a', { sources: ['b'] }), row('b', { replyTo: 'a', state: 'hidden' })], 'LEDGER_CYCLE');
  rejects([row('a'), row('b', { revises: 'a' }), row('c', { revises: 'a' })], 'LEDGER_BRANCH');
  rejects([row('a'), row('b', { revises: 'a', speaker: 'other' })], 'LEDGER_REVISION');
  rejects([row('a'), row('b', { revises: 'a', kind: 'report' })], 'LEDGER_REVISION');
  rejects([row('a', { kind: 'report' }), row('b', { replyTo: 'a' })], 'LEDGER_REPLY');
  for (const patch of [{ replyTo: 'a' }, { revises: 'a' }, { sources: ['a'] }]) {
    rejects([row('a', { recordedAt: t2 }), row('b', patch)], 'LEDGER_CAUSALITY');
  }
});

test('A long reverse-ordered dependency chain needs no recursive call stack', () => {
  const count = 12000;
  const list = Array.from({ length: count }, (_, n) => row(String(n), n ? { sources: [String(n - 1)] } : {})).reverse();
  assert.equal(view(list).length, count);
  list.at(-1).state = 'withdrawn';
  assert.deepEqual(view(list), []);
});

test('Declared frames stay local. Only premise paths contribute to the effective frame', async () => {
  const { FRAMES } = await import('./index.mjs');
  assert.deepEqual(FRAMES, ['recalled', 'imagined', 'hypothetical', 'dreamed', 'reported', 'mixed', 'unknown']);
  assert.ok(Object.isFrozen(FRAMES));
  const terms = FRAMES.map(frame => row(frame, { frame }));
  const linked = [
    row('plain'), row('plain2', { sources: ['plain'] }),
    row('a', { frame: 'recalled', sources: ['recalled'] }),
    row('b', { frame: 'recalled', sources: ['recalled', 'imagined'] }),
    row('c', { frame: 'recalled', sources: ['a', 'b'] }),
    row('d', { frame: 'recalled', sources: ['plain'] }),
    row('e', { sources: ['d'] }),
    row('f', { frame: 'imagined', sources: ['e'] }),
    row('g', { frame: 'reported', replyTo: 'recalled' }),
    row('h', { frame: 'recalled', quotes: ['reported', 'imagined'] }),
    row('i', { frame: 'dreamed', revises: 'hypothetical' }),
    row('j', { frame: 'reported', replyTo: 'recalled', sources: ['recalled'] }),
    row('k', { frame: 'unknown', sources: ['mixed'] }),
    row('l', { frame: 'recalled', sources: ['unknown'] }),
  ];
  const expected = [...FRAMES, undefined, undefined, 'recalled', 'mixed', 'mixed', 'unknown', 'unknown',
    'mixed', 'reported', 'recalled', 'dreamed', 'mixed', 'mixed', 'unknown'];
  const records = [...terms, ...linked];
  const ordered = view(records);
  assert.deepEqual(ordered.map(r => r.basisFrame), expected);
  assert.deepEqual(view(records.toReversed()).reverse(), ordered);
  assert.deepEqual(view(linked.slice(0, 2)), ordered.slice(7, 9));
  assert.equal(ordered.find(x => x.id === 'c').frame, 'recalled');
  assert.equal('frame' in ordered.find(x => x.id === 'e'), false);
  assert.equal('basisFrame' in ordered.find(x => x.id === 'plain2'), false);
  for (const frame of [undefined, null, 'real', ' imagined', {}, ['recalled']])
    rejects([row('x', { frame })], 'LEDGER_FRAME');
  rejects([row('x', { basisFrame: 'recalled' })], 'LEDGER_FIELD');
  rejects([Object.defineProperty(row('x'), 'frame', { enumerable: true, get() { assert.fail(); } })], 'LEDGER_FIELD');
  const hidden = view(records.map(x => x.id === 'imagined' ? { ...x, state: 'withdrawn' } : x));
  assert.ok(!hidden.some(x => ['imagined', 'b', 'c', 'h'].includes(x.id)));
});
