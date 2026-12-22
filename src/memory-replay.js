// 核对旧摄取器形成的连续自述。只比较原有记录，输出计数和本轮对象可用的节选长度。
// 保留、评分、真删和离卡的规则分开执行，不能把较短的同号存档换回原卡。
import path from 'node:path';
import { inspectArchiveRows } from './memory-archive-proof.js';
import { sourceVersion } from './memory-source-cache.js';
import {
  createVisibilityGate, DEFAULT_VISIBILITY_CONTEXT, loadSovereigntyForMemoryDir, sovereigntyVersion,
} from './memory-sovereignty.js';
import { INBOX_ARCHIVE_DIR, rawOnlyMessage, tapePrivacyDomainOf } from './memory-tape-fields.js';
import { readMemoryLines } from './memory-trace.js';
import { accountScopeOf } from './qq-account-scope.js';
import { isWellFormed } from './safe-text.js';

const windowMs = 180000; // 旧实现的绝对时间差上限
const noCut = () => 0;
const failed = (code) => ({ ok: false, code, cutFor: noCut });
const scope = (r) => {
  const account = accountScopeOf(r);
  const values = [r.qqScope, r.qq_scope, r.payload?.qq_scope];
  return values.every((value) => value == null || value === account) ? account : null;
};
const validTime = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const plain = (v) => typeof v === 'string' && v.length > 0 && v.trim() === v && isWellFormed(v);
const empty = (v) => v == null || (Array.isArray(v) && v.length === 0);

function legacy(r, owner, visible) {
  return r?.source === 'qq-self' && r.isSelf === true && !r.isOwner && !r.manual && !r.sensitive && r.private === true &&
    r.platform === 'qq' && r.scope === 'qq' && r.conversationKey === owner && !r.groupId &&
    !r.sourceId && !r.botReply && empty(r.messageRefs) && empty(r.mergedFrom) && !r.messageId && !r.message_id &&
    plain(r.id) && plain(r.speaker) && plain(r.text) && r.text.length <= 600 && validTime(r.createdAt) &&
    scope(r) !== null && visible(r);
}

function paired(row, old, owner, visible) {
  return legacy(old, owner, visible) && old.archivedAt === row.fullArchivedAt && row.createdAt === old.createdAt &&
    old.speaker === row.speaker && scope(old) === scope(row) && old.kind === row.kind &&
    row.text.startsWith(old.text + '\n');
}

// 只打开可能覆盖起点前后三分钟的月档，以及待轮转的两个文件。跨月按原归档器的本地月份。
function evidenceFiles(paths, pairs) {
  const files = new Set([paths.inbox, paths.inbox + '.1']);
  for (const { row } of pairs) {
    for (const delta of [-windowMs, windowMs]) {
      const d = new Date(Date.parse(row.createdAt) + delta);
      const name = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '.jsonl';
      files.add(path.join(paths.dir, INBOX_ARCHIVE_DIR, name));
    }
  }
  return [...files];
}

function readTape(files, owner) {
  const rows = [];
  const seenIn = new Set();
  for (const file of files) {
    if (!sourceVersion(file)) continue;
    const once = new Set();
    for (const raw of readMemoryLines(file)) {
      if (raw === null) throw new Error('utf8');
      const line = raw.trim();
      if (!line) continue;
      const e = JSON.parse(line);
      if (!e || typeof e.at !== 'string' || !Number.isFinite(Date.parse(e.at))) throw new Error('time');
      if (e.conversationKey !== owner || e.platform !== 'qq' || e.isSelf !== true || !e.text) continue;
      // 月档与轮转文件会有同一行。同文件内的相同行保留为歧义，不能把两次发言推断成一次。
      const duplicate = once.has(line);
      once.add(line);
      if (!duplicate && seenIn.has(line)) continue;
      seenIn.add(line);
      rows.push({ e, time: Date.parse(e.at) });
    }
  }
  return rows.sort((a, b) => a.time - b.time);
}

function nearby(tape, row) {
  const t = Date.parse(row.createdAt);
  let lo = 0, hi = tape.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tape[mid].time < t - windowMs) lo = mid + 1;
    else hi = mid;
  }
  const out = [];
  for (let i = lo; i < tape.length && tape[i].time <= t + windowMs; i++) {
    const { e } = tape[i];
    if (e.sender === row.speaker && (scope(e) === scope(row) || scope(e) === null)) out.push(e);
  }
  return out;
}

function trusted(e, first, visible) {
  return validTime(e.at) && e.private === true && e.kind === 'private' && !e.groupId && !e.isOwner &&
    !rawOnlyMessage(e) && !e.messageId && !e.message_id &&
    scope(e) !== null && plain(e.senderId) && first.senderId === e.senderId && plain(e.text) &&
    tapePrivacyDomainOf(e) === 'shared_with_owner' && visible(e);
}

// 匹配完整气泡，气泡内部也可以有换行。false 表示不能复原，null 表示多解。长度受旧合并规则约束。
function splitExactly(text, first, choices) {
  const memo = new Map([[text.length + 1, []]]);
  function next(pos) {
    if (memo.has(pos)) return memo.get(pos);
    let result = false;
    for (const e of pos ? choices : [first]) {
      if (typeof e.text !== 'string' || !e.text || !text.startsWith(e.text, pos)) continue;
      const end = pos + e.text.length;
      if (end !== text.length && text[end] !== '\n') continue;
      const tail = next(end + 1);
      if (tail === false) continue;
      if (tail === null || result) { result = null; break; }
      result = [e, ...tail];
    }
    memo.set(pos, result);
    return result;
  }
  return next(0);
}

function analyze(row, old, tape, visible) {
  const choices = nearby(tape, row);
  const starts = choices.filter((e) => Date.parse(e.at) === Date.parse(row.createdAt));
  if (!starts.length) return 'missing';
  if (starts.length > 1) return 'ambiguous';
  const first = starts[0];
  const sequence = splitExactly(row.text, first, choices);
  const earlier = splitExactly(old.text, first, choices);
  if (sequence === null || earlier === null) return 'ambiguous';
  if (!sequence || !earlier) return 'missing';
  if (!sequence.every((e) => trusted(e, first, visible))) return 'unverified';
  if (!earlier.every((e, i) => e === sequence[i] && (!i || Date.parse(e.at) > Date.parse(earlier[i - 1].at)))) return 'oldOrder';
  const seen = new Set(), times = new Set();
  let reused = false, reversed = false, firstProblem = -1, previous = -Infinity;
  for (const [i, event] of sequence.entries()) {
    const at = Date.parse(event.at);
    if (times.has(at) && !seen.has(event)) return 'ambiguous';
    if (seen.has(event)) reused = true;
    if (at < previous) reversed = true;
    if ((reused || reversed) && firstProblem === -1) firstProblem = i;
    times.add(at);
    seen.add(event);
    previous = at;
  }
  if (firstProblem < 0) return 'forward';
  // 只定位原文中首次异常的分隔符。原档、后续顺序可信的补充和任何判断都不重写。
  const length = sequence.slice(0, firstProblem).reduce((size, e) => size + 1 + e.text.length, -1);
  return { length, reused, reversed };
}

// 供读取器短期复核，只捕获路径和水位，不持有卡片、气泡或这次访问的身份对象。
function evidenceCheck(dir, authority, archive = '', full = '', files = [], start = '') {
  return () => {
    try {
      return authority === sovereigntyVersion(dir) && (!archive || full === sourceVersion(archive))
        && start === files.map(file => sourceVersion(file)).join('|');
    } catch { return false; }
  };
}

/** 严格限定为指定主人私聊中旧格式自身发言。证明仅在调用者本次读取的对象上使用。 */
export function inspectReplayEvidence(paths, records, ownerPrivateKey) {
  if (typeof ownerPrivateKey !== 'string' || !/^private:[1-9]\d*$/.test(ownerPrivateKey)) return failed('NO_OWNER');
  const report = { compared: 0, anomalous: 0, reused: 0, reversed: 0, forward: 0,
    missing: 0, ambiguous: 0, unverified: 0, oldOrder: 0 };
  try {
    const authority = sovereigntyVersion(paths.dir);
    const state = loadSovereigntyForMemoryDir(paths.dir);
    if (authority.includes('unreadable') || state.warnings.length) return failed('VISIBILITY_UNAVAILABLE');
    const gate = createVisibilityGate(state);
    const visible = (r) => gate.isVisible(r, DEFAULT_VISIBILITY_CONTEXT);
    if (!Array.isArray(records) || new Set(records.map((r) => r.id)).size !== records.length) return failed('CARD_INVALID');
    const candidates = records.filter((r) => r.text?.includes('\n') && legacy(r, ownerPrivateKey, visible) &&
      validTime(r.fullArchivedAt) && Date.parse(r.fullArchivedAt) >= Date.parse(r.createdAt));
    if (!candidates.length) return { ok: true, report, cutFor: noCut,
      isCurrent: evidenceCheck(paths.dir, authority) };
    const full = sourceVersion(paths.fullJsonl);
    const pairs = [];
    inspectArchiveRows(paths.fullJsonl, candidates, (row, old) => {
      if (paired(row, old, ownerPrivateKey, visible)) pairs.push({ row, old });
    });
    const files = pairs.length ? evidenceFiles(paths, pairs) : [];
    const version = () => files.map((file) => sourceVersion(file)).join('|');
    const start = version();
    const tape = readTape(files, ownerPrivateKey);
    const lengths = new WeakMap();
    const identity = (r) => JSON.stringify([r.id, r.createdAt, r.fullArchivedAt, r.speaker, r.kind, scope(r)]);
    for (const { row, old } of pairs) {
      const outcome = analyze(row, old, tape, visible);
      report.compared++;
      if (typeof outcome === 'string') { report[outcome]++; continue; }
      report.anomalous++;
      if (outcome.reused) report.reused++;
      if (outcome.reversed) report.reversed++;
      lengths.set(row, { length: outcome.length, text: row.text, key: identity(row) });
    }
    const isCurrent = evidenceCheck(paths.dir, authority, paths.fullJsonl, full, files, start);
    if (!isCurrent()) return failed('FILES_CHANGED');
    return { ok: true, report, isCurrent, cutFor(row) {
      const found = lengths.get(row);
      return found && found.text === row.text && identity(row) === found.key &&
        legacy(row, ownerPrivateKey, visible) ? found.length : 0;
    } };
  } catch { return failed('UNREADABLE'); }
}
