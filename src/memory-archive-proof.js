// 只用来验证写入和离卡条件，不是检索入口。索引不落盘，不保留原文、判断或授权结果。
// 按字节定位，中文、跨块字符、BOM、CRLF 和损坏行都不能让后面记录的位置偏移。
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { sourceVersion } from './memory-source-cache.js';
import { inspectJudgments, judgmentFields, judgmentPaths } from './memory-judgments.js';

let lastIndex = null;
const DUPLICATE = -1;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function signature(file) {
  const stamp = sourceVersion(file);
  if (!stamp) throw new Error('全量档案不存在');
  return file + '|' + stamp;
}

function* lines(fd, size, offset, block) {
  let cursor = offset;
  let parts = [];
  while (cursor < size) {
    const n = fs.readSync(fd, block, 0, Math.min(block.length, size - cursor), cursor);
    if (!n) throw new Error('全量档案读取中断');
    const chunk = block.subarray(0, n);
    let start = 0;
    for (let end; (end = chunk.indexOf(10, start)) !== -1; start = end + 1) {
      const piece = chunk.subarray(start, end);
      yield { offset, bytes: parts.length ? Buffer.concat([...parts, piece]) : piece, terminated: true };
      parts = [];
      offset = cursor + end + 1;
    }
    if (start < n) parts.push(Buffer.from(chunk.subarray(start)));
    cursor += n;
  }
  if (parts.length) yield { offset, bytes: Buffer.concat(parts), terminated: false };
}

function parse(entry) {
  try {
    let line = utf8.decode(entry.bytes);
    if (!entry.offset) line = line.replace(/^\uFEFF/, '');
    if (!line.trim()) return undefined;
    const row = JSON.parse(line);
    return typeof row?.id === 'string' && row.id.trim() ? row : null;
  } catch { return null; }
}

function checkVersion(index) {
  if (index.key !== signature(index.file)) throw new Error('核对时全量档案发生变更，请重试');
}

function openIndex(file) {
  const key = signature(file);
  if (lastIndex?.key === key) return lastIndex;
  const offsets = new Map();
  const fd = fs.openSync(file, 'r');
  try {
    const index = { file, key, offsets, size: fs.fstatSync(fd).size, newline: false, malformed: 0, duplicateIds: 0 };
    for (const entry of lines(fd, index.size, 0, Buffer.allocUnsafe(1024 * 1024))) {
      index.newline = !entry.terminated;
      const row = parse(entry);
      if (row === null) index.malformed++;
      if (row) {
        if (!offsets.has(row.id)) offsets.set(row.id, entry.offset);
        else if (offsets.get(row.id) !== DUPLICATE) { offsets.set(row.id, DUPLICATE); index.duplicateIds++; }
      }
    }
    checkVersion(index);
    lastIndex = index;
    return index;
  } finally { fs.closeSync(fd); }
}

/** 只回读指定编号核对旧版拼接。调用方负责权限，结束前必须验水位，异常时放弃整批结果。 */
export function inspectArchiveRows(file, candidates, visit) {
  const index = openIndex(file);
  if (index.malformed || index.duplicateIds) throw new Error('全量档案有坏行或重号');
  const fd = fs.openSync(file, 'r');
  const block = Buffer.allocUnsafe(8192);
  try {
    for (const row of candidates) {
      const offset = index.offsets.get(row.id);
      if (offset === undefined) continue;
      const entry = lines(fd, index.size, offset, block).next().value;
      const prior = entry && parse(entry);
      if (prior?.id !== row.id) throw new Error('全量档案行不匹配');
      visit(row, prior);
    }
    checkVersion(index);
  } finally { fs.closeSync(fd); }
}

/** 单写者：按原号防重。旧档尾部缺换行时先分隔，不修补、覆盖或拼接旧行。 */
export function appendUniqueRows(file, pending, encode, now) {
  const index = openIndex(file);
  const lines = [];
  const added = new Map();
  let offset = index.size + Number(index.newline);
  for (const row of pending) {
    if (index.offsets.has(row.id) || added.has(row.id)) continue;
    const line = encode(row, now);
    if (!line) continue;
    added.set(row.id, { row, offset });
    lines.push(line);
    offset += Buffer.byteLength(line) + 1;
  }
  if (added.size) {
    checkVersion(index);
    fs.appendFileSync(file, (index.newline ? '\n' : '') + lines.join('\n') + '\n',
      { encoding: 'utf8', mode: 0o600, flush: true });
    lastIndex = null;
    if (fs.statSync(file).size !== offset) throw new Error('全量档案写入长度不符，请复核后重试');
    for (const [id, entry] of added) index.offsets.set(id, entry.offset);
    lastIndex = { ...index, key: signature(file), size: offset, newline: false };
  }
  // 兼容旧卡：时间戳只表示该编号入过档，不能拿它替代正文证明。
  const stamp = new Date(now).toISOString();
  for (const row of pending) if (index.offsets.has(row.id)) row.fullArchivedAt = stamp;
  return [...added.values()].map((entry) => entry.row);
}

function judgment(row) {
  return [row.herImportance ?? null, row.herNote ?? '', row.herKeep === true, row.herTags ?? [], row.judgedAt ?? '', row.judgedBy ?? ''];
}

// 原件的正文、来源与逐句依据。只比较证据，不据此放行读取或移出热卡。
export function originalGap(hot, saved) {
  if (!saved || saved.id !== hot.id) return 'missing';
  const changed = (keys, fallback = '') => keys.some((k) => (hot[k] ?? fallback) !== (saved[k] ?? fallback));
  if (changed(['text', 'botReply'])) return 'content';
  if (changed(['createdAt', 'botReplyAt', 'source', 'sourceId', 'speaker', 'conversationKey',
    'platform', 'scope', 'kind', 'groupId', 'groupName', 'qqScope', 'qq_scope', 'privacyDomain', 'privacy_domain'])
    || changed(['private', 'manual', 'isSelf', 'isOwner', 'sensitive'], false)
    || (saved.payload?.qq_scope ?? '') !== (hot.payload?.qq_scope ?? '')) return 'origin';
  if (['mergedFrom', 'messageRefs'].some((k) => !isDeepStrictEqual(hot[k] ?? [], saved[k] ?? []))) return 'refs';
  return '';
}

// 离卡仍须另核元数据和最新整版判断。不比较自然变化的清晰度、复习时间、置顶、机械分与归档标志。
export function evidenceGap(hot, saved, latest = null) {
  const source = originalGap(hot, saved);
  if (source) return source;
  if (['title', 'detail'].some(k => (hot[k] ?? '') !== (saved[k] ?? ''))
    || !isDeepStrictEqual(hot.tags ?? [], saved.tags ?? [])) return 'metadata';
  const view = judgment(latest ? judgmentFields(latest) : saved);
  if (!isDeepStrictEqual(judgment(hot), view)) return 'judgment';
  return '';
}

/** 只回读候选原件。held 按传入对象标记，调用方仅可向外返回无正文、无编号的 report。 */
export function checkArchiveCoverage(paths, records, { beforeAppend = false, inspectArchive = false } = {}) {
  const held = new Set();
  const report = { checked: records.length, held: 0, reasons: {} };
  if (!records.length && !inspectArchive) return { held, report };
  const index = openIndex(paths.fullJsonl);
  report.malformed = index.malformed;
  report.duplicateIds = index.duplicateIds;
  const journal = inspectJudgments(paths.dir);
  if (journal.unreadable || journal.malformed) {
    // 损坏行可能是任意一条记忆最后一次保留或改口，不能以旧版本签发离卡凭证。
    report.judgmentMalformed = journal.malformed;
    report.judgmentUnreadable = journal.unreadable;
    for (const row of records) held.add(row);
    report.held = held.size;
    if (held.size) report.reasons.journal = held.size;
    return { held, report };
  }
  const latest = journal.latest;
  const block = Buffer.allocUnsafe(8192);
  const fd = fs.openSync(paths.fullJsonl, 'r');
  try {
    for (const row of records) {
      const offset = index.offsets.get(row.id);
      if (beforeAppend && !row.fullArchivedAt && offset === undefined) continue;
      let reason;
      if (offset === undefined) reason = 'missing';
      else if (offset === DUPLICATE) reason = 'duplicate';
      else {
        const entry = lines(fd, index.size, offset, block).next().value;
        reason = evidenceGap(row, entry && parse(entry), latest.get(row.id));
      }
      if (!reason) continue;
      held.add(row);
      report.reasons[reason] = (report.reasons[reason] ?? 0) + 1;
    }
    checkVersion(index);
    if (journal.stamp !== sourceVersion(judgmentPaths(paths.dir).file)) throw new Error('核对时判断日志发生变更，请重试');
  } finally { fs.closeSync(fd); }
  report.held = held.size;
  return { held, report };
}
