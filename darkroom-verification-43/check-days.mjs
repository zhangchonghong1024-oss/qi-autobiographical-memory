// Compare each snapshot with a separate, full byte comparison. This uses the
// generated originals, not the reader's hashes, line counter or running state.
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {matchSnapshotDays: read} = await import(pathToFileURL(resolve(process.argv[2])).href);
let seed = 376052;
const pick = n => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) % n;
const total = {seed, ledgers:0, samples:0, looked:0, present:0, skipped:0, dates:0};
const list = ['',' ', '\t', '漂流瓶', '✍️', '清晨🌦', 'e\u0301', 'é', '早就想好了？', '不，刚想到。'];
for (let i=0; i<768; i++) {
  const n=2+pick(88);
  const rows=Array.from({length:n},()=>list[pick(list.length)] + (pick(3) ? '\n' : '\r\n'));
  const prefix=pick(2)?'\ufeff':'';
  const write=xs=>Buffer.from(prefix+xs.join(''));
  const log=write(rows);
  const ends=[...new Set(Array.from({length:1+pick(10)},()=>1+pick(n)))].sort((a,b)=>a-b);
  const copies=ends.map(end=>write(rows.slice(0,end)));
  const days=copies.map((b,k)=>({day:'2040-07-'+String(1+k).padStart(2,'0'),bytes:b.length,sha256:hash('sha256',b)}));
  const mutated=rows.slice(), ix=pick(n);
  mutated[ix]=mutated[ix].replace(/[^\n\r]/u,'#');
  const targets=[1,n,n+1,ix+1,...Array.from({length:15},()=>1+pick(n+3))];
  total.ledgers++;total.dates+=days.length;
  for(const actual of [log,write(mutated),Buffer.concat([log,Buffer.from('后补原话\n')]),log.subarray(0,pick(log.length))]) {
    const wanted=targets.map(k=>{
      if (k>n || !rows[k-1].trim()) return null;
      const j=ends.findIndex((end,j)=>end>=k && copies[j].equals(actual.subarray(0,copies[j].length)));
      return j<0?null:days[j].day;
    });
    const got=read(actual,days,targets);
    assert.deepEqual(got,wanted);
    total.samples++;
    total.looked+=targets.length;
    total.present+=got.filter(Boolean).length;
    total.skipped+=got.filter(x=>x===null).length;
  }
}
console.log(JSON.stringify(total));