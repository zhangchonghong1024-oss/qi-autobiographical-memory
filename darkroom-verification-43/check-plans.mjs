import {resolve}from'node:path';
import {pathToFileURL}from'node:url';
import assert from 'node:assert/strict';
const {weigh,recallStatements}=await import(pathToFileURL(resolve(process.argv[2],'index.mjs')).href);
const scope='v';
function m(id,text,n,speaker='other',refs={}) {
 return {scope,id,text,recordedAt:new Date(1900000000000+1000*n).toISOString(),speaker,kind:'speech',...refs};
}
const events=['放风筝','划船','登山','听音乐会','看皮影戏','学做面包','捡贝壳','换书','骑马','修自行车','画油画','练笛子'];
const results={};
function record(k,name,d,possible,wanted) {
 const row=results[k]??={};
 const s=row[name]??={asks:0,want:0,hit:0,first:0,wrongOnly:0,mixed:0,none:0,leaked:0,otherShown:0};
 s.asks++;s.want+=wanted.length>0;
 const shown=d.matches.map(r=>r.id);
 if (!shown.length)s.none++;
 const some=shown.some(id=>wanted.includes(id));
 if (some)s.hit++;
 if (wanted.includes(shown[0]))s.first++;
 const others=shown.filter(x=>possible.includes(x)&&!wanted.includes(x));
 if (others.length) {
  if (some)s.mixed++;
  else s.wrongOnly++;
 }
 if (shown.some(x=>!possible.includes(x)))s.otherShown++;
 if(d.matches.some(r=>r.question&&r.question.id!==r.replyTo))s.leaked++;
}
for(let i=0;i<events.length;i++)for(let j=0;j<events.length;j++){
 if(i===j)continue;
 const one=m('a',events[i]+'的活动定下来了吗？',1);
 const two=m('b',events[j]+'的活动定下来了吗？',2);
 const c=m('c','取消了。',3,'self',{replyTo:'a'});
 const d=m('d','取消了。',4,'self',{replyTo:'b'});
 const weak=m('e','取消了。',5,'self');
 const q=events[i]+'的活动取消了吗？';
 for (const [k,rows,wanted,more={}]of[
   ['yes',[one,two,c],['c']],['different',[one,two,d],[]],['sameWords',[one,two,c,d],['c']],
   ['sameReordered',[d,c,two,one],['c']],['sameNear',[one,two,c,weak],['c']],
   ['noPointer',[one,two,weak],[]],['quotes',[one,two,{...weak,quotes:['a','b']}],[]],
   ['unknown',[{...one,speaker:'unknown'},two,c],[]],['sameSpeaker',[{...one,speaker:'self'},two,c],[]],
   ['simultaneous',[{...one,recordedAt:c.recordedAt},two,c],[]],
   ['twoQs',[{...one,text:one.text+'买好票了吗？'},two,c],[]],
   ['hidden',[{...one,state:'hidden'},two,c,d],[]],
   ['replaced',[one,two,c,m('f','行程有改动。',6,'other',{revises:'a'})],[]],
   ['oldSlice',[one,two,c,d],['c'],{knownAt:c.recordedAt}],
   ['range',[one,two,c],[],{from:two.recordedAt,clock:'recorded'}],
   ['standalone',[one,two,m('c',events[i]+'的活动取消了。',3,'self')],['c']],
   ['statedReply',[one,two,m('c',events[i]+'的活动取消了。',3,'self',{replyTo:'a'})],['c']]
 ]){
  const opt={scope,cues:[q],...more};
  const readings={brief:weigh(rows,opt),checked:weigh(rows,{...opt,withStatements:true}),lines:recallStatements(rows,opt)};
  for(const [n,x] of Object.entries(readings)) {
   record(k,n,x,['c','d','e'],wanted);
   if(n!=='lines')assert.equal(x.weighing.answerSupport,'unassessed');
   if(k==='hidden')assert(!x.matches.some(r=>r.id==='c'||r.question?.id==='a'));
  }
 }
}
console.log(JSON.stringify(results));
