import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recall, project, citation, checkCitations, evidenceReceipt, checkEvidence,
} from './index.mjs';

const scope = 'reading-room';
const at = n => new Date(Date.UTC(2031, 4, 6, 8, 0, n)).toISOString();
const options = { scope };
const row = (id, time, text, extra = {}) => ({
  id, text, recordedAt: at(time), scope, kind: 'speech', speaker: 'self', ...extra,
});
const rows = [
  row('a', 0, '红色风筝送到了。', { speaker: 'other' }),
  row('b', 1, '还没验收。', { speaker: 'other' }),
  row('t', 2, '这两封来信要分开看。', { quotes: ['a', 'b'] }),
  row('s', 3, '等收件人签字。', { replyTo: 't' }),
  row('x', 4, '我决定再等等。', { kind: 'judgment', sources: ['s', 'b'], cues: ['等回信'] }),
  row('y', 5, '下午再看。', { kind: 'judgment', revises: 'x', sources: ['s'], review: 'tentative' }),
];
for (const r of rows) Object.freeze(r);
const swap = (id, fields) => rows.map(r => r.id === id ? { ...r, ...fields } : r);
const unknown = { status: 'unresolved' };

test('整组来源可跨进程比对，不保存正文，不绑定原料的文件顺序或不相关的新发言', async () => {
  const { receipt, status } = await evidenceReceipt(rows, options, ['y', 'b']);
  assert.equal(status, 'ready');
  assert.deepEqual(receipt.ids, ['b', 'y']);
  assert.deepEqual(Object.keys(receipt), ['ids', 'tag']);
  assert.match(receipt.tag, /^v1\.[a-f0-9]{64}$/);
  assert.deepEqual((await evidenceReceipt(rows.toReversed(), options, ['b', 'y'])).receipt, receipt);
  const plus = [...rows, row('free', 0, '新线索')].toReversed().map(r => Object.fromEntries(Object.entries(r).reverse()));
  const outcome = await checkEvidence(plus, options, JSON.parse(JSON.stringify(receipt)));
  assert.deepEqual(outcome, { status: 'matched', entries: [
    { id: 'b', current: true }, { id: 'y', current: true, review: 'tentative' },
  ] });
  assert.deepEqual(await checkEvidence(rows, options, { ...receipt, ids: ['b'] }), unknown);
  assert.deepEqual(await checkEvidence(rows, options, { ...receipt, ids: ['y', 'b', 't'] }), unknown);
  assert.deepEqual(await checkEvidence(rows, { scope, knownAt: at(4) }, receipt), unknown);
  const other = rows.map(r => ({ ...r, scope: 'other' }));
  assert.deepEqual(await checkEvidence(other, { scope: 'other' }, receipt), unknown);
});

test('末句逐字相同，引用被换、依据转接、说话方或旧版发生变化时整组暂缓', async () => {
  const { receipt } = await evidenceReceipt(rows, options, ['y', 'a']);
  const c = citation(project(rows, options).at(-1));
  for (const changed of [
    swap('a', { text: '红色风筝没送到。' }), swap('b', { speaker: 'self' }),
    swap('b', { recordedAt: at(0) }), swap('b', { occurredAt: at(0) }),
    swap('t', { quotes: ['b', 'a'] }), swap('s', { replyTo: 'a' }),
    swap('x', { sources: ['b'] }), swap('x', { text: '我改变想法了。' }),
    swap('x', { cues: ['留到明天'] }), swap('x', { episode: 'elsewhere' }),
    swap('y', { sources: ['t'] }), swap('y', { review: 'inherited' }),
  ]) {
    assert.equal(checkCitations(changed, options, [c]).status, 'verbatim');
    assert.deepEqual(await checkEvidence(changed, options, receipt), unknown);
  }
  for (const restricted of [swap('b', { state: 'hidden' }), swap('s', { state: 'withdrawn', text: '' }),
    rows.filter(r => r.id !== 'a')]) {
    assert.deepEqual(await checkEvidence(restricted, options, receipt), unknown);
    assert.deepEqual(await evidenceReceipt(restricted, options, ['y', 'a']), unknown);
  }
});

test('原先的依据还在，后来更正需要重新看。新的末版不能让旧版本冒充现状', async () => {
  const { receipt } = await evidenceReceipt(rows, options, ['x', 's', 'y']);
  const later = [...rows, row('s2', 8, '已签字了。', { revises: 's' }),
    row('y2', 9, '我明天再去。', { kind: 'judgment', revises: 'y', sources: ['s2'] })];
  const after = await checkEvidence(later, options, receipt);
  assert.deepEqual(after, { status: 'matched', entries: [
    { id: 's', current: false },
    { id: 'x', current: false, basisChanged: true },
    { id: 'y', current: false, basisChanged: true, review: 'tentative' },
  ] });
  const then = await checkEvidence(later, { scope, knownAt: at(5) }, receipt);
  assert.deepEqual(then.entries.map(e => [e.current, !!e.basisChanged]), [[true, false], [false, false], [true, false]]);
  later.at(-1).state = 'hidden';
  assert.deepEqual(await checkEvidence(later, options, receipt), after);
  later[0] = { ...later[0], state: 'withdrawn' };
  assert.deepEqual(await checkEvidence(later, { scope, knownAt: at(5) }, receipt), unknown);
});

test('不从来路不明的数组或属性读查询值。发出和核对期间修改传入对象不会换题', async () => {
  let reads = 0;
  const getter = () => { reads++; return '风筝'; };
  const array = Object.defineProperty(['a'], 0, { get: getter });
  const iterator = Object.assign(['风筝'], { [Symbol.iterator]: getter });
  const sparse = new Array(1);
  const hidden = Object.defineProperty(['风筝'], 0, { enumerable: false });
  for (const cues of [array, iterator, sparse, hidden]) {
    assert.throws(() => recall(rows, { scope, cues }), { code: 'QUERY' });
    assert.throws(() => recall(rows, { scope, mode: 'revisit', cues: ['风筝'], checks: cues }), { code: 'QUERY' });
    assert.throws(() => project(swap('x', { cues }), options), { code: 'LEDGER_ARRAY' });
    assert.deepEqual(await evidenceReceipt(rows, options, cues), unknown);
  }
  const ids = ['y'];
  const issuing = evidenceReceipt(rows, options, ids);
  ids[0] = 'b';
  const { receipt } = await issuing;
  assert.deepEqual(receipt.ids, ['y']);
  for (const bad of [null, [], { ...receipt, extra: true }, { ...receipt, ids: array },
    { ...receipt, ids: ['y', 'y'] }, { ...receipt, tag: 'v1.' + 'a'.repeat(64) },
    Object.defineProperty({ ...receipt }, 'tag', { get: getter })]) {
    assert.deepEqual(await checkEvidence(rows, options, bad), unknown);
  }
  const checking = checkEvidence(rows, options, receipt);
  receipt.ids[0] = 'b';
  receipt.tag = '';
  assert.equal((await checking).entries[0].id, 'y');
  assert.equal(reads, 0);
});

test('同祖先被多次引用只遍历一次。超过上限不发半张凭据，原读取仍可用', async () => {
  const graph = [];
  for (let i = 0; i < 1025; i++) graph.push(row(String(i), i, '归档', {
    sources: i > 1 ? [String(i - 2), String(i - 1)] : i ? ['0'] : [],
  }));
  const issued = await evidenceReceipt(graph, options, ['1023']);
  assert.equal(issued.status, 'ready');
  assert.equal((await checkEvidence(graph, options, issued.receipt)).status, 'matched');
  assert.deepEqual(await evidenceReceipt(graph, options, ['1024']), unknown);
  assert.equal(recall(graph, { scope, id: '1024', mode: 'basis' }).total, 1025);
  assert.deepEqual(await evidenceReceipt(rows, options, ['a', 'a']), unknown);
  assert.deepEqual(await evidenceReceipt(rows, options, []), unknown);
});

test('The declaration travels with a quotation. A receipt also checks labels beyond that row', async () => {
  const a = row('alpha', 0, '纸上有一只鹭。', { frame: 'imagined' });
  const b = row('beta', 1, '纸上有一只鹭。', { frame: 'recalled', sources: ['alpha'] });
  const raw = [a, b], [first, second] = project(raw, options);
  const quote = citation(second);
  assert.equal(quote.frame, 'recalled');
  assert.equal(quote.basisFrame, 'mixed');
  assert.equal(citation(first).basisFrame, 'imagined');
  const { receipt } = await evidenceReceipt(raw, options, ['beta']);
  const entry = { id: 'beta', current: true, frame: 'recalled', basisFrame: 'mixed' };
  assert.deepEqual(await checkEvidence(raw, options, receipt), { status: 'matched', entries: [entry] });
  assert.deepEqual(checkCitations(raw, options, [quote]), { status: 'verbatim', entries: [entry] });
  const unframed = { ...quote };
  delete unframed.frame;
  delete unframed.basisFrame;
  for (const item of [unframed, { ...quote, frame: 'imagined' }, { ...quote, basisFrame: 'recalled' },
    { ...quote, get id() { assert.fail(); } }, { ...quote, get frame() { assert.fail(); } }])
    assert.deepEqual(checkCitations(raw, options, [item]), { status: 'unresolved' });
  for (const change of [{ ...a, frame: 'dreamed' }, { ...a, frame: 'recalled' }, { ...a, state: 'hidden' }])
    assert.deepEqual(await checkEvidence([change, b], options, receipt), { status: 'unresolved' });
  assert.equal(checkCitations([{ ...a, frame: 'dreamed' }, b], options, [quote]).status, 'verbatim');
  assert.equal(checkCitations([{ ...a, frame: 'recalled' }, b], options, [quote]).status, 'unresolved');
  const child = row('empty', 2, '另一张纸。', { sources: ['alpha'] });
  const marks = citation(project([a, child], options)[1]);
  assert.equal(marks.basisFrame, 'unknown');
  assert.ok(!Object.hasOwn(marks, 'frame'));
  assert.equal(checkCitations([a, child], options, [marks]).status, 'verbatim');
});

test('逐字相符、凭据相符和能够沿用是三件事。只有明确依据传递待核标志', async () => {
  const data = [
    row('a', 1, '待核的风向。', { review: 'tentative' }),
    row('b', 2, '所以要推迟。', { sources: ['a'] }),
    row('c', 3, '把它记在日历里。', { sources: ['b'], kind: 'plan' }),
    row('d', 4, '明天重查。', { replyTo: 'a' }),
  ];
  const { receipt } = await evidenceReceipt(data, options, ['d', 'c']);
  const entries = [{ id: 'c', current: true, basisReview: true }, { id: 'd', current: true }];
  assert.deepEqual(await checkEvidence(data, options, receipt), { status: 'matched', entries });
  const cited = project(data, options).slice(2).map(citation);
  assert.deepEqual(checkCitations(data, options, cited), { status: 'verbatim', entries });
  const revised = [...data, row('e', 5, '风向已经确认。', { revises: 'a' })];
  assert.deepEqual((await checkEvidence(revised, options, receipt)).entries[0], { ...entries[0], basisChanged: true });
  const altered = structuredClone(data);
  delete altered[0].review;
  assert.deepEqual(await checkEvidence(altered, options, receipt), { status: 'unresolved' });
  const forged = structuredClone(data);
  forged[2].basisReview = false;
  assert.throws(() => project(forged, options));
});

test('按要求核整组现行依据，不删历史前件，不让一条合格掩盖其余项', async () => {
  const data = [
    row('f1', 1, '看到天边有白光。', { frame: 'recalled' }),
    row('f2', 2, '记下是白光。', { frame: 'recalled', kind: 'judgment', sources: ['f1'] }),
    row('f3', 3, '夜里有雾。', { frame: 'recalled' }),
    row('f4', 4, '想象中的场景。', { frame: 'imagined', revises: 'f1' }),
    row('f5', 5, '这是什么时候？', { frame: 'recalled', replyTo: 'f1' }),
    row('f6', 6, '这份待查。', { frame: 'recalled', review: 'tentative' }),
    row('f7', 7, '记入计划。', { frame: 'recalled', sources: ['f6'] }),
  ];
  const then = { scope, knownAt: at(3), currentOnly: true, basisFrame: 'recalled' };
  const now = { scope, currentOnly: true, basisFrame: 'recalled' };
  const ids = ['f2', 'f3'];
  const issued = await evidenceReceipt(data, then, ids);
  assert.equal(issued.status, 'ready');
  assert.deepEqual(issued, await evidenceReceipt(data, options, ids));
  assert.equal((await checkEvidence(data, then, issued.receipt)).status, 'matched');
  const no = { status: 'unresolved' };
  assert.deepEqual(await checkEvidence(data, now, issued.receipt), no);
  assert.deepEqual(await evidenceReceipt(data, now, ids), no);
  const cites = project(data, options).slice(1, 3).map(citation);
  assert.equal(checkCitations(data, then, cites).status, 'verbatim');
  assert.deepEqual(checkCitations(data, now, cites), no);
  for (const id of ['f1', 'f2', 'f4', 'f6', 'f7']) {
    const ordinary = await evidenceReceipt(data, options, [id]);
    assert.equal(ordinary.status, 'ready');
    assert.deepEqual(await checkEvidence(data, now, ordinary.receipt), no);
    assert.deepEqual(await evidenceReceipt(data, now, [id]), no);
  }
  for (const [id, opts] of [['f4', { scope, currentOnly: true, basisFrame: 'imagined' }], ['f5', now]]) {
    const { receipt } = await evidenceReceipt(data, opts, [id]);
    assert.equal((await checkEvidence(data, opts, receipt)).status, 'matched');
    const missing = data.map(r => r.id === 'f1' ? { ...r, text: '', state: 'withdrawn' } : r);
    assert.deepEqual(await checkEvidence(missing, opts, receipt), no);
  }
  for (const bad of [{ currentOnly: 'true' }, { basisFrame: null }, { current: true },
    { get currentOnly() { assert.fail('getter must not run'); } }]) {
    const opt = Object.defineProperties({ scope }, Object.getOwnPropertyDescriptors(bad));
    assert.throws(() => checkCitations(data, opt, cites), { code: 'LEDGER_FIELD' });
    await assert.rejects(checkEvidence(data, opt, issued.receipt), { code: 'LEDGER_FIELD' });
    await assert.rejects(evidenceReceipt(data, opt, ids), { code: 'LEDGER_FIELD' });
  }
});
