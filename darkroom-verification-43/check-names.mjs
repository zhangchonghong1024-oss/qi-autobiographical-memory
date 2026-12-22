import assert from 'node:assert/strict';
import {resolve}from'node:path';
import {pathToFileURL}from'node:url';
const {weigh,recallStatements}=await import(pathToFileURL(resolve(process.argv[2],'index.mjs')).href);
const scope='synthetic', names=['北山','南山','东岭','西岭','西湖','西郊','东山','东桥'];
const grounds=['周六','周日','周三','周四','周五'];
const m=(id,n,text,speaker='other',o={})=>({id,scope,speaker,kind:'speech',text,recordedAt:new Date(1900000000000+n*1000).toISOString(),...o});
const counts={};
function run(kind,rows,q,good,all=['c','d']) {
 const got=counts[kind]??={}; const opt={scope,cues:[q]};
 const read=[weigh(rows,opt),weigh(rows,{...opt,withStatements:true}),recallStatements(rows,opt)];
 for (const [i,r] of read.entries()){
  const out=got[['brief','checked','lines'][i]]??={n:0,wanted:0,first:0,badFirst:0,other:0,miss:0,only:0,none:0,partial:0,unrelated:0,reference:0};
  out.n++;out.wanted+=good.length;
  const ids=r.matches.filter(t=>all.includes(t.id)).map(t=>t.id);
  const present=ids.filter(x=>good.includes(x));
  if(!ids.length)out.none++;
  if(r.matches.some(x=>!all.includes(x.id)))out.unrelated++;
  if(ids.length)out[good.includes(ids[0])?'first':'badFirst']++;
  if(present.length<good.length)out.miss++;
  if(present.length<ids.length)out.other++;
  if(present.length&&present.length<good.length)out.partial++;
  if(ids.length && ids.length===good.length && present.length===ids.length)out.only++;
  if(r.matches.some(x=>x.reading?.fromQuestion))out.reference++;
  for(const x of r.matches){
   if(x.id==='c')assert.equal(x.text,rows.find(a=>a.id==='c').text);
   if(x.question){assert.equal(x.question.id,x.replyTo);assert.equal(x.question.state,'visible');}
  }
 }
}
for(const test of ['name','middle','day','which','variant','subtype','format','sameTopic']){
 const labels=test==='day'?grounds:names;
 for(const x of labels)for(const y of labels)if(x!==y){
  const word=z=>({name:z+'公园放风筝',middle:'春游去'+z+'看灯会',day:z+'的书店分享会',which:'关于'+z+'门店的开张仪式',variant:z+'音乐课',
    subtype:'去美术馆参加'+z+'展览',format:'社团'+z+'｜换书计划',sameTopic:z+'公园的风筝课'})[test];
  const question=z=>test==='variant'?z+'的音乐课还开吗？':word(z)+'的安排定了吗？';
  const ask=test==='which'?'那个'+x+'门店的开张仪式取消了吗？':test==='middle'?x+'的灯会取消了吗？':test==='variant'?x+'音乐课取消了吗？':word(x)+'取消了吗？';
  const a=m('a',1,question(x)),b=m('b',2,question(y));
  const c=m('c',3,'还没取消。','self',{replyTo:'a'});
  const d=m('d',4,'取消了。','self',{replyTo:'b'});
  run(test,[a,b,c,d],ask,['c']);
  run('otherAlone',[a,b,d],ask,[]);
  run('bothSame',[a,b,c,{...d,text:c.text}],ask,['c']);
  run('bothNamed',[a,b,{...c,text:d.text},d],word(x)+'和'+word(y)+'取消了吗？',['c','d']);
  run('sameReferent',[a,{...b,text:a.text},c,d],ask,['c','d']);
  run('noPointer',[a,b,m('c',3,'取消了。','self')],ask,[]);
  run('ownText',[a,b,{...c,text:word(x)+'还没取消。'},{...d,text:word(y)+'取消了。'}],ask,['c']);
  run('recalledParent',[a,{...b,state:'withdrawn',text:''},c,d],ask,['c']);
 }
}
console.log(JSON.stringify(counts));
