// Independent expectation. The oracle walks only the synthetic diagram,
// not the projection, visibility checks or matching code under test.
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const {matchDialogue}=await import(pathToFileURL(path.resolve(process.argv[2])));
const stats={trials:0,complete:0,rejected:0,cutoff:0,drift:0,withTies:0,withOutside:0};
const date=t=>new Date(Date.UTC(2034,7,9,9,0,t)).toISOString();
const scope='press',id=n=>'record-'+n;
const bit=(n,i)=>!!((n>>>i)&1);
const none={status:'unmatched'};
for(let shape=0;shape<16;shape++){
  const offsets=[0,1,bit(shape,0)?1:2,3,4,5,6];
  // A bystander at slot 2 shares words with slot 1. Never use that
  // bystander to stand in for a hidden question.
  const texts=['草图','能放书里吗？','能放书里吗？','能拿走吗？','可以。','可以。\n署名：另一位','后来我改了。'];
  const parents=[[],[],[],[],[bit(shape,1)?3:1],bit(shape,2)?[1,2]:[0,3],bit(shape,3)?[4]:[]];
  const all=offsets.map((v,i)=>({id:id(i),scope,recordedAt:date(v),kind:'speech',
    speaker:i<4?'other':'self',text:texts[i],
    ...(parents[i].length>1?{quotes:parents[i].map(id)}:parents[i].length?{replyTo:id(parents[i][0])}:{})}));
  for (const slots of [[1,3,4],[1,2,3,4,5],[1,3,4,5,6],[0,3,6]]) {
    const turns=slots.map(i=>({id:id(i),recordedAt:date(offsets[i]),speaker:i<4?'other':'self',text:texts[i]}));
    const q={scope,turns};
    const links=slots.map(i=>({positions:parents[i].filter(x=>slots.includes(x)).map(x=>slots.indexOf(x)+1),
      outside:parents[i].some(x=>!slots.includes(x))}));
    for(let mask=0;mask<128;mask++){
      const states=all.map((r,i)=>bit(mask,i)?{...r,text:'',state:i%2?'withdrawn':'hidden'}:r).reverse();
      const result=matchDialogue(states,q);
      const trusted=[];
      for(let i=0;i<7;i++)trusted.push(!bit(mask,i)&&parents[i].every(x=>trusted[x]));
      stats.trials++;
      if(!slots.every(i=>trusted[i])){
        assert.deepEqual(result,none);
        stats.rejected++;
        continue;
      }
      const ties=new Set(slots.map(i=>offsets[i])).size<slots.length;
      const gap=offsets.some((at,i)=>trusted[i]&&!slots.includes(i)&&at>offsets[slots[0]]&&at<offsets[slots.at(-1)]);
      assert.deepEqual(result,{status:'unique',method:'references',ids:slots.map(id),order:slots.map((_,n)=>n+1),
        reused:0,reversed:false,tied:ties,intervening:gap,links});
      stats.complete++;
      if(ties)stats.withTies++;
      if(links.some(x=>x.outside))stats.withOutside++;
    }
    for(let t=0;t<7;t++){
      const out=matchDialogue(all,{...q,knownAt:date(t)});
      assert.equal(out.status,offsets[slots.at(-1)]>t?'unmatched':'unique');
      stats.cutoff++;
    }
    for(let pos=0;pos<turns.length;pos++)for(const patch of [
      {text:turns[pos].text+'。'},{speaker:turns[pos].speaker==='other'?'self':'other'},
      {recordedAt:date(8)},{id:'absent'},
    ]){
      const turns2=turns.map((x,i)=>pos===i?{...x,...patch}:x);
      assert.deepEqual(matchDialogue(all,{scope,turns:turns2}),none);
      stats.drift++;
    }
  }
}
assert.equal(stats.complete+stats.rejected,stats.trials);
console.log(JSON.stringify(stats));