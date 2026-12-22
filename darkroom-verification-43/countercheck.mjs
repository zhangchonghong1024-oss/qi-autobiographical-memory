// Reproducible, synthetic only. Pass the offline package's index.mjs as argv[2].
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const {recall,evidenceReceipt,checkEvidence}=await import(pathToFileURL(resolve(process.argv[2])).href);
const scope='inlet', seed=932801;
let state=seed;
function rand(n){state=(1664525*state+1013904223)>>>0;return Math.floor(n*state/4294967296)}
const pick=xs=>xs[rand(xs.length)];
function mix(a){
  const b=a.slice(); for(let n=b.length;n>1;n--){const j=rand(n);[b[j],b[n-1]]=[b[n-1],b[j]]}return b;
}
const time=i=>new Date(Date.UTC(2032,7,8,0,1,i)).toISOString();
const terms=['蓝墙','码头','蓝墙边','票根','试音','🌙路','不去','看海','石碑','旧书'];
const classes=['text','cue','split','history'];
const sentence=()=>pick(['没说过','可以','不是','有人说','以前','明天','我不确定','想想'])+
    Array.from({length:1+rand(5)},()=>pick(terms)).join(pick(['🌠','，','或','的']))+pick(['。','？','，还没确定。']);
const log={seed,books:0,records:0,checks:0,pages:0,anchors:0,probes:0,receipts:0,badRefs:0,
    cut:0,now:0,sameTime:0,blockedHeads:0,empty:0,negated:0,returns:0,missing:0,verifiedLocations:0,
    byPlace:{text:0,cue:0,split:0,history:0},review:0};
const hash=createHash('sha256');
function generate(sample){
  const glass=[], rows=[], tips=[], n=8+rand(18), force=sample%4===0;
  for(let i=0;i<n;i++){
    // A separate sheet of paper can be unavailable today. A missing or
    // withdrawn premise must not turn a predecessor into a valid final view.
    const p={id:'p'+i,scope,kind:'speech',speaker:'other',text:sentence(),recordedAt:time(-2)};
    if(i%8===0)p.state=pick(['hidden','withdrawn']);
    if(i%13!==0)rows.push(p);
    const seq=[];
    let t=0;
    for(let j=0,width=1+rand(force?16:10);j<width;j++){
      t+=rand(3);
      const prev=seq.at(-1), id='card_'+i+'_'+j;
      if(prev?.row.recordedAt===time(t))log.sameTime++;
      const body=force&&i%3===0?'蓝墙边的码头🌙路'+sentence():sentence();
      const notes=Array.from(new Set([sentence(),sentence(),sentence()].slice(0,rand(4))));
      const row={id,scope,speaker:'self',kind:'judgment',text:body,recordedAt:time(t),cues:notes};
      if(prev)row.revises=prev.row.id;
      const hide=rand(36)===0,use=rand(9)===0;
      if(hide)row.state=pick(['withdrawn','hidden']);
      if(use)row.sources=[p.id];
      if(rand(5)===0)row.review=pick(['tentative','inherited']);
      seq.push({row,t,allowed:!hide&&(!use||(!p.state&&i%13!==0))});
      rows.push(row);
    }
    glass.push(seq);tips.push(seq.at(-1).row.id);
  }
  log.books++;log.records+=rows.length;
  return {glass,rows:mix(rows),tips};
}
// The reference computes chronological runs on the generator's original
// physical cards. It never reads ids in the revision graph to infer order.
function expected(book,cues,horizon){
  const result=[];
  const holds=s=>cues.every(x=>s.includes(x));
  for(const seq of book.glass){
    let series=seq.filter(v=>v.t<=horizon);
    if(!series.length)continue;
    if(series.some(x=>!x.allowed)){log.blockedHeads++;continue}
    const observations=series.map(({row})=>{
      const words=[row.text,...row.cues];
      if(holds(row.text))return 0;
      if(row.cues.some(holds))return 1;
      return cues.every(w=>words.some(s=>s.includes(w)))?2:3;
    });
    if(observations.every(x=>x===3))continue;
    const bias=observations.at(-1);
    const strongest=Math.min(...observations);
    const witness=strongest<bias?series[observations.lastIndexOf(strongest)].row.id:undefined;
    const tip=series.at(-1).row;
    const pattern=observations.map(x=>x===0?'y':'n').join('');
    const facts={where:classes[bias],versions:series.length,matching:observations.filter(x=>x!==3).length,
      body:pattern.replaceAll('n','').length,returns:Math.max(0,pattern.split(/n+/u).filter(Boolean).length-1)};
    result.push({tip,facts,witness,bias});
  }
  return result.sort((a,b)=>a.bias-b.bias || b.tip.recordedAt.localeCompare(a.tip.recordedAt) ||
    (a.tip.id<b.tip.id?-1:a.tip.id===b.tip.id?0:1));
}
function assertLocations(row,cues){
  assert.equal(row.locations.length,cues.length);
  for(const [index,loc]of row.locations.entries()){
    assert.equal(loc.id,row.id);
    const text=loc.field==='text'?row.text:row.cues[loc.cue];
    assert.equal(text.slice(loc.start,loc.end),cues[index]);
    log.verifiedLocations++;
  }
}
const collect=(found)=>found.map(r=>[r.id,r.standing.where,r.standing.returns,r.witness?.id]);
for(let i=0;i<128;i++){
  const book=generate(i);
  for(let c=0;c<16;c++){
    const cues=c===15?['不存在的音叉']:c===0?['蓝墙','码头']:mix(terms).slice(0,1+rand(4));
    const horizon=c%2?rand(12):Infinity;
    const opts={scope,...(horizon===Infinity?{}:{knownAt:time(horizon)})};
    if(c%2)log.cut++;else log.now++;
    const q={mode:'standing',cues,...opts};
    const goal=expected(book,cues,horizon);
    const one=recall(book.rows,{...q,limit:100});
    const control=recall(book.rows.toReversed(),{...q,limit:100});
    assert.deepEqual(control,one);
    const got=one.matches;
    assert.equal(one.total,goal.length);
    assert.equal(one.status,goal.length?'ok':'none');
    const coverage={text:0,cue:0,split:0,history:0};
    if(!goal.length)log.empty++;
    for(let k=0;k<goal.length;k++){
      const row=got[k], target=goal[k];
      log.anchors++;
      assert.equal(row.id,target.tip.id);
      assert.equal(row.current,true);
      assert.equal(row.kind,'judgment');
      assert.equal(row.review,target.tip.review);
      assert.deepEqual(row.standing,target.facts);
      assert.equal(row.witness?.id,target.witness);
      if(row.review)log.review++;
      if(row.standing.where==='history'){assert.equal(row.locations,undefined);log.missing++}
      else assertLocations(row,cues);
      if(row.witness){assert.equal(row.witness.current,false);assertLocations(row.witness,cues)}
      if(row.text.includes('不'))log.negated++;
      if(row.standing.returns)log.returns++;
      log.byPlace[target.facts.where]++;coverage[target.facts.where]++;
    }
    assert.deepEqual(one.coverage,coverage);
    log.checks++;hash.update(JSON.stringify(collect(got)));
    const stride=1+rand(7), part=[];
    let position=0;
    do {
      const p=recall(book.rows,{...q,limit:stride,offset:position});
      assert.equal(p.total,goal.length);
      assert.deepEqual(p.coverage,coverage);
      assert.equal(p.offset,position);
      assert.equal(p.nextOffset,position+stride<goal.length?position+stride:null);
      part.push(...p.matches);position=p.nextOffset;log.pages++;
    }while(position!==null);
    assert.deepEqual(part,got);
    if(c%3===0&&got.length){
      const witness=got.find(h=>h.witness)||got[0];
      const signed=await evidenceReceipt(book.rows,opts,[witness.id]);
      assert.equal(signed.status,'ready');
      const tag=signed.receipt;
      const verify=await checkEvidence(book.rows,opts,tag);
      assert.equal(verify.status,'matched');log.receipts++;
      const change=witness.witness?.id||witness.id;
      const tampered=book.rows.map(r=>r.id===change?{...r,text:r.text+'补写'}:r);
      const after=await checkEvidence(tampered,opts,tag);
      assert.equal(after.status,'unresolved');log.badRefs++;
      const removed=book.rows.map(r=>r.id===witness.id?{...r,state:'withdrawn'}:r);
      const no=recall(removed,{...q,limit:100});
      assert.deepEqual(collect(no.matches),collect(got.filter(r=>r.id!==witness.id)));log.probes++;
    }
  }
}
assert.ok(Object.values(log.byPlace).every(n=>n>0) &&log.returns>0 &&log.missing>0);
console.log(JSON.stringify({...log,output:hash.digest('hex')}));
