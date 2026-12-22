// Cross-check all 18 reader states against the adjacent published module.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bookmarkTrail, project } from '../src/autobiography/index.mjs';
const pages = JSON.parse(readFileSync(new URL('./entries.json', import.meta.url)));
const out = [], choices = pages.filter(p => p[3].length).map(([id,,,earlier]) => ({id, earlier}));
for (let day = 1; day <= 7; day++) for (const closed of [false, true]) {
  const scope = 'radio', knownAt = '2031-01-0' + day + 'T00:00:00.000Z';
  const records = pages.map(([id,,text,,revises], n) => ({
    scope, recordedAt: '2031-01-0' + (n + 1) + 'T00:00:00.000Z', id, text,
    kind: 'judgment', speaker: 'self', state: closed && id === 'P' ? 'hidden' : 'visible',
    ...(revises && {revises})
  }));
  const visible = project(records, {scope, knownAt});
  assert.equal(visible.length, day - Number(closed && day >= 2));
  if (day >= 4) assert.equal(visible.find(v => v.id === 'C').current, day < 7);
  for (const walk of day < 6 ? ['later'] : ['later','earlier']) {
    const later = walk === 'later';
    const result = bookmarkTrail(records, {scope,knownAt,choices,walk,id: later ? 'A':'E'});
    const by = Object.fromEntries(result.entries.map(x => [x.id, x]));
    const end = by[later ? 'E' : 'A'];
    assert.equal(Boolean(end),day >= 6);
    assert.equal(Boolean(by.P),!later && !closed);
    assert.equal(Boolean(by.B),day >= 3 && (!closed || !later));
    if (day >= 6) {
      assert.equal(end.steps, closed ? 3 : 2);
      assert.equal(end.via, closed ? (later ? 'D' : 'C') : 'B');
      assert.equal(end.multiple,!closed);
      assert.equal(end.oldBetween,Number(closed && day === 7));
      assert.equal(Boolean(by.R),false);
    }
    out.push({knownAt,result});
  }
}
assert.equal(out.length,18);
console.log(process.argv.includes('--json') ? JSON.stringify(out) : '18 states verified');
