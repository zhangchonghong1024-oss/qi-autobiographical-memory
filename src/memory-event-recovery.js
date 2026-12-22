/**
 * 写者锁内的事件补写。队列中的私密内容不出此目录，外部只收到计数。
 * 内源按次保留待写副本。聊天已有收件箱，只记尚未写完首版梗概的原迹编号与指纹。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appendTrace, computeTraceHash, readTracesWithIntegrityCheck, validTextHash } from './memory-trace.js';
import { appendGist, readGists, validateGist } from './memory-gist.js';
import { blockedByPurge, loadSovereigntyForMemoryDir, sovereigntyVersion } from './memory-sovereignty.js';
import { assertNoCoTKeys, INTERNAL_PENDING_FILE, isInternalPendingFile } from './memory-tape-fields.js';

const PAIR = '.est-commit.json';
const nonce = () => crypto.randomUUID().replaceAll('-', '');
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = () => { throw Object.assign(Error('事件待写记录无法核对，已保留原件'), { code: 'EVENT_PENDING' }); };
const decoder = new TextDecoder('utf-8', { fatal: true });
function entries(dir) {
  try { return fs.readdirSync(dir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
export function hasPendingEvents(dir) {
  return entries(dir).some(name => name === PAIR || isInternalPendingFile(name));
}
function raw(file) {
  if (!fs.lstatSync(file).isFile()) fail();
  return fs.readFileSync(file);
}
function* rows(bytes) {
  for (let begin = 0; begin < bytes.length;) {
    const at = bytes.indexOf(10, begin);
    yield bytes.subarray(begin, at < 0 ? bytes.length : at);
    if (at < 0) return;
    begin = at + 1;
  }
}
function retire(file, bytes) {
  if (!raw(file).equals(bytes)) fail();
  fs.unlinkSync(file);
}
function put(dir, data, name, fallback = '') {
  const bytes = Buffer.from(JSON.stringify(data) + '\n');
  const tmp = path.join(dir, '.event-' + nonce() + '.tmp');
  const file = path.join(dir, name);
  fs.mkdirSync(dir, { recursive: true });
  try {
    // 受限宿主不能对描述符刷盘。只允许发布逐字节回查过的内省待写件，
    // 写入原迹、梗概和撤下待写件仍由可刷盘的维护进程完成。对话收据保持原策略。
    const deferred = Boolean(process.permission && name === INTERNAL_PENDING_FILE);
    fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: !deferred, mode: 0o600 });
    if (!raw(tmp).equals(bytes)) fail();
    if (fallback) {
      // 多个拿不到写锁的写者不共享文件尾。硬链接只在目标不存在时发布，其他条目各用一份独立文件。
      try { fs.linkSync(tmp, file); }
      catch {
        const other = path.join(dir, fallback);
        fs.renameSync(tmp, other);
        if (deferred && !raw(other).equals(bytes)) fail();
        return { file: other, bytes };
      }
    } else {
      if (fs.lstatSync(file, { throwIfNoEntry: false })) fail();
      fs.renameSync(tmp, file);
    }
    if (deferred && !raw(file).equals(bytes)) fail();
    return { file, bytes };
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { if (e.code !== 'ENOENT') console.warn('事件待写临时文件未能清理，请检查目录权限。'); }
  }
}

export function queueInternal(dir, item) {
  assertNoCoTKeys(item, 'internal.pending');
  const id = nonce();
  const trace_id = 'tr_in_' + id + '_' + digest([id, item]).slice(0, 32);
  return put(dir, { ...item, trace_id }, INTERNAL_PENDING_FILE, '.internal-pending-' + id + '.jsonl');
}

function sourceKey(record) {
  return digest([record.created_at, record.privacy_domain, record.epistemic?.claim_level, computeTraceHash(record)]);
}
function checkItem(item) {
  assertNoCoTKeys(item, 'internal.pending');
  if (!item || typeof item.text !== 'string' || !item.text.trim() || typeof item.at !== 'string'
      || !Number.isFinite(Date.parse(item.at)) || !['private_self', 'shared_with_owner'].includes(item.privacy_domain)
      || (item.withGist !== undefined && typeof item.withGist !== 'boolean')
      || (item.text_hash !== undefined && !validTextHash(item.text_hash))
      || (item.kind !== undefined && typeof item.kind !== 'string')
      || (item.judgmentSource && typeof item.judgmentSource.id !== 'string')) fail();
  if (item.trace_id !== undefined) {
    const { trace_id, ...rest } = item;
    const match = /^tr_in_([a-f0-9]{32})_([a-f0-9]{32})$/.exec(trace_id);
    if (!match || digest([match[1], rest]).slice(0, 32) !== match[2]) fail();
  }
}

// 只在真正需要补写时扫描。依赖有坏行时宁可保留副本，不拿损坏的编号做成功凭据。
function inventory(dir) {
  const { records, corrupted } = readTracesWithIntegrityCheck(path.join(dir, 'traces.jsonl'));
  const { all, warnings } = readGists(path.join(dir, 'gists.jsonl'));
  if (corrupted.length || warnings.length) fail();
  const traces = new Map(), legacy = new Map(), outlines = new Map();
  for (const record of records) {
    traces.set(record.trace_id, record);
    if (record.provenance?.source_type === 'first_hand_internal' && !record.trace_id.startsWith('tr_in_')) {
      const key = sourceKey(record);
      if (!legacy.has(key)) legacy.set(key, []);
      legacy.get(key).push(record);
    }
  }
  for (const gist of all) {
    if (gist.trace_refs?.length !== 1 || gist.version !== 1 || gist.level !== 'general_event') continue;
    if (!validateGist(gist).ok) fail();
    const id = gist.trace_refs[0];
    if (!outlines.has(id)) outlines.set(id, gist);
  }
  return { traces, legacy, outlines };
}
function access(dir) {
  const version = sovereigntyVersion(dir);
  const state = loadSovereigntyForMemoryDir(dir);
  if (version.includes('unreadable') || state.warnings.length) fail();
  return (...records) => {
    if (version !== sovereigntyVersion(dir)) fail();
    return !records.some(record => blockedByPurge(record, state));
  };
}
function saveOutline(dir, trace, outline) {
  return appendGist(path.join(dir, 'gists.jsonl'), {
    level: 'general_event', ...outline(trace), trace_refs: [trace.trace_id],
  }, { flush: true, sourceRecords: [trace] });
}

/** 一条或一个历史批次被中断后，已成功的行只核对编号，缺初版的只补初版。 */
export function drainInternal(dir, makeTrace, outline, current = null) {
  const stats = { completed: 0, purged: 0, failed: 0 };
  let result = null;
  const failed = () => { stats.failed++; };
  let files;
  try {
    files = current ? [current.file] : entries(dir).filter(isInternalPendingFile).map(name => path.join(dir, name));
    if (files.length > 1) files.sort((a, b) => fs.lstatSync(a).mtimeMs - fs.lstatSync(b).mtimeMs || a.localeCompare(b));
  } catch { failed(); return { stats, result }; }
  if (!files.length) return { stats, result };
  let index, allowed;
  try { index = inventory(dir); allowed = access(dir); } catch { failed(); return { stats, result }; }
  for (const file of files) {
    const before = stats.failed;
    let bytes;
    try { bytes = raw(file); }
    catch { failed(); continue; }
    try {
      if (current && !bytes.equals(current.bytes)) fail();
      const seen = new Map();
      for (const chunk of rows(bytes)) {
        let item, input;
        try {
          const line = decoder.decode(chunk);
          if (!line.trim()) continue;
          item = JSON.parse(line);
          checkItem(item);
          input = makeTrace(item);
        } catch { failed(); continue; }
        let id = item.trace_id;
        if (!id) {
          // 老批次可能在写完一部分时退出。精确匹配时刻、内容、来源、权限与本批同文次序。
          const key = sourceKey(input);
          const occurrence = seen.get(key) ?? 0;
          seen.set(key, occurrence + 1);
          id = index.legacy.get(key)?.[occurrence]?.trace_id || 'tr_in_old_' + digest([key, occurrence]).slice(0, 32);
        }
        input.trace_id = id;
        let trace = index.traces.get(id);
        if (trace && sourceKey(trace) !== sourceKey(input)) fail();
        if (!allowed(item, input)) {
          stats.purged++;
          if (current) result = { trace: null, gist: null, purged: true };
          continue;
        }
        if (!trace) {
          trace = appendTrace(path.join(dir, 'traces.jsonl'), input, { flush: true });
          index.traces.set(id, trace);
        }
        let gist = null;
        if (item.withGist !== false && allowed(item, trace)) {
          gist = index.outlines.get(id) ?? saveOutline(dir, trace, outline);
          index.outlines.set(id, gist);
        }
        stats.completed++;
        if (current) result = { trace, gist };
      }
      if (stats.failed === before) {
        try { retire(file, bytes); } catch { failed(); }
      }
    } catch {
      // 报错时写入可能已经发生，后续批次不能使用旧的索引猜测。
      failed();
      break;
    }
  }
  return { stats, result };
}

export function commitDialogue(dir, input, outline) {
  const allowed = access(dir);
  if (!allowed(input)) return null;
  const receipt = put(dir, { version: 1, trace_id: input.trace_id, content_hash: computeTraceHash(input) }, PAIR);
  const trace = appendTrace(path.join(dir, 'traces.jsonl'), input, { flush: true });
  if (!allowed(trace)) fail();
  const gist = saveOutline(dir, trace, outline);
  retire(receipt.file, receipt.bytes);
  return { trace, gist };
}

export function recoverDialogue(dir, outline) {
  const file = path.join(dir, PAIR);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return 0;
  const bytes = raw(file);
  const data = JSON.parse(decoder.decode(bytes));
  if (data?.version !== 1 || !/^tr_ev_[a-f0-9]{16}$/.test(data.trace_id) || !/^sha256:[a-f0-9]{64}$/.test(data.content_hash)) fail();
  const index = inventory(dir);
  const trace = index.traces.get(data.trace_id);
  let repaired = 0;
  // 原迹未落盘时，暂存和收件箱尚未推进，仍由原始输入完成下一次切分。
  if (trace) {
    if (trace.content_hash !== data.content_hash || trace.provenance?.source_type !== 'first_hand_dialogue'
        || !Array.isArray(trace.payload?.turns) || !trace.payload.turns.length) fail();
    if (!index.outlines.has(trace.trace_id) && access(dir)(trace)) {
      saveOutline(dir, trace, outline);
      repaired++;
    }
  }
  retire(file, bytes);
  return repaired;
}
