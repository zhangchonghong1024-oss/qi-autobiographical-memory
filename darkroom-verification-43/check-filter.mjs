// Independent reference counts. Only the public entry point comes from the candidate.
// Synthetic text, no model. Every non-empty vector is deliberately tied.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
if(process.permission)assert(!['child','net','fs.write','addon','worker','inspector'].some(t=>process.permission.has(t)));
const {recallByMeaning}=await import(pathToFileURL(resolve(process.argv[2])));
const scope='river',stamp=i=>new Date(Date.UTC(2032,10,2,10,0,i)).toISOString();
const head='🌙山间图书馆：月光 forest';
const origin={id:'center',scope,kind:'speech',speaker:'other',text:head,recordedAt:stamp(0)};
let seed=7051;
const next=n=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)%n);
const choices=['🌙','图书馆','山间','渡口'];
const totals={trials:0,scanned:0,candidate:0,distinct:0,marked:0,shared:0,encoded:0,noVector:0,empty:0,next:0,overflow:0,withdrawn:0};
const vec=()=>Float32Array.of(1,0);
const vectorless=text=>text.endsWith('△');
for(let t=0;t<1200;t++){
 const source=[origin],work=[];
 const after=t%6!==0;
 const mode=after?[undefined,true,'shared'][t%3]:undefined;
 const who=[undefined,'self','other'][Math.floor(t/3)%3];
 const width=Math.floor(t/9)%5;
 const wanted=choices.slice(0,width);
 const upper=5+next(66);
 const opts={scope,limit:1+next(9),...(who&&{speaker:who}),
  ...(width&&{checks:wanted}),...(mode&&{changeWords:mode}),knownAt:stamp(upper),
  fromRecord:{id:'center',direction:after?'after':'before'}};
 for(let i=-20;i<=70;i++){
   const part=['山间图书馆','山间图书','山间','图书馆','forest','Forest','forests','渡口','山间图书馆'][next(9)];
   const share=['山间图书馆','山间图书','forest'].includes(part);
   const verb=['改成','不再','更正','更新','路过','书架','取消'][next(7)];
   const marked=verb!=='路过'&&verb!=='书架';
   const text=(next(3)?'🌙':'🍃')+part+'，'+verb+' '+(next(2)?'渡口':'山间')+(next(5)?'。':'△');
   const speaker=next(5)<2?'other':'self';
   const vis=next(11)!==0,local=next(12)!==0;
   const obj={id:'s'+(i+30),scope:local?scope:'elsewhere',kind:'speech',speaker,text,recordedAt:stamp(i),...(!vis&&{state:'withdrawn'})};
   source.push(obj);
   if(!vis)totals.withdrawn++;
   if(!local||!vis||i>upper||(after?i<=0:i>=0)||(who&&who!==speaker))continue;
   work.push({i,obj,verb,marked,share,part});
 }
 // Rotate and reverse supplied rows. Time, not insertion order, determines eligible history.
 const split=next(source.length),record=source.slice(split).concat(source.slice(0,split));
 if(next(2))record.reverse();
 const passes=work.filter(({obj})=>wanted.every(w=>obj.text.includes(w)));
 const markers=passes.filter(x=>x.marked);
 const same=markers.filter(x=>x.share);
 const subset=mode==='shared'?same:mode?markers:passes;
 const visible=[...subset].reverse(),wordings=[...new Set(visible.map(x=>x.obj.text))];
 const scored=visible.filter(x=>!vectorless(x.obj.text));
 const first=scored.filter((x,i)=>scored.findIndex(y=>y.obj.text===x.obj.text)===i);
 const expected=first.concat(scored.filter(x=>!first.includes(x))).slice(0,32);
 let calls=0;
 const encode=({question,passages})=>{
   calls++;assert.equal(question,head);
   assert.deepEqual(passages,wordings);
   return {question:vec(),passages:passages.map(s=>vectorless(s)?null:vec())};
 };
 let offset=0,seen=[];
 do {
   const out=recallByMeaning(record,{...opts,offset},encode);
   const m=out.meaning;
   assert.equal(m.eligible,subset.length);assert.equal(m.distinct,wordings.length);
   assert.equal(m.encoded,wordings.filter(s=>!vectorless(s)).length);
   assert.equal(m.candidates,scored.length);assert.equal(m.truncated,scored.length>32);
   assert.equal(m.answerSupport,'unassessed');
   assert.equal(out.total,expected.length);
   assert.deepEqual(m.literal,width?{scanned:work.length,together:passes.length,
     counts:wanted.map(w=>work.filter(x=>x.obj.text.includes(w)).length)}:undefined);
   assert.deepEqual(m.changeWords,mode?{scanned:passes.length,matching:subset.length,...(mode==='shared'&&{marked:markers.length})}:undefined);
   assert.equal(out.nextOffset,offset+opts.limit>=expected.length?null:offset+opts.limit);
   for(const hit of out.matches){
     const e=expected[seen.length];assert.equal(hit.id,e.obj.id);assert.equal(hit.text,e.obj.text);
     const at=p=>hit.text.slice(p.start,p.end);
     if(width)assert.deepEqual(hit.literalPositions.map(at),wanted);
     if(mode)assert.equal(at(hit.changePosition),e.verb);
     if(mode==='shared')assert.equal(at(hit.sharedPosition),e.part==='forest'?'forest':'山间图书');
     seen.push(hit.id);
   }
   offset=out.nextOffset;if(offset!==null)totals.next++;
 }while(offset!==null);
 assert.equal(calls,wordings.length?Math.max(1,Math.ceil(expected.length/opts.limit)):0);
 assert.deepEqual(seen,expected.map(x=>x.obj.id));
 totals.trials++;totals.scanned+=work.length;totals.candidate+=subset.length;totals.distinct+=wordings.length;
 totals.marked+=markers.length;totals.shared+=same.length;totals.encoded+=first.length;
 totals.noVector+=visible.length-scored.length;totals.empty+=Number(!expected.length);totals.overflow+=Number(scored.length>32);
}
assert(Object.values(totals).every(n=>n>0));
console.log(JSON.stringify(totals));
