/**
 * 给一次向量操作建立只读视图。权限不随模型或存储方式改变。
 * 不把权限文件读坏误当成空库。只有当前和上一个收件箱可参与新增摄取。
 */
import { hash } from 'node:crypto';
import path from 'node:path';
import { accountScopeOf } from './qq-account-scope.js';
import { inboxMonthFiles } from './memory-inbox.js';
import { computeTextHash, readMemoryLines, sourceVersion } from './memory-trace.js';
import { messageKeysOf } from './memory-sovereignty.js';
import { shieldedTextIndex, vectorEntryGate } from './memory-vector-gate.js';
import {
  loadVectorRecords, mayEncodeVectorText, recordsFromInboxLines, recordTextHash, vectorSendFields,
} from './vector-memory.js';

const stamp = file => sourceVersion(file, { digest: true });
const invalid = () => new Error('向量来源无法核验');
const restrictions = new WeakMap();

// 月档可能很大，分块处理，不常驻明文。只在权属和文件都没变时复用禁止项与撤回标记。
function project(files, options, incoming = null) {
  let batch = [];
  function flush() {
    const rows = recordsFromInboxLines(batch, options);
    if (incoming) incoming.push(...rows);
    batch = [];
  }
  for (const file of files) for (const line of readMemoryLines(file)) {
    if (line === null) throw invalid();
    batch.push(line);
    if (batch.length >= 512) flush();
  }
  if (batch.length) flush();
}

// 核对同一个发送事件，不能用内容相似或索引自报的入口补签。旧编号可能把
// 同日同文折叠，缺账号、同编号异证、只有索引的情况一律留空。缓存只留摘要。
function receiptOf(row) {
  const receipt = vectorSendFields(row).qq_send;
  const account = accountScopeOf(row);
  if (!receipt || !account) return null;
  return hash('sha256', JSON.stringify([account, row.conversationKey, row.messageId, row.senderId,
    row.createdAt, row.text, receipt.via, receipt.replayed]));
}

function observations() {
  const byId = new Map();
  return {
    see(row) {
      const value = receiptOf(row);
      if (!byId.has(row.id)) byId.set(row.id, value);
      else if (byId.get(row.id) !== value) byId.set(row.id, null);
    },
    matches: (id, value) => Boolean(value && byId.get(id) === value),
  };
}

function blocks() {
  const ids = new Set(), texts = new Set(), messages = new Map();
  function mark(entry, original = entry) {
    ids.add(entry.id);
    texts.add(computeTextHash(entry.text));
    if (entry.text.length > 1200) texts.add(computeTextHash(entry.text.slice(0, 1200)));
    if (original !== entry) texts.add(computeTextHash(original.text));
    for (const key of messageKeysOf(entry)) {
      if (!messages.has(key)) messages.set(key, new Set());
      messages.get(key).add(accountScopeOf(entry));
    }
  }
  const sameText = entry => texts.size > 0 && texts.has(computeTextHash(entry.text));
  const matches = entry => {
    if (ids.has(entry.id)) return true;
    // 自动查询可能只剩 200 字摘要。先用消息身份回查。
    const account = accountScopeOf(entry);
    if (messages.size && messageKeysOf(entry).some(key => {
      const scopes = messages.get(key);
      return scopes && (!account || scopes.has('') || scopes.has(account));
    })) return true;
    return !(entry.messageId && entry.conversationKey) && sameText(entry);
  };
  return { mark, matches, sameText };
}

/** 检查原件、向量记录和索引三个形态。任何一方的禁止都优先于另一方的允许。 */
export function vectorAccess(paths, { now = Date.now(), ingest = false } = {}) {
  const inbox = path.join(paths.dir, 'memory-inbox.jsonl');
  const sources = () => [...inboxMonthFiles(paths), inbox + '.1', inbox].map(file => [file, stamp(file)]);
  const inputs = sources();
  const initial = JSON.stringify(inputs);
  const previous = stamp(paths.records);
  const authority = shieldedTextIndex(paths.dir);
  if (!authority || authority.failed) throw invalid();
  const current = () => {
    try {
      return stamp(paths.records) === previous && JSON.stringify(sources()) === initial
        && shieldedTextIndex(paths.dir) === authority;
    } catch { return false; }
  };
  const gate = vectorEntryGate(paths.dir);
  const existing = pairs => pairs.filter(([, key]) => key).map(([file]) => file);
  const hit = restrictions.get(authority);
  const reuse = hit?.key === initial;
  // 与检索共用两份撤回凭据。按本次向量来源水位再检查一次索引与存储。
  const eligible = entry => mayEncodeVectorText(entry) && gate(entry);
  const tape = reuse ? hit.tape : blocks();
  const original = reuse ? hit.original : observations();
  const candidates = [];
  const inspectSource = (raw, derived) => {
    // 必须先核对未脱敏、未截短的整句。旧记录在月档，不再出现在当前收件箱。
    if (!eligible(raw) || !eligible(derived)) tape.mark(derived, raw);
    else original.see(derived);
  };
  if (!reuse) project(existing(inputs.slice(0, -2)), { now, inspectSource });
  if (ingest || !reuse) {
    project(existing(inputs.slice(-2)), { now, inspectSource: reuse ? undefined : inspectSource }, ingest ? candidates : null);
  }
  const stored = blocks();
  const saved = observations();
  const records = loadVectorRecords(paths, {
    strict: true, maxRecords: Infinity,
    inspectRecord: entry => {
      if (!eligible(entry)) stored.mark(entry);
      else saved.see(entry);
    },
  });
  const byId = new Map(records.map(entry => [entry.id, entry]));
  const visible = entry => eligible(entry) && !tape.matches(entry) && !stored.matches(entry);
  const indexed = entry => {
    if (!visible(entry)) return false;
    const source = byId.get(entry.id);
    // 兼容只有旧索引的资料。有向量记录时，还要核对同一份正文和来源限制。
    return !source || (entry.textHash === recordTextHash(source.text) && entry.text === source.text.slice(0, 1200)
      && visible(source));
  };
  if (!current()) throw invalid();
  if (!reuse) restrictions.set(authority, { key: initial, tape, original });
  const confirmSend = entry => {
    if (!visible(entry)) return false;
    const value = receiptOf(entry);
    return original.matches(entry.id, value) && saved.matches(entry.id, value);
  };
  const canQuery = entry => {
    if (entry?.messageId && entry.conversationKey) return visible(entry);
    if (!mayEncodeVectorText(entry)) return false;
    // 手输同文时，必须有独立的可见原件才能排除异号误伤。
    if (tape.sameText(entry) || stored.sameText(entry)) {
      return records.some(row => row.text.trim() === entry.text.trim() && visible(row));
    }
    return visible(entry);
  };
  return { records, incoming: candidates.filter(visible), visible, indexed, canQuery, current, confirmSend };
}
