// Metamorphic comparisons at the public API. All data is fictional.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
const {recall,evidenceReceipt,checkEvidence}=await import(pathToFileURL(resolve(process.argv[2])).href);
const scope='sea',seed=106231;
let state=seed;
function next(n){state=(Math.imul(1664525,state)+1013904223)>>>0;return Math.floor(state*n/4294967296)}
const pick=xs=>xs[next(xs.length)];
const time=i=>new Date(Date.UTC(2033,1,6,1,1,i)).toISOString();
const stats={seed,books:0,rows:0,questions:0,inspected:0,pages:0,moved:0,receipts:0,retracted:0,unrelated:0,unchanged:0,without:0};
const signature=createHash('sha256');
const tones=['灯塔邮局','黄昏的山谷','去看海的约定','无字明信片','画还在吗','照相机','画没有寄。','昨天','海边的🏮','我们当时去过哪里？','23:05','再等等。'];
function book(){
 const rows=[];
 for(let s=0;s<3+next(6);s++){
  let t=s*36000;
  const n=6+next(45);
  for(let j=0;j<n;j++){
   const id='r'+rows.length,prev=rows.at(-1);
   t+=pick([0,5,14,80,180,2400,5,1]);
   rows.push({id,scope,episode:'s'+s,recordedAt:time(t),kind:'speech',
     text:Array.from({length:1+next(5)},()=>pick(tones)).join('，'),speaker:pick(['self','other','self','other','unknown']),
     ...(next(20)===0&&{state:pick(['withdrawn','hidden'])}),
     ...(next(7)===0&&{frame:pick(['recalled','dreamed','mixed','unknown'])}),
     ...(j&&next(8)===0&&{replyTo:prev.id})});
  }
 }
 return rows;
}
function pages(rows,q,limit){
 const all=[];
 let offset=0,first;
 do{
  const r=recall(rows,{...q,limit,offset});
  if(!offset)first=r;
  assert.equal(r.total,first.total);assert.deepEqual(r.inspection,first.inspection);
  assert.deepEqual(r.across,first.across);
  assert.equal(r.offset,all.length);
  all.push(...r.matches);
  assert.ok(all.length<=r.total);
  assert.equal(r.nextOffset,all.length===r.total?null:all.length);
  offset=r.nextOffset;
  stats.pages++;
 }while(offset!==null);
 return {all,n:first.total,inspection:first.inspection};
}
for(let i=0;i<64;i++){
 const data=book(), saved=JSON.stringify(data);
 stats.books++;stats.rows+=data.length;
 const visible=new Set();
 for(const row of data)if(!row.state&&(!row.replyTo||visible.has(row.replyTo)))visible.add(row.id);
 for(let j=0;j<6;j++){
  const base={scope,kind:'speech',mode:j%2?'retell':'revisit',cues:[pick(tones)+pick([' 是今天吗？','还记得吗',' • '+pick(tones)])],
   ...(j===0&&{speaker:'self'}),...(j===1&&{speaker:'other'}),...(j===2&&{favor:'self'}),...(j===3&&{basisFrame:'recalled'}),
   ...(j===4&&{knownAt:data[Math.floor(data.length/2)].recordedAt}),...(j===5&&{checks:['寄','画']})};
  const q={...base,across:true};
  const plain=pages(data,base,59), a=pages(data,q,1+next(27)), b=pages(data,q,100);
  assert.deepEqual(a,b);assert.equal(a.n,plain.n);assert.deepEqual(plain.inspection,a.inspection);
  const seen=new Set();
  for(const [j,result] of a.all.entries()){
   const {usualRank,...row}=result;
   assert.ok(visible.has(row.id));assert.ok(!seen.has(row.id));seen.add(row.id);
   if(base.speaker)assert.equal(row.speaker,base.speaker);
   if(base.knownAt)assert.ok(row.recordedAt<=base.knownAt);
   if(j<2||j>=128)assert.equal(usualRank,j+1);
   assert.deepEqual(plain.all[usualRank-1],row);
   if(usualRank!==j+1)stats.moved++;
   signature.update(JSON.stringify([row.id,usualRank,row.text]));
   stats.inspected++;
  }
  if(!a.n)stats.without++;
  else if(a.all.every((r,i)=>r.usualRank===i+1))stats.unchanged++;
  // A hidden entry cannot act as a background popularity clue.
  const hidden=data.map(r=>r.state?{...r,text:'灯塔邮局。海边的🏮。'.repeat(28)}:r);
  const right=recall(hidden,{...q,limit:8}),left=recall(data,{...q,limit:8});
  assert.deepEqual(right,left);
  if(j===0&&left.matches.length){
   const id=left.matches[0].id;
   const opt={scope};
   const {status,receipt}=await evidenceReceipt(data,opt,[id]);
   assert.equal(status,'ready');stats.receipts++;
   const add=data.concat({id:'added',scope,speaker:'self',text:'后来补写。',kind:'speech',recordedAt:time(999999)});
   assert.equal((await checkEvidence(add,opt,receipt)).status,'matched');stats.unrelated++;
   const remove=data.map(r=>r.id===id?{...r,state:'withdrawn',text:''}:r);
   assert.equal((await checkEvidence(remove,opt,receipt)).status,'unresolved');stats.retracted++;
   assert.ok(!recall(remove,{...q,limit:100}).matches.some(r=>r.id===id));
  }
  stats.questions++;
 }
 assert.equal(JSON.stringify(data),saved);
}
assert.ok(stats.moved>100&&stats.receipts>50&&stats.inspected>1000);
console.log(JSON.stringify({...stats,output:signature.digest('hex')}));
