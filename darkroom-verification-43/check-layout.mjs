// A tiny oracle written against an ordered list of original utterances.
// Inputs are generated BEFORE querying the implementation. No real material.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const { layoutPassage, matchPassage } = await import(pathToFileURL(path.resolve(process.argv[2])));
const scope='museum', date=n=>new Date(Date.UTC(2034,9,1,8,0,n)).toISOString();
const answer=(i,text,t=i)=>({scope,id:'r'+i,speaker:'self',kind:'speech',text,recordedAt:date(t)});
const time={scope,speaker:'self',from:date(0),to:date(13)};
const base=['底片可以印吗？','还没答应。\n信上说再等等。','曙光🔭与👩🏽‍🔬','第3行\n\n中间空一行','第三卷\r\n别剪断','雪e\u0301','「另一页」','这是原句里的\\n和"引号"。'];
let state=1958503;
const rand=n=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296*n)|0;
const out={sequences:0,layouts:0,pieces:0,reused:0,multiLine:0,reversed:0,tied:0,withheld:0,mutated:0,ambiguous:0,shape:0};
for(let pass=0;pass<2048;pass++){
  const records=base.map((t,i)=>answer(i,t,rand(12)));
  const preferred=Array.from({length:1+rand(24)},()=>records[rand(records.length)]);
  const seen=new Map(), links=[],ranges=[];
  let offset=0;
  preferred.forEach((p,i)=>{
    if(i)offset++;
    const start=offset;
    offset+=p.text.length;
    links.push(p.id);
    if(!seen.has(p.id))seen.set(p.id,i+1);
    ranges.push({start,end:offset,source:p.id,first:seen.get(p.id)});
  });
  const text=preferred.map(row=>row.text).join('\n');
  const original=records.map(r=>({...r}));
  for(let i=records.length-1;i>0;i--){const j=rand(i+1); [records[i],records[j]]=[records[j],records[i]];}
  out.sequences++;
  for(const byId of [true,false]){
    const query={...time,text,...byId&&{ids:links}};
    const result=layoutPassage(records,query);
    const {spans,...regular}=result;
    assert.deepEqual(regular,matchPassage(records,query));
    assert.equal(result.status,'unique');
    assert.deepEqual(spans.map(r=>({...r,source:result.ids[r.source-1]})),ranges);
    assert.deepEqual(spans.map(r=>text.slice(r.start,r.end)),preferred.map(r=>r.text));
    assert.equal(spans.map(r=>text.slice(r.start,r.end)).join('\n'),text);
    out.layouts++;out.pieces+=spans.length;out.reused+=preferred.length-seen.size;
    out.multiLine+=preferred.filter(r=>r.text.includes('\n')).length;
    if(result.reversed)out.reversed++; if(result.tied)out.tied++;
    const absent=preferred[rand(preferred.length)].id;
    const hide=original.map(r=>r.id===absent?{...r,state:'withdrawn'}:r);
    assert.deepEqual(layoutPassage(hide,query),{status:'unmatched'});
    out.withheld++;
    const cut=rand(preferred.length);
    const q2=preferred.map((r,i)=>r.text+(i===cut?'🪶':'')).join('\n');
    assert.deepEqual(layoutPassage(records,{...query,text:q2}),{status:'unmatched'});
    out.mutated++;
  }
  const loose=[answer(10,base[0]),answer(11,base[1]),answer(12,base[0]+'\n'+base[1])];
  const arg={...time,text:loose[2].text};
  assert.deepEqual(layoutPassage(loose,arg),{status:'ambiguous'});
  out.ambiguous++;
  for(const parts of [[loose[2]],loose.slice(0,2)]){
    const q={...arg,ids:parts.map(r=>r.id)};
    const w=layoutPassage(loose,q);
    assert.deepEqual(w.spans.map(r=>arg.text.slice(r.start,r.end)),parts.map(r=>r.text));
    out.shape++;
  }
}
console.log(JSON.stringify(out));