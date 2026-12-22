import test from 'node:test';
import assert from 'node:assert/strict';
import { recallStatements, recall, evidenceReceipt, checkEvidence } from './index.mjs';

const day = n => new Date(Date.UTC(2033, 2, n, 2, 0, 0)).toISOString();
const msg = (id, text, props = {}) => ({ id: String(id), scope: 'desk', kind: 'speech', speaker: 'other',
  recordedAt: day(Number(id)), text, ...props });
const book = (id, text, props) => msg(id, text, { speaker: 'self', kind: 'judgment', ...props });
const ask = (rows, options = {}) => recallStatements(rows, { scope: 'desk', cues: ['谁答应照看蓝桥的小猫？'],
  checks: ['照看', '小猫'], ...options });
const ids = page => page.matches.map(x => x.id);
const cut = (r, window = r.window) => r.text.slice(window.start, window.end);

test('a question can be worth revisiting without supplying the requested statement', () => {
  const rows = [msg(1, '你答应照看蓝桥的小猫了吗？'), msg(2, '没有。', { speaker: 'self' })];
  const x = ask(rows);
  assert.deepEqual(ids(x), []);
  assert.equal(x.status, 'none');
  assert.deepEqual(x.statements.leads, ['1']);
  assert.equal(x.statements.answerSupport, 'unassessed');
  assert.ok(!JSON.stringify(x).includes(rows[0].text));
  assert.ok(!JSON.stringify(x).includes(rows[1].text));
  assert.deepEqual(ids(ask(rows, { speaker: 'self' })), []);
  assert.deepEqual(ask(rows, { speaker: 'self' }).statements.leads, []);
  assert.equal(recall(rows, { scope: 'desk', mode: 'revisit', cues: ['谁照看小猫'], checks: ['照看', '小猫'],
    sameEntry: true }).matches.length, 1);
});

test('a direct reply need not repeat the topic. Keep who said what and the denial', () => {
  const p = msg(1, '下雨了。你答应照看蓝桥的小猫了吗？');
  const r = msg(2, '没有。我说的是帮忙浇水。', { replyTo: p.id, speaker: 'self' });
  const rows = [r, p], x = ask(rows, { speaker: 'self' });
  assert.deepEqual(ids(x), ['2']);
  const [reply] = x.matches;
  assert.equal(reply.via, 'answerTurn');
  assert.equal(reply.question.id, p.id);
  assert.equal(reply.question.speaker, 'other');
  assert.equal(cut(reply.question, reply.questionWindow), '你答应照看蓝桥的小猫了吗？');
  assert.equal(cut(reply), '没有。');
  assert.ok(reply.flags.includes('negative'));
  assert.deepEqual(x.statements.leads, []);
  for (const prop of [{ speaker: 'other' }, { speaker: 'unknown' }, { recordedAt: p.recordedAt }]) {
    assert.deepEqual(ids(ask([p, { ...r, ...prop }])), []);
  }
  assert.equal(ask([p, r], { clock: 'recorded', from: day(2) }).total, 0);
  assert.equal(ask([p, r], { knownAt: day(1) }).total, 0);
  assert.equal(ask([{ ...p, review: 'inherited' }, r]).total, 0);
  assert.equal(ask([p, { ...r, text: '问我吗？' }]).total, 0);
});

test('neither multiple quoted sources nor multiple questions identify what a short reply addresses', () => {
  const p = msg(1, '你答应照看小猫了吗？');
  const r = msg(3, '没有。', { speaker: 'self' });
  assert.equal(ask([p, msg(2, '那天呢？'), { ...r, quotes: ['1', '2'] }]).total, 0);
  assert.equal(ask([{ ...p, text: p.text + '你带雨衣了么？' }, { ...r, replyTo: '1' }]).total, 0);
  assert.equal(ask([p, msg(2, '你确定吗？', { speaker: 'self', replyTo: '1' }), { ...r, replyTo: '2' }]).total, 0);
});

test('withdrawal and scope filter the complete question trail before counting anything', () => {
  const p = msg(1, '答应照看小猫了吗？'), r = msg(2, '没有。', { replyTo: '1', speaker: 'self' });
  for (const state of ['withdrawn', 'hidden']) {
    assert.deepEqual(ask([{ ...p, state }, r]), ask([]));
  }
  assert.deepEqual(ask([r]), ask([]));
  assert.deepEqual(ask([p, { ...r, state: 'withdrawn' }]), ask([p]));
  assert.throws(() => ask([p, { ...r, scope: 'other' }]), { code: 'LEDGER_SCOPE' });
  assert.throws(() => ask([p, p]));
});

test('a later visible or hidden revision cannot resurrect an old statement as current', () => {
  const a = book(1, '我答应照看小猫了。');
  const b = book(2, '记错了。', { revises: '1' });
  const c = book(3, '我没答应照看小猫。', { revises: '2' });
  assert.deepEqual(ids(ask([c, a, b], { knownAt: day(1) })), ['1']);
  const x = ask([c, a, b], { knownAt: day(2) });
  assert.deepEqual(ids(x), []);
  assert.equal(x.statements.previous, 1);
  assert.deepEqual(ids(ask([c, a, b])), ['3']);
  assert.deepEqual(ids(ask([c, a, b], { clock: 'recorded', to: day(1) })), []);
  assert.deepEqual(ids(ask([a, { ...b, state: 'hidden' }])), []);
  assert.deepEqual(ids(ask([a, { ...b, state: 'withdrawn' }])), []);
  assert.deepEqual(ids(ask([a, b, { ...c, review: 'tentative' }])), []);
  assert.equal(ask([a, b, { ...c, review: 'inherited' }]).statements.held, 1);
});

test('pending sources and explicitly declared frames are different from approved personal experience', () => {
  const a = msg(1, '上周。', { frame: 'imagined' });
  const b = book(2, '决定照看小猫。', { sources: ['1'], frame: 'imagined' });
  assert.equal(ask([a,b], { basisFrame: 'recalled' }).total, 0);
  assert.ok(ask([a,b]).matches[0].flags.includes('frame'));
  assert.equal(ask([{ ...a, review: 'tentative' }, b]).total, 0);
  assert.equal(ask([a,b,msg(3,'我改口了。',{ revises: '1' })]).total, 0);
});

test('checks use one original statement with UTF-16 offsets. Titles and nearby sentences cannot supply words', () => {
  const rows = [msg(1, '我照看的是花。小猫跟她住。'), msg(2, '我会照看。', { cues: ['小猫'] }),
    msg(3, '😺小猫睡了。🐈我没答应照看小猫！你说呢？')];
  const x = ask(rows);
  assert.deepEqual(ids(x), ['3']);
  assert.equal(cut(x.matches[0]), '🐈我没答应照看小猫！');
  assert.ok(x.matches[0].flags.includes('negative'));
  assert.equal(x.statements.separate, 1);
  assert.equal(x.statements.related, 0);
  assert.equal(ask([msg(1,'猫在窗前。',{ cues: ['答应照看小猫'] })]).total, 0);
});

test('question-like turns, literal uncertainty and attributed words must not silently become assent', () => {
  const rows = [msg(1, '你答应照看小猫了吗'), msg(2, '谁答应了照看小猫'), msg(3, '我不记得是否答应过照看小猫。'),
    msg(4, '听说他答应了照看小猫。'), msg(5, '我没答应照看小猫。')];
  const x = ask(rows);
  assert.deepEqual(new Set(ids(x)), new Set(['3', '4', '5']));
  assert.equal(x.statements.questions, 2);
  assert.equal(x.statements.uncertain, 1);
  assert.ok(x.matches.find(r => r.id === '4').flags.includes('indirect'));
  assert.ok(x.matches.find(r => r.id === '5').flags.includes('negative'));
  assert.ok(x.matches.every(r => r.answer === undefined));
});

test('a previous name can locate a replacement without copying the old words into the current statement', () => {
  const rows = [book(1, '蓝桥的花店门牌是十号。'), book(2, '搬到东街了。', { revises:'1' }),
    book(3, '现在叫柚子铺。', { revises: '2' })];
  const q = { scope: 'desk', cues: ['蓝桥的花店现在叫什么？'] };
  const page = recallStatements(rows, q);
  assert.deepEqual(ids(page), ['3']);
  assert.equal(page.matches[0].via, 'successor');
  assert.equal(page.matches[0].text, rows[2].text);
  assert.equal(page.matches[0].window, undefined);
  assert.equal(page.matches[0].fromVersion, '1');
  assert.equal(page.statements.direct, 0);
  assert.equal(page.statements.successors, 1);
  assert.ok(!JSON.stringify(page).includes('十号'));
  assert.deepEqual(ids(recallStatements(rows, { ...q, knownAt: day(2) })), ['2']);
  assert.deepEqual(ids(recallStatements(rows, { ...q, from:day(2), clock:'recorded' })), []);
  assert.deepEqual(ids(recallStatements(rows, { ...q, to:day(2), clock:'recorded' })), []);
  assert.deepEqual(ids(recallStatements(rows, { ...q, checks:['花店'] })), []);
  assert.deepEqual(ids(recallStatements(rows.map(r=>r.id==='3'?{...r,review:'tentative'}:r), q)), []);
  assert.deepEqual(ids(recallStatements(rows.map(r=>r.id==='3'?{...r,state:'hidden'}:r), q)), []);
  assert.deepEqual(ids(recallStatements(rows.map(r=>r.id==='1'?{...r,state:'withdrawn'}:r), q)), []);
  assert.deepEqual(ids(recallStatements(rows.map(r=>r.id==='1'?{...r,review:'inherited'}:r), q)), []);
});

test('keep ordinary speech in the absence of an explicit revision. No last-write-wins', () => {
  const rows = [msg(1, '蓝桥花店以前开到八点。'), msg(2, '蓝桥花店改为六点关门。')];
  const x = recallStatements(rows, { scope: 'desk', cues: ['蓝桥花店现在几点关门？'] });
  assert.deepEqual(new Set(ids(x)), new Set(['1','2']));
  assert.equal(x.statements.previous, 0);
  assert.equal(x.statements.successors, 0);
  assert.ok(x.matches.some(r => r.flags.includes('revision')));
  assert.ok(x.matches.every(r => !Object.hasOwn(r,'truth')));
});

test('specific details cannot be imported from a different entry, version, sentence or clause', () => {
  const q = { cues: ['红桥火车票多少钱？'], checks: ['红桥','火车票'] };
  const rows = [msg(1, '红桥火车票丢了。停车花了三十元。'), msg(2, '红桥火车票退了，门票是五十元。'),
    msg(3, '红桥火车票多少钱？'), msg(4, '五十元。'), msg(5, '红桥火车票是二十五元。')];
  const x = ask(rows, q);
  assert.deepEqual(ids(x), ['5']);
  assert.deepEqual(x.statements.forms, ['amount']);
  assert.equal(x.statements.missingForm, 2);
  assert.deepEqual(ids(ask([rows[2], { ...rows[3], speaker: 'self', replyTo: '3' }], q)), ['4']);
  assert.deepEqual(ids(ask([msg(1, '红桥火车票免费。')], q)), ['1']);
  assert.deepEqual(ids(ask([msg(1, '红桥火车票先记在账上。')], q)), []);
  assert.deepEqual(ids(ask([msg(1, '我在红桥等车。'), msg(2, '十点出发。')], {
    checks:['红桥'], cues:['红桥几点出发？'] })), []);
});

test('codes and days are not prefixes. A mention in a question cannot fill them in', () => {
  const x = ask([msg(1, '折扇 v1.12 换了纸。'), msg(2, '折扇 v1.1 换了竹子。')],
    { cues: ['折扇 v1.1 改了哪项？'], checks: ['折扇', 'v1.1'] });
  assert.deepEqual(ids(x), ['2']);
  assert.deepEqual(ids(ask([msg(1, '折扇 v1.12 换了纸。')],
    { cues: ['折扇改了哪项？'], checks: ['折扇', 'v1.1'] })), []);
  assert.deepEqual(ids(ask([msg(1, '九月三日的蓝桥花展推迟。'),msg(2, '9月2号的蓝桥花展取消。')],
    { cues: ['九月二日蓝桥花展办了吗？'], checks:['蓝桥','花展'] })), ['2']);
  const exact = recallStatements([msg(1, '折扇 v1.1 更新了吗？折扇 v1.12 变了。')],
    { scope:'desk', cues:['折扇 v1.1 改了哪项？'] });
  assert.deepEqual(ids(exact), []);
});

test('loose associations get their own label below stronger matches and cannot unlock one another', () => {
  const q = { scope: 'desk', cues: ['蓝桥花店的玻璃风铃'] };
  const rows = [msg(1, '蓝桥花店的玻璃风铃换了位置。'), msg(2, '风铃坏了。'), msg(3, '蓝桥的雨。花店卖风铃。')];
  const x = recallStatements(rows, q);
  assert.deepEqual(x.matches.map(y => y.via), ['statement', 'scattered', 'related']);
  assert.equal(x.statements.scattered, 1);
  assert.equal(x.statements.related, 1);
  assert.deepEqual(ids(recallStatements([rows[1]], q)), []);
  assert.deepEqual(ids(recallStatements([{ ...rows[0], state:'hidden' }, rows[1]], q)), []);
  assert.deepEqual(ids(recallStatements(rows,{ ...q, checks:['蓝桥','风铃'] })), ['1']);
});

test('the complete response and the question together remain independently recheckable', async () => {
  const rows = [msg(1, '请问你照看小猫吗？'), msg(2, '我没时间。', { replyTo:'1',speaker:'self' })];
  const id = ask(rows).matches[0].id;
  const opts = { scope:'desk', currentOnly: true };
  const { receipt } = await evidenceReceipt(rows, opts, [id]);
  assert.equal((await checkEvidence(rows.toReversed(), opts, receipt)).status, 'matched');
  const swapped = [{...rows[0],text:'请问你照看小猫了吗？'},rows[1]];
  assert.notEqual((await checkEvidence(swapped, opts, receipt)).status, 'matched');
  assert.equal((await checkEvidence([{ ...rows[0], state:'hidden' },rows[1]],opts,receipt)).status, 'unresolved');
});

test('deterministic pagination over statements, including ties. Does not change the records', () => {
  const rows = Array.from({ length: 90 }, (_,i) => msg(i+1, '负责照看小猫的是第'+i+'班。',{recordedAt:day(i%3+1)}));
  const before = JSON.stringify(rows);
  const all = ask(rows,{limit:100}), paged=[];
  for (let offset = 0; offset !== null;) {
    const page = ask(rows.toReversed(), { limit: 7, offset });
    assert.deepEqual(page.statements, all.statements);
    paged.push(...page.matches);
    offset = page.nextOffset;
  }
  assert.equal(all.total, rows.length);
  assert.deepEqual(paged, all.matches);
  assert.equal(JSON.stringify(rows),before);
  assert.throws(() => ask(rows,{offset:90}),/STATEMENT_OFFSET/);
});

test('do not treat a technical cutoff as a negative answer or use an incomplete clause', () => {
  const x = ask([msg(1,'我照看小猫'+'甲'.repeat(600)+'了吗？')]);
  assert.equal(x.total, 0);
  assert.equal(x.statements.tooLong, 1);
  assert.throws(() => ask([msg(1, '甲'.repeat(2_000_001))]), /STATEMENT_LIMIT/);
  const extras = Array.from({length:32769}, (_,i)=>msg(i+1, '照看小猫。'));
  assert.throws(() => ask(extras), /STATEMENT_LIMIT/);
});

test('malformed requests are rejected before reading text or expanding the scope', () => {
  for (const opt of [{ mode:'find' },{ scope: '' }, { id:'1' }, { checks: [] },{ checks: ['猫','猫'] },{ currentOnly:false },
    { cues:['?？'] },{ cues:[] },{ speaker:'invented' }, { clock:'recorded' },{ cues:['a\nb'] },
    { from:day(3), to:day(2) }, { kind:'event' }, { offset:-1 }, { limit:101 }, { across:true }])
    assert.throws(() => ask([],opt));
  let reads=0;
  const q={scope:'desk',get cues(){reads++;return ['照看小猫'];}};
  assert.throws(()=>recallStatements([],q));
  assert.equal(reads,0);
  const list=['照看小猫'];
  Object.defineProperty(list,0,{ get(){reads++;return '照看小猫';} });
  assert.throws(()=>ask([],{cues:list}));
  assert.equal(reads,0);
});

test('a trusted host can exclude retired heads without relabeling a historical change as an erasure', () => {
  const old = book(1, '月桂花店上午开门。');
  const now = book(2, '我们另找一家。', { revises: '1' });
  const options = { scope: 'desk', cues: ['月桂花店'] };
  const removed = new Set(['2']);
  assert.equal(recallStatements([old, now], options).matches[0].via, 'successor');
  assert.equal(recallStatements([old, now], options, removed).total, 0);
  assert.deepEqual(ids(recallStatements([old, now], { ...options, knownAt: day(1) }, removed)), ['1']);
  assert.throws(() => recallStatements([old, now], { ...options, retiredIds: ['1'] }));
  assert.throws(() => recallStatements([old, now], options, ['1']));
});

test('unrelated statements cannot be unlocked just because a historical term has a viable successor', () => {
  const old = book(1, '月桂花店的玻璃风铃。');
  const now = book(2, '改去北街。', { revises:'1' });
  const r = msg(3, '玻璃碎了。');
  const options = { scope:'desk', cues:['月桂花店的玻璃风铃'] };
  assert.deepEqual(ids(recallStatements([old, now, r], options)), ['2']);
  assert.equal(recallStatements([old, now, r], options).statements.related, 0);
});
