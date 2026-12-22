// Independent exhaustive comparison of short originals, with a seeded alphabet.
// Check every indicated UTF-16 position by counting code points afresh.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {sharedText}=await import(pathToFileURL(resolve(process.argv[2]||'./index.mjs')));
const byField=process.argv[3]==='fields';
let seed=byField?801977:76203;
function pick(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed*n/2**32);}
const alphabet=[...'没我却记得往北望山海故人甲乙丙丁朝晚春分三九路11.',...'𠮷𠮼𠮶🧭🧶，！？。“”\n Aaéı\u0301。  2２',...'\t'].concat(['①','¶','🇨🇳','🧵','你','沒','没','沒']);
const unit=()=>alphabet[pick(alphabet.length)];
const random=n=>Array.from({length:n},unit).join('');
const letter=c=>!!c&&/[\p{L}\p{N}]/u.test(c);
function list(text,k){
 const p=[...text], offsets=p.map((_,i)=>p.slice(0,i).join('').length).concat(text.length);
 const rows=[];
 for(let a=0;a<p.length;a++){
  if(!letter(p[a]))continue;
  let n=0;
  for(let b=a;b<p.length&&b<a+2*k;b++){
   if(!letter(p[b]))continue;
   if(++n===k){rows.push({key:p.slice(a,b+1).join(''),pos:{start:offsets[a],end:offsets[b+1]},a,b});break;}
  }
 }
 return rows;
}
function witness(x,y,a,b){
 const p=[...x],q=[...y];
 let l=0,r=0;
 while(a.a-l>0&&b.a-l>0&&p[a.a-l-1]===q[b.a-l-1])l++;
 while(a.b+r+1<p.length&&b.b+r+1<q.length&&p[a.b+r+1]===q[b.b+r+1])r++;
 const span=(parts,i)=>({start:parts.slice(0,i.a-l).join('').length,end:parts.slice(0,i.b+r+1).join('').length});
 return {anchor:span(p,a),body:span(q,b)};
}
function oracle(text,windows,y,k){
 const keep=list(y,k).map(m=>({m,found:windows.filter(t=>t.key===m.key)})).filter(x=>x.found.length);
 if(!keep.length)return;
 const {m,found}=keep[0];
 return {anchor:found[0].pos,body:m.pos,copies:found.length,extent:witness(text,y,found[0],m),matches:keep.length,identical:text===y};
}
const results={trials:0,pages:0,checked:0,found:0,repeated:0,more:0,identical:0,sameTime:0,noWindow:0,none:0,hidden:0,late:0};
const time=i=>new Date(Date.UTC(2028,0,1,i)).toISOString(),scope='z';
for(let n=0;n<560;n++){
 const width=[6,7,8,9,10,12,18,24,32,48][n%10];
 const common=n%5===0?'𠮷'.repeat(width+1):n%5===1?'时'.repeat(width-1)+'钟':'十'.repeat(2)+random(width)+random(width);
 const text=n%17===0?'空 𠮶，𠮶':random(pick(6))+common+random(5)+(pick(2)?common:'')+random(pick(10));
 const selected=byField?'🔖'+text.replace(/[\n\t]/gu,' ')+'。':text;
 const a=list(selected,width);
 const id='start', rows=[{id,kind:'judgment',scope,text,speaker:'self',recordedAt:time(3)}];
 const options={};
 if(byField){
   const pos=pick(5),cues=['甲','乙','丙','丁'];
   cues.splice(pos,0,selected);
   rows[0].text='只看这里会漏掉';
   rows[0].cues=cues;
   options.fromCue=pos;
 }
 const truth=[],before=time(pick(3)+4);
 const cases=[text,'🧷'+text+'你',common,common+common,'没'+common+'吗？',random(11),random(width)+common,
  common.normalize('NFKC'),common.replace(/十/u,'二'),common.trim()||'空',common.replace(/ /gu,'　'),
  '𠮼'+common+'🧶','甲'.repeat(width*2),[...common].reverse().join(''),random(8)+common+random(8)];
 for(const [j,v]of cases.entries()){
  const s=v.trim()?v:'空';
  const d=pick(7),removed=pick(9)===0;
  const r={id:'row'+j,kind:['speech','reflection','judgment','event'][pick(4)],scope,text:s,speaker:['self','other','unknown'][pick(3)],recordedAt:time(d),state:removed?'withdrawn':'visible'};
  rows.splice(pick(rows.length+1),0,r);
  if(removed){results.hidden++;continue;}
  if(r.recordedAt>before){results.late++;continue;}
  if(r.kind==='event')continue;
  results.checked++;
  const span=oracle(selected,a,s,width);
  if(span)truth.push({id:r.id,when:d<3?'before':d>3?'after':'sameTime',span,d});
 }
 truth.sort((x,y)=>x.d-y.d||(x.id<y.id?-1:1));
 results.trials++;
 let offset=0;
 do{
  const limit=1+pick(4);
  const got=sharedText(rows,{id,scope,width,limit,offset,knownAt:before,...options});
  if(byField)assert.equal(got.anchor.cues[got.fromCue],selected);
  assert.equal(got.anchor.id,id);assert.equal(got.total,truth.length);assert.equal(got.offset,offset);
  assert.equal(got.nextOffset,truth.length>offset+limit?offset+limit:null);
  assert.equal(got.status,!a.length?'noWindow':!truth.length?'none':offset||got.nextOffset?'partial':'ok');
  if(got.status==='noWindow')results.noWindow++;
  if(got.status==='none')results.none++;
  assert.deepEqual(got.matches.map(m=>({id:m.record.id,when:m.when,span:m.span})),truth.slice(offset,offset+limit).map(({d,...m})=>m));
  for(const name of ['before','sameTime','after'])assert.equal(got.coverage[name],truth.filter(x=>x.when===name).length);
  results.pages++;
  for(const {record,when,span:x}of got.matches){
   const a1=(s,v)=>s.slice(v.start,v.end);
   for(const dir of [x,x.extent])assert.equal(a1(selected,dir.anchor),a1(record.text,dir.body));
   results.found++;results.repeated+=Number(x.copies>1);
   results.more+=Number(x.matches>1);results.identical+=Number(x.identical);
   results.sameTime+=Number(when==='sameTime');
  }
  offset=got.nextOffset;
 }while(offset!==null);
}
console.log(JSON.stringify(results));
