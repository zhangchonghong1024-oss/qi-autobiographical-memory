// Data and oracle generated independently of the archive and the implementation.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { bookmarkTrail } = await import(pathToFileURL(process.argv[2]));
const scope = 'school';
const time = i => new Date(Date.UTC(2031, 3, 10) + 1000 * i).toISOString();
const row = (id, t, fields = {}) => ({ id, recordedAt: time(t), kind: 'judgment', scope,
  speaker: 'self', text: '每页都写着同一句', ...fields });
const choices = [{id:'q',earlier:['c','b','a']},{id:'r',earlier:['a','b']},
  {id:'s',earlier:['a']},{id:'t',earlier:['q']},{id:'z',earlier:['s','r','t']}];
const labels = ['a','b','c','q','r','s','t','z'];
const initial = [1,2,2,3,3,3,4,5];
const stats = {worlds:0, calls:0, unknown:0, mixedGroups:0, visibleOutgoing:0, visibleIncoming:0,
  nextPages:0, largeBook:0, largePages:0};
for (let k = 0; k < 10000; k++) {
  const allowed = new Set();
  const clock = {};
  const until = 2 + (((k * 6761) % 173) % 5);
  const records = [row('gone',0,{state:'withdrawn'})];
  let digits = k;
  for (let i = 0; i < labels.length; i++) {
    const id = labels[i], category = i < 4 ? digits % 10 : 0;
    digits = Math.floor(digits / 10);
    if (category === 1) continue;
    const change = [
      {}, {}, {state:'hidden'}, {state:'withdrawn'}, {speaker:'other'},
      {kind:'speech'}, {sources:['gone']}, {kind:'reflection'}, {}, {},
    ][category];
    const t = category === 8 ? 3 : category === 9 ? 6 : initial[i];
    clock[id] = t;
    records.push(row(id,t,change));
    if ([0,7,8,9].includes(category) && t <= until) allowed.add(id);
  }
  const ahead = {}, behind = {};
  for(const v of labels) { ahead[v]=[]; behind[v]=[]; }
  for (const {id,earlier} of choices) {
    if (!allowed.has(id)) continue;
    let good=0;
    for (const v of earlier) if (allowed.has(v) && clock[v]<clock[id]) good++;
    if (good !== earlier.length) { if (good) stats.mixedGroups++; continue; }
    for (const v of earlier) { ahead[id].push(v); behind[v].push(id); }
  }
  if (k % 2) records.reverse();
  const links = k % 3 ? [...choices].reverse() : choices;
  stats.worlds++;
  for (const id of labels) {
    const order = behind[id].sort().sort((a,b)=>clock[b]-clock[a]);
    let offset=0;
    const limit = 1 + (k % 2);
    while (offset!==null) {
      const got=bookmarkTrail(records,{scope,id,choices:links,limit,offset,knownAt:time(until)});
      stats.calls++;
      if (!allowed.has(id)) { stats.unknown++;assert.deepEqual(got,{status:'unresolved'});break; }
      const later=order.slice(offset,offset+limit);
      const next=offset+later.length<order.length ? offset+later.length : null;
      assert.deepEqual(got,{status:'ok',id,earlier:ahead[id],later,totalLater:order.length,offset,nextOffset:next});
      if (!offset) stats.visibleOutgoing+=ahead[id].length;
      stats.visibleIncoming+=later.length;
      if (next!==null) stats.nextPages++;
      offset=next;
    }
  }
}
assert.equal(stats.visibleIncoming,stats.visibleOutgoing);
const n=12000, pages=[row('base',0)], links=[], expected=[];
for (let t=n/5;t>0;t--) for(let j=0;j<5;j++) {
  const id='p'+String(5*t+j).padStart(5,'0');
  pages.push(row(id,t));links.push({id,earlier:['base']});expected.push(id);
}
pages.reverse();
let offset=0;const seen=[];
do {
  const part=bookmarkTrail(pages,{id:'base',scope,choices:links,offset,limit:100});
  stats.largePages++;
  seen.push(...part.later);
  offset=part.nextOffset;
} while(offset!==null);
assert.deepEqual(seen,expected);
stats.largeBook=seen.length;
console.log(JSON.stringify(stats));
