// 全部在临时目录构造。既走正常写入，也保留早期缺字段、归档与坏件的反例。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hash } from 'node:crypto';
import { appendMemoryInboxEvent, resolveMemoryCardPaths } from '../src/memory-card.js';
import { ingestMessagesToTraces } from '../src/memory-est.js';
import { readInboxJournal } from '../src/memory-inbox.js';
import { readInboxEvidence } from '../src/memory-inbox-evidence.js';
import { appendPurgeBarrier, appendSovereigntyEvent, emptySovereigntyState, loadSovereigntyForMemoryDir,
  inboxVersion, messageKeysOf, recordRecalledMessage, sovereigntyPathsFor } from '../src/memory-sovereignty.js';
import { computeTextHash, sourceVersion } from '../src/memory-trace.js';
import { archiveSource } from '../src/memory-source-cache.js';
import { accountKey } from '../src/qq-account-scope.js';

const start = Date.parse('2026-12-12T08:00:00.000Z');
const account = accountKey('201'), key = 'private:382';
const letter = word => '存档'.repeat(300) + word + '。' + '花'.repeat(220);
function msg(n, text, extra = {}) {
  return { at: new Date(start + n * 1000).toISOString(), platform: 'qq', kind: 'private', private: true,
    conversationKey: key, messageId: String(-150 - n), senderId: '382', isOwner: true, isSelf: false,
    qqScope: account, text, ...extra };
}
const self = { senderId: '201', isOwner: false, isSelf: true };
function box(t) {
  const tmp = fs.realpathSync(os.tmpdir());
  const memoryDir = fs.mkdtempSync(path.join(tmp, 'inbox-evidence-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(memoryDir)), tmp);
    assert.ok(path.basename(memoryDir).startsWith('inbox-evidence-'));
    fs.rmSync(memoryDir, { recursive: true, maxRetries: 3, force: true });
  });
  const files = resolveMemoryCardPaths(memoryDir);
  const { sovereigntyPath, purgeBarriersPath } = sovereigntyPathsFor(memoryDir);
  const ask = a => readInboxEvidence({ memoryDir, account, originalAccount: account, key, ...a });
  const raw = (rows, file = files.inbox) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.map(v => JSON.stringify(v) + '\n').join(''));
  };
  const get = a => {
    const answer = ask(a);
    assert.equal(answer.ok, true, answer.code);
    return answer.rows;
  };
  const hide = (id, other = {}) => appendSovereigntyEvent(sovereigntyPath, {
    origin: 'her', op: 'set_shield', target_id: id, value: true, ...other,
  });
  return { memoryDir, files, ask, get, raw, hide, purgeBarriersPath, sovereigntyPath };
}

test('同前 600 字和同尾也能取回中段，隔着问题只按明确的单一引用回指，不改原件', t => {
  const f = box(t);
  const rows = [
    msg(1, letter('我答应了'), { platformTimeSec: start / 1000 }),
    msg(2, letter('我没答应')),
    msg(3, '知道了。', { ...self, replyToMessageId: '-151', qqSend: { via: 'assistant', replayed: false } }),
  ];
  for (const row of rows) assert.ok(appendMemoryInboxEvent(f.files, row));
  const saved = fs.readFileSync(f.files.inbox, 'utf8').trim().split('\n').map(r => JSON.parse(r));
  const { committed } = ingestMessagesToTraces({ memoryDir: f.memoryDir, messages: saved, now: start + 60000, flushAll: true });
  assert.ok(committed.length);
  assert.ok(!fs.readFileSync(path.join(f.memoryDir, 'traces.jsonl'), 'utf8').includes('答应'));
  const digest = () => fs.readdirSync(f.memoryDir, { recursive: true }).sort().map(name => {
    const file = path.join(f.memoryDir, name);
    return [name, fs.statSync(file).isFile() ? hash('sha256', fs.readFileSync(file)) : 'directory'];
  });
  const before = digest();
  const found = f.get();
  assert.deepEqual(found.map(v => v.text), rows.map(v => v.text));
  assert.deepEqual(found.map(v => v.speaker), ['other', 'other', 'self']);
  assert.equal(found[0].occurredAt, new Date(start).toISOString());
  assert.equal(found[0].recordedAt, rows[0].at);
  assert.equal(found[1].occurredAt, null);
  assert.equal(found[2].replyTo, found[0].id);
  for (const entry of found) {
    assert.match(entry.id, /^in_[a-f0-9]{32}$/);
    assert.equal(entry.source, 'inbox');
    assert.ok(!JSON.stringify(entry).includes(account));
    assert.ok(!JSON.stringify(entry).includes(key));
  }
  assert.deepEqual(f.get({ sovereigntyState: loadSovereigntyForMemoryDir(f.memoryDir) }), found);
  assert.deepEqual(digest(), before);
});

test('引用有本方标志但对应消息来自对方，不能宣称已核或让后句带回', t => {
  const f = box(t);
  f.raw([msg(1, '第一份说明'), msg(2, '错接的回复', { quoteSelf: true, replyToMessageId: '-151' }),
    msg(3, '依赖也隔离', { replyToMessageId: '-152' }), msg(4, '本方叙述', self),
    msg(5, '引用成立', { quoteSelf: true, replyToMessageId: '-154' })]);
  assert.deepEqual(f.get().map(e => e.text), ['第一份说明', '本方叙述', '引用成立']);
});

test('旧件只给原接管账号，月档、轮转件与现用收件重叠不重复，更换文件位置仍能核回', t => {
  const f = box(t);
  const old = msg(1, letter('早期原话'), { qqScope: undefined, messageId: undefined, private: undefined, kind: undefined });
  const later = msg(2, '下一件', { ...self });
  f.raw([old, later]);
  const first = f.get();
  assert.equal(first.length, 2);
  assert.equal(first[0].legacyScope, true);
  assert.deepEqual(f.get({ originalAccount: accountKey('321') }), first.slice(1));
  assert.deepEqual(f.get({ account: accountKey('321') }), []);
  f.raw([old], path.join(f.files.inboxArchiveDir, '2026-12.jsonl'));
  f.raw([old], f.files.inbox + '.1');
  f.raw([later]);
  assert.deepEqual(f.get(), first);
  assert.equal(f.ask({ key: 'group:382' }).code, 'INBOX_SCOPE');
  assert.equal(f.ask({ key: 'private:201' }).code, 'INBOX_SCOPE');
  assert.equal(f.ask({ account: '' }).code, 'INBOX_SCOPE');
  assert.deepEqual(f.get({ key: 'private:441' }), []);
});

test('回想可跳过维护摘要。整月只在取用时读一次，错月和取用前替换仍拒绝', t => {
  const f = box(t);
  const archive = path.join(f.files.inboxArchiveDir, '2026-11.jsonl');
  const prior = msg(0, '投递前的旧信', { at: '2026-11-15T08:10:05Z' });
  const fresh = msg(1, '另一个月的新信');
  f.raw([prior], archive);
  f.raw([fresh]);
  f.raw([fresh], f.files.inbox + '.1');
  const eager = readInboxJournal(f.files);
  const values = journal => journal.streams.flatMap(stream => stream.values ?? stream.load());
  const lines = values(eager);
  assert.equal(eager.streams[0].head.n, 1);
  assert.equal(lines.length, 2);
  const lookup = () => readInboxJournal(f.files, { heads: false });
  const lazy = lookup();
  assert.equal(lazy.streams[0].head, undefined);
  assert.deepEqual(values(lazy), lines);
  assert.deepEqual(f.get().map(r => r.text), [prior.text, fresh.text]);
  const stale = lookup();
  f.raw([{ ...prior, text: '后来另换了一条较长的内容' }], archive);
  assert.throws(() => values(stale), { code: 'INBOX_CHANGED' });
  f.raw([fresh], archive);
  assert.throws(() => values(lookup()), { code: 'INBOX_INVALID' });
  const blocked = f.ask();
  assert.ok(!blocked.ok && !blocked.rows);
});

test('省去截止后的正文仍须核同号和现时撤回。只读判断也不能跳过坏月档', t => {
  const f = box(t);
  const one = msg(1, '灯台');
  const two = msg(2, '看到了。', { ...self, replyToMessageId: one.messageId });
  const later = msg(4, '后天出发。');
  const rows = [one, two, later];
  f.raw(rows);
  const through = ms => readInboxEvidence({ memoryDir: f.memoryDir, account, originalAccount: account, key }, ms);
  const cutoff = Date.parse(two.at);
  const all = f.get();
  assert.equal(all.length, 3);
  assert.equal(all[1].replyTo, all[0].id);
  assert.deepEqual(through(cutoff).rows, all.slice(0, 2));
  assert.deepEqual(through(null).rows, []);
  assert.equal(through('bad').ok, false);
  for (const extra of [
    { ...later, messageId: ' ' + one.messageId + ' ' },
    { ...later, message_id: one.messageId }, { ...later, messageId: Number(one.messageId), sensitive: true },
    { ...later, messageId: one.messageId, isOwner: false },
  ]) {
    f.raw([one, two, extra]);
    assert.deepEqual(through(cutoff).rows, []);
  }
  f.raw(rows);
  recordRecalledMessage(f.memoryDir, { messageId: one.messageId, conversationKey: key, qqScope: account });
  assert.deepEqual(through(cutoff).rows, []);
  f.raw([later], path.join(f.files.inboxArchiveDir, '2026-10.jsonl'));
  assert.equal(through(null).ok, false);
});

test('同号冲突不挑版本。多引、缺引、同刻、异号、旧档或目标不可见时不给指向', t => {
  const f = box(t);
  const a = msg(1, '开门吗？'), b = msg(2, '收到。', { ...self, replyToMessageId: '-151' });
  for (const extra of [
    { ...a, text: '关门吗？' }, { ...b, replyToMessageId: '-199' }, { ...a, isOwner: false }, { ...a, sensitive: true },
  ]) {
    f.raw([a, b, extra]);
    const rows = f.get();
    assert.deepEqual(rows.map(r => r.text), extra.messageId === a.messageId ? [] : [a.text]);
  }
  for (const extra of [
    { replyIncomplete: true }, { replyToMessageIds: ['-151', '-156'], replyToMessageId: undefined },
    { at: a.at }, { replyToMessageId: '-152' }, { qqScope: undefined }, { messageId: undefined },
  ]) {
    f.raw([a, { ...b, ...extra }]);
    const rows = f.get();
    assert.deepEqual(rows.map(r => r.text), [a.text]);
  }
  f.raw([a, b, { ...a, qqScope: accountKey('321') }, { ...a, conversationKey: 'private:438', senderId: '438' }]);
  const matched = f.get();
  assert.equal(matched.length, 2);
  assert.equal(matched[1].replyTo, matched[0].id);
  recordRecalledMessage(f.memoryDir, { messageId: a.messageId, conversationKey: key, qqScope: account });
  assert.deepEqual(f.get(), []);
});

test('不交付残段、敏感占位、未知署名、越域及账号冲突，附带字段不能伪造身份', t => {
  const f = box(t);
  const bad = [
    { private: false }, { groupId: '301' }, { groupName: '不属此处' }, { platform: 'pet' }, { kind: 'group' }, { qqScope: '' },
    { conversation_key: key }, { qq_scope: account }, { messageId: 'not-number' }, { senderId: '444' },
    { ...self, senderId: '444' }, { isOwner: false }, { isSelf: true }, { isSelf: 'false' },
    { isSelf: undefined }, { private: 'yes' }, { privacyDomain: 'private_self' }, { privacyDomain: 'external_third_party' },
    { textTruncated: true }, { media: [{ kind: 'voice' }] }, { original_text_hash: computeTextHash('未截段') },
    { text: '密码=[已隐藏]' }, { text: '（链接已省略）' }, { text: '***' }, { text: '/工具' },
    { sensitive: true }, { shielded: true }, { recalled: true }, { eventKind: 'poke' },
    { text: '断'.repeat(4000) + '…' }, { text: '断'.repeat(600) + '…' }, { text: '坏\ud800' }, { text: '坏\ufffd' },
  ];
  f.raw(bad.map((fields, i) => msg(i, '不应出现', fields)));
  assert.deepEqual(f.get(), []);
  f.raw([]);
  assert.ok(appendMemoryInboxEvent(f.files, msg(50, '字'.repeat(4001))));
  assert.deepEqual(f.get(), []);
});

test('只有收件撤回提示、按摘要真删、按消息号收起和无编号原迹都生效，不因同文连带屏蔽可区分原件', t => {
  const f = box(t);
  const a = msg(1, letter('藏起')), b = msg(2, a.text), c = msg(3, '撤回的句子'), d = msg(4, letter('已真删'));
  const notice = msg(5, '', { eventKind: 'recall', messageId: undefined, recalledMessageId: c.messageId });
  f.raw([a, b, c, d, notice]);
  f.hide('mem_hidden', { message_keys: messageKeysOf(a) });
  appendPurgeBarrier(f.purgeBarriersPath, { origin: 'her', target_id: 'mem_purge', target_content_hash: computeTextHash(d.text) });
  assert.deepEqual(f.get().map(r => r.recordedAt), [b.at]);
  const old = msg(7, letter('无编号'), { messageId: undefined });
  f.raw([old]);
  const { committed } = ingestMessagesToTraces({ memoryDir: f.memoryDir, messages: [old], now: start + 60000, flushAll: true });
  assert.equal(f.get().length, 1);
  f.hide(committed[0].trace.trace_id);
  assert.deepEqual(f.get(), []);
});

test('缺目录、其他角色的权限、过期状态和半条坏档都明确失败，错误不带原文', t => {
  const f = box(t);
  f.raw([msg(2, '没有损坏的原句')]);
  const state = loadSovereigntyForMemoryDir(f.memoryDir);
  assert.equal(f.get({ sovereigntyState: state }).length, 1);
  assert.equal(box(t).ask({ sovereigntyState: state }).code, 'INBOX_CHANGED');
  assert.equal(f.ask({ sovereigntyState: emptySovereigntyState() }).ok, false);
  f.raw([msg(2, '已经变化的原句')]);
  assert.equal(f.ask({ sovereigntyState: state }).code, 'INBOX_CHANGED');
  assert.equal(f.ask({ memoryDir: path.join(f.memoryDir, 'missing') }).ok, false);
  for (const target of [f.files.inbox, f.sovereigntyPath, path.join(f.memoryDir, 'memory-card-full.jsonl')]) {
    if (target.endsWith('full.jsonl')) f.hide('mem_missing');
    fs.appendFileSync(target, '{"损坏的行"');
    const answer = f.ask();
    assert.equal(answer.ok, false);
    assert.ok(answer.code && answer.hint && answer.error && !answer.rows && !JSON.stringify(answer).includes('损坏的行'));
    if (target === f.files.inbox) f.raw([msg(1, '一封合成信')]);
    else fs.unlinkSync(target);
  }
});

test('多引不可缩为单引。撤回其中一条后连节选、引用链都不透出，其余原件照常读', t => {
  const f = box(t);
  const a = msg(1, '不要转述白色船票的事'), b = msg(2, '码头的风大吗？');
  const c = msg(3, '你提过白色船票，我记得。', { ...self, replyToMessageIds: [a.messageId, b.messageId] });
  const d = msg(4, '嗯。', { replyToMessageId: c.messageId });
  const e = msg(5, '[引用 甲：不要转述白色船票的事] 什么？', { qqScope: undefined });
  const g = msg(6, '[引用 甲：不要转述白色船票的事…] 收到');
  const h = msg(7, '你说的白色船票', { ...self, replyToMessageId: a.messageId });
  f.raw([a, b, c, d, e, g, h]);
  const before = f.get();
  assert.deepEqual(before.map(r => r.text), [a, b, c, d, h].map(r => r.text));
  assert.equal(before[2].replyTo, undefined);
  assert.equal(before[3].replyTo, before[2].id);
  recordRecalledMessage(f.memoryDir, { conversationKey: key, qqScope: account, messageId: a.messageId });
  assert.deepEqual(f.get(), [before[1]]);
  f.raw([b, c, d, e, g, h]);
  assert.deepEqual(f.get(), [before[1]]);
});

test('平台秒数晚于入箱时刻或缺失则留空。坏日历日期、缺时区会让本次读取失败', t => {
  const f = box(t);
  const sec = start / 1000;
  f.raw([msg(1, '甲', { platformTimeSec: sec + 2 }), msg(2, '乙', { platformTimeSec: sec + 2 }),
    msg(3, '丙', { platformTimeSec: start }), msg(4, '丁', { ...self, platformTimeSec: sec })]);
  assert.deepEqual(f.get().map(m => m.occurredAt), [null, new Date(start + 2000).toISOString(), null, null]);
  for (const at of ['2026-11-31T00:00:00.000Z', '2026-11-01T00:00:00']) {
    f.raw([msg(1, '甲'), msg(2, '乙', { at })]);
    const answer = f.ask();
    assert.ok(!answer.ok && !answer.rows);
  }
});

test('读到收件的同时撤回，当前整批作废。下一次只交出剩余可见原件', t => {
  const f = box(t);
  const a = msg(1, '被撤回'), b = msg(2, '仍可见');
  f.raw([a, b]);
  const state = loadSovereigntyForMemoryDir(f.memoryDir);
  const original = fs.readFileSync;
  let changed = false;
  const mock = t.mock.method(fs, 'readFileSync', (...args) => {
    const bytes = original(...args);
    if (!changed && args[0] === f.files.inbox) {
      changed = true;
      recordRecalledMessage(f.memoryDir, { conversationKey: key, qqScope: account, messageId: a.messageId });
    }
    return bytes;
  });
  const answer = f.ask({ sovereigntyState: state });
  mock.mock.restore();
  assert.ok(changed);
  assert.ok(!answer.ok && !answer.rows);
  assert.deepEqual(f.get().map(r => r.text), [b.text]);
});

test('旧卡的多行气泡和无省略号截断也受整卡屏蔽，非连续行不作同一气泡', t => {
  const f = box(t);
  const a = msg(1, '旧提问'), b = msg(2, '另一提问');
  const answer = text => ({ ...self, messageId: undefined, text });
  const partial = msg(3, '', answer('第一行\n第二行'));
  const long = msg(4, '', answer(letter('不能越过旧卡裁剪位置')));
  const other = msg(5, '', answer('第一行\n第三行'));
  f.raw([a, b, partial, long, other]);
  f.raw([a, b].map((q, i) => ({ id: 'mem_b' + i, source: 'qq-owner', text: q.text, conversationKey: key,
    botReply: i ? long.text.slice(0, 600) : partial.text + '\n第三行',
    messageRefs: [{ message_id: q.messageId }] })), path.join(f.memoryDir, 'memory-card-full.jsonl'));
  const visible = f.get();
  assert.equal(visible.length, 5);
  f.hide('mem_b0');
  f.hide('mem_b1');
  assert.deepEqual(f.get(), [visible[4]]);
});

test('旧卡只有追加的气泡有凭据。两种拼接都不得借它放行整卡的旧内容', t => {
  for (const source of ['qq-owner', 'qq-self']) {
    const f = box(t);
    const a = msg(1, '有号问题');
    const b = msg(2, '无编号旧答复', { ...self, messageId: undefined });
    const c = msg(3, '有号新气泡', self);
    const d = msg(4, '无关内容');
    f.raw([a, b, c, d]);
    const owner = source === 'qq-owner';
    const joined = [b.text, c.text].join('\n');
    const ref = r => ({ message_id: r.messageId, text_hash: computeTextHash(r.text) });
    f.raw([{ id: 'mem_mix', conversationKey: key, source, text: owner ? a.text : joined,
      ...(owner && { botReply: joined }), messageRefs: owner ? [ref(a), ref(c)] : [ref(c)] }],
    path.join(f.memoryDir, 'memory-card-full.jsonl'));
    assert.equal(f.get().length, 4);
    f.hide('mem_mix');
    assert.deepEqual(f.get().map(row => row.text), owner ? [d.text] : [a.text, d.text]);
  }
});

test('早期无号原件按整段卡片收起，放开后可以再次查证', t => {
  const f = box(t);
  const a = msg(1, '未编号的旧原件', { qqScope: undefined, messageId: undefined });
  const b = msg(2, '只有一封信有编号'), c = msg(3, '这句答复没编号', { ...self, messageId: undefined });
  f.raw([a, b, c]);
  f.raw([{ id: 'mem_old', text: a.text, conversationKey: key },
    { id: 'mem_reply', source: 'qq-owner', text: b.text, botReply: c.text, conversationKey: key,
      messageRefs: [{ message_id: b.messageId }] }], path.join(f.memoryDir, 'memory-card-full.jsonl'));
  const before = f.get();
  assert.equal(before.length, 3);
  f.hide('mem_reply');
  assert.deepEqual(f.get(), [before[0]]);
  f.hide('mem_old');
  assert.deepEqual(f.get(), []);
  f.hide('mem_old', { value: false });
  f.hide('mem_reply', { value: false });
  assert.deepEqual(f.get(), before);
});

test('无编号的同一凭据有多种解释时不按行序挑一个。轮转重叠按出现次数核，另一次同文仍可查', t => {
  const f = box(t);
  const a = msg(10, '沿路有风。', { messageId: undefined, platformTimeSec: start / 1000 });
  const b = msg(11, a.text, { messageId: undefined }), c = msg(10, '另一种文字。', { messageId: undefined });
  const d = msg(10, a.text, { ...self, messageId: undefined });
  f.raw([a, b, c, d]);
  const initial = f.get();
  assert.equal(initial.length, 4);
  const want = initial.filter(r => r.occurredAt === null).map(r => r.id).sort();
  for (const extra of [
    a, { ...a, platformTimeSec: a.platformTimeSec + 2 }, { ...a, text: ' ' + a.text },
    { ...a, sensitive: true }, { ...a, isOwner: false }, { ...a, replyIncomplete: true },
    { ...a, original_text_hash: computeTextHash('旧件有缺') }, { ...a, messageId: null },
    { ...a, replyToMessageId: '-335' }, { ...a, platform: 'qq', textTruncated: true },
  ]) {
    for (const rows of [[a, extra, b, c, d], [d, c, b, extra, a]]) {
      f.raw(rows);
      // A source-level sensitive mark has stronger scope. Without message
      // numbers even a same-text second occurrence cannot be disambiguated.
      const expected = extra.sensitive ? initial.filter(r => r.text === c.text).map(r => r.id) : want;
      assert.deepEqual(f.get().map(r => r.id).sort(), expected);
    }
  }
  const archive = path.join(f.files.inboxArchiveDir, '2026-12.jsonl');
  f.raw([a], archive);
  f.raw([a], f.files.inbox + '.1');
  f.raw([a, b, c, d]);
  assert.deepEqual(f.get().map(r => r.id).sort(), initial.map(r => r.id).sort());
  f.raw([a, a], archive);
  assert.deepEqual(f.get().map(r => r.id).sort(), want);
  f.raw([a], archive);
  f.raw([b, c, d, { ...a, qqScope: accountKey('321') }]);
  assert.deepEqual(f.get().map(r => r.id).sort(), initial.map(r => r.id).sort());
});

test('几十年的月档跨过 128 份后，反复核文件版本不应每轮把整套稳定原件再读一遍', async t => {
  const f = box(t);
  const months = Array.from({ length: 180 }, (_, i) => {
    const at = new Date(2001, i, 10, 8);
    const name = at.getFullYear() + '-' + String(at.getMonth() + 1).padStart(2, '0') + '.jsonl';
    const file = path.join(f.files.inboxArchiveDir, name);
    f.raw([msg(i, '旧月档一条', { at: at.toISOString() })], file);
    return file;
  });
  // Stable files only. Recent writes must still be rehashed, even if their
  // size and last modification time match the previous content.
  await new Promise(resolve => setTimeout(resolve, 100));
  const before = inboxVersion(f.memoryDir);
  const open = fs.openSync;
  let reads = 0;
  try {
    fs.openSync = (file, ...args) => {
      if (months.includes(file)) reads++;
      return open(file, ...args);
    };
    assert.equal(inboxVersion(f.memoryDir), before);
    assert.ok(reads < 12, '稳定月档仍被整套打开 ' + reads + ' 次');
    const target = months[13], stamp = fs.statSync(target);
    const a = fs.readFileSync(target, 'utf8');
    fs.writeFileSync(target, a.replace('条', '张'));
    fs.utimesSync(target, stamp.atime, stamp.mtime);
    assert.notEqual(inboxVersion(f.memoryDir), before);
    fs.writeFileSync(target, a);
    assert.equal(inboxVersion(f.memoryDir), before);
    fs.writeFileSync(months.at(-1), '');
    assert.notEqual(inboxVersion(f.memoryDir), before);
  } finally { fs.openSync = open; }
});

test('月档内同一轮查证只解析一次正文，权限另核。旧月加撤回、坏件和再恢复都立即生效', t => {
  const f = box(t);
  let chosen;
  const token = '红砖窑专用样本';
  for (let i = 0; i < 162; i++) {
    const at = new Date(2005, i, 15, 12);
    const name = at.getFullYear() + '-' + String(at.getMonth() + 1).padStart(2, '0') + '.jsonl';
    const file = path.join(f.files.inboxArchiveDir, name);
    const row = msg(i, token, { at: at.toISOString() });
    if (i === 1) chosen = { file, row };
    f.raw([row], file);
  }
  const first = loadSovereigntyForMemoryDir(f.memoryDir);
  assert.equal(first.warnings.length, 0);
  const parse = JSON.parse;
  let reads = 0;
  try {
    JSON.parse = (source, ...args) => {
      if (typeof source === 'string' && source.includes(token)) reads++;
      return parse(source, ...args);
    };
    assert.equal(f.get().length, 162);
    assert.equal(reads, 162);
  } finally { JSON.parse = parse; }
  const { file, row } = chosen;
  const recall = { eventKind: 'recall', recalledMessageId: row.messageId, conversationKey: key, qqScope: account, at: row.at };
  f.raw([row, recall], file);
  assert.equal(f.ask({ sovereigntyState: first }).ok, false);
  assert.equal(f.get().length, 161);
  assert.equal(f.get().length, 161);
  fs.appendFileSync(file, '{');
  assert.equal(f.ask().ok, false);
  f.raw([row, recall], file);
  assert.equal(f.get().length, 161);
});

test('前后版本没变也必须核实实际读到的字节。旧月、热收件和权限只要有一份错读就不交付', t => {
  for (const kind of ['month', 'current', 'authority']) {
    const f = box(t);
    const file = kind === 'month' ? path.join(f.files.inboxArchiveDir, '2026-12.jsonl') : f.files.inbox;
    const row = msg(12, '应当保持收起');
    f.raw([row], file);
    appendSovereigntyEvent(f.sovereigntyPath, { origin: 'her', op: 'set_shield', value: true, target_id: 'mem_1',
      message_keys: messageKeysOf(row) });
    assert.equal(f.get().length, 0);
    const target = kind === 'authority' ? f.sovereigntyPath : file;
    const read = fs.readFileSync;
    let seen = 0, result;
    try {
      fs.readFileSync = (p, ...args) => {
        if (p !== target) return read(p, ...args);
        seen++;
        const body = kind === 'authority' ? '' : JSON.stringify(msg(13, '临时错读正文')) + '\n';
        return args[0] === 'utf8' ? body : Buffer.from(body);
      };
      result = f.ask();
    } finally { fs.readFileSync = read; }
    assert.ok(seen > 0);
    assert.equal(result.ok, false, kind);
    assert.doesNotMatch(JSON.stringify(result), /临时错读|保持收起/);
    assert.equal(f.get().length, 0);
  }
});

test('核对撤回的流式读取不发布版本之外的空限制', t => {
  const f = box(t);
  const row = msg(4, '海上灯塔');
  const recall = { at: row.at, conversationKey: key, eventKind: 'recall', qqScope: account, recalledMessageId: row.messageId };
  f.raw([row, recall]);
  const size = fs.statSync(f.files.inbox).size;
  const read = fs.readSync;
  let altered = false, state;
  try {
    fs.readSync = (fd, buf, ...rest) => {
      const n = read(fd, buf, ...rest);
      if (n === size && buf.length === size) {
        // Same byte count, no notice. No change on disk.
        buf.fill(32, Buffer.byteLength(JSON.stringify(row) + '\n'));
        altered = true;
      }
      return n;
    };
    state = loadSovereigntyForMemoryDir(f.memoryDir);
  } finally { fs.readSync = read; }
  assert.equal(altered, true);
  assert.ok(state.warnings.length);
  assert.equal(f.ask({ sovereigntyState: state }).ok, false);
  assert.equal(f.get().length, 0);
});

test('年历粗查只留下时间和方向。细查保留跨月全部前提，并拒绝二次读取被换过的一页', t => {
  const f = box(t);
  const file = path.join(f.files.inboxArchiveDir, '1991-04.jsonl');
  const a = msg(1, '春天的纸稿', { at: '1991-04-15T04:00:00Z' });
  const b = msg(2, '第二份纸稿', { at: '1991-04-16T04:00:00Z' });
  const c = msg(3, '两张图一起用了', { ...self, replyToMessageIds: [b.messageId, a.messageId] });
  const d = msg(4, '北斗的图案', { replyToMessageId: c.messageId });
  const e = msg(5, '同年的散句');
  f.raw([b, a], file);
  f.raw([d, e, c]);
  const opts = { memoryDir: f.memoryDir, key, account, originalAccount: account };
  const query = { mode: 'calendar', unit: 'day', clock: 'recorded', cues: ['北斗'], offsetMinutes: 480 };
  const brief = readInboxEvidence(opts, Infinity, query);
  assert.deepEqual(brief, { ok: true, dates: [{ recordedAt: d.at, occurredAt: null, speaker: 'other' }] });
  const dive = { ...query, unit: 'entry', from: d.at, to: d.at };
  const full = f.get().slice(0, 4);
  assert.deepEqual(full.map(r => r.text), [a, b, c, d].map(r => r.text));
  const expected = { ok: true, rows: full };
  const ask = p => readInboxEvidence(opts, Infinity, p);
  assert.deepEqual(ask(dive), expected);
  assert.deepEqual(ask({ mode: 'find', cues: ['北斗', '两张'] }), expected);
  assert.deepEqual(ask({ mode: 'basis', id: full[3].id }), expected);
  const read = fs.readFileSync;
  let visits = 0;
  try {
    fs.readFileSync = (p, ...args) => {
      if (p === file && ++visits === 2) return Buffer.from(read(p, 'utf8').replace('春天', '严冬'));
      return read(p, ...args);
    };
    const result = ask(dive);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /纸稿|北斗|春天|严冬/);
  } finally { fs.readFileSync = read; }
  assert.equal(visits, 2);
  assert.deepEqual(ask(dive), expected);
  recordRecalledMessage(f.memoryDir, { conversationKey: key, qqScope: account, messageId: a.messageId });
  assert.deepEqual(ask(dive), { ok: true, rows: [] });
  assert.deepEqual(ask(query), { ok: true, dates: [] });
});

test('换时区后旧年末的 UTC 时刻没变，月档与轮转件仍只算一次。真错月、同档重件不能借机通过', t => {
  const old = process.env.TZ;
  t.after(() => {
    if (old === undefined) delete process.env.TZ;
    else process.env.TZ = old;
  });
  for (const [was, now, saved, instant] of [
    ['Asia/Shanghai', 'Pacific/Honolulu', '2031-01', '2030-12-31T16:02:10Z'],
    ['Pacific/Honolulu', 'Asia/Shanghai', '2030-12', '2031-01-01T00:02:10Z'],
  ]) {
    process.env.TZ = was;
    const f = box(t);
    const a = msg(1, '年末的证词', { at: instant });
    const b = msg(2, '后来确实如此', { at: '2031-02-02T05:00:00Z', replyToMessageId: a.messageId });
    const file = path.join(f.files.inboxArchiveDir, saved + '.jsonl');
    f.raw([a], file);
    f.raw([b]);
    const before = f.get();
    assert.equal(before.length, 2);
    const check = () => {
      assert.deepEqual(f.get(), before);
      const plan = { mode: 'find', cues: ['后来'] };
      const out = readInboxEvidence({ memoryDir: f.memoryDir, key, account, originalAccount: account }, Infinity, plan);
      assert.deepEqual(out.rows, before);
    };
    process.env.TZ = now;
    check();
    f.raw([a], f.files.inbox + '.1');
    check();
    f.raw([a, b]);
    check();
    f.raw([a, a], file);
    assert.deepEqual(f.get(), []);
    f.raw([a], file);
    f.raw([a, a, b]);
    assert.deepEqual(f.get(), []);
    f.raw([a, b]);
    f.raw([{ ...a, at: '2030-10-18T00:00:00Z' }], file);
    assert.equal(f.ask().ok, false);
    f.raw([a], file);
    recordRecalledMessage(f.memoryDir, { conversationKey: key, qqScope: account, messageId: a.messageId });
    assert.deepEqual(f.get(), []);
  }
});

test('稳定老档初见时核对已打开的文件身份，同长替身不能进入缓存', t => {
  const { memoryDir, raw } = box(t);
  const file = path.join(memoryDir, 'a.jsonl'), other = path.join(memoryDir, 'b.jsonl');
  raw([{ id: 'old' }], file);
  raw([{ id: 'new' }], other);
  const later = Date.now() + 3000;
  t.mock.method(Date, 'now', () => later);
  const open = fs.openSync;
  const hook = t.mock.method(fs, 'openSync', (target, ...args) => open(target === file ? other : target, ...args));
  assert.throws(() => archiveSource(file), /版本|变化/);
  assert.throws(() => sourceVersion(file, { digest: true }), /版本|变化/);
  hook.mock.restore();
  assert.equal(archiveSource(file).rows[0].id, 'old');
});

test('有已核摘要时按本次实际读到的字节核对，错版不能进入缓存', t => {
  const { memoryDir, raw } = box(t);
  const file = path.join(memoryDir, 'a.jsonl');
  raw([{ id: 'old' }], file);
  const later = Date.now() + 3000;
  t.mock.method(Date, 'now', () => later);
  sourceVersion(file, { digest: true });
  const read = fs.readSync;
  const hook = t.mock.method(fs, 'readSync', (fd, buf, ...args) => {
    const count = read(fd, buf, ...args);
    if (count > 0) buf.write('new', buf.indexOf('old'));
    return count;
  });
  assert.throws(() => archiveSource(file), /版本/);
  hook.mock.restore();
  assert.equal(archiveSource(file).rows[0].id, 'old');
});

test('超大单份跨块核全，整行 UTF-8、终行无换行、错月、坏尾和同号歧义都与原入口一致', t => {
  const f = box(t);
  const a = msg(1, '先收到的风铃 🎐');
  const b = msg(2, '后来收到了旧信', { ...self, replyToMessageId: a.messageId });
  const older = msg(0, '上一个月', { at: '2026-11-13T12:00:00Z' });
  const opts = { memoryDir: f.memoryDir, account, originalAccount: account, key };
  f.raw([b, older, a]);
  const expected = f.get();
  assert.deepEqual(expected.map(r => r.text), [older, a, b].map(r => r.text));
  const block = 256 * 1024;
  const encode = x => JSON.stringify(x);
  const body = '\uFEFF' + encode(b) + '\r\n' + (' '.repeat(block) + '\r\n').repeat(16) + encode(older) + '\n';
  const bytes = Buffer.from(body + ' \t' + encode(a));
  const ask = (time, q) => readInboxEvidence(opts, time, q);
  fs.writeFileSync(f.files.inbox, bytes);
  assert.deepEqual(f.get(), expected);
  assert.deepEqual(ask(Infinity, { mode: 'find', cues: ['旧信'] }).rows, expected.slice(1));
  assert.deepEqual(ask(Date.parse(a.at)).rows, expected.slice(0, 2));
  assert.equal(ask(null).ok, true);
  const journal = readInboxJournal(f.files, { heads: false, portable: true, evidenceOnly: true });
  assert.ok(journal.streams.length > 8);
  assert.throws(() => readInboxJournal(f.files, { evidenceOnly: true }), { code: 'INBOX_INVALID' });
  assert.deepEqual(readInboxJournal(f.files).streams.map(g => g.values.length), [1, 2]);
  fs.appendFileSync(f.files.inbox, '\n' + encode(a));
  assert.deepEqual(f.get(), expected.slice(0, 1));
  const tail = Buffer.from(body + encode(a) + '\n');
  for (const invalid of ['{', Buffer.from([0xed, 0xa0, 0xbf]), encode({ ...a, at: '2026-11-31T12:00:00Z' }),
    encode({ ...a, extra: { reasoning: '不能进入' } })]) {
    fs.writeFileSync(f.files.inbox, Buffer.concat([tail, Buffer.from(invalid)]));
    for (const when of [null, Date.parse(a.at), Infinity]) {
      const result = ask(when);
      assert.equal(result.code, 'INBOX_UNVERIFIED');
      assert.doesNotMatch(JSON.stringify(result), /风铃|旧信|不能进入/);
    }
  }
  fs.mkdirSync(f.files.inboxArchiveDir, { recursive: true });
  fs.writeFileSync(f.files.inbox, '');
  const file = path.join(f.files.inboxArchiveDir, '2026-12.jsonl');
  fs.writeFileSync(file, bytes);
  assert.equal(f.ask().ok, false);
  fs.writeFileSync(file, Buffer.from(body.replace(encode(older), '') + encode(a)));
  assert.deepEqual(f.get(), expected.slice(1));
});

test('大档分块取证保留轮转同档重件、跨档副本、原始拼写和不同时区的归档顺序', t => {
  const f = box(t);
  const previous = process.env.TZ;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  process.env.TZ = 'Pacific/Honolulu';
  const instant = { at: '2030-12-31T17:12:21Z' };
  const a = msg(1, '并排的第一封 🎐', instant);
  const b = msg(2, '并排的第二封', instant);
  const c = msg(3, '并排的第三封', instant);
  const d = msg(4, '它们的答复', { at: '2031-01-04T12:00:00Z', replyToMessageIds: [a.messageId, b.messageId] });
  const file = path.join(f.files.inboxArchiveDir, '2031-01.jsonl');
  const write = (rows, padding = false) => {
    const text = rows.map(r => ' \t' + JSON.stringify(r) + '\t ').join('\r\n');
    fs.writeFileSync(f.files.inbox, (padding ? (' '.repeat(262143) + '\n').repeat(16) : '') + text);
  };
  f.raw([c], file);
  f.raw([a], f.files.inbox + '.1');
  write([a, b, c, d]);
  const before = f.get();
  assert.deepEqual(before.map(r => r.text), [a, b, c, d].map(r => r.text));
  write([a, b, c, d], true);
  assert.deepEqual(f.get(), before);
  write([a, b, c, d, a], true);
  assert.deepEqual(f.get(), before.slice(1, 3));
  write([a, b, c, d], true);
  f.raw([a, a], f.files.inbox + '.1');
  assert.deepEqual(f.get(), before.slice(1, 3));
  f.raw([a], f.files.inbox + '.1');
  fs.appendFileSync(f.files.inbox + '.1', JSON.stringify(c).replace('{', '{ ') + '\n');
  assert.deepEqual(f.get(), before.filter(r => r.text !== c.text));
  f.raw([a], f.files.inbox + '.1');
  f.raw([c], path.join(f.files.inboxArchiveDir, '2030-12.jsonl'));
  assert.deepEqual(f.get(), before.filter(r => r.text !== c.text));
});

test('分块重核实际字节，整份轮转件同文也不能掩盖临时错读或后半句的坏时区', t => {
  const f = box(t);
  const a = msg(1, '从船头看过去');
  const b = msg(2, '过了河', { replyToMessageId: a.messageId });
  const file = f.files.inbox;
  const copy = file + '.1';
  f.raw([a, b]);
  const expected = f.get();
  const head = JSON.stringify(a) + '\n';
  const bytes = Buffer.from(head + ('\t'.repeat(262143) + '\n').repeat(16) + JSON.stringify(b) + '\n');
  fs.writeFileSync(file, bytes);
  fs.writeFileSync(copy, bytes);
  assert.deepEqual(f.get(), expected);
  const read = fs.readSync;
  let swaps = 0;
  try {
    fs.readSync = (fd, buf, offset, length, pos) => {
      const n = read(fd, buf, offset, length, pos);
      if (pos === 0 && length === bytes.length) {
        swaps++;
        buf.write('岸', bytes.indexOf('船'));
      }
      return n;
    };
    const fail = f.ask();
    assert.equal(fail.code, 'INBOX_UNVERIFIED');
    assert.doesNotMatch(JSON.stringify(fail), /船头|岸头|过了河/);
  } finally { fs.readSync = read; }
  assert.ok(swaps > 0);
  assert.deepEqual(f.get(), expected);
  fs.appendFileSync(copy, JSON.stringify(a) + '\n');
  assert.deepEqual(f.get(), []);
  fs.writeFileSync(copy, bytes);
  const wrong = msg(3, '时间无效', { at: '2026-12-12T08:00:03+25:00' });
  fs.appendFileSync(file, JSON.stringify(wrong) + '\n');
  assert.equal(f.ask().code, 'INBOX_UNVERIFIED');
  fs.writeFileSync(file, bytes);
  assert.deepEqual(f.get(), expected);
});
