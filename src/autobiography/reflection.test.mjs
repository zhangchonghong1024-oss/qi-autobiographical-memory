import assert from 'node:assert/strict';
import test from 'node:test';
import { reflect, sharedText } from './index.mjs';

const scope = 'lighthouse';
const day = i => new Date(Date.UTC(2029, 0, 1 + i, 12)).toISOString();
const say = (id, d, text, speaker = 'self', more = {}) =>
  ({ id, scope, kind: 'speech', recordedAt: day(d), text, speaker, ...more });
const query = { scope, ids: ['choice', 'idea', 'thought'], checks: ['潮水'] };
const rows = [
  say('choice', 1, '那条路我不去了。'),
  say('idea', 2, '是因为潮水吗？', 'other'),
  say('thought', 3, '也有可能。我记不清了。', 'self', { replyTo: 'idea' }),
  say('later', 4, '再想起来，会不会跟潮水无关？'),
];

test('回想 · 材料按记入时刻排，先前未写下的理由仍是空白，能从后来想到的词再往下找', () => {
  const original = structuredClone(rows);
  const r = reflect(rows, query);
  assert.equal(r.status, 'ok');
  assert.equal(r.point, day(1));
  assert.equal(r.end, day(3));
  assert.deepEqual(r.entries.map(e => [e.record.id, e.when, e.selected, !!e.hit]), [
    ['choice', 'sameTime', 0, false], ['idea', 'later', 1, true],
    ['thought', 'later', 2, false], ['later', 'beyond', -1, true],
  ]);
  assert.deepEqual(r.entries[2].buildsOn, [1]);
  assert.deepEqual(r.entries[2].shares, [1]);
  assert.deepEqual(r.entries[0].record.sources, []);
  assert.deepEqual(r.entries[0].record.cues, []);
  assert.deepEqual(r.coverage, [
    { when: 'later', speaker: 'other', count: 1, chosen: 1, extra: [] },
    { when: 'beyond', speaker: 'self', count: 1, chosen: 0, extra: ['later'] },
  ]);
  assert.deepEqual(reflect(rows.slice().reverse(), query), r);
  assert.deepEqual(rows, original);
  const next = reflect(rows, { ...query, ids: ['choice', 'later'] });
  assert.equal(next.point, day(1));
  assert.equal(next.end, day(4));
  assert.ok(next.entries.every(e => e.when !== 'beyond'));
  assert.deepEqual(reflect(rows, { scope, ids: ['choice'] }).entries.map(e => e.record.id), ['choice']);
});

test('回想 · 这次没选进来的早期材料、同刻和迟到补记互不顶替，不跨字段拼词', () => {
  const examples = [...rows, say('else', 0, '问过潮水的时间，没说不去。', 'other'),
    say('same', 1, '这次看过潮水没有？', 'unknown'),
    say('late', 6, '曾见潮水', 'self', { occurredAt: day(0) }),
    say('not-both', 0, '那次潮水', 'self', { kind: 'judgment', cues: ['时间', '别的词'] }),
    say('cues', 0, '那一次', 'self', { kind: 'judgment', cues: ['问过潮水的时间'] })];
  const r = reflect(examples, query);
  assert.equal(r.entries.find(e => e.record.id === 'same').when, 'sameTime');
  assert.equal(r.entries.find(e => e.record.id === 'late').when, 'beyond');
  const pair = reflect(examples, { ...query, checks: ['潮水', '时间'] });
  assert.deepEqual(pair.entries.filter(e => e.hit).map(e => [e.record.id, e.hit]), [
    ['cues', { text: false, cues: [0] }], ['else', { text: true, cues: [] }],
  ]);
  const historical = reflect(examples, { ...query, ids: ['choice'], knownAt: day(1) });
  assert.ok(historical.entries.every(e => e.record.recordedAt <= day(1)));
  assert.ok(!JSON.stringify(historical).includes('曾见'));
  assert.deepEqual(reflect(examples, { ...query, knownAt: day(1) }), { status: 'unresolved' });
});

test('回想 · 截至那一刻的旧版与今天分开，后来改用别的词仍能找到，末版收起不回滚', () => {
  const chain = [
    say('tentative', 3, '也许跟潮水有关', 'self', { kind: 'judgment', review: 'tentative' }),
    say('current', 4, '更可能是桥没修好', 'self', { kind: 'judgment', revises: 'tentative' }),
    say('today', 5, '我暂时放下这个判断', 'self', { kind: 'judgment', revises: 'current' }),
  ];
  const opts = { scope, ids: ['current'] };
  const visible = reflect(chain, opts);
  assert.deepEqual(visible.versions, [{ id: 'current', first: 'tentative', current: 'today' }]);
  assert.deepEqual(visible.entries.map(e => e.record.current), [false, false, true]);
  assert.deepEqual(visible.entries[2].buildsOn, [0, 1]);
  const hidden = reflect(chain.slice(0, 2).concat({ ...chain[2], state: 'hidden' }), opts);
  assert.equal(hidden.versions[0].current, null);
  assert.equal(hidden.entries[1].record.current, false);
  assert.doesNotMatch(JSON.stringify(hidden), /today|放下/);
  assert.equal(reflect(chain, { ...opts, knownAt: day(4) }).versions[0].current, 'current');
});

test('回想 · 共享来路、明确引用、碰巧同文和并列挑选有不同的依据', () => {
  const items = [
    say('one', 0, '雨'),
    say('two', 1, '雾', 'other'),
    say('a', 2, '等一等', 'self', { kind: 'reflection', sources: ['one'], frame: 'recalled' }),
    say('b', 3, '我也等一等', 'self', { quotes: ['one', 'two'] }),
    say('c', 3, '等一等'),
    say('d', 4, '重想', 'self', { kind: 'inference', sources: ['a'] }),
  ];
  const ids = ['a', 'b', 'c', 'd'];
  const r = reflect(items, { scope, ids });
  assert.deepEqual(r.entries.map(e => e.shares), [[1, 3], [0, 3], [], [0, 1]]);
  assert.deepEqual(r.entries.map(e => e.repeats), [[2], [], [0], []]);
  assert.deepEqual(r.entries.map(e => e.buildsOn), [[], [], [], [0]]);
  for (const state of ['hidden', 'withdrawn']) {
    assert.deepEqual(reflect([{ ...items[0], state }, ...items.slice(1)], { scope, ids }), { status: 'unresolved' });
    const only = reflect([{ ...items[0], state }, ...items.slice(1)], { scope, ids: ['c'], checks: ['等'] });
    assert.deepEqual(only.entries.map(e => e.record.id), ['c']);
  }
});

test('回想 · 大量同刻、不同拼写的时区和倒放都不能推出先说后说', () => {
  const same = Array.from({ length: 900 }, (_, i) => say('x' + i, 1, '潮水' + i, 'self',
    i % 2 ? { recordedAt: '2029-01-02T20:00:00+08:00' } : {}));
  const withOne = { ...query, ids: ['choice'] };
  const r = reflect([rows[0], ...same], withOne);
  assert.equal(r.coverage[0].count, 900);
  assert.equal(r.entries.length, 3);
  assert.ok(r.entries.every(e => e.when === 'sameTime'));
  assert.deepEqual(reflect([...same.reverse(), rows[0]], withOne), r);
});

test('回想 · 不取额外属性、不调访问器，不为外部标识和坏链作推断', () => {
  let calls = 0;
  const getter = Object.defineProperty(['choice'], '0', { get() { calls++; return 'choice'; } });
  for (const bad of [
    { ids: getter }, { ids: ['choice', 'choice'] }, { checks: [' '] }, { checks: ['a\nx'] },
    { checks: [] }, { checks: ['a', 'b', 'c', 'd', 'e'] }, { checks: ['🌧'.repeat(49)] },
    { ids: [] }, { ids: Array(9).fill('n') }, { knownAt: 'yesterday' }, { reset: true },
    { checks: Object.assign(['x'], { extra: true }) }, { ids: Array(2) },
  ]) assert.throws(() => reflect(rows, { ...query, ...bad }));
  assert.equal(calls, 0);
  assert.throws(() => reflect(rows, { ...query, scope: 'unrelated' }), /LEDGER_SCOPE/);
  assert.throws(() => reflect([...rows, say('cycle', 5, '想', 'self', { sources: ['cycle'] })], query), /LEDGER_CYCLE/);
  assert.deepEqual(reflect(rows, { ...query, ids: ['choice', 'unknown'] }), { status: 'unresolved' });
});

test('回想 · 长链中间一环失效，重看不能越过断处', () => {
  const length = 15000;
  const series = Array.from({ length }, (_, i) => say('part' + i, 3, '第' + i + '次', 'self',
    { kind: 'reflection', ...(i && { sources: ['part' + (i - 1)] }) }));
  const options = { scope, ids: ['part0', 'part' + (length - 1)] };
  const r = reflect(series, options);
  assert.deepEqual(r.entries[1].buildsOn, [0]);
  series[130].state = 'withdrawn';
  assert.deepEqual(reflect(series, options), { status: 'unresolved' });
});

const bothWords = { scope, ids: ['gate'], checks: ['潮位', '南桥'], separately: true };

test('分查 · 两种字样分别出现，过几天才在一起，分开记录说话方、版本和同刻', () => {
  const events = [
    say('gate', 2, '不去南桥。'),
    say('east', 0, '潮位有变。'),
    say('see', 3, '南桥封闭与潮位有关系吗？', 'other'),
    say('new', 4, '也可能是潮位，南桥那次不确定。', 'self', { sources: ['gate', 'see'] }),
    say('z', 4, '南桥和潮位吗？'),
    say('ex', 1, '南桥', 'self', { kind: 'judgment', cues: ['潮位另查'] }),
    say('ex2', 5, '路上有水', 'self', { kind: 'judgment', cues: ['潮位', '潮位低时南桥开放'], revises: 'ex' }),
  ];
  const r = reflect(events, bothWords);
  const group = (s, k) => r.mentions.find(g => g.speaker === s && g.kind === k);
  assert.deepEqual(group('self', 'speech').earliest, [
    { id: 'east', at: day(0), ties: 1 }, { id: 'gate', at: day(2), ties: 1 }, { id: 'new', at: day(4), ties: 2 },
  ]);
  assert.deepEqual(group('self', 'speech').counts,
    { firstOnly: 1, secondOnly: 1, split: 0, overlap: 0, together: 2 });
  assert.deepEqual(group('other', 'speech').earliest.map(e => e.id), ['see', 'see', 'see']);
  assert.deepEqual(group('self', 'judgment').earliest.map(e => e.id), ['ex', 'ex', 'ex2']);
  const read = id => r.entries.find(e => e.record.id === id);
  assert.equal(read('ex').appearance.form, 'split');
  assert.equal(read('ex').hit, null);
  assert.deepEqual(read('ex2').hit, { text: false, cues: [1] });
  assert.deepEqual(read('ex2').appearance.positions, [
    { field: 2, start: 0, end: 2 }, { field: 2, start: 4, end: 6 },
  ]);
  assert.deepEqual(read('new').buildsOn.map(i => r.entries[i].record.id), ['gate', 'see']);
  assert.deepEqual(reflect([...events].reverse(), bothWords), r);
  const ordinary = reflect(events, { scope, ids: bothWords.ids, checks: bothWords.checks });
  assert.ok(!('mentions' in ordinary) && ordinary.entries.every(e => !('appearance' in e)));
  assert.deepEqual(ordinary.coverage, r.coverage);
  assert.ok(!ordinary.entries.some(e => e.record.id === 'east'));
  assert.deepEqual(reflect(events, { ...bothWords, knownAt: day(2) }).coverage, []);
});

test('分查 · 不用第二个词替另一个词作两处，反向、重复、换栏和非 BMP 字可复核', () => {
  const paired = { ...bothWords, checks: ['星海', '海鸥'] };
  const data = [
    say('gate', 1, '星海鸥'),
    say('later', 2, '🍃星海鸥，星海'),
    say('last', 3, '星海鸥', 'self', { cues: ['星海', '海鸥', '海鸥星海'] }),
  ];
  const r = reflect(data, paired);
  assert.equal(r.mentions[0].counts.overlap, 1);
  assert.deepEqual(r.mentions[0].earliest.map(e => e.at), [day(1), day(1), day(2)]);
  assert.equal(r.entries[0].appearance.form, 'overlap');
  assert.equal(r.entries[0].hit, null);
  assert.deepEqual(r.entries[1].appearance.positions, [{ field: 0, start: 6, end: 8 }, { field: 0, start: 3, end: 5 }]);
  assert.deepEqual(r.entries[2].hit, { text: false, cues: [2] });
  assert.ok(r.entries[2].appearance.positions.every(e => e.field === 3));
  assert.equal(reflect(data, { scope, ids: ['gate'], checks: paired.checks }).entries[0].hit.text, true);
});

test('分查 · 整体权限和可知时点先于字样、计数和早于当时的落款', () => {
  const data = [
    say('unavailable', 1, '潮位和南桥早就讨论了', 'other', { sources: ['hidden'] }),
    say('hidden', 0, '南桥潮位', 'other', { state: 'withdrawn' }),
    say('gate', 3, '今晚出门。'),
    say('earlier', 4, '南桥的潮位', 'other', { occurredAt: day(0) }),
    say('late', 5, '潮位', 'self', { frame: 'dreamed' }),
  ];
  const then = reflect(data, { ...bothWords, knownAt: day(3) });
  assert.deepEqual(then.mentions, []);
  assert.equal(then.entries.length, 1);
  assert.equal(then.entries[0].appearance, null);
  const now = reflect(data, bothWords);
  assert.equal(now.mentions.length, 2);
  assert.equal(now.mentions[0].earliest[2].at, day(4));
  assert.deepEqual(now.mentions[1].earliest.slice(1), [null, null]);
  assert.equal(now.entries.at(-1).record.frame, 'dreamed');
  assert.doesNotMatch(JSON.stringify(now), /hidden|unavailable|早就/);
  assert.deepEqual(reflect(data, { ...bothWords, ids: ['unavailable'] }), { status: 'unresolved' });
  for (const change of [{ separately: false }, { separately: 1 }, { checks: ['星海'] },
    { checks: ['星', '海鸥'] }, { checks: ['Rain', 'ＲＡＩＮ'] }, { checks: ['A1', 'A2', 'A3'] }])
    assert.throws(() => reflect(data, { ...bothWords, ...change }), /REFLECTION_QUERY/);
});

test('分查 · 穷举短串，独立枚举所有位置交叉核对两处，最坏长串不列乘积', () => {
  const strings = new Set(['a', 'b']);
  for (let i = 0; i < 7; i++) for (const v of [...strings]) { strings.add(v + 'a'); strings.add(v + 'b'); }
  const data = [...strings].map((v, i) => say('id' + i, i, v));
  const words = ['aa', 'ab', 'ba', 'bb', 'aba', 'aab', 'baa'];
  for (const u of words) for (const v of words) {
    if (u === v) continue;
    const checks = [u, v];
    const r = reflect(data, { ...bothWords, ids: ['id0'], checks });
    const hits = data.filter(({ text }) => {
      const places = checks.map(w => [...text].map((_, i) => i).filter(i => text.startsWith(w, i)));
      return places[0].some(i => places[1].some(j => i + u.length <= j || j + v.length <= i));
    });
    assert.equal(r.mentions[0].counts.together, hits.length);
    assert.equal(r.mentions[0].earliest[2].id, hits[0].id);
    for (const { record, appearance, hit } of r.entries) {
      assert.equal(!!hit, hits.some(r => r.id === record.id));
      if (!hit) continue;
      const [x, y] = appearance.positions;
      assert.ok(x.end <= y.start || y.end <= x.start);
      assert.equal(record.text.slice(x.start, x.end), u);
      assert.equal(record.text.slice(y.start, y.end), v);
    }
  }
  const long = reflect([say('gate', 1, 'a'.repeat(200_000) + 'b')], { ...bothWords, checks: ['aaa','aab'] });
  assert.equal(long.mentions[0].counts.together, 1);
});

test('sharedText: original positions across negation, questions and a repeated substring', () => {
  const common = '星期四替我守着旧书摊';
  const pages = [
    say('agree', 2, '🧿我没答应' + common + '。你又问过「' + common + '」。'),
    say('ask', 1, '你答应' + common + '吗？', 'other'),
    say('again', 2, '🧿我没答应' + common + '。你又问过「' + common + '」。', 'other'),
    say('after', 3, common + '。', 'other'),
    say('cues', 1, '另一回事', 'self', { cues: [common] }),
  ];
  const find = extra => sharedText(pages, { scope, id: 'agree', width: 8, ...extra });
  const a = find({ limit: 2 });
  assert.equal(a.status, 'partial');
  assert.equal(a.nextOffset, 2);
  assert.deepEqual(a.coverage, { before: 1, sameTime: 1, after: 1 });
  const [ask, again] = a.matches;
  assert.equal(ask.record.text, pages[1].text);
  assert.equal(ask.span.extent.anchor.start, 4); // the missing negation immediately precedes the overlap
  assert.equal(ask.span.extent.body.start, 1);
  assert.equal(ask.span.extent.body.end, pages[1].text.indexOf('吗'));
  assert.equal(again.span.identical, true);
  assert.equal(again.when, 'sameTime');
  assert.equal(find({ offset: 2 }).matches[0].span.copies, 2);
  assert.equal(find({ knownAt: day(2) }).total, 2);
  assert.equal(find({ knownAt: day(1) }).status, 'unresolved');
  assert.equal(find({ width: 48 }).status, 'noWindow');
  assert.deepEqual(find({}).matches, sharedText([...pages].reverse(), { scope, id: 'agree', width: 8 }).matches);
});

test('sharedText: never stitch across fields or bridge punctuation, combining marks or permissions', () => {
  const s = '𠮷a,b。C2海';
  const originals = [say('a', 1, s), say('b', 2, s, 'other', { replyTo: 'a' })];
  const variations = ['𠮷abc2海', '𠮷a,b。c2海', '𠮷a,b。C２海', '𠮷a,b。C2́海', '𠮷a,b', 'C2海', '𠮼a,b。C2海'];
  const anchor = say('x', 3, s, 'self', { kind: 'reflection' });
  const rows = [...originals, anchor, ...variations.map((text, i) => say('s' + i, 4, text))];
  const q = { scope, id: 'x', width: 6 };
  const p = sharedText(rows, q);
  assert.deepEqual(p.matches.map(m => m.record.id), ['a', 'b']);
  assert.deepEqual(p.matches[0].span.body, { start: 0, end: s.length });
  const hidden = [{ ...rows[0], state: 'withdrawn' }, ...rows.slice(1)];
  assert.equal(sharedText(hidden, q).status, 'none');
  assert.deepEqual(sharedText(hidden, { ...q, id: 'b' }), { status: 'unresolved' });
  assert.equal(sharedText([anchor, say('z', 1, s, 'other', { kind: 'plan' })], q).total, 0);
});

test('sharedText: possible re-use does not confer a relationship, current belief or independent source', () => {
  const text = '港边的自动售票机不能刷卡';
  const pages = [
    say('old', 1, text, 'self', { kind: 'judgment' }),
    say('fix', 2, '后来能刷卡了。', 'self', { kind: 'judgment', revises: 'old' }),
    say('x', 4, '报上原话「' + text + '」可信吗？', 'other', { frame: 'reported' }),
  ];
  const save = structuredClone(pages);
  const r = sharedText(pages, { scope, id: 'x', width: 6 });
  assert.equal(r.status, 'ok');
  assert.equal(r.matches[0].record.current, false);
  assert.equal(r.matches[0].record.id, 'old');
  assert.deepEqual(r.anchor.sources, []);
  assert.deepEqual(pages, save);
  assert.equal(r.anchor.basisFrame, 'reported');
  const earlier = sharedText(pages, { scope, id: 'old', width: 6, knownAt: day(1) });
  assert.equal(earlier.total, 0);
  assert.equal(earlier.anchor.current, true);
});

test('sharedText: reject invalid arguments, excesses and unreadable scopes before returning a result', () => {
  const q = { scope, id: 'choice', width: 6 };
  for (const patch of [{ width: 5 }, { width: 49 }, { width: true }, { width: '8' }, { width: 6.5 },
    { limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 1 }, { more: true }, { knownAt: 'soon' }])
    assert.throws(() => sharedText(rows, { ...q, ...patch }));
  let calls = 0;
  const unsafe = Object.defineProperty({ ...q }, 'width', { get() { calls++; return 6; } });
  assert.throws(() => sharedText(rows, unsafe));
  assert.equal(calls, 0);
  assert.throws(() => sharedText(rows, { ...q, scope: 'not-this-book' }));
  assert.throws(() => sharedText([say(q.id, 0, '石'.repeat(32769))], q), { code: 'SHARED_TEXT_LIMIT' });
  const repeated = Array.from({ length: 21 }, (_, i) => say('p' + i, 2, '星'.repeat(100000)));
  assert.throws(() => sharedText([say(q.id, 1, '星星星星星星'), ...repeated], q), { code: 'SHARED_TEXT_LIMIT' });
});

test('sharedText: explicitly selected cue stays attached to its own record, version, and offsets', () => {
  const source = '回程末班渡船停航';
  const claim = say('a', 2, '决定去海岛工作', 'self', { kind: 'judgment', cues: ['🌙担心' + source + '。', '等候来信之后'] });
  const pages = [
    say('ask', 1, '会不会' + source + '？', 'other'),
    claim,
    say('other', 3, claim.text + '。', 'other'),
    say('again', 4, '等候来信之后再判断。', 'self', {
      kind: 'judgment', cues: [source], revises: 'a',
    }),
  ];
  const saved = structuredClone(pages);
  const q = { scope, id: 'a', width: 6 };
  const check = patch => sharedText(pages, { ...q, ...patch });
  assert.deepEqual(check({}).matches.map(m => m.record.id), ['other']);
  const byReason = check({ fromCue: 0 });
  assert.deepEqual(byReason.matches.map(m => m.record.id), ['ask']);
  assert.equal(byReason.fromCue, 0);
  assert.equal(byReason.anchor.text, claim.text);
  assert.equal(byReason.anchor.current, false);
  const span = byReason.matches[0].span.extent;
  assert.equal(span.anchor.start, 4);
  assert.equal(claim.cues[0].slice(span.anchor.start, span.anchor.end), source);
  assert.equal(pages[0].text.slice(span.body.start, span.body.end), source);
  assert.deepEqual(check({ fromCue: 1 }).matches.map(m => m.record.id), ['again']);
  assert.equal(check({ fromCue: 1, knownAt: day(3) }).status, 'none');
  assert.equal(check({ fromCue: 1, knownAt: day(3) }).anchor.current, true);
  for (const patch of [{ id: 'again', fromCue: 1 }, { fromCue: 2 }, { id: 'other', fromCue: 0 },
    { fromCue: 0, knownAt: day(1) }]) {
    assert.deepEqual(check(patch), { status: 'unresolved' });
  }
  assert.throws(() => check({ fromCue: 0, scope: 'elsewhere' }), { code: 'LEDGER_SCOPE' });
  for (const fromCue of [undefined, null, '0', -1, 0.5, true, [], {}, Infinity]) {
    assert.throws(() => check({ fromCue }), { code: 'SHARED_TEXT_QUERY' });
  }
  assert.deepEqual(pages, saved);
});

test('sharedText: no crossing cues, no lift from a withdrawn source, and no reclassification as body', () => {
  const pages = [
    say('owner', 1, '提问的背景已经交代过。'),
    say('belief', 2, '船是白色的', 'self', {
      kind: 'judgment', sources: ['owner'], cues: ['风平浪静', '明日启航', '码头升起蓝旗'],
    }),
    say('later', 3, '风平浪静明日启航', 'other'),
    say('lead', 4, '码头升起蓝旗', 'self', { kind: 'judgment' }),
  ];
  const q = { scope, id: 'belief', width: 6 };
  assert.equal(sharedText(pages, { ...q, fromCue: 0 }).status, 'noWindow');
  assert.equal(sharedText(pages, { ...q, fromCue: 1 }).status, 'noWindow');
  const result = sharedText(pages, { ...q, fromCue: 2 });
  assert.equal(result.matches[0].span.identical, true);
  assert.notEqual(result.anchor.text, result.matches[0].record.text);
  pages[0].state = 'withdrawn';
  assert.deepEqual(sharedText(pages, { ...q, fromCue: 2 }), { status: 'unresolved' });
});
