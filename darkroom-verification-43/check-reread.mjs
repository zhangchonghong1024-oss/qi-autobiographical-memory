// Cross-check against a union of two ordinary calls. The fake reader is
// deterministic and content-only. No import of model, weights or private data.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {recall,recallByMeaning}=await import(pathToFileURL(resolve(process.argv[2])).href);
const stats={archives:0,pages:0,queries:0,candidates:0,texts:0,both:0,same:0,empty:0,removed:0,positions:0,capacity:0};
const scope='orchard';
const iso=t=>new Date(Date.UTC(2030,5,18,12,0,t)).toISOString();
let seed=872934;
function rnd(n){seed=(1664525*seed+1013904223)>>>0;return Math.floor(seed*n/2**32)}
const themes=['柿子树','葡萄架','紫荆花','青石板','落水的叶子','铜铃','画册','去茶馆','风筝','旧地毯','小码头','绢花','旧书包'];
const actions=['换了','交还','只想过','没有找到','没说过','没见过','想起了','指了指','编了一个梦'];
const hash=s=>[...s].reduce((n,c)=>(n*113+c.codePointAt(0))%15317,1);
function vector(s){
 const v=hash(s);
 if(v%13===0)return null;
 return Float32Array.of(Math.sin(v),Math.cos(v),0.7);
}
function fast({question,passages}){return {question:vector(question),passages:passages.map(vector)}}
function score(q,t){return ((hash(t+q)%14)-2)/12;}
for(let turn=0;turn<768;turn++){
 const n=15+rnd(126),rows=[];
 for(let i=0;i<n;i++){
  const prev=rows.length&&rows[rnd(rows.length)];
  const text=prev&&rnd(5)===0?prev.text:actions[rnd(actions.length)]+themes[rnd(themes.length)]+(rnd(8)?String(rnd(200)):'');
  const r={scope,kind:'speech',text,recordedAt:iso(i>>1),speaker:rnd(3)?'other':'self',id:'o'+i};
  if(rnd(9)===0){r.state=rnd(2)?'hidden':'withdrawn';stats.removed++}
  if(prev&&rnd(9)===0)r.sources=[prev.id];
  if(rnd(15)===0)r.kind='judgment';
  rows.push(r);
 }
 stats.archives++;
 for(let j=0;j<2;j++){
  stats.queries++;
  const q={scope,limit:32,cues:[themes[rnd(themes.length)]]};
  if(j){
    q.speaker=rnd(2)?'self':'other';
    q.knownAt=iso(rnd(n));
    q.clock='recorded';q.from=iso(rnd(14));
  }
  const words=recall(rows,{...q,mode:'retell',kind:'speech',currentOnly:true}).matches;
  const small=recallByMeaning(rows,q,fast).matches;
  const union=new Map([...words,...small].map(r=>[r.id,r]));
  stats.both+=words.length+small.length-union.size;
  stats.candidates+=union.size;
  stats.capacity+=Number(union.size>32);
  const unique=[...new Set([...union.values()].map(r=>r.text))].sort();
  stats.texts+=unique.length;
  const matches=[...union.values()].map(r=>({r,s:Math.round(1e6*score(q.cues[0],r.text))})).filter(x=>x.s>0);
  matches.sort((a,b)=>b.s-a.s||Date.parse(b.r.recordedAt)-Date.parse(a.r.recordedAt)||(a.r.id<b.r.id?-1:1));
  const expected=[];
  for(let pass=0;pass<2;pass++)matches.forEach(({r},i)=>{
    const first=matches.findIndex(it=>it.r.text===r.text);
    if(Number(i!==first)===pass)expected.push(r.id);
  });
  const received=[];
  let count=0;
  const reader=Object.freeze(({question,passages})=>{
    count++;
    assert.equal(question,q.cues[0]);
    assert.deepEqual([...passages].sort(),unique);
    return Float64Array.from(passages,t=>score(question,t));
  });
  const limit=3+rnd(18);
  for(let offset=0;offset!==null;){
    stats.pages++;
    const page=recallByMeaning(offset?rows.toReversed():rows,{...q,offset,limit},fast,reader);
    assert.equal(page.meaning.answerSupport,'unassessed');
    assert.equal(page.meaning.candidates,union.size);
    assert.equal(page.meaning.reread,unique.length);
    assert.equal(page.total,Math.min(32,expected.length));
    for(const item of page.matches){
      assert.equal(item.text,union.get(item.id).text);
      assert.equal(item.scope,scope);
      received.push(item.id);
    }
    assert.equal(page.nextOffset,received.length<page.total?received.length:null);
    offset=page.nextOffset;
  }
  assert.equal(count>0,union.size>0);
  stats.same+=union.size-unique.length;
  stats.positions+=received.length;
  if(!received.length)stats.empty++;
  assert.deepEqual(received,expected.slice(0,32));
 }
}
console.log(JSON.stringify(stats));
