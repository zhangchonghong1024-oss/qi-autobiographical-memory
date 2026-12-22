// Synthetic records only. Compute expected labels with UTC calendar fields.
// The other implementation gets no preferred query order or precomputed bucket.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const { recall, calendarBounds } = await import(pathToFileURL(resolve(process.argv[2])).href);
const counts = { offsets:0, dayLimits:0, hourLimits:0, views:0, periods:0, entries:0, empty:0, differentHours:0, newDays:0 };
const iso = x => new Date(x).toISOString();
const label = (x,offset) => iso(Date.parse(x) + 60000 * offset).slice(0,13);
function verifyBounds(anchor,offset,hour) {
  const wanted = label(anchor,offset).slice(0,10);
  const dayStart = Date.parse(wanted+'T00:00:00Z')-offset*60000;
  const x = dayStart + (hour ?? 0)*3600000;
  const z = x+(hour===undefined?86400000:3600000)-1;
  const {from,to} = calendarBounds(anchor,offset,hour);
  assert.equal(from,iso(x)); assert.equal(to,iso(z));
  const units=hour===undefined?10:13;
  const identify=v=>label(iso(v),offset).slice(0,units);
  assert.equal(identify(x),identify(z));
  assert.notEqual(identify(x-1),identify(x));
  assert.notEqual(identify(z+1),identify(z));
  if(hour===undefined)counts.dayLimits++;else counts.hourLimits++;
}
for(let m=-840;m<=840;m++){
  counts.offsets++;
  for(const t of ['1969-12-31T23:59:59.999Z','2000-02-29T00:00:00.000Z','2100-03-01T03:30:00+05:45']){
    verifyBounds(t,m);
    for(let i=0;i<24;i++) verifyBounds(t,m,i);
  }
}
const times=['1969-12-31','1999-12-31','2032-02-29','2100-03-01'];
const scope='letter';
const byId=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
function all(rows,query,part){
  let pos=0, answer=[];
  do{
    const page=recall(rows,{...query,offset:pos,limit:part==='matches'?3:5});
    pos=page.nextOffset;
    answer.push(...page[part]);
    if(pos!==null)assert.equal(pos,answer.length);
    else assert.equal(page.total,answer.length);
  }while(pos!==null);
  return answer;
}
for(const date of times) for(const offsetMinutes of [-840,-480,-210,-1,0,1,345,480,765,840]){
  const start=Date.parse(date+'T00:00:00.000Z')-offsetMinutes*60000;
  const bounds=calendarBounds(iso(start+1234),offsetMinutes);
  const rows=[];
  for(let h=-2;h<=25;h++){
    for(const [i,delta] of [0,0,1234,3599999].entries()){
      const ms=start+3600000*h+delta;
      const n=rows.length;
      const lag=[0,1,3600000,70000000,86400000][n%5];
      rows.push({scope,id:'s'+String(n).padStart(3,'0'),kind:'speech',speaker:n%2?'self':'other',
        recordedAt:iso(ms),occurredAt:n%7===0?null:iso(ms-lag),text:i===2?'留下秘密纸条':'留下另一页',
        state:n%13===0?'withdrawn':n%11===0?'hidden':'visible'});
    }
  }
  const ordered=rows.slice().reverse();
  for(const clock of ['recorded','occurred'])for(const filter of [{},{speaker:'self',knownAt:iso(start+46800000)},{cues:['纸条']},{cues:['不存在']}]) {
    const field=clock+'At';
    const eligible=rows.filter(r=>r.state==='visible'&&r[field]&&r[field]>=bounds.from&&r[field]<=bounds.to&&
      (!filter.speaker||r.speaker===filter.speaker)&&(!filter.knownAt||r.recordedAt<=filter.knownAt)&&
      (!filter.cues||filter.cues.every(w=>r.text.includes(w))));
    eligible.sort((a,b)=>a[field]<b[field]?-1:a[field]>b[field]?1:byId(a,b));
    const q={scope,mode:'calendar',offsetMinutes,clock,...bounds,...filter};
    const grid={...q,unit:'hour'};
    const blocks=all(ordered,grid,'periods');
    const coarse=recall(rows,grid);
    assert.equal(coarse.entries,eligible.length);
    assert.equal(coarse.activeDays,eligible.length?1:0);
    assert.doesNotMatch(JSON.stringify(blocks),/纸条|另一页|letter|speaker|text|s[0-9]{3}/u);
    counts.views++;
    if(!blocks.length)counts.empty++;
    const actual=[];
    for(const p of blocks){
      const hour=+p.period.slice(11);
      const bucket=eligible.filter(r=>label(r[field],offsetMinutes)===p.period);
      const two=bucket.filter(r=>r.occurredAt);
      const cross=length=>two.filter(r=>label(r.recordedAt,offsetMinutes).slice(0,length)!==label(r.occurredAt,offsetMinutes).slice(0,length)).length;
      assert.deepEqual([p.from,p.to,p.entries,p.activeDays,p.otherDay,p.otherHour,p.noOccurrence],
        [bucket[0][field],bucket.at(-1)[field],bucket.length,1,cross(10),cross(13),bucket.length-two.length]);
      const window=calendarBounds(iso(start+3000),offsetMinutes,hour);
      const group=all(ordered,{...q,...window,unit:'entry'},'matches').map(v=>v.id);
      assert.deepEqual(group,bucket.map(v=>v.id));
      actual.push(...group);
      counts.differentHours+=p.otherHour;
      counts.newDays+=p.otherDay;
      counts.periods++;
    }
    assert.deepEqual(actual,eligible.map(v=>v.id));
    counts.entries+=actual.length;
  }
}
console.log(JSON.stringify(counts));