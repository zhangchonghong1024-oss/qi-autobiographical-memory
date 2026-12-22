// Exhaust all subsets of hidden pages in a small book. The oracle lists
// actual paths. The implementation must not need to enumerate them.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const core = process.argv[2] ? pathToFileURL(resolve(process.argv[2], 'index.mjs')).href : '../src/autobiography/index.mjs';
const {bookmarkTrail} = await import(core);
const scope = 'lighthouse';
const when = i => new Date(Date.UTC(2032,10,1)+i).toISOString();
const labels = ['z','a','b','u','t','q','p','x'];
const times = [0,1,2,2,3,4,5,6];
// Tickets are presented in a different order from their creation times.
// b and u are simultaneous. p revises a but does not automatically select it.
const links = [[],[0],[0],[2,0],[1,2],[1,4],[4],[2,5,6]];
const choices = labels.flatMap((id,j)=>!links[j].length?[]:[{id,earlier:links[j].map(i=>labels[i])}]).reverse();
const tally={books:0,questions:0,unresolved:0,pages:0,items:0,moreThanOnce:0,throughOld:0,maxSteps:0};
function ask(rows,ok,start,walk,cut) {
  const opts = {scope,id:labels[start],walk,choices,knownAt:when(cut),limit:2};
  tally.questions++;
  if (!ok[start]) {
    assert.deepEqual(bookmarkTrail(rows,opts),{status:'unresolved'});
    tally.unresolved++;return;
  }
  const step = walk==='earlier'?-1:1;
  const all = labels.map(()=>[]);
  const paths = [[start]];
  while (paths.length) {
    const path = paths.pop(), end=path.at(-1);
    for (let j=0; j<8; j++) {
      const from = step===1?j:end, to = step===1?end:j;
      if (!ok[from] || !links[from].includes(to) ||
          !links[from].every(i=>ok[i]&&times[i]<times[from])) continue;
      const longer = [...path,j];
      all[j].push(longer);paths.push(longer);
    }
  }
  const code = (a,b)=>a===b?0:(a<b?-1:1);
  function old(p) { return Number(ok[6] && p.slice(1,-1).includes(1)); }
  const expected=all.flatMap((paths,j)=>{
    if (!paths.length) return [];
    paths.sort((a,b)=>a.length-b.length||old(a)-old(b)||code(labels[a.at(-2)],labels[b.at(-2)]));
    const way=paths[0], steps=way.length-1;
    tally.items++;
    tally.maxSteps=Math.max(tally.maxSteps,steps);
    tally.moreThanOnce+=Number(paths.length>1);
    tally.throughOld+=old(way);
    return [{id:labels[j],steps,via:labels[way.at(-2)],multiple:paths.length>1,oldBetween:old(way)}];
  });
  expected.sort((a,b)=>a.steps-b.steps||step*(times[labels.indexOf(a.id)]-times[labels.indexOf(b.id)])||code(a.id,b.id));
  let offset=0;
  do {
    const entries=expected.slice(offset,offset+2);
    const nextOffset=offset+2<expected.length?offset+2:null;
    const got=bookmarkTrail(rows,{...opts,offset});
    assert.deepEqual(got,{status:'ok',id:labels[start],walk,entries,total:expected.length,offset,nextOffset});
    offset=nextOffset;tally.pages++;
  } while (offset!==null);
}
for (const cut of [3,6]) for (let hidden=0;hidden<256;hidden++) {
  const rows=labels.map((id,j)=>({id,scope,recordedAt:when(times[j]),speaker:'self',kind:'judgment',text:'同一行字',
    ...(hidden & (1<<j)?{state:'hidden'}:{}),...(j===6?{revises:'a'}:{})})).reverse();
  const ok=times.map((t,j)=>t<=cut && !(hidden & (1<<j)));
  ok[6]=ok[6]&&ok[1];
  for(let i=0;i<8;i++) for(const way of ['earlier','later']) ask(rows,ok,i,way,cut);
  tally.books++;
}
assert(tally.moreThanOnce>0 && tally.throughOld>0 && tally.maxSteps>=3);
console.log(JSON.stringify(tally));