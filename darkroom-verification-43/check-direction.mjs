// Independent oracle. Only pointer, declared times and visibility are inputs.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {recall}=await import(pathToFileURL(resolve(process.argv[2])).href);
let state=938051;
function random(n){state=Math.imul(1664525,state)+1013904223>>>0;return state%n;}
const iso=t=>new Date(Date.parse('2030-01-31T23:56:00Z')+t).toISOString();
const stats={archives:0,queries:0,pages:0,rows:0,full:0,removed:0,beyond:0,stopped:0};
for(let round=0;round<1536;round++){
  const n=15+random(54), origin=random(n), dx=1+random(28500);
  const archive=[];let at=0,part='a';
  for(let j=0;j<n;j++){
    if(random(31)===0)part=part==='a'?'b':'a';
    if(random(9)>0)at+=dx;
    const stamp=iso(at);
    archive.push({kind:'speech',scope:'public',speaker:random(2)?'other':'self',
      ...(round%3!==0&&{episode:part}),id:'x'+j,recordedAt:stamp,text:'notes-'+(j%5),
      state:random(17)===0?'withdrawn':random(15)===0?'hidden':'visible'});
  }
  const anchor=archive[origin];
  const cut=archive[random(5)?n-1:random(n)].recordedAt;
  const visible=archive.filter(x=>x.state==='visible'&&x.recordedAt<=cut);
  const noTie=new Set(visible.filter(x=>visible.filter(y=>x.recordedAt===y.recordedAt).length===1));
  const shuffled=structuredClone(archive);
  for(let i=shuffled.length-1;i>0;i--){const ix=random(i+1);[shuffled[ix],shuffled[i]]=[shuffled[i],shuffled[ix]];}
  const copy=JSON.stringify(shuffled);
  stats.archives++;
  for(const [direction,step]of[['before',-1],['after',1]]){
    const expected=[];
    if(visible.includes(anchor)){
      expected.push(anchor);
      if(noTie.has(anchor)){
        const sequence=step<0?visible.slice(0,visible.indexOf(anchor)).reverse():visible.slice(visible.indexOf(anchor)+1);
        for(const row of sequence){
          if(Math.abs(Date.parse(row.recordedAt)-Date.parse(anchor.recordedAt))>300000)break;
          if(!noTie.has(row)||row.episode!==anchor.episode){stats.stopped++;break;}
          expected.push(row);
        }
      }
    }else stats.removed++;
    const q={scope:'public',clock:'recorded',mode:'timeline',id:anchor.id,direction,knownAt:cut};
    stats.queries++;stats.rows+=expected.length;stats.beyond+=Math.max(expected.length-5,0);
    stats.full+=expected.length>5;
    let offset=0;
    do {
      const result=recall(shuffled,{...q,offset,limit:1+random(7)});
      stats.pages++;
      assert.equal(result.total,expected.length);
      assert.equal(result.direction,direction);
      for(const m of result.matches){
        const e=expected[offset];
        assert.equal(m.id,e.id);assert.equal(m.text,e.text);assert.equal(m.recordedAt,e.recordedAt);
        assert.equal(m.relative,offset===0?0:step*offset);assert.equal(m.via,offset===0?'anchor':'recordedAt');
        assert(!m.question&&!m.replyTo);
        offset++;
      }
      assert.equal(result.nextOffset,offset<expected.length?offset:null);
      if(result.nextOffset===null)break;
      assert(result.matches.length>0);
    }while(true);
    assert.equal(offset,expected.length);
    assert.equal(JSON.stringify(shuffled),copy);
  }
}
console.log(JSON.stringify(stats));
