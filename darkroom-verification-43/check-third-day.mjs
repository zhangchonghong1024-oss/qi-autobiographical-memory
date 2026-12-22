// A later explanation, an additional reader, a change of mind, a retraction.
// Labels in this file describe the synthetic construction only, not endorsed answers.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {reflect,sharedText}=await import(pathToFileURL(resolve(process.argv[2]||'./index.mjs')));
const summary={stories:0,lookups:0,initial:0,cameLater:0,proposedByOther:0,wholeCopies:0,thirdDay:0,
 originalGone:0,changedSpeaker:0,sameTime:0,formChanged:0,neverOriginal:0,repetitions:0,
 matchesAfterRepeated:0,visibleDespiteNoOriginal:0,versions:0,oldOnly:0};
const scope='brook',iso=n=>new Date(Date.UTC(2032,0,n)).toISOString();
for(const place of ['桥边','车站','展厅','阁楼','旧院','小店','山脚','渡口'])
for(const thing of ['雾灯','路牌','橱窗','栏杆','街灯','围板','渔网','钟声'])
for(const tail of ['只能隔着窗看','已经拆掉了吧','上周才换新的','要等明天再修','影响队伍集合','和计划有冲突']){
 const phrase=place+'的'+thing+tail;
 const row=(id,d,speaker,text,extra)=>({id,kind:'speech',scope,recordedAt:iso(d),speaker,text,...extra});
 const start=row('start',1,'self','那次我决定暂时不走这条路。',{kind:'judgment'});
 const offer=row('offer',2,'other','是不是因为'+phrase+'？');
 const later=row('now',3,'self','我没说过是因为'+phrase+'。我的想法也许已经变了。',{kind:'reflection'});
 const note=row('record',4,'self','我仍在想，不知道当时的原因。',{kind:'judgment',revises:'start',cues:[phrase],review:'tentative'});
 const expired=row('past',1,'other',phrase,{state:'withdrawn'});
 const attach=row('attached',2,'self','据说'+phrase,{replyTo:'past'});
 const pages=[note,later,expired,start,attach,offer];
 const check=(data,opts)=>{
   const x=sharedText(data,{scope,id:'now',width:8,...opts});summary.lookups++;return x;
 };
 const selected=reflect(pages,{scope,ids:['start','now'],checks:[phrase]});
 assert.equal(selected.entries.find(x=>x.record.id==='start').hit,null);
 assert.equal(selected.entries[0].record.current,false);
 assert.equal(selected.entries.find(x=>x.record.id==='offer').when,'later');
 assert.deepEqual(selected.entries.find(x=>x.record.id==='now').repeats,[]);
 assert.equal(selected.entries.find(x=>x.record.id==='record').hit.text,false);
 summary.stories++;summary.initial++;summary.cameLater++;
 const first=check(pages);
 assert.deepEqual(first.matches.map(x=>x.record.id),['offer']);
 assert.equal(first.matches[0].record.speaker,'other');
 assert.equal(first.matches[0].when,'before');
 assert.equal(first.matches[0].span.identical,false);
 assert.ok(!first.anchor.sources.length&&!first.matches[0].record.sources.length);
 summary.proposedByOther++;summary.wholeCopies+=Number(first.matches[0].span.identical);
 assert.equal(check(pages,{id:'start',knownAt:iso(1)}).total,0);
 assert.deepEqual(check(pages,{knownAt:iso(2)}),{status:'unresolved'});
 assert.deepEqual(check(pages,{knownAt:iso(3)}).matches,first.matches);
 summary.thirdDay++;
 const replace=x=>[...pages.slice(0,-1),{...offer,...x}];
 assert.equal(check(replace({state:'hidden'})).total,0);summary.originalGone++;
 assert.equal(check(replace({speaker:'self'})).matches[0].record.speaker,'self');summary.changedSpeaker++;
 assert.equal(check(replace({recordedAt:iso(3)})).coverage.sameTime,1);summary.sameTime++;
 assert.equal(check(replace({text:[...phrase].join(' ')})).total,0);summary.formChanged++;
 const echoes=Array.from({length:10},(_,n)=>row('copy'+n,n+5,'self','又想起那句「'+phrase+'」'));
 const another=check([...pages,...echoes],{limit:1});
 assert.deepEqual(another.matches,first.matches);
 assert.equal(another.coverage.after,10);
 assert.equal(another.total,11);
 summary.repetitions+=10;summary.matchesAfterRepeated+=another.total;
 const only=check([...pages.slice(0,-1),...echoes]);
 assert.equal(only.coverage.before,0);
 assert.equal(only.total,10);
 summary.neverOriginal++;summary.visibleDespiteNoOriginal+=Number(only.total>0);
 const versions=check([...pages,{...note,id:'new',text:'可能是'+phrase,revises:'record',recordedAt:iso(9)}]);
 assert.deepEqual(versions.matches.map(r=>r.record.id),['offer','new']);
 assert.equal(versions.matches[1].when,'after');summary.versions++;
 const previous=check(pages,{id:'start',knownAt:iso(1)});
 assert.equal(previous.anchor.current,true);summary.oldOnly++;
}
console.log(JSON.stringify(summary));
