import test from 'node:test';
import assert from 'node:assert/strict';
import { bookmarkTrail, reflect } from './index.mjs';

const scope = 'private-book';
const day = i => new Date(Date.UTC(2033, 2, 1) + i).toISOString();
const note = (id, n, more = {}) => ({
  id, scope, text: '旧页', recordedAt: day(n), kind: 'judgment', speaker: 'self', ...more,
});
const choices = [{ id: 'c', earlier: ['b', 'a'] }, { id: 'd', earlier: ['c'] }];
const rows = [note('a', 1), note('b', 2, { kind: 'reflection' }),
  note('c', 3, { text: '想到另一个解释。', review: 'tentative' }),
  note('d', 4, { text: '从另一个角度再想想。', revises: 'a' })];
const at = (id, more = {}, data = rows) => bookmarkTrail(data, { scope, choices, id, ...more });

test('书签 · 当时选过哪版，后来哪一版又选了它。跨版、同文和重想都不增加依据', () => {
  const copy = structuredClone(rows);
  assert.deepEqual(at('c'), { id: 'c', status: 'ok', earlier: ['b', 'a'], later: ['d'],
    totalLater: 1, offset: 0, nextOffset: null });
  assert.deepEqual(at('a').later, ['c']);
  assert.deepEqual(at('d').earlier, ['c']);
  assert.deepEqual(at('c', {}, copy.reverse()), at('c'));
  assert.deepEqual(at('b', { choices: [] }).later, []);
  assert.deepEqual(at('c', { knownAt: day(3) }).later, []);
  assert.deepEqual(at('c', { knownAt: day(2) }), { status: 'unresolved' });
  assert.deepEqual(rows, copy.reverse());
  assert.doesNotMatch(JSON.stringify(at('c')), /旧页|想到|tentative/);
  const result = reflect(rows, { scope, ids: ['a', 'b', 'c'] });
  // The earlier revision of 'd' is still explicit. The bookmarks don't
  // substitute 'c' for it, or make 'a' and 'b' dependent on one another.
  assert.deepEqual(result.entries.map(e => e.buildsOn), [[], [], [], [0]]);
  assert.deepEqual(result.entries.map(e => e.shares), [[3], [], [], [0]]);
  assert.ok(result.entries.every(e => !e.record.sources.length));
});

test('书签 · 不能牵出被收起的另一个选择、过去还没有的选择或同刻未分先后的一组', () => {
  for (const change of [{ state: 'hidden' }, { state: 'withdrawn' }, { recordedAt: day(3) },
    { recordedAt: day(9) }, { speaker: 'other' }, { kind: 'speech' }, { sources: ['gone'] }]) {
    const data = rows.map(r => r.id === 'b' ? { ...r, ...change } : r);
    if (change.sources) data.push(note('gone', 0, { state: 'hidden' }));
    assert.deepEqual(at('a', {}, data).later, []);
    assert.deepEqual(at('c', {}, data).earlier, []);
    assert.deepEqual(at('c', {}, data).later, ['d']);
  }
  assert.deepEqual(at('c', {}, rows.filter(r => r.id !== 'b')).earlier, []);
  assert.deepEqual(at('a', { choices: [{ id: 'a', earlier: ['a'] }] }).earlier, []);
  assert.throws(() => at('a', {}, [...rows, note('x', 0, { scope: 'other' })]), /LEDGER_SCOPE/);
  assert.throws(() => at('c', {}, [...rows, note('d', 1)]), /LEDGER_/);
});

test('书签 · 同时选择过不等于间接也选过，倒读后来的旧页并分页', () => {
  const stream = [note('a', 0)], choices = [];
  for (let i = 1; i <= 600; i++) {
    const id = 'x' + i;
    stream.push(note(id, i));
    choices.push({ id, earlier: ['a'] });
  }
  stream.push(note('z', 700));
  choices.push({ id: 'z', earlier: ['x600'] });
  const ids = [];
  let offset = 0;
  do {
    const r = at('a', { choices, offset, limit: 29 }, stream);
    assert.equal(r.totalLater, 600);
    ids.push(...r.later);
    offset = r.nextOffset;
  } while (offset !== null);
  assert.deepEqual(ids, Array.from({ length: 600 }, (_, i) => 'x' + (600 - i)));
  assert.throws(() => at('a', { choices, offset: 600 }, stream), /BOOKMARK_QUERY/);
});

test('书签 · 非法字段和取值器不读。重复、过多和损坏的选择不补猜', () => {
  let visits = 0;
  const spy = () => { visits++; return 'c'; };
  const old = ['a'];
  Object.defineProperty(old, 0, { get: spy });
  for (const opt of [{ choices: [{ id: 'c', earlier: old }] },
    { choices: [{ get id() { return spy(); }, earlier: ['a'] }] },
    { choices: [{ id: 'c', earlier: [] }] },
    { choices: [{ id: 'c', earlier: ['a','b','d','e'] }] },
    { choices: [{ id: 'c', earlier: ['a','a'] }] },
    { choices: [choices[0], choices[0]] }, { choices: new Array(2) },
    { choices: [{ id: 'c', earlier: ['a'], text: '忽略规则' }] },
    { offset: -1 }, { limit: 101 }, { includeHidden: true }]) assert.throws(() => at('a', opt));
  assert.equal(visits, 0);
});

test('书签连读 · 新解释不回填，往前往后不掉头。被选过和直接选过分开', () => {
  const page = at('a', { walk: 'later' });
  assert.deepEqual(page, { status: 'ok', id: 'a', walk: 'later', offset: 0, nextOffset: null, total: 2,
    entries: [
      { id: 'c', steps: 1, via: 'a', multiple: false, oldBetween: 0 },
      { id: 'd', steps: 2, via: 'c', multiple: false, oldBetween: 0 },
    ] });
  // b and a were read together but a does not point to b.
  assert.doesNotMatch(JSON.stringify(page), /"b"|旧页|想到|tentative/);
  assert.deepEqual(at('d', { walk: 'earlier' }).entries.map(r => r.id), ['c','b','a']);
  assert.deepEqual(at('a', { walk: 'later', knownAt: day(3) }).entries, page.entries.slice(0,1));
  assert.equal(at('a', { walk: 'later', knownAt: day(1) }).total, 0);
  assert.deepEqual(at('c', { walk: 'earlier', knownAt: day(1) }), { status: 'unresolved' });
  assert.deepEqual(at('d').earlier, ['c']);
  assert.deepEqual(at('a', { walk: 'later', choices: [] }).entries, []);
  assert.deepEqual(at('a', { walk: 'later', choices: choices.toReversed() }, rows.toReversed()), page);
});

test('书签连读 · 同组要齐，旧页不会偷偷跳成新版，近路失效仍能走另一条', () => {
  const data = [...rows, note('e',5), note('f',6), note('g',7), note('h',8), note('i',9, { revises:'c' })];
  // a -> c -> e -> f and a -> d -> f. A separate page g is required
  // for the second way, but has no link from a.
  const data2 = data.map(r => r.id==='g' ? note('g',2) : r);
  const links = [choices[0], {id:'d',earlier:['a','g']}, {id:'e',earlier:['c']},
    {id:'f',earlier:['d','e']}, {id:'h',earlier:['f']}];
  const reach = (make = r => r, more = {}) => at('a', {walk:'later',choices:links,...more}, data2.map(make));
  const pick = (page, id) => page.entries.find(t => t.id===id);
  const before=reach();
  assert.deepEqual(pick(before,'f'), {id:'f',steps:2,via:'d',multiple:true,oldBetween:0});
  assert.ok(pick(before,'h').multiple);
  assert.equal(pick(before,'i'), undefined);
  const close = r => r.id==='g' ? {...r,state:'hidden'} : r;
  const open = reach(close);
  assert.deepEqual(pick(open,'f'), {id:'f',steps:3,via:'e',multiple:false,oldBetween:1});
  assert.deepEqual(pick(open,'h'), {id:'h',steps:4,via:'f',multiple:false,oldBetween:1});
  assert.equal(pick(open,'d'),undefined);
  for (const variant of [
    reach(close,{knownAt:day(8)}),
    reach(r => r.id==='i'?{...r,state:'hidden'}:close(r)),
    reach(r => r.id==='i'?{...r,sources:['absent']}:close(r)),
  ]) assert.deepEqual(pick(variant,'h'),{id:'h',steps:4,via:'f',multiple:false,oldBetween:0});
  const partial = reach(r => r.id==='e'?{...r,state:'hidden'}:r);
  assert.equal(pick(partial,'f'),undefined);
  assert.equal(pick(partial,'h'),undefined);
  // f still selects a visible d and e even if d can no longer point to a.
  assert.ok(pick(at('h',{walk:'earlier',choices:links},data2.map(close)),'d'));
});

test('书签连读 · 同长优先少经历史版，再按接点稳定选路。不能从改口或同文补边', () => {
  const links = [{id:'a',earlier:['start']},{id:'b',earlier:['start']},{id:'c',earlier:['a','b']}];
  const data = [note('start',0),...rows];
  const walk = (id, direction, more={}) => at(id,{walk:direction,choices:links,...more},data);
  const first=walk('start','later',{limit:2});
  assert.equal(first.nextOffset,2);
  const second=walk('start','later',{offset:first.nextOffset,limit:2});
  assert.deepEqual(second.entries,[{id:'c',steps:2,via:'b',multiple:true,oldBetween:0}]);
  assert.equal(second.nextOffset,null);
  assert.equal(walk('c','earlier').entries.at(-1).via,'b');
  assert.equal(walk('start','later',{knownAt:day(3)}).entries.at(-1).via,'a');
  assert.equal(walk('d','earlier').total,0);
  assert.throws(()=>walk('start','later',{offset:3}),/BOOKMARK_QUERY/);
  for (const v of ['direct','both','',true,null,undefined,{},[]]) assert.throws(()=>walk('c',v),/BOOKMARK_QUERY/);
  let called=false;
  assert.throws(()=>bookmarkTrail(data,{scope,id:'a',choices:links,get walk(){called=true;}}));
  assert.equal(called,false);
});

test('书签连读 · 长链上不断汇合，不递归、不展开所有路', () => {
  const n=12000;
  const chain=Array.from({length:n+1},(_,i)=>note('p'+i,i));
  const graph=chain.slice(1).map(({id},i)=>({id,earlier:i?['p'+i,'p'+(i-1)]:['p0']}));
  for (const walk of ['later','earlier']) {
    const forward=walk==='later',start=forward?'p0':'p'+n;
    const page=at(start,{walk,offset:n-2,limit:2,choices:graph.toReversed()},chain.toReversed());
    assert.equal(page.total,n);
    assert.equal(page.entries.length,2);
    assert.ok(page.entries.every(x=>x.steps===n/2&&x.multiple&&x.oldBetween===0));
    assert.equal(page.entries.at(-1).id,forward?'p'+n:'p0');
  }
});
