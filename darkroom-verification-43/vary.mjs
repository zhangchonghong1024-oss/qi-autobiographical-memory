// Synthetic only. Use a separately acquired local copy of the library.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const core = pathToFileURL(join(resolve(process.argv[2]), 'index.mjs'));
if (core.host) throw Error('local files only');
const { checkRoutes, evidenceReceipt } = await import(core.href);
let rng = 209317;
function rand(n) {
  rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
  return Math.floor(rng * n / (2**32));
}
function sample(source, k) {
  const rest = [...source], pick = [];
  while (pick.length<k) pick.push(...rest.splice(rand(rest.length), 1));
  return pick;
}
function distinct(sets) {
  // Choose or skip each remaining route. Keep an explicit list of used records.
  function pick(i, used) {
    if (i===sets.length) return 0;
    const skip = pick(i+1, used);
    if (sets[i].some(x=>used.includes(x))) return skip;
    return Math.max(skip, 1+pick(i+1, used.concat(sets[i])));
  }
  return pick(0, []);
}
function drops(sets) {
  // Any removal that breaks all groups has to remove at least one record
  // in the first remaining group. Try every one, with no bit operations.
  if (!sets.length) return 0;
  const rest = sets[0].map(x => drops(sets.filter(r => !r.includes(x))));
  return 1 + Math.min(...rest);
}
function overlap(sets, positions) {
  return sets.flatMap((s,i) => sets.flatMap((t,j) =>
    i<j && s.some(x=>t.includes(x)) ? [[positions[i], positions[j]]] : []));
}
function assess(expanded, texts, selected, routes, unavailable) {
  const matched=[], ids=[], words=[], direct=[];
  for (const [i,g] of routes.entries()) {
    const docs=g.map(pos=>selected[pos-1]);
    const footprint=[...new Set(docs.flatMap(num=>expanded[num]))];
    if (footprint.some(n=>unavailable.includes(n))) continue;
    ids.push(footprint);
    words.push(docs.map(n=>texts[n]));
    matched.push(i+1);
    direct.push(...docs);
  }
  if (!ids.length) return { status:'unresolved' };
  const without=selected.flatMap((n,i)=>direct.includes(n)
    ? [{input:i+1, remaining:matched.filter((_,j)=>!ids[j].includes(n))}] : []);
  return {status:matched.length===routes.length?'matched':'partial',matched,without,
    pairs:overlap(ids,matched), identical:overlap(words,matched), cut:drops(ids),
    separate:distinct(ids), separateIfSameWords:distinct(ids.map((v,i)=>v.concat(words[i])))};
}
const id = i => 'd'+i;
const scope = 'synthetic', totals={ seeds:0, matched:0, partial:0, unresolved:0,
  oneFault:0, noFault:0, manyFaults:0, sameText:0, distinctLessThanCut:0, revised:0,
  quoted:0, reply:0, derived:0, eight:0 };
for (let run=0;run<4096;run++) {
  const n=1+rand(14), ids=[], expanded=[], records=[], revised=new Set();
  for(let i=0;i<n;i++) {
    const r={id:id(i),scope,speaker:'self',kind:'speech',recordedAt:new Date(1900000000000+i).toISOString(),
      text:'note.'+(rand(3)===0 ? rand(4) : 20+i)};
    // Build expected ancestry by induction while writing the fictitious archive.
    const parents=[];
    function add(j) { parents.push(...expanded[j]); return id(j); }
    if (i && rand(4)===0) {
      const free=ids.filter(j=>!revised.has(j)), j=free[rand(free.length)];
      revised.add(j);r.revises=add(j);totals.revised++;
    }
    if (i>=2 && rand(5)===0) {
      r.quotes=sample(ids,2).map(add);totals.quoted++;
    } else if (i && rand(4)===0) {
      r.replyTo=add(rand(i));totals.reply++;
    }
    if (i && rand(4)===0) {
      r.sources=sample(ids,1+rand(Math.min(3,i))).map(add);totals.derived++;
    }
    records.push(r);ids.push(i);
    expanded.push([...new Set([i,...parents])]);
  }
  const chosen=sample(ids,1+rand(Math.min(n,8)));
  const labels=chosen.map((_,j)=>j+1);
  const groups=sample(labels,labels.length).map(x=>[x]);
  const length=1+rand(8);
  while (groups.length>length) {
    const next=groups.pop();groups[rand(groups.length)].push(...next);
  }
  for (let extra=0; extra<5 && groups.length<8;extra++) {
    const g=sample(labels,1+rand(labels.length));
    if (groups.every(r=>r.length!==g.length || r.some(x=>!g.includes(x)))) groups.push(g);
  }
  if(groups.length===8) totals.eight++;
  const receipts=await Promise.all(chosen.map(async k => {
    const q=await evidenceReceipt(records,{scope},[id(k)]);
    assert.equal(q.status,'ready');
    return q.receipt;
  }));
  const faulty=run%4===0?[]:sample(ids,run%4===1?1:1+rand(Math.min(n,4)));
  totals[faulty.length>1?'manyFaults':faulty.length?'oneFault':'noFault']++;
  const expected=assess(expanded,records.map(o=>o.text),chosen,groups,faulty);
  const current=sample(records,records.length).flatMap(r=>{
    if (!faulty.includes(Number(r.id.slice(1)))) return [r];
    return [[],[{...r,text:'replaced'}],[{...r,state:'hidden'}],[{...r,state:'withdrawn',text:''}]][rand(4)];
  });
  const measured=await checkRoutes(current,{scope},receipts,groups);
  if (expected.status==='unresolved') assert.deepEqual(measured,expected);
  for (const [k,v] of Object.entries(expected)) assert.deepEqual(measured[k],v,run+' '+k);
  totals.seeds++;
  totals[measured.status]++;
  if (measured.cut>measured.separate) totals.distinctLessThanCut++;
  if (measured.identical?.length) totals.sameText++;
}
console.log(JSON.stringify(totals));
