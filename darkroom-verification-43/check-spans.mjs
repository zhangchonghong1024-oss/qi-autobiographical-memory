// Exhaustively enumerate candidate spans on short generated strings.
// No calls to the segmenter, term finder, subset solver or display code.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const {recall}=await import(pathToFileURL(resolve(process.argv[2])).href);
let seed=470192;
const pick=n=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)>>>9)%n;
const report={seed,books:0,queries:0,found:0,miss:0,split:0,multi:0};
function paths(raw,cues,idx=0,used=0){
 if(idx===cues.length)return true;
 const cue=cues[idx];
 for(let i=0;i+cue.length<=raw.length;i++){
  if(!raw.startsWith(cue,i))continue;
  const mask=((1<<cue.length)-1)<<i;
  if(!(used&mask)&&paths(raw,cues,idx+1,used|mask))return true;
 }
 return false;
}
const domain=['甲','乙','丙','舟','🌙'];
for(let i=0;i<1408;i++){
 const terms=domain.slice(0,2+pick(4));
 const make=n=>Array.from({length:n},()=>terms[pick(terms.length)]).join('');
 const seg=Array.from({length:1+pick(4)},()=>make(4+pick(10)));
 const letter=seg.map(x=>x+'。').join('');
 const parts=Array.from({length:4},()=>{
  const cues=new Set(),len=2+pick(3);
  while(cues.size<len)cues.add(make(2+pick(2)));
  return {cues:[...cues]};
 });
 const matches=parts.map(p=>seg.map(s=>paths(s,p.cues)));
 const expected=matches.map(a=>a.indexOf(true));
 const page=recall([{scope:'test',id:'e',kind:'speech',speaker:'self',recordedAt:'2030-01-01T00:00:00Z',text:letter}],
  {scope:'test',mode:'compare',parts,sameSentence:true});
 assert.equal(page.matches.length,+expected.some(n=>n>=0));
 report.books++;
 for(let j=0;j<4;j++){
   report.queries++;
   const n=expected[j],hit=page.matches[0]?.hits.find(h=>h.part===j+1),part=page.parts[j];
   assert.equal(part.total,+(n>=0));
   const split=n<0&&parts[j].cues.every(c=>letter.includes(c));
   assert.equal(part.alignment.bodyOnly,+split);
   report.split+=+split;
   if(n===-1){report.miss++;assert.ok(!hit);continue}
   report.found++;
   const also=matches.flatMap((m,k)=>k!==j&&m[n]?[k+1]:[]);
   assert.deepEqual(hit.sentence.also,also);report.multi+=+!!also.length;
   const offset=seg.slice(0,n).reduce((a,v)=>a+v.length+1,0);
   assert.equal(hit.sentence.start,offset);assert.equal(hit.sentence.end,offset+seg[n].length+1);
   const taken=new Set();
   assert.deepEqual(hit.locations.map(({start,end})=>{
    assert.ok(start>=offset&&end<hit.sentence.end);
    for(let c=start;c<end;c++){assert.ok(!taken.has(c));taken.add(c)}
    return letter.slice(start,end);
   }),parts[j].cues);
 }
}
console.log(JSON.stringify(report));