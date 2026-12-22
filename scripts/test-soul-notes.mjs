// 她的本子（src/soul-notes.mjs）离线单测：三个分区、生命周期、注入块、视图。
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { traceSoulNote } from '../src/memory-est.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  beliefsPromptBlock, readSection, readSoulNotes, relationshipPromptBlock, soulNotesPaths,
  soulNotesStatus, threadsPromptBlock, writeSoulNote,
} from '../src/soul-notes.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soul-notes-'));
  const characterDir = path.join(root, 'characters', 'char-test');
  fs.mkdirSync(characterDir, { recursive: true });
  return { root, characterDir };
}

test('关系：add → update → close 生命周期，append-only 最后一条生效', () => {
  const { characterDir } = fixture();
  const add = writeSoulNote(characterDir, { section: 'relationship', text: '周末陪他看海', why: '他说过想去看', due: '这周末' });
  assert.equal(add.ok, true);
  assert.equal(add.counts.open, 1);
  const id = add.entry.id;
  const update = writeSoulNote(characterDir, { section: 'relationship', action: 'update', id, text: '周末陪他看海（改到周日）' });
  assert.equal(update.ok, true);
  assert.match(readSection(characterDir, 'relationship')[0].text, /周日/);
  const close = writeSoulNote(characterDir, { section: 'relationship', action: 'close', id });
  assert.equal(close.ok, true);
  assert.equal(close.entry.status, 'done');
  assert.equal(soulNotesStatus(characterDir).relationship.open, 0);
});

test('线程：带下一步；暂停/完成；注入块只在没结时出现', () => {
  const { characterDir } = fixture();
  const a = writeSoulNote(characterDir, { section: 'threads', text: '日语：把 N2 语法过一遍', next: '每天两课' });
  assert.equal(a.ok, true);
  assert.equal(soulNotesStatus(characterDir).threads.open, 1);
  const block = threadsPromptBlock(characterDir);
  assert.match(block, /你手上在做的事/);
  assert.match(block, /下一步：每天两课/);
  writeSoulNote(characterDir, { section: 'threads', action: 'close', id: a.entry.id });
  assert.equal(threadsPromptBlock(characterDir), '');
});

test('相信：带理由；退役后不再注入', () => {
  const { characterDir } = fixture();
  const b = writeSoulNote(characterDir, { section: 'beliefs', text: '他不是我的意义，意义是他自己的；我只是刚好在。', why: '他自己说过，我也认' });
  assert.equal(b.ok, true);
  const block = beliefsPromptBlock(characterDir);
  assert.match(block, /你自己想明白的事/);
  assert.match(block, /因为：/);
  writeSoulNote(characterDir, { section: 'beliefs', action: 'close', id: b.entry.id });
  assert.equal(beliefsPromptBlock(characterDir), '');
});

test('关系开环注入：按时间排序、带放了几天，最多 8 条', () => {
  const { characterDir } = fixture();
  const now = Date.now();
  for (let i = 0; i < 10; i += 1) {
    writeSoulNote(characterDir, { section: 'relationship', text: `约定 ${i}`, due: i === 0 ? '明天' : '' }, now - (10 - i) * 86400000);
  }
  const block = relationshipPromptBlock(characterDir, { now });
  assert.match(block, /你和他之间还没结的事/);
  assert.match(block, /约定 0/);
  const lines = block.split('\n').filter((line) => /^- id:/.test(line));
  assert.ok(lines.length <= 8, `最多 8 条，实际 ${lines.length}`);
});

test('写入后生成人类视图（.md），设置页/灵魂包可直接读', () => {
  const { characterDir } = fixture();
  writeSoulNote(characterDir, { section: 'relationship', text: '帮他盯着 1314 计划的第 123 天' });
  const paths = soulNotesPaths(characterDir);
  const md = fs.readFileSync(paths.relationshipView, 'utf8');
  assert.match(md, /关系 · 还没结的事/);
  assert.match(md, /1314/);
});

test('非法分区 / 空文本 / 超量会被拒绝', () => {
  const { characterDir } = fixture();
  assert.equal(writeSoulNote(characterDir, { section: 'nope', text: 'x' }).ok, false);
  assert.equal(writeSoulNote(characterDir, { section: 'relationship', text: '   ' }).ok, false);
  for (let i = 0; i < 30; i += 1) writeSoulNote(characterDir, { section: 'relationship', text: `约定 ${i}` });
  const overflow = writeSoulNote(characterDir, { section: 'relationship', text: '第 31 条' });
  assert.equal(overflow.ok, false);
});

test('list 只返回没结的', () => {
  const { characterDir } = fixture();
  const a = writeSoulNote(characterDir, { section: 'threads', text: '线程 A', next: '下一步 A' });
  writeSoulNote(characterDir, { section: 'threads', text: '线程 B' });
  writeSoulNote(characterDir, { section: 'threads', action: 'close', id: a.entry.id });
  const list = writeSoulNote(characterDir, { section: 'threads', action: 'list' });
  assert.equal(list.ok, true);
  assert.equal(list.entries.length, 1);
  assert.match(list.entries[0].text, /线程 B/);
});

test('读全部分区：坏行容忍，互不串', () => {
  const { characterDir } = fixture();
  writeSoulNote(characterDir, { section: 'relationship', text: '关系一条' });
  writeSoulNote(characterDir, { section: 'beliefs', text: '相信一条', why: '理由' });
  const paths = soulNotesPaths(characterDir);
  fs.appendFileSync(paths.threads, '{坏行\n', 'utf8');
  const notes = readSoulNotes(characterDir);
  assert.equal(notes.relationship.length, 1);
  assert.equal(notes.beliefs.length, 1);
  assert.equal(notes.threads.length, 0);
});

import { filterNoteVersions, formatBookmarks, formatNoteReview, inspectSoulNotes, writeViews } from '../src/soul-notes.mjs';
import { herNotesBlock } from '../src/initiative.mjs';

function privateBook(t) {
  const { characterDir: home, root } = fixture();
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^soul-notes-/);
    fs.rmSync(root, { recursive: true });
  });
  const paths = soulNotesPaths(home);
  const at = Date.parse('2026-10-31T08:00:00Z');
  const put = (action, args = {}, now = at) => writeSoulNote(home, { section: 'beliefs', action, ...args }, now);
  const view = (id, view_version) => put('review', { id, view_version });
  return { home, paths, put, view, at };
}

test('改口与重新采信由她写明。旧理由不得挪用，收尾的解释不能倒灌', t => {
  const { home, put, view, paths, at } = privateBook(t);
  const initial = { text: '签收表示本人见过了', why: '上回当天收到了回复', reconsider_if: '别人帮忙签收' };
  const a = put('add', initial);
  const { id } = a.entry;
  assert.equal(a.entry.version, 1);
  assert.match(beliefsPromptBlock(home), /当天.*帮忙/);
  assert.match(herNotesBlock(home).text, /当天.*帮忙/);
  const b = put('update', { id, text: '代签不能证明本人见过', change_reason: '对照了回执', expected_version: 1 }, at - 10000);
  assert.equal(b.entry.version, 2);
  assert.equal(b.entry.why, '');
  assert.equal(b.entry.reconsider_if, undefined);
  assert.doesNotMatch(beliefsPromptBlock(home), /帮忙|当天|回执/);
  assert.doesNotMatch(herNotesBlock(home).text, /帮忙|当天|回执/);
  assert.match(formatNoteReview(b.entry), /没有写条目理由[\s\S]*这次变动的原因　对照了回执/);
  const c = put('update', { id, status: 'tentative', why: '可能有另一封信' });
  assert.equal(c.entry.change_reason, undefined);
  assert.equal(c.entry.status, 'tentative');
  assert.deepEqual(put('list').entries, [c.entry]);
  assert.equal(beliefsPromptBlock(home), '');
  assert.equal(herNotesBlock(home).counts.beliefs, 0);
  assert.match(fs.readFileSync(paths.beliefsView, 'utf8'), /暂不采信/);
  const stored = JSON.parse(fs.readFileSync(paths.beliefs, 'utf8').trim().split('\n').at(-1));
  assert.equal(stored.status, 'retired');
  assert.equal(stored.pending_review, true);
  assert.equal(put('close', { id, expected_version: 2 }).ok, false);
  const d = put('update', { id, expected_version: 3, status: 'active', clear: ['why'], reconsider_if: '有本人回复' });
  assert.equal(d.entry.why, '');
  assert.match(beliefsPromptBlock(home), /有本人回复/);
  const e = put('close', { id, why: '暂时不需要了' });
  assert.equal(e.entry.change_reason, '暂时不需要了');
  assert.equal(e.entry.why, '');
  assert.equal(put('list').entries.length, 0);
  assert.deepEqual(put('list', { include_closed: true }).entries, [e.entry]);
  assert.equal(put('close', { id }).ok, false);
  const bytes = fs.readFileSync(paths.beliefs);
  for (const prior of [a, b, c, d, e]) {
    assert.deepEqual(view(id, prior.entry.version), { ok: true, entry: prior.entry, review: true });
  }
  assert.doesNotMatch(JSON.stringify(view(id, 1)), /代签|回执|暂时|另一封/);
  for (const invalid of [6, '1', 0.5, -2, null, 0]) assert.equal(view(id, invalid).ok, false);
  assert.deepEqual(fs.readFileSync(paths.beliefs), bytes);
  const f = put('update', { id, status: 'active', text: initial.text, why: initial.why, expected_version: 5 });
  assert.equal(f.entry.version, 6);
  assert.equal(f.entry.closedAt, '');
  assert.match(beliefsPromptBlock(home), /当天/);
  assert.doesNotMatch(beliefsPromptBlock(home), /另一封|有本人回复/);
});

test('真实老格式可逐版回看，时钟回退和漏换行不混两条。没有证据的相同理由只标为旧档', t => {
  const { paths, put, view, home } = privateBook(t);
  fs.mkdirSync(paths.dir);
  const a = { id: 'old_1', text: '蓝门向内开', why: '当时站在门外', updatedAt: '2020-01-01T01:00:00Z' };
  const b = { ...a, text: '蓝门向外开', updatedAt: '2019-05-04T09:00:00Z' };
  const before = Buffer.from('\uFEFF' + [a, b].map(e => JSON.stringify(e)).join('\r\n'));
  fs.writeFileSync(paths.beliefs, before);
  assert.match(formatNoteReview(view(a.id, 1).entry), /条目理由　当时/);
  assert.match(formatNoteReview(view(a.id, 2).entry), /旧版理由沿用情况不明/);
  assert.doesNotMatch(beliefsPromptBlock(home) + herNotesBlock(home).text, /站在/);
  assert.equal(put('add', { text: '楼梯朝北' }).ok, true);
  const updated = put('update', { id: a.id, why: a.why, expected_version: 2 });
  assert.equal(updated.entry.version, 3);
  assert.match(beliefsPromptBlock(home), /站在/);
  assert.deepEqual(fs.readFileSync(paths.beliefs).subarray(0, before.length), before);
  assert.equal(put('list').entries.length, 2);
  assert.equal(view(a.id, 1).entry.text, a.text);
});

test('不让截断、错参或迟到的修改留下半条。正文与三个注入块都保留句末限定', t => {
  const { put, home, paths } = privateBook(t);
  for (const [section, limit, prompt] of [['beliefs', 160, beliefsPromptBlock], ['threads', 120, threadsPromptBlock], ['relationship', 200, relationshipPromptBlock]]) {
    const text = '长'.repeat(limit - 4) + '暂且不做';
    assert.equal(put('add', { section, text: text + '。' }).ok, false);
    assert.equal(fs.existsSync(paths[section]), false);
    const entry = put('add', { section, text, why: '另有约定' }).entry;
    assert.equal(entry.text, text);
    assert.equal(prompt(home, { maxChars: 104 }), '');
    assert.ok(prompt(home).includes(text));
    const id = entry.id;
    const bytes = fs.readFileSync(paths[section]);
    for (const [op, fields] of [
      ['review', { why: '多写' }], ['close', { text: '偷改' }], ['close', { why: '重复', change_reason: '另一种' }],
      ['update', { why: '冲突', clear: ['why'] }], ['update', { why: '长'.repeat(161) }], ['update', { why: '\uD800' }],
      ['update', { expected_version: 0 }], ['update', { view_version: 1 }], ['update', { clear: ['text'] }],
      ['update', { status: 'unknown' }], ['update', {}], ['add', { text: '重复' }],
    ]) assert.equal(put(op, { id, section, ...fields }).ok, false, op + JSON.stringify(fields));
    assert.deepEqual(fs.readFileSync(paths[section]), bytes);
    if (section !== 'beliefs') {
      const revised = put('update', { id, section, text: '晚些再决定' }).entry;
      assert.equal(revised.why_origin, 'carried');
      assert.match(formatNoteReview(revised), /沿用早版理由/);
    }
  }
});

test('半行、旧版内容被改、断链、重复或降版时整册停写，其余两册仍可用', t => {
  const { paths, put, home } = privateBook(t);
  const id = put('add', { text: '油纸伞放在楼下' }).entry.id;
  assert.equal(put('add', { section: 'threads', text: '看气象记录' }).ok, true);
  assert.equal(put('update', { id, text: '油纸伞放在楼上' }).ok, true);
  assert.equal(put('close', { id }).ok, true);
  const bytes = fs.readFileSync(paths.beliefs, 'utf8');
  const md = fs.readFileSync(paths.beliefsView);
  const [a, b, c] = bytes.trim().split('\n');
  const change = (line, props) => JSON.stringify({ ...JSON.parse(line), ...props });
  for (const broken of [
    bytes + '{"id":"', bytes.replace('楼下', '楼内'), [a, c].join('\n'), [b, a, c].join('\n'),
    bytes + b, bytes + JSON.stringify({ id, text: '旧格式误追加入册' }), bytes + '{"id":"no","text":"x","status":"??"}',
    [a, b, change(c, { note_hash: null })].join('\n'), Buffer.concat([Buffer.from(bytes), Buffer.from([0xff])]),
  ]) {
    fs.writeFileSync(paths.beliefs, broken);
    const snapshot = inspectSoulNotes(home);
    assert.equal(snapshot.counts.beliefs.unavailable, true);
    assert.equal(snapshot.counts.threads.open, 1);
    assert.equal(beliefsPromptBlock(home), '');
    assert.equal(put('list').ok, false);
    assert.equal(put('add', { text: '拒绝新行' }).ok, false);
    assert.throws(() => writeViews(home), /无法核对/);
    assert.deepEqual(fs.readFileSync(paths.beliefs), Buffer.from(broken));
    assert.deepEqual(fs.readFileSync(paths.beliefsView), md);
  }
  fs.writeFileSync(paths.beliefs, bytes);
  assert.equal(put('list').counts.closed, 1);
});

test('人读副本不能替换时原件仍只写一次，恢复副本不制造新版本', t => {
  const { paths, put, view, home } = privateBook(t);
  fs.mkdirSync(paths.beliefsView, { recursive: true });
  const result = put('add', { text: '可以重新核对' });
  assert.equal(result.viewPending, true);
  assert.equal(result.ok, true);
  assert.deepEqual(view(result.entry.id).entry, result.entry);
  assert.ok(!fs.readdirSync(paths.dir).some(name => name.endsWith('.tmp')));
  const before = fs.readFileSync(paths.beliefs);
  fs.rmdirSync(paths.beliefsView);
  writeViews(home);
  assert.match(fs.readFileSync(paths.beliefsView, 'utf8'), /可以重新核对/);
  assert.deepEqual(fs.readFileSync(paths.beliefs), before);
});

test('长年累积的已结页按首次写入倒序。中途改版或拿到别的角色都要重开第一页', t => {
  const { put, paths } = privateBook(t);
  const ids = [];
  for (let i = 0; i < 17; i++) {
    const id = put('add', { text: '同一天的记录 ' + i }).entry.id;
    ids.push(id);
    if (i % 2) assert.equal(put('close', { id }).ok, true);
  }
  const page = note_cursor => put('list', { include_closed: true, note_cursor });
  const a = page(), b = page(a.next_cursor), c = page(b.next_cursor);
  assert.deepEqual([a, b, c].map(p => p.entries.length), [8, 8, 1]);
  assert.deepEqual([a, b, c].flatMap(p => p.entries.map(e => e.id)), [...ids].reverse());
  assert.equal(c.next_cursor, undefined);
  assert.equal(put('list').entries.length, 9);
  assert.equal(put('list', { note_cursor: a.next_cursor }).ok, false);
  const other = privateBook(t);
  fs.mkdirSync(other.paths.dir);
  fs.copyFileSync(paths.beliefs, other.paths.beliefs);
  assert.equal(other.put('list', { include_closed: true, note_cursor: a.next_cursor }).ok, false);
  assert.equal(page(a.next_cursor + '_').ok, false);
  assert.equal(put('update', { id: ids[0], status: 'tentative' }).ok, true);
  assert.equal(page(a.next_cursor).ok, false);
  assert.equal(page().ok, true);
});

test('暂疑不是重新采信的理由。改了状态须另看当时写的依据，允许明确重填原话', t => {
  const { home, put, view, paths } = privateBook(t);
  const initial = { text: '下雨时我喜欢沿着屋檐走', why: '上次听雨很舒服', reconsider_if: '路面结冰时另看' };
  const { id } = put('add', initial).entry;
  const saved = fs.readFileSync(paths.beliefs);
  const current = () => beliefsPromptBlock(home) + herNotesBlock(home).text;
  const uncertain = put('update', { id, status: 'tentative', change_reason: '还没在冬天试过' }).entry;
  assert.equal(uncertain.why, '');
  assert.equal(uncertain.reconsider_if, undefined);
  assert.doesNotMatch(fs.readFileSync(paths.beliefsView, 'utf8'), /听雨|结冰/);
  assert.equal(current(), '');
  const doubt = put('update', { id, why: '可能只是那天有人同行', reconsider_if: '等自己走过' }).entry;
  assert.match(formatNoteReview(doubt), /有人同行[\s\S]*等自己走过/);
  const adopted = put('update', { id, status: 'active', expected_version: 3, change_reason: '独自走了十分钟' }).entry;
  assert.match(current(), /沿着屋檐/);
  assert.doesNotMatch(current(), /有人同行|等自己走过|听雨|结冰/);
  assert.match(formatNoteReview(adopted), /没有写条目理由[\s\S]*独自走了十分钟/);
  const trace = traceSoulNote(path.join(home, 'memory'), { section: 'beliefs', action: 'update', entry: adopted });
  assert.match(trace.trace.payload.text, /此版采信.*独自走了十分钟/);
  assert.doesNotMatch(trace.trace.payload.text, /有人同行|听雨/);
  assert.equal(put('update', { id, why: initial.why, reconsider_if: initial.reconsider_if }).entry.version, 5);
  const closed = put('close', { id, why: '搬家后无从试起' }).entry;
  assert.equal(closed.why, '');
  assert.equal(closed.reconsider_if, undefined);
  assert.equal(closed.change_reason, '搬家后无从试起');
  const reopened = put('update', { id, status: 'active' }).entry;
  assert.equal(reopened.change_reason, undefined);
  assert.doesNotMatch(current(), /搬家|听雨|结冰/);
  const retired = put('update', { id, status: 'retired', why: '日程变了' }).entry;
  assert.equal(retired.why, '');
  assert.equal(retired.change_reason, '日程变了');
  put('update', { id, status: 'tentative', ...initial });
  const repeated = put('update', { id, status: 'active', ...initial }).entry;
  assert.match(current(), /听雨.*结冰/);
  assert.equal(repeated.why_origin, undefined);
  assert.equal(repeated.reconsider_if_origin, undefined);
  assert.deepEqual(view(id, 2).entry, uncertain);
  assert.deepEqual(view(id, 3).entry, doubt);
  assert.doesNotMatch(JSON.stringify(view(id, 1)), /冬天|独自|搬家/);
  assert.deepEqual(fs.readFileSync(paths.beliefs).subarray(0, saved.length), saved);
});

test('早期整行校验不能证明她又填过同样的理由。只重填其中一项不替另一项确认', t => {
  const { home, put, view, paths } = privateBook(t);
  const id = 'bel_earlier';
  const initial = { id, text: '我喜欢窗边', why: '能看到河', reconsider_if: '换到夜班再想想', section: 'beliefs' };
  let previous_hash = null;
  const data = ['active', 'tentative', 'active'].map((status, i) => {
    const row = { ...initial, version: i + 1, previous_hash, status: status === 'tentative' ? 'retired' : status,
      ...(status === 'tentative' && { pending_review: true }) };
    previous_hash = 'sha256:' + hash('sha256', JSON.stringify(row));
    return JSON.stringify({ ...row, note_hash: previous_hash });
  }).join('\n') + '\n';
  fs.mkdirSync(paths.dir);
  fs.writeFileSync(paths.beliefs, data);
  const text = () => beliefsPromptBlock(home) + herNotesBlock(home).text;
  assert.match(formatNoteReview(view(id, 1).entry), /条目理由　能看到河/);
  for (const n of [2, 3]) {
    const prior = view(id, n).entry;
    assert.match(formatNoteReview(prior), /旧版理由沿用情况不明[\s\S]*旧版重想条件沿用情况不明/);
    const trace = traceSoulNote(path.join(home, 'memory'), { section: 'beliefs', action: 'update', entry: prior });
    assert.doesNotMatch(trace.trace.payload.text, /能看到河|夜班/);
  }
  assert.match(text(), /喜欢窗边/);
  assert.doesNotMatch(text(), /能看到河|夜班/);
  writeViews(home);
  assert.match(fs.readFileSync(paths.beliefsView, 'utf8'), /旧版重想条件沿用情况不明/);
  assert.equal(fs.readFileSync(paths.beliefs, 'utf8'), data);
  const v4 = put('update', { id, why: initial.why }).entry;
  assert.equal(v4.why_origin, undefined);
  assert.equal(v4.reconsider_if_origin, 'legacy');
  assert.match(text(), /能看到河/);
  assert.doesNotMatch(text(), /夜班/);
  put('update', { id, reconsider_if: initial.reconsider_if });
  assert.match(text(), /能看到河.*夜班/);
  const filtered = filterNoteVersions(fs.readFileSync(paths.beliefs, 'utf8'), 'beliefs', row => row.text === initial.reconsider_if);
  assert.ok(filtered.pruned);
  assert.doesNotMatch(filtered.text, /夜班|reconsider_if_origin/);
  fs.writeFileSync(paths.beliefs, filtered.text);
  assert.equal(view(id, 4).entry.incomplete, true);
  assert.equal(view(id, 4).entry.reconsider_if, undefined);
  assert.equal(text(), '');
});

test('重想 · 当场写条件和词，修订理由或采信状态就要重新选择，旧词和缺口不接班', async t => {
  const { put, view, paths, home, at } = privateBook(t);
  const { filterNoteVersions, noteReference } = await import('../src/soul-notes.mjs');
  const condition = '等看到车票上的车次，再想想当时是不是起雾了';
  const prompt = { text: '我当时也许在等人', reconsider_if: condition, cue: '车票,雾灯', status: 'tentative' };
  for (const patch of [{ reconsider_if: '' }, { cue: 'the' }, { cue: '😺' },
    { cue: '。!' }, { cue: '今\u200d天' }, { cue: 'off\uFE0Fer' }, { status: 'retired' }, { remind_at: '2032-01-01' }]) {
    assert.equal(put('add', { ...prompt, ...patch }).ok, false);
  }
  assert.equal(fs.existsSync(paths.beliefs), false);
  const first = put('add', prompt);
  assert.ok(first.ok && first.entry.question);
  assert.equal(beliefsPromptBlock(home), '');
  const { id } = first.entry;
  assert.equal(noteReference(first.entry).field_hashes.length, 4);
  const note = JSON.parse(fs.readFileSync(paths.beliefs, 'utf8'));
  assert.ok(note.pending_review && note.cue_supplied && note.reconsider_if_supplied);
  assert.equal(note.status, 'retired');
  assert.equal(note.question, undefined);
  const edit = (fields, n) => put('update', { id, expected_version: n, ...fields }, at + n);
  assert.ok(edit({ change_reason: '补了自己的依据' }, 1).entry.question);
  assert.equal(edit({ why: '改换了理由' }, 2).questionStopped, true);
  assert.ok(view(id, 2).entry.question);
  assert.equal(view(id).entry.cue, undefined);
  assert.ok(edit({ ...prompt, status: 'active' }, 3).entry.question);
  assert.match(beliefsPromptBlock(home), /车票上的车次/);
  assert.equal(edit({ status: 'tentative' }, 4).questionStopped, true);
  assert.ok(edit(prompt, 5).entry.question);
  assert.ok(edit({ reconsider_if: '等买了票' }, 6).questionStopped);
  assert.ok(edit(prompt, 7).entry.question);
  assert.ok(edit({ clear: ['cue'] }, 8).questionStopped);
  assert.equal(view(id).entry.reconsider_if, condition);
  assert.ok(edit(prompt, 9).entry.question);
  assert.ok(edit({ clear: ['reconsider_if'] }, 10).questionStopped);
  assert.deepEqual([view(id).entry.reconsider_if, view(id).entry.cue], [undefined, undefined]);
  assert.ok(edit(prompt, 11).entry.question);
  assert.ok(edit({ text: '也有可能我在等雨停' }, 12).questionStopped);
  assert.ok(edit(prompt, 13).entry.question);
  const close = put('close', { id, why: '我弄错了' }, at + 14);
  assert.ok(close.ok && close.questionStopped);
  assert.equal(close.entry.cue, undefined);
  const filtered = filterNoteVersions(fs.readFileSync(paths.beliefs, 'utf8'), 'beliefs', item => item.text === '雾灯');
  assert.ok(filtered.pruned > 0);
  assert.doesNotMatch(filtered.text, /雾灯/);
  fs.writeFileSync(paths.beliefs, filtered.text);
  assert.equal(view(id, 1).entry.question, undefined);
  assert.equal(view(id, 1).entry.incomplete, true);
  const { note_hash, previous_hash, version, ...early } = note;
  fs.writeFileSync(paths.beliefs, JSON.stringify(early) + '\n');
  assert.equal(view(id).entry.question, undefined);
  assert.equal(put('update', { id, change_reason: '只是早期记录' }).entry.cue, undefined);
});

test('轮换 · 能放下整条才给，只有实际送到的项轮转，改版和换人不继承已递到', async t => {
  const { put, home, paths } = privateBook(t);
  const { prepareBeliefPrompt, noteBeliefDelivery } = await import('../src/soul-notes.mjs');
  const opts = { scope: 'one', shown: new Map() };
  const first = put('add', { text: '长'.repeat(160), why: '甲'.repeat(160), reconsider_if: '乙'.repeat(160) }).entry;
  for (let i = 0; i < 29; i++) assert.ok(put('add', { text: '小船' + i, why: '潮位' }).ok);
  assert.equal(put('add', { text: '满了' }).ok, false);
  const a = prepareBeliefPrompt(home, { ...opts, maxChars: 105 });
  assert.equal(a.items.length, 5);
  assert.doesNotMatch(a.text, /长/);
  const pack = () => prepareBeliefPrompt(home, opts);
  assert.match(pack().text, /长{160}.*乙{160}/);
  assert.deepEqual(pack(), pack());
  const source = fs.readFileSync(paths.beliefs);
  const seen = new Set();
  for (let i = 0; i < 8; i++) {
    const selected = pack();
    assert.ok(selected.items.length <= 5 && selected.text.length <= 600);
    assert.doesNotMatch(JSON.stringify(selected.items), /小船|潮位|乙/);
    for (const { receipt, end } of selected.items) {
      assert.ok(end === selected.text.length || selected.text[end] === '\n');
      assert.deepEqual(Object.keys(receipt).sort(), ['key', 'kind']);
      noteBeliefDelivery(receipt, opts.shown);
      seen.add(receipt.key);
    }
    if (!i) assert.doesNotMatch(pack().text, /长/);
  }
  assert.equal(seen.size, 30);
  assert.deepEqual(fs.readFileSync(paths.beliefs), source);
  assert.equal(prepareBeliefPrompt(home, { ...opts, pending: () => true }).text, '');
  assert.equal(prepareBeliefPrompt(home, { ...opts, enabled: false }).text, '');
  assert.match(prepareBeliefPrompt(home, { ...opts, scope: 'two' }).text, /长/);
  assert.ok(put('update', { id: first.id, text: '修订了这一条' }).ok);
  assert.match(pack().text.split('\n')[1], /修订了这一条/);
});

test('选版书签 · 只记这一次选择，能反查，改口、放下与新写的页不混在一起', t => {
  const { put, at, paths, home } = privateBook(t);
  const first = put('add', { text: '我以为那是渡船', why: '远处亮着灯' }).entry;
  const review = (id, view_version, time = 9) =>
    put('review', { id, view_version, with_bookmarks: true }, at + time);
  const mark = review(first.id, 1, 1).bookmarks;
  assert.match(mark.code, /^bm1\.[a-f0-9]{64}$/);
  assert.equal(mark.selected.sealed, true);
  const update = put('update', { id: first.id, text: '也许是渔船',
    change_reason: '没有看到岸边有人', status: 'tentative', expected_version: 1, read_with: [mark.code] }, at + 2);
  assert.equal(update.ok, true, update.error);
  assert.equal(update.entry.version, 2);
  assert.doesNotMatch(JSON.stringify(update), /bm1\.|reading_marks|远处|渡船/);
  const two = review(first.id, 2, 3);
  assert.deepEqual(two.bookmarks.earlier, [{ id: first.id, version: 1, current: false, sealed: true }]);
  assert.notEqual(review(first.id, 1).bookmarks.code, mark.code);
  const third = put('add', { text: '我先记下这次的不确定', status: 'tentative',
    read_with: [two.bookmarks.code, review(first.id, 1).bookmarks.code] }, at + 4);
  assert.equal(third.ok, true, third.error);
  const b = third.entry.id;
  const fourth = put('close', { id: first.id, change_reason: '没有后来的消息', expected_version: 2 }, at + 6);
  assert.equal(fourth.ok, true);
  const history = review(b).bookmarks;
  assert.deepEqual(history.earlier.map(x => [x.id, x.version, x.current]), [[first.id, 2, false], [first.id, 1, false]]);
  const old = review(first.id, 1).bookmarks;
  assert.deepEqual(old.later.map(x => [x.id, x.version]), [[b, 1], [first.id, 2]]);
  assert.deepEqual(review(first.id).bookmarks.earlier, []);
  assert.equal(review(first.id).bookmarks.selected.version, 3);
  const lines = fs.readFileSync(paths.beliefs, 'utf8').trim().split('\n');
  assert.equal(lines.length, 4);
  assert.ok(!Object.hasOwn(JSON.parse(lines[3]), 'reading_marks_v1'));
  const pairs = JSON.parse(lines[2]).reading_marks_v1;
  assert.equal(pairs.length, 2);
  for (const p of pairs) assert.match(p, /^[a-f0-9]{64}$/);
  assert.ok(!lines[2].includes(first.id));
  assert.doesNotMatch(lines[2], /bm1\.|远处|渡船|渔船|岸边/);
  const plain = JSON.stringify([
    readSection(home, 'beliefs'), readSoulNotes(home), put('review', { id: b }, at + 8),
    put('list', { include_closed: true }, at + 8), beliefsPromptBlock(home),
  ]);
  assert.doesNotMatch(plain, /bm1\.|bookmarks|reading_marks|选版码/);
  assert.ok(pairs.every(code => !plain.includes(code)));
});

test('选版书签 · 伪造、重放、改册、越时、角色交换和不完整的写入请求，全都不写', t => {
  const home = privateBook(t), other = privateBook(t);
  const { put, at, paths } = home;
  const one = put('add', { text: '先看一眼星光' }).entry;
  fs.mkdirSync(other.paths.dir);
  fs.writeFileSync(other.paths.beliefs, fs.readFileSync(paths.beliefs));
  const mark = put('review', { id: one.id, with_bookmarks: true }, at).bookmarks;
  const body = { text: '重新想了一次', read_with: [mark.code] };
  const fixed = fs.readFileSync(paths.beliefs);
  assert.equal(other.put('add', body, at + 2).ok, false);
  assert.deepEqual(fs.readFileSync(other.paths.beliefs), fixed);
  for (const [action, args] of [
    ['add', { ...body, with_bookmarks: true }], ['add', { ...body, section: 'threads' }],
    ['update', { id: one.id, ...body }], ['update', { id: one.id, read_with: [mark.code], expected_version: 1 }],
    ['list', { with_bookmarks: true }], ['review', { id: one.id, with_bookmarks: false }],
    ['review', { id: one.id, bookmark_cursor: 'bp1.8.frag' }],
    ['review', { id: one.id, with_bookmarks: true, read_with: [mark.code] }],
    ...[mark.code, [], [mark.code, mark.code], new Array(2), [mark.code, 'wrong'], [null],
      [mark.code.slice(0,-1) + (mark.code.endsWith('b') ? 'a' : 'b')]]
      .map(read_with => ['add', { ...body, read_with }]),
  ]) assert.equal(put(action, args, at + 2).ok, false, action);
  for (const n of [-1, 0]) assert.equal(put('add', body, at + n).ok, false);
  assert.deepEqual(fs.readFileSync(paths.beliefs), fixed);
  assert.equal(put('add', body, at + 1).ok, true);
  const saved = fs.readFileSync(paths.beliefs);
  assert.equal(put('add', body, at + 2).ok, false);
  assert.deepEqual(fs.readFileSync(paths.beliefs), saved);
});

test('选版书签 · 旧格式、整本搬家、缺失版本与一组中途收起，重核但不重定向', t => {
  const { home, paths, put, at } = privateBook(t);
  const iso = n => new Date(at + n).toISOString();
  const raw = { id: 'before', section: 'beliefs', createdAt: iso(0), text: '看见纸伞', why: '淋雨了' };
  fs.mkdirSync(paths.dir);
  fs.writeFileSync(paths.beliefs, JSON.stringify(raw) + '\n');
  const second = put('add', { text: '风里有沙' }, at + 1).entry;
  const read = id => put('review', { id, with_bookmarks: true }, at + 5);
  const first = read('before').bookmarks;
  assert.equal(first.selected.sealed, false);
  const target = put('add', { text: '那天的感觉很特别',
    read_with: [first.code, read(second.id).bookmarks.code] }, at + 2).entry;
  const stable = fs.readFileSync(paths.beliefs, 'utf8');
  const original = read(target.id);
  assert.deepEqual(original.bookmarks.earlier.map(v => v.id), ['before', second.id]);
  const moved = privateBook(t);
  fs.mkdirSync(moved.paths.dir);
  fs.writeFileSync(moved.paths.beliefs, stable);
  const movedResult = moved.put('review', { id: target.id, with_bookmarks: true }, at + 5);
  assert.notEqual(original.bookmarks.code, movedResult.bookmarks.code);
  assert.deepEqual(original.bookmarks.earlier, movedResult.bookmarks.earlier);
  const without = filterNoteVersions(stable, 'beliefs', e => e.text === raw.why);
  for (const revised of [stable.replace('纸伞', '花伞'), stable.replace(iso(0), iso(8)), without.text,
    stable.slice(stable.indexOf('\n') + 1),
    // Even the identical old page cannot retroactively complete a selection.
    stable.slice(stable.indexOf('\n') + 1) + JSON.stringify(raw) + '\n']) {
    fs.writeFileSync(paths.beliefs, revised);
    const check = read(target.id);
    assert.ok(check.ok);
    assert.deepEqual(check.bookmarks.earlier, []);
    assert.deepEqual(read(second.id).bookmarks.later, []);
    assert.doesNotMatch(JSON.stringify(check), /before|雨|有沙/);
    assert.ok(readSection(home, 'beliefs').some(x => x.text === target.text));
  }
  fs.writeFileSync(paths.beliefs, stable.replace('风里有沙', '路上有冰'));
  assert.equal(read(target.id).ok, false);
});

test('选版书签 · 后来的版本跨页、换起点、换册、追加后重新查看', t => {
  const { put, at, paths } = privateBook(t);
  const a = put('add', { text: '看完第一场雨' }, at).entry;
  const b = put('add', { text: '没有月亮' }, at + 1).entry;
  const read = (id, bookmark_cursor) => put('review', { id, with_bookmarks: true, bookmark_cursor }, at + 100);
  const versions = [];
  for (let n = 0; n < 17; n++) {
    const y = put('add', { text: '再读第' + n + '次', status: 'tentative',
      read_with: [read(a.id).bookmarks.code, read(b.id).bookmarks.code] }, at + n + 5);
    assert.ok(y.ok, y.error);
    versions.push(y.entry.id);
  }
  const fixed = fs.readFileSync(paths.beliefs);
  const one = read(a.id).bookmarks;
  const two = read(a.id, one.cursor).bookmarks;
  const last = read(a.id, two.cursor).bookmarks;
  assert.deepEqual([one, two, last].flatMap(r => r.later.map(p => p.id)), versions.reverse());
  assert.ok(!last.cursor);
  assert.ok(!read(b.id, one.cursor).ok && !read(a.id, two.cursor + '0').ok);
  assert.deepEqual(fs.readFileSync(paths.beliefs), fixed);
  put('add', { text: '小船回来了' }, at + 99);
  assert.equal(read(a.id, one.cursor).ok, false);
  assert.ok(read(a.id).ok);
});

test('选版书签 · 收起一页整组停读，解除收起后才可重新识别，码跟着许可变化失效', async t => {
  const { appendSovereigntyEvent } = await import('../src/memory-sovereignty.js');
  const { put, at, home, paths } = privateBook(t);
  const read = id => put('review', { id, with_bookmarks: true }, at + 6);
  const a = put('add', { text: '第一处色彩' }, at).entry.id;
  const b = put('add', { text: '第二处色彩' }, at + 1).entry.id;
  const later = put('add', { text: '车站里的选择',
    read_with: [read(a).bookmarks.code, read(b).bookmarks.code] }, at + 2).entry.id;
  const before = read(later).bookmarks;
  assert.deepEqual(before.earlier.map(x => x.id), [a,b]);
  const dir = path.join(home, 'memory');
  fs.mkdirSync(dir, { recursive: true });
  const toggle = value => appendSovereigntyEvent(path.join(dir, 'sovereignty.jsonl'),
    { target_id: b, origin: 'her', op: 'set_shield', value });
  const fixed = fs.readFileSync(paths.beliefs);
  const fromList = list => put('review', { id: later, with_bookmarks: true,
    bookmark_open: { list, id: a, version: 1 } }, at + 6);
  assert.equal(fromList(before.list).entry.id, a);
  toggle(true);
  assert.equal(read(b).ok, false);
  assert.deepEqual(read(later).bookmarks.earlier, []);
  assert.equal(read(later).bookmarks.list, undefined);
  assert.equal(fromList(before.list).ok, false);
  assert.deepEqual(read(a).bookmarks.later, []);
  assert.equal(put('add', { text: '又想起一件事', read_with: [before.code] }, at + 4).ok, false);
  toggle(false);
  assert.deepEqual(read(later).bookmarks.earlier, before.earlier);
  assert.equal(fromList(before.list).ok, false);
  assert.equal(fromList(read(later).bookmarks.list).entry.text, '第一处色彩');
  assert.equal(put('add', { text: '又想起一件事', read_with: [before.code] }, at + 5).ok, false);
  assert.deepEqual(fs.readFileSync(paths.beliefs), fixed);
});

test('选版书签 · 不把旧本子同名字段或没有封存的外来文字当作一次主动选择', t => {
  const { put, at, paths } = privateBook(t);
  const read = id => put('review', { id, with_bookmarks: true }, at + 6);
  const old = put('add', { text: '那是一层纸' }, at).entry;
  const marks = read(old.id).bookmarks;
  const next = put('add', { text: '把这一页放在手边', read_with: [marks.code] }, at + 2).entry;
  const [base, withMark] = fs.readFileSync(paths.beliefs, 'utf8').trim().split('\n');
  const { version, previous_hash, note_hash, ...draft } = JSON.parse(withMark);
  assert.equal(draft.reading_marks_v1.length, 1);
  fs.writeFileSync(paths.beliefs, [base, JSON.stringify(draft)].join('\n') + '\n');
  assert.deepEqual(read(old.id).bookmarks.later, []);
  assert.deepEqual(read(next.id).bookmarks.earlier, []);
  assert.equal(read(next.id).bookmarks.selected.sealed, false);
});

test('连读选版 · 只按自己当时选的版走。短的一支撤回以后，中间隔着旧版的一支还在', t => {
  const { put, paths, at } = privateBook(t);
  let tick=0;
  const rev = (id, bookmark_walk) => put('review', { id, view_version:1,
    with_bookmarks:true, bookmark_walk }, at+50);
  const add = (text, ...ids) => {
    const opts=ids.length?{read_with:ids.map(k=>rev(k).bookmarks.code)}:{};
    const out=put('add',{text,...opts},at+(++tick));
    assert.ok(out.ok,out.error);
    return out.entry.id;
  };
  const a=add('当初只写了一句先不决定。');
  const g=add('另一份未定的意见。');
  const x=add('也许是不喜欢原来的颜色。',a,g);
  const y=add('也许是觉得还缺一个轮子。',a);
  const z=add('想起了后来画的那辆车。',y);
  const h=add('今天才想到的第三种说法。',x,z);
  assert.equal(put('update',{id:y,text:'现在我不再这么认为。',expected_version:1},at+20).ok,true);
  const view=()=>rev(a,'later').bookmarks;
  const before=fs.readFileSync(paths.beliefs,'utf8');
  const open=view();
  assert.equal(open.total,4);
  assert.deepEqual(open.entries.map(p=>p.page.id),[x,y,z,h]);
  const last=open.entries.at(-1);
  assert.equal(last.via.id,x);
  assert.equal(last.steps,2);
  assert.equal(last.multiple,true);
  assert.equal(last.oldBetween,0);
  assert.ok(!open.entries[1].page.current);
  assert.equal(rev(a).bookmarks.code,open.code);
  assert.equal(rev(a).bookmarks.later.length,2);
  const text=formatBookmarks(open);
  assert.match(text,/共 4 个可核版次/);
  assert.match(text,/距本页 2 步.*另有可走的路/);
  assert.doesNotMatch(text+JSON.stringify(open),/颜色|轮子|今天才|暂且|当初|未定的意见/);
  assert.ok(!text.includes(g));
  assert.deepEqual(fs.readFileSync(paths.beliefs,'utf8'),before);
  const shrunk=filterNoteVersions(before,'beliefs',row=>row.text==='另一份未定的意见。');
  fs.writeFileSync(paths.beliefs,shrunk.text);
  const after=view();
  assert.deepEqual(after.entries.map(p=>p.page.id),[y,z,h]);
  assert.equal(after.entries.at(-1).via.id,z);
  assert.equal(after.entries.at(-1).multiple,false);
  assert.equal(after.entries.at(-1).oldBetween,1);
  assert.equal(after.entries.at(-1).steps,3);
  assert.match(formatBookmarks(after),/距本页 3 步.*中间含 1 个历史版/);
  assert.ok(!JSON.stringify(after).includes(x));
  const reverse=rev(h,'earlier').bookmarks;
  assert.ok(reverse.entries.some(row=>row.page.id===x&&row.steps===1));
  assert.ok(!JSON.stringify(reverse).includes(g));
  assert.deepEqual(rev(y,'earlier').bookmarks.entries.map(r=>r.page.id),[a]);
  assert.deepEqual(put('review',{id:y,with_bookmarks:true,bookmark_walk:'earlier'},at+50).bookmarks.entries,[]);
  assert.deepEqual(fs.readFileSync(paths.beliefs,'utf8'),shrunk.text);
});

test('连读选版 · 方向、页号与当下可见集合绑定。时间来到也要重起', t => {
  const { put, paths, at }=privateBook(t);
  const peek=(id,bookmark_walk,bookmark_cursor,tick=80)=>put('review',{
    id,with_bookmarks:true,bookmark_walk,bookmark_cursor,
  },at+tick);
  const first=put('add',{text:'树影还在原处。'}).entry;
  const chain=[first.id];
  for(let i=1;i<=18;i++){
    const refs=[...new Set([first.id,chain.at(-1)])].map(id=>peek(id).bookmarks.code);
    const w=put('add',{text:'后来的第'+i+'次回想', read_with:refs},at+i);
    assert.ok(w.ok,w.error);chain.push(w.entry.id);
  }
  const k=first.id;
  const before=fs.readFileSync(paths.beliefs);
  const one=peek(k,'later').bookmarks;
  const two=peek(k,'later',one.cursor).bookmarks;
  const three=peek(k,'later',two.cursor).bookmarks;
  assert.deepEqual([one,two,three].flatMap(row=>row.entries.map(v=>v.page.id)),chain.slice(1));
  assert.equal(three.cursor,undefined);
  assert.equal(three.offset,16);
  const direct=peek(k).bookmarks.cursor;
  assert.notEqual(one.cursor,direct);
  const back=peek(chain.at(-1),'earlier').bookmarks;
  assert.ok(back.cursor);
  assert.equal(peek(chain.at(-1),'earlier',back.cursor).bookmarks.offset,8);
  const early=peek(k,'later',undefined,15).bookmarks;
  assert.equal(early.total,15);
  assert.ok(peek(k,'later',early.cursor,15).ok);
  assert.notEqual(early.cursor,one.cursor);
  for (const f of [
    peek(k,'later',early.cursor),peek(k,'later',one.cursor,15),peek(k,undefined,one.cursor),
    peek(k,'earlier',one.cursor),peek(k,'later',direct),peek(k,'later',one.cursor+'x'),
    peek(chain[1],'later',one.cursor),peek(k,'both'),peek(k,false),peek(k,null),
    put('review',{id:k,bookmark_walk:'earlier'}),put('list',{bookmark_walk:'later'}),
    put('add',{text:'误写',bookmark_walk:'later'}),put('close',{id:k,bookmark_walk:'later'}),
    put('update',{id:k,text:'误写',bookmark_walk:'earlier'}),
    put('review',{id:k,section:'relationship',bookmark_walk:'earlier',with_bookmarks:true}),
  ]) assert.equal(f.ok,false);
  assert.deepEqual(fs.readFileSync(paths.beliefs),before);
  const moved=privateBook(t);
  fs.mkdirSync(moved.paths.dir);
  fs.writeFileSync(moved.paths.beliefs,before);
  const elsewhere=bookmark_cursor=>moved.put('review',{id:k,with_bookmarks:true,bookmark_walk:'later',bookmark_cursor},at+80);
  assert.equal(elsewhere(one.cursor).ok,false);
  assert.deepEqual(elsewhere().bookmarks.entries,one.entries);
  assert.equal(put('add',{text:'无书签的新页'},at+35).ok,true);
  assert.equal(peek(k,'later',one.cursor).ok,false);
});

test('书单开页 · 同一册恢复后沿同一编号走到不同的第二版，必须重新列出，不能按当前编号偷偷换文', t => {
  const { paths, put, at } = privateBook(t);
  const id = put('add', { text: '片尾空出最后一分钟。' }).entry.id;
  const start = fs.readFileSync(paths.beliefs);
  const args = { id, view_version: 1, with_bookmarks: true, bookmark_walk: 'later' };
  const listing = () => put('review', args, at + 3).bookmarks;
  const open = list => put('review', { ...args, bookmark_open: { list, id, version: 2 } }, at + 3);
  const fork = text => {
    const r = put('update', { id, text, expected_version: 1, read_with: [listing().code] }, at + 2);
    assert.equal(r.ok, true, r.error);
    return listing();
  };
  assert.equal(listing().list, undefined);
  const sea = fork('把那一分钟留给海。');
  const first = fs.readFileSync(paths.beliefs);
  assert.match(sea.list, /^bl1\.[0-9a-f]{64}$/);
  assert.equal(open(sea.list).entry.text, '把那一分钟留给海。');
  fs.writeFileSync(paths.beliefs, start);
  const ship = fork('把那一分钟留给船。');
  const second = fs.readFileSync(paths.beliefs);
  assert.equal(second.length, first.length);
  assert.deepEqual(sea.entries, ship.entries);
  assert.notEqual(sea.list, ship.list);
  assert.equal(put('review', { id, view_version: 2 }).entry.text, '把那一分钟留给船。');
  assert.deepEqual(Object.keys(open(sea.list)).sort(), ['error', 'ok']);
  assert.equal(open(sea.list).ok, false);
  assert.equal(open(ship.list).entry.text, '把那一分钟留给船。');
  assert.deepEqual(fs.readFileSync(paths.beliefs), second);
});

test('书单开页 · 只能读列出的一版。途经、跨页、换向、错码和写入都停下', t => {
  const { put, paths, at } = privateBook(t);
  const pick = (id, more) => put('review', { id, with_bookmarks: true, view_version: 1, ...more }, at + 50);
  const ids = [put('add', { text: '起点' }).entry.id];
  for (let n = 1; n <= 10; n++) ids.push(put('add', {
    text: '第' + n + '次', read_with: [pick(ids.at(-1)).bookmarks.code],
  }, at + n).entry.id);
  const fixed = fs.readFileSync(paths.beliefs);
  const request = { id: ids[0], view_version: 1, with_bookmarks: true, bookmark_walk: 'later' };
  const go = (args, action = 'review') => put(action, { ...request, ...args }, at + 50);
  const { list, code, cursor } = go().bookmarks;
  const second = go({ bookmark_cursor: cursor }).bookmarks;
  assert.ok(cursor && list && second.list && second.list !== list);
  const chosen = { list: second.list, id: ids[9], version: 1 };
  const open = { bookmark_cursor: cursor, bookmark_open: chosen };
  const read = go(open);
  assert.equal(read.ok, true, read.error);
  assert.equal(read.entry.text, '第9次');
  assert.equal(read.bookmarks.selected.id, ids[9]);
  assert.equal(read.bookmarks.openedFrom.steps, 9);
  assert.equal(read.bookmarks.code, pick(ids[9]).bookmarks.code);
  assert.notEqual(read.bookmarks.code, code);
  assert.equal(read.bookmarks.list, undefined);
  assert.equal(read.bookmarks.entries, undefined);
  assert.match(formatBookmarks(read.bookmarks), /往后 9 步/);
  assert.ok(!JSON.stringify(read).includes(ids[8]));
  const ticket = { list, id: ids[1], version: 1 };
  assert.equal(go({ bookmark_open: ticket }).entry.id, ids[1]);
  for (const bad of [
    { ...open, bookmark_cursor: undefined }, { ...open, id: ids[1] },
    { ...open, bookmark_walk: 'earlier' }, { ...open, bookmark_walk: undefined },
    { ...open, with_bookmarks: undefined }, { ...open, section: 'relationship' },
    { ...open, bookmark_open: { ...chosen, id: ids[8] } },
    ...[false, null, {}, 1, [], 'wrong', { ...ticket, extra: 1 }, { ...ticket, id: ids[0] },
      { ...ticket, version: 2 }, { ...ticket, version: '1' }, { ...ticket, list: code },
      { ...ticket, list: cursor }, { ...ticket, list: second.list }, { ...ticket, id: ids[9] },
    ].map(bookmark_open => ({ bookmark_open })),
  ]) {
    const out = go(bad);
    assert.equal(out.ok, false);
    assert.deepEqual(Object.keys(out).sort(), ['error', 'ok']);
    assert.doesNotMatch(out.error, /bel_|第9次|bl1\.|bm1\./);
  }
  for (const action of ['add', 'update', 'close', 'list']) {
    assert.equal(put(action, { bookmark_open: ticket, ...(action === 'add' ? { text: '误写' } : {}) }).ok, false);
  }
  assert.equal(put('add', { text: '误写', read_with: [list] }, at + 55).ok, false);
  const brief = pick(ids[0]).bookmarks;
  assert.notEqual(brief.list, list);
  assert.equal(pick(ids[0], { bookmark_open: { ...ticket, list: brief.list } }).entry.id, ids[1]);
  assert.equal(pick(ids[0], { bookmark_open: ticket }).ok, false);
  assert.deepEqual(fs.readFileSync(paths.beliefs), fixed);
  assert.equal(put('add', { text: '另起一页' }, at + 20).ok, true);
  assert.equal(go({ bookmark_open: ticket }).ok, false);
  assert.notEqual(go().bookmarks.list, list);
});
