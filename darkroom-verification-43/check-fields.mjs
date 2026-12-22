// Enumerate complete decompositions of small fields independently.
// Only the direct partners of the exact anchor id may be returned.
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { locatePassages } = await import(pathToFileURL(process.argv[2]));
const scope='atlas';
const stamp=n=>new Date(Date.UTC(2040,0,1)+n).toISOString();
const options={scope,id:'r1',sameField:true};
const summary={cases:0,reads:0,missedAnchor:0,fields:0,exact:0,ambiguous:0,none:0,anchors:0,
  unique:0,positions:0,shared:0,duplicates:0,tied:0,indirect:0};
const allText=['甲','乙','甲','甲\n乙','丙','乙\n甲','黄昏','潮声'];
function splitAll(active,p) {
  const results=[];
  function walk(left,seq) {
    if (!left.length) {
      if(!seq.length || p.lastAt&&p.lastAt!==seq.at(-1).recordedAt || p.ids&&seq.length!==p.ids.length)return;
      results.push(seq);
      return;
    }
    for(const x of active) {
      if(x.speaker!==p.speaker||x.recordedAt<p.from||x.recordedAt>p.to)continue;
      if(!seq.length&&p.firstAt&&x.recordedAt!==p.firstAt||p.ids&&p.ids[seq.length]!==x.id)continue;
      if (left===x.text)walk('',seq.concat(x));
      else if(left.startsWith(x.text+'\n'))walk(left.slice(x.text.length+1),seq.concat(x));
    }
  }
  walk(p.text,[]);
  return results;
}
const positions=(seq,id)=>seq.flatMap((p,i)=>p.id===id?[i+1]:[]);
function expected(rows,fields,key) {
  const active=rows.filter(x=>x.state==='visible');
  const center=active.find(x=>x.id===key);
  if(!center){summary.missedAnchor++;return null;}
  const matches=[],sources=new Map(),loose=new Set();
  for(const p of fields){
    const cases=splitAll(active,p);
    if(cases.length===0){summary.none++;continue;}
    if(cases.length>1){summary.ambiguous++;continue;}
    summary.exact++;
    const path=cases[0];
    const at=positions(path,key);
    if(!at.length){for(const x of path)loose.add(x.id);continue;}
    matches.push({id:p.id,at});
    summary.anchors++;
    for(const source of active){
      if(source.id===key)continue;
      const indexes=positions(path,source.id);
      if(!indexes.length)continue;
      if(!sources.has(source))sources.set(source,[]);
      sources.get(source).push({id:p.id,at:indexes});
      summary.positions+=indexes.length;
      summary.duplicates+=indexes.length-1;
    }
  }
  const t=x=>Date.parse(x.recordedAt)-Date.parse(center.recordedAt);
  const ordered=Array.from(sources.keys()).sort((a,b)=>Math.abs(t(a))-Math.abs(t(b))||t(a)-t(b)||Number(a.id.slice(1))-Number(b.id.slice(1)));
  const others=ordered.map(row=>{
    const fields=sources.get(row).sort((x,y)=>Number(x.id.slice(1))-Number(y.id.slice(1)));
    summary.unique++;
    summary.tied+=+(t(row)===0);summary.shared+=+(fields.length>1);
    loose.delete(row.id);
    return {id:row.id,fields};
  });
  summary.indirect+=loose.size;
  return {matches,others};
}
for(let seed=0;seed<8192;seed++){
  const rows=allText.map((text,i)=>{
    const status=seed & 1<<i ? (seed>>8 & 1?'withdrawn':'hidden') : 'visible';
    return {scope,id:'r'+i,kind:'speech',text,speaker:i===6?'other':'self',
      recordedAt:stamp(i===2&&seed&512?1:i),state:status};
  });
  const fields=[[1,0,1,0],[0,1,2],[1,4],[4,7],[1,5,3],[0,6],[1,2,1],[7,0,3],[3,1,4]].map((seq,k)=>{
    const parts=seq.map(i=>rows[i]);
    const bound=Boolean(seed&1024)!==Boolean(k%2);
    return {id:'f'+k,speaker:'self',text:parts.map(x=>x.text).join('\n'),from:stamp(0),to:stamp(7),
      ...(seed&2048&&{firstAt:parts[0].recordedAt}),
      ...(seed&4096&&{lastAt:parts.at(-1).recordedAt}),
      ...(bound&&{ids:parts.map(x=>x.id)})};
  });
  summary.cases++; summary.fields+=fields.length;
  const want=expected(rows,fields,options.id);
  for(const flip of [false,true]){
    const data=locatePassages(flip?[...rows].reverse():rows,{...options,passages:flip?[...fields].reverse():fields});
    summary.reads++;
    if(!want) {assert.deepEqual(data,{status:'unavailable',matches:[]});continue;}
    assert.equal(data.status,'checked');
    assert.deepEqual(data.matches.map(({id,at})=>({id,at})),flip?[...want.matches].reverse():want.matches);
    assert.deepEqual(data.others,want.others);
    assert.doesNotMatch(JSON.stringify(data.others),/甲|乙|丙|黄昏|潮声/);
  }
}
console.log(JSON.stringify(summary));