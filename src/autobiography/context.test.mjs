import assert from 'node:assert/strict';
import test from 'node:test';
import { recall, calendarBounds } from './index.mjs';

const scope = 'shore';
const at = n => new Date(Date.UTC(2032, 5, 1, 10, 0, n)).toISOString();
const speech = (id, t, text, props = {}) => ({
  scope, id, text, episode: 'fair', kind: 'speech', recordedAt: at(t), speaker: 'self', ...props,
});
const search = (rows, q, opts) => recall(rows, { scope, mode: 'revisit', cues: [q], ...opts });
const ids = result => result.matches.map(m => m.id);

test('附近的短答能找回，但没有凭据就不能拼成同意、引文或依据', () => {
  const question = speech('q', 1, '晚霞节借的风铃还要留着吗？', { speaker: 'other' });
  const response = speech('r', 2, '我没决定呢。');
  const other = speech('o', 3, '我先回家了。', { episode: 'street' });
  const absent = speech('x', 4, '听见了。');
  delete absent.episode;
  const rows = [question, response, other, absent];
  const result = search(rows, '晚霞节风铃', { favor: 'self' });
  const hint = result.matches.find(m => m.id === 'r');
  assert.deepEqual(ids(result).sort(), ['q', 'r']);
  assert.equal(hint.via, 'nearby');
  assert.equal(hint.speaker, 'self');
  assert.deepEqual(hint.neighbors, [{ id: 'q', relation: 'before', distance: 1 }]);
  assert.deepEqual(hint.terms, []);
  assert.deepEqual(hint.sources, []);
  assert.ok(!hint.replyTo && !hint.question && !hint.locations);
  assert.equal(recall(rows, { scope, cues: ['风铃', '没决定'] }).total, 0);
  assert.deepEqual(ids(recall(rows, { scope, mode: 'basis', id: 'r' })), ['r']);
  assert.equal(search(rows, '晚霞节风铃', { speaker: 'self' }).total, 0);
  assert.equal(search(rows, '晚霞节风铃', { from: at(2), clock: 'recorded' }).total, 0);
  assert.deepEqual(search(rows.toReversed(), '晚霞节风铃', { favor: 'self' }), result);
  assert.deepEqual(ids(search(rows, '晚霞节风铃', { knownAt: at(1) })), ['q']);
  assert.equal(search([{ ...question, state: 'withdrawn' }, response], '晚霞节风铃').total, 0);
});

test('同刻不推断先后，另一段有明确引用才能沿线索找回', () => {
  const q = speech('q', 1, '还去看潮汐吗？');
  const same = speech('s', 1, '还没准备好。');
  const later = speech('l', 2, '我想再等等。');
  assert.deepEqual(ids(search([q, same, later], '潮汐')), ['q']);
  const reply = { ...later, episode: 'another', replyTo: 'q' };
  const result = search([q, reply, same], '潮汐');
  const hit = result.matches.find(m => m.id === 'l');
  assert.equal(hit.question.id, 'q');
  assert.deepEqual(hit.neighbors, [{ id: 'q', relation: 'replyTo' }]);
  assert.equal(search([{ ...q, state: 'hidden' }, reply], '再等等').total, 0);
});

test('日期、主题与钟点散落在不同句，连上下文、索引提示和旧版都不能冒充同一句', () => {
  const when = speech('a', 1, '６月１２日去排练。', { cues: ['八点'] });
  const time = speech('b', 2, '月底那场排练是晚上八点结束的。');
  const day = speech('c', 3, '6月12号贴海报。');
  const noisy = speech('x', 4, '6月12号排练19:00散场。', { state: 'withdrawn' });
  const future = speech('f', 5, '6月12日排练是八点散场。');
  const q = '六月十二号的排练几点结束？';
  const opts = { checks: ['排练'], limit: 1, knownAt: at(4) };
  const rows = [noisy, future, when, day, time];
  const result = search(rows, q, opts);
  assert.deepEqual(result, search([day, time, when], q, opts));
  assert.deepEqual(result.inspection, {
    markers: [{ kind: 'literal', text: '排练', count: 2 },
      { kind: 'monthDay', month: 6, day: 12, count: 2 }, { kind: 'clock', count: 1 }],
    together: 0, currentTogether: 0,
  });
  assert.equal(result.matches[0].id, 'a');
  assert.deepEqual(result.matches[0].observed, [0, 1]);
  assert.deepEqual(search(rows, q, { ...opts, offset: 1 }).inspection, result.inspection);
  const revised = speech('g', 6, '其实没有确定时刻。', { revises: future.id });
  const after = search([...rows, revised], q, { checks: ['排练'] });
  assert.equal(after.inspection.together, 1);
  assert.equal(after.inspection.currentTogether, 0);
  assert.equal(search([...rows, revised], q, { ...opts, knownAt: at(5) }).inspection.currentTogether, 1);
  // Never merge two overt mentions into a year, a first-person memory, or an event time.
  assert.equal(result.matches[0].occurredAt, null);
});

test('明示的正文核对不拼接线索，另一人的报价与“没有付款”均不能算成交', () => {
  const thing = speech('a', 1, '我借走了蓝绒布。', { cues: ['30元'] });
  const other = speech('b', 2, '这块麻布标价 30 元。', { speaker: 'other' });
  const decline = speech('c', 3, '蓝绒布要三十元，没买。');
  const q = '买蓝绒布花了多少钱？';
  const opts = { checks: ['蓝绒布'] };
  const before = search([thing, other], q, opts);
  assert.equal(before.inspection.together, 0);
  assert.deepEqual(before.inspection.markers.map(x => x.count), [1, 1]);
  assert.equal(search([thing, other], q, { ...opts, speaker: 'self' }).inspection.markers[1].count, 0);
  const after = search([thing, other, decline], q, opts);
  assert.equal(after.inspection.together, 1);
  assert.equal(after.matches.find(m => m.id === 'c').text, decline.text);
  assert.ok(!('answer' in after));
  assert.deepEqual(ids(after), ids(search([thing, other, decline], q)));
  assert.deepEqual(search([{ ...thing, state: 'hidden' }], q, opts).inspection.markers.map(m => m.count), [0, 0]);
});

test('问句里的时间提示无法单独引出与主题无关的话，日期只按明确的月日校对', () => {
  const row = speech('a', 1, '那天是最后一回去画室。');
  assert.equal(search([row], '那天最后一次学陶艺是谁陪着呢？').total, 0);
  const calendar = speech('b', 2, '闰年２月２９日到，三月一号走。');
  assert.equal(search([calendar], '二月二十九号').inspection.together, 1);
  assert.equal(search([calendar], '五月九日').inspection.together, 0);
  for (const text of ['05/09', '十三月一日', '2月30号', '0月0号', '4月31日', '123月3日']) {
    assert.equal(search([calendar], text).inspection, undefined);
  }
  assert.deepEqual(ids(search([speech('c', 1, 'METRO换乘')], '换乘地点')), ['c']);
});

test('提问、筛选和原词核对有各自边界。未知署名不因优先选项而改变', () => {
  const row = speech('r', 1, '旧船的来历不清楚。', { speaker: 'unknown' });
  assert.equal(search([row], '旧船', { favor: 'other' }).matches[0].speaker, 'unknown');
  for (const extra of [{ checks: [] }, { checks: '旧船' }, { checks: ['旧船', '旧船'] },
    { checks: ['旧\n船'] }, { checks: ['a'.repeat(49)] }, { checks: ['a','b','c','d','e'] },
    { favor: 'unknown' }, { favor: 'self', speaker: 'other' }, { cues: ['旧船', '新船'] },
    { mode: 'find', checks: ['旧船'] }, { mode: 'explore', favor: 'other' }, { cues: ['木'.repeat(385)] }]) {
    assert.throws(() => search([row], '旧船', extra), { code: 'QUERY' });
  }
});

test('相距过远即使同一段也不补边，直接引用不限于五分钟', () => {
  const q = speech('q', 0, '灯展还办吗？');
  const close = speech('c', 300, '我在找人问。');
  const far = speech('f', 301, '不清楚。');
  const linked = speech('e', 900, '已经取消了。', { replyTo: q.id });
  assert.deepEqual(ids(search([linked, close, q, far], '灯展')).sort(), ['c', 'e', 'q']);
});

test('多条回复先后入库不会改变同分排序，独立命中排在邻近材料之前', () => {
  const q = speech('q', 1, '木桥。', { speaker: 'other' });
  const a = speech('a', 2, '拍照，第一回，雾散了。', { episode: 'story', replyTo: 'q' });
  const b = speech('b', 3, '第一回听说这里有个木偶戏班。', { episode: 'later', replyTo: 'q' });
  const cue = '拍照 第一回 雾散了 几点？', opts = { favor: 'other' };
  const expected = search([q, a, b], cue, opts);
  assert.equal(expected.matches[0].id, 'a');
  for (const rows of [[b, a, q], [a, q, b], [q, b, a]]) {
    assert.deepEqual(search(rows, cue, opts), expected);
    assert.deepEqual([0, 1, 2].flatMap(offset => search(rows, cue, { ...opts, offset, limit: 1 }).matches),
      expected.matches);
  }
});

const walk = (rows, id, mode = 'follow', more) => recall(rows, { scope, mode, id, ...more });

test('沿明确联系查后来，保留合流路径。最近的一条可能只是引用，不是最短的依据链', () => {
  const original = speech('a', 1, '我给旧信加上了日期。');
  const reflection = speech('b', 2, '以后我会先核对时刻。', { kind: 'reflection', sources: ['a'] });
  const action = speech('c', 3, '我重读了旧信。', { replyTo: 'a', sources: ['b'] });
  const answer = speech('d', 4, '已经收到了。', { replyTo: 'a' });
  const retelling = speech('e', 5, '他提起有人收到了。', { kind: 'hearsay', speaker: 'other', sources: ['d'] });
  const correction = speech('f', 6, '补记的是地点，日期是后来写的。', { revises: 'a' });
  const unrelated = speech('g', 7, '旧信加上了日期。');
  const rows = [unrelated, answer, original, reflection, action, correction, retelling];
  const result = walk(rows, 'a');
  assert.deepEqual(ids(result), ['a', 'b', 'c', 'd', 'f', 'e']);
  assert.deepEqual(walk(rows.toReversed(), 'a'), result);
  const [, b, c, d, f, e] = result.matches;
  assert.equal(b.sourceDepth, 1);
  assert.equal(c.depth, 1);
  assert.equal(c.sourceDepth, 2);
  assert.deepEqual(c.links, [{ id: 'a', relation: 'reply' }, { id: 'b', relation: 'source' }]);
  assert.ok(b.basisChanged && c.basisChanged);
  assert.equal(d.sourceDepth, null);
  assert.equal(e.sourceDepth, null);
  assert.ok(!e.basisChanged && !d.basisChanged);
  assert.deepEqual(f.links, [{ id: 'a', relation: 'revision' }]);
  assert.equal(f.sourceDepth, null);
  const then = walk(rows, 'a', 'follow', { knownAt: at(3) });
  assert.deepEqual(ids(then), ['a', 'b', 'c']);
  assert.ok(then.matches[0].current && !then.matches[2].basisChanged);
  assert.deepEqual(ids(walk(rows, 'a', 'follow', { limit: 2, offset: 2 })), ['c', 'd']);
  assert.equal(walk(rows.map(r => r.id === 'a' ? { ...r, state: 'hidden' } : r), 'a').total, 0);
});

test('两处引用既不拆为单一答复也不当成两份独立依据。失去一处就不能再从后续记录带回', () => {
  const a = speech('a', 1, '先买船票。');
  const b = speech('b', 2, '还是坐车？');
  const c = speech('c', 3, '下周我再想。', { quotes: ['a', 'b'] });
  const later = speech('d', 4, '好。', { replyTo: 'c' });
  const rows = [a, b, c, later];
  assert.equal(recall(rows, { scope, cues: ['船票', '下周'] }).total, 0);
  assert.deepEqual(ids(walk(rows, 'c', 'basis')), ['c', 'a', 'b']);
  const found = walk(rows, 'b');
  assert.deepEqual(ids(found), ['b', 'c', 'd']);
  assert.deepEqual(found.matches[1].quotes, ['a', 'b']);
  assert.deepEqual(found.matches[1].links, [{ id: 'b', relation: 'quote' }]);
  assert.equal(found.matches[1].sourceDepth, null);
  for (const state of ['hidden', 'withdrawn', 'absent']) {
    const partial = state === 'absent' ? [b, c, later] : [{ ...a, state }, b, c, later];
    assert.deepEqual(ids(walk(partial, 'b')), ['b']);
    assert.equal(walk(partial, 'd', 'basis').total, 0);
    assert.equal(search(partial, '下周再说').total, 0);
  }
  for (const invalid of [{ quotes: ['a'] }, { quotes: ['a', 'a'] }, { quotes: ['a', 'd'] },
    { quotes: ['a', 'b'], replyTo: 'a' }, { quotes: ['a', 'b'], kind: 'judgment' }]) {
    assert.throws(() => walk([a, b, { ...c, ...invalid }, later], 'a'), /./);
  }
  assert.throws(() => walk([a, { ...b, kind: 'event' }, c], 'a'), { code: 'LEDGER_REPLY' });
  assert.throws(() => walk(rows, 'b', 'follow', { speaker: 'self' }), { code: 'QUERY' });
});

test('只要显式列入依据，兼作回复的同一父项仍需复核，不会重复计步', () => {
  const rows = [speech('a', 0, '明天到。'), speech('b', 1, '我记下了。', { replyTo: 'a', sources: ['a'] }),
    speech('c', 2, '改天再来。', { revises: 'a' })];
  const found = walk(rows, 'a').matches[1];
  assert.equal(found.depth, 1);
  assert.equal(found.sourceDepth, 1);
  assert.equal(found.basisChanged, true);
  assert.deepEqual(found.links.map(x => x.relation), ['reply', 'source']);
});

const changes = (rows, since, opts) => recall(rows, { scope, mode: 'changes', since, ...opts });
test('逐步看改动，首尾同文仍保留中间改动。同刻按已声明的版次，起点不重算', () => {
  const a = speech('first', 1, '先走栈桥。', { kind: 'judgment' });
  const b = speech('z', 2, '改从山边走。', { kind: 'judgment', revises: 'first', cues: ['栈桥在修'] });
  const c = speech('x', 2, a.text, { kind: 'judgment', revises: 'z', cues: ['施工结束了'] });
  const d = speech('w', 3, a.text, { kind: 'judgment', revises: 'x', cues: ['想沿河看风景'] });
  const rows = [d, b, c, a];
  const journey = changes(rows, at(1));
  assert.deepEqual(ids(journey), ['z', 'x', 'w']);
  assert.deepEqual(journey.matches.map(m => m.previous.id), ['first', 'z', 'x']);
  assert.deepEqual(journey.matches.map(m => m.change.number), [2, 3, 4]);
  assert.deepEqual(journey.matches[1].change.fields, ['text', 'cues']);
  assert.deepEqual(journey.matches[2].change.fields, ['cues']);
  assert.equal(journey.matches[2].text, a.text);
  assert.equal(changes(rows, at(3)).total, 0);
  const then = changes(rows, at(1), { knownAt: at(2) });
  assert.deepEqual(ids(then), ['z', 'x']);
  assert.equal(then.matches[1].current, true);
  assert.ok(!JSON.stringify(then).includes('风景'));
  // A later-only id cannot be used as a handle into an earlier snapshot.
  assert.equal(changes(rows, at(1), { knownAt: at(2), id: 'w' }).total, 0);
  assert.deepEqual(changes(rows.toReversed(), at(1), { id: 'x' }), journey);
  for (const opts of [{ knownAt: at(0) }, { cues: ['施工'] }, { from: at(1) }, { episode: 'fair' },
    { id: 'bad', kind: 'judgment' }, { clock: 'recorded' }]) {
    assert.throws(() => changes(rows, at(1), opts), { code: 'QUERY' });
  }
  assert.throws(() => search(rows, '栈桥', { since: at(1) }), { code: 'QUERY' });
});

test('依据更正带来复查，沿依据两步也找得到。被问起、被转引和已收起的新说法都不算新依据', () => {
  const a = speech('a', 1, '窗子正朝北。');
  const b = speech('b', 2, '窗边背光。', { kind: 'judgment', sources: ['a'] });
  const c = speech('c', 3, '在屋外写生。', { kind: 'plan', sources: ['b'] });
  const mentioned = speech('m', 4, '有人问我窗子的事。', { replyTo: 'a' });
  const revised = speech('r', 6, '我重新看过了，是朝东。', { revises: 'a' });
  const rows = [c, b, revised, a, mentioned];
  const result = changes(rows, at(4));
  assert.deepEqual(ids(result), ['r', 'b', 'c']);
  const plan = changes(rows, at(4), { kind: 'plan' }).matches[0];
  assert.equal(plan.depth, 2);
  assert.equal(plan.via, 'recheck');
  assert.deepEqual(plan.change, { at: at(6), corrected: 'r', source: 'a' });
  assert.ok(plan.current && plan.basisChanged && plan.text === c.text);
  assert.deepEqual(result, changes(rows.toReversed(), at(4)));
  assert.equal(changes(rows, at(4), { knownAt: at(5) }).total, 0);
  assert.equal(changes(rows, at(6)).total, 0);
  const sealed = rows.map(row => row === revised ? { ...row, state: 'hidden' } : row);
  assert.equal(changes(sealed, at(4)).total, 0);
  assert.equal(changes([b, c, mentioned, revised], at(4)).total, 0);
  const review = recall(sealed, { scope, mode: 'review' });
  assert.deepEqual(ids(review), ['c', 'b']);
  assert.ok(!JSON.stringify(review).includes(revised.text));
});

test('迟到补记按记入时间参加对照，早发生不等于当时已经写下', () => {
  const late = speech('one', 9, '当时钟坏了。', { kind: 'event', occurredAt: at(2) });
  const fresh = speech('two', 10, '到了码头。', { kind: 'event' });
  const history = changes([late, fresh], at(4));
  assert.deepEqual(history.matches.map(m => m.via), ['late', 'entry']);
  assert.equal(history.matches[0].occurredAt, at(2));
  assert.equal(history.matches[0].change.at, at(9));
  assert.equal(changes([late, fresh], at(4), { knownAt: at(8) }).total, 0);
});

const compare = (rows, parts, opts) => recall(rows, { scope, mode: 'compare', parts, ...opts });

test('两问各自核原文。不同日期、发言方、给定字样和邻近线索互不补空', () => {
  const a = speech('a', 1, '风筝先放在这里。', { speaker: 'other' });
  const b = speech('b', 2, '我没有答应。', { replyTo: 'a' });
  const c = speech('c', 3, '风筝改放窗台了。');
  const d = speech('d', 4, '风筝已经寄走。', { state: 'hidden' });
  const e = speech('e', 5, '包裹到了。');
  const parts = [
    { cues: ['风筝', '答应'], speaker: 'self' },
    { mode: 'revisit', cues: ['风筝放在哪儿'], checks: ['窗台'], from: at(3), clock: 'recorded' },
    { cues: ['包裹'] },
    { cues: ['风筝'], speaker: 'other' },
  ];
  const rows = [e, b, d, c, a];
  const result = compare(rows, parts, { knownAt: at(4) });
  assert.equal(result.status, 'partial');
  assert.equal(result.nextOffset, null);
  assert.deepEqual(ids(result), ['b', 'c', 'a']);
  assert.deepEqual(result.parts.map(p => [p.mode, p.total, p.considered]),
    [['find', 1, 1], ['revisit', 1, 1], ['find', 0, 0], ['find', 1, 1]]);
  assert.deepEqual(result.matches.map(m => m.hits.map(h => [h.part, h.via])),
    [[[1, 'reply']], [[2, 'clue']], [[4, 'text']]]);
  assert.equal(result.matches[0].question.id, 'a');
  assert.equal(result.matches[0].hits[0].locations[0].id, 'a');
  assert.deepEqual(result.matches[1].hits[0].observed, [0]);
  assert.equal(result.parts[1].inspection.together, 1);
  assert.deepEqual(result, compare([a, b, c], parts, { knownAt: at(4) }));
  assert.equal(compare(rows, parts).status, 'ok');
  assert.equal(compare([], parts).status, 'none');
});

test('一项可同时回应多问，只占一处。分别注明是原词、字样还是语境', () => {
  const rows = [speech('a', 1, '船票带了吗？'), speech('b', 2, '只带了一把伞。')];
  const result = compare(rows, [
    { mode: 'revisit', cues: ['船票'], checks: ['船票'] },
    { cues: ['把伞'] },
    { mode: 'revisit', cues: ['把伞'], checks: ['伞'] },
  ]);
  const found = result.matches.find(m => m.id === 'b');
  assert.equal(found.via, 'comparison');
  assert.equal(result.total, 2);
  assert.equal(found.hits.find(h => h.part === 1).via, 'nearby');
  assert.deepEqual(found.hits.find(h => h.part === 1).observed, []);
  assert.equal(found.hits.find(h => h.part === 2).via, 'text');
  assert.equal(found.hits.find(h => h.part === 2).locations[0].id, 'b');
  assert.deepEqual(found.hits.find(h => h.part === 3).observed, [0]);
  assert.ok(!found.locations && !found.terms && !found.replyTo && !found.question);
});

test('同一批问题轮流取不同候选，查完摘要仍会标出未纳入的长尾，页长不改变总次序', () => {
  const rows = Array.from({ length: 30 }, (_, i) => speech(String(i), i, i % 3 ? '海鸟越过窗口。' : '蓝瓶放在窗口。'));
  const parts = [{ cues: ['窗口'] }, { cues: ['蓝瓶'] }, { cues: ['海鸟'] }];
  const one = compare(rows, parts, { limit: 100 });
  assert.equal(one.status, 'partial');
  assert.deepEqual(one.parts.map(m => [m.total, m.considered]), [[30, 8], [10, 8], [20, 8]]);
  assert.equal(one.total, 16);
  assert.equal(one.nextOffset, null);
  const all = [];
  for (let offset = 0; offset !== null;) {
    const page = compare(rows.toReversed(), parts, { limit: 3, offset });
    assert.deepEqual(page.parts, one.parts);
    all.push(...page.matches);
    offset = page.nextOffset;
  }
  assert.deepEqual(one.matches, all);
  assert.equal(new Set(ids(one)).size, one.total);
  assert.deepEqual(ids(compare(rows, parts)), ids(one).slice(0, 8));
  for (const [i, p] of parts.entries()) {
    const other = recall(rows, { scope, ...p, limit: 8 });
    for (const [j, id] of ids(other).entries())
      assert.ok(all.find(m => m.id === id).hits.some(h => h.part === i + 1 && h.rank === j + 1));
  }
});

test('对照只能共用一个授权范围和记入上界。不接受嵌套、空洞、取值器或子问另设页码', () => {
  const yes = { cues: ['船票'] };
  const pair = [yes, yes];
  let reads = 0;
  const getter = Object.defineProperty(pair.slice(), 1, { get() { reads++; return yes; } });
  for (const bad of [[], getter, [yes], [yes, , yes], Array(5).fill(yes), [yes, null],
    ...[{ scope }, { knownAt: at(5) }, { limit: 1 }, { offset: 1 }, { mode: 'compare', parts: pair },
      { mode: 'review' }, { mode: 'explore' }].map(opts => [yes, { ...yes, ...opts }])]) {
    assert.throws(() => compare([], bad), { code: 'QUERY' });
  }
  for (const extra of [{ speaker: 'self' }, { id: 'a' }, { mode: 'find', cues: ['船票'] }, { limit: null }])
    assert.throws(() => compare([], pair, extra), { code: 'QUERY' });
  assert.equal(reads, 0);
});

test('长档里一千多条回信共享出处。挤掉旧的打分明细、调整文件顺序或翻页都不能丢失引用', () => {
  const n = 1220;
  const invite = speech('a', 0, '5月6日的新灯展要改期吗？');
  const responses = Array.from({ length: n }, (_, i) =>
    speech('r' + i, i + 1, '5月6日灯展大门先开。', { replyTo: 'a', speaker: 'other' }));
  const short = [invite, ...responses];
  const rest = Array.from({ length: 8193 - short.length }, (_, i) =>
    speech('x' + i, i + n + 1, '灯展也许要改期。', { episode: 'different' }));
  const rows = [...short, ...rest];
  const q = { mode: 'revisit', cues: ['灯展5月6日改期吗？'], episode: 'fair', checks: ['灯展'] };
  const compareQuery = { scope, mode: 'compare', parts: [q, { mode: 'revisit', cues: ['另一个问题'] }] };
  const single = recall(short, { scope, ...q, limit: 8 });
  const long = recall(rows, { scope, ...q, limit: 8 });
  assert.equal(single.total, n + 1);
  assert.deepEqual(long, single);
  assert.deepEqual(recall(rows.toReversed(), { scope, ...q, limit: 8 }), single);
  assert.deepEqual(ids(recall(rows, compareQuery)), ids(single));
  const whole = [single, recall(rows, { scope, ...q, offset: n, limit: 1 })];
  const origin = whole.flatMap(r => r.matches).find(m => m.id === 'a');
  assert.equal(origin?.neighbors.length, n);
  assert.ok(origin.neighbors.every(r => r.relation === 'repliedBy'));
  for (const offset of [1023, n - 4]) {
    assert.deepEqual(recall(rows, { scope, ...q, offset }), recall(short, { scope, ...q, offset }));
  }
  const hidden = rows.map(r => r.id === 'a' ? { ...r, state: 'withdrawn', text: '' } : r);
  assert.equal(recall(hidden, { scope, ...q }).status, 'none');
});

test('calendar 从年到月日再到一条。两个午夜、跨年补记、改口与早先截止各守本义', () => {
  const a = '2030-12-31T15:59:59.999Z', b = '2030-12-31T16:00:00.000Z';
  const c = '2031-01-05T00:15:30.123Z', d = '2031-03-10T12:00:00.000Z';
  const rows = [
    speech('q', 1, '窗边那本书', { recordedAt: a, occurredAt: a, speaker: 'other' }),
    speech('r', 1, '那本书没看完。', { recordedAt: b, replyTo: 'q' }),
    speech('s', 1, '次日补入的借书记录', { recordedAt: c, occurredAt: a }),
    speech('t', 1, '那本书还给她了。', { recordedAt: d, revises: 'r', review: 'tentative' }),
  ];
  const base = { mode: 'calendar', scope, unit: 'year', offsetMinutes: 480, clock: 'recorded' };
  const ask = extra => recall(rows, { ...base, ...extra });
  const drill = (p, unit, more) => ask({ from: p.from, to: p.to, unit, ...more });
  const index = ask();
  assert.equal(index.total, 2);
  assert.equal(index.entries, 4);
  assert.equal(index.activeDays, 4);
  assert.deepEqual(index.periods.map(p => [p.period, p.entries, p.activeDays, p.noOccurrence, p.otherDay, p.historical, p.review]),
    [['2030', 1, 1, 0, 0, 0, 0], ['2031', 3, 3, 2, 1, 1, 1]]);
  assert.doesNotMatch(JSON.stringify(index), /窗边|看完|次日|那本|还给|shore|fair|tentative|speaker|revises/);
  const months = drill(index.periods[1], 'month');
  assert.deepEqual(months.periods.map(p => p.period), ['2031-01', '2031-03']);
  const days = drill(months.periods[0], 'day');
  assert.deepEqual(days.periods.map(p => p.period), ['2031-01-01', '2031-01-05']);
  const first = drill(days.periods[0], 'entry');
  assert.deepEqual(ids(first), ['r']);
  assert.equal(first.matches[0].current, false);
  assert.doesNotMatch(JSON.stringify(first), /窗边|还给她/);
  assert.deepEqual(ask({ knownAt: b }).periods.map(p => [p.period, p.historical]), [['2030', 0], ['2031', 0]]);
  const late = ask({ unit: 'day', clock: 'occurred' });
  assert.equal(late.entries, 2);
  assert.equal(late.activeDays, 1);
  assert.equal(late.periods[0].otherDay, 1);
  assert.deepEqual(ids(drill(late.periods[0], 'entry', { clock: 'occurred' })), ['q', 's']);
  assert.equal(ask({ clock: 'occurred', knownAt: b }).entries, 1);
  assert.equal(ask({ offsetMinutes: 0 }).periods[0].entries, 2);
  const justOne = ask({ unit: 'day', from: b, to: c, speaker: 'self', cues: ['借书'] });
  assert.equal(justOne.periods[0].from, c);
  assert.equal(justOne.periods[0].to, c);
  assert.deepEqual(recall(rows.toReversed(), base), index);
});

test('年历不从提示补正文，不用两句拼命中。撤回、更名、缺失来源和版本都服从同一视图', () => {
  const rows = [
    speech('a', 1, '蓝信封'),
    speech('b', 2, '十月里收到的', { replyTo: 'a' }),
    speech('c', 3, '蓝信封的内容', { cues: ['十月'] }),
    speech('d', 4, '十月的蓝信封', { sources: ['a', 'c'] }),
    speech('e', 5, '十月的蓝信封', { sources: ['missing'] }),
    speech('f', 6, '十月的蓝信封', { state: 'hidden' }),
  ];
  const query = { scope, mode: 'calendar', unit: 'day', clock: 'recorded', offsetMinutes: -210, cues: ['十月', '蓝信封'] };
  const result = recall(rows, query);
  assert.equal(result.entries, 1);
  const detail = { ...query, unit: 'entry', from: at(1), to: at(6) };
  assert.deepEqual(ids(recall(rows, detail)), ['d']);
  rows[0].state = 'withdrawn';
  assert.deepEqual(recall(rows, query).periods, []);
  assert.deepEqual(ids(recall(rows, detail)), []);
  assert.deepEqual(recall(rows, { ...query, knownAt: at(4) }).periods, []);
  for (const invalid of [{ clock: undefined }, { unit: undefined }, { unit: 'week' }, { unit: 'entry' },
    { unit: 'entry', from: at(0), to: at(100000) }, { offsetMinutes: 841 }, { offsetMinutes: -841 },
    { offsetMinutes: 0.5 }, { id: 'a' }, { cues: ['蓝'] }, { cues: [] }, { checks: ['十月'] },
    { parts: [{ cues: ['蓝信封'] }, { cues: ['十月'] }] }, { mode: 'find' }, { mode: 'revisit' }]) {
    assert.throws(() => recall(rows, { ...query, ...invalid }), { code: 'QUERY' });
  }
});

test('指定一句后读上下文，所见只限本段前后四句、五分钟内，不把近邻写成明确回复', () => {
  const query = { scope, mode: 'context', id: 'c6' };
  const rows = Array.from({ length: 13 }, (_, i) => speech('c' + i, i * 75, '候船' + i));
  const body = [...rows].reverse();
  const answer = recall(body, query);
  assert.equal(answer.status, 'ok');
  assert.deepEqual(ids(answer), ['c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10']);
  assert.deepEqual(answer.matches.map(r => r.relative), [-4, -3, -2, -1, 0, 1, 2, 3, 4]);
  assert.ok(answer.matches.every(r => !r.neighbors && !r.replyTo && !r.question &&
    r.via === (r.id === 'c6' ? 'anchor' : 'context')));
  assert.deepEqual(ids(recall(body, { ...query, offset: 3, limit: 2 })), ['c5', 'c6']);
  assert.deepEqual(ids(recall(body, { ...query, knownAt: at(450) })), ['c2', 'c3', 'c4', 'c5', 'c6']);
  assert.equal(recall(body, { ...query, knownAt: at(449) }).total, 0);
  assert.equal(recall(body, { ...query, id: 'missing' }).total, 0);
  assert.deepEqual(ids(recall([...body, speech('elsewhere', 450, '邻场', { episode: 'away' })], query)), ids(answer));
  assert.deepEqual(ids(recall([...body, speech('t', 450, '同刻')], query)), ['c6']);
  assert.deepEqual(ids(recall([...body, speech('t', 150, '时间并列')], query)), ids(answer).slice(1));
  assert.deepEqual(ids(recall([...body, speech('t', 525, '先后不清')], query)), ids(answer).slice(0, 5));
  rows[2].recordedAt = at(149);
  rows[10].recordedAt = at(751);
  assert.deepEqual(ids(recall(body, query)), ids(answer).slice(1, -1));
  rows[5].state = 'hidden';
  rows[7].replyTo = 'c5';
  assert.deepEqual(ids(recall(body, query)), ['c3', 'c4', 'c6', 'c8', 'c9']);
  rows[5].state = 'visible';
  delete rows[6].episode;
  assert.deepEqual(ids(recall(body, query)), ['c6']);
  rows[6].state = 'withdrawn';
  assert.equal(recall(body, query).total, 0);
  for (const other of [{ cues: ['候船'] }, { speaker: 'self' }, { episode: 'fair' },
    { id: '' }, { from: at(3) }, { favor: 'self' }, { checks: ['候'] }]) {
    assert.throws(() => recall(body, { ...query, ...other }), { code: 'QUERY' });
  }
});

test('同一位讲述者的想象、回忆和未标明来源的内容分开选，附带的正文也遵守范围', () => {
  const q = speech('q', 1, '画一张白帆立在坝顶的画', { frame: 'imagined' });
  const a = speech('a', 2, '然后有一阵海风', { frame: 'recalled', replyTo: 'q' });
  const b = speech('b', 3, '然后有一阵海风', { frame: 'dreamed', revises: 'a' });
  const c = speech('c', 4, '坝顶的白帆我也写过', { frame: 'recalled', sources: ['q'] });
  const d = speech('d', 5, '白帆贴在窗上');
  const rows = [a, b, c, d, q];
  const only = { scope, basisFrame: 'recalled' };
  const query = opts => recall(rows, { ...only, ...opts });
  assert.deepEqual(ids(query({ cues: ['海风'] })), ['a']);
  const first = query({ cues: ['海风'] }).matches[0];
  assert.equal(first.revision, null);
  assert.ok(!('question' in first));
  assert.equal(query({ cues: ['白帆', '海风'] }).total, 0);
  assert.equal(query({ cues: ['白帆', '海风'], basisFrame: undefined }).matches[0].question.frame, 'imagined');
  assert.deepEqual(ids(query({ cues: ['白帆'], basisFrame: 'unknown' })), ['d']);
  assert.deepEqual(ids(query({ cues: ['白帆'], basisFrame: 'mixed' })), ['c']);
  assert.equal(query({ mode: 'revisit', cues: ['白帆'], checks: ['坝顶'] }).inspection.together, 0);
  assert.equal(query({ mode: 'explore', cues: ['白帆'] }).total, 0);
  assert.deepEqual(ids(query({ mode: 'timeline', episode: 'fair' })), ['a']);
  assert.equal(query({ mode: 'calendar', unit: 'year', clock: 'recorded', offsetMinutes: 0 }).entries, 1);
  assert.equal(query({ mode: 'review' }).total, 0);
  assert.ok(!ids(search(rows, '白帆')).includes('a'));
  const compared = recall(rows, { scope, mode: 'compare', parts: [
    { mode: 'revisit', cues: ['海风'], basisFrame: 'recalled' },
    { cues: ['白帆'], basisFrame: 'imagined' },
  ] });
  assert.deepEqual(ids(compared), ['a', 'q']);
  assert.ok(!compared.matches[0].question && compared.matches[0].revision === null);
  for (const invalid of [{ mode: 'trace', id: 'a' }, { mode: 'follow', id: 'a' },
    { mode: 'basis', id: 'a' }, { mode: 'context', id: 'a' }, { mode: 'changes', since: at(0) },
    { cues: ['白帆'], basisFrame: 'true' }, { cues: ['白帆'], basisFrame: null }])
    assert.throws(() => query(invalid), { code: 'QUERY' });
});

test('整段复述可在开头之后给线索，保留原文，超长拒绝而不截断', () => {
  const body = '风衣口袋里还有砂纸，最下面是把红柄钳子。';
  const rows = [speech('x', 1, body, { frame: 'recalled' }),
    speech('y', 3, body, { frame: 'imagined' })];
  const tell = (cue, opts) => search(rows, cue, { mode: 'retell', basisFrame: 'recalled', ...opts });
  const story = '🌊'.repeat(4086) + '\r\n\t 红柄钳子　 ';
  assert.equal([...story].length, 4096);
  assert.equal(search(rows, [...story].slice(0, 384).join('')).total, 0);
  assert.throws(() => search(rows, story), { code: 'QUERY' });
  const result = tell(story, { checks: ['砂纸'] });
  assert.equal(result.mode, 'retell');
  assert.deepEqual(ids(result), ['x']);
  assert.equal(result.matches[0].text, body);
  assert.equal(result.inspection.together, 1);
  assert.deepEqual(tell('红柄\n钳子'), tell('红柄 钳子'));
  assert.deepEqual(tell('红柄钳子'), { ...search(rows, '红柄钳子', { basisFrame: 'recalled' }), mode: 'retell' });
  for (const bad of [story + ' ', '\u000b玻璃', '\u0000山林', '白\u202e帆', '羽\ud800', ' a\t\n', 12, null])
    assert.throws(() => tell(bad), { code: 'QUERY' });
  assert.throws(() => tell('红柄', { cues: ['红柄', '钳子'] }), { code: 'QUERY' });
  assert.throws(() => recall(rows, { scope, mode: 'compare', parts: [{ mode: 'retell', cues: ['长信'] },
    { cues: ['短句'] }] }), { code: 'QUERY' });
});

test('两条不同来源的材料即便都带着不明依据，也不能互借热度', () => {
  const linked = [
    speech('p', 0, '据说有一张旧报纸。'),
    speech('x', 1, '那时门上有一只纸鹤。', { frame: 'imagined', sources: ['p'] }),
    speech('y', 2, '没看见。', { frame: 'recalled', replyTo: 'x', sources: ['p'] }),
  ];
  for (const frame of [undefined, 'unknown']) {
    const result = search(linked, '纸鹤', { basisFrame: frame });
    assert.deepEqual(ids(result), ['x']);
    assert.equal(result.matches[0].basisFrame, 'unknown');
  }
  assert.deepEqual(ids(recall(linked, { scope, mode: 'context', id: 'x' })), ['p', 'x', 'y']);
  assert.deepEqual(ids(search(linked.map(r => ({ ...r, frame: 'mixed' })), '纸鹤')), ['x']);
  assert.deepEqual(ids(search(linked.map(r => ({ ...r, frame: 'recalled' })), '纸鹤')).sort(), ['p', 'x', 'y']);
});

test('密集重述跨过逐行暂存上限后，分词、匹配、同分次序和续页与独立扫描一致', () => {
  const body = Array.from({ length: 376 }, (_, i) => String.fromCodePoint(0x5c00 + i)).join('');
  const query = body + ' 夜班';
  const rows = Array.from({ length: 257 }, (_, i) =>
    speech(String(i), i, i % 9 ? body : query, { episode: 'd' + i }));
  const opts = { offset: 5, limit: 6, checks: ['夜班'] };
  const direct = search(rows, query, opts);
  const replay = search(rows.toReversed(), query, { ...opts, mode: 'retell' });
  assert.equal(replay.total, rows.length);
  assert.equal(replay.nextOffset, 11);
  assert.equal(replay.inspection.together, 29);
  assert.deepEqual(ids(replay), ['207', '198', '189', '180', '171', '162']);
  assert.deepEqual(replay, { ...direct, mode: 'retell' });
});

test('同文改作想象也留下来源变动。按现行依据查，先核当时，再计页数', () => {
  const one = speech('a', 1, '海堤上有黄雨衣。', { frame: 'recalled' });
  const prior = speech('b', 2, '雨衣的主人。', { frame: 'recalled', sources: ['a'] });
  const early = speech('c', 3, '带上雨衣。', { frame: 'recalled', kind: 'plan', sources: ['b'] });
  const changed = { ...one, id: 'd', recordedAt: at(4), revises: 'a', frame: 'imagined' };
  const fresh = speech('e', 5, '雨衣还在衣架。', { frame: 'recalled' });
  const rows = [fresh, early, changed, prior, one];
  const ask = opts => recall(rows, { scope, currentOnly: true, ...opts });
  assert.deepEqual(changes(rows, at(3), { id: 'a' }).matches[0].change.fields, ['frame']);
  assert.deepEqual(ids(ask({ cues: ['雨衣'], basisFrame: 'recalled' })), ['e']);
  assert.deepEqual(ids(ask({ cues: ['雨衣'] })), ['e', 'd']);
  assert.deepEqual(ids(ask({ cues: ['雨衣'], knownAt: at(3) })), ['c', 'b', 'a']);
  assert.deepEqual(ids(ask({ cues: ['雨衣'], currentOnly: false })), ['e', 'd', 'c', 'b', 'a']);
  const top = ask({ cues: ['雨衣'], limit: 1 });
  assert.equal(top.total, 2);
  assert.equal(top.nextOffset, 1);
  assert.deepEqual(ids(ask({ cues: ['雨衣'], limit: 1, offset: 1 })), ['d']);
  assert.deepEqual(ids(ask({ mode: 'timeline', episode: 'fair' })), ['d', 'e']);
  const held = rows.map(r => r.id === changed.id ? { ...changed, state: 'hidden', text: '' } : r);
  assert.deepEqual(ids(recall(held, { scope, currentOnly: true, cues: ['雨衣'] })), ['e']);
  assert.deepEqual(ids(recall(held, { scope, currentOnly: true, cues: ['雨衣'], knownAt: at(3) })), ['c', 'b', 'a']);
  assert.throws(() => ask({ cues: ['雨衣'], offset: 2 }), { code: 'QUERY' });
});

test('依据待核沿 sources 到底，提过、答过和修订过都不自动继承看法', () => {
  const rows = [
    speech('a', 1, '风铃失踪的那天', { review: 'tentative' }),
    speech('b', 2, '同一日的海浪。', { sources: ['a'] }),
    speech('c', 3, '记下她的日子。', { sources: ['b', 'd'] }),
    speech('d', 2, '先别写下。', { replyTo: 'a' }),
    speech('e', 4, '参看原句。', { quotes: ['b', 'd'] }),
    speech('g', 5, '等她回来。', { review: 'inherited' }),
    speech('h', 6, '这次单独确认。', { revises: 'g' }),
    speech('i', 7, '确认之后再走。', { sources: ['h'] }),
  ];
  const ask = opts => recall(rows, { scope, ...opts });
  const review = ask({ mode: 'review' });
  assert.deepEqual(ids(review), ['c', 'b', 'a']);
  assert.deepEqual(review.matches.map(r => r.basisReview), [true, true, undefined]);
  assert.ok(!review.matches[0].basisChanged && !review.matches[0].review);
  const calendar = { mode: 'calendar', unit: 'day', clock: 'recorded', offsetMinutes: 0 };
  assert.equal(ask(calendar).periods[0].review, 3);
  assert.equal(ask({ ...calendar, currentOnly: true }).entries, 4);
  assert.deepEqual(ids(ask({ mode: 'timeline', episode: 'fair', currentOnly: true })), ['d', 'e', 'h', 'i']);
  const active = { currentOnly: true };
  assert.deepEqual(ids(ask({ ...active, cues: ['别写'] })), ['d']);
  assert.equal(ask({ ...active, cues: ['别写'] }).matches[0].question, undefined);
  assert.equal(ask({ ...active, cues: ['失踪', '别写'] }).total, 0);
  assert.equal(ask({ ...active, mode: 'revisit', cues: ['风铃失踪'] }).total, 0);
  assert.equal(ask({ ...active, mode: 'retell', cues: ['风铃失踪的那天'] }).total, 0);
  assert.equal(ask({ ...active, mode: 'explore', cues: ['风铃失踪'] }).total, 0);
  const parts = [{ cues: ['失踪', '别写'] }, { mode: 'revisit', cues: ['海浪'] }, { cues: ['原句'] }];
  const batch = ask({ mode: 'compare', currentOnly: true, parts });
  assert.deepEqual(ids(batch), ['e']);
  assert.deepEqual(batch.parts.map(r => r.total), [0, 0, 1]);
  for (const invalid of [{ mode: 'trace', id: 'i' }, { mode: 'basis', id: 'a' }, { mode: 'follow', id: 'a' },
    { mode: 'context', id: 'i' }, { mode: 'review' }, { mode: 'changes', since: at(0) },
    { mode: 'compare', parts: [{ ...parts[0], currentOnly: false }, parts[2]] },
    ...[1, null, 'true'].map(currentOnly => ({ cues: ['失踪'], currentOnly }))])
    assert.throws(() => ask({ ...active, ...invalid }), { code: 'QUERY' });
});

test('记入时间线可以单独翻未分段发言，不改同场读法和权限', () => {
  const rows = Array.from({ length: 13 }, (_, j) => {
    const r = speech('s' + j, 15 * j, j === 6 ? '退潮信号' : '浪花' + j,
      { speaker: j % 2 ? 'other' : 'self', occurredAt: at(0) });
    delete r.episode;
    return r;
  });
  const q = { mode: 'timeline', scope, clock: 'recorded', id: 's6' };
  const plain = { mode: 'context', scope, id: 's6' };
  assert.deepEqual(ids(recall(rows, plain)), ['s6']);
  assert.deepEqual(ids(search(rows, '退潮信号')), ['s6']);
  const before = JSON.stringify(rows);
  const view = recall(rows.slice().reverse(), q);
  assert.equal(view.mode, 'timeline');
  assert.equal(view.centered, true);
  assert.deepEqual(ids(view), rows.slice(2, 11).map(r => r.id));
  assert.deepEqual(view.matches.map(x => x.relative), [-4, -3, -2, -1, 0, 1, 2, 3, 4]);
  for (const row of view.matches) {
    assert.equal(row.via, row.relative ? 'recordedAt' : 'anchor');
    assert.ok(!row.episode && !row.neighbors && !row.revision && !row.question);
  }
  assert.deepEqual(ids(recall(rows, { ...q, knownAt: at(90) })), ids(view).slice(0, 5));
  assert.deepEqual(ids(recall(rows, { ...q, knownAt: at(89) })), []);
  const page = recall(rows, { ...q, limit: 4 });
  assert.equal(page.nextOffset, 4);
  const rest = recall(rows, { ...q, offset: page.nextOffset });
  assert.deepEqual(page.matches.concat(rest.matches), view.matches);
  assert.equal(rest.nextOffset, null);
  assert.equal(JSON.stringify(rows), before);
  const change = (n, values) => rows.map((r, j) => n === j ? { ...r, ...values } : r);
  assert.deepEqual(ids(recall(change(6, { state: 'withdrawn' }), q)), []);
  assert.deepEqual(ids(recall(change(6, { kind: 'judgment' }), q)), []);
  assert.deepEqual(ids(recall(change(6, { sources: ['absent'] }), q)), []);
  assert.deepEqual(ids(recall(change(7, { episode: 'known' }), q)), ids(view).slice(0, 5));
  assert.deepEqual(ids(recall(change(7, { recordedAt: at(90) }), q)), ['s6']);
  assert.deepEqual(ids(recall(change(11, { recordedAt: at(150) }), q)), ids(view).slice(0, 8));
  assert.deepEqual(ids(recall(change(2, { state: 'hidden' }), q)), ['s1', ...ids(view).slice(1)]);
  for (const extra of [
    { clock: 'occurred' }, { clock: undefined }, { kind: 'speech' }, { speaker: 'self' },
    { currentOnly: true }, { episode: 'fair' }, { basisFrame: 'recalled' }, { from: at(1), to: at(80) },
    { checks: ['潮'] }, { cues: ['潮汐'] }, { id: '' }, { id: null }, { id: 'x'.repeat(513) }, { offset: 9 },
  ]) assert.throws(() => recall(rows, { ...q, ...extra }), { code: 'QUERY' });
});

test('按原件查记入次序，两侧分别到五分钟为止，跨日、引文和已知分界保留原意', () => {
  const rows = [
    speech('p', 499, '前一晚'), speech('a', 500, '甲'), speech('b', 799, '乙'),
    speech('x', 800, '下一班', { replyTo: 'p', occurredAt: at(0) }),
    speech('c', 1100, '丙'), speech('d', 1101, '丁'),
  ];
  const q = { mode: 'timeline', scope, clock: 'recorded', id: 'x' };
  for (const r of rows) r.recordedAt = new Date(Date.parse(r.recordedAt) + 49_600_000).toISOString();
  assert.notEqual(rows[1].recordedAt.slice(0, 10), rows[3].recordedAt.slice(0, 10));
  const result = recall(rows, q);
  assert.deepEqual(ids(result), ['a', 'b', 'x', 'c']);
  assert.equal(result.matches[2].replyTo, 'p');
  assert.ok(!result.matches[2].question);
  rows[2].episode = 'different';
  assert.deepEqual(ids(recall(rows, q)), ['x', 'c']);
  assert.deepEqual(ids(recall(rows, { ...q, id: 'b' })), ['b']);
  assert.deepEqual(ids(recall(rows, { scope, mode: 'context', id: 'x' })), ['a', 'x', 'c']);
  rows[0].state = 'withdrawn';
  assert.deepEqual(ids(recall(rows, q)), []);
});

test('单条写齐的原句不靠相似度入选。逐字复核和钱数写法都在同一条', () => {
  const ask = { scope, mode: 'revisit', cues: ['那张票你花了多少钱？'], checks: ['旧码头'] };
  const item = speech('first', 3, '🌊旧码头的渡船十二元，没买。', { replyTo: 'p' });
  const parent = speech('p', 1, '和天气无关。');
  const rows = [item, parent, speech('c', 4, '旧码头', { cues: ['九元'] }),
    speech('d', 5, '十三元', { replyTo: 'c' }),
    ...Array.from({ length: 12 }, (_, i) => speech('k' + i, i + 8, '那张票你花了多少钱？', { episode: 'noise' }))];
  const old = recall(rows, ask);
  assert.equal(old.inspection.together, 1);
  assert.ok(!ids(old).includes('first'));
  const query = { ...ask, sameEntry: true };
  const result = recall(rows, query);
  assert.deepEqual(ids(result), ['first']);
  assert.equal(result.sameEntry.current, 1);
  assert.deepEqual(result.sameEntry.markers, [{ kind: 'literal', text: '旧码头' }, { kind: 'cost' }]);
  const x = result.matches[0];
  assert.equal(x.via, 'sameEntry');
  assert.equal(x.text, item.text);
  assert.equal(x.replyTo, 'p');
  assert.ok(!x.question && !x.neighbors && !x.terms && !x.revision);
  assert.deepEqual(x.locations, [{ id: 'first', field: 'text', start: 2, end: 5 }]);
  assert.deepEqual(recall(rows, ask), old);
  assert.deepEqual(recall(rows.toReversed(), query), result);
  assert.equal(recall(rows, { ...query, knownAt: at(2) }).total, 0);
  assert.equal(recall(rows, { ...query, from: at(4), clock: 'recorded' }).total, 0);
  assert.equal(recall(rows, { ...query, speaker: 'other' }).total, 0);
  assert.equal(recall(rows, { ...query, episode: 'noise' }).total, 0);
  assert.equal(recall(rows, { ...query, to: at(10), clock: 'occurred' }).total, 0);
  assert.equal(recall([{ ...parent, state: 'hidden' }, item], query).total, 0);
  // Literal and shape checks intentionally permit false friends. Do not claim payment.
  const phrasing = speech('x', 6, '旧码头捡了一块木头。');
  assert.equal(recall([phrasing], query).total, 1);
});

test('无相同问法也能逐项翻齐，提示、不同版本和不同话不能凑一条', () => {
  const q = { scope, mode: 'revisit', cues: ['那晚决定什么？'], checks: ['帆', '金'] };
  const v = { ...q, sameEntry: true };
  const old = speech('s', 1, '帆缘涂金。', { kind: 'judgment' });
  const next = speech('p', 4, '换成白色。', { kind: 'judgment', revises: old.id });
  const parts = [speech('b', 1, '帆', { cues: ['金'] }), speech('c', 2, '金', { replyTo: 'b' }),
    speech('x', 7, '帆上金币', { state: 'hidden' }), speech('gone', 7, '帆上金币', { sources: ['no'] })];
  const rows = [old, next, ...parts];
  assert.equal(recall(parts, v).total, 0);
  const normal = recall(rows, q);
  assert.equal(normal.total, 0);
  assert.equal(normal.inspection.together, 1);
  const result = recall(rows, v);
  assert.equal(result.sameEntry.current, 0);
  assert.deepEqual(ids(result), ['s']);
  assert.equal(result.matches[0].current, false);
  assert.ok(!('revision' in result.matches[0]));
  assert.equal(recall(rows, { ...v, currentOnly: true }).total, 0);
  assert.equal(recall(rows, { ...v, currentOnly: true, knownAt: at(2) }).total, 1);
  assert.equal(recall(rows, { ...v, basisFrame: 'imagined' }).total, 0);
  const enough = rows.concat([speech('e', 9, '帆上金币'), speech('a', 9, '金币上的帆')]);
  const retell = { ...v, mode: 'retell', cues: ['我们经过长廊\n 一起画画。'.repeat(130)] };
  const page = recall(enough, { ...retell, limit: 2 });
  assert.equal(page.mode, 'retell');
  assert.deepEqual(ids(page), ['a', 'e']);
  assert.equal(page.nextOffset, 2);
  const rest = recall(enough, { ...retell, offset: 2 });
  assert.deepEqual(ids(rest), ['s']);
  assert.equal(rest.nextOffset, null);
  assert.equal(page.sameEntry.current, 2);
  for (const bad of [{ mode: 'find' }, { checks: undefined }, { sameEntry: 1 }, { checks: [] },
    { checks: ['帆', '帆'] }, { across: true }, { favor: 'self' }, { offset: 1 }]) {
    assert.throws(() => recall(rows, { ...v, ...bad }), { code: 'QUERY' });
  }
  assert.throws(() => recall(rows, { scope, mode: 'compare', parts: [
    { mode: 'revisit', checks: q.checks, cues: q.cues, sameEntry: true },
    { mode: 'find', cues: ['金币'] },
  ] }), { code: 'QUERY' });
});

test('同条筛选和逐项统计共用核词、日期、时间、金额的判定', () => {
  const query = { mode: 'revisit', scope, cues: ['六月十二日几点开门，票价多少钱？'], checks: ['蓝屋', '塔'] };
  const same = { ...query, sameEntry: true };
  const rows = [
    speech('a', 1, '蓝屋的塔６月１２号 19:00 开门，票十二元。'),
    speech('b', 2, '蓝屋的塔六月十二日19:00，20元吗？', { speaker: 'other' }),
    speech('c', 3, '蓝屋的塔不是6月12日19:00开门。', { cues: ['十元'] }),
    speech('d', 4, '蓝屋的塔6月13日19:00开门，8元。'),
    speech('e', 5, '蓝屋的塔6月12日开门，8元。'),
    speech('f', 6, '蓝屋的塔 6月12日 ６点，8元。', { state: 'withdrawn' }),
  ];
  const visible = recall(rows, same);
  assert.deepEqual(ids(visible), ['b', 'a']);
  assert.deepEqual(visible.sameEntry.markers.map(m => m.kind), ['literal', 'literal', 'monthDay', 'clock', 'cost']);
  for (const extra of [{}, { speaker: 'self' }, { knownAt: at(1) }, { from: at(3), clock: 'recorded' }]) {
    const normal = recall(rows, { ...query, ...extra });
    const page = recall(rows, { ...same, ...extra });
    assert.equal(page.total, normal.inspection.together);
    assert.equal(page.sameEntry.current, normal.inspection.currentTogether);
    for (const x of page.matches) assert.deepEqual(x.locations.map(loc => x.text.slice(loc.start, loc.end)), query.checks);
  }
});

test('从一刻回到那一日。分日与分时都依据所选固定时差，两端含毫秒，不随主机时区', () => {
  const at = '2024-03-01T01:59:59.999+08:00';
  assert.deepEqual(calendarBounds(at, 345), { from: '2024-02-28T18:15:00.000Z', to: '2024-02-29T18:14:59.999Z' });
  assert.deepEqual(calendarBounds(at, 345, 23), { from: '2024-02-29T17:15:00.000Z', to: '2024-02-29T18:14:59.999Z' });
  assert.deepEqual(calendarBounds('1969-12-31T23:40:00Z', -210, 0),
    { from: '1969-12-31T03:30:00.000Z', to: '1969-12-31T04:29:59.999Z' });
  assert.deepEqual(calendarBounds('2019-12-31T10:00:00Z', 840, 0),
    { from: '2019-12-31T10:00:00.000Z', to: '2019-12-31T10:59:59.999Z' });
  for (const h of [null, false, 1.5, '1', -1, 24, NaN, Infinity]) assert.throws(() => calendarBounds(at, 0, h));
  for (const o of [null, 841, -841, 1.5, '0', NaN]) assert.throws(() => calendarBounds(at, o));
  for (const [t, offset] of [['0000-01-01T00:00:00Z', 1], ['9999-12-31T22:00:00Z', -1],
    ['0000-01-01T00:00:00Z', -1], ['9999-12-31T23:00:00Z', 60], ['2024-02-30T00:00:00Z', 0],
    ['2024-02-01T01:01:01-00:00', 0], ['2024-02-01', 0]]) assert.throws(() => calendarBounds(t, offset));
});

test('小时只在同一日内展开。有记入、迟记、缺发生时刻及同刻的原件，前后两天不漏进来', () => {
  const start = Date.parse('2024-02-28T18:15:00Z'), stamp = delta => new Date(start + delta).toISOString();
  const rows = Array.from({ length: 24 }, (_, h) => speech('h' + h, 0, '第' + h + '盏', {
    recordedAt: stamp(h * 3600000), ...(h < 2 && { occurredAt: stamp(h * 3600000 - 1) }),
  }));
  rows.push(speech('last', 0, '边界', { recordedAt: stamp(86399999), occurredAt: stamp(86399989) }),
    speech('same', 0, '同刻', { recordedAt: stamp(0) }), speech('left', 0, '前页', { recordedAt: stamp(-1) }),
    speech('right', 0, '后页', { recordedAt: stamp(86400000) }));
  const q = { scope, mode: 'calendar', unit: 'hour', clock: 'recorded', offsetMinutes: 345, ...calendarBounds(stamp(999), 345) };
  const ask = overrides => recall(rows, { ...q, ...overrides });
  const first = ask({ limit: 8 });
  assert.deepEqual([first.activeDays, first.entries, first.total, first.nextOffset], [1, 26, 24, 8]);
  assert.deepEqual(first.periods.slice(0, 2).map(p => [p.period, p.entries, p.activeDays, p.noOccurrence, p.otherHour, p.otherDay]),
    [['2024-02-29T00', 2, 1, 1, 1, 1], ['2024-02-29T01', 1, 1, 0, 1, 0]]);
  assert.doesNotMatch(JSON.stringify(first), /盏|边界|同刻|前页|后页|h0|shore|fair|speaker/);
  const last = ask({ offset: 16, limit: 8 });
  assert.equal(last.activeDays, 1);
  assert.equal(last.nextOffset, null);
  const { from, to, otherHour } = last.periods.at(-1);
  assert.deepEqual([from, to, otherHour], [stamp(23 * 3600000), stamp(86399999), 0]);
  assert.deepEqual(ids(ask({ from, to, unit: 'entry' })), ['h23', 'last']);
  assert.deepEqual(ask({ clock: 'occurred' }).periods.map(p => [p.period, p.entries]), [['2024-02-29T00', 1], ['2024-02-29T23', 1]]);
  assert.equal(ask({ clock: 'occurred', knownAt: stamp(3599999) }).activeDays, 0);
  assert.equal(ask({ from: stamp(1), to: stamp(3600000) }).entries, 1);
  assert.equal(ask({ cues: ['边界'] }).entries, 1);
  rows[1].state = 'withdrawn';
  assert.equal(ask({ clock: 'occurred' }).entries, 1);
  for (const invalid of [{ from: undefined }, { to: undefined }, { from: stamp(-1) }, { to: stamp(86400000) }, { hour: 0 }])
    assert.throws(() => ask(invalid), { code: 'QUERY' });
});

test('指定一侧从同一句向外翻，翻页不会移动最初的五分钟边界', () => {
  const rows = Array.from({ length: 33 }, (_, i) => speech('s' + i, 20 * i, '页' + i,
    { speaker: i % 2 ? 'other' : 'self' }));
  const q = { mode:'timeline', scope, clock:'recorded', id:'s16' };
  const unaltered = structuredClone(rows);
  for (const [direction, step] of [['before', -1], ['after', 1]]) {
    const query = { ...q, direction, limit:3 };
    const all = [];
    for (let offset = 0; offset !== null;) {
      const page = recall(rows.slice().reverse(), { ...query, offset });
      assert.equal(page.total, 16);
      assert.equal(page.direction, direction);
      assert.equal(page.centered, true);
      assert.equal(page.offset, all.length);
      all.push(...page.matches);
      offset = page.nextOffset;
    }
    assert.deepEqual(all.map(r => r.id), Array.from({length:16}, (_,i) => 's' + (16 + step * i)));
    assert.deepEqual(all.map(r => r.relative), Array.from({length:16}, (_,i) => i ? i*step : 0));
    assert.ok(all.every((r,i) => r.via === (i ? 'recordedAt' : 'anchor') && !r.question && !r.replyTo));
    assert.equal(recall([...rows, speech('tie',320,'并列')],query).total,1);
    const edge = speech('barrier',320+step*300,'在边界同刻');
    assert.equal(recall([...rows,edge],query).total,15);
    const broken = structuredClone(rows);
    broken[16 + step * 6].episode = 'different';
    assert.equal(recall(broken,query).total,6);
    assert.equal(recall(rows, { ...query, knownAt:at(319) }).total,0);
    assert.equal(recall(rows, { ...query, knownAt:at(340) }).total,step===1 ? 2 : 16);
    assert.throws(() => recall(rows,{ ...query, offset:16 }), TypeError);
  }
  assert.deepEqual(rows,unaltered);
  assert.equal(recall(rows,q).total,9);
  for (const extra of [{direction:'both'}, {direction:false}, {direction:undefined}, {direction:'before',speaker:'self'},
    {direction:'before',mode:'context'}, {direction:'after',id:undefined}, {direction:'after',clock:'occurred'}])
    assert.throws(() => recall(rows,{...q,...extra}), TypeError);
});

test('两条问号的可能来处不能由词面或同方代答，位置和同一条的其他问题分开', () => {
  const a = speech('a', 1, '明天要寄陶碗吗？', { speaker: 'other' });
  const b = speech('b', 2, '灯泡也带来?', { speaker: 'other' });
  const c = speech('c', 3, '可以。');
  const d = speech('d', 4, '河边捡的枯叶呢？');
  const rows = [d, b, c, a];
  const read = (key, options) => search(rows, key, options).matches.find(m => m.id === 'c');
  const prev = { earlier: 1, later: 0, same: 0, opposite: 1, earlierQuestions: 2, otherReference: false };
  const after = { earlier: 0, later: 1, same: 1, opposite: 0, earlierQuestions: null, otherReference: false };
  assert.deepEqual(read('寄陶碗').proximity, prev);
  assert.deepEqual(read('灯泡').proximity, prev);
  assert.deepEqual(read('枯叶').proximity, after);
  assert.equal(read('灯泡', { speaker: 'self' }), undefined);
  assert.equal(read('枯叶', { knownAt: at(3) }), undefined);
  assert.equal(read('可以带灯泡')?.proximity, undefined);
  assert.deepEqual(read('灯泡和枯叶').proximity, { ...prev, later: 1, same: 1 });
  assert.deepEqual(read('灯泡', { across: true }).proximity, prev);
  const joined = recall(rows, { scope, mode: 'compare',
    parts: ['灯泡', '枯叶'].map(q => ({ mode: 'revisit', cues: [q] })) });
  const chosen = joined.matches.find(h => h.id === 'c');
  assert.deepEqual(chosen.hits.map(h => h.proximity), [prev, after]);
  assert.ok(!chosen.question && !chosen.proximity && !chosen.replyTo);
  const shift = r => search(r, '灯泡').matches.find(h => h.id === 'c');
  assert.deepEqual(shift([b, c, { ...a, state: 'withdrawn' }]).proximity, { ...prev, earlierQuestions: 1 });
  assert.deepEqual(shift([b, c, { ...a, episode: 'other' }]).proximity, { ...prev, earlierQuestions: 1 });
  assert.deepEqual(shift([b, c, { ...a, speaker: 'self' }]).proximity, { ...prev, earlierQuestions: 1 });
  assert.deepEqual(shift([b, c, { ...a, text: '如果有空。' }]).proximity, { ...prev, earlierQuestions: 1 });
  assert.deepEqual(shift([b, c, a, { ...a, id: 'aa' }]).proximity, { ...prev, earlierQuestions: 1 });
  assert.deepEqual(shift([{ ...b, speaker: 'unknown' }, c, a]).proximity, { ...prev, opposite: 0, earlierQuestions: 1 });
  assert.equal(shift([b, { ...c, recordedAt: at(303) }, a]), undefined);
});

test('同一个短答，带出它的邻句和它明说的回复所指分开核查', () => {
  const a = speech('a', 1, '在风车旁等吗？', { speaker: 'other' });
  const b = speech('b', 2, '那本彩画册呢？', { speaker: 'other' });
  const c = speech('c', 3, '好。', { replyTo: 'a' });
  const take = (rows, q) => search(rows, q).matches.find(x => x.id === 'c');
  const rows = [a, b, c];
  const hit = take(rows, '彩画册');
  assert.deepEqual(hit.proximity, { earlier: 1, later: 0, same: 0, opposite: 1, earlierQuestions: 2, otherReference: true });
  assert.equal(hit.question.id, 'a');
  const both = take(rows, '风车和彩画册');
  assert.equal(both.proximity.otherReference, false);
  assert.equal(both.proximity.earlier, 1);
  assert.equal(both.question.id, 'a');
  const only = take(rows, '风车');
  assert.equal(only.proximity, undefined);
  assert.deepEqual(only.neighbors, [{ id: 'a', relation: 'replyTo' }]);
  for (const state of ['withdrawn', 'hidden']) {
    assert.equal(take([{ ...a, state }, b, c], '彩画册'), undefined);
  }
  const { replyTo, ...answer } = c;
  const quoted = take([a, b, { ...answer, quotes: ['a', 'b'] }], '彩画册');
  assert.ok(!quoted.question && !quoted.proximity.otherReference);
});

test('整句跨页多问，语境注明只来自可见条目，重新排序和换页不改变说明', () => {
  const rows = Array.from({ length: 28 }, (_, i) => speech('item' + i, i, i % 2 ? '好。' : '白桦树' + i + '？',
    { speaker: i % 2 ? 'self' : 'other' }));
  const all = search(rows, '白桦树', { limit: 100 }).matches;
  assert.ok(all.length > 20);
  const pages = [];
  for (let offset = 0; offset < all.length; offset += 5)
    pages.push(...search([...rows].reverse(), '白桦树', { limit: 5, offset }).matches);
  assert.deepEqual(pages, all);
  for (const v of all) assert.equal(!!v.proximity, v.via === 'nearby');
});

test('候选包说明页标示与包内版本相同', async () => {
  const { readFileSync } = await import('node:fs');
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
  const { version } = JSON.parse(read('package.json'));
  assert.ok(version);
  assert.equal(read('README.md').split(/\r?\n/).find(line => line.startsWith('**')), '**' + version + ' · 离线候选版**');
});
