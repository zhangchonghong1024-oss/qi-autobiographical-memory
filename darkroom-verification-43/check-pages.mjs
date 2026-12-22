// Uses only the candidate's public entry. Expected events are generated independently.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { recall }=await import(pathToFileURL(resolve(process.argv[2])).href);
let seed=340663;
const draw=n=>Math.floor(((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32)*n);
const scope='lighthouse',start=Date.parse('2039-12-31T23:54:17Z');
const at=t=>new Date(start+t*1000).toISOString();
const rows=[], timeOf=r=>(Date.parse(r.recordedAt)-start)/1000;
const stats={ledgers:0,records:0,queries:0,none:0,unlabeled:0,additional:0,tied:0,stopped:0,pages:0,
 hits:0,checkedHidden:0,shuffled:0,cutoff:0,cutoffAnchorOnly:0,otherDay:0,utterances:0};
function check(visible,anchor){
 const buckets=Map.groupBy(visible.filter(r=>r.kind==='speech'),timeOf);
 const t=timeOf(anchor),current=buckets.get(t);
 if(!current?.includes(anchor))return [];
 if(current.length>1){stats.tied++;return [anchor]}
 let result=[anchor];
 for(const d of [-1,1]){
   const candidates=[...buckets].filter(([a])=>d*(a-t)>0&&d*(a-t)<=300)
     .sort(([a],[b])=>Math.abs(a-t)-Math.abs(b-t));
   for(const [,group]of candidates.slice(0,4)){
     if(group.length>1||group[0].episode!==anchor.episode){stats.stopped++;break}
     result.push(group[0]);
   }
 }
 return result.sort((a,b)=>timeOf(a)-timeOf(b));
}
for(let i=0;i<128;i++){
 let second=0,current=null;
 rows.length=0;
 const truth=new Map();
 for(let j=0;j<55+draw(34);j++){
   second+=[0,1,2,6,9,13,30,41,90,150,300,301][draw(12)];
   const id='p'+i+'-'+String(j).padStart(3,'0');
   const drawKind=draw(11),which=draw(17);
   if(i%4===1)current='path';
   else if(i%4>=2&&draw(9)===0)current=[null,'bay','east','west'][draw(4)];
   const data={id,scope,recordedAt:at(second),text:j%6?'这一张留在原地。':'还没有想好。',
     kind:drawKind<9?'speech':drawKind===9?'judgment':'event',speaker:['self','other','unknown'][draw(3)],
     ...(current&&{episode:current}),...(draw(3)===0&&{occurredAt:at(second-1-draw(100000))})};
   if(which<2)data.state=which?'hidden':'withdrawn';
   if(which===2)data.sources=['lost'];
   if(rows.length>2&&which===3)data.sources=[rows[draw(rows.length)].id];
   if(which===4&&data.kind==='speech'){
      const r=rows.find(r=>r.kind==='speech'&&timeOf(r)<second);
      if(r)data.replyTo=r.id;
   }
   truth.set(id,!data.state&&(!data.sources||truth.get(data.sources[0])===true)&&(!data.replyTo||truth.get(data.replyTo)));
   rows.push(data);
 }
 const before=JSON.stringify(rows);
 const unordered=[...rows];
 for(let j=unordered.length-1;j>0;j--){const k=draw(j+1);[unordered[j],unordered[k]]=[unordered[k],unordered[j]]}
 stats.ledgers++;stats.records+=rows.length;
 for(let step=0;step<24;step++){
   const r=rows[draw(rows.length)],clock=timeOf(r),cut=[clock-1,clock,clock+55,clock+300,Infinity,Infinity][draw(6)];
   const q={scope,id:r.id,mode:'timeline',clock:'recorded',...(Number.isFinite(cut)&&{knownAt:at(cut)})};
   const visible=rows.filter(x=>truth.get(x.id)&&timeOf(x)<=cut);
   const expected=check(visible,r);
   const hits=recall(unordered,q);
   assert.deepEqual(hits,recall(rows,q));
   assert.equal(hits.centered,true);
   assert.equal(hits.nextOffset,null);
   assert.equal(hits.total,expected.length);
   assert.deepEqual(hits.matches.map(m=>m.id),expected.map(m=>m.id));
   stats.queries++;stats.shuffled++;stats.hits+=expected.length;
   if(cut<Infinity)stats.cutoff++;
   if(!expected.length){assert.equal(hits.status,'none');stats.none++;continue}
   assert.equal(hits.status,'ok');stats.utterances++;
   const startPos=expected.indexOf(r);
   for(const [k,x]of hits.matches.entries()){
     assert.equal(x.relative,k-startPos);assert.equal(x.via,x.id===r.id?'anchor':'recordedAt');
     assert.equal(x.text,expected[k].text);
     assert.ok(!('question'in x||'revision'in x||'neighbors'in x));
     if(x.recordedAt.slice(0,10)!==r.recordedAt.slice(0,10))stats.otherDay++;
   }
   if(!r.episode){
     const prior=recall(rows,{scope,mode:'context',id:r.id,knownAt:q.knownAt});
     assert.deepEqual(prior.matches.map(x=>x.id),[r.id]);
     stats.unlabeled++;
     if(expected.length>1)stats.additional++;
   }
   if(cut===clock&&expected.length===1)stats.cutoffAnchorOnly++;
   let offset=0,expanded=[];
   do{
     const one=recall(unordered,{...q,limit:1+draw(4),offset});
     stats.pages++;assert.ok(one.matches.length);
     expanded.push(...one.matches);offset=one.nextOffset;
   }while(offset!==null);
   assert.deepEqual(expanded,hits.matches);
   const hidden=rows.map(x=>x.id===r.id?{...x,state:'withdrawn'}:x);
   assert.equal(recall(hidden,q).total,0);
   stats.checkedHidden++;
 }
 assert.equal(before,JSON.stringify(rows));
}
console.log(JSON.stringify(stats));
