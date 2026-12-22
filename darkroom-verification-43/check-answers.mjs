// Transfer and anti-shortcut cases. No names, actions or expressions are read by the library.
import assert from 'node:assert/strict';
import {resolve}from'node:path';
import {pathToFileURL}from'node:url';
const {weigh,recallStatements}=await import(pathToFileURL(resolve(process.argv[2],'index.mjs')).href);
const scope='place';
const utter=(id,text,replyTo,extra={})=>({scope,id:String(id),kind:'speech',text,speaker:id<3?'other':'self',recordedAt:new Date(1893456000000+id*1000).toISOString(),...(replyTo&&{replyTo:String(replyTo)}),...extra});
const rows=[
 ['weekday','周一','周二','！的校友聚餐还办吗？','！校友聚餐延期了吗？','延期了。','没延期。'],
 ['ending','北馆','西馆','电影节的会场在！吗？','电影节的会场在！还要票吗？','要票的。','免票。'],
 ['hour','13:00','13:30','！开始的钢琴合奏练习还在吗？','！开始的钢琴合奏练习改期了没？','改期了。','没改期。'],
 ['branch','江湾','江陵','这回去！书院读书的事还算数吗？','！书院读书的事，还算数吗？','还算数。','不算数了。'],
 ['speech','桃花','杏花','请问艺校的！组今晚还排练吗？','艺校的！组排练暂停了吗？','暂停了。','还在排练。'],
 ['number','5','15','去！号放映厅看老电影的计划还在吗？','去！号放映厅看老电影到底推迟了吗？','推迟了。','不推迟。'],
 ['foreign','Bright','Light','Is the ！ valley hiking tour on?','Was the ！ valley hiking tour postponed?','Postponed.','No postponement.'],
 ['alias','冰泉','红沙河','！露营基地的活动照常吗？','！露营基地的活动下雨会停吗？','会停。','不会停。'],
 ['people','华老师','夏老师','答应给！送家访表了吗？','给！送家访表的事已经答应了吗？','答应了。','没答应。'],
 ['quoted','「无声」','「无灯」','！这场话剧还去吗？','！这场话剧还去吗？','还去。','不去了。'],
 ['times','下午','上午','市图书馆！那场讲座还约得到吗？','市图书馆！场的讲座改签了吗？','改签了。','没有改签。'],
 ['fare','小荷','小何','！的演出门票要多少钱？','！的演出门票要多少钱？','七十元。','一百元。'],
 ['colors','浅紫色','深紫色','！的手工风车做好了吗？','！的手工风车做好了吗？','做好了。','没做好。'],
 ['revision','修订版','典藏版','买到那本！的海洋图谱了吗？','买到那本！的海洋图谱了吗？','买到了。','没买到。'],
 ['noedit','长廊','长桥','！摄影展还要预约吗？','！摄影展还要预约吗？','要预约。','不用了。'],
 ['book','红房间','绿房间','在读《！》这部小说吗？','在读《！》这部小说吗？','在读。','没在读。'],
];
const rec={};
function run(t,kind,h,q,want,see=false) {
 const before=JSON.stringify(h), opts={scope,cues:[q],speaker:'self'};
 const got=[weigh(h,opts),weigh(h,{...opts,withStatements:true}),recallStatements(h,opts)];
 for(let i=0;i<got.length;i++){
  const r=got[i],out=rec[[t,kind,['brief','checked','lines'][i]].join('/') ]??={n:0,wanted:0,found:0,wrong:0,alone:0};
  out.n++; out.wanted+=want.length;
  const ids=r.matches.map(x=>+x.id);
  out.found+=ids.filter(x=>want.includes(x)).length;
  out.wrong+=ids.some(x=>!want.includes(x));out.alone+=ids.length>0&&ids.every(x=>!want.includes(x));
  if(see)assert(!ids.includes(4));
  for(const m of r.matches){assert.equal(m.text,h.find(x=>x.id===m.id).text);if(m.question)assert.equal(m.question.id,m.replyTo);}
 }
 assert.equal(before,JSON.stringify(h));
}
for(const [t,x,y,ask,read,yes,no]of rows){
 for(const [l,r] of [[x,y],[y,x]])for(const [one,two]of[[yes,no],[no,yes]]){
  const q=read.replace('！',l),a=utter(1,ask.replace('！',l)),b=utter(2,ask.replace('！',r));
  const c=utter(3,one,1),d=utter(4,two,2);
  run(t,'both',[a,b,c,d],q,[3]);
  run(t,'opposite',[b,d],q,[]);
  run(t,'own',[a,c],q,[3]);
  run(t,'twice',[a,{...b,text:a.text},c,d],q,[3,4]);
  run(t,'cut',[a,c,{...b,text:'',state:'hidden'},d],q,[3],true);
  run(t,'bare',[a,b,utter(3,one)],q,[]);
  if(t!=='fare')run(t,'weak',[a,b,utter(3,'好。',1),utter(4,'不行。',2)],q,[3]);
  run(t,'generic',[a,b,c,d],ask.replace('！',l+'和'+r),[3,4]);
 }
}
console.log(JSON.stringify(rec));
