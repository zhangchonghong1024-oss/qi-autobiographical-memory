// A fixed construction tests a change of reading field, not answer quality.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {reflect,sharedText}=await import(pathToFileURL(resolve(process.argv[2]||'./index.mjs')));
const scope='ferry';
const day=n=>new Date(Date.UTC(2031,10,n)).toISOString();
const counts={trials:0,visible:0,matchingBodies:0,fromBody:0,withPhrase:0,fromCue:0,before:0,same:0,
 after:0,keptNegation:0,missing:0,removed:0,pages:0,occurrences:0,backdated:0,withdrawn:0,
 restated:0,alternateCue:0,noRawSupport:0,onlyInsideCue:0,olderRecord:0,lowOverlap:0,one:0,two:0};
let state=9317;
function rand(n){state=(Math.imul(1664525,state)+1013904223)>>>0;return state%n}
function shuffled(xs){xs=[...xs];for(let i=xs.length-1;i>0;i--){const k=rand(i+1);[xs[i],xs[k]]=[xs[k],xs[i]]}return xs}
const row=(id,t,speaker,text,extra={})=>({scope,id,recordedAt:day(t),kind:'speech',speaker,text,...extra});
const slice=(s,v)=>s.slice(v.start,v.end);
for(const place of ['东桥','西街','南岸','北岛','海港','松林','旧楼','小站'])
for(const object of ['雾灯','轮渡','风车','堤岸','校车','报亭','渔网','木梯'])
for(const trial of [0,1,2,3,4,5,6,7]){
  counts.trials++;
  const phrase=place+'的'+object+'仍在检修';
  const old=row('first',1,'self','我决定留下。',{kind:'judgment'});
  const why=(trial%2?'🌙':'')+'我担心'+phrase+'。也有人说'+phrase+'。';
  const counter='等到公示可以进出';
  const named=trial%4===0;
  const belief=row('note',9,'self',named?'原来是'+phrase+'吗？':'我记得改变过想法。',{
    kind:'judgment',revises:'first',review:'tentative',cues:[why,counter],
  });
  const asked=row('intent',2,'other',counter+'？');
  const cloud=row('third',10,'other','只是写在条件栏里。',{kind:'judgment',cues:[phrase]});
  const quiet=row('near',11,'other',place+'的'+object+'还在大修。');
  const dark=row('hidden',4,'other',phrase,{state:'hidden'});
  const dependent=row('copy',4,'self',phrase,{sources:['hidden']});
  const never=row('imagined',14,'self','假如'+phrase+'呢？',{kind:'plan'});
  const answers=[];
  const n=3+trial;
  for(let i=0;i<n;i++){
    const time=i===0?2:i===1?9:i===2?12:trial%2?3:11;
    const who=i===0?'other':i===1?'self':i===2?'other':trial%2?'other':'self';
    const text=i===0?'是因为'+phrase+'吗？':i===1?'我没说过'+phrase+'。':i===2?'那我再问一句，'+phrase+'？':'据说'+phrase+'。';
    answers.push(row('s'+i,time,who,text));
  }
  const data=shuffled([old,belief,asked,cloud,quiet,dark,dependent,...answers]);
  const ref={scope,id:'note',width:8},where={...ref,fromCue:0};
  const start=sharedText(data,{...ref,limit:100});
  const exact=reflect(data,{scope,ids:['note'],checks:[phrase]});
  const ids=new Set(answers.map(x=>x.id));
  const leads=exact.entries.filter(x=>x.hit?.text&&ids.has(x.record.id));
  const lines=start.matches.filter(x=>ids.has(x.record.id));
  counts.fromBody+=lines.length;counts.withPhrase+=leads.length;
  counts.matchingBodies+=n;
  if(named)counts.visible++;
  assert.equal(lines.length,named?n:0);
  assert.ok(leads.every(x=>x.record.text.includes(phrase)));
  const want=[...answers].sort((a,b)=>a.recordedAt.localeCompare(b.recordedAt)||a.id.localeCompare(b.id));
  const got=[];let offset=0;
  do{
    const part=sharedText(shuffled(data),{...where,offset,limit:1+rand(4)});
    counts.pages++;assert.equal(part.total,n);assert.deepEqual(part.anchor.sources,[]);
    assert.equal(part.fromCue,0);assert.equal(part.anchor.cues[part.fromCue],why);
    assert.equal(part.anchor.text,belief.text);
    for(const hit of part.matches){
      assert.equal(slice(why,hit.span.anchor),slice(hit.record.text,hit.span.body));
      assert.equal(slice(why,hit.span.extent.anchor),slice(hit.record.text,hit.span.extent.body));
      // The first matching window can start on the last character of a lead-in.
      const selected=slice(why,hit.span.anchor);
      const copies=[...why].filter((_,i)=>why.startsWith(selected,[...why].slice(0,i).join('').length)).length;
      assert.equal(hit.span.copies,copies);
      if(copies===1)counts.one++;else if(copies===2)counts.two++;
      counts.occurrences+=hit.span.matches;
      if(hit.record.id==='s1'){assert.ok(hit.record.text.startsWith('我没说过'));counts.keptNegation++}
      counts[hit.when==='sameTime'?'same':hit.when]++;
      got.push(hit.record.id);
    }
    offset=part.nextOffset;
  }while(offset!==null);
  assert.deepEqual(got,want.map(x=>x.id));counts.fromCue+=got.length;
  const all=sharedText([...data,never],{...where,limit:100});
  assert.equal(all.total,n);counts.onlyInsideCue+=+!got.includes('third');
  assert.ok(!got.includes('near'));counts.lowOverlap++;
  const then=sharedText(data,{...where,knownAt:day(9),limit:100});
  assert.equal(then.total,want.filter(x=>x.recordedAt<=day(9)).length);
  assert.deepEqual(sharedText(data,{...where,knownAt:day(8)}),{status:'unresolved'});counts.backdated++;
  const secondary=sharedText(data,{...ref,fromCue:1});
  assert.deepEqual(secondary.matches.map(x=>x.record.id),['intent']);counts.alternateCue++;
  assert.deepEqual(sharedText(data,{...ref,fromCue:2}),{status:'unresolved'});counts.missing++;
  const next=row('later',18,'self','想搬回去了。',{kind:'judgment',revises:'note',cues:[counter]});
  const read=sharedText([...data,next],where);
  assert.equal(read.anchor.current,false);assert.equal(read.total,n);counts.olderRecord++;
  const gone=data.map(x=>x.id==='s0'?{...x,state:'withdrawn'}:x);
  const left=sharedText(gone,{...where,limit:100});
  assert.equal(left.total,n-1);assert.ok(!left.matches.some(m=>m.record.id==='s0'));counts.removed++;
  assert.equal(left.anchor.sources.length,0);counts.noRawSupport++;
  const linked=gone.map(x=>x.id==='note'?{...x,sources:['s0']}:x);
  assert.deepEqual(sharedText(linked,where),{status:'unresolved'});counts.withdrawn++;
  const paraphrase=gone.map(x=>x.id==='note'?{...x,cues:['我担心路上遇到麻烦。',counter]}:x);
  assert.equal(sharedText(paraphrase,where).total,0);counts.restated++;
}
console.log(JSON.stringify(counts));