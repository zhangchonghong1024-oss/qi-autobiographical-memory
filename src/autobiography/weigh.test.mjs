import test from 'node:test';
import assert from 'node:assert/strict';
import { weigh, recallStatements, recall, project } from './index.mjs';
import { observeReading, fitReading, studyReading } from './calibration.mjs';

const day = i => new Date(Date.UTC(2032, 2, i)).toISOString();
const item = (i, text, options = {}) => ({ id: String(i), text, scope: 'test', speaker: 'other',
  kind: 'speech', recordedAt: day(i), ...options });
const q = '现在莲池画室的合影还能发到街坊群里吗？';
const original = '莲池画室的合影可以发到街坊群里。';
const revised = '莲池画室改主意了，合影不要再在街坊群里发。';
const decoy = '如今墨林画室的合影可以发到街坊群里。';
const ask = (rows, question = q, options = {}, retired) =>
  weigh(rows, { scope: 'test', cues: [question], ...options }, retired);
const ids = result => result.matches.map(row => row.id);

test('similar names, a changed condition and repeated old wording do not establish permission', () => {
  const rows = [item(1, original), item(2, decoy), item(3, revised),
    ...Array.from({ length: 20 }, (_, i) => item(4 + i, original))];
  const before = structuredClone(rows);
  const x = ask(rows);
  assert.equal(x.matches[0].id, '3');
  assert.ok(!ids(x).includes('2'));
  assert.equal(x.weighing.answerSupport, 'unassessed');
  assert.equal(x.weighing.repeats, 20);
  assert.equal(x.matches[0].reading.changeWords, true);
  assert.equal(x.matches[0].reading.restrictionWords, true);
  assert.equal(x.matches[0].current, true);
  assert.deepEqual(ask([...rows].reverse()), x);
  assert.deepEqual(ids(ask(rows, q, { knownAt: day(1) })), ['1']);
  assert.ok(ids(ask(rows, '最初莲池画室的合影发到街坊群是怎么说的？')).includes('1'));
  const timeline = ask(rows, '莲池画室的合影发到街坊群里，前后说法有什么不同？');
  assert.equal(timeline.weighing.history, true);
  assert.ok(ids(timeline).includes('3') && timeline.matches.some(r => r.text === original));
  assert.equal(project(rows, { scope: 'test' }).length, rows.length);
  assert.deepEqual(rows, before);
});

test('the name Art does not occur in apart, and imagined alternatives are not new instructions', () => {
  const rows = [
    item(1, 'You can share the Bright studio portrait with your classmates.'),
    item(2, 'The Art studio has changed its rule. Do not share the portrait.'),
    item(3, 'Imagine if the Bright studio banned sharing its portrait.'),
    item(4, 'The Bright studio portrait is no longer for classmates.', { frame: 'dreamed' })
  ];
  const part = 'Apart from the poster, can I still share the Bright studio portrait with my classmates?';
  const x = ask(rows, part);
  assert.ok(!ids(x).includes('2'));
  assert.ok(ids(x).includes('1'));
  for (const a of x.matches) if (a.id !== '1') assert.equal(a.reading.possible, true);
  assert.deepEqual(ids(ask(rows, part, { basisFrame: 'dreamed' })), ['4']);
  assert.equal(ask([item(1, original), item(2, '假如莲池画室改主意了，合影不能在街坊群里发。')]).matches[0].id, '1');
});

test('a second pass keeps the type of every statement, even if priorities change', () => {
  const rows = [item(1, '旧版海岸灯塔的熄灯约定是二十三点。'), item(2, '海岸灯塔的熄灯约定已改为二十一点。'),
    item(3, '海岸灯塔前可以停车。')];
  const question = '海岸灯塔目前的熄灯约定是什么？';
  const x = ask(rows, question, { withStatements: true });
  const y = recallStatements(rows, { scope: 'test', cues: [question] });
  assert.ok(x.total >= 2);
  assert.equal(x.matches[0].id, '2');
  assert.equal(x.mode, 'weigh');
  assert.deepEqual(x.statements, y.statements);
  for (const row of x.matches) assert.deepEqual(row, y.matches.find(r => r.id === row.id));
  for (const withStatements of [true, undefined]) {
    const opts = withStatements ? { withStatements } : {};
    const a = ask(rows, question, opts), b = [];
    for (let offset = 0; offset !== null;) {
      const page = ask(rows, question, { ...opts, limit: 1, offset });
      b.push(...ids(page));
      offset = page.nextOffset;
    }
    assert.deepEqual(b, ids(a));
    assert.throws(() => ask(rows, question, { ...opts, offset: a.total }), RangeError);
  }
});

test('a question is not a promise. An explicit denial one turn later still matters', () => {
  const first = item(1, '你答应照看蓝桥的小猫了吗？');
  const question = '谁答应照看蓝桥的小猫？';
  const rows = [first, item(2, '蓝桥的小猫上周六出生。'), item(3, '没有。', { speaker: 'self' })];
  assert.equal(ask(rows, question).weighing.missingAct, true);
  assert.deepEqual(ids(ask(rows, question)), []);
  assert.deepEqual(ids(ask(rows, question, { withStatements: true })), []);
  const reply = item(4, '没有。', { replyTo: first.id, speaker: 'self' });
  const x = ask([...rows, reply], question, { speaker: 'self', withStatements: true });
  assert.deepEqual(ids(x), ['4']);
  assert.equal(x.matches[0].via, 'answerTurn');
  assert.equal(x.matches[0].question.id, '1');
  assert.ok(x.matches[0].flags.includes('negative'));
  assert.deepEqual(ids(ask([{ ...first, state: 'withdrawn' }, reply], question, { withStatements: true })), []);
  assert.deepEqual(ids(ask([first, reply], question,
    { from: day(3), clock: 'recorded', withStatements: true })), []);
});

test('no synthetic revision paths through a retired, disputed, foreign or hidden statement', () => {
  const old = item(1, original, { kind: 'judgment' });
  const head = item(2, '从此只叫白帆。', { kind: 'judgment', revises: '1' });
  assert.throws(() => ask([old, head, item(3, revised, { scope: 'elsewhere' })]), /LEDGER_SCOPE/);
  const rows = [old, head, item(4, revised, { kind: 'judgment', review: 'tentative' }),
    item(5, revised, { state: 'hidden' }), item(6, original, { sources: ['5'] })];
  const x = ask(rows, q, { withStatements: true });
  assert.deepEqual(ids(x), ['2']);
  assert.equal(x.matches[0].via, 'successor');
  for (const opt of [{}, { withStatements: true }]) {
    assert.equal(ask(rows, q, opt, new Set(['2'])).total, 0);
    assert.equal(ask(rows, q, { ...opt, speaker: 'self' }).total, 0);
    assert.equal(ask([old, { ...head, state: 'withdrawn' }], q, opt).total, 0);
    assert.deepEqual(ids(ask(rows, q, { ...opt, knownAt: day(1) })), ['1']);
    assert.equal(ask([item(1, '无关的白帆', { cues: [original] })], q, opt).total, 0);
  }
  assert.throws(() => ask(rows, q, {}, ['2']), TypeError);
});

test('literal symbols, generic advice and long sentences do not license stronger claims', () => {
  const rows = [item(1, '手册 v1.22 说明颜色改成浅绿。'), item(2, '手册 v1.2 说明颜色为浅黄。')];
  assert.deepEqual(ids(ask(rows, '手册 v1.2 说明的颜色？')), ['2']);
  const x = ask([item(1, '放映厅旁的放映机是灰色的。')], '放映机冒烟了怎么办？', { withStatements: true });
  assert.equal(x.weighing.missingSituation, true);
  assert.equal(x.total, 0);
  const long = item(1, '莲池画室的合影' + '夜'.repeat(645));
  assert.equal(ask([long]).weighing.long, 1);
  assert.equal(ask([long]).total, 0);
  assert.equal(recall([long], { mode: 'find', scope: 'test', cues: ['莲池'] }).total, 1);
});

test('only an explicit and scoped opt-in can request a second reading', () => {
  const rows = [item(1, original)];
  for (const bad of [{ mode: 'statements' }, { withStatements: false }, { withStatements: 1 }, { checks: ['莲池'] },
    { checks: undefined }, { cues: [q, q] }, { speaker: 'all' }, { currentOnly: false }, { weights: [] }, { threshold: 2 }])
    assert.throws(() => ask(rows, q, bad));
  assert.throws(() => recallStatements(rows, { scope: 'test', cues: [q], withStatements: true }));
  let touched = false;
  assert.throws(() => weigh(rows, { scope: 'test', cues: [q], get withStatements() { touched = true; } }));
  assert.equal(touched, false);
});

test('learning uses explicit labels in an isolated exercise, never changes a live read', () => {
  const rows = [item(1, original), item(2, revised)];
  const initial = ask(rows);
  const example = { group: 'exercise.A', view: observeReading(q, [original, revised, decoy]), wanted: [1], forbid: [0] };
  assert.doesNotMatch(JSON.stringify(example.view), /莲池|画室|条件|合影/u);
  const training = [example];
  const next = { ...example, group: 'exercise.B',
    view: observeReading('Can I still use the side entrance?', ['The side entrance can be used.',
      'Do not use the side entrance anymore.', 'The pond is open.']) };
  const trial = studyReading(training, [next], { penalty: 2 });
  assert.deepEqual(trial.weights, fitReading(training));
  assert.equal(trial.questions, 1);
  assert.equal(trial.weights.length, 17);
  assert.ok(trial.weights.every(Number.isFinite));
  assert.throws(() => studyReading(training, [example]), /OVERLAP/);
  assert.throws(() => fitReading([{ ...example, missing: 1 }]), /INPUT/);
  for (const extra of [{ wanted: [0] }, { forbid: [1] }, { forbid: [90] }, { wanted: [1, 1] }, { group: '' }])
    assert.throws(() => fitReading([{ ...example, ...extra }]), /INPUT/);
  assert.throws(() => studyReading(training, [next], { threshold: Infinity }));
  assert.throws(() => studyReading(training, [next], { penalty: 0 }));
  assert.deepEqual(ask(rows), initial);
});

test('a change of pickup time in the next sentence does not revoke a photo agreement', () => {
  const extra = '莲池画室的合影可以发到街坊群里。取件时间改为三点，大家不要迟到。';
  const rows = [item(1, original), item(2, extra), item(3, decoy)];
  const x = ask(rows);
  assert.ok(ids(x).includes('1'));
  const next = x.matches.find(r => r.id === '2');
  assert.equal(next.text, extra);
  assert.equal(next.reading.changeWords, false);
  assert.equal(next.reading.restrictionWords, false);
  assert.equal(x.weighing.setAside, 0);
  const query = '谁答应照看蓝桥的小猫？';
  const cases = [item(1, '蓝桥的小猫在花园。我答应了去洗车。')];
  assert.equal(ask(cases, query).weighing.missingAct, true);
});

test('neither another speaker nor an earlier change can set aside a distinct later reply', () => {
  const self = item(1, original, { speaker: 'self' });
  const other = item(2, revised);
  assert.ok(ids(ask([self, other, item(3, decoy)])).includes('1'));
  const later = item(4, '莲池画室的合影又可以发到街坊群里了。');
  const rows = [item(1, original), other, item(3, decoy), later];
  for (const order of [rows, [...rows].reverse()]) {
    const x = ask(order);
    assert.ok(ids(x).includes('2') && ids(x).includes('4'));
    assert.equal(x.weighing.answerSupport, 'unassessed');
    assert.deepEqual(ids(ask(order, q, { knownAt: day(2) })).sort(), ['1', '2']);
  }
});

test('many competing names disable automatic name exclusion in the entire pool', () => {
  const many = Array.from({ length: 44 }, (_, i) => 'Name' + String.fromCharCode(97 + (i % 26)) +
    String.fromCharCode(97 + Math.floor(i / 26)) + ' studio.').join(' ');
  const rows = [item(1, 'I will keep the Elm studio poster. ' + many),
    item(2, 'I will keep the Oak studio poster.')];
  const x = ask(rows, 'Who will keep the Elm studio poster?');
  assert.equal(x.weighing.crowded, true);
  assert.equal(x.weighing.different, 0);
  assert.ok(ids(x).includes('1'));
});

test('a promise word elsewhere cannot turn a suggestion or a different answer into the promise', () => {
  const question = '谁答应去南坪取那一捆木料？', opts = { withStatements: true };
  const q = item(1, '你去南坪取那一捆木料吗？');
  const r = item(2, '我答应去书房整理报纸。', { speaker: 'self', replyTo: '1' });
  const yes = item(3, '我没答应去南坪取那一捆木料。');
  const suggestion = item(4, '去南坪取那一捆木料可以骑车。');
  const rows = [q, r, yes, suggestion];
  const found = ask(rows, question, opts);
  assert.deepEqual(ids(found), ['3']);
  assert.deepEqual(found.matches[0].flags.includes('negative'), true);
  assert.equal(found.statements.direct, 1);
  assert.equal(found.statements.replies, 0);
  assert.equal(found.statements.unmatched, 2);
  assert.equal(found.statements.answerSupport, 'unassessed');
  const broad = recallStatements(rows, { scope: 'test', cues: [question] });
  assert.equal(broad.total, 3);
  assert.ok(!('unmatched' in broad.statements));
  for (const text of ['我答应了。', '没答应。']) {
    const reply = { ...r, text };
    const result = ask([q, reply], question, opts);
    assert.deepEqual(ids(result), ['2']);
    assert.equal(result.matches[0].via, 'answerTurn');
    assert.equal(result.matches[0].question.id, '1');
    assert.equal(ask([q, item(2, text, { speaker: 'self' })], question, opts).total, 0);
    assert.equal(ask([q, reply], question, opts, new Set(['1'])).total, 0);
  }
});

test('a matching old wording stays behind an unbroken, readable chain', () => {
  const question = '谁同意把西屋留给读书会？', opts = { withStatements: true };
  const a = item(1, '大家同意把西屋留给读书会。');
  const b = item(2, '把西屋留给读书会的事还得再想。', { revises: '1' });
  const c = item(3, '我改主意了。', { revises: '2' });
  for (const rows of [[a,b], [c,a,b], [a,b,c]]) {
    const hit = ask(rows, question, opts);
    assert.deepEqual(ids(hit), [String(rows.length)]);
    assert.equal(hit.matches[0].via, 'successor');
    assert.equal(hit.matches[0].fromVersion, '1');
    assert.equal(hit.statements.successors, 1);
    assert.equal(hit.statements.direct, 0);
    assert.equal(hit.statements.unmatched, 0);
  }
  assert.deepEqual(ids(ask([c,b,a], question, { ...opts, knownAt: day(1) })), ['1']);
  for (const omit of ['1', '2', '3']) {
    assert.equal(ask([a,b,c], question, opts, new Set([omit])).total, 0);
    assert.equal(ask([a,b,c].map(x => x.id === omit ? { ...x, state: 'hidden' } : x), question, opts).total, 0);
  }
  assert.equal(ask([a,b,c], question, { ...opts, from: day(2), clock: 'recorded' }).total, 0);
  assert.equal(ask([a, { ...b, review: 'tentative' }, c], question, opts).total, 0);
  // A dangling c cannot revise a. The readable, independent a is still current.
  assert.deepEqual(ids(ask([a,c], question, opts)), ['1']);
});

test('a shared name alone cannot supply a different incident in a reply, revision or direct match', () => {
  for (const [question, match, other] of [
    ['旧巷尽头的木门掉漆了怎么办？', '旧巷尽头的木门掉了漆', '旧巷尽头的木门坏了锁'],
    ['The wooden door is stuck, what should I do?', 'The wooden door is stuck', 'The wooden door is dirty'],
  ]) {
    const opts = { withStatements: true };
    const a = item(1, other + '。'), b = item(2, '改找管理员。', { revises: '1' });
    const c = item(3, other + '?'), d = item(4, 'Ask Jo.', { speaker: 'self', replyTo: '3' });
    const right = [item(5, match + '。'), item(6, match + '。')];
    const rows = [a,b,c,d,...right,item(7,other + '。')];
    const all = ask(rows, question, opts);
    assert.deepEqual(ids(all).sort(), ['5','6']);
    assert.equal(all.statements.unmatched, 3);
    assert.equal(all.statements.direct, 2);
    assert.equal(all.statements.replies + all.statements.successors + all.statements.related, 0);
    const second = ask(rows.slice().reverse(), question, { ...opts, limit: 1, offset: 1 });
    assert.deepEqual(second.matches, all.matches.slice(1));
    assert.deepEqual(second.statements, all.statements);
    assert.deepEqual(ids(ask([{ ...a, text: match + '。' },b], question, opts)), ['2']);
    assert.deepEqual(ids(ask([{ ...c, text: match + '?' },d], question, opts)), ['4']);
    assert.equal(ask([a,b], question, opts).total, 0);
  }
});

test('the matching sentence may occur later in a message, without rewriting that message', () => {
  const question = '谁答应到南岸把灯架拿回来？';
  const text = '到南岸把灯架拿回来可不容易。我没答应拿回来。';
  const result = ask([item(1,text)],question,{ withStatements: true });
  assert.deepEqual(ids(result), ['1']);
  const [{ window, via }] = result.matches;
  assert.equal(via, 'statement');
  assert.equal(text.slice(window.start, window.end).trim().startsWith('我没答应'), true);
  assert.equal(result.matches[0].text, text);
});

test('cross-clause wording gets a caution without erasing a denial or changing a source', () => {
  const opts = { withStatements: true };
  for (const [question, mixed, one] of [
    ['谁答应照看园里的杏树？', '我答应照看那间小屋，杏树的事他没说。', '那天夜里，我没答应照看园里的杏树。'],
    ['Who agreed to check the lanterns?', 'We agreed to check the gate while Jo found the lanterns.', 'At noon, Kim agreed to check the lanterns.'],
  ]) {
    const earlier = item(1, mixed);
    const changed = item(2, '更正。Correction.', { revises: '1' });
    const direct = ask([earlier], question, opts);
    assert.ok(direct.matches[0].flags.includes('split'));
    assert.equal(direct.matches[0].text, mixed);
    const version = ask([earlier, changed], question, opts);
    assert.equal(version.matches[0].via, 'successor');
    assert.equal(version.matches[0].fromVersion, '1');
    assert.ok(version.matches[0].flags.includes('split'));
    assert.equal(version.matches[0].text, changed.text);
    assert.equal(ask([earlier, changed], question, opts, new Set(['1'])).total, 0);
    assert.ok(!ask([item(1, one)], question, opts).matches[0].flags.includes('split'));
    const broad = recallStatements([earlier], { scope: 'test', cues: [question] });
    assert.ok(!broad.matches[0].flags.includes('split'));
  }
});

test('the same reply can refer to two different questions. Check the pointer before grouping', () => {
  const a = item(1, '周六的书店分享会定下来了吗？');
  const b = item(2, '周日的书店分享会定下来了吗？');
  const c = item(3, '取消了。', { speaker: 'self', replyTo: '1' });
  const d = item(4, c.text, { speaker: 'self', replyTo: '2' });
  const rows = [a,b,c,d], before = structuredClone(rows);
  const query = '周六的书店分享会取消了吗？';
  for (const extra of [{}, { withStatements: true }]) {
    const options = { ...extra, speaker: 'self' };
    const chosen = ask(rows, query, options);
    assert.deepEqual(ids(chosen), ['3']);
    assert.equal(chosen.weighing.different, 1);
    assert.equal(chosen.weighing.repeats, 0);
    assert.equal(chosen.weighing.answerSupport, 'unassessed');
    const [hit] = chosen.matches;
    assert.equal(hit.replyTo, '1');
    assert.equal(hit.text, c.text);
    if (extra.withStatements) {
      assert.equal(chosen.statements.replies, 1);
      assert.equal(hit.question.id, '1');
    } else {
      assert.equal(hit.reading.fromQuestion, true);
      assert.equal(hit.question, undefined);
    }
    assert.deepEqual(chosen, ask([d,c,b,a], query, options));
    assert.deepEqual(ids(ask([b,d], query, options)), []);
    if (extra.withStatements) {
      const onlyQuestions = ask([a,b], query, extra);
      assert.deepEqual(onlyQuestions.statements.leads, ['1']);
      assert.equal(onlyQuestions.total, 0);
    }
    assert.deepEqual(ids(ask([a,b,c,{ ...d, text:'还没取消。' }], query, options)), ['3']);
    assert.deepEqual(ids(ask(rows, '周日的书店分享会取消了吗？', options)), ['4']);
    assert.deepEqual(ids(ask(rows, query, options, new Set(['1']))), []);
    assert.deepEqual(ids(ask(rows, query, { ...options, clock:'recorded', from:day(2) })), []);
    assert.deepEqual(ids(ask([a,b,c,d], query, { ...options, knownAt:day(3) })), ['3']);
    const both = ask(rows, '周六的书店分享会和周日的书店分享会取消了吗？', options);
    assert.deepEqual(ids(both).sort(), ['3','4']);
    assert.equal(both.weighing.repeats, 0);
  }
  assert.deepEqual(rows, before);
  assert.deepEqual(ids(recallStatements(rows, { scope:'test', cues:[query] })).sort(), ['3','4']);
});

test('a question cannot stand in for a reply, fill in a missing amount or give it permission', () => {
  const query = '木桥的石雕课取消了吗？';
  const q = item(1, '木桥的石雕课定下来了吗？');
  const reply = item(3, '取消了。', { speaker: 'self', replyTo: '1' });
  const also = item(2, '河边的花市还开吗？');
  for (const options of [{}, { withStatements:true }]) {
    for (const rows of [
      [q, item(3, reply.text, { speaker: 'self' })],
      [q, also, item(3, reply.text, { speaker: 'self', quotes: ['1','2'] })],
      [{ ...q, text: q.text + '几点出门？' }, reply],
      [{ ...q, text: q.text + '风'.repeat(513) }, reply],
      [q, { ...reply, speaker: 'unknown' }], [q, { ...reply, speaker: q.speaker }],
      [q, { ...reply, recordedAt: q.recordedAt }],
      [q, reply, item(4,'明天问管理员。',{ revises:'1' })],
      [{ ...q, review:'tentative' }, reply],
      [{ ...q, state:'hidden' }, reply],
    ]) assert.deepEqual(ids(ask(rows, query, options)), []);
    assert.deepEqual(ids(ask([{ ...q, text: '木桥的石雕课多少钱？三十元。' },reply],
      '木桥的石雕课多少钱？', { ...options, speaker:'self' })), []);
  }
  const same = ask([q, reply, { ...reply, id:'again', recordedAt: day(4) }], query);
  assert.equal(same.weighing.repeats, 1);
  assert.deepEqual(ids(same), ['again']);
  const standalone = item(4,'木桥的石雕课没取消。',{ speaker:'self', replyTo:'2' });
  assert.deepEqual(ids(ask([also,standalone], query)), ['4']);
});

test('a one-word answer can be checked without copying the wording of the question', () => {
  const q = item(1, '你愿意收下长廊的画吗？');
  const r = item(2, '我同意。', { speaker:'self', replyTo:'1' });
  const result = ask([q,r], '谁同意收下长廊的画？', { withStatements:true });
  assert.deepEqual(ids(result), ['2']);
  assert.equal(result.matches[0].text, r.text);
  const pair = [item(1,'Is the Blue garden show open?'), item(2,'Is the Bluebell garden show open?'),
    item(3,'Not yet.',{speaker:'self',replyTo:'1'}), item(4,'Yes.',{speaker:'self',replyTo:'2'})];
  const full = ask(pair,'Was the Blue garden show open?',{withStatements:true});
  assert.deepEqual(ids(full), ['3']);
  assert.deepEqual(full.matches[0].questionWindow, {start:0,end:pair[0].text.length});
  assert.equal(full.matches[0].via, 'answerTurn');
  assert.ok(full.matches[0].flags.includes('negative'));
});
