import test from 'node:test';
import assert from 'node:assert/strict';
import { selectExcerpt } from './index.mjs';

const away = '送信的人转过街角。'.repeat(48);
function examine(s, opt) {
  const r = selectExcerpt(s, opt);
  assert.equal(r.text, s.slice(r.start, r.end));
  assert.equal(r.before, r.start !== 0);
  assert.equal(r.after, r.end !== s.length);
  assert.ok(r.text.length + Number(r.before) + Number(r.after) <= (opt.limit ?? 120));
  assert.ok(r.text.isWellFormed());
  return r;
}

test('one visible field at a time, literal at the far end, original offsets, omission costs', () => {
  const msg = '我没答应把月光石送人。';
  const s = away + msg;
  for (const limit of [24, 48, 120, 220]) {
    const r = examine(s, { cues: ['月光石'], limit });
    assert.ok(r.text.endsWith(msg) && r.before && !r.after && !r.more);
  }
  assert.deepEqual(examine('先等等。', {}), { text: '先等等。', start: 0, end: 4, before: false, after: false, more: false });
});

test('other occurrences, local answer after the question, no implication that last means true', () => {
  const s = '蓝皮书明天就寄。' + away + '蓝皮书寄出了吗？还没有。' + away;
  const v = examine(s, { cues: ['蓝皮书'], limit: 48 });
  assert.ok(v.more && v.before && v.after && v.text.includes('蓝皮书寄出了吗？还没有。'));
  const near = examine(away + '我提过蓝皮书，蓝皮书还没寄。' + away, { cues: ['蓝皮书'], limit: 48 });
  assert.ok(!near.more && near.text.includes('蓝皮书，蓝皮书'));
  const later = examine('蓝皮书可以寄。' + away + '取消了。', { cues: ['蓝皮书'], limit: 48 });
  assert.ok(later.after && !later.more && !later.text.includes('取消了'));
});

test('evidence never joins separated words or changes letter case and punctuation', () => {
  const msg = 'By the Gate: no TICKETS!';
  const s = 'tickets' + away + msg + away;
  const p = examine(s, { cues: ['tickets', 'Gate'], limit: 48 });
  assert.ok(p.text.includes(msg) && p.more);
  const far = examine('Tickets only.' + away + 'East Gate.', { cues: ['tickets', 'gate'], limit: 36 });
  assert.ok(far.more && !/tickets.*gate/i.test(far.text));
  assert.equal(examine('abcdxyz', { limit: 4, cues: ['cd', 'xy'] }).text.length <= 3, true);
});

test('weak fragments need corroboration before displacing a readable opening', () => {
  const s = '开头写了明天见。' + away + '列车开往港口。';
  assert.equal(examine(s, { limit: 40, fragments: ['列车'] }).start, 0);
  assert.equal(examine(s, { limit: 40, cues: ['还有船票吗'] }).start, 0);
  assert.match(examine(s, { limit: 40, fragments: ['列车', '往港', '港口'] }).text, /列车开往港口/);
  assert.match(examine(s, { limit: 40, cues: ['港口'], fragments: ['送信', '信的', '街角'] }).text, /港口/);
});

test('cuts respect graphemes and attachment boundaries even when nothing fits', () => {
  for (const token of ['👨‍👩‍👧‍👦', 'e\u0301', '好\u302a', '🇳🇿', '\r\n', '[图片内容]', '[动画表情57]']) {
    const s = token.repeat(18) + '橘色罗盘' + token.repeat(18);
    for (let limit = 7; limit <= 48; limit++) {
      const v = examine(s, { cues: ['橘色罗盘'], limit });
      assert.ok(v.text.includes('罗盘'));
      const parts = v.text.split('橘色罗盘');
      assert.equal(parts.length, 2, JSON.stringify([token, limit, v]));
      for (const p of parts) assert.equal(p.replaceAll(token, ''), '');
    }
  }
  for (const token of ['👨‍👩‍👧‍👦', 'e\u0301', '[图片一张]']) {
    for (const limit of [15, 17, 24, 39, 48]) {
      const note = token.repeat(18) + '没有同意' + token.repeat(18);
      assert.match(examine(note, { cues: ['同意'], limit }).text, /没有同意/);
    }
  }
  const v = examine('👩🏽‍🔬👩🏽‍🔬‍🧑[语音]', { limit: 4, fragments: ['🧑'] });
  assert.ok(!v.text && v.more);
});

test('no normalization of source offsets, implicit widening or unusable text accepted', () => {
  const s = away + '放在cafe\u0301里。';
  const v = examine(s, { cues: ['café'], limit: 20 });
  assert.equal(v.start, 0);
  for (const limit of [NaN, 3, 4.5, 8193]) assert.throws(() => selectExcerpt(s, { limit }), /EXCERPT_LIMIT/);
  for (const cues of [null, Array(41).fill('x')]) assert.throws(() => selectExcerpt(s, { cues }), /EXCERPT_LIMIT/);
  for (const fragments of [['  '], [false], ['\uD800'], ['x'.repeat(513)]]) {
    assert.throws(() => selectExcerpt(s, { fragments }), /EXCERPT_/);
  }
  for (const text of [3, '\uDC00', 'x'.repeat(1048577)]) assert.throws(() => selectExcerpt(text), /EXCERPT_TEXT/);
});
