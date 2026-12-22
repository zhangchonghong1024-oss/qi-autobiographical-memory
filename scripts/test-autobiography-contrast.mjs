// 同一份本机合成收件，走实际写入和切段，再从两个公开查询入口取证。
// 只测定位和逐字读回，不测试模型理解。每个查询与一份原件为一对，重复查询不算独立原件。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { appendMemoryInboxEvent, resolveMemoryCardPaths } from '../src/memory-card.js';
import { ingestMessagesToTraces } from '../src/memory-est.js';
import { memorySearchTool } from '../src/memory-sovereignty-tool.js';
import { recallEpisode } from '../src/memory-autobiography.js';
import { receiptRefs } from '../src/memory-inbox.js';
import { accountKey } from '../src/qq-account-scope.js';

const key = 'private:771', account = accountKey('225');
const start = Date.parse('2026-11-02T08:00:00.000Z');
const next = n => start + n * 86400000;
const middle = ['东门照常开放', '东门临时封闭', '西门照常开放', '西门临时封闭', '这次签收有效', '这次签收无效'];
const front = '渡口日志。' + '雨'.repeat(615);
const tail = '。' + '灯'.repeat(400);
const texts = [...middle.map(word => front + word + tail), '纸船靠岸。', '准备起航。',
  '月'.repeat(3897) + '🌙' + '青铜船票' + '湖'.repeat(97),
  '星图封面' + '线'.repeat(4100) + '金箔夹层'];
function fixture(t) {
  const tmp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(tmp, 'autobio-contrast-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), tmp);
    assert.ok(path.basename(root).startsWith('autobio-contrast-'));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const memoryDir = path.join(root, 'memory');
  fs.mkdirSync(memoryDir);
  const paths = resolveMemoryCardPaths(memoryDir);
  for (const [i, text] of texts.entries()) {
    const isSelf = i === 7;
    assert.ok(appendMemoryInboxEvent(paths, {
      platform: 'qq', kind: 'private', private: true, qqScope: account, conversationKey: key,
      at: new Date(next(i)).toISOString(), platformTimeSec: next(i) / 1000 - 12,
      senderId: isSelf ? '225' : '771', sender: isSelf ? '乙' : '甲', isSelf, isOwner: !isSelf,
      messageId: String(3360 + i), text,
      ...(isSelf && { qqSend: { via: 'assistant', replayed: false } }),
    }));
  }
  const messages = fs.readFileSync(paths.inbox, 'utf8').trim().split('\n').map(r => JSON.parse(r));
  assert.equal(messages.length, texts.length);
  assert.deepEqual(messages.slice(0, -1).map(r => r.text), texts.slice(0, -1));
  assert.notEqual(messages.at(-1).text, texts.at(-1));
  assert.ok(messages.at(-1).original_text_hash);
  const { committed } = ingestMessagesToTraces({ memoryDir, messages, now: next(texts.length), flushAll: true });
  assert.equal(committed.length, texts.length);
  const truth = messages.map((m, i) => {
    const { trace, gist } = committed.find(p => p.trace.payload.turns[0].message_id === m.messageId);
    assert.deepEqual(gist.trace_refs, [trace.trace_id]);
    assert.equal(trace.payload.turns.length, 1);
    const [turn] = trace.payload.turns;
    assert.equal(turn.at, m.at);
    assert.equal(turn.message_id, m.messageId);
    assert.equal(turn.ref, receiptRefs(m)[0]);
    const id = 'in_' + hash('sha256', JSON.stringify(['inbox-evidence-v1', account, key, turn.ref])).slice(0, 32);
    const d = new Date(m.at);
    const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(v => String(v).padStart(2, '0')).join('-');
    return { m, text: texts[i], id, gist, turn, day, i };
  });
  const snapshot = () => [paths.inbox, 'traces.jsonl', 'gists.jsonl'].map(name =>
    hash('sha256', fs.readFileSync(path.resolve(memoryDir, name))));
  return { memoryDir, truth, snapshot };
}

// 每个事件隔一天且只有一句。旧入口按真实给出的梗概编号和版次二次取证。
// 展开前只有位置，不能把它计为读回，也不将梗概中复述的几字算作原话。
function prior({ memoryDir, truth }, query) {
  const ask = fields => memorySearchTool({ memoryDir, query, check_quote: true, limit: 8, maxChars: 5650, ...fields });
  const found = ask({});
  assert.ok(!found.includes('gist_cursor='));
  const hits = [];
  for (const line of found.split('\n')) {
    const id = line.match(/\bgist_id=(\w+)/)?.[1];
    if (!id) continue;
    const version = Number(line.match(/\bgist_version=(\d+)/)?.[1]);
    const row = truth.find(r => r.gist.gist_id === id);
    assert.ok(row && line.includes(row.day));
    assert.equal(version, row.gist.version);
    const detail = ask({ gist_id: id, gist_version: version });
    assert.ok(!detail.includes('gist_cursor='));
    const quotes = detail.split('\n').filter(s => s.includes(row.day))
      .flatMap(s => s.match(/"(?:[^"\\]|\\.)*"$/) ?? []);
    assert.equal(quotes.length, 1);
    const text = JSON.parse(quotes[0]);
    assert.equal(text, row.turn.text);
    hits.push({ i: row.i, text });
  }
  return hits;
}

// 新入口没有结构化 rows。仅比对编号、时刻、续查码和 JSON 引文，不判断解释文案。
// 所有分页、分段都须读到。少一段、多一段或错序都不能冒充原文。
function current({ memoryDir, truth }, cue) {
  const seen = new Set(), hits = new Map();
  let cursor;
  do {
    const query = { cues: [cue], ...(cursor && { cursor }) };
    const result = recallEpisode({ memoryDir, key, account, originalAccount: account, query });
    assert.equal(result.ok, true, result.code);
    const lines = result.text.split('\n');
    for (let k = 0; k < lines.length; k++) {
      const id = lines[k].match(/\bin_[a-f0-9]{32}\b/)?.[0];
      if (!id) {
        assert.ok(!lines[k].startsWith('"'));
        continue;
      }
      const row = truth.find(r => r.id === id);
      assert.ok(row);
      const times = [row.m.at];
      if (row.m.platformTimeSec) times.push(new Date(row.m.platformTimeSec * 1000).toISOString());
      assert.deepEqual(lines[k].match(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g), times);
      const piece = JSON.parse(lines[++k]);
      assert.ok(typeof piece === 'string' && piece.length);
      hits.set(row.i, (hits.get(row.i) ?? '') + piece);
    }
    cursor = result.text.match(/\ba1\.\d+\.\d+\.[a-f0-9]{32}\b/)?.[0];
    if (cursor) {
      assert.ok(!seen.has(cursor) && seen.size < 10);
      seen.add(cursor);
    }
  } while (cursor);
  return [...hits].map(([i, text]) => ({ i, text }));
}

test('实际收件与原迹同源对照，核位置、逐字全句、缺席和写入时已有的截断', t => {
  const f = fixture(t);
  const before = f.snapshot();
  const letters = middle.map((_, i) => i);
  assert.equal(new Set(letters.map(i => texts[i].length)).size, 1);
  assert.equal(new Set(letters.map(i => f.truth[i].turn.text)).size, 1);
  assert.equal(new Set(letters.map(i => texts[i].slice(-400))).size, 1);
  assert.equal(texts[8].length, 4000);
  const tally = {};
  // 先写明每道题的正确位置与完整原件。漏项、串号、错行以及多出来的正文都要失败。
  function compare(name, cue, oldIds, newIds, oldFull) {
    const old = prior(f, cue), now = current(f, cue);
    const indices = hits => hits.map(hit => hit.i).sort((a, b) => a - b);
    const full = hits => indices(hits.filter(hit => hit.text === texts[hit.i]));
    assert.deepEqual(indices(old), oldIds, cue);
    assert.deepEqual(indices(now), newIds, cue);
    assert.deepEqual(full(old), oldFull, cue);
    assert.deepEqual(full(now), newIds, cue);
    const r = tally[name] ??= { queries: 0, oldLocated: 0, oldFull: 0, newLocated: 0, newFull: 0 };
    r.queries++;
    r.oldLocated += old.length;
    r.oldFull += full(old).length;
    r.newLocated += now.length;
    r.newFull += full(now).length;
  }
  for (const [i, word] of middle.entries()) compare('中段区别词', word, [], [i], []);
  compare('共同开头', '渡口日志', letters, letters, []);
  compare('短句', '纸船靠岸', [6], [6], [6]);
  compare('短句', '准备起航', [7], [7], [7]);
  compare('四千字分段', '青铜船票', [], [8], []);
  compare('原件截断后的开头', '星图封面', [9], [], []);
  compare('原件被截去的结尾', '金箔夹层', [], [], []);
  compare('没有此话', '南门临时封闭', [], [], []);
  assert.deepEqual(f.snapshot(), before);
  t.diagnostic(JSON.stringify(tally));
});
