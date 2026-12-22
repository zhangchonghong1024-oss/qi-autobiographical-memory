import test from 'node:test';
import assert from 'node:assert/strict';
import { matchPassage, layoutPassage, locatePassages, matchDialogue } from './index.mjs';

const scope = 'ferry';
const date = i => new Date(Date.UTC(2032, 5, 3, 11, 0, i)).toISOString();
const speech = (i, text, more = {}) => ({ id: 's' + i, scope, kind: 'speech', speaker: 'self', recordedAt: date(i), text, ...more });
const query = (text, more = {}) => ({ scope, text, speaker: 'self', from: date(0), to: date(8), ...more });
const match = (records, text, opts) => matchPassage(records, query(text, opts));
const a = speech(1, '甲'), b = speech(3, '乙'), c = speech(2, '再想想', { speaker: 'other' });
const missed = { status: 'unmatched' }, ambiguous = { status: 'ambiguous' };

test('一份发言只列一次，保留卡片排列、倒序与中间有别的发言的事实', () => {
  const expected = { status: 'unique', method: 'content', ids: [a.id, b.id],
    order: [2, 1, 2, 1, 1], reused: 3, reversed: true, tied: false, intervening: true };
  for (const log of [[a, b, c], [c, b, a], [b, a, c]]) {
    assert.deepEqual(match(log, '乙\n甲\n乙\n甲\n甲', { firstAt: date(3), lastAt: date(1) }), expected);
  }
  const same = { ...b, recordedAt: a.recordedAt };
  const tied = match([a, same], '乙\n甲');
  assert.deepEqual(tied.ids, [b.id, a.id]);
  assert.equal(tied.tied, true);
  assert.equal(tied.reversed, false);
  assert.equal(tied.intervening, false);
});

test('一条多行和几条短句都能说明时不得选边，也不按最短、最长或最新消歧', () => {
  const ab = speech(2, '甲\n乙');
  for (const log of [[a, b, ab], [ab, a, b], [b, ab, a]]) {
    assert.deepEqual(match(log, ab.text), ambiguous);
    assert.deepEqual(match(log, '甲\n甲\n乙'), ambiguous);
    assert.deepEqual(match(log, '甲\n乙\n甲', { lastAt: a.recordedAt }), ambiguous);
    assert.deepEqual(match(log, ab.text, { firstAt: a.recordedAt }).ids, [a.id, b.id]);
    assert.deepEqual(match(log, ab.text, { lastAt: ab.recordedAt }).ids, [ab.id]);
    assert.deepEqual(match(log, ab.text, { firstAt: ab.recordedAt, lastAt: b.recordedAt }), missed);
    assert.deepEqual(match(log, '甲\n乙\n丙'), missed);
  }
  assert.deepEqual(match([speech(1, '甲\n乙'), speech(2, '甲'), speech(3, '乙\n丙')], '甲\n乙\n丙').ids, ['s2', 's3']);
  assert.deepEqual(match([speech(1, '甲\n\n乙'), b], '甲\n\n乙\n乙').ids, ['s1', 's3']);
  assert.deepEqual(match([a, b], '甲\n\n乙'), missed);
  assert.deepEqual(match([a, b], '甲\r\n乙'), missed);
  assert.deepEqual(match([speech(1, 'e\u0301')], 'é'), missed);
});

test('真实同文重发保留两份编号。已有逐条指针失效时不退回相似文字', () => {
  const other = speech(4, a.text), text = '甲\n甲';
  assert.deepEqual(match([a, other], text), ambiguous);
  assert.deepEqual(match([a, other], text, { firstAt: a.recordedAt }), ambiguous);
  const linked = match([a, other], text, { ids: [a.id, other.id] });
  assert.deepEqual(linked.ids, [a.id, other.id]);
  assert.equal(linked.reused, 0);
  assert.equal(linked.method, 'references');
  assert.equal(match([a, other], text, { ids: [a.id, a.id] }).reused, 1);
  const opts = { ids: [a.id, other.id] };
  for (const missing of [[], [a], [a, { ...other, state: 'hidden' }], [a, { ...other, speaker: 'other' }],
    [a, { ...other, text: '其实不是甲' }], [a, { ...other, recordedAt: date(9) }]]) {
    assert.deepEqual(match(missing, text, opts), missed);
  }
  assert.deepEqual(match([a, b], '甲\n乙', { ids: [b.id, a.id] }), missed);
  assert.deepEqual(match([a, b], '甲乙', { ids: [a.id, b.id] }), missed);
  assert.deepEqual(match([a, b], '甲\n乙', { ids: [a.id, b.id], lastAt: a.recordedAt }), missed);
  assert.deepEqual(match([a, other], text, { ...opts, knownAt: date(3) }), missed);
});

test('先检查当前权限和全部前件，不能从已隐藏的原句、另一说话方或别的范围复活', () => {
  const linked = { ...b, replyTo: a.id };
  assert.deepEqual(match([a, linked], '乙').ids, [b.id]);
  for (const state of ['hidden', 'withdrawn']) {
    const gone = { ...a, state };
    assert.deepEqual(match([gone, linked, c], '乙'), missed);
    assert.deepEqual(match([gone, linked, c], '乙', { ids: [b.id] }), missed);
    assert.deepEqual(match([gone, linked, c], '再想想'), missed);
    assert.deepEqual(match([gone, linked, c], '再想想', { speaker: 'other' }).ids, [c.id]);
    assert.equal(match([a, { ...c, state }, b], '甲\n乙').intervening, false);
  }
  assert.throws(() => match([a, { ...b, scope: 'elsewhere' }], '甲'), { code: 'LEDGER_SCOPE' });
  assert.deepEqual(match([{ ...a, kind: 'report' }], '甲'), missed);
  assert.deepEqual(match([a], '甲', { from: '2032-06-03T19:00:01+08:00', firstAt: date(1) }).ids, [a.id]);
});

test('只读数据字段，不接收未知或损坏的查法。大量重用不递归', () => {
  for (const patch of [{ foo: true }, { speaker: 'unknown' }, { text: '' }, { text: 'a'.repeat(8193) },
    { text: '\ud800' }, { from: '2032-02-31T00:00:00Z' }, { firstAt: date(9) }, { lastAt: null },
    { from: date(9) }, { ids: [] }, { ids: 's1' }, { ids: [a.id, , a.id] }, { ids: [' s1'] }])
    assert.throws(() => match([a], '甲', patch));
  let reads = 0;
  const hostile = query('甲');
  Object.defineProperty(hostile, 'from', { enumerable: true, get() { reads++; return date(0); } });
  assert.throws(() => matchPassage([a], hostile));
  const ids = [a.id];
  Object.defineProperty(ids, 0, { enumerable: true, get() { reads++; return a.id; } });
  assert.throws(() => match([a], '甲', { ids }));
  assert.equal(reads, 0);
  const long = Array(4096).fill(a.text).join('\n');
  assert.equal(match([a], long).reused, 4095);
  assert.deepEqual(match([a, speech(2, '甲\n甲')], long), ambiguous);
});

test('独立逐个枚举所有切法。6 条发言的 64 种可见集合、30 种文本和 4 组首尾约束', () => {
  const pool = ['甲', '乙', '甲\n乙', '乙\n甲', '甲', '甲\n甲'].map((s, i) => speech(i, s));
  let queries = 0;
  const outcomes = new Set();
  for (let mask = 0; mask < 64; mask++) {
    const records = pool.map((r, i) => mask & (1 << i) ? r : { ...r, state: 'hidden' });
    const visible = records.filter(r => !r.state);
    for (let size = 1; size <= 4; size++) for (let word = 0; word < 2 ** size; word++) {
      const lines = Array.from({ length: size }, (_, i) => word & (1 << i) ? '甲' : '乙');
      const text = lines.join('\n');
      for (const p of [{}, { firstAt: date(0) }, { lastAt: date(4) }, { firstAt: date(4), lastAt: date(0) }]) {
        const solutions = [];
        for (let split = 0; split < 2 ** (size - 1); split++) {
          const blocks = [lines[0]];
          for (let i = 1; i < size; i++) {
            if (split & (1 << (i - 1))) blocks.push(lines[i]);
            else blocks[blocks.length - 1] += '\n' + lines[i];
          }
          let lists = [[]];
          for (const block of blocks) {
            const candidates = visible.filter(r => r.text === block);
            lists = lists.flatMap(list => candidates.map(r => [...list, r]));
          }
          for (const list of lists) {
            if (p.firstAt && list[0].recordedAt !== p.firstAt) continue;
            if (p.lastAt && list.at(-1).recordedAt !== p.lastAt) continue;
            solutions.push(list.map(r => r.id));
          }
        }
        const actual = match(records, text, p);
        if (solutions.length !== 1) assert.deepEqual(actual, solutions.length ? ambiguous : missed);
        else {
          assert.equal(actual.status, 'unique');
          assert.deepEqual(actual.order.map(i => actual.ids[i - 1]), solutions[0]);
          assert.deepEqual(actual.ids, [...new Set(solutions[0])].sort());
        }
        queries++;
        outcomes.add(actual.status);
      }
    }
  }
  assert.equal(queries, 7680);
  assert.equal(outcomes.size, 3);
});

test('从一句找收录它的段落。多份材料和多次抄用不合算成几次独立发言', () => {
  const a = { scope: 'stair', id: 'a', speaker: 'self', text: '没答应。\n要先问问。',
    kind: 'speech', recordedAt: '2041-09-30T23:59:56Z' };
  const b = { ...a, id: 'b', text: '只是看看。', recordedAt: '2041-09-30T23:59:59Z' };
  const window = { from: a.recordedAt, to: b.recordedAt, speaker: 'self' };
  const copies = { id: 'copies', ...window, text: [b.text, a.text, a.text].join('\n') };
  const another = { id: 'one', ...window, text: a.text, ids: ['a'] };
  const q = { scope: a.scope, id: 'a', passages: [
    { ...copies, text: b.text, id: 'near' }, another, copies,
    { ...another, id: 'speaker', speaker: 'other' },
    { ...another, id: 'wrong', ids: ['b'] },
    { ...copies, id: 'partial', text: a.text + '\n未收录' },
    { ...copies, id: 'split', text: '没答应。' },
  ] };
  const found = locatePassages([a, b], q);
  assert.equal(found.status, 'checked');
  assert.equal(found.matches.length, 2);
  const [first, second] = found.matches;
  assert.deepEqual([first.id, first.method, first.at], ['one', 'references', [1]]);
  assert.deepEqual([second.id, second.method, second.at], ['copies', 'content', [2, 3]]);
  assert.deepEqual(second.ids, ['a', 'b']);
  assert.deepEqual(second.order, [2, 1, 1]);
  assert.equal(second.reused, 1);
  assert.equal(second.reversed, true);
  assert.equal(JSON.stringify(found).includes(a.text.split('\n')[0]), false);
  assert.deepEqual(locatePassages([b, a], q), found);
  assert.deepEqual(locatePassages([a, b], { ...q, passages: [] }).matches, []);
  for (const r of [{ ...a, state: 'hidden' }, { ...a, state: 'withdrawn' }, { ...a, kind: 'judgment' }]) {
    assert.deepEqual(locatePassages([r, b], q), { status: 'unavailable', matches: [] });
  }
  assert.equal(locatePassages([b], q).status, 'unavailable');
});

test('同文异号、整段也可拆成多句时只收明示且完整的一份。看不见前件就不回指', () => {
  const a = { scope: 'boat', id: 'a', speaker: 'other', text: '甲\n乙', kind: 'speech',
    recordedAt: '2031-10-01T00:00:00Z' };
  const b = { ...a, id: 'b' }, c = { ...a, id: 'c', text: '甲' }, d = { ...a, id: 'd', text: '乙' };
  const p = { id: 'equal', speaker: 'other', from: a.recordedAt, to: a.recordedAt, text: a.text };
  const q = { scope: a.scope, id: a.id, passages: [p, { ...p, id: 'aOnly', ids: ['a'] },
    { ...p, id: 'bOnly', ids: ['b'] }, { ...p, id: 'apart', ids: ['c', 'd'] }] };
  for (const items of [[a, b], [a, c, d], [b, a, c, d]]) {
    const r = locatePassages(items, q);
    assert.deepEqual(r.matches.map(x => x.id), ['aOnly']);
  }
  const parent = { ...b, speaker: 'self', recordedAt: '2031-09-30T18:04:00Z', state: 'hidden' };
  assert.equal(locatePassages([{ ...a, replyTo: 'b' }, parent], q).status, 'unavailable');
});

test('查去向须限定同一投影、唯一片段编号和纯数据，不替调用方认领附带内容', () => {
  const r = { id: 'x', kind: 'speech', speaker: 'self', recordedAt: '2040-01-02T23:59:59Z',
    text: '靠岸。', scope: 'ocean' };
  const p = { id: 'card', text: r.text, speaker: 'self', from: r.recordedAt, to: r.recordedAt };
  const q = { scope: r.scope, id: r.id, passages: [p] };
  let accessed = false;
  const broken = { ...p, get text() { accessed = true; return '不应访问'; } };
  for (const passages of [new Array(1), [broken], [{ ...p, scope: 'ocean' }], [{ ...p, knownAt: p.to }],
    null, 'bad', [p, p], [{ ...p, timestamp: p.to }], [{ ...p, speaker: 'system' }]]) {
    assert.throws(() => locatePassages([r], { ...q, passages }));
  }
  assert.equal(accessed, false);
  assert.throws(() => locatePassages([r], { ...q, knownAt: p.to }));
  const many = Array.from({ length: 257 }, (_, i) => ({ ...p, id: 'c' + i }));
  assert.deepEqual(locatePassages([r], { ...q, passages: many }), { status: 'limit', matches: [] });
});

test('一段内换行与卡片连接符分开。区间只按卡面，重复次数与记入次序分别数', () => {
  const x = speech(4, '门口👩🏾‍🚀\n别动。'), y = speech(5, '纸船。\n\n末页'), z = speech(6, x.text + '\n' + y.text);
  const input = [x, y, z], text = [y.text, x.text, y.text, x.text].join('\n');
  assert.deepEqual(layoutPassage(input, query(text)), ambiguous);
  const slots = [y, x, y, x], q = query(text, { ids: slots.map(r => r.id) });
  const { spans, ...comparison } = layoutPassage(input, q);
  assert.deepEqual(comparison, matchPassage(input, q));
  assert.deepEqual(spans.map(s => s.first), [1, 2, 1, 2]);
  assert.deepEqual(spans.map(s => s.source), [2, 1, 2, 1]);
  assert.deepEqual(spans.map(s => text.slice(s.start, s.end)), slots.map(r => r.text));
  for (let i = 1; i < spans.length; i++) assert.equal(text.slice(spans[i - 1].end, spans[i].start), '\n');
  assert.equal(spans[0].start, 0);
  assert.equal(spans.at(-1).end, text.length);
  assert.deepEqual(layoutPassage([x, y], query(text)), { ...comparison, method: 'content', spans });
  assert.deepEqual(layoutPassage([x, y, z], query(z.text, { ids: [z.id] })).spans,
    [{ start: 0, end: z.text.length, source: 1, first: 1 }]);
});

test('一条文字相同的记录不能替代撤回、过期、别的账号或未到的指定来源', () => {
  const duplicate = { ...b, id: 'other', text: a.text };
  const q = query(a.text, { ids: [a.id] });
  for (const extra of [{ state: 'withdrawn' }, { state: 'hidden' }, { text: '后来换字' },
    { recordedAt: date(10) }, { speaker: 'other' }]) {
    assert.deepEqual(layoutPassage([{ ...a, ...extra }, duplicate], q), missed);
  }
  assert.deepEqual(layoutPassage([a], { ...q, knownAt: date(0) }), missed);
  assert.throws(() => layoutPassage([{ ...a, scope: 'another' }, duplicate], q), { code: 'LEDGER_SCOPE' });
  assert.throws(() => layoutPassage([a], { ...q, start: 0 }), { code: 'LEDGER_FIELD' });
  const same = layoutPassage([a], q);
  same.spans[0].end = 22;
  assert.equal(layoutPassage([a], q).spans[0].end, a.text.length);
});

const together = (rows, passages, extra = {}) => locatePassages(rows, { scope, id: a.id, passages, sameField: true, ...extra });
function field(id, seq, more = {}) {
  const { scope: _scope, ...opts } = query(seq.map(r => r.text).join('\n'), { ids: seq.map(r => r.id), ...more });
  return { id, ...opts };
}

test('同栏原话 · 去重的是收件，卡片位置全部保留。间接相连的两栏不互通', () => {
  const d = speech(7, '还没'), e = speech(8, '参照'), f = speech(5, '换了主意');
  const rows = [e, b, a, c, d, f];
  const pages = [field('x', [f, a, b, a, b]), field('g', [b, d]), field('f', [e, a, b]),
    field('m', [a, c]), field('n', [a, b], { text: '甲\n改' })];
  const outcome = together(rows, pages);
  assert.deepEqual(outcome.matches, locatePassages(rows, { scope, id: a.id, passages: pages }).matches);
  assert.deepEqual(outcome.others, [
    { id:b.id,fields:[{id:'f',at:[3]},{id:'x',at:[3,5]}] },
    { id:f.id,fields:[{id:'x',at:[1]}] },
    { id:e.id,fields:[{id:'f',at:[1]}] },
  ]);
  assert.deepEqual(together([...rows].reverse(), [...pages].reverse()).others, outcome.others);
  assert.deepEqual(together(rows, [field('u',[a,a])]).others, []);
  assert.deepEqual(together(rows, [pages[1]]).others, []);
  assert.doesNotMatch(JSON.stringify(outcome.others), /甲|换了|参照|还没/);
  assert.throws(() => together(rows,pages,{sameField:false}));
  assert.throws(() => together(rows,pages,{sameField:'yes'}));
  assert.throws(() => together(rows,pages,{knownAt:date(7)}));
});

test('同栏原话 · 一条另有同文、分段不唯一、有撤回、引用缺页或两端有误时，不能从那一栏漏回', () => {
  const d = speech(6,'乙'), e = speech(7,'甲\n乙'), f = speech(5,'另见');
  const rows = [a,b,d,e,f];
  const numbered = field('both',[a,b,d]), unnumbered=field('free',[a,b]);
  delete unnumbered.ids;
  const solo = field('other',[a,f]);
  const chosen = together(rows,[numbered,unnumbered,solo]);
  assert.deepEqual(chosen.others.map(x=>x.id), [b.id,f.id,d.id]);
  assert.deepEqual(chosen.others[0].fields,[{id:'both',at:[2]}]);
  assert.deepEqual(together(rows,[unnumbered]).others,[]);
  for(const change of [{state:'hidden'},{state:'withdrawn'},{speaker:'other'},{recordedAt:date(11)}]){
    const moved=rows.map(r=>r.id===b.id?{...r,...change}:r);
    assert.deepEqual(together(moved,[numbered,solo]).others,[{id:f.id,fields:[{id:'other',at:[2]}]}]);
  }
  const hidden = [...rows.map(r=>r.id===d.id?{...r,sources:['s0']}:r),speech(0,'已收起',{state:'hidden'})];
  assert.deepEqual(together(hidden,[numbered]).others,[]);
  assert.deepEqual(together(rows,[{...numbered,lastAt:date(7)}]).others,[]);
  assert.deepEqual(together(rows.filter(r=>r!==a),[numbered]),{status:'unavailable',matches:[]});
});

test('同栏原话 · 同刻同文不同号不吞并。时间只管排序，抄十次不往前推', () => {
  const p = speech(1,'甲',{id:'p'}), q = speech(2,'乙'), z = speech(2,'甲',{id:'z'});
  const rows=[a,b,p,q,z];
  const seed=field('h',[z,a,p,q,b]);
  const other=Array.from({length:10},(_,i)=>field('x'+i,[a,b]));
  assert.deepEqual(together(rows,[seed,...other]).others.map(x=>x.id), [p.id,q.id,z.id,b.id]);
  assert.deepEqual(together(rows,[seed],{id:q.id}).others.map(x=>x.id), [z.id,p.id,a.id,b.id]);
});

test('同栏原话 · 太多分段不交出半幅位置，原定位结果仍独立', () => {
  const base=Array(4096).fill(a);base[1]=b;
  const list=Array.from({length:17},(_,i)=>field('b'+i,base));
  const result=together([a,b],list);
  assert.deepEqual(result,{status:'limit',matches:[]});
  assert.equal(together([a,b],list.slice(0,16)).others[0].fields.length,16);
  assert.equal(locatePassages([a,b],{scope,id:a.id,passages:list}).matches.length,17);
});

const whole = (rows, extra = {}) => ({ scope, turns: rows.map(({ id, speaker, recordedAt, text }) =>
  ({ id, speaker, recordedAt, text })), ...extra });

test('读整段 · 冒号、引号和换行不添发言，明确指向不按相邻猜测', () => {
  const q = speech(1, '“我：明天也行吗？”\n对方：可以算作条件吗？', { speaker: 'other' });
  const y = speech(2, '也要借出地图吗？', { speaker: 'other' });
  const interrupted = speech(3, '别的一段。');
  const one = speech(4, '可以。', { replyTo: q.id });
  const two = speech(5, '可以。', { quotes: [y.id, interrupted.id] });
  const selection = whole([q, y, one, two]);
  for (const state of ['hidden', 'withdrawn']) {
    assert.deepEqual(matchDialogue([q, y, { ...interrupted, state }, one, two], selection), missed);
    assert.deepEqual(matchDialogue([{ ...q, state }, y, interrupted, one, two], selection), missed);
  }
  const result = matchDialogue([two, interrupted, one, y, q], selection);
  assert.deepEqual(result, { status: 'unique', method: 'references', ids: [q.id, y.id, one.id, two.id],
    order: [1, 2, 3, 4], reused: 0, reversed: false, tied: false, intervening: true, links: [
      { positions: [], outside: false }, { positions: [], outside: false },
      { positions: [1], outside: false }, { positions: [2], outside: true },
    ] });
  assert.doesNotMatch(JSON.stringify(result), /明天|借出|别的|s3|可以/);
  for (const patch of [{ text: '不可以。' }, { recordedAt: date(3) }, { speaker: 'other' }])
    assert.deepEqual(matchDialogue([q, y, interrupted, { ...one, ...patch }, two], selection), missed);
  assert.deepEqual(matchDialogue([q, y, interrupted, one, two], { ...selection, knownAt: date(4) }), missed);
});

test('读整段 · 重号、断行或次序变化没有半组。并列时刻标清，不能读动作属性', () => {
  const q = speech(1, '河流'), y = speech(2, '去吗？', { speaker: 'other' });
  const paired = { ...y, recordedAt: q.recordedAt };
  assert.equal(matchDialogue([q, paired], whole([paired, q])).tied, true);
  assert.deepEqual(matchDialogue([q], whole([q, y])), missed);
  assert.deepEqual(matchDialogue([q, y], whole([q, q])), missed);
  assert.deepEqual(matchDialogue([q, y], whole([y, q])), missed);
  assert.throws(() => matchDialogue([q, y], whole([q, y], { scope: 'other' })), { code: 'LEDGER_SCOPE' });
  const x = whole([q]).turns[0];
  let called = false;
  const fake = { ...x, get text() { called = true; return '河流'; } };
  for (const turns of [[], [fake], [null], [,x], Array(65).fill(x), [{ ...x, note: 'extra' }], [{ ...x, text: '' }],
    [{ ...x, speaker: 'unknown' }], [{ ...x, text: '\ud800' }]]) assert.throws(() => matchDialogue([q], { scope, turns }));
  assert.equal(called, false);
});
