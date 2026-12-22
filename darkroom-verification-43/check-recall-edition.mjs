// Clock, scope and reply checks over the same public synthetic stories.
// No vector files required. The archive has no answer key or timestamps in
// the question. Labels are used only after the package returns its results.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {recall}=await import(pathToFileURL(resolve(process.argv[2])));
const hash=t=>createHash('sha256').update(t).digest('hex');
const read=f=>fs.readFileSync(new URL(f,import.meta.url),'utf8').trim().split(/\r?\n/);
const cases=read('./new-cases.txt').map(t=>t.split('|')),missing=read('./no-answer.txt');
assert.equal(cases.length,48);
assert.equal(missing.length,16);
const scope='separate-pages';
const time=i=>new Date(Date.UTC(2037,10,26,17,59,59,998+i)).toISOString();
const line=(id,text,i=0)=>({scope,id,text,recordedAt:time(i),speaker:'other',kind:'speech'});
const subjects=cases.flatMap(x=>x.slice(1)).map((s,i)=>line('s'+hash(s)+'-'+i,s));
const report={choices:0,same:0,after:0,found:0,rivals:0,removed:0,empty:0,lateOnly:0,blocked:0};
const positions=[];
const ids=q=>q.matches.map(r=>r.id);
const first8=(a,b)=>a.slice(0,8).includes(b);
for(const [i,[query,target,foil]] of [...cases,...missing.map(x=>[x])].entries()){
  const question={...line('q','What we wrote in the margin',2),kind:'judgment',speaker:'self',
    cues:[query,'Column to exclude']};
  const edge=line('edge','同刻抄写 '+query,2);
  const added={...line('extra','补叙 '+query,3),occurredAt:time(0),replyTo:edge.id};
  const accounts=[edge,...subjects,added,question];
  const a={scope,mode:'retell',limit:32,fromRecord:{id:'q',fromCue:0}};
  function select(patch={},entries=accounts) {return recall(entries,{...a,...patch});}
  const manual={scope,mode:'retell',limit:32,cues:[query],kind:'speech',currentOnly:true};
  const earlier=select();
  assert.deepEqual(select({fromRecord:{...a.fromRecord,direction:'before'}}),earlier);
  const expected=recall(subjects,manual);
  const {start,...page}=earlier;
  assert.deepEqual(page,expected);
  assert.equal(start.direction,'before');
  assert(!ids(earlier).includes('edge') && !ids(earlier).includes('extra'));
  report.same++;
  const later=select({fromRecord:{...a.fromRecord,direction:'after'}});
  assert.equal(later.start.direction,'after');
  assert(!ids(later).some(k=>k!=='extra'));
  assert(!later.matches.some(x=>x.question));
  assert(!JSON.stringify(later).includes('同刻抄写'));
  report.after++;report.lateOnly+=Number(later.matches.length===1);
  const raw=recall(accounts,manual);
  const order=ids(earlier);
  const id=text=>subjects.find(x=>x.text===text)?.id;
  if(target) {
    const origin=id(target),decoy=id(foil);
    assert(origin && decoy && origin!==decoy);
    report.found+=Number(first8(order,origin));
    report.rivals+=Number(first8(order,decoy));
    const removed=select({},accounts.filter(x=>x.id!==origin));
    assert(!ids(removed).includes(origin));
    report.removed+=Number(removed.matches.length>=8);
  } else report.empty+=Number(earlier.matches.length>=8);
  for(const change of [{state:'hidden'},{state:'withdrawn'},{sources:['absent']}]){
    assert.throws(()=>select({},[...subjects,{...question,...change}]));
    report.blocked++;
  }
  positions.push([i,order.indexOf(id(target))+1,order.indexOf(id(foil))+1,ids(raw).indexOf('edge')+1,
    ids(raw).indexOf('extra')+1,later.matches.length,hash(JSON.stringify(order))]);
  report.choices++;
}
assert.equal(report.blocked,192);
assert.deepEqual(report,{choices:64,same:64,after:64,found:9,rivals:48,removed:12,empty:2,lateOnly:64,blocked:192});
const orders=hash(JSON.stringify(positions));
assert.equal(orders,'1e73d34db83ea4cb06ac44663bba34358bd4396f2780c1327e898fdc5565dc4f');
console.log(JSON.stringify({report,orders}));
