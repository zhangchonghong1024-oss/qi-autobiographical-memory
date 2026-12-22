// Two independent checks. Count annotations on this generated panel, then
// compare with the separate question-driven inspection. No data ingestion.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
const {recall}=await import(pathToFileURL(resolve(process.argv[2])).href);
const roll=createHash('sha256');
const stats={seed:77293,ledgers:0,records:0,queries:0,pages:0,positions:0,found:0,current:0,
  withResults:0,without:0,outsideFirst8:0,allMissedFirst8:0,unranked:0,zeroCandidates:0,
  complete:0,noneMissing:0,withDenial:0,withdrawals:0,partiallyLocated:0};
let state=stats.seed;
const rand=n=>Math.floor(((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296)*n);
const scope='spring', t=n=>new Date(Date.UTC(2032,4,1,19,0,n*11)).toISOString();
const rules=[
  {q:'昨天大家说起什么？',words:['灯'],flags:1},
  {q:'你最后怎样想？',words:['蓝船','北港'],flags:6},
  {q:'那张票花了多少钱？',words:['北港'],flags:4+8},
  {q:'六月十二号几点关门？',words:['蓝船'],flags:2+16+32},
  {q:'6月12日的门票多少钱，几点开门？',words:['北港'],flags:4+8+16+32},
  {q:'How much did you pay?',words:['🪁'],flags:64+8},
  {q:'What time did the visitors arrive?',words:['灯','🪁'],flags:65+32},
  {q:'你还记得那次远行吗？',words:['蓝船','北港','灯','🪁'],flags:71},
];
const descending=(a,b)=>a.recordedAt===b.recordedAt?(a.id<b.id?-1:a.id>b.id?1:0):(a.recordedAt>b.recordedAt?-1:1);
const stamp=(s,i)=>({n:s.id,t:i.current,m:i.locations.map(p=>[p.start,p.end])});
function makeText(code,j){
 const phrases=['灯','蓝船','北港',['十二元','9 dollars','＄１７'][j%3],['六月十二号','6月12日','６月１２日'][j%3],
    ['晚上八点','21:45','10pm'][j%3],'🪁'];
 return '🌊 '+phrases.map((p,i)=>(code&(1<<i))?p:'◇').reverse().join('。')+' 。'+(j%3===0?'没买。':j%3===1?'这是邻居的说法。':'待确认。');
}
for(let k=0;k<96;k++){
  const input=[],truth=new Map();
  for(let i=0;i<54;i++){
    const kind=rand(2)?'speech':'judgment',speaker=rand(2)?'self':'other';
    let prev;
    const count=1+rand(3);
    for(let v=0;v<count;v++){
      const id='r'+k+'-'+i+'-'+v, n=i*3+v, code=rand(128);
      const record={id,scope,kind,speaker,recordedAt:t(n-(i%9===1&&v===0?1:0)),text:makeText(code,i+v),
        ...(v?{revises:prev}:{}),...(i%5===0?{cues:[makeText(127,i)]}:{}),
        ...(i%6===1?{episode:'dock'}:{}),...(i%10===0?{occurredAt:t(n-360)}:{}),
        ...(i%17===4&&v===0?{state:'withdrawn'}:{}),...(i%19===5&&v===0?{sources:['lost']}:{}),
        ...(i%23===6&&v===count-1?{state:'hidden'}:{})};
      const live=!record.state&&!record.sources&&(!prev||truth.get(prev).live);
      truth.set(id,{live,code});
      if(prev)truth.get(prev).replaced=record.recordedAt;
      prev=id;
      input.push(record);
    }
  }
  for(let j=input.length-1;j>0;j--){let i=rand(j+1);[input[j],input[i]]=[input[i],input[j]]}
  const before=JSON.stringify(input);
  stats.ledgers++;stats.records+=input.length;
  for(const [i,{q,words,flags}]of rules.entries())for(let step=0;step<3;step++){
    const when=step===0?{}:{knownAt:t(step===1?93:150)};
    const speaker=step===2?(k%2===0?'self':'other'):undefined;
    const kind=step===1?(k%2===0?'speech':'judgment'):undefined;
    const since=step===2?{clock:'recorded',from:t(44),to:t(129)}:{};
    const request={scope,cues:[q],mode:(k+i)%3?'revisit':'retell',checks:words,limit:100,...when,...since,speaker,kind};
    const exp=input.filter(x=>truth.get(x.id).live&&(truth.get(x.id).code&flags)===flags&&
      (!speaker||speaker===x.speaker)&&(!kind||kind===x.kind)&&(!when.knownAt||x.recordedAt<=when.knownAt)&&
      (!since.from||(x.recordedAt>=since.from&&x.recordedAt<=since.to))).sort(descending);
    const current=x=>!truth.get(x.id).replaced||(!!when.knownAt&&truth.get(x.id).replaced>when.knownAt);
    const count=exp.filter(current).length;
    const base=recall(input,request);
    assert.equal(base.inspection.together,exp.length);
    assert.equal(base.inspection.currentTogether,count);
    const ranked=base.matches.slice();let skip=base.nextOffset;
    while(skip!==null){const page=recall(input,{...request,offset:skip});ranked.push(...page.matches);skip=page.nextOffset}
    const direct={...request,sameEntry:true};
    const answer=recall(input,direct);
    assert.equal(answer.total,exp.length);
    assert.equal(answer.sameEntry.current,count);
    assert.equal(answer.sameEntry.markers.length,base.inspection.markers.length);
    assert.deepEqual(answer,recall(input.toReversed(),direct));
    const seen=[];let offset=0;
    do{
      const r=recall(input,{...direct,limit:1+rand(8),offset});
      assert.equal(r.total,exp.length);assert.deepEqual(r.sameEntry,answer.sameEntry);
      seen.push(...r.matches);stats.pages++;
      offset=r.nextOffset;
    }while(offset!==null);
    assert.deepEqual(seen.map(x=>x.id),exp.map(x=>x.id));
    stats.queries++;stats.found+=seen.length;stats.current+=count;
    const first8=ranked.slice(0,8).map(x=>x.id),all=new Set(ranked.map(x=>x.id));
    let absent=0;
    for(const [p,x]of seen.entries()){
      const actual=exp[p];
      assert.equal(x.current,current(actual));
      assert.equal(x.text,actual.text);assert.equal(x.speaker,actual.speaker);
      assert.equal(x.recordedAt,actual.recordedAt);assert.equal(x.via,'sameEntry');
      assert.ok(!x.question&&!x.revision&&!x.neighbors);
      assert.deepEqual(x.locations.map(loc=>{
        stats.positions++;assert.equal(loc.id,x.id);assert.equal(loc.field,'text');return x.text.slice(loc.start,loc.end);
      }),words);
      if(!first8.includes(x.id))absent++;
      if(!all.has(x.id))stats.unranked++;
      if(x.text.includes('没买'))stats.withDenial++;
      roll.update(JSON.stringify(stamp(actual,x)));
    }
    if(!seen.length){stats.without++;continue}
    stats.withResults++;
    stats.outsideFirst8+=absent;
    if(absent===seen.length)stats.allMissedFirst8++;
    if(!absent)stats.noneMissing++;
    if(absent&&absent<seen.length)stats.partiallyLocated++;
    if(!ranked.length)stats.zeroCandidates++;
    if(seen.length<=8)stats.complete++;
    if(i===0&&step===0){
       const selected=seen[0], hidden=input.map(x=>x.id===selected.id?{...x,state:'withdrawn'}:x);
       const result=recall(hidden,direct);
       assert.ok(!result.matches.some(x=>x.id===selected.id));stats.withdrawals++;
    }
  }
  assert.equal(before,JSON.stringify(input));
}
stats.sequence=roll.digest('hex');
console.log(JSON.stringify(stats));
