// A piece of fiction. No accounts, clocks or storage are read.
import assert from 'node:assert/strict';
import { recall, citation, checkCitations } from '../src/autobiography/index.mjs';

const scope = 'spring-radio';
const header = { scope, kind: 'judgment', speaker: 'self' };
const pages = [
  { ...header, id: 'a', recordedAt: '2031-04-01T09:00:00Z',
    text: '最后一分钟，播那首钢琴曲。' },
  { ...header, id: 'b', recordedAt: '2031-04-06T09:00:00Z',
    text: '我改了主意，留一分钟给窗外的潮声。', revises: 'a' },
];
const question = { scope, cues: ['钢琴曲'] };
const then = recall(pages, {
  ...question, knownAt: '2031-04-02T00:00:00Z',
}).matches[0];
const now = recall(pages, question).matches[0];
const stillApplies = recall(pages, { ...question, currentOnly: true }).matches;

assert.equal(then.text, pages[0].text);
assert.equal(then.current, true);
assert.equal(now.text, then.text);
assert.equal(now.current, false);
assert.equal(now.revision.text, pages[1].text);
assert.equal(stillApplies.length, 0);
assert.equal(checkCitations(pages, { scope }, [citation(then)]).status, 'historical');

console.log('四月一日  ' + then.text);
console.log('四月六日  ' + now.revision.text);
console.log('原句保留。按今天仍有效的决定查，旧决定返回 ' + stillApplies.length + ' 条。');
