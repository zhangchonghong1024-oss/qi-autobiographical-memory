// A synthetic audit independent of the reader's matching and graph routines.
// Hand-labeled templates generate the expected answers. Only positions of
// explicit utterances are treated as ground truth. No real speakers or files.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
const api = await import(pathToFileURL(resolve(process.argv[2] ?? '../src/autobiography/index.mjs')));
const seed = 270241;
let state = seed;
const pick = n => (state = state * 48271 % 2147483647) % n;
const alt = a => a[pick(a.length)];
const shuffle = a => {
  a = a.slice();
  for (let i = a.length; i > 1; i--) {
    const j = pick(i);
    [a[i-1],a[j]] = [a[j],a[i-1]];
  }
  return a;
};
const count = { seed, ledgers: 0, records: 0, queries: 0, pages: 0, none: 0, questions: 0,
  claims: 0, replies: 0, denials: 0, superseded: 0, withheld: 0, invisible: 0, advances: 0, rechecks: 0 };
const digest = createHash('sha256');
const day = i => new Date(Date.UTC(2044,1,1,0,i)).toISOString();
const speakers = ['self','other'];
for(let run=0;run<80;run++) {
  const scope='collection' + run, rows=[], notes=new Map(), plans=[];
  function add(kind,text,speaker,extra={},tag='none') {
    const i=rows.length+1, id='m'+i;
    const r={scope,id,speaker,kind,text,recordedAt:day(i),...extra};
    rows.push(r);
    notes.set(id,{flag:tag,number:i});
    return r;
  }
  for (let j=0;j<18;j++) {
    const name=alt(['白帆','红灯','浅湾','纸鸢']);
    const who=alt(speakers), by=who==='other'?'self':'other';
    const ask='要替'+name+'保管邮票吗？';
    const p=add('speech',ask,who,{},'question');
    const chosen=pick(6);
    if (chosen===0) p.state='withdrawn';
    if (chosen===1) p.state='hidden';
    if (chosen===2) p.review='tentative';
    const c=add('speech','还有那本书呢？',who);
    const decl=alt(['没有。','我不知道。','还有别的安排。','我没有答应。','好。']);
    add('speech',decl,by,{replyTo:p.id},'reply');
    add('speech',decl,by,{quotes:[p.id,c.id]});
    add('speech',decl,by);
    add('speech',decl,who,{replyTo:p.id});
    add('speech',name+'的信收到了。邮票还在路上。',by);
    add('speech','说好了吗？',by,{cues:[name+'邮票']});
    add('speech',name+'的邮票我没有拆封。',by,{},'claim');
    const n=pick(5)+1;
    let last;
    for(let i=0;i<n;i++) {
      const status=pick(11);
      const extra=last ? { revises:last.id } : {};
      if(status===0)extra.state='hidden';
      if(status===1)extra.state='withdrawn';
      if(status===2)extra.review='tentative';
      if(status===3)extra.review='inherited';
      last=add('judgment','我对'+name+'的邮票有个看法。','self',extra,'claim');
    }
  }
  count.ledgers++;count.records+=rows.length;
  // Reconstruct eligibility in insertion order, using only template labels,
  // track the last version even if a later record is not available.
  for(let turn=0;turn<24;turn++) {
    const anchor=alt(['白帆','红灯','浅湾','纸鸢','竹影']);
    const speaker=alt([...speakers,undefined]);
    const h=pick(2)?rows.length:pick(rows.length);
    const floor=pick(2)?0:pick(h+1);
    const available=new Map(),old=new Set();
    for(const r of rows.slice(0,h)) {
      if(r.revises)old.add(r.revises);
      const edges=[r.revises,r.replyTo,...(r.quotes||[])].filter(Boolean);
      if(!r.state&&edges.every(k=>available.has(k)))available.set(r.id,r);
    }
    const expected=[],qs=[],used=new Set();
    for (const r of available.values()) {
      const task=notes.get(r.id);
      if(task.number<floor||speaker && r.speaker!==speaker)continue;
      if(task.flag==='reply'){
        const parent=available.get(r.replyTo);
        if(!parent.review && notes.get(parent.id).number>=floor && parent.text.includes(anchor)){
          expected.push(r.id);
          used.add(parent.id);
        }
        continue;
      }
      if(!r.text.includes(anchor))continue;
      if(old.has(r.id)){count.superseded++;continue;}
      if(r.review){count.withheld++;continue;}
      if(task.flag==='claim')expected.push(r.id);
      if(task.flag==='question')qs.push(r.id);
    }
    count.invisible+=h-available.size;
    const q={scope,cues:['有谁保管'+anchor+'的邮票？'],checks:[anchor,'邮票'],
      knownAt:day(h),from:day(floor),clock:'recorded',speaker,limit:1+pick(5)};
    const matched=[];
    let summary;
    for(let offset=0;offset!==null;){
      const page=api.recallStatements(shuffle(rows),{...q,offset});
      assert.equal(page.total,expected.length);
      assert.equal(page.offset,offset);
      assert.equal(page.statements.eligible,[...available.values()].filter(x=>notes.get(x.id).number>=floor&&(!speaker||x.speaker===speaker)).length);
      assert.equal(page.statements.questions,qs.length);
      assert.equal(page.statements.answerSupport,'unassessed');
      assert.deepEqual(page.statements.leads,qs.filter(id=>!used.has(id)).reverse().slice(0,2));
      if(summary)assert.deepEqual(page.statements,summary);
      summary=page.statements;
      assert.ok(page.matches.length<=q.limit);
      count.pages++;
      for(const r of page.matches){
        assert.equal(r.current,true);
        const body=r.text.slice(r.window.start,r.window.end);
        if(notes.get(r.id).flag==='reply') {
          assert.equal(r.via,'answerTurn');
          assert.equal(r.question.id,r.replyTo);
          assert.notEqual(r.question.speaker,r.speaker);
          assert.equal(r.question.text.slice(r.questionWindow.start,r.questionWindow.end),'要替'+anchor+'保管邮票吗？');
          count.replies++;
        }else{
          assert.equal(r.via,'statement');
          assert.ok(body.includes(anchor)&&body.includes('邮票'));
          count.claims++;
        }
        if(body.includes('没')){assert.ok(r.flags.includes('negative'));count.denials++;}
        matched.push(r.id);
      }
      offset=page.nextOffset;
      if(offset!==null)assert.equal(matched.length,offset);
    }
    assert.deepEqual([...matched].sort(),expected.sort());
    assert.deepEqual(matched,api.recallStatements(rows,{...q,limit:100}).matches.map(r=>r.id));
    count.queries++;count.questions+=qs.length;
    if(!matched.length)count.none++;
    digest.update(JSON.stringify([run,turn,matched,summary.leads]));
  }
}
// With free wording it is possible to follow an explicit change of name.
// The old words must never appear in the returned body or be merged into it.
for(let t=0;t<120;t++) {
  const scope='rev'+t, rows=[];
  const n=2+pick(20);
  for(let k=0;k<n;k++)rows.push({
    scope,id:'r'+k,kind:'judgment',speaker:'self',text:k?'迁往次日第'+k+'站。':'月桂小册子的封面是银色。',
    recordedAt:day(k),...(k?{revises:'r'+(k-1)}:{})
  });
  const j=1+pick(n-1),q={scope,knownAt:day(j),cues:['月桂小册子现在如何？']};
  const x=api.recallStatements(shuffle(rows),q);
  assert.equal(x.total,1);
  assert.equal(x.matches[0].id,'r'+j);
  assert.equal(x.matches[0].fromVersion,'r0');
  assert.equal(x.matches[0].via,'successor');
  assert.ok(!JSON.stringify(x).includes('银色'));
  const options={scope,knownAt:day(j)};
  const {receipt}=await api.evidenceReceipt(rows,options,['r'+j]);
  assert.equal((await api.checkEvidence(shuffle(rows),options,receipt)).status,'matched');
  const hidden=pick(j+1);
  rows[hidden].state='withdrawn';
  assert.equal(api.recallStatements(rows,q).total,0);
  assert.equal((await api.checkEvidence(rows,options,receipt)).status,'unresolved');
  count.advances++;count.rechecks+=2;
  digest.update(JSON.stringify([j,hidden,x.matches[0].id]));
}
console.log(JSON.stringify({...count,output:digest.digest('hex')}));
