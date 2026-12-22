// Independent boundary oracle. All content is fictional and generated here.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {recallByMeaning}=await import(pathToFileURL(resolve(process.argv[2])).href);
let seed=648291;
const next=n=>(((seed=Math.imul(1664525,seed)+1013904223>>>0)>>>7)%n);
const iso=n=>new Date(Date.UTC(2032,3,1,7,0,n)).toISOString();
const scope='theatre';
const places=['东门口','蓝色的帘子','后院的水井','正屋的纸灯','𠀀西湖渡口','Chalk','桦树','Harbor'];
const signs=['改为','取消','不再','没说要换成','changed','如果改到'];
const actions=['保留','挨着','沉默','仍在','还是','原来'];
const hash=s=>[...s].reduce((a,c)=>(a*53+c.codePointAt(0))%187799,2);
const stat={windows:0,pages:0,entries:0,eligible:0,checked:0,marked:0,shared:0,empty:0,atLeft:0,atRight:0};
// Deliberately independent of the production word scanner. No Latin letters
// other than the preselected words below occur in a cue or in a place.
function intersection(cue,text){
 const parts=new Set();
 for(const w of ['Harbor','Chalk'])if(cue.includes(w))parts.add(w);
 const chars=Array.from(cue);
 for(let i=0;i+3<chars.length;i++){
  const part=chars.slice(i,i+4);
  if(part.every(x=>x.codePointAt(0)>0x3400))parts.add(part.join(''));
 }
 let answer;
 for(const s of parts){
  const i=text.indexOf(s);
  if(i>=0&&(!answer||i<answer.start))answer={start:i,end:i+s.length};
 }
 return answer;
}
function score(t){return (hash(t)%113+1)/114}
function ordered(a,b){
 return b.recordedAt.localeCompare(a.recordedAt)||(a.id<b.id?-1:a.id>b.id?1:0);
}
for(let trial=0;trial<512;trial++){
 const rows=[];
 const size=20+next(48);
 const left=next(18),right=left+2+next(15);
 const cue=places[next(8)]+' '+places[next(8)];
 const extra=next(3)===0?['灯']:undefined;
 for(let i=0;i<size;i++){
  const place=places[next(8)],change=next(3)!==0;
  const word=change?signs[next(signs.length)]:actions[next(actions.length)];
  const text='🍂 '+place+' '+word+' '+(next(4)?'灯':'船')+String(next(23));
  const row={scope,id:'p'+i,kind:'speech',text,recordedAt:iso(i>>1),occurredAt:iso(next((i>>1)+1)),speaker:next(7)<4?'other':'self'};
  if(!next(11))row.state='hidden';
  if(!next(13))row.state='withdrawn';
  rows.push(row);
 }
 const speaker=trial%3===0?'self':trial%3===1?'other':undefined;
 const to=iso(next(size)),clock=next(5)?'occurred':'recorded';
 const select=rows.filter(r=>!r.state&&(!speaker||speaker===r.speaker)&&(clock==='recorded'?r.recordedAt:r.occurredAt)<=to);
 const allowed=select.filter(r=>r.recordedAt>iso(left)&&r.recordedAt<iso(right));
 const checked=allowed.filter(r=>!extra||r.text.includes('灯'));
 const sign=t=>signs.some(s=>t.includes(s));
 const marked=checked.filter(r=>sign(r.text));
 const shared=marked.filter(r=>intersection(cue,r.text));
 stat.entries+=rows.length;stat.eligible+=allowed.length;stat.checked+=checked.length;
 stat.marked+=marked.length;stat.shared+=shared.length;
 stat.atLeft+=select.filter(r=>r.recordedAt===iso(left)).length;
 stat.atRight+=select.filter(r=>r.recordedAt===iso(right)).length;
 for(const [m,selected] of [[null,checked],[true,marked],['shared',shared]]){
  stat.windows++;
  const opts={scope,cues:[cue],to,clock,recordedAfter:iso(left),knownAt:new Date(Date.parse(iso(right))-1).toISOString(),limit:1+next(6),
   ...(speaker&&{speaker}),...(extra&&{checks:extra}),...(m&&{changeWords:m})};
  const pool=selected.toSorted(ordered);
  assert(pool.length<=32); // Plain oracle does not implement the two capped channels.
  const distinct=[...new Set(pool.map(r=>r.text))].sort();
  const same=({question,passages})=>{
   assert.equal(question,cue);assert.ok(Object.isFrozen(passages));
   assert.deepEqual(passages.slice().sort(),distinct);
  };
  const vector=()=>Float32Array.of(1,0);
  const first=z=>{same(z);return{question:vector(),passages:z.passages.map(vector)}};
  const again=z=>{same(z);return Float64Array.from(z.passages,score)};
  const seen=new Set(),early=[],late=[];
  for(const r of pool.toSorted((a,b)=>score(b.text)-score(a.text))){
   (seen.has(r.text)?late:early).push(r.id);seen.add(r.text);
  }
  const expected=[...early,...late],got=[];
  if(!expected.length)stat.empty++;
  for(let offset=0;offset!==null;){
   const page=recallByMeaning(rows.toReversed(),{...opts,offset},first,again);
   stat.pages++;
   if(m)assert.deepEqual(page.meaning.changeWords,{scanned:checked.length,matching:pool.length,...(m==='shared'&&{marked:marked.length})});
   if(extra)assert.deepEqual(page.meaning.literal,{scanned:allowed.length,together:checked.length,counts:[checked.length]});
   for(const h of page.matches){
    if(m){
     const p=h.changePosition,v=h.text.slice(p.start,p.end);
     assert.ok(signs.some(s=>s.includes(v))&&h.text.indexOf(v)===p.start);
    }else assert.equal(h.changePosition,undefined);
    if(m==='shared')assert.deepEqual(h.sharedPosition,intersection(cue,h.text));
    else assert.equal(h.sharedPosition,undefined);
    got.push(h.id);
   }
   assert.equal(page.nextOffset,got.length<expected.length?got.length:null);
   offset=page.nextOffset;
  }
  assert.deepEqual(got,expected);
 }
}
console.log(JSON.stringify(stat));
