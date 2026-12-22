// Word retention is weaker than keeping an entire qualified sentence.
// Passage orientation and positions are varied. The selector never receives a label.
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {selectExcerpt}=await import(pathToFileURL(path.join(path.resolve(process.argv[2]),'index.mjs')));
const cases=[
 ['明信片','明信片准备送给姐姐。','我还没有答应把明信片送给姐姐。'],
 ['小提琴','小提琴周六能取回来。','小提琴并没说好周六就能取回来。'],
 ['青瓷杯','先把青瓷杯放进纸箱。','我撤回刚才的建议，别装青瓷杯。'],
 ['白沙湾','下个月同去白沙湾。','如果有空，或许可以去白沙湾。'],
 ['音乐厅','已经约好在音乐厅见面。','谁说约好在音乐厅见面了？'],
 ['木栈道','从木栈道可以回家。','木栈道今天封闭了，别走那里。'],
 ['石榴树','我还想再栽一棵石榴树。','我只是转述她的话，石榴树归她管。'],
 ['旧灯塔','旧灯塔那张票是我买的。','旧灯塔的票后来是她买的。'],
 ['Signal','Signal was accepted.','The SIGNAL was not accepted.'],
 ['蓝皮书','蓝皮书是上周寄出的。','蓝皮书寄出了吗？还没有。']
];
const separators=['黑板上还留着一句旧诗。','起风。','天色有些暗了，车灯一盏一盏亮起来。','☕️🌱与窗外的雨丝。','春天开始了。\r\n','[图片一张]灯熄了。','🎏落在水面上。','白'];
const lower=s=>s.toLowerCase(), results={};
const mid=(text,cue,limit)=>{
 const left=Math.max(0,Math.min(Math.floor(lower(text).indexOf(lower(cue))-(limit-2-cue.length)/2),text.length-limit+1));
 const end=left+limit-Number(left>0);
 return [left, Math.min(text.length,end-Number(end<text.length))];
};
for (const limit of [48,120,220]){
 const report=results[limit]={};
 for(const [cue,prior,sentence] of cases)for(const unit of separators)for(const pad of [0,1,3,9,31]){
  const fill=n=>unit.repeat(Math.ceil((n+pad)/unit.length));
  const head=fill(271),tail=fill(409);
  for (const [kind,left,right] of [
    ['early','',tail],['middle',head,tail],['late',head,''],
    ['againAtEnd',prior+head,''],['againInMiddle',prior+head,tail],
    ['laterWithoutCue',prior+head,''],
  ]){
   const aim=kind==='laterWithoutCue'?sentence.replace(new RegExp(cue,'i'),'那件事'):sentence;
   const text=left+aim+right;
   const other=kind.startsWith('again')||kind==='laterWithoutCue';
   const answer=selectExcerpt(text,{cues:[cue],limit});
   const policy={prefix:[0,limit-1],first:mid(text,cue,limit),selected:[answer.start,answer.end]};
   const out=report[kind]??={n:0,prefix:0,first:0,selected:0,word:0,other:0};
   out.n++;
   for(const [k,[start,end]] of Object.entries(policy)){
    assert.ok(end-start+Number(!!start)+Number(end<text.length)<=limit);
    if(start<=left.length&&end>=left.length+aim.length)out[k]++;
   }
   assert.equal(answer.text,text.slice(answer.start,answer.end));
   if(lower(answer.text).includes(lower(cue)))out.word++;
   if(answer.more)out.other++;
   if(!other)assert.ok(!answer.more);
  }
 }
}
console.log(JSON.stringify(results));