import test from 'node:test';
import assert from 'node:assert/strict';
import { recall } from './recall.mjs';
import { citation, checkCitations } from './citations.mjs';
import { assess } from './assessment.mjs';

const scope = 'example';
const at = n => new Date(Date.UTC(2030, 5, n, 2)).toISOString();
const line = (id, text, day = 1, extra = {}) => ({
  id, scope, kind: 'speech', speaker: 'self', text, recordedAt: at(day), ...extra,
});
const find = (rows, cues, opts) => recall(rows, { scope, cues, ...opts });
const path = (rows, mode, id, opts) => recall(rows, { scope, mode, id, ...opts });
const ids = result => result.matches.map(x => x.id);

test('先选与改口都保留。新版不含旧词也能追到。撤回新版不会复活旧选择', () => {
  for (const last of ['改成黑桃木。', '上次写错了。一直想要白蜡木。']) {
    const a = line('a', '打算用松木。', 1, { kind: 'judgment' });
    const b = line('b', last, 2, { kind: 'judgment', revises: 'a' });
    const rows = [b, a];
    const [past] = find(rows, ['松木'], { knownAt: at(1) }).matches;
    assert.equal(past.current, true);
    assert.equal('revision' in past, false);
    const [hit] = find(rows, ['松木']).matches;
    assert.equal(hit.current, false);
    assert.equal(hit.revision.text, last);
    assert.deepEqual(ids(path(rows, 'trace', 'b')), ['a', 'b']);
    b.state = 'withdrawn';
    assert.equal(find(rows, ['松木']).matches[0].revision, null);
    assert.equal(path(rows, 'trace', 'b').status, 'none');
    assert.doesNotMatch(JSON.stringify(path(rows, 'trace', 'a')), /白蜡木|黑桃木/);
  }
});

test('补记的事发生得早。早期档案空白不能说明当时不知情', () => {
  const report = line('r', '前天码头封航。', 3, { kind: 'report', occurredAt: at(1) });
  const plan = line('p', '明天预报封航。', 1, { kind: 'plan' });
  for (const rows of [[report], [plan, report]]) {
    const result = find(rows, ['封航'], { knownAt: at(2) });
    assert.deepEqual(ids(result), rows.length === 1 ? [] : ['p']);
    assert.deepEqual(ids(find(rows, ['封航'], { from: '2030-06-01T10:00:00+08:00', to: at(1) })), ['r']);
    assert.deepEqual(ids(find(rows, ['封航'], { from: at(2) })), []);
  }
});

test('改正一句与补充另一句用不同关系。正文和理由不会被合成第三种说法', () => {
  const a = line('a', '吃了杏子和桃子。', 1, { cues: ['酸甜'] });
  const b = line('b', '更正，只吃了桃子。', 2, { revises: 'a' });
  const c = line('c', '还喝了茶。', 2, { sources: ['a'] });
  const [hit] = find([a, b], ['酸甜']).matches;
  assert.equal(hit.via, 'cue');
  assert.equal(hit.revision.text, b.text);
  assert.deepEqual(hit.revision.cues, []);
  assert.equal(find([a, c], ['杏子']).matches[0].current, true);
  assert.deepEqual(ids(find([a, c], ['酸甜', '喝了'])), []);
});

test('发出邀请没有得到回答时，不把静默填成同意或拒绝', () => {
  const ask = line('q', '今晚同意排练吗？', 1, { speaker: 'other' });
  const reply = line('r', '同意排练。', 2, { replyTo: 'q' });
  const opts = { speaker: 'self' };
  assert.equal(find([ask], ['同意'], opts).status, 'none');
  assert.equal(find([ask, reply], ['同意'], { ...opts, knownAt: at(1) }).status, 'none');
  assert.deepEqual(ids(find([ask, reply], ['同意'], opts)), ['r']);
  // Both terms were already in the question. A generic echo is not a second joint hit.
  assert.deepEqual(ids(find([ask, reply], ['今晚', '同意'])), ['q']);
});

test('授权原话、更改意向和本次访问权各自独立。文字不能授予访问权', () => {
  const offer = line('a', '可以看速写本，到周五。', 1, { kind: 'judgment' });
  const cancel = line('b', '从现在起取消。', 2, { kind: 'judgment', revises: 'a' });
  const reminder = line('c', '我把速写本留给你保管。', 2);
  const drawing = line('d', '海边的白鲸', 2, { state: 'hidden' });
  for (const b of [cancel, reminder]) {
    const rows = [offer, b, drawing];
    const hit = find(rows, ['周五']).matches[0];
    assert.equal(hit.current, b === reminder);
    assert.deepEqual(ids(find(rows, ['白鲸'])), []);
  }
});

test('另一方转述与本人陈述冲突时，不按复述数量替本人表态', () => {
  const a = line('a', '我没答应修灯。');
  const b = line('b', '她答应修灯。', 2, { speaker: 'other', kind: 'hearsay' });
  const c = line('c', b.text, 3, { speaker: 'other', kind: 'hearsay', sources: ['b'] });
  assert.deepEqual(ids(find([a, b, c], ['修灯'])), ['c', 'b', 'a']);
  assert.deepEqual(ids(find([a, b, c], ['修灯'], { speaker: 'self' })), ['a']);
  assert.equal(find([b, c], ['修灯'], { kind: 'speech' }).status, 'none');
});

test('同物、同地或同一段经历都不够拼成同一次行为', () => {
  const a = line('a', '东站买了围巾。', 1, { episode: '旅行' });
  for (const speaker of ['self', 'other']) {
    const b = line('b', '西站也买了围巾。', 2, { episode: '旅行', speaker });
    const rows = [b, a];
    assert.deepEqual(ids(find(rows, ['围巾'], { speaker: 'self', episode: '旅行' })),
      speaker === 'self' ? ['b', 'a'] : ['a']);
    assert.equal(find(rows, ['东站', '西站']).status, 'none');
  }
});

test('自述忘了不等于撤回。真正禁用后，旧时点和近似检索都不能绕过', () => {
  const a = line('a', '深夜补过船帆。');
  const b = line('b', '昨天的事记不清了。', 2);
  const c = line('c', '船帆缝补很吃力。', 3, { kind: 'inference', sources: ['a'] });
  assert.deepEqual(ids(find([a, b, c], ['船帆'])), ['c', 'a']);
  a.state = 'hidden';
  for (const mode of ['find', 'explore']) for (const knownAt of [at(1), at(3)]) {
    assert.deepEqual(ids(find([a, b, c], ['船帆'], { mode, knownAt })), []);
    assert.deepEqual(ids(find([a, b, c], ['记不清'], { knownAt: at(3) })), ['b']);
  }
});

test('按原件回溯多步，去掉旁支，交汇处只出现一次，后撤回则整条失效', () => {
  const rows = [
    line('a', '最初的提议。', 1, { speaker: 'other' }),
    line('b', '先试试。', 2, { replyTo: 'a' }),
    line('c', '可能是雨天。', 2, { kind: 'inference', sources: ['a'] }),
    line('d', '下次带雨衣。', 3, { kind: 'reflection', sources: ['b', 'c'] }),
    line('x', '谁带伞？', 2, { replyTo: 'a' }),
  ];
  const result = path(rows, 'basis', 'd');
  assert.deepEqual(result.matches.map(x => [x.id, x.depth]), [['d', 0], ['b', 1], ['c', 1], ['a', 2]]);
  assert.deepEqual(ids(path([...rows].reverse(), 'basis', 'd', { offset: 2, limit: 2 })), ['c', 'a']);
  assert.equal(path(rows, 'basis', 'd', { knownAt: at(2) }).status, 'none');
  rows[0].state = 'withdrawn';
  assert.deepEqual(path(rows, 'basis', 'd'), path([], 'basis', 'd'));
});

test('每个原词能定位回自己的原文或线索。位置采用 UTF-16，问与答不串名', () => {
  const a = line('q', '🧭 灯塔在哪？', 1, { speaker: 'other', cues: ['旧航线'] });
  const b = line('r', '🌊 在东边。', 2, { replyTo: 'q' });
  const words = ['灯塔', '东边', '航线'];
  const [hit] = find([a, b], words).matches;
  assert.equal(hit.via, 'reply');
  assert.equal(hit.question.speaker, 'other');
  assert.equal(hit.speaker, 'self');
  assert.deepEqual(hit.locations.map(({ id, field, cue, start, end }) => {
    const row = id === 'q' ? a : b;
    return (field === 'text' ? row.text : row.cues[cue]).slice(start, end);
  }), words);
  assert.deepEqual(ids(find([a, b], words, { speaker: 'other' })), []);
});

test('探索只给候选。隐藏材料不能改变候选排序。相似度不产生引用或新判断', () => {
  const a = line('a', '在断桥边找到了那家小书店。');
  const b = line('b', '小书店搬家了。', 2);
  const hidden = line('c', '桥边小书店。', 3, { state: 'hidden' });
  const cues = ['桥边小书店'];
  assert.equal(find([a, b], cues).status, 'none');
  const explore = rows => find(rows, cues, { mode: 'explore' });
  const result = explore([a, b]);
  assert.deepEqual(ids(result), ['a', 'b']);
  assert.deepEqual(explore([b, hidden, a]), result);
  assert.ok(result.matches.every(m => m.via === 'suggestion' && !m.locations && !m.replyTo));
});

test('缺字、换署名、时间错位、引用线索或拼接都不能通过整条复核', () => {
  const a = line('a', '我没答应留下。', 1, { cues: ['告别'] });
  const b = line('b', '明天再说。', 2);
  const rows = [a, b];
  const cite = citation(find(rows, ['告别']).matches[0]);
  const other = citation(find(rows, ['明天']).matches[0]);
  const verify = (...list) => checkCitations(rows, { scope }, list);
  assert.equal(verify(cite, other).status, 'verbatim');
  for (const patch of [{ text: '我答应留下。' }, { text: '告别' }, { speaker: 'other' }, { kind: 'event' },
    { recordedAt: at(2) }, { occurredAt: at(1) }, { text: a.text + b.text }, { scope: 'another' },
    { id: 'b' }, { current: true }, { text: a.text + ' ' }]) {
    assert.deepEqual(verify(other, { ...cite, ...patch }), { status: 'unresolved' });
  }
  assert.deepEqual(verify(cite, cite), { status: 'unresolved' });
  assert.deepEqual(verify(), { status: 'unresolved' });
  assert.deepEqual(checkCitations(rows, { scope, knownAt: at(1) }, [other]), { status: 'unresolved' });
  rows.push(line('next', '我现在决定留下。', 3, { revises: 'a' }));
  assert.deepEqual(verify(cite), { status: 'historical', entries: [{ id: 'a', current: false }] });
  a.state = 'withdrawn';
  assert.deepEqual(verify(other, cite), { status: 'unresolved' });
});

test('同分分页可复现。拒绝含混请求、无效文本或不可解析的时区', () => {
  const rows = ['c', 'a', 'b'].map(id => line(id, '春风'));
  const first = find(rows, ['春风'], { limit: 2 });
  assert.equal(first.status, 'partial');
  assert.deepEqual(ids(first), ['a', 'b']);
  const last = find(rows.reverse(), ['春风'], { limit: 2, offset: first.nextOffset });
  assert.deepEqual(ids(last), ['c']);
  assert.equal(last.nextOffset, null);
  for (const opts of [{ mode: 'basis' }, { limit: 0 }, { offset: 3 }, { from: at(3), to: at(2) },
    { to: '2030-06-01' }, { from: '2030-06-31T12:00:00Z' }, { unknown: true },
    { cues: [] }, { cues: ['春风', '春风'] }, { cues: ['春风\u202e'] }, { cues: ['春风\ud800'] }]) {
    assert.throws(() => find(rows, ['春风'], opts));
  }
  assert.throws(() => find([line('a', '春风\udc00')], ['春风']));
  assert.throws(() => find([line('a\u202e', '春风')], ['春风']));
});

test('来源更新能提醒两层之后的反思。新推断、旁支、单纯对话都不自动受牵连', () => {
  const a = line('a', '以为航船停运了。');
  const b = line('b', '准备取消预订。', 2, { kind: 'plan', sources: ['a'] });
  const c = line('c', '以后提前一天打电话。', 3, { kind: 'reflection', sources: ['b'] });
  const d = line('d', '只是雾天延迟了半小时。', 4, { revises: 'a' });
  const e = line('e', '我自己去问。', 3, { replyTo: 'a' });
  const f = line('f', '明早也可能有雾。', 3, { review: 'tentative', kind: 'judgment' });
  const g = line('g', '保留预订。', 5, { revises: 'b', kind: 'plan', sources: ['d'] });
  const all = [g, f, e, d, c, b, a];
  const review = day => recall(all, { scope, mode: 'review', knownAt: at(day) });
  assert.deepEqual(ids(review(3)), ['f']);
  assert.deepEqual(ids(review(4)), ['c', 'f', 'b']);
  assert.deepEqual(ids(review(5)), ['c', 'f']);
  const [hit] = review(5).matches;
  assert.equal(hit.current, true);
  assert.equal(hit.basisChanged, true);
  assert.equal(checkCitations(all, { scope }, [citation(hit)]).entries[0].basisChanged, true);
  assert.deepEqual(ids(path(all, 'basis', 'c')), ['c', 'b', 'a']);
  a.state = 'withdrawn';
  assert.deepEqual(ids(review(5)), ['f']);
});

test('想不起原词时沿时间或明确的经历标签找。迟到补写有两种不同排序', () => {
  const rows = [line('a', '补写出发。', 4, { episode: '远行', occurredAt: at(1) }),
    line('b', '抵达。', 2, { episode: '远行', occurredAt: at(2) }),
    line('c', '回忆。', 3, { episode: '远行' }), line('d', '收信。', 3)];
  const list = opts => ids(recall(rows, { mode: 'timeline', scope, ...opts }));
  assert.deepEqual(list({ episode: '远行' }), ['b', 'c', 'a']);
  assert.deepEqual(list({ clock: 'occurred', episode: '远行' }), ['a', 'b']);
  assert.deepEqual(list({ clock: 'occurred', from: at(1), to: at(2), knownAt: at(3) }), ['b']);
  assert.deepEqual(list({ clock: 'recorded', from: at(3), to: at(3) }), ['c', 'd']);
  assert.throws(() => list({}));
  assert.throws(() => list({ from: at(1), to: at(2) }));
  assert.throws(() => list({ clock: 'recorded', episode: '远行', cues: ['抵达'] }));
});

test('一条少见的双字线索能接回口语短答，不能把提示当正文命中', () => {
  const rows = Array.from({ length: 12 }, (_, i) => line('t' + i, '今天在庭院内看书。'));
  rows[3].text = '小船回到了渡口。';
  const q = ['我们是在哪里见到小船的？'];
  assert.equal(find(rows, q).status, 'none');
  const [hit] = find(rows, q, { mode: 'explore' }).matches;
  assert.equal(hit.id, 't3');
  assert.equal(hit.via, 'suggestion');
  assert.ok(hit.terms.includes('小船'));
  const text = [line('x', 'The flight arrived last night.'), line('y', 'I saw a blue light near the gate.')];
  const hints = find(text, ['Where was the light?'], { mode: 'explore' });
  assert.equal(hints.matches[0].id, 'y');
  assert.ok(hints.matches[0].terms.includes('light'));
  assert.equal(find(text, ['light']).matches.length, 2);
});

test('固定 96 题对照，另用两个种子检查编号、顺序与干扰项依赖', () => {
  for (const seed of [731, 11, 3021]) {
    const result = assess(seed);
    assert.deepEqual(result.recall.failures, []);
    assert.equal(result.recall.totals.pairsPassed, 48);
    assert.equal(result.literal.totals.hit, 40);
    assert.equal(result.literal.totals.empty, 48);
    if (seed === 731) assert.equal(result.sha256, '867fc9c50eba423cd429edefeadfe2456ca829b9ba3228ae301403aa43fb34f8');
  }
});

function throughPages(rows, opts, limit) {
  let offset = 0;
  const all = [];
  do {
    const result = recall(rows, { ...opts, limit, offset });
    assert.equal(result.offset, offset);
    all.push(...result.matches);
    assert.ok(result.nextOffset === null || result.nextOffset === all.length);
    if (result.nextOffset === null) assert.equal(result.total, all.length);
    offset = result.nextOffset;
  } while (offset !== null);
  return all;
}

function ordinaryOrder(ordered) {
  return ordered.slice().sort((a, b) => a.usualRank - b.usualRank).map(({ usualRank, ...hit }, index) => {
    assert.equal(usualRank, index + 1);
    return hit;
  });
}

test('跨段只调既有次序。首两句、全部原话、依据、邻近、核词和通常名次逐条对照，翻页与输入顺序无关', () => {
  const story = Array.from({ length: 165 }, (_, i) => line('h' + i, [
    '潮汐几点退，潮汐表怎么查？', '潮汐表。', '潮汐表在抽屉，铜锁，白帆，渡口，栏杆，棋盘，灯塔和钥匙。',
    '潮汐表上写了四点。', '潮汐表没借出去。', '潮汐表。', '潮汐表就是潮汐表。',
  ][i % 7], 1, { episode: 'e' + Math.floor(i / 11), speaker: i % 4 ? 'self' : 'other',
    recordedAt: new Date(Date.parse(at(1)) + i * 60_000).toISOString() }));
  story[3].replyTo = 'h2';
  story[9].recordedAt = story[8].recordedAt;
  delete story[16].episode;
  const still = new Set(['h8', 'h9', 'h16', 'm']);
  story.push(line('m', '潮汐表', 2, { kind: 'judgment' }));
  const saved = structuredClone(story);
  const q = { scope, mode: 'revisit', cues: ['潮汐表几点'], checks: ['铜锁'], favor: 'self' };
  const ordinary = throughPages(story, q, 100);
  assert.equal(ordinary.length, story.length);
  assert.deepEqual(throughPages(story, { ...q, across: false }, 100), ordinary);
  const query = { ...q, across: true };
  const ranked = throughPages(story, query, 23);
  const first = recall(story, { ...query, limit: 1 });
  assert.equal(first.across.status, 'reordered');
  assert.equal(first.across.examined, 128);
  assert.equal(first.across.moved, ranked.filter((r, i) => r.usualRank !== i + 1).length);
  assert.deepEqual(first.inspection, recall(story, q).inspection);
  assert.deepEqual(ranked, throughPages(story.toReversed(), query, 7));
  assert.deepEqual(ordinaryOrder(ranked), ordinary);
  ranked.forEach((r, i) => {
    if (i < 2 || i >= 128 || still.has(r.id)) assert.equal(r.usualRank, i + 1);
  });
  assert.deepEqual(story, saved);
});

test('跨段以可读线索分段，五分钟借词与三十分钟分段两套界限独立，同刻、混合和未知不补顺序', () => {
  const row = (i, options) => line('h' + i, '纸鸢', 1, {
    episode: 'e', recordedAt: new Date(Date.parse(at(1)) + 60000 * i).toISOString(), ...options,
  });
  const ask = records => find(records, ['纸鸢'], { mode: 'revisit', across: true, limit: 100 });
  const short = [0, 30, 60].map(i => row(i));
  assert.equal(ask(short).across.windows, 1);
  assert.equal(ask(short).across.status, 'unchanged');
  assert.ok(ask(short).matches.every(x => !x.neighbors.length));
  assert.equal(ask([...short, row(91)]).across.windows, 2);
  const tied = [row(0), row(8), row(8, { id: 'variant', text: '别处' }), row(10), row(20)];
  assert.equal(ask(tied).across.windows, 2);
  assert.ok(ask(tied).matches.every((r, i) => r.id !== 'h8' || r.usualRank === i + 1));
  const witnesses = ['recalled', 'recalled', 'mixed', 'recalled', 'imagined', 'unknown', 'imagined']
    .map((frame, i) => row(i, { frame }));
  const result = ask(witnesses);
  assert.equal(result.across.windows, 4);
  assert.ok(result.matches.every((r, i) => !['mixed', 'unknown'].includes(r.frame) || r.usualRank === i + 1));
  const none = ask(short.map(({ episode, ...r }) => r));
  assert.deepEqual(none.across, { status: 'unchanged', examined: 3, windows: 0, moved: 0 });
  assert.equal(ask([]).total, 0);
  assert.equal(find(short, ['？？'], { mode: 'revisit', across: true }).across.examined, 0);
});

test('跨段先过权限、撤回、引用、截止时刻和身份。同秒漏出或旧信借到未来都算失败', () => {
  const visible = [1, 2, 3, 4].map(i => line('l' + i, '手风琴 ' + i, i, { episode: 'e' }));
  const q = { scope, mode: 'retell', across: true, cues: ['昨晚\n手风琴'], knownAt: at(5), speaker: 'self' };
  const view = recall(visible, q);
  const more = [
    line('z', '手风琴不许看。', 2, { episode: 'e', state: 'withdrawn' }),
    line('child', '手风琴也不能看。', 4, { episode: 'e', replyTo: 'z' }),
    line('late', '手风琴后来才提。', 6, { episode: 'e' }),
    line('other', '手风琴对方说的。', 2, { episode: 'e', speaker: 'other' }),
  ];
  const alien = line('alien', '手风琴别的房间。', 2, { episode: 'e', scope: 'elsewhere' });
  assert.throws(() => recall([...visible, alien], q), { code: 'LEDGER_SCOPE' });
  assert.equal(view.matches.length, 4);
  assert.deepEqual(recall(more.concat(visible), q), view);
  assert.deepEqual(recall(visible, { ...q, mode: 'revisit', cues: ['昨晚 手风琴'] }).matches, view.matches);
});

test('跨段额度耗尽完整回到普通排序，超长原话末尾仍然保留', () => {
  for (const extra of ['风'.repeat(524288), Array.from({ length: 65538 }, (_, i) => 'x' + (10000 + i)).join(' ')]) {
    const items = [1, 2, 3].map(i => line('m' + i, '纸鸢' + (i === 2 ? extra : '') + '没送。', i, { episode: 'park' }));
    const q = { mode: 'revisit' };
    const alt = find(items, ['纸鸢'], { ...q, across: true });
    assert.equal(alt.across.status, 'budget');
    assert.deepEqual(ordinaryOrder(alt.matches), find(items, ['纸鸢'], q).matches);
    assert.ok(alt.matches.every((r, i) => r.usualRank === i + 1 && r.text.endsWith('没送。')));
  }
});

test('跨段选项只接受单条整句或复述查找，不能混入别的入口或用真值字符串启用', () => {
  const q = { mode: 'revisit', cues: ['白鹭'], across: true };
  for (const bad of [{ mode: 'find' }, { mode: 'explore' }, { kind: 'judgment' }, { episode: 'b' },
    { across: 1 }, { across: null }, { across: 'true' }, { across: undefined }])
    assert.throws(() => recall([], { scope, ...q, ...bad }), { code: 'QUERY' });
  assert.throws(() => recall([], { scope, mode: 'compare', parts: [q, { cues: ['白鹤'] }] }), { code: 'QUERY' });
});

test('按旧词查判断去向。每条先列能核的末版，过去的命中不能替新正文作证', () => {
  const note = (id, text, extra = {}) => line(id, text, 1, { kind: 'judgment', ...extra });
  const ledger = [
    note('j1', '🌕纸灯配花篮'), note('j2', '天黑才点灯', { revises: 'j1', cues: ['花篮'] }),
    note('j3', '花篮配纸灯', { revises: 'j2' }), note('j4', '纸灯和花篮', { revises: 'j3' }),
    note('n1', '花篮配纸灯'), note('n2', '纸灯待定', { revises: 'n1', cues: ['考虑纸灯和花篮'], review: 'tentative' }),
    note('s1', '花篮', { cues: ['送纸灯去'] }),
    note('p1', '一起送', { cues: ['纸灯与花篮'] }), note('p2', '还在商量', { revises: 'p1' }),
    note('t1', '纸灯'), note('t2', '花篮', { revises: 't1' }), line('letter', '花篮配纸灯'),
  ];
  const q = { scope, mode: 'standing', cues: ['纸灯', '花篮'] };
  const got = recall(ledger, q);
  assert.deepEqual(ids(got), ['j4', 'n2', 's1', 'p2']);
  assert.deepEqual(got.coverage, { text: 1, cue: 1, split: 1, history: 1 });
  const [now, hint, scattered, old] = got.matches;
  assert.deepEqual(now.standing, { where: 'text', versions: 4, matching: 3, body: 3, returns: 1 });
  assert.equal(hint.review, 'tentative');
  assert.ok(hint.locations.every(loc => loc.field === 'cues' && loc.cue === 0 && loc.id === hint.id));
  assert.equal(hint.witness.id, 'n1');
  assert.equal(hint.witness.via, 'text');
  assert.equal(scattered.standing.where, 'split');
  assert.deepEqual(scattered.locations.map(x => x.field), ['cues', 'text']);
  assert.equal(old.witness.id, 'p1');
  assert.equal(old.witness.via, 'cue');
  assert.equal(old.locations, undefined);
  assert.equal(old.text, '还在商量');
  assert.equal(now.witness, undefined);
  assert.deepEqual(recall(ledger.toReversed(), q), got);
  assert.equal('standingIds' in got, false);
  for (let offset = 0; offset < got.total; offset++) {
    const page = recall(ledger, { ...q, limit: 1, offset });
    assert.deepEqual(page.matches, [got.matches[offset]]);
    assert.deepEqual(page.coverage, got.coverage);
    assert.equal(page.nextOffset, offset < 3 ? offset + 1 : null);
  }
});

test('去向从可见末版逆查。无权读后继时不复活旧版，时点、缺来源、改口依据与回执另行核实', () => {
  const root = line('j0', '纸灯', 1, { kind: 'judgment' });
  const source = line('s', '为何换了颜色');
  const changed = line('s2', '改的是花纹', 4, { revises: 's' });
  const final = line('j1', '决定换成别的', 3, { kind: 'judgment', revises: root.id, sources: ['s'] });
  const rows = [root, source, changed, final];
  const q = { scope, mode: 'standing', cues: ['纸灯'] };
  const atTime = knownAt => recall(rows, { ...q, knownAt });
  assert.equal(atTime(at(0)).total, 0);
  assert.deepEqual(ids(atTime(at(2))), ['j0']);
  const [hit] = atTime(at(3)).matches;
  assert.equal(hit.basisChanged, undefined);
  assert.equal(hit.witness.id, 'j0');
  assert.equal(hit.witness.current, false);
  assert.equal(atTime(at(4)).matches[0].basisChanged, true);
  for (const state of ['hidden', 'withdrawn']) {
    for (const id of ['j0', 'j1', 's']) {
      const input = rows.map(v => v.id === id ? { ...v, state } : v);
      const empty = recall(input, q);
      assert.equal(empty.total, 0);
      assert.deepEqual(empty.coverage, { text: 0, cue: 0, split: 0, history: 0 });
      assert.ok(!JSON.stringify(empty).includes('纸灯'));
    }
  }
  assert.equal(recall([root, final], q).total, 0);
  assert.throws(() => recall([...rows, { ...final, id: 'branch' }], q), /LEDGER_/);
});

test('只追本人明写的一条版本线。时间并列不合并同文判断，不按证据、分词或相近词串版', () => {
  const first = line('a', '纸灯', 1, { kind: 'judgment' });
  const rows = [first, { ...first, id: 'z' }, { ...first, id: 'n', text: '火光', sources: ['a'] }];
  const q = { scope, mode: 'standing', cues: ['纸灯'] };
  assert.deepEqual(ids(recall(rows, q)), ['a', 'z']);
  for (const bad of [{ cues: [] }, { cues: ['纸灯', '纸灯'] }, { cues: ['灯'] }, { cues: ['纸灯', '海浪', '火光', '星空', '小路'] },
    { kind: 'speech' }, { currentOnly: true }, { across: false }, { id: 'n' }, { speaker: 'self' }, { from: at(2) },
    { checks: ['海'] }, { since: at(1) }, { offset: 2 }, { basisFrame: 'unknown' }, { parts: [] }]) {
    assert.throws(() => recall(rows, { ...q, ...bad }), { code: 'QUERY' });
  }
});

test('retell | 引号一字之差只核本项正文，两端都要读，不动排名，也不替人认领', () => {
  const cue = '再看一遍「我答应周三寄出书稿」。';
  const texts = ['我答应周三寄出书稿', '他问“我答应周三寄出书稿”吗？', '我没答应周三寄出书稿。',
    '我答应周四寄出书稿。', '我答应周三寄书稿。', '只说周三寄出书稿', '我答应周三寄出书稿，还是我没答应周三寄出书稿？'];
  const rows = texts.map((s, i) => line('r' + i, s));
  const found = find(rows, [cue], { mode: 'retell', limit: 10 });
  const plain = find(rows, [cue], { mode: 'revisit', limit: 10 });
  const { wording, ...without } = found;
  assert.deepEqual({ ...without, mode: 'revisit' }, plain);
  assert.equal(found.matches.length, rows.length);
  assert.ok(wording);
  assert.equal(wording.length, 1);
  const [{ start, end, order, comparisons }] = wording;
  assert.equal(order, 1);
  assert.equal(cue.slice(start, end), texts[0]);
  const get = n => comparisons[found.matches.findIndex(r => r.id === 'r' + n)];
  assert.equal(get(0).exact.whole, true);
  assert.equal(get(1).exact.whole, false);
  assert.equal(get(1).exact.paired, true);
  for (const [n, before, after] of [[2, '', '没'], [3, '三', '四'], [4, '出', '']]) {
    assert.equal(get(n).exact, undefined);
    assert.equal(get(n).near.count, 1);
    const { start: a, end: b, body, cue: cut } = get(n).near;
    assert.equal(cue.slice(cut.start, cut.end), before);
    assert.equal(texts[n].slice(body.start, body.end), after);
    const restored = texts[n].slice(a, body.start) + before + texts[n].slice(body.end, b);
    assert.equal(restored, texts[0]);
  }
  assert.deepEqual(get(5), {});
  assert.ok(get(6).exact && get(6).near);
  assert.doesNotMatch(JSON.stringify(wording), /答应|周三|书稿|我没/);
});

test('retell | 不跨人、跨栏、跨问或跨版本凑出引文，核词与旧路的先后不变', () => {
  const q = '他说「风向已经转了」，我想起『旧站没有关门』。';
  const rows = [
    line('a', '我说风向已经', 1, { speaker: 'other' }),
    line('b', '转了。旧站没有', 1, { replyTo: 'a' }),
    line('c', '关门。', 2, { cues: ['风向已经转了'] }),
    line('d', '听说旧站没有关门，但风向已经转了。', 3),
  ];
  const r = find(rows, [q], { mode: 'retell', knownAt: at(2) });
  assert.ok(r.matches.length >= 2);
  assert.equal(r.wording.length, 2);
  for (const part of r.wording) assert.ok(part.comparisons.every(x => !x.exact));
  const only = find(rows, [q], { mode: 'retell', speaker: 'other' });
  assert.equal(only.matches.length, 1);
  for (const part of only.wording) assert.deepEqual(part.comparisons, [{}]);
  for (const options of [{ mode: 'revisit' }, { mode: 'retell', checks: ['风向'] },
    { mode: 'retell', checks: ['风向'], sameEntry: true }]) {
    assert.equal(find(rows, [q], options).wording, undefined);
  }
  const input = { mode: 'retell', limit: 1 };
  const list = find(rows, [q], { mode: 'retell' });
  for (let i = 0; i < list.matches.length; i++) {
    const single = find(rows, [q], { ...input, offset: i });
    assert.deepEqual(single.matches[0], list.matches[i]);
    assert.deepEqual(single.wording.map(x => x.comparisons), list.wording.map(x => [x.comparisons[i]]));
  }
});

test('retell | 空格和码点原样核。重复差位只圈段落，多处近似不选一处，长文照核原词', () => {
  const plans = [
    [' \n🌂　我记得「窗  外的落雨」。', '窗 外的落雨', v => assert.deepEqual(v, {})],
    ['“𠮷好好好好好风”', '𠮷好好好好风', v => assert.deepEqual(v.near, { count: 1, start: 0, end: 7 })],
    ['他问「旧石桥还没修好」', '旧石桥还修好。旧石桥还在修好。', v => assert.deepEqual(v.near, { count: 2 })],
    ['想起「门门门门门门」。', '门门门门门门门', v => {
      assert.equal(v.exact.count, 2); assert.equal(v.near, undefined);
    }],
    ['垂钓「山路通往茶园」', '垂钓' + '溪'.repeat(8400) + '山路通往茶园', v => {
      assert.equal(v.exact.start, 8402); assert.equal(v.exact.end, 8408);
    }],
  ];
  for (const [q, s, verify] of plans) {
    const r = find([line('p', s)], [q], { mode: 'retell' });
    const [p] = r.wording;
    assert.equal(p.start, q.search(/[「“]/u) + 1);
    verify(p.comparisons[0]);
  }
  for (const quote of ['“风浪「这么大」”', '「海面雾气」和“河边', '“风向变化」', '「 这么大片」',
    '「太小」', '「这么大\n的雨」', '"今天\\"不下雨"', '「外面风大」'.repeat(4), '「' + '海'.repeat(129) + '」']) {
    const a = find([line('a', '落日有点红')], ['落日有点红' + quote], { mode: 'retell' });
    assert.equal(a.matches.length, 1);
    assert.equal(a.wording, undefined, quote);
  }
});

test('分情形并查 · 只核同句正文。字样在提示、两次回复、别句话或另一版，不计为同句', () => {
  const parts = [{ cues: ['海边','白天'] }, { cues: ['海边','夜里'] }];
  const query = { scope, mode: 'compare', parts, sameSentence: true };
  const rows = [line('a','白天去海边。'), line('b','海边风好。白天还有事。',2),
    line('c','夜里出发。',3, { replyTo:'a' }), line('d','海边',4, { cues:['夜里'], kind:'judgment' }),
    line('e','去海边的话，我白天和夜里都可以。',5), line('f','我问「夜里去海边吗？」',6)];
  const wide = recall(rows, {scope, mode:'compare',parts});
  const result = recall(rows, query);
  assert.ok(wide.matches.some(x=>x.id==='b'));
  assert.ok(wide.matches.some(x=>x.id==='c'));
  assert.ok(wide.matches.some(x=>x.id==='d'));
  assert.deepEqual(result.parts.map(x=>x.total),[2,2]);
  assert.deepEqual(result.parts.map(x=>x.alignment.bodyOnly),[1,0]);
  assert.deepEqual(result.parts.map(x=>x.alignment.multiple),[1,1]);
  assert.deepEqual(result.parts.map(x=>x.alignment.questionMarks),[0,1]);
  assert.deepEqual(result.matches.map(x=>x.id),['e','f','a']);
  const shared=result.matches[0].hits;
  assert.deepEqual(shared.map(x=>x.sentence.also),[[2],[1]]);
  assert.ok(result.matches[1].hits[0].sentence.quotationMark);
  assert.deepEqual(recall([...rows].reverse(),query),result);
  assert.deepEqual(recall(rows,{scope,mode:'compare',parts}),wide);
  assert.deepEqual(recall(rows,{...query,knownAt:at(4)}).parts.map(p=>p.total),[1,0]);
  rows[0].state='withdrawn';
  rows[4].state='hidden';
  assert.deepEqual(recall(rows,query).matches.map(x=>x.id),['f']);
});

test('分情形并查 · 同文同来路后列，不把多次呈现当成独立意见。两句各中一问不标同句共用', () => {
  const query={scope,mode:'compare',sameSentence:true,parts:[{cues:['车站','白天']},{cues:['夜里','车站']}]};
  const rows=[line('z','白天我不去车站。夜里再去车站。')];
  for(let i=0;i<15;i++)rows.push(line('same'+i,'白天去车站吗？',2+i));
  const result=recall(rows,query);
  assert.deepEqual(result.parts.map(p=>[p.total,p.considered,p.alignment.copies]),[[16,8,14],[1,1,0]]);
  assert.equal(result.matches.filter(x=>x.id==='z').length,1);
  const target=result.matches.find(x=>x.id==='z');
  assert.deepEqual(target.hits.map(h=>[h.part,h.rank]),[[2,1],[1,2]]);
  assert.ok(target.hits.every(h=>!h.sentence.also.length));
  assert.ok(result.matches.some(x=>x.hits.some(h=>h.sentence.copy)));
  assert.deepEqual(Array.from({length:result.total},(_,offset)=>
    recall(rows,{...query,offset,limit:1}).matches[0]),result.matches);
  assert.deepEqual(recall(rows.map(r=>({...r,speaker:'other'})),
    {...query,parts:query.parts.map(p=>({...p,speaker:'self'}))}).matches,[]);
});

test('分情形并查 · 后一处短词可用，数字要核全。只接受各二至四个原词的并查', () => {
  const parts=[{cues:['海边','去海边','v1.2']},{cues:['12','白天']}];
  const q={scope,mode:'compare',sameSentence:true,parts};
  const rows=[line('a','🌛去海边 v1.2 海边。'),line('b','去海边 v1.2。',2),
    line('c','去海边 v1.20 海边。',3),line('d','白天 312 次。',4),line('e','白天 12 次。',5)];
  const result=recall(rows,q);
  assert.deepEqual(result.parts.map(x=>[x.total,x.alignment.bodyOnly]),[[1,2],[1,1]]);
  const hit=result.matches[0].hits[0];
  assert.deepEqual(hit.locations.map(p=>rows[0].text.slice(p.start,p.end)),parts[0].cues);
  assert.equal(hit.locations[1].start,2);
  assert.ok(hit.locations[0].start>=hit.locations[1].end);
  for(const bad of [{...q,sameSentence:false},{...q,sameSentence:undefined},
    {scope,cues:['海边'],sameSentence:true},...[{cues:['白天']},{mode:'revisit',cues:['白天去海边']},
      {cues:['白天','夜里','风筝','海边','时刻']},{cues:['海边','夜里'],sameSentence:true}]
      .map(p=>({...q,parts:[p,parts[1]]}))])
    assert.throws(()=>recall(rows,bad),{code:'QUERY'});
});

const rememberedPage = (selection, add = {}) => ({
  scope, mode: 'retell', fromRecord: { id: 'page', ...selection }, ...add,
});
test('从版次整句查 · 同一栏严格分早晚，旧页留在当日，后来的回复不夹带旧问', () => {
  const reason = '轮渡改走北堤';
  const page = line('page', '正文未选', 4, { kind: 'judgment', cues: ['不要选我', reason], review: 'inherited' });
  const timeline = [
    line('earlier', '上周轮渡改走北堤', 3, { speaker: 'other' }),
    line('newer', '改成东堤', 7, { speaker: 'other', revises: 'earlier' }),
    page, line('copy', '同刻轮渡改走北堤', 4),
    line('delayed', '补记轮渡改走北堤', 5, { occurredAt: at(2), replyTo: 'copy' }),
    line('tip', '更新后的理由', 6, { kind: 'judgment', revises: 'page', cues: ['换成另一句'] }),
    line('ghost', reason, 1, { state: 'withdrawn' }),
  ];
  const pick = { fromCue: 1 };
  const result = recall(timeline, rememberedPage(pick));
  assert.deepEqual(recall(timeline, rememberedPage({ ...pick, direction: 'before' })), result);
  assert.deepEqual(result.start, { id: 'page', fromCue: 1, direction: 'before', recordedAt: at(4),
    current: false, review: 'inherited' });
  const { start, ...body } = result;
  assert.deepEqual(body, find(timeline, [reason], { mode: 'retell', kind: 'speech', currentOnly: true,
    knownAt: new Date(Date.parse(at(4)) - 1).toISOString() }));
  assert.deepEqual(ids(result), ['earlier']);
  assert.doesNotMatch(JSON.stringify(result), /正文未选|不要选我|同刻|补记|更新后的|换成另一句|改成东堤/);
  const after = { ...pick, direction: 'after' };
  const query = (patch = {}) => rememberedPage(after, { knownAt: at(5), ...patch });
  const late = recall(timeline, query());
  assert.equal(late.start.direction, 'after');
  assert.equal(late.start.current, true);
  assert.deepEqual(ids(late), ['delayed']);
  assert.doesNotMatch(JSON.stringify(late), /正文未选|不要选我|同刻|上周|更新后的/);
  assert.equal(late.matches[0].question, undefined);
  assert.deepEqual(ids(recall(timeline, query({ clock: 'occurred', from: at(1), to: at(2) }))), ['delayed']);
  assert.deepEqual(ids(recall(timeline, query({ speaker: 'other' }))), []);
  assert.deepEqual(ids(recall(timeline, query({ knownAt: at(4) }))), []);
  assert.deepEqual(ids(recall(timeline, query({ checks: ['补记', '轮渡'], sameEntry: true }))), ['delayed']);
  assert.equal(recall(timeline, query({ checks: ['同刻'], sameEntry: true })).total, 0);
  for (const r of [timeline, Array.from(timeline).reverse()]) {
    assert.deepEqual(recall(r, rememberedPage(pick, { across: true })).matches.map(x => x.id), ['earlier']);
    assert.equal(recall(r, rememberedPage(pick, { knownAt: at(4) })).start.current, true);
  }
});

test('从版次整句查 · 修订、遮挡、空白、选择字段，不能退回另一段或读取属性', () => {
  const sample = line('page', '放在纸箱里', 4, { kind: 'reflection', cues: ['要查的原件'] });
  const pre = line('a', '放在纸箱里', 1);
  const rows = [pre, sample];
  const search = (patch = {}, list = rows) => recall(list, rememberedPage({}, patch));
  assert.deepEqual(ids(search()), ['a']);
  const tip = line('b', '后来另一份', 2, { revises: 'a', state: 'hidden' });
  assert.equal(search({}, [sample, pre, tip]).total, 0);
  assert.equal(search({}, [sample, pre, { ...tip, state: 'withdrawn' }]).total, 0);
  const year0 = '0000-01-01T00:00:00Z';
  assert.equal(search({}, [{ ...sample, recordedAt: year0 }, { ...pre, recordedAt: year0 }]).total, 0);
  for (const patch of [
    { fromRecord: { id: 'page', fromCue: 1 } }, { fromRecord: { id: 'missing' } },
    { fromRecord: { id: 'page', direction: 'both' } }, { fromRecord: null },
    { fromRecord: { id: 'page', fromCue: -1 } }, { fromRecord: undefined },
    { knownAt: at(3) }, { mode: 'revisit' }, { mode: 'find' }, { kind: 'judgment' },
    { currentOnly: false }, { cues: ['不要补充'] }, { cues: undefined },
    { recordedAfter: at(1) }, { scope: 'other' }, { direction: 'after' },
  ]) assert.throws(() => search(patch));
  for (const patch of [{ state: 'hidden' }, { state: 'withdrawn' }, { sources: ['missing'] }])
    assert.throws(() => search({}, [pre, { ...sample, ...patch }]));
  let reads = 0;
  const request = rememberedPage({});
  Object.defineProperty(request, 'fromRecord', { get() { reads++; return { id: 'page' }; } });
  assert.throws(() => recall(rows, request));
  assert.throws(() => search({ fromRecord: { get id() { reads++; return 'page'; } } }));
  assert.equal(reads, 0);
});

test('全文相同 · 同一句短答每一次分别列出，不吸收引号、空格、相邻问句或旧版', () => {
  const rows = [line('q', '你愿意画小船吗？'), line('x', '嗯', 2, { replyTo: 'q' }),
    line('y', '嗯', 4), line('z', '嗯', 4), line('other', '嗯', 6, { speaker: 'other' }),
    line('stop', '嗯。'), line('look', '“嗯”'), line('longer', '嗯\n好'), line('sp', ' 嗯 '),
    line('past', '嗯', 2), line('new', '不行', 4, { revises: 'past' }),
    line('j', '嗯', 2, { kind: 'judgment' }), line('hidden', '嗯', 3, { state: 'hidden' }),
    line('no', '嗯', 4, { sources: ['hidden'] }), line('end', '投票结束', 5),
    line('same', '嗯', 5), line('min', '新一轮开始', 1)];
  const get = (c, patch) => recall(rows.toReversed(), { scope, mode: 'retell', cues: [c],
    verbatim: true, speaker: 'self', ...patch });
  const first = get('嗯', { limit: 2 });
  assert.deepEqual(ids(first), ['same', 'y']);
  assert.equal(first.total, 4);
  assert.equal(first.verbatim, true);
  assert.equal(first.nextOffset, 2);
  const more = get('嗯', { limit: 2, offset: first.nextOffset });
  assert.deepEqual(ids(more), ['z', 'x']);
  assert.equal(more.matches[1].replyTo, 'q');
  assert.equal(more.matches[1].via, 'verbatim');
  assert.doesNotMatch(JSON.stringify(more), /小船/);
  assert.deepEqual(ids(get(' 嗯 ')), ['sp']);
  assert.deepEqual(ids(get('嗯\n好')), ['longer']);
  assert.equal(get('嗯 好').total, 0);
  assert.deepEqual(ids(get('嗯', { knownAt: at(3) })), ['past', 'x']);
  assert.deepEqual(ids(get('嗯', { fromRecord: { id: 'min', direction: 'after',
    asBoundary: true, beforeId: 'end' } })), ['y', 'z', 'x']);
});

test('全文相同 · 不折叠字形、空格、行尾和标点。与联想读法互斥', () => {
  const marks = ['🍂', 'é', 'e\u0301', 'a  b', 'a b', 'a\tb', 'a\nb', 'a\r\nb', 'A B',
    '了', '可以。', '可以', '啊'.repeat(4096), '🍂'.repeat(4096)];
  const rows = marks.map((t, i) => line('m' + i, t, i + 1));
  const q = { mode: 'retell', scope, cues: ['可以'], verbatim: true };
  for (const [i, t] of marks.entries())
    assert.deepEqual(ids(recall(rows, { ...q, cues: [t] })), ['m' + i]);
  for (const patch of [{ mode: 'find' }, { mode: 'revisit' }, { checks: ['以'] }, { across: false },
    { favor: 'self' }, { kind: 'judgment' }, { currentOnly: false }, { sameEntry: true },
    { verbatim: false }, { verbatim: undefined }, { cues: ['\t'] }, { cues: ['\0'] },
    { cues: ['\ud800'] }, { cues: ['🍂'.repeat(4097)] }, { cues: ['可以', '了'] },
    { cues: undefined, fromRecord: { id: 'm2' } }])
    assert.throws(() => recall(rows, { ...q, ...patch }), { code: 'QUERY' });
});
