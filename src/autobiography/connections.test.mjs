import test from 'node:test';
import assert from 'node:assert/strict';
import { connect, project, recall, citation, checkCitations, evidenceReceipt, checkEvidence } from './index.mjs';

const scope = 's';
const at = n => new Date(Date.UTC(2037,0,1,9,0,n)).toISOString();
const note = (id,n,from,relation,to,rest={}) => ({
  scope, id, speaker:'self', kind:'event', recordedAt:at(n), text:'那一页 '+id,
  ...(from && { link:{ from, relation, to } }), ...rest,
});
const trail = [
  note('x',1,'bell','madeBy','person:1',{ frame:'recalled' }),
  note('y',2,'person:1','taught','song',{ frame:'recalled' }),
  note('z',3,'song','playedAt','island',{ frame:'recalled' }),
  note('w',4,'island','reachedBy','boat',{ frame:'recalled' }),
  note('u',5,'boat','leftFrom','port',{ frame:'recalled' }),
];
const ask = (rows,extra={}) => connect(rows,{ scope, from:'bell', ...extra });
const ids = r => r.matches.map(x=>x.id);
const paths = r => r.paths.map(p=>p.ids);
const none = { status:'none', matches:[], paths:[] };

test('navigate exact keys with original direction and ordered relations, without merging names',()=>{
  const rows=[...trail,note('a',7,'person:2','taught','other',{text:trail[1].text})];
  const all=ask(rows);
  assert.equal(all.status,'explored');
  assert.deepEqual(ids(all),['x','y','z','w']);
  assert.deepEqual(paths(all),[['x'],['x','y'],['x','y','z'],['x','y','z','w']]);
  assert.equal(all.paths.at(-1).end,'boat');
  assert.deepEqual(ask(rows.toReversed()),all);
  const selected=ask(rows,{ via:['madeBy','taught','playedAt'] });
  assert.deepEqual(paths(selected),[['x','y','z']]);
  assert.equal(selected.status,'one');
  assert.deepEqual(ask(rows,{ to:'island' }),selected);
  assert.deepEqual(ask(rows,{ via:['taught','madeBy'] }),none);
  assert.deepEqual(ask(rows,{ via:['madeBy'], to:'song' }),none);
  assert.deepEqual(ask(rows,{ to:'port' }),none);
  assert.deepEqual(ask(rows,{ to:'boat', depth:3 }),none);
  const back=ask(rows,{ from:'island', to:'bell', direction:'reverse' });
  assert.deepEqual(paths(back),[['z','y','x']]);
  assert.equal(back.paths[0].end,'bell');
  assert.deepEqual(back.matches[0].link,trail[2].link);
  assert.deepEqual(ask(rows,{ from:'island', to:'bell' }),none);
  assert.deepEqual(ask(rows,{ from:'Bell' }),none);
  assert.deepEqual(ask(rows,{ from:'person:2', to:'song' }),none);
  assert.deepEqual(ask([note('r',0,undefined,undefined,undefined,{ text:'bell madeBy person:1',cues:['bell','person:1'] })]),none);
  all.matches[0].link.from='alias';
  assert.equal(trail[0].link.from,'bell');
});

test('convergent alternative paths are kept, loops never become evidence, and ties are stable',()=>{
  const branch = [
    note('p',5,'bell','givenBy','sailor'),
    note('q',6,'sailor','taught','song'),
    note('r',6,'sailor','heard','song'),
    note('s',7,'song','reminds','bell'),
    note('t',8,'island','near','island'),
    ...trail,
  ];
  const both=ask(branch,{ to:'island' });
  assert.equal(both.status,'multiple');
  assert.deepEqual(paths(both),[['p','q','z'],['p','r','z'],['x','y','z']]);
  assert.deepEqual(ids(both),['p','q','z','r','x','y']);
  assert.deepEqual(ask(branch.toReversed(),{ to:'island' }),both);
  assert.deepEqual(ask(branch,{ to:'bell' }),none);
  assert.deepEqual(ids(ask(branch,{ depth:2 })),['p','x','q','r','y']);
  const few=ask(branch,{ to:'island',limit:3 });
  assert.equal(few.status,'limited');
  assert.deepEqual(paths(few),[['p','q','z']]);
  const little=ask(branch,{ to:'island',limit:2 });
  assert.deepEqual(little,{ ...none,status:'limited' });
  assert.equal(ask(trail,{ to:'island', limit:3 }).status,'one');
  assert.equal(ask(trail,{ limit:3 }).status,'limited');
  assert.equal(ask(trail,{ depth:3,limit:3 }).status,'explored');
});

test('withdrawals, hidden successors, clocks, uncertain sources and frame filters stop a crossing',()=>{
  const next=note('b',6,'person:1','taught','different',{revises:'y',frame:'imagined'});
  const rows=[...trail,next];
  const target={ to:'island' };
  assert.deepEqual(ask(rows,target),none);
  assert.deepEqual(ids(ask(rows,{ ...target,knownAt:at(5) })),['x','y','z']);
  assert.deepEqual(ids(ask(rows)),['x','b']);
  assert.deepEqual(ids(ask(rows,{ basisFrame:'recalled' })),['x']);
  assert.deepEqual(ask(rows,{ ...target,basisFrame:'recalled' }),none);
  assert.deepEqual(ids(ask([...trail,{ ...next,state:'hidden' }])),['x']);
  const blocked=rows.map(r=>r.id==='y'?{...r,state:'withdrawn',text:''}:r);
  assert.deepEqual(ask(blocked,{ ...target,knownAt:at(5) }),none);
  assert.deepEqual(ids(ask(blocked)),['x']);
  const source=note('basis',0,undefined,undefined,undefined,{review:'tentative'});
  const derived=[source,...trail.map(r=>r.id==='y'?{...r,sources:['basis']}:r)];
  assert.deepEqual(ask(derived,target),none);
  assert.deepEqual(ids(ask(derived)),['x']);
  const changed=[{...source,review:'inherited'},...derived.slice(1)];
  assert.deepEqual(ask(changed,target),none);
  const old=note('basis',0);
  const correction=note('changed',4,undefined,undefined,undefined,{revises:'basis'});
  const corrected=[old,...derived.slice(1),correction];
  assert.deepEqual(ask(corrected,target),none);
  assert.deepEqual(ids(ask(corrected,{ ...target, knownAt:at(3) })),['x','y','z']);
  assert.deepEqual(ask([...trail.slice(0,1),...trail.slice(2)],target),none);
});

test('link metadata is versioned and bound, and an additional path needs a new search',async()=>{
  const rows=trail.slice(0,3);
  const originals=ask(rows,{ to:'island' });
  const proof=await evidenceReceipt(rows,{scope,currentOnly:true},ids(originals));
  assert.equal(proof.status,'ready');
  const tag=proof.receipt;
  const citations=JSON.parse(JSON.stringify(originals.matches.map(citation)));
  assert.equal(checkCitations(rows,{scope},citations).status,'verbatim');
  assert.deepEqual(citations[0].link,rows[0].link);
  for (const key of ['relation','from','to']) {
    const modified=rows.map((r,i)=>i===1?{...r,link:{...r.link,[key]:'another'}}:r);
    assert.deepEqual(await checkEvidence(modified,{scope},tag),{status:'unresolved'});
    assert.equal(checkCitations(modified,{scope},citations).status,'unresolved');
  }
  const switched=rows.map(r=>({...r,link:{to:r.link.to,relation:r.link.relation,from:r.link.from}}));
  assert.equal((await checkEvidence(switched,{scope},tag)).status,'matched');
  assert.equal(checkCitations(switched,{scope},citations).status,'verbatim');
  const stripped=rows.map(({link,...r})=>r);
  assert.equal((await checkEvidence(stripped,{scope},tag)).status,'unresolved');
  assert.equal(checkCitations(stripped,{scope},citations).status,'unresolved');
  assert.equal(checkCitations(rows,{scope},citations.map(({link,...r})=>r)).status,'unresolved');
  const footnote={...rows[1],id:'new',recordedAt:at(7),revises:'y',link:{...rows[1].link,to:'different'}};
  const after=[...rows,footnote];
  assert.deepEqual(recall(after,{scope,mode:'changes',since:at(6),id:'new'}).matches[0].change.fields,['link']);
  assert.equal((await checkEvidence(after,{scope},tag)).status,'matched');
  assert.equal((await checkEvidence(after,{scope,currentOnly:true},tag)).status,'unresolved');
  const more=[...rows,note('extra',9,'bell','foundAt','island')];
  assert.equal((await checkEvidence(more,{scope,currentOnly:true},tag)).status,'matched');
  assert.equal(ask(more,{ to:'island' }).status,'multiple');
  assert.equal(ask(more,{ to:'island',knownAt:at(7) }).status,'one');
});

test('validate data fields without evaluating accessors, ignoring unknown options or allowing a scope mix',()=>{
  let calls=0;
  const read=()=>{calls++;return 'bell';};
  const link={relation:'madeBy',to:'person:1'};
  const accessor=Object.defineProperty({...link},'from',{get:read,enumerable:true});
  const x=trail[0];
  for (const bad of [null,{},link,[],accessor,new Date(),{...x.link,from:' '},{...x.link,from:'x\n'},
    {...x.link,from:'x'.repeat(513)},{...x.link,relation:undefined},{...x.link,to:2},{...x.link,alias:'red'},
    Object.assign(Object.create(link),{from:'bell'})]) assert.throws(()=>project([{...x,link:bad}],{scope}),/LEDGER_/);
  const injected={...citation(project([x],{scope})[0]),link:accessor};
  assert.equal(checkCitations([x],{scope},[injected]).status,'unresolved');
  const array=Object.defineProperty([],0,{get:read,enumerable:true});
  assert.throws(()=>connect(trail,Object.defineProperty({scope},'from',{get:read,enumerable:true})));
  for (const p of [{depth:0},{depth:5},{depth:1.5},{via:['bad',' ' ]},{via:[]},{via:'a'},{via:new Array(2)},{via:array},
    {via:['a'],depth:1},{to:5},{limit:0},{limit:101},{limit:2.1},{from:''},{basisFrame:'unknown?'},{currentOnly:false},
    {extra:true},{direction:'auto'},{from:' bell'},{to:'x'.repeat(513)},{via:['a','b','c','d','e']}]) assert.throws(()=>ask(trail,p));
  assert.throws(()=>ask([...trail,{...x,scope:'other'}]),/LEDGER_SCOPE/);
  assert.throws(()=>ask([...trail,x]),/LEDGER_/);
  assert.equal(calls,0);
  const r=note('s',1,'__proto__','constructor','toString');
  assert.deepEqual(ids(ask([r],{from:'__proto__',via:['constructor']})),['s']);
});

test('bounded search never announces uniqueness or emits part of a path when stopped',()=>{
  const many=Array.from({length:110},(_,i)=>note('a'+i,i,'bell','go','park'));
  many.push(...Array.from({length:160},(_,i)=>note('b'+i,i,'park','go','meadow')));
  assert.deepEqual(ask(many,{to:'jetty'}),{...none,status:'limited'});
  const pathsFound=ask(many,{to:'meadow',limit:100});
  assert.equal(pathsFound.status,'limited');
  assert(pathsFound.paths.length && pathsFound.paths.every(p=>p.ids.length===2 && p.ids.every(id=>ids(pathsFound).includes(id))));
});
