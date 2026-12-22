// An independent clock. The reference below uses only the generated facts,
// never a projection, filter, scorer or sort from the package under test.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {recallByMeaning}=await import(pathToFileURL(resolve(process.argv[2])));
let seed=133703;
function random(n){ seed=(Math.imul(seed,1664525)+1013904223)>>>0; return Math.floor(n*seed/4294967296); }
const scope='open-window';
const when=i=>new Date(Date.UTC(2037,2,2,15,59,59,997+i)).toISOString();
const vec=()=>new Float32Array([1,0]);
const same=data=>({question:vec(),passages:data.passages.map(vec)});
const count={ledgers:0,lookups:0,checked:0,plain:0,hidden:0,empty:0,denied:0,pairs:0};
const cmp=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
for(let trial=0;trial<512;trial++){
  const p=trial%4;
  const subject=['judgment','reflection','speech','judgment'][p];
  const page={id:'page',scope,speaker:'self',kind:subject,recordedAt:when(0),text:'本页正文禁止混用',
    cues:['第一栏不是选项','独立的来由'+trial,'第二条旁注']};
  const card=trial%3===1?{id:'page'}:{id:'page',fromCue:1};
  const query=card.fromCue===undefined?page.text:page.cues[1];
  const current=trial%5===0;
  const later={...page,id:'next',recordedAt:when(8),revises:page.id,text:'修订后的表述',cues:['另一个原因']};
  const ledger=[page,...(current?[]:[later])];
  const facts=[];
  function put(id,t,who,state,prev){
    const item={scope,id,kind:'speech',speaker:who,state,text:'录音 '+trial+' '+id,recordedAt:when(t),
      occurredAt:when(-90-random(4)),...(prev?{revises:prev.id}:{})};
    ledger.push(item);
    const fact={id,t,who,item,prev,private:state!=='visible'||!!prev?.private};
    if(prev)prev.next=fact;
    facts.push(fact);return fact;
  }
  const draw=()=>['visible','visible','visible','hidden','withdrawn'][random(5)];
  for(let a=0;a<8;a++){
    const step=random(13)-6,who=random(2)?'self':'other';
    const f=put('s'+a,step,who,draw());
    if(random(2))put(f.id+'v',step+random(7),who,draw(),f);
  }
  put('edge',0,'other','visible');
  put('soon',1,'self','visible');
  put('barely',-1,'other','visible');
  if(subject==='speech'&&!current)facts.push({id:later.id,t:8,who:'self',item:later});
  for(let i=ledger.length-1;i>0;i--){const j=random(i+1);[ledger[i],ledger[j]]=[ledger[j],ledger[i]];}
  const untouched=JSON.stringify(ledger);
  ++count.ledgers;
  for(const direction of ['before','after']){
    const after=direction==='after';
    const horizon=[0,4,8,15][random(4)];
    const until=after?horizon:-1;
    const who=[undefined,'self','other'][random(3)];
    const expected=facts.filter(r=>{
      if(r.t>until||after&&r.t<=0||who&&r.who!==who)return false;
      if(r.private){++count.hidden;return false;}
      return !r.next||r.next.t>until;
    }).sort((a,b)=>b.t-a.t||cmp(a,b));
    const options={scope,fromRecord:{...card,...(after?{direction}:{})},
      ...(who?{speaker:who}:{}),knownAt:when(horizon),limit:32};
    let times=0;
    const inspect=arg=>{
      ++times;
      assert.deepEqual(Object.keys(arg).sort(),['passages','question']);
      assert.equal(arg.question,query);
      assert.deepEqual(arg.passages,expected.map(a=>a.item.text));
      count.checked+=arg.passages.length;
    };
    for(const twice of [false,true]){
      times=0;
      const answer=recallByMeaning(ledger,options,
        data=>{inspect(data);return same(data);},
        twice?data=>{inspect(data);return new Float32Array(data.passages.length).fill(.5);}:undefined);
      assert.deepEqual(answer.matches.map(m=>m.id),expected.map(m=>m.id));
      assert.equal(answer.meaning.answerSupport,'unassessed');
      assert.equal(answer.start.current,current||horizon<8);
      assert.equal(answer.start.direction,direction);
      if(!after){
        const explicit={...options,fromRecord:{...card,direction:'before'}};
        const duplicate=recallByMeaning(ledger,explicit,same,twice?
          data=>new Float32Array(data.passages.length).fill(.5):undefined);
        assert.deepEqual(duplicate,answer);
      }
      assert.equal(answer.start.recordedAt,when(0));
      assert.equal(times,expected.length?1+Number(twice):0);
      if(expected.length===0)++count.empty;
      if(twice)++count.pairs;else ++count.plain;
      ++count.lookups;
    }
  }
  for(const [bad,patch] of [[{fromRecord:{id:'page',fromCue:4}},{}],
      [{knownAt:when(-1)},{}],[{scope:'foreign'},{}],[{},{state:'hidden'}],[{},{state:'withdrawn'}]]){
    const other=ledger.map(v=>v===page?{...v,...patch}:v);
    let touched=0;
    const fail=()=>{touched++;throw Error('read before verification');};
    assert.throws(()=>recallByMeaning(other,{scope,fromRecord:card,...bad},fail,fail));
    assert.equal(touched,0);
    ++count.denied;
  }
  assert.equal(JSON.stringify(ledger),untouched);
}
assert.equal(count.lookups,2048);
assert.equal(count.denied,2560);
assert(count.hidden>0&&count.checked>0&&count.empty>0);
console.log(JSON.stringify(count));
