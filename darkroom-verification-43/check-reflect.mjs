// All names and events are generated. No host, transcript, or model required.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { reflect } = await import(pathToFileURL(resolve(process.argv[2])));
const scope='canal';
let state=49153;
const rand=n=>((state=(Math.imul(1664525,state)+1013904223)>>>0)>>>3)%n;
const t=hour=>new Date(Date.UTC(2027,1,2,hour)).toISOString();
const stats={stories:0,queries:0,choices:0,links:0,overlaps:0,sameWords:0,samples:0,ties:0,omitted:0,cutoffs:0,blocked:0,editions:0,secondLooks:0};
function scrambled(xs) {
 const r=[...xs];
 for(let i=r.length-1;i>0;i--){const k=rand(i+1);[r[i],r[k]]=[r[k],r[i]]}
 return r;
}
const speakers=['self','other','unknown','system'];
const timeOrder=(a,b)=>Date.parse(a.recordedAt)-Date.parse(b.recordedAt)|| (a.id===b.id?0:a.id<b.id?-1:1);
for(let trial=0;trial<2048;trial++){
 const items=[],ancestors=new Map(),keys=['雾','平潮','修桥','开船','立夏','潮声','码头','浪花'];
 const what=keys[rand(keys.length)], second='水位', words=(trial%3===0?[what,second]:[what]);
 const append=(hour,speaker,text,extra={})=>{
   const row={id:'n'+items.length,scope,kind:'speech',recordedAt:t(hour),speaker,text,...extra};
   const basis=[row.replyTo,row.revises,...(row.quotes??[]),...(row.sources??[])].filter(Boolean);
   const lineage=new Set([row.id]);
   for(const p of basis)for(const id of ancestors.get(p))lineage.add(id);
   ancestors.set(row.id,lineage);
   items.push(row);
   return row.id;
 };
 const phrase=what+'和'+second;
 const prior=append(0,'self',trial%2===0?'无关紧要的事':phrase);
 const origin=append(24,'self','我不去灯塔了。');
 append(24,'other',phrase+'？');
 const prompt=append(48,'other','难道是因为'+phrase+'？');
 const response=append(72,'self','讲得通，但当时没有记下理由。',{replyTo:prompt});
 const old=append(73,'self','先放在心上',{kind:'judgment',review:'tentative',sources:[response],cues:[phrase]});
 const revised=append(96,'self','再看看',{kind:'judgment',revises:old,cues:[what,second]});
 const current=append(120,'self','还得问一声',{kind:'judgment',revises:revised});
 const later=append(144,'other','现在说的是'+phrase,{occurredAt:t(1)});
 const fixed=[prior,origin,prompt,response,later];
 for(let i=0,n=rand(35)+10;i<n;i++){
   const eventHour=rand(14)*12;
   const value=[what,phrase,phrase+'？','不是'+phrase,'海水泛红','为何'][rand(6)];
   const pick=fixed.filter(k=>Date.parse(items[+k.slice(1)].recordedAt)<=Date.parse(t(eventHour)));
   const more={};
   if(pick.length>=2&&rand(3)===0)more.quotes=scrambled(pick).slice(0,2);
   else if(pick.length&&rand(2))more.replyTo=pick[rand(pick.length)];
   append(eventHour,speakers[rand(4)],value,more);
 }
 function run(ids,cut,checkWords=words){
   const q={scope,ids,checks:checkWords,...(cut!=null&&{knownAt:t(cut)})};
   const ordered=items.filter(x=>cut==null||Date.parse(x.recordedAt)<=Date.parse(t(cut))).sort(timeOrder);
   const row=id=>ordered.find(x=>x.id===id);
   const a=Date.parse(row(ids[0]).recordedAt),b=Math.max(...ids.map(x=>Date.parse(row(x).recordedAt)));
   const when=x=>{
    const at=Date.parse(x.recordedAt);
    if(at===a)return 'sameTime';
    if(at>b)return 'beyond';
    return at<a?'before':'later';
   };
   const test=s=>checkWords.every(w=>s.includes(w));
   const wanted=new Set(ids), expected=[];
   const editions=[old,revised,current].filter(x=>row(x));
   for(const id of ids)if(editions.includes(id)){
     wanted.add(editions[0]);wanted.add(editions.at(-1));stats.editions++;
   }
   for(const band of ['before','sameTime','later','beyond'])for(const who of speakers){
    const all=ordered.filter(x=>x.speaker===who&&when(x)===band&&[x.text,...(x.cues??[])].some(test)).map(x=>x.id);
    if(!all.length)continue;
    const other=all.filter(x=>!ids.includes(x));
    const extra=[...new Set(other.filter((_,i)=>i===0||i===other.length-1))];
    for(const x of extra)wanted.add(x);
    stats.samples+=extra.length;stats.omitted+=other.length-extra.length;
    expected.push({when:band,speaker:who,count:all.length,chosen:all.length-other.length,extra});
   }
   const exact=ordered.filter(x=>wanted.has(x.id));
   const first=reflect(scrambled(items),q);
   assert.deepEqual(first,reflect(scrambled(items),q));
   assert.equal(first.status,'ok');
   assert.equal(first.point,row(ids[0]).recordedAt);
   assert.equal(Date.parse(first.end),b);
   assert.deepEqual(first.coverage,expected);
   assert.deepEqual(first.entries.map(x=>x.record.id),exact.map(x=>x.id));
   for(const [i,v]of first.entries.entries()){
    const r=exact[i],origins=ancestors.get(r.id);
    const positions=cond=>exact.map((o,j)=>i!==j&&cond(o)?j:-1).filter(j=>j>=0);
    assert.equal(v.record.text,r.text);
    assert.equal(v.selected,ids.indexOf(r.id));
    assert.equal(v.when,when(r));
    assert.equal(v.record.current,!ordered.some(o=>o.revises===r.id));
    assert.deepEqual(v.shares,positions(o=>[...ancestors.get(o.id)].some(id=>origins.has(id))));
    assert.deepEqual(v.repeats,positions(o=>o.text===r.text));
    assert.deepEqual(v.buildsOn,positions(o=>origins.has(o.id)));
    const cues=(r.cues??[]).flatMap((word,i)=>test(word)?[i]:[]);
    assert.deepEqual(v.hit,!test(r.text)&&!cues.length?null:{text:test(r.text),cues});
    if(v.when==='sameTime'&&r.id!==ids[0])stats.ties++;
    stats.links+=v.buildsOn.length;stats.overlaps+=v.shares.length;stats.sameWords+=v.repeats.length;
   }
   stats.queries++;stats.choices+=ids.length;
   if(cut!=null)stats.cutoffs++;
   return first;
 }
 const ids=[origin,prompt,response];
 const one=run(ids);
 run(ids,72);
 run([old,prompt],96);
 const again=one.entries.find(x=>x.when==='beyond'&&x.hit);
 assert.ok(again);run([origin,again.record.id,revised]);stats.secondLooks++;
 const k=rand(2)?prompt:response;
 const refused=items.map(row=>row.id===k?{...row,state:'withdrawn'}:row);
 for(const selection of [[origin,response],[current],[revised,origin]]){
   assert.deepEqual(reflect(refused,{scope,ids:selection,checks:words}),{status:'unresolved'});stats.blocked++;
 }
 assert.deepEqual(reflect(items,{scope,ids,knownAt:t(24)}),{status:'unresolved'});stats.blocked++;
 stats.stories++;
}
console.log(JSON.stringify(stats));
