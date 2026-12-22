// Independent synthetic calendar. No file outside the two test folders is needed.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
if (process.permission) assert(!['child','net','fs.write','addon','worker','inspector'].some(t=>process.permission.has(t)));
const { recall, recallByMeaning } = await import(pathToFileURL(resolve(process.argv[2])));
const scope = 'marsh';
const when=i=>new Date(Date.UTC(2032,3,4)+i).toISOString();
const mk=(id,n,text,extra)=>({id,scope,text,recordedAt:when(n),kind:'speech',speaker:'other',...extra});
let seed=8460038;
const next=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
const forms=['嗯',' 嗯','嗯。','嗯\n好','嗯 好','行','🍂','🌗','“行”','修桥','叶  脉','é','e\u0301','OK','ok'];
const count={sets:0,observations:0,matched:0,sameTime:0,excluded:0,empty:0,multiple:0,pages:0,semantic:0,withheld:0};
const vec=()=>Float32Array.of(1,0);
for(let trial=0;trial<960;trial++) {
 const text=forms[next(forms.length)],lo=10+next(8),hi=32+next(12);
 const speaker=trial%3===0?'self':trial%3===1?'other':undefined;
 const take=1+next(7);
 const which=trial%4;
 const lower=which===1||which===3?lo:-1;
 const upper=which===2||which===3?hi:100;
 const fromRecord=which===0?null:which===2?{id:'hi',asBoundary:true}:
  {id:'lo',asBoundary:true,direction:'after',...(which===3&&{beforeId:'hi'})};
 const dateBy=trial%2?'recorded':'occurred';
 const a=next(18),b=26+next(31);
 const rows=[mk('lo',lo,'门刚打开'),mk('hi',hi,'把门锁上了'),
  mk('missing',-1,'停用的来路',{state:'withdrawn'})];
 const visible=[];
 // An unselected bookend is just another dated utterance. It has no occurredAt.
 if(dateBy==='recorded' && speaker!=='self') for(const [id,t,label] of [['lo',lo,'门刚打开'],['hi',hi,'把门锁上了']])
   if(t>lower && t<upper && t>=a && t<=b) visible.push([id,t,label]);
 const cfg={scope,mode:'retell',verbatim:true,cues:[text],speaker,
  clock:dateBy,from:when(a),to:when(b),limit:take,...(fromRecord&&{fromRecord})};
 for(let i=0;i<63;i++){
  const id='v'+String(i).padStart(2,'0'),t=next(58),event=next(t+1);
  const who=next(2)?'self':'other';
  const word=next(3)?text:forms[next(forms.length)];
  const hide=next(9)===0,omit=next(8)===0;
  const entry=mk(id,t,word,{speaker:who,occurredAt:when(event),...(hide&&{state:'hidden'}),...(omit&&{sources:['missing']})});
  rows.push(entry);
  count.observations++;
  const date=dateBy==='recorded'?t:event;
  if (t===lower||t===upper) count.sameTime++;
  if (hide||omit||t<=lower||t>=upper||date<a||date>b||speaker&&speaker!==who) {count.excluded++;continue}
  visible.push([id,t,word]);
 }
 visible.sort(([x,t],[y,s])=>s-t||(x<y?-1:1));
 const want=visible.filter(([,t,word])=>word===text).map(row=>row[0]);
 const seen=[];let offset=0;
 do{
  const page=recall(rows.toReversed(),{...cfg,offset});
  assert.equal(page.total,want.length);
  for(const hit of page.matches){
   assert.equal(hit.text,text);assert.equal(hit.via,'verbatim');seen.push(hit.id);
  }
  count.pages++;
  assert.equal(page.nextOffset,seen.length===want.length?null:seen.length);
  offset=page.nextOffset;
 }while(offset!==null);
 assert.deepEqual(seen,want);
 if(!want.length)count.empty++;
 if(want.length>1)count.multiple++;
 count.matched+=want.length;count.sets++;
 if(!fromRecord)continue;
 // Check the vectorizer input without ever consulting the search result.
 const {verbatim,mode,...rest}=cfg;
 const ask={...rest,cues:['记得\n哪一趟船']};
 const check=({question,passages})=>{
  assert.equal(question,'记得 哪一趟船');
  assert.deepEqual(passages,[...new Set(visible.map(x=>x[2]))]);
  return {question:vec(),passages:passages.map(vec)};
 };
 const result=recallByMeaning(rows,ask,check);
 assert.equal(result.meaning.eligible,visible.length);
 count.semantic++;
 const target=which===2||which===3&&trial%8===3?'hi':'lo';
 const blocked=rows.map(r=>r.id===target?{...r,state:'hidden'}:r);
 assert.throws(()=>recall(blocked,cfg),e=>e.code==='QUERY');
 assert.throws(()=>recallByMeaning(blocked,ask,()=>assert.fail()),e=>e.code==='QUERY');
 count.withheld++;
}
console.log(JSON.stringify(count));
