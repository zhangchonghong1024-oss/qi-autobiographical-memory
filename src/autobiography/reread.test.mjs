import assert from 'node:assert/strict';
import test from 'node:test';
import { recallByMeaning, recall } from './index.mjs';
import { checkWire, inputFor, segments } from './bge-text.mjs';
import { localRereading } from './bge-cpu.mjs';
const scope = 'house';
const stamp = n => new Date(Date.UTC(2031, 11, 4, 3, 0, n)).toISOString();
const doc = (i, text, extra) => ({ id: 'p' + i, scope, recordedAt: stamp(i), kind: 'speech', speaker: 'other', text, ...extra });
const cues = ['留下的旧伞'];
const q = { scope, cues, limit: 32 };
const unit = () => Float32Array.of(1, 0);
const all = ({ passages }) => ({ question: unit(), passages: passages.map(unit) });
const unknown = ({ passages }) => ({ question: null, passages: passages.map(() => null) });
const equal = ({ passages }) => new Float64Array(passages.length).fill(0.4);
const ids = r => r.matches.map(m => m.id);

test('变动字样只作二次筛选，不替人解释条件和否定，也不能从提问或其他人处借词', () => {
  const data = [
    doc(1, '海报改为周二'), doc(2, '🍃我没说取消海报。'),
    doc(3, '如果改为周四，海报另印。'), doc(4, '海报周日用新版。'),
    doc(5, '海报', { cues: ['换成'] }), doc(6, '取消', { replyTo: 'p5' }),
    doc(7, '改成新海报', { speaker: 'self' }), doc(8, '海报后来如何', { state: 'hidden' }),
  ];
  const request = { ...q, cues: ['海报取消了吗'], recordedAfter: stamp(1), speaker: 'other',
    changeWords: true, checks: ['海报'] };
  const seen = [];
  const watch = f => arg => { seen.push(arg.passages); return f(arg); };
  const page = recallByMeaning(data, request, watch(all), watch(equal));
  assert.deepEqual(ids(page), ['p3', 'p2']);
  assert.deepEqual(page.meaning.literal, { scanned: 5, counts: [4], together: 4 });
  assert.deepEqual(page.meaning.changeWords, { scanned: 4, matching: 2 });
  assert.deepEqual(seen, [[data[2].text, data[1].text], [data[2].text, data[1].text]]);
  assert.deepEqual(page.matches.map(r => r.text.slice(r.changePosition.start, r.changePosition.end)), ['改为', '取消']);
  const stop = () => assert.fail('empty query called the reader');
  assert.deepEqual(ids(recallByMeaning(data, { ...request, recordedAfter: stamp(3) }, stop, stop)), []);
  const { recordedAfter, ...early } = request;
  assert.throws(() => recallByMeaning(data, early, stop), { code: 'QUERY' });
  for (const changeWords of [false, 'true', undefined]) {
    assert.throws(() => recallByMeaning(data, { ...request, changeWords }, stop), { code: 'QUERY' });
  }
  const { changeWords, ...full } = request;
  assert.deepEqual(ids(recallByMeaning(data, full, all, equal)), ['p5', 'p4', 'p3', 'p2']);
});

test('后来记入的原件才参与两次编码，原句仍能核引用，事件发生时间单独筛选', () => {
  const data = [
    doc(1, '旧路边'), doc(2, '起点原话'), doc(3, '同刻', { recordedAt: stamp(2) }),
    doc(4, '迟到的伞', { occurredAt: stamp(1), replyTo: 'p2' }),
    doc(5, '后话', { occurredAt: stamp(2) }), doc(6, '越界'), doc(7, '私下', { state: 'hidden' }),
  ];
  const request = { ...q, recordedAfter: '2031-12-04T11:00:02+08:00', knownAt: stamp(5) };
  const log = [];
  const first = batch => { log.push(batch.passages); return all(batch); };
  const last = batch => { log.push(batch.passages); return equal(batch); };
  const run = opts => recallByMeaning(data, { ...request, ...opts }, first, last);
  assert.deepEqual(ids(run()), ['p5', 'p4']);
  assert.deepEqual(log, [['后话', '迟到的伞'], ['后话', '迟到的伞']]);
  assert.deepEqual(ids(run({ from: stamp(1), to: stamp(1), clock: 'occurred' })), ['p4']);
  assert.deepEqual(ids(run({ to: stamp(2), clock: 'recorded' })), []);
  assert.deepEqual(ids(run({ knownAt: stamp(2) })), []);
  const blocked = data.map(r => r.id === 'p2' ? { ...r, state: 'hidden' } : r);
  assert.deepEqual(ids(recallByMeaning(blocked, request, all, equal)), ['p5']);
  for (const recordedAfter of [undefined, 0, null, '2031-12-04', '2031-13-01T00:00:00Z']) {
    assert.throws(() => run({ recordedAfter }), { code: 'QUERY' });
  }
  assert.throws(() => recall(data, { ...request, mode: 'revisit' }), { code: 'QUERY' });
});

test('先投影一次，细读看不到禁读、隔离、被替换、未来、引用失效和其他说话人的内容', () => {
  const data = [
    doc(1, '留下的旧伞'), doc(2, '只还了伞把', { revises: 'p1' }),
    doc(3, '红伞', { state: 'hidden' }), doc(4, '引用红伞', { replyTo: 'p3' }),
    doc(5, '转引', { sources: ['p4'] }), doc(6, '别的声音', { speaker: 'self' }),
    doc(7, '给自己留的解释', { kind: 'judgment' }), doc(8, '晚来的话'),
  ];
  const record = [];
  const trace = fields => {
    assert.ok(Object.isFrozen(fields) && Object.isFrozen(fields.passages));
    assert.deepEqual(Object.keys(fields).sort(), ['passages', 'question']);
    assert.equal(fields.question, cues[0]);
    record.push(fields.passages);
    return equal(fields);
  };
  const ask = extra => recallByMeaning(data, { ...q, knownAt: stamp(7), speaker: 'other', ...extra }, all, trace);
  assert.deepEqual(ids(ask()), ['p2']);
  assert.deepEqual(ids(ask({ knownAt: stamp(1) })), ['p1']);
  assert.deepEqual(ids(ask({ from: stamp(3), clock: 'recorded' })), []);
  data[0].state = 'withdrawn';
  assert.deepEqual(ids(ask()), []);
  assert.deepEqual(ids(ask({ knownAt: stamp(1) })), []);
  assert.throws(() => ask({ scope: 'elsewhere' }));
  assert.deepEqual(record, [['只还了伞把'], cues]);
});

test('两条入围途径并列，每边上限 32，不让提示控制编码器', () => {
  const data = Array.from({ length: 140 }, (_, i) => doc(i, i < 64 ? '留下的旧伞' + i : '灯芯' + i));
  const words = recall(data, { ...q, mode: 'revisit' });
  const small = recallByMeaning(data, q, all);
  const expected = new Set([...words.matches, ...small.matches].map(x => x.text));
  assert.equal(expected.size, 64);
  const order = batch => {
    assert.deepEqual(new Set(batch.passages), expected);
    return Float32Array.from(batch.passages, s => s === words.matches[0].text ? 0.92 : 0.3);
  };
  const page = recallByMeaning(data.toReversed(), q, all, order);
  assert.equal(page.meaning.candidates, 64);
  assert.equal(page.meaning.reread, 64);
  assert.equal(page.meaning.truncated, true);
  assert.equal(page.meaning.answerSupport, 'unassessed');
  assert.equal(page.matches[0].id, words.matches[0].id);
  assert.equal(page.total, 32);
  assert.deepEqual(ids(recallByMeaning(data, q, unknown, equal)).sort(), ids(words).sort());
  for (const opt of [{ path: 'foo' }, { reread: true }, { encoder: all }]) {
    assert.throws(() => recallByMeaning(data, { ...q, ...opt }, all, order));
  }
});

test('不同正文只读一次，同文原件不合并，翻页次序稳定', () => {
  const data = Array.from({ length: 48 }, (_, i) => doc(i, i % 2 ? '留下的旧伞' : '长信' + i));
  let visits = 0;
  const score = fields => {
    assert.equal(new Set(fields.passages).size, fields.passages.length);
    visits++;
    return equal(fields);
  };
  const first = recallByMeaning(data, q, all, score);
  assert.equal(first.meaning.reread, 25);
  assert.equal(first.total, 32);
  assert.equal(new Set(ids(first)).size, 32);
  assert.equal(new Set(first.matches.slice(0, 25).map(x => x.text)).size, 25);
  const read = [];
  for (let offset = 0; offset !== null;) {
    const r = recallByMeaning(data.toReversed(), { ...q, offset, limit: 3 }, all, score);
    read.push(...ids(r));
    offset = r.nextOffset;
  }
  assert.deepEqual(read, ids(first));
  assert.equal(visits, 12);
});

test('无候选不唤起二读，零分不凑数，失败不偷换成首轮顺序', () => {
  const d = [doc(1, '庭院里只有雨')];
  assert.equal(recallByMeaning(d, q, unknown, () => assert.fail()).total, 0);
  for (const v of [0, -0.1]) assert.equal(recallByMeaning(d, q, all, () => Float64Array.of(v)).total, 0);
  for (const v of [null, {}, [1], Float32Array.of(), Float32Array.of(1, 0),
    Float32Array.of(2), Float64Array.of(NaN), Float64Array.of(Infinity)]) {
    assert.throws(() => recallByMeaning(d, q, all, () => v), /MEANING_VECTORS/);
  }
  assert.throws(() => recallByMeaning(d, q, all, () => { throw new Error('stop'); }), /stop/);
  assert.throws(() => localRereading('.', '.'), /REREAD_PACK_INVALID/);
});

test('分段保留所有词元，重叠区横跨句界，每段上限包含前缀和首尾', () => {
  for (const lead of [[], [43, 44], Array(24).fill(103)]) {
    for (const length of [0, 1, 445, 485, 487, 509, 510, 511, 512, 552, 999, 3456, 16005]) {
      const ids = Array.from({ length }, (_, i) => i);
      const windows = segments(ids, lead);
      const found = [];
      for (const [i, piece] of windows.entries()) {
        assert.ok(piece.length <= 512);
        assert.deepEqual(piece.slice(0, lead.length + 1), [101, ...lead]);
        assert.equal(piece.at(-1), 102);
        const body = piece.slice(1 + lead.length, -1);
        if (i) assert.deepEqual(found.slice(-64), body.slice(0, 64));
        found.push(...body.slice(i ? 64 : 0));
      }
      assert.deepEqual(found, ids);
    }
  }
  const fake = s => Array(s.length).fill(3);
  assert.doesNotThrow(() => checkWire(inputFor(fake, '一个问题', ['甲'.repeat(4000), '乙'])));
  assert.throws(() => inputFor(fake, '一个问题', ['甲'.repeat(18000), '乙'.repeat(18000)]), /REREAD_LIMIT/);
  for (const piece of [[1], [101, -1, 102], [101, 1.2, 102], [101, 21128, 102], Array(513).fill(101)]) {
    assert.throws(() => checkWire([[[101, 102]], [piece]]));
  }
});

test('先核本条正文再交给两路，分散在提示、引用、两封信或两次修订均不算', () => {
  const a = doc(1, '石桥', { cues: ['旧伞'] });
  const b = doc(2, '旧伞', { replyTo: a.id });
  const data = [a, b, doc(3, '石桥旧伞', { state: 'hidden' }), doc(4, '石桥的旧伞', { speaker: 'self' }),
    doc(5, '石桥上有旧伞'), doc(6, '我只见过桥', { revises: 'p5' }),
    doc(7, '🍃石桥。不是那把旧伞。后来才见到旧伞。')];
  const base = { ...q, speaker: 'other', checks: ['石桥', '旧伞'] };
  const parked = () => assert.fail();
  const none = recallByMeaning(data, { ...base, knownAt: stamp(6) }, parked, parked);
  assert.deepEqual(none.meaning.literal, { scanned: 3, together: 0, counts: [1, 1] });
  assert.equal(none.total, 0);
  for (const checks of [[], null, [''], ['石桥', '石桥'], ['a', 'b', 'c', 'd', 'e'],
    Object.defineProperty([], 0, { enumerable: true, get: parked })]) {
    assert.throws(() => recallByMeaning(data, { ...base, checks }, parked, parked), { code: 'QUERY' });
  }
  const seen = [];
  const watch = f => batch => { seen.push(batch.passages); return f(batch); };
  const hit = recallByMeaning(data, base, watch(all), watch(equal));
  assert.deepEqual(seen, [[data.at(-1).text], [data.at(-1).text]]);
  assert.deepEqual(hit.meaning.literal, { scanned: 4, together: 1, counts: [2, 2] });
  assert.deepEqual(ids(hit), ['p7']);
  const [one] = hit.matches;
  assert.deepEqual(one.literalPositions, [{ start: 2, end: 4 }, { start: 9, end: 11 }]);
  assert.deepEqual(one.literalPositions.map(x => one.text.slice(x.start, x.end)), base.checks);
  const old = recallByMeaning(data, { ...base, knownAt: stamp(5) }, all);
  assert.deepEqual(ids(old), ['p5']);
  const alt = recallByMeaning(data, { ...base, checks: ['石桥', '桥'] }, all);
  assert.equal(alt.meaning.literal.together, 2);
});

test('变动字样只作字面核对，可再限同字。不同语言、重叠、异体、引语和撤回各自保留边界', () => {
  const data = [
    doc(1, '起点'), doc(2, '🍃昨天北山借书处取消周五值班'),
    doc(3, '如果北山借书处改为审批制呢'), doc(4, '为南山改口。'),
    doc(5, '🙂𠀀南苑小路取消通行'), doc(6, 'They changed Pianos.'),
    doc(7, 'They changed Piano.'), doc(8, 'piano was replaced.'),
    doc(9, 'They changed Piano_3.'), doc(10, '北山借书处改为预约', { state: 'hidden' }),
    doc(11, '北山借书处本周停业。'), doc(12, '上次说北山借书处改了，那是别人说的。'),
    doc(13, '北山，借书处改了。'), doc(14, '钢琴课取消了'),
  ];
  const ask = { ...q, cues: ['我管北山借书处，也走𠀀南苑小。Piano 钢琴课。'],
    recordedAfter: stamp(1), changeWords: 'shared' };
  const seen = [];
  const watch = f => arg => { seen.push(arg.passages); return f(arg); };
  const page = recallByMeaning(data, ask, watch(all), watch(equal));
  const want = ['p12', 'p7', 'p5', 'p3', 'p2'];
  assert.deepEqual(ids(page), want);
  assert.deepEqual(page.meaning.changeWords, { scanned: 12, marked: 11, matching: 5 });
  const texts = want.map(id => data.find(d => d.id === id).text);
  assert.deepEqual(seen, [texts, texts]);
  assert.deepEqual(page.matches.map(h => h.text.slice(h.sharedPosition.start, h.sharedPosition.end)),
    ['北山借书', 'Piano', '𠀀南苑小', '北山借书', '北山借书']);
  assert.deepEqual(page.matches[2].sharedPosition, { start: 2, end: 7 });
  assert.deepEqual(page.matches.at(-1).sharedPosition, { start: 4, end: 8 });
  const small = opts => recallByMeaning(data, { ...ask, ...opts }, all, equal);
  assert.deepEqual(ids(small({ checks: ['取消'] })), ['p5', 'p2']);
  assert.deepEqual(ids(small({ limit: 2, offset: 2 })), want.slice(2, 4));
  assert.equal(small({ cues: ['室内栽松'] }).total, 0);
  assert.equal(small({ changeWords: true }).matches.some(r => 'sharedPosition' in r), false);
  for (const bad of [false, 'Shared', ['shared'], 1, null, 'all']) {
    assert.throws(() => small({ changeWords: bad }), { code: 'QUERY' });
  }
});
