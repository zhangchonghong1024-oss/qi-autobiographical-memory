import assert from 'node:assert/strict';
import test from 'node:test';
import { recallByMeaning, recall, localWordVectors } from './index.mjs';

const scope = 'letters';
const stamp = i => new Date(Date.UTC(2031, 2, 18, 12, 0, i)).toISOString();
const line = (id, i, text, more) => ({ id, recordedAt: stamp(i), text, scope, speaker: 'other', kind: 'speech', ...more });
const cues = ['帮人喂养宠物'];
const vec = (a = 1, b = 0) => Float32Array.of(a, b);
const inv = () => vec(-1);
const packet = (question, passages) => ({ question, passages });
const same = ({ passages }) => packet(vec(), passages.map(() => vec()));
const ids = page => page.matches.map(r => r.id);

test('找回没有共同原词的原句，保留否定、说话人和叙述性质', () => {
  const text = '我没有同意替隔壁照顾猫。';
  const records = [line('a', 1, text, { frame: 'reported' }), line('b', 2, '南边下雨。')];
  const prior = recall(records, { scope, mode: 'find', cues });
  assert.equal(prior.total, 0);
  const result = recallByMeaning(records, { scope, cues }, ({ question, passages }) => {
    assert.equal(question, cues[0]);
    return packet(vec(), passages.map(x => x === text ? vec(9, 0.4) : inv()));
  });
  assert.deepEqual(ids(result), ['a']);
  assert.equal(result.matches[0].via, 'meaning');
  assert.equal(result.meaning.answerSupport, 'unassessed');
  assert.equal(result.matches[0].speaker, 'other');
  assert.equal(result.matches[0].text, text);
  assert.equal(result.matches[0].frame, 'reported');
  assert.ok(!Object.hasOwn(result.matches[0], 'score'));
  assert.deepEqual(recall(records, { scope, mode: 'find', cues }), prior);
});

test('严格先投影再编码。拒绝把隐去的引用、旧版、其他发言方或判断送进编码器', () => {
  const records = [
    line('a', 1, '第一稿'), line('b', 2, '修正稿', { revises: 'a' }),
    line('c', 3, '不能看到', { state: 'hidden' }),
    line('d', 4, '引述', { replyTo: 'c' }), line('e', 5, '再引述', { sources: ['d'] }),
    line('f', 6, '给自己留的判断', { kind: 'judgment' }),
    line('g', 7, '另一方', { speaker: 'self' }), line('h', 8, '未发生在这个时点'),
    line('i', 9, '想象中的版本', { frame: 'imagined' }),
  ];
  const visible = [];
  const trace = batch => {
    assert.deepEqual(Object.keys(batch).sort(), ['passages', 'question']);
    assert.ok(Object.isFrozen(batch) && Object.isFrozen(batch.passages));
    visible.push([...batch.passages]);
    return same(batch);
  };
  const find = options => ids(recallByMeaning(records, { scope, cues, speaker: 'other', ...options }, trace));
  assert.deepEqual(find({ knownAt: stamp(7) }), ['b']);
  assert.deepEqual(find({ knownAt: stamp(1) }), ['a']);
  assert.deepEqual(find({ clock: 'recorded', to: stamp(1) }), []);
  assert.deepEqual(find({ clock: 'occurred', from: stamp(0) }), []);
  assert.deepEqual(find({ basisFrame: 'imagined' }), ['i']);
  records[0].state = 'withdrawn';
  assert.deepEqual(find({ knownAt: stamp(1) }), []);
  assert.deepEqual(find({ knownAt: stamp(7) }), []);
  assert.deepEqual(visible, [['修正稿'], ['第一稿'], ['想象中的版本']]);
  assert.throws(() => find({ scope: 'other' }));
  assert.equal(visible.length, 3);
});

test('问法和同文去重只作用于排序。逐条保留同文的原件、独立身份和复核位置', () => {
  const data = Array.from({ length: 48 }, (_, i) => line('e' + i, i, i < 15 ? '灯塔' + i : '旧照片'));
  const view = { scope, cues, limit: 32 };
  let calls = 0;
  const check = batch => {
    calls++;
    assert.equal(batch.passages.length, 16);
    assert.equal(new Set(batch.passages).size, 16);
    return same(batch);
  };
  const all = recallByMeaning(data, view, check);
  assert.equal(calls, 1);
  assert.equal(all.meaning.eligible, 48);
  assert.equal(all.meaning.distinct, 16);
  assert.equal(all.meaning.encoded, 16);
  assert.equal(all.meaning.candidates, 48);
  assert.equal(all.meaning.truncated, true);
  assert.equal(all.total, 32);
  assert.equal(all.nextOffset, null);
  assert.equal(new Set(ids(all)).size, 32);
  assert.equal(new Set(all.matches.slice(0, 16).map(r => r.text)).size, 16);
  const pages = [];
  for (let offset = 0; offset !== null;) {
    const r = recallByMeaning(data.toReversed(), { scope, cues, limit: 7, offset }, check);
    pages.push(...ids(r));
    offset = r.nextOffset;
  }
  assert.deepEqual(pages, ids(all));
  assert.throws(() => recallByMeaning(data, { ...view, offset: 32 }, check));
});

test('无法编码、方向不符和输入无效分开处理，拒绝尺寸错位或坏向量', () => {
  const records = [line('a', 1, '原件'), line('b', 2, '原件乙')];
  const use = make => recallByMeaning(records, { scope, cues }, make);
  assert.equal(use(() => packet(null, [vec(), vec()])).meaning.unrepresented, true);
  assert.equal(use(() => packet(vec(), [null, null])).meaning.encoded, 0);
  assert.equal(use(() => packet(vec(), [inv(), inv()])).total, 0);
  assert.equal(use(() => packet(vec(), [null, vec()])).total, 1);
  for (const input of [null, undefined, {}, packet(vec(), []), packet(0, [vec(), vec()]),
    packet(vec(), [vec(), vec(0, 0)]), packet(vec(), [vec(NaN), vec()]),
    packet(vec(), [Float32Array.of(3), vec()]), packet(null, [vec(), Float32Array.of(1)]),
    packet(vec(), [vec(), vec(Infinity)]), packet(vec(), [vec(), Array(2).fill(1)])]) {
    assert.throws(() => use(() => input), /MEANING_VECTORS/);
  }
  assert.throws(() => localWordVectors(new URL('.', import.meta.url).pathname + '/no-pack'), /MEANING_PACK_INVALID/);
});

test('提示不能选择编码程序或借用别的查询字段。无候选时不调用', () => {
  let calls = 0;
  const parked = () => { calls++; };
  const records = [line('a', 1, '原件')];
  for (const extra of [
    { mode: 'revisit' }, { encode: same }, { kind: 'judgment' }, { currentOnly: false },
    { checks: ['线索', '线索'] }, { cues: [cues[0], '别的词'] }, { cues: [''] }, { cues: ['？！'] },
    { speaker: 'anyone' }, { from: stamp(9), to: stamp(1) }, { limit: 999 },
  ]) assert.throws(() => recallByMeaning(records, { scope, cues, ...extra }, parked));
  const getter = Object.defineProperty({ scope }, 'cues', { enumerable: true, get: parked });
  assert.throws(() => recallByMeaning(records, getter, parked));
  assert.equal(recallByMeaning([], { scope, cues }, parked).status, 'none');
  assert.equal(calls, 0);
});

test('唯一一句话不能把它自己当作高频背景。重复投递也不应消灭唯一的正向线索', () => {
  const data = [line('a', 1, '不在这里'), line('b', 2, '不在这里')];
  const moderate = ({ passages }) => packet(vec(), passages.map(() => vec(3, 4)));
  for (const n of [1, 2]) {
    const result = recallByMeaning(data.slice(0, n), { scope, cues }, moderate);
    assert.equal(result.total, n);
    assert.equal(result.meaning.distinct, 1);
    assert.equal(result.meaning.candidates, n);
  }
  assert.equal(recallByMeaning(data, { scope, cues }, ({ passages }) =>
    packet(vec(), passages.map(() => vec(0, 3)))).total, 0);
});

const choice = (id, options) => ({ scope, fromRecord: { id, ...options } });
const opinion = (id, when, data) => line(id, when, '这版正文不能混到理由中', {
  kind: 'judgment', speaker: 'self', cues: ['原来的理由', '重新考虑的条件'], ...data,
});

test('选版按意思 · 只把一栏送给两次本机阅读，同刻和补记不能混入。换版仍用原版的时刻', () => {
  const past = line('past', 1, '终于有人看见候鸟了');
  const old = opinion('old', 4, { review: 'inherited' });
  const cut = Date.parse(old.recordedAt), iso = n => new Date(cut + n).toISOString();
  const rows = [old, past, line('boundary', 4, '同一刻抄来的'),
    line('earlier', 0, '曾见雁群', { recordedAt: iso(-1), speaker: 'self' }),
    line('later', 2, '数月前我也看见了', { occurredAt: stamp(1), recordedAt: iso(1) }),
    line('hidden', 1, '收起来的', { state: 'withdrawn' }),
    opinion('new', 9, { revises: 'old', cues: ['后来才补进的理由'] })];
  const ask = choice('old', { fromCue: 0 });
  let calls = 0;
  function verify({ question, passages }) {
    assert.equal(question, '原来的理由');
    assert.deepEqual(passages, ['曾见雁群', past.text]);
    calls++;
  }
  const result = recallByMeaning(rows, ask, x => { verify(x); return same(x); },
    x => { verify(x); return Float32Array.of(.4, .6); });
  assert.equal(calls, 2);
  assert.deepEqual(ids(result), ['past', 'earlier']);
  assert.deepEqual(recallByMeaning(rows, choice('old', { fromCue: 0, direction: 'before' }), same),
    recallByMeaning(rows, ask, same));
  assert.deepEqual(result.start, { id: 'old', fromCue: 0, recordedAt: old.recordedAt,
    direction: 'before', current: false, review: 'inherited' });
  assert.doesNotMatch(JSON.stringify(result), /正文不能|原来的理由|抄来的|才补进的/);
  const { start, ...actual } = recallByMeaning(rows, { ...ask, knownAt: iso(0) }, same);
  assert.equal(start.current, true);
  assert.deepEqual(actual, recallByMeaning(rows, { scope, cues: [old.cues[0]], knownAt: iso(-1) }, same));
  assert.equal(recallByMeaning(rows, { ...ask, speaker: 'self', checks: ['雁'] }, same).total, 1);
  const after = choice('old', { fromCue: 1, direction: 'after' });
  const answer = recallByMeaning(rows, { ...after, clock: 'occurred', to: stamp(1), from: stamp(0) }, x => {
    assert.equal(x.question, '重新考虑的条件');
    assert.deepEqual(x.passages, ['数月前我也看见了']);
    return same(x);
  });
  assert.deepEqual(ids(answer), ['later']);
  assert.equal(answer.start.direction, 'after');
  assert.equal(recallByMeaning(rows, { ...after, knownAt: iso(0) }, () => assert.fail()).total, 0);
  assert.equal(recallByMeaning(rows, { ...after, changeWords: true }, same).total, 0);
  assert.deepEqual(ids(recallByMeaning(rows, choice('new'), x => {
    assert.equal(x.question, rows.at(-1).text);return same(x);
  })), ['later', 'boundary', 'earlier', 'past']);
});

test('选版按意思 · 先确认所选项和来路。缺失、藏起、越权、非法栏都不让编码器接触', () => {
  const one = line('s', 1, '不应外露的资料');
  const note = opinion('f', 3, { sources: ['s'] });
  const ask = choice('f', { fromCue: 0 });
  let calls = 0;
  const bad = (q, rows = [one, note]) => assert.throws(() =>
    recallByMeaning(rows, q, () => { calls++; }, () => { calls++; }), { code: 'QUERY' });
  for (const patch of [{ knownAt: stamp(2) }, { cues: ['外加的'] }, { cues: undefined },
    { recordedAfter: stamp(0) }, { changeWords: true }, { fromRecord: null },
    { fromRecord: 'f' }, { fromRecord: undefined }]) bad({ ...ask, ...patch });
  for (const opt of [{ fromCue: -1 }, { fromCue: 2 }, { fromCue: false }, { fromCue: '0' },
    { fromCue: undefined }, { fromCue: 0.6 }, { direction: 'earlier' }, { direction: undefined },
    { anything: 'else' }, { [Symbol('private')]: 8 }]) bad(choice('f', opt));
  bad(choice('unknown'));
  bad(ask, [note]);
  bad(ask, [{ ...one, state: 'hidden' }, note]);
  bad(ask, [one, { ...note, state: 'withdrawn' }]);
  bad(ask, [one, { ...note, kind: 'plan' }]);
  bad(ask, [one, { ...note, cues: ['!!'] }]);
  bad(ask, [one, { ...note, cues: ['字'.repeat(4097)] }]);
  const inherited = Object.create({ fromCue: 0 });
  inherited.id = 'f';
  bad({ scope, fromRecord: inherited });
  bad({ scope, fromRecord: { get id() { calls++; return 'f'; } } });
  bad({ scope, fromRecord: Object.defineProperty({ id: 'f' }, 'fromCue', { value: 0 }) });
  assert.equal(calls, 0);
  assert.throws(() => recallByMeaning([one, note], { ...ask, scope: 'else' }, same), { code: 'LEDGER_SCOPE' });
});

test('选版按意思 · 查那时仍在的发言，保留隐去的修订边界，晚来的订正不能倒灌', () => {
  const first = line('first', 1, '当时的说法');
  const revised = line('last', 5, '后来的说法', { revises: first.id });
  const anchor = opinion('a', 4);
  const look = rows => ids(recallByMeaning(rows, choice('a'), same));
  assert.deepEqual(look([first, anchor, revised]), ['first']);
  assert.deepEqual(look([anchor, revised, first]), ['first']);
  assert.deepEqual(look([first, anchor, { ...revised, state: 'hidden', recordedAt: stamp(3) }]), []);
  assert.deepEqual(look([first, { ...anchor, recordedAt: '2031-03-18T20:00:04+08:00' }, revised]), ['first']);
  assert.deepEqual(look([{ ...anchor, recordedAt: '0000-01-01T00:00:00Z' }, first]), []);
  const long = '山'.repeat(4095) + '水';
  const tell = line('speech', 2, long);
  assert.deepEqual(ids(recallByMeaning([first, tell], choice('speech'), x => {
    assert.equal(x.question, long);return same(x);
  })), ['first']);
  assert.equal(recallByMeaning([first, { ...anchor, kind: 'reflection' }], choice('a'), same).start.id, 'a');
});

test('Large history counts exact words after visibility, before the vector budget', () => {
  const data = Array.from({ length: 32769 }, (_, i) =>
    line('b' + i, i, i % 2 ? '船票改期' : '没有打开地图'));
  data.push(
    line('base', 33000, '船票与地图'),
    line('copy', 33002, '船票与地图', { replyTo: 'base' }),
    line('hold', 33003, '船票与地图', { state: 'hidden' }),
    line('reply', 33004, '船票与地图', { replyTo: 'hold' }),
    line('wait', 33005, '船票与地图', { review: 'tentative' }),
    line('next', 33006, '船票与地图', { speaker: 'self' }),
    line('future', 33007, '船票与地图'),
  );
  const ask = { scope, cues, knownAt: stamp(33006), speaker: 'other' };
  let calls = 0;
  const encoder = batch => {
    calls++;
    assert.deepEqual(batch.passages, ['船票与地图']);
    return packet(vec(), [vec()]);
  };
  assert.throws(() => recallByMeaning(data, ask, encoder), /MEANING_LIMIT/);
  const result = recallByMeaning(data, { ...ask, checks: ['地图', '船票'] }, encoder);
  assert.deepEqual(result.matches.map(r => r.id), ['copy', 'base']);
  assert.deepEqual(result.meaning.literal, { scanned: 32771, counts: [16387, 16386], together: 2 });
  const empty = recallByMeaning(data, { ...ask, checks: ['另外一本'] }, encoder);
  assert.deepEqual(empty.meaning.literal, { scanned: 32771, counts: [0], together: 0 });
  assert.equal(calls, 1);
});

test('A rare later change can be found beyond the old character limit without counting neighbors', () => {
  const data = Array.from({ length: 510 }, (_, i) => line('l' + i, i + 1, '湖'.repeat(3990) + i));
  data.push(line('q', 0, '明天的轮渡时刻表在哪？'),
    line('neighbor', 700, '海岸餐馆改到八点了。'),
    line('reply', 710, '🗓轮渡时刻表改到七点。', { replyTo: 'q' }),
    line('copy', 711, '🗓轮渡时刻表改到七点。', { replyTo: 'q' }),
    line('late', 712, '轮渡时刻表作废', { state: 'withdrawn' }));
  const ask = { scope, fromRecord: { id: 'q', direction: 'after' } };
  const encode = batch => {
    assert.deepEqual(batch.passages, ['🗓轮渡时刻表改到七点。']);
    return packet(vec(), [vec()]);
  };
  assert.throws(() => recallByMeaning(data, ask, encode), /MEANING_LIMIT/);
  const result = recallByMeaning(data, { ...ask, changeWords: 'shared' }, encode);
  assert.deepEqual(result.meaning.changeWords, { scanned: 513, marked: 3, matching: 2 });
  assert.deepEqual(result.matches.map(r => r.id), ['copy', 'reply']);
  for (const r of result.matches) {
    assert.deepEqual(r.changePosition, { start: 7, end: 9 });
    assert.deepEqual(r.sharedPosition, { start: 2, end: 6 });
  }
  const checked = recallByMeaning(data, { ...ask, changeWords: true, checks: ['表', '改到'] }, encode);
  assert.deepEqual(checked.meaning.literal, { scanned: 513, counts: [2, 3], together: 2 });
  assert.deepEqual(checked.meaning.changeWords, { scanned: 2, matching: 2 });
  assert.deepEqual(checked.matches.map(r => r.id), ['copy', 'reply']);
});

const dateBook = () => [
  line('initial', 1, '留桥，是为了新码头。'),
  line('left', 2, '周一，会堂开门了。'),
  line('other-left', 2, '留桥是为了旧码头。'),
  line('reason', 3, '留桥是为了附近的夜校。', { replyTo: 'left', occurredAt: stamp(1) }),
  line('quote', 4, '留桥是为了夜校吗？', { speaker: 'self' }),
  line('other-right', 5, '留桥这事作罢了。'),
  line('right', 5, '投票结束了。'),
  line('after', 6, '留桥是为了夜校和老渡口。', { revises: 'reason', occurredAt: stamp(3) }),
];
const between = { scope, cues: ['为什么要\n留桥'], speaker: 'other',
  fromRecord: { asBoundary: true, id: 'left', direction: 'after', beforeId: 'right' } };

test('把原信当作时界 · 后来的问题不借信中措辞，旧时答复不带入界外的提问', () => {
  const data = dateBook();
  const original = structuredClone(between);
  let calls = 0;
  const see = ({ question, passages }) => {
    assert.equal(question, '为什么要 留桥');
    assert.deepEqual(passages, [data[3].text]);
    calls++;
  };
  const page = recallByMeaning(data, between, x => { see(x); return same(x); },
    x => { see(x); return Float32Array.of(.7); });
  const lexical = recall(data, { ...between, mode: 'retell' });
  for (const p of [page, lexical]) {
    assert.deepEqual(ids(p), ['reason']);
    assert.equal(p.matches[0].current, true);
    assert.equal(p.matches[0].question, undefined);
    assert.deepEqual(p.start, { id: 'left', current: true, recordedAt: stamp(2), direction: 'after',
      asBoundary: true, beforeId: 'right', before: stamp(5) });
    assert.doesNotMatch(JSON.stringify(p), /会堂|投票|老渡口|作罢|码头/);
  }
  assert.equal(calls, 2);
  assert.deepEqual(original, between);
  const options = { ...between, mode: 'retell', checks: ['夜校'], sameEntry: true };
  assert.deepEqual(ids(recall(data, options)), ['reason']);
  assert.equal(recall(data, { ...options, from: stamp(2) }).total, 0);
  assert.equal(recall(data, { ...options, clock: 'recorded', from: stamp(2) }).total, 1);
  assert.deepEqual(ids(recallByMeaning(data, { ...between, speaker: 'self' }, same)), ['quote']);
  assert.deepEqual(ids(recallByMeaning(data, { ...between, fromRecord: { id: 'left', asBoundary: true } }, same)), ['initial']);
  assert.deepEqual(ids(recallByMeaning(data, { ...between, checks: ['夜校'],
    fromRecord: { id: 'left', asBoundary: true, direction: 'after' } }, same)), ['after']);
});

test('把原信当作时界 · 两端按同一次可见范围核验，错一项都不得编码或借题', () => {
  const data = dateBook();
  let calls = 0;
  function bad(q, rows = data) {
    const code = q.scope === 'elsewhere' ? 'LEDGER_SCOPE' : 'QUERY';
    assert.throws(() => recallByMeaning(rows, q, x => { calls++; return same(x); }), { code });
    assert.throws(() => recall(rows, { ...q, mode: 'retell' }), { code });
  }
  for (const extra of [{ asBoundary: false }, { asBoundary: undefined }, { fromCue: 0 }, { beforeId: 'missing' },
    { beforeId: 'other-left' }, { beforeId: 'left' }, { beforeId: 'initial' }, { direction: 'before' },
    { beforeId: 'reason' }, { id: 'missing' }, { beforeId: null }, { id: 'quote', beforeId: 'quote' }])
    bad({ ...between, fromRecord: { ...between.fromRecord, ...extra } });
  for (const extra of [{ cues: undefined }, { cues: [] }, { cues: ['留桥', '码头'] }, { knownAt: stamp(4) },
    { scope: 'elsewhere' }, { fromRecord: { id: 'left' } }, { recordedAfter: stamp(0) }]) bad({ ...between, ...extra });
  bad({ scope, fromRecord: between.fromRecord });
  for (const index of [1, 6]) for (const state of ['hidden', 'withdrawn']) {
    const rows = dateBook();
    rows[index].state = state;
    bad(between, rows);
  }
  const pick = { ...between.fromRecord, get beforeId() { calls++; return 'right'; } };
  bad({ ...between, fromRecord: pick });
  const rows = [...data, opinion('idea', 7)];
  bad({ ...between, fromRecord: { ...between.fromRecord, beforeId: 'idea' } }, rows);
  assert.equal(calls, 0);
});
