// Independent enumeration over grapheme and marker boundaries.
// Only synthetic strings are used. Pass the distribution or the module directory.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const {selectExcerpt}=await import(pathToFileURL(path.join(path.resolve(process.argv[2]),'index.mjs')));
const marks=['[图片一张]','[动画表情42]','[文件名📎]','[语音]'];
const alphabet=['木','木叶','叶','叶影','乙','乙','发','还','AB','abc','……','👩🏽‍🔬','🎋','🏳️‍🌈','🇨🇳','🌸','e\u0301','好\u302A','\r\n','。','\u0302',' ','\n','一','乙乙','"','乙木叶','\u200D','\u200d🧑','1️⃣',...marks];
const seg=new Intl.Segmenter('zh',{granularity:'grapheme'});
const lite=s=>s.replace(/[A-Z]/g,x=>x.toLowerCase());
let state=482394,n=0,compared=0,full=0,miss=0,more=0,maximal=0,empty=0,cut=0;
const int=k=>((state=(Math.imul(state,1664525)+1013904223)>>>0)*k/4294967296)|0;
const pick=a=>a[int(a.length)];
const offset=text=>{
  const indices=[...seg.segment(text)].map(x=>x.index).concat(text.length);
  return indices.filter(i=>!marks.some(w=>{
    const at=text.lastIndexOf(w,i-1);
    return at>=0&&at<i&&at+w.length>i;
  }));
};
for(let i=0;i<6400;i++){
 const text=Array.from({length:1+int(16)},()=>pick(alphabet)).join('');
 const units=offset(text);
 // Words can overlap and be substrings of an otherwise indivisible span.
 const cues=[...new Set(Array.from({length:int(6)},()=>lite(pick(['👩','木','木叶','叶影','乙木','木叶影','🍂','ab','b','AB','e','好','乙乙','图片','语音','乙','🇨','aBC','🧑']))))];
 const fragments=['木','叶','a','ab','乙乙','🧑','好'];
 const lower=lite(text);
 for(const limit of new Set([4,6,8,16,19,48,Math.max(4,text.length-1),Math.max(4,text.length)])){
  n++;
  const v=selectExcerpt(text,{cues,fragments,limit});
  assert.ok(units.includes(v.start)&&units.includes(v.end)&&v.start<=v.end);
  assert.ok(v.text.isWellFormed()&&v.text===text.slice(v.start,v.end));
  assert.equal(v.before,v.start!==0);
  assert.equal(v.after,v.end!==text.length);
  assert.ok(v.text.length+Number(v.before)+Number(v.after)<=limit);
  const count=(start,end,words=cues)=>words.reduce((sum,w)=>sum+Number(lower.slice(start,end).includes(w)),0);
  let best=0,secondary=0,legal=false;
  const all=[...new Set([...cues,...fragments])];
  for (let a=0;a<units.length-1;a++)for(let b=a+1;b<units.length;b++){
   const left=units[a],right=units[b];
   if(right-left+Number(!!left)+Number(right<text.length)>limit)continue;
   compared++;legal=true;
   const k=count(left,right),j=count(left,right,all);
   if(k>best||(k===best&&j>secondary)){best=k;secondary=j}
  }
  if(text.length<=limit){assert.equal(v.text,text);full++;}
  if(!v.text){empty++;assert.equal(legal,false);}
  if(v.before||v.after)cut++;
  const winning=count(v.start,v.end);
  assert.equal(winning,best);
  if(best>0){assert.equal(count(v.start,v.end,all),secondary);maximal++}
  if(!best&&cues.some(w=>lower.includes(w)))miss++;
  // Outside occurrences can overlap an edge even when an earlier copy of the word fits.
  const outside=(winning?cues:all).some(w=>{
   for(let p=0;p+w.length<=lower.length;p++)if(lower.startsWith(w,p)&&(p<v.start||p+w.length>v.end))return true;
   return false;
  });
  assert.equal(v.more,outside,JSON.stringify({text,cues,units,limit,v}));if(v.more)more++;
 }
}
console.log(JSON.stringify({n,compared,maximal,full,cut,empty,tooWide:miss,more}));