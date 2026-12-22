// Synthetic differential check. Reference uses direct pairwise cosines,
// independent of the optimizer inside the library. No model files or raw logs.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const {recallByMeaning}=await import(pathToFileURL(resolve(process.argv[2])).href);
const seed=71023;
let s=seed;
const rand=n=>((s=Math.imul(s,1664525)+1013904223>>>0)>>>4)%n;
const point=()=>Float32Array.of(...Array.from({length:17},()=>rand(41)-20));
const fmt=i=>new Date(Date.UTC(2032,10,1,0,0,i)).toISOString();
const scope='trial', hash=createHash('sha256');
const normalize=v=>{const n=Math.hypot(...v);return Float32Array.from(v,x=>x/n)};
const dot=(u,v)=>u.reduce((a,x,k)=>a+x*v[k],0);
const report={seed,books:0,rows:0,questions:0,pages:0,issued:0,limited:0,empty:0,notShown:0};
for(let n=0;n<96;n++){
 const rows=[],safe=[],lex=new Map();
 const add=(text,speaker,status,replyTo)=>{
   const id='s'+rows.length, at=rows.length+1;
   const r={id,kind:'speech',scope,speaker,text,recordedAt:fmt(at)};
   if(status)r.state=status;
   if(Number.isInteger(replyTo))r.replyTo=rows[replyTo].id;
   if(!lex.has(text))lex.set(text,rand(13)?point():null);
   rows.push(r);
   safe.push(!status&&(replyTo===undefined||safe[replyTo]));
 };
 for(let i=0;i<120+n%20;i++){
   const a=rand(20);
   add('第'+rand(97)+'种说法',rand(2)?'self':'other',a===1?'hidden':a===2?'withdrawn':null,i&&rand(5)===0?rand(i):undefined);
 }
 report.books++;report.rows+=rows.length;
 for(let trial=0;trial<15;trial++){
   const cutoff=trial===0?1:trial===1?rows.length:1+rand(rows.length);
   const speaker=trial<2?undefined:rand(3)===0?undefined:rand(2)?'self':'other';
   const selected=rows.filter((r,i)=>safe[i]&&i<cutoff&&(!speaker||speaker===r.speaker)).reverse();
   const unique=[...new Set(selected.map(x=>x.text))];
   const cue=point(), u=normalize(cue);
   const vectors=new Map(unique.filter(t=>lex.get(t)).map(t=>[t,normalize(lex.get(t))]));
   const scores=new Map();
   for(const [t,v]of vectors){
     let other=0;
     for(const [x,z]of vectors)if(t!==x)other+=dot(v,z);
     const raw=dot(v,u), centered=Math.round((raw-.8*other/vectors.size)*1e6);
     if(raw>0&&centered>0)scores.set(t,centered);
   }
   const ordered=selected.filter(r=>scores.has(r.text)).sort((a,b)=>scores.get(b.text)-scores.get(a.text));
   const a=[],b=[],seen=new Set();
   for(const r of ordered){(seen.has(r.text)?b:a).push(r.id);seen.add(r.text)}
   const expect=a.concat(b).slice(0,32);
   const encode=({question,passages})=>{
     assert.equal(question,'这一件事');
     assert.deepEqual(passages,unique); // Complete projection must precede any encoding.
     return {question:cue,passages:passages.map(t=>lex.get(t))};
   };
   const opts={scope,knownAt:fmt(cutoff),cues:['这一件事'],speaker,limit:1+rand(12)};
   const got=[];let offset=0;
   do{
     const page=recallByMeaning(trial%2?rows:rows.toReversed(),{...opts,offset},encode);
     assert.equal(page.meaning.answerSupport,'unassessed');
     assert.equal(page.meaning.eligible,selected.length);
     assert.equal(page.meaning.encoded,vectors.size);
     assert.equal(page.meaning.candidates,ordered.length);
     assert.equal(page.meaning.truncated,ordered.length>32);
     assert.equal(page.total,expect.length);
     got.push(...page.matches.map(r=>r.id));
     assert.ok(got.length<=expect.length);
     assert.equal(page.nextOffset,got.length<expect.length?got.length:null);
     offset=page.nextOffset; report.pages++;
   }while(offset!==null);
   assert.deepEqual(got,expect);
   report.issued+=got.length;report.limited+=+(ordered.length>32);report.empty+=+(got.length===0);
   report.notShown+=rows.length-selected.length;report.questions++;
   hash.update(JSON.stringify(got));
 }
}
console.log(JSON.stringify({...report,output:hash.digest('hex')}));
