// A stress test of finding original utterances in four known situations.
// It does not test who is right, why they changed, or what anyone believes.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {recall}=await import(pathToFileURL(resolve(process.argv[2])).href);
const trials=['ordinary','narrow'];
let seed=734129;
const pick=n=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)>>>9)%n;
function shuffle(rows){
 for(let i=rows.length-1;i>0;i--){const j=pick(i+1);[rows[i],rows[j]]=[rows[j],rows[i]]}
 return rows;
}
const scope='synthetic';
const terms=[
 ['去海边','白天','夜里','有太阳时','天黑后','散步','去花店'],
 ['看展览','周末','工作日','星期六','星期一','看球','看电影'],
 ['练琴','独处','有人在','只剩我时','别人坐在旁边','临帖','学画'],
 ['读长信','睡前','午休','快入睡时','中午休息时','听广播','写日记'],
 ['选车票','直达','换乘','一路不转车','中途转一次','查路线','找旅舍'],
 ['去书店','晴天','雨天','放晴时','打着伞时','买早点','去车站']
];
const shape=[[true,true,false,false],[true,false,true,false],[false,true,true,false],[true,true,true,true]];
const omitted=[[],[1,2],[0],[3]];
const at=(i,n)=>new Date(Date.UTC(2032,3,1+(i>>1)*10,0,0,n)).toISOString();
const stats={seed};
const add=(group,amount=1)=>stats[group]=(stats[group]||0)+amount;
const target=(topic,c,kind,yes,d)=>{
 const [subject,x,y,x1,y1,,place]=topic;
 const cond=c?y:x, polarity=yes?'想':'不想';
 if(kind==='omittedSubject')return cond+'我比较有空。'+(yes?'想':'不想')+subject+'。';
 if(kind==='restated')return (c?y1:x1)+'，我'+polarity+subject+'。';
 if(kind==='together')return '至于'+subject+'，'+cond+'我'+polarity+'去，'+(c?x:y)+'我还没决定。';
 if(kind==='citation')return cond+'我'+polarity+subject+'。';
 switch(d%4){
 case 0:return cond+'我'+polarity+subject+'。';
 case 1:return '我'+polarity+'在'+cond+subject+'。这周还要整理票根。';
 case 2:return '我想再说一句。'+subject+'的话，'+cond+'我'+polarity+'去。';
 default:return '比起'+place+'，'+cond+'我'+polarity+subject+'。';
 }
};
function one(t,actor,pattern,holes,noise,kind){
 const topic=terms[t], [subject,x,y,,,hobby,place]=topic;
 const rows=[], answers=[], parts=[];
 const people=['self','other'], speaker=people[actor];
 const unique=new Set();
 const id=()=>{let s;do{s='s'+pick(9000000)}while(unique.has(s));unique.add(s);return s};
 for(let i=0;i<4;i++){
  const c=i%2, cond=c?y:x, a=shape[pattern][i];
  function put(text,pos,other={}){
   const key=id();
   rows.push({scope,id:key,recordedAt:at(i,pos+120*c),kind:'speech',speaker,text,...other});
   return key;
  }
  parts.push({kind:'speech',speaker,cues:[subject,cond],from:at(i,0),to:at(i,240),clock:'recorded'});
  const missing=omitted[holes].includes(i);
  const body=target(topic,c,kind,a,pick(12));
  answers.push(missing?null:put(body,10+pick(45)));
  put(target(topic,c,'plain',!a,1),71,{speaker:people[1-actor]});
  put(cond+'我还要'+hobby+'。',72);
  put('今天先聊聊'+subject+'的交通。',73);
  for(let j=0;j<[0,2,13][noise];j++){
   const a=cond+['的照片我洗好了','要先去买菜','我约了朋友'+place,'要记得带伞','的那张留着吧'][pick(5)];
   const b=['妹妹问我怎么'+subject,subject+'的车票放在这儿','书名叫「'+subject+'」','我在地图上查了'+subject+'的路'][pick(4)];
   const sep=['。','；','\n','！'][pick(4)];
   put(pick(2)?a+sep+b+'。':b+sep+a+'。',1+pick(110));
  }
  if(kind==='citation'){
   const k=put('你说过「'+target(topic,c,'plain',!a,0)+'」吗？',112,{speaker:people[1-actor]});
   for(let j=0;j<9;j++)put('你刚才写的是「'+target(topic,c,'plain',!a,0)+'」吗？',114+j/10,{replyTo:k});
  }
 }
 shuffle(rows);
 for(const test of trials){
  const page=recall(rows,{scope,mode:'compare',parts,limit:8,...(test==='narrow'&&{sameSentence:true})});
  const ranked=parts.map(()=>[]);
  let next=page;
  while(next){
   for(const m of next.matches){
    for(const hit of m.hits)ranked[hit.part-1][hit.rank-1]=m.id;
   }
   next=next.nextOffset===null?null:recall(rows,{scope,mode:'compare',parts,limit:8,offset:next.nextOffset,
    ...(test==='narrow'&&{sameSentence:true})});
  }
  const name=kind+'_'+test+'_';
  add(name+'books');let all=true;
  for(let i=0;i<4;i++){
   const a=answers[i], list=ranked[i];
   assert.equal(page.parts[i].considered,list.length);
   const extra=page.parts[i].alignment;
   if(extra) {
    const label=a?'present':'missing';
    for(const f of ['multiple','questionMarks','copies','bodyOnly'])
     if(extra[f]) add(name+label+'_'+f);
   }
   assert.ok(list.every(k=>typeof k==='string'));
   if(!a){add(name+'missing');if(list.length){add(name+'exposed');all=false}continue}
   add(name+'present');
   if(list[0]===a)add(name+'first');else all=false;
   if(list.includes(a))add(name+'eight');
  }
  if(all)add(name+'cleanFirst');
 }
}
for(let t=0;t<6;t++)for(let a=0;a<2;a++)for(let p=0;p<4;p++)for(let holes=0;holes<4;holes++)
 for(let noise=0;noise<3;noise++)one(t,a,p,holes,noise,'plain');
for(const k of ['omittedSubject','restated','together','citation'])
 for(let t=0;t<6;t++)for(let a=0;a<2;a++)for(let p=0;p<4;p++)one(t,a,p,1,0,k);
console.log(JSON.stringify(stats));