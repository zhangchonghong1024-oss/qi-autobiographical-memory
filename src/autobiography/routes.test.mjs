import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRoutes, checkEvidence, evidenceReceipt } from './index.mjs';
import { readingRoutes, routeSummary } from './routes.mjs';
import { projectTable } from './ledger.mjs';

const scope = 'room';
const opt = { scope };
const day = i => new Date(Date.UTC(2031, 7, 8) + i * 1000).toISOString();
const row = (id, clock, more = {}) => ({
  scope, id, kind: 'speech', speaker: 'self', text: '第' + id + '条', recordedAt: day(clock), ...more,
});
async function collect(records, ids) {
  return Promise.all(ids.map(async id => {
    const proof = await evidenceReceipt(records, opt, [id]);
    assert.equal(proof.status, 'ready');
    return proof.receipt;
  }));
}

test('两次转述同一次见证。撤回后只给仍核齐的组号，不交回正文、来路或缺件的线索', async () => {
  const secret = '无法再查的原件';
  const a = row('primary', 1, { text: secret });
  const b = row('relay1', 2, { sources: ['primary'] });
  const c = row('relay2', 3, { replyTo: 'primary' });
  const single = row('unrelated', 4);
  const docs = [single, c, b, a];
  const ids = [b.id, c.id, single.id], routes = [[1], [2], [3]];
  const receipts = await collect(docs, ids);
  const together = (await evidenceReceipt(docs, opt, ids)).receipt;
  const all = await checkRoutes(docs, opt, receipts, routes);
  assert.equal(all.status, 'matched');
  assert.deepEqual(all.matched, [1, 2, 3]);
  assert.deepEqual(all.pairs, [[1, 2]]);
  assert.deepEqual(all.identical, []);
  assert.equal(all.cut, 2);
  assert.equal(all.separate, 2);
  assert.equal(all.separateIfSameWords, 2);
  assert.deepEqual(all.without[0], { input: 1, remaining: [2, 3] });
  assert.equal(JSON.stringify(all).includes(secret), false);
  let result;
  for (const db of [[b,c,single], [b,c,single,{...a,state:'withdrawn',text:''}],
    [b,c,single,{...a,state:'hidden'}], [b,c,single,{...a,text:'同号换文'}]]) {
    const answer = await checkRoutes(db, opt, receipts, routes);
    assert.equal(answer.status, 'partial');
    assert.deepEqual(answer.matched, [3]);
    assert.deepEqual(answer.pairs, []);
    assert.deepEqual(answer.without, [{ input: 3, remaining: [] }]);
    assert.equal(answer.cut, 1);
    assert.equal(answer.separate, 1);
    assert.equal((await checkEvidence(db, opt, together)).status, 'unresolved');
    assert.deepEqual(await checkRoutes(db, opt, receipts, [[1, 2, 3]]), { status: 'unresolved' });
    assert.doesNotMatch(JSON.stringify(answer), /primary|relay|unrelated|v1\.|原件/);
    if (result) assert.deepEqual(answer, result);
    result = answer;
  }
  assert.deepEqual(await checkRoutes([...docs].reverse().concat(row('extra', 8)), opt, receipts, routes), all);
});

test('三角形不能选两组互不共用，删一份也不能切断三组。共享未选中的前件也算', async () => {
  const abc = [row('A', 1), row('B', 2), row('C', 3)];
  const receipts = await collect(abc, ['A', 'B', 'C']);
  const groups = [[1, 2], [2, 3], [3, 1]];
  const answer = await checkRoutes(abc, opt, receipts, groups);
  assert.equal(answer.cut, 2);
  assert.equal(answer.separate, 1);
  assert.deepEqual(answer.pairs, [[1,2],[1,3],[2,3]]);
  assert.deepEqual(answer.without.map(x => x.remaining), [[2],[3],[1]]);
  const indirect = [row('ab', 4, { quotes: ['A','B'] }), row('bc', 4, { sources: ['C','B'] }),
    row('ac', 5, { sources: ['A','C'] })];
  const p = [...abc,...indirect], r = await collect(p, ['ab','bc','ac']);
  const next = await checkRoutes(p, opt, r, [[1],[2],[3]]);
  assert.equal(next.cut, 2);
  assert.equal(next.separate, 1);
  assert.deepEqual(next.pairs, answer.pairs);
  assert.deepEqual((await checkRoutes(p.slice(1), opt, r, [[1],[2],[3]])).matched, [2]);
});

test('字面重复只是更保守的另一次计数，作者和独立性均不从字面推断', async () => {
  const p = [row('A',1,{text:'好。'}),row('B',2,{text:'好。',speaker:'other'}),row('C',3,{text:'好？'})];
  const r = await collect(p, ['A','B','C']);
  const f = await checkRoutes(p,opt,r,[[1],[2],[3]]);
  assert.equal(f.separate,3);
  assert.equal(f.separateIfSameWords,2);
  assert.equal(f.cut,3);
  assert.deepEqual(f.identical,[[1,2]]);
  assert.deepEqual(f.pairs,[]);
  const q = await checkRoutes(p.slice(1),opt,r,[[1,2],[3]]);
  assert.deepEqual(q.matched,[2]);
  assert.deepEqual(q.without,[{input:3,remaining:[]}]);
  assert.deepEqual(q.identical,[]);
});

test('核得到旧版不等于仍持有。查当时、只用未被修订者和区分想象各用自己的门槛', async () => {
  const first = row('a', 1, { kind: 'judgment', frame: 'recalled' });
  const infer = row('b', 2, { kind: 'inference', sources: ['a'], frame: 'recalled' });
  const dream = row('c', 3, { frame: 'dreamed', review: 'tentative' });
  const also = row('d', 4, { kind: 'judgment', sources: ['c'] });
  const last = row('e', 5, { kind: 'judgment', revises: 'a', frame: 'recalled' });
  const p = [first, infer, dream, also, last];
  const refs = await collect(p, p.map(r => r.id));
  const paths = [[1],[2],[3],[4],[5]];
  const all = await checkRoutes(p, opt, refs, paths);
  assert.deepEqual(all.unflagged, [5]);
  assert.deepEqual(all.old, [1,2]);
  assert.deepEqual(all.review, [3,4]);
  assert.deepEqual(all.speech, [3]);
  assert.deepEqual(all.context, [2,3,4]);
  assert.deepEqual(all.pairs, [[1,2],[1,5],[2,5],[3,4]]);
  assert.deepEqual(all.without[0].remaining, [3,4]);
  const earlier = await checkRoutes(p, { scope, knownAt: day(2) }, refs, paths);
  assert.deepEqual(earlier.matched, [1,2]);
  assert.deepEqual(earlier.old, []);
  assert.deepEqual(earlier.unflagged, [1]);
  assert.deepEqual((await checkRoutes(p, {scope, currentOnly: true}, refs, paths)).matched, [5]);
  assert.deepEqual((await checkRoutes(p, {scope, basisFrame: 'recalled'}, refs, paths)).matched, [1,2,5]);
  assert.deepEqual((await checkRoutes(p, {scope, basisFrame: 'dreamed'}, refs, paths)).matched, [3]);
  const invisible = p.slice(0,4).concat({...last, state:'withdrawn', text:''});
  assert.deepEqual(await checkRoutes(invisible, {scope, currentOnly:true}, refs, paths), {status:'unresolved'});
  assert.deepEqual((await checkRoutes(invisible, opt, refs, paths)).old, [1,2]);
  await assert.rejects(checkRoutes(p, {scope:'elsewhere'}, refs, paths), {code:'LEDGER_SCOPE'});
  await assert.rejects(checkRoutes(p, {scope, currentOnly:1}, refs, paths), {code:'LEDGER_FIELD'});
});

test('组必须覆盖每一项。非法、重复、多根或带取值动作的输入均不能偷偷缩小要求', async () => {
  const db = [row('a',1),row('b',2)], qs = [[1],[2]];
  const [a,b] = await collect(db,['a','b']);
  const both = (await evidenceReceipt(db,opt,['a','b'])).receipt;
  let calls = 0;
  const getter = {enumerable:true, get() { calls++; throw Error('unsafe read'); }};
  const hole = Array(1);
  const odd = Object.defineProperty([1], '0', getter);
  for (const value of [null, undefined, 1, [], qs.concat(qs), [hole,[2]], [[1,2],[2,1]], [[1]],
    [[1,1],[2]], [[0,2]], [[2,3],[1]], [[1,2.1]], [[1,'2']], [[1,true]], [[1,NaN]],
    Object.assign([[1,2]],{more:0}), [Object.assign([1,2],{[Symbol()]:true})], [odd,[2]],
    Object.defineProperty([[1],[2]], '1', getter)]) {
    assert.equal(readingRoutes(value, 2), null);
    assert.deepEqual(await checkRoutes(db,opt,[a,b],value), {status:'unresolved'});
  }
  for (const refs of [[], [a,a], [a,both], [a, null], [a,{...b,extra:true}], [a,{ids:['b'],tag:'v2.bad'}],
    [a,{...b,ids:hole}], [a,{...b,ids:odd}], [a,Object.defineProperty({...b},'tag',getter)],
    Object.defineProperty([a,b],'1',getter), Object.assign([a,b],{another:1})]) {
    assert.deepEqual(await checkRoutes(db,opt,refs,qs), {status:'unresolved'});
  }
  assert.equal(calls, 0);
  const swapped = await checkRoutes(db,opt,[a,{...b,tag:a.tag}],qs);
  assert.deepEqual(swapped.matched, [1]);
  assert.equal(readingRoutes([[1]],9), null);
  assert.equal(readingRoutes([[1],[2],[3],[4],[5],[6],[7],[8],[1,2]],8), null);
});

test('跨异步间隙输入被改写也不能换组、换文或换码。八项八组的端点不丢位', async () => {
  const p = Array.from({length:8}, (_,i) => row('x'+i,i));
  const refs = await collect(p,p.map(r=>r.id));
  const paths = p.map((_,i)=>[i+1]);
  const running = checkRoutes(p,opt,refs,paths);
  p[7].text = '临时换上';
  refs[7].ids[0] = '别的';
  refs[6].tag = refs[0].tag;
  paths[4].push(1);
  paths.pop();
  const out = await running;
  assert.deepEqual(out.matched, [1,2,3,4,5,6,7,8]);
  assert.equal(out.cut, 8);
  assert.equal(out.separate, 8);
  assert.equal(out.without[7].input, 8);
  assert.deepEqual(out.without[7].remaining, [1,2,3,4,5,6,7]);
});

test('千层以内走到最初来处。超界按未核到处理，限额不靠截短绕过', async () => {
  const db = Array.from({length:1025}, (_,i) => row('a'+i,i,i ? {sources:['a'+(i-1)]} : {}));
  const refs = await collect(db, ['a0','a1023']);
  const p = [[1],[2]];
  const f = await checkRoutes(db,opt,refs,p);
  assert.equal(f.cut,1);
  assert.deepEqual(f.without[0].remaining,[]);
  assert.deepEqual(f.without[1].remaining,[1]);
  const notReady = await evidenceReceipt(db,opt,['a1024']);
  assert.deepEqual(notReady, {status:'unresolved'});
  assert.deepEqual((await checkRoutes(db,opt,[refs[0],{...refs[1],ids:['a1024']}],p)).matched,[1]);
});

// Enumerate choices by literal subset construction instead of masks or
// dynamic programming. Compare all group designs on three items (including
// supersets) and every way a prior receipt can stop matching.
test('三个根的每种分组、缺件和重合，逐个模拟拿走记录与实际逐组挑选', () => {
  function subsets(items) {
    let choices = [[]];
    for (const item of items) choices = choices.concat(choices.map(s => [...s,item]));
    return choices;
  }
  const abc = ['A','B','C'], paths = subsets([1,2,3]).slice(1);
  const families = subsets(paths).filter(g => new Set(g.flat()).size === 3);
  assert.equal(families.length,109);
  let visits = 0;
  for (const linked of [false,true]) {
    const db = [row('A',1),row('B',2,linked ? {replyTo:'A'} : {}),row('C',3)];
    const index = projectTable(db,opt);
    for (const choice of families) for (const visible of subsets(abc)) {
      const bound = abc.map(id => visible.includes(id) ? id : null);
      const got = routeSummary(index,bound,choice);
      const good = [], footprints = [];
      choice.forEach((g,i) => {
        if (!g.every(n => bound[n - 1])) return;
        good.push(i+1);
        const used = g.map(n => bound[n-1]);
        if (linked && used.includes('B') && !used.includes('A')) used.push('A');
        footprints.push(used);
      });
      visits++;
      if (!good.length) {
        assert.deepEqual(got,{status:'unresolved'});
        continue;
      }
      const missing = subsets(abc).filter(loss => footprints.every(row => row.some(x => loss.includes(x))));
      const allowed = subsets(footprints).filter(set => set.flat().length === new Set(set.flat()).size);
      assert.deepEqual(got.matched,good);
      assert.equal(got.cut,Math.min(...missing.map(s => s.length)));
      assert.equal(got.separate,Math.max(...allowed.map(s => s.length)));
      assert.deepEqual(got.without,abc.flatMap((id,i) => good.some(n => choice[n-1].includes(i+1)) ?
        [{ input:i+1, remaining:good.filter((_,j) => !footprints[j].includes(id)) }] : []));
    }
  }
  assert.equal(visits,1744);
});
