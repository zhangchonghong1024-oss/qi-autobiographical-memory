// An independent recount of the neighborhood's voices on shuffled records.
// Public delta check uses just one build. An optional second argument compares
// the old fields of the prior kernel. Keep positions, ranking and relations.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const lib = async p => import(pathToFileURL(resolve(p)).href);
const {recall} = await lib(process.argv[2]);
const old = process.argv[3] ? (await lib(process.argv[3])).recall : null;
const seed=83821;
let state=seed;
function sample(n){state=(Math.imul(state,1664525)+1013904223)>>>0;return Math.floor(state*n/4294967296);}
const counters={seed,books:0,cases:0,rows:0,temporal:0,interleaved:0,same:0,onlyAfter:0,two:0,withdrawn:0};
function equal(a,b){
 const json=(t,omit)=>JSON.stringify(t,(k,v)=>omit&&k==='proximity'?undefined:v);
 assert.equal(json(a,true),json(b,false));
}
for(let i=0;i<480;i++){
 const texts=['返程班车先订上吧','谁要定下返程座位？','我只收到一句「可以?」','不了','谁来决定？','你问的是轮渡吧','护照带了没','please take care','轮渡是什么颜色？','登山鞋呢?','🍁','啊。','不清楚','再问问返程日期？','是他去，我没去。','Понятно?','切手は？'];
 const sides=['self','other','self','other','unknown'];
 const rows=[];let t=Date.UTC(2031,4,6);
 for(let j=0;j<43;j++){
  t+=[0,30,100,1000,10000,120000,300000,300001,100,5010][sample(10)];
  const r={id:'z'+(j+1),kind:'speech',recordedAt:new Date(t).toISOString(),scope:'x',episode:'z'+sample(2),
   speaker:sides[sample(sides.length)],text:texts[sample(texts.length)]};
  if(sample(7)===0){r.state='withdrawn';counters.withdrawn++;}
  rows.push(r);
 }
 const shuffled=[];
 for(const row of rows)shuffled.splice(sample(shuffled.length+1),0,row);
 counters.books++;
 for(const mode of ['retell','revisit'])for(const speaker of [null,'self','other']){
  const opts={mode,scope:'x',limit:100,cues:[sample(2)?'返程':'轮渡'],...(speaker&&{speaker})};
  if(sample(2))opts.knownAt=rows[sample(24)+18].recordedAt;
  const page=recall(shuffled,opts);
  if(old)equal(page,old(shuffled,opts));
  const eligible=rows.filter(r=>!r.state&&(!speaker||speaker===r.speaker)&&(!opts.knownAt||r.recordedAt<=opts.knownAt));
  counters.cases++;
  for(const item of page.matches){
   counters.rows++;
   const near=item.neighbors.filter(n=>n.distance);
   assert.equal(!!item.proximity,!!near.length&&item.via==='nearby');
   if(!item.proximity)continue;
   const seq=eligible.filter(r=>item.episode===r.episode),left=seq.filter(r=>r.recordedAt<item.recordedAt);
   const isKnown=r=>r.speaker==='self'||r.speaker==='other';
   const found=near.map(n=>seq.find(z=>z.id===n.id));
   assert.ok(found.every(Boolean));
   let earlier=found.filter(t=>t.recordedAt<item.recordedAt).length;
   let same=found.filter(t=>isKnown(t)&&t.speaker===item.speaker).length;
   let opposite=found.filter(t=>isKnown(t)&&isKnown(item)&&t.speaker!==item.speaker).length;
   let earlierQuestions=null;
   if(earlier&&isKnown(item)){
    earlierQuestions=0;
    for(const t of left.slice(-2).reverse()){
     if(seq.filter(k=>k.recordedAt===t.recordedAt).length!==1||Date.parse(item.recordedAt)-Date.parse(t.recordedAt)>300000)break;
     if(isKnown(t)&&t.speaker!==item.speaker&&/[?？]/u.test(t.text)){
      earlierQuestions++;
      if(!found.includes(t))counters.interleaved++;
     }
    }
   }
   counters.temporal++;
   if(same)counters.same++;
   if(!earlier)counters.onlyAfter++;
   if(earlierQuestions===2)counters.two++;
   assert.deepEqual(item.proximity,{earlier,later:found.length-earlier,same,opposite,earlierQuestions,otherReference:false});
  }
 }
}
console.log(JSON.stringify(counters));
