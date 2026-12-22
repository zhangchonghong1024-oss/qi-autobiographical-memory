import assert from 'node:assert/strict';
import test from 'node:test';
import { reflect, meetsReminder, reminderWord } from './index.mjs';

const scope = 'harbour';
const stamp = n => new Date(Date.UTC(2031, 6, 1 + n)).toISOString();
const letter = { id: 'a', scope, speaker: 'other', kind: 'speech', text: '我没看见白帆。', recordedAt: stamp(1) };
const rule = (id, word) => ({ id, condition: '想核对新证词' + id, words: [word] });
const b = rule('b', '白帆'), c = rule('c', '雾灯'), d = rule('d', '海图');
const thought = (r, n, text, extra = {}) => ({
  scope, id: r.id, speaker: 'self', kind: 'judgment', recordedAt: stamp(n),
  text, cues: [r.condition], ...extra,
});
const second = thought(b, 2, '雾灯也许更可靠。', { review: 'tentative' });
const third = thought(c, 3, '这份海图没有标。');
const fourth = thought(d, 4, '白帆还能作数吗？');
const rows = [letter, second, third, fourth];
const ask = (ids, q = {}, cases = rows) => reflect(cases, { scope, ids, questions: [b, c, d], ...q });

test('留词 · 碰到词不替她判断，每次只跟着自己选的正文往前一步，保留所选可避开回环', () => {
  const v = ask(['a']);
  assert.deepEqual(v.leads, [{ from: 'a', id: 'b', tentative: true }]);
  assert.deepEqual(v.entries.map(e => e.record.id), ['a']);
  assert.doesNotMatch(JSON.stringify(v), /雾灯|想核对新证词|海图/);
  assert.deepEqual(ask(['a', 'b']).leads, [{ from: 'b', id: 'c', tentative: false }]);
  assert.deepEqual(ask(['a', 'b', 'c']).leads, [{ from: 'c', id: 'd', tentative: false }]);
  assert.deepEqual(ask(['a', 'b', 'c', 'd']).leads, []);
  assert.deepEqual(ask(['d']).leads, [{ from: 'd', id: 'b', tentative: true }]);
  assert.equal(Object.hasOwn(reflect(rows, { scope, ids: ['a'] }), 'leads'), false);
});

test('留词 · 查到的补充、提示和条件自己不能带出新一轮，旧照不递今天的词', () => {
  const extra = { ...letter, id: 'extra', text: '旧信也说到海图。', recordedAt: stamp(0) };
  const r = ask(['a'], { checks: ['海图'] }, [...rows, extra]);
  assert.ok(r.entries.some(e => e.record.id === 'extra'));
  assert.deepEqual(r.leads, ask(['a']).leads);
  assert.deepEqual(ask(['a'], {}, [{ ...letter, cues: ['雾灯', '海图'] }, ...rows.slice(1)]).leads, r.leads);
  for (const n of [1, 2, 4, 10]) assert.deepEqual(ask(['a'], { knownAt: stamp(n) }).leads, []);
  assert.deepEqual(ask(['a'], { questions: [{ ...b, condition: '反过来试试' }] }).leads, []);
});

test('留词 · 旧版、有缺口的末版、另一方、已撤回、来源存疑均不会代人触发', () => {
  const later = thought(rule('v2', '白帆'), 3, '替换的判断', { revises: 'b' });
  for (const state of ['visible', 'withdrawn', 'hidden']) {
    assert.deepEqual(ask(['a'], {}, [...rows, { ...later, state }]).leads, []);
  }
  const q = { questions: [rule('v2', '白帆')] };
  assert.equal(ask(['a'], q, [...rows, later]).leads.length, 1);
  assert.deepEqual(ask(['a', 'b'], q, [...rows, later]).leads, []);
  for (const change of [{ state: 'hidden' }, { state: 'withdrawn' }, { speaker: 'other' },
    { kind: 'speech' }, { review: 'inherited' }]) {
    assert.deepEqual(ask(['a'], {}, [letter, { ...second, ...change }]).leads, []);
  }
  assert.deepEqual(ask(['a', 'absent']), { status: 'unresolved' });
  assert.deepEqual(ask(['a'], {}, [{ ...letter, state: 'withdrawn' }, second]), { status: 'unresolved' });
  const lead = thought(rule('r', '海图'), 0, '不确定', { review: 'tentative' });
  assert.deepEqual(ask(['a'], {}, [letter, lead, { ...second, sources: ['r'] }]).leads, []);
});

test('留词 · 只给三条，先看刚选的正文。与档案迭代顺序无关', () => {
  const qs = Array.from({ length: 30 }, (_, n) => rule(String(n).padStart(2, '0'), n === 29 ? '雾灯' : '白帆'));
  const cases = [letter, second, ...qs.map(q => thought(q, 3, '另一个看法'))];
  const result = ask(['a', 'b'], { questions: qs }, cases).leads;
  assert.deepEqual(result.map(v => v.id), ['29', '00', '01']);
  assert.deepEqual(result, ask(['a', 'b'], { questions: [...qs].reverse() }, cases.reverse()).leads);
});

test('留词 · 整词、汉字与宽窄字符，拒绝半个词、不可见字符和半个代理对', () => {
  for (const [word, text] of [['鳍灯', '那盏鳍灯'], ['Cafe', '泰国ＣＡＦＥ哦'], ['offer', 'offers? offer!'],
    ['海图A', '海图Ａ的注'], ['Ère', ' e\u0300re,'], ['灯台', '灯台旁'], ['航线2', '航线2向北']]) {
    assert.ok(meetsReminder(word, text), word);
  }
  for (const [word, text] of [['offer', 'offers'], ['offer', '𐐀offer'], ['offer', 'offerβ'],
    ['灯A', '灯Ab'], ['Map', 'map_01'], ['鳍灯', '鳍，灯'], ['雾灯', '雾灯\ud800']]) {
    assert.equal(meetsReminder(word, text), false);
  }
  for (const word of [' ', '\ud800', '我', '🛶', '１２３４５６７８９０１２３', '今天', 'tＨe', ' \t',
    '灯\u200d塔', '鳍\uFE0F灯', 'a_', 'a-b-', '灯。']) assert.equal(reminderWord(word), false, word);
});

test('留词 · 非约定字段、重复编号、过量选择、取值器都不参与', () => {
  let called = 0;
  for (const questions of [[{ ...b, hidden: true }], [b, b], [{ ...b, words: ['你好', '你好'] }],
    [{ ...b, words: ['甲板', '划桨', '灯塔', '气球'] }], [{ ...b, words: ['今天'] }],
    [{ ...b, get words() { called++; return []; } }], new Array(1), [...Array(31)].map((_, i) => rule(String(i), '甲板'))]) {
    assert.throws(() => ask(['a'], { questions }));
  }
  assert.equal(called, 0);
});
