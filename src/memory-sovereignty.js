/**
 * 记忆主权引擎 + 唯一可见性拦截器（记忆系统 v2.1 · Step 1，2026-12-05）
 *
 * ── 为什么不是一个状态枚举 ──────────────────────────────────────────────────
 * 以前「置顶 / 屏蔽 / 冷 / 删」挤在一个字段里，互相覆盖：置顶会把屏蔽冲掉。
 * 现在四维正交，各记各的，只在拦截器里按一条不可逾越的优先级链合成：
 *
 *     Purged（真删屏障） ≻ Shielded（主动屏蔽） ≻ Pinned（锚点豁免） ≻ Temperature（active / cold）
 *
 *   · Purged   —— 她真删了。任何通道、任何来源（包括她自己显式解封）都看不见，恢复备份也不许复活。
 *   · Shielded —— 她不想让它自己冒出来。只有她显式解封时才对她本人可见；置顶也越不过去。
 *   · Pinned   —— 她要留着。只管「不被淘汰」，不管「能不能被看见」。
 *   · Temperature —— cold 只是检索降权，不拦截。
 *
 * ── 落盘（全部 append-only JSONL，路径由调用方传入）───────────────────────────
 *   memory/sovereignty.jsonl     她的屏蔽 / 置顶 / 温度事件，按时间折叠出当前状态
 *   memory/purge-barriers.jsonl  真删屏障：只存 target_id 与内容哈希，**严禁存原文**
 *
 * ── 授权 ────────────────────────────────────────────────────────────────────
 * 屏蔽、置顶、真删只能 origin === 'her'。写入时硬拒绝；读折叠时，
 * 伪造的（不是她发起的）同类事件也一律不生效，只进 warnings 供审计。
 * 温度可以由系统调（衰减是维护逻辑，不是替她做决定）。
 *
 * Step 1 只造底座：本模块还没有接进热卡 / 检索 / 联想 / 分析索引（那是 Step 2）。
 */
import { accountScopeOf } from './qq-account-scope.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { dialogueReceipts, receiptRefs, verifiedOldTurns } from './memory-inbox.js';
import { sliceHead } from './safe-text.js';
import { computeTextHash, computeTraceHash, recordBodyText, distinctLongMessages, dialogueRef, originalTextRef, readMemoryLines, readVersionedFile, sourceVersion } from './memory-trace.js';
import { INBOX_ARCHIVE_DIR, RECALLED_MESSAGES_FILE, rawOnlyMessage } from './memory-tape-fields.js';

export { RECALLED_MESSAGES_FILE };

export const SOVEREIGNTY_SCHEMA_VERSION = '2.1';
export const SOVEREIGNTY_OPS = Object.freeze(['set_shield', 'set_pin', 'set_temperature']);
export const TEMPERATURES = Object.freeze(['active', 'cold']);
export const VISIBILITY_CHANNELS = Object.freeze(['external', 'internal', 'replay']);
export const VISIBILITY_ORIGINS = Object.freeze(['system', 'her_explicit_unseal']);
export const DEFAULT_SHIELD_SCOPE = 'auto_surface_and_drift';

/** 只有她能做的操作。 */
const HER_ONLY_OPS = new Set(['set_shield', 'set_pin']);
/** 温度：她或系统（衰减）都可以调。 */
const TEMPERATURE_ORIGINS = new Set(['her', 'system']);
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
/** 真删屏障里绝不能出现的字段（原文的各种叫法）。 */
const BARRIER_FORBIDDEN_KEYS = ['text', 'payload', 'content', 'body', 'summary', 'detail', 'title', 'raw'];

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function appendLine(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let needsNewline = false;
  try {
    const stat = fs.statSync(file);
    if (stat.size > 0) {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(1);
        fs.readSync(fd, buf, 0, 1, stat.size - 1);
        needsNewline = buf[0] !== 0x0a;
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  fs.appendFileSync(file, `${needsNewline ? '\n' : ''}${JSON.stringify(record)}\n`, { encoding: 'utf8' });
}

// ── 写入 ────────────────────────────────────────────────────────────────────

function validMessageKeys(value) {
  return value === undefined || (Array.isArray(value) && value.every((v) => typeof v === 'string' && HASH_RE.test(v)));
}

function checkSovereigntyEvent(event) {
  if (!validMessageKeys(event?.message_keys)) return '消息指纹格式错误';
  if (!event || typeof event !== 'object') return '事件不是对象';
  if (!SOVEREIGNTY_OPS.includes(event.op)) return `未知操作：${String(event.op)}`;
  if (!nonEmptyString(event.target_id)) return '缺 target_id';
  if (HER_ONLY_OPS.has(event.op) && event.origin !== 'her') {
    return `${event.op} 只能由她发起（origin 必须是 her，收到 ${String(event.origin)}）`;
  }
  if (event.op === 'set_temperature') {
    if (!TEMPERATURE_ORIGINS.has(event.origin)) return `set_temperature 的 origin 只能是 her / system，收到 ${String(event.origin)}`;
    if (!TEMPERATURES.includes(event.value)) return `温度只能是 active / cold，收到 ${String(event.value)}`;
  } else if (typeof event.value !== 'boolean') {
    return `${event.op} 的 value 必须是布尔值`;
  }
  return '';
}

/**
 * 追加一条主权事件。set_shield / set_pin 必须 origin === 'her'，否则抛错、不写盘。
 * @returns {object} 实际落盘的事件
 */
export function appendSovereigntyEvent(sovereigntyPath, input = {}) {
  if (!sovereigntyPath) throw new Error('appendSovereigntyEvent：缺 sovereigntyPath');
  const src = input && typeof input === 'object' ? input : {};
  const event = {
    schema_version: SOVEREIGNTY_SCHEMA_VERSION,
    event_id: nonEmptyString(src.event_id) ? src.event_id.trim() : newId('sv'),
    at: nonEmptyString(src.at) && Number.isFinite(Date.parse(src.at)) ? src.at : new Date().toISOString(),
    target_id: typeof src.target_id === 'string' ? src.target_id.trim() : src.target_id,
    origin: src.origin,
    op: src.op,
    value: src.value,
  };
  if (event.op === 'set_shield') event.scope = nonEmptyString(src.scope) ? src.scope : DEFAULT_SHIELD_SCOPE;
  if (event.op === 'set_shield' && event.value && src.message_keys !== undefined) event.message_keys = src.message_keys;
  if (nonEmptyString(src.reason)) event.reason = src.reason;
  const problem = checkSovereigntyEvent(event);
  if (problem) throw new Error(`appendSovereigntyEvent：拒绝写入——${problem}`);
  appendLine(sovereigntyPath, event);
  return event;
}

function checkPurgeBarrier(barrier) {
  if (!validMessageKeys(barrier?.source_hashes)) return '长句来源指纹格式错误';
  if (!validMessageKeys(barrier?.message_keys)) return '消息指纹格式错误';
  if (!barrier || typeof barrier !== 'object') return '屏障不是对象';
  if (barrier.origin !== 'her') return `真删只能由她发起（origin 必须是 her，收到 ${String(barrier.origin)}）`;
  if (!nonEmptyString(barrier.target_id)) return '缺 target_id';
  if (typeof barrier.target_content_hash !== 'string' || !HASH_RE.test(barrier.target_content_hash)) {
    return 'target_content_hash 缺失或格式不对（应为 sha256:<64 位十六进制>）';
  }
  if (typeof barrier.continuity_checked !== 'boolean') return 'continuity_checked 必须是布尔值';
  return '';
}

/**
 * 追加一条真删屏障。只存 ID 与内容哈希；输入里带原文字段直接拒绝（不是悄悄丢掉）。
 * origin !== 'her' 抛错、不写盘。
 * @returns {object} 实际落盘的屏障
 */
export function appendPurgeBarrier(purgeBarriersPath, input = {}) {
  if (!purgeBarriersPath) throw new Error('appendPurgeBarrier：缺 purgeBarriersPath');
  const src = input && typeof input === 'object' ? input : {};
  const leaked = BARRIER_FORBIDDEN_KEYS.filter((key) => src[key] !== undefined);
  if (leaked.length) throw new Error(`appendPurgeBarrier：屏障里严禁存原文（多了字段：${leaked.join(', ')}）`);
  const barrier = {
    schema_version: SOVEREIGNTY_SCHEMA_VERSION,
    barrier_id: nonEmptyString(src.barrier_id) ? src.barrier_id.trim() : newId('pb'),
    at: nonEmptyString(src.at) && Number.isFinite(Date.parse(src.at)) ? src.at : new Date().toISOString(),
    origin: src.origin,
    target_id: typeof src.target_id === 'string' ? src.target_id.trim() : src.target_id,
    target_content_hash: src.target_content_hash,
    ...(src.source_hashes !== undefined ? { source_hashes: src.source_hashes } : {}),
    ...(src.message_keys !== undefined ? { message_keys: src.message_keys } : {}),
    continuity_checked: src.continuity_checked === undefined ? false : src.continuity_checked,
  };
  const problem = checkPurgeBarrier(barrier);
  if (problem) throw new Error(`appendPurgeBarrier：拒绝写入——${problem}`);
  appendLine(purgeBarriersPath, barrier);
  return barrier;
}

// ── 读折叠 ──────────────────────────────────────────────────────────────────

/** 读一份 JSONL：坏行不吞、不删改原文件，收进 warnings。 */
export function readJsonlWithWarnings(file, label = path.basename(String(file || '')), expected) {
  const rows = [];
  const warnings = [];
  if (!file || !fs.existsSync(file)) {
    if (expected) throw Error('权限读取期间原件已变');
    return { rows, warnings, missing: true };
  }
  let text = expected === undefined ? fs.readFileSync(file, 'utf8') :
    new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(file, expected));
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    try {
      const value = JSON.parse(line);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        warnings.push({ file: label, line: index + 1, reason: 'not_an_object' });
        return;
      }
      rows.push({ line: index + 1, value });
    } catch {
      warnings.push({ file: label, line: index + 1, reason: 'json_parse_error' });
    }
  });
  return { rows, warnings, missing: false };
}

function emptyTargetState() {
  return { pinned: false, shielded: false, temperature: 'active', updatedAt: null };
}

/** 空状态（老角色目录 / 还没有任何主权事件时）。 */
export function emptySovereigntyState() {
  return {
    targets: new Map(),
    purgedIds: new Set(),
    purgedHashes: new Set(),
    purgedMessageKeys: new Set(),
    shieldedMessageKeys: new Set(),
    barriers: [],
    recalledIds: new Set(),
    recalledHashes: new Set(),
    recalls: [],
    warnings: [],
  };
}

function checkRecallRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return '不是对象';
  for (const forbidden of BARRIER_FORBIDDEN_KEYS) {
    if (row[forbidden] !== undefined) return `禁止包含原文字段：${forbidden}`;
  }
  if (!nonEmptyString(row.recalled_message_id) && !(nonEmptyString(row.text_hash) && HASH_RE.test(row.text_hash))) {
    return 'recalled_message_id 与 text_hash 至少要有一个合法值';
  }
  if (row.text_hash !== undefined && row.text_hash !== '' && !HASH_RE.test(String(row.text_hash))) {
    return 'text_hash 格式不对';
  }
  return '';
}

/** 写入一条撤回标记（只存 message_id 与正文哈希，严禁存原文；不静默真删）。 */
export function recordRecalledMessage(memoryDir, input = {}) {
  const dir = String(memoryDir ?? '').trim();
  if (!dir) throw new Error('recordRecalledMessage：缺 memoryDir');
  for (const forbidden of BARRIER_FORBIDDEN_KEYS) {
    if (input[forbidden] !== undefined) throw new Error(`撤回标记禁止包含原文字段：${forbidden}`);
  }
  const msgId = archiveMessageId(input.messageId ?? input.recalled_message_id);
  const textHash = nonEmptyString(input.textHash ?? input.text_hash)
    ? String(input.textHash ?? input.text_hash).trim()
    : '';
  const record = {
    recalled_message_id: msgId,
    ...(accountScopeOf(input) && { qq_scope: accountScopeOf(input) }),
    recalled_at: nonEmptyString(input.recalledAt ?? input.recalled_at)
      ? String(input.recalledAt ?? input.recalled_at).trim()
      : new Date().toISOString(),
    text_hash: textHash,
    conversation_key: String(input.conversationKey ?? input.conversation_key ?? '').trim(),
    operator_is_owner: input.operatorIsOwner === true || input.operator_is_owner === true,
    source: nonEmptyString(input.source) ? String(input.source).trim() : 'qq_friend_recall',
  };
  const problem = checkRecallRow(record);
  if (problem) throw new Error(`撤回标记不合法：${problem}`);
  appendLine(path.join(dir, RECALLED_MESSAGES_FILE), record);
  return record;
}

/** 把一批撤回标记收进状态（用于隐藏日常注入/检索，由她决定是否真删）。 */
export function absorbRecalledMessages(state, rows, label = RECALLED_MESSAGES_FILE) {
  if (!state.recalledIds) state.recalledIds = new Set();
  if (!state.recalledHashes) state.recalledHashes = new Set();
  if (!state.recalls) state.recalls = [];
  for (const { line, value } of rows) {
    const problem = checkRecallRow(value);
    if (problem) {
      state.warnings.push({ file: label, line, reason: `recall_rejected: ${problem}` });
      continue;
    }
    if (nonEmptyString(value.recalled_message_id)) state.recalledIds.add(value.recalled_message_id.trim());
    if (nonEmptyString(value.text_hash) && HASH_RE.test(value.text_hash)) state.recalledHashes.add(value.text_hash);
    state.recalls.push(value);
  }
  return state;
}

/** 把一批屏障行收进状态（伪造的 / 不合法的只记 warning，不生效）。 */
export function absorbPurgeBarriers(state, rows, label = 'purge-barriers.jsonl') {
  for (const { line, value } of rows) {
    if (!validMessageKeys(value?.message_keys)) {
      state.warnings.push({ file: label, line, reason: 'invalid_message_keys' });
      delete value.message_keys; // 可选指纹损坏不能作废合法的原编号与正文屏障
    }
    if (!validMessageKeys(value?.source_hashes)) {
      state.warnings.push({ file: label, line, reason: 'invalid_source_hashes' });
      // 附带摘要部分损伤时，保住其余有效屏障，恢复仍须处理损伤。
      value.source_hashes = Array.isArray(value.source_hashes)
        ? value.source_hashes.filter(hash => typeof hash === 'string' && HASH_RE.test(hash)) : [];
    }
    const problem = checkPurgeBarrier(value);
    if (problem) {
      state.warnings.push({ file: label, line, reason: `barrier_rejected: ${problem}` });
      continue;
    }
    state.purgedIds.add(value.target_id);
    state.purgedHashes.add(value.target_content_hash);
    for (const hash of value.source_hashes ?? []) state.purgedHashes.add(hash);
    for (const key of value.message_keys ?? []) (state.purgedMessageKeys ??= new Set()).add(key);
    state.barriers.push(value);
  }
  return state;
}

/**
 * 折叠出当前主权状态。文件不存在 → 空状态。
 * @returns {{targets:Map<string,{pinned:boolean,shielded:boolean,temperature:'active'|'cold',updatedAt:string|null}>,
 *            purgedIds:Set<string>, purgedHashes:Set<string>, barriers:object[], warnings:object[]}}
 */
export function loadSovereigntyState({ sovereigntyPath = '', purgeBarriersPath = '', recalledPath = '' } = {}, versions) {
  const state = emptySovereigntyState();

  const sv = readJsonlWithWarnings(sovereigntyPath, 'sovereignty.jsonl', versions?.[0]);
  state.warnings.push(...sv.warnings);
  // 按时间顺序折叠；同一时刻按行号（Array.prototype.sort 是稳定的）。
  const shieldSources = new Map();
  const events = sv.rows
    .map((row) => ({ ...row, t: Date.parse(row.value.at) }))
    .sort((a, b) => (Number.isFinite(a.t) ? a.t : 0) - (Number.isFinite(b.t) ? b.t : 0));
  for (const { line, value, t } of events) {
    if (!Number.isFinite(t)) {
      state.warnings.push({ file: 'sovereignty.jsonl', line, reason: 'event_rejected: at 不是合法时间' });
      continue;
    }
    if (!validMessageKeys(value?.message_keys)) {
      state.warnings.push({ file: 'sovereignty.jsonl', line, reason: 'invalid_message_keys' });
      delete value.message_keys;
    }
    const problem = checkSovereigntyEvent(value);
    if (problem) {
      state.warnings.push({ file: 'sovereignty.jsonl', line, reason: `event_rejected: ${problem}` });
      continue;
    }
    const current = state.targets.get(value.target_id) ?? emptyTargetState();
    if (value.op === 'set_shield') {
      current.shielded = value.value;
      if (value.value) shieldSources.set(value.target_id, value.message_keys ?? []);
      else shieldSources.delete(value.target_id);
    }
    else if (value.op === 'set_pin') current.pinned = value.value;
    else if (value.op === 'set_temperature') current.temperature = value.value;
    current.updatedAt = value.at;
    state.targets.set(value.target_id, current);
  }

  for (const keys of shieldSources.values()) for (const key of keys) state.shieldedMessageKeys.add(key);
  const pb = readJsonlWithWarnings(purgeBarriersPath, 'purge-barriers.jsonl', versions?.[1]);
  state.warnings.push(...pb.warnings);
  absorbPurgeBarriers(state, pb.rows);

  const rcPath = recalledPath || (purgeBarriersPath ? path.join(path.dirname(purgeBarriersPath), RECALLED_MESSAGES_FILE) : '');
  if (rcPath) {
    const rc = readJsonlWithWarnings(rcPath, RECALLED_MESSAGES_FILE, versions?.[2]);
    state.warnings.push(...rc.warnings);
    absorbRecalledMessages(state, rc.rows);
  }
  return state;
}

// ── 判定 ────────────────────────────────────────────────────────────────────

// 多种载体共用的精确消息身份。缺少编号或会话的旧资料不凭相似内容推断关联。
function rawRecord(record) {
  return record?.legacy?.mapped ? record.legacy_raw : record;
}
function archiveMessageId(value) {
  if (Number.isSafeInteger(value) && value !== 0) return String(value);
  return nonEmptyString(value) ? value.trim() : '';
}
function conversationOf(row) {
  return String(row?.conversationKey ?? row?.conversation_key ?? row?.payload?.conversation_key ?? '').trim();
}
// 没有平台编号的旧句按当时的精确收件指针保护。把账号、会话一同纳入，
// 防止把一句简短的“好”当成所有日期、所有账号都要收起的全文。
function receiptKey(row, ref) {
  return computeTextHash(JSON.stringify(['inbox', accountScopeOf(row), conversationOf(row), ref]));
}

export function verifiedDialogueKeys(record, turns) {
  if (!turns?.length) return [];
  const projected = { ...record, payload: { ...record.payload, turns } };
  const keys = messageKeysOf(projected);
  for (const t of turns) if (!t.message_id) keys.push(receiptKey(record, t.ref));
  return [...new Set(keys)];
}

export function messageKeysOf(record) {
  const row = rawRecord(record);
  const conversation = conversationOf(row);
  if (!conversation) return [];
  const ids = [row.messageId, row.message_id];
  for (const refs of [row.messageRefs, row.payload?.turns]) {
    if (Array.isArray(refs)) for (const ref of refs) ids.push(ref?.message_id);
  }
  return [...new Set(ids.map(archiveMessageId).filter(Boolean).map((id) => computeTextHash(JSON.stringify([conversation, id]))))];
}

// 用于限制，不能把收件指针冒充平台消息号，让缺号旧资料逃过同文保护。
function protectionKeys(record) {
  const row = rawRecord(record);
  const ids = messageKeysOf(row);
  if (ids.length || !row?.conversationKey) return ids;
  const refs = /^msg:[a-f0-9]{20}$/.test(row.ref) ? [row.ref] : receiptRefs(row);
  return refs.map(ref => receiptKey(row, ref));
}

/** 异号旧副本只用于去重和从严隐藏。无时间、会话、来源或原话时不猜。 */
export function sameArchiveTurn(a, b) {
  return Boolean(a?.createdAt && a.source && a.conversationKey && a.text && b
    && a.createdAt === b.createdAt && a.source === b.source
    && a.conversationKey === b.conversationKey && a.text === b.text
    && !distinctLongMessages(a.messageRefs?.[0], b.messageRefs?.[0])
    && (!accountScopeOf(a) || !accountScopeOf(b) || accountScopeOf(a) === accountScopeOf(b)));
}

// 只有本子主动留下的来源才跨层跟随，不解析自由文本、相似句或人名。
const noteOf = row => row?.provenance?.note_source ?? row?.noteSource;
function noteHashHit(record, accepts) {
  const list = noteOf(record)?.field_hashes;
  return Array.isArray(list) && list.some(hash => typeof hash === 'string' && accepts(hash));
}
function recordIds(record) {
  const ids = [];
  const noteId = noteOf(record)?.id;
  if (nonEmptyString(noteId)) ids.push(noteId.trim());
  for (const key of ['trace_id', 'id', 'sourceId', 'messageId', 'message_id', 'recalledMessageId', 'recalled_message_id']) {
    const value = record?.[key];
    if (nonEmptyString(value)) ids.push(value.trim());
    else if (/message_?id$/i.test(key) && archiveMessageId(value)) ids.push(String(value));
  }
  // 合并后仍有原件编号。先合并、后收起或真删其中一条时，不能借新编号回显旧话。
  if (Array.isArray(record?.mergedFrom)) {
    for (const id of record.mergedFrom) if (nonEmptyString(id)) ids.push(id.trim());
  }
  return ids;
}

// 只有旧版恰好切到 600 单元、且没有入箱正文摘要的逐句需要回查。
// 复算原有 ref，旧式无作用域的 ref 还须会话相同。缓存里只有摘要，绝不把前缀当成证据。
const oldSources = new WeakMap();
const inboxSnapshots = new Map();
function oldClip(turn) {
  return turn?.text?.length === 600 && !turn.text_hash && /^msg:[a-f0-9]{20}$/.test(turn.ref);
}
function oldKey(scope, conv, ref) {
  return computeTextHash(JSON.stringify([scope, conv.trim(), ref]));
}
export function clippedSourceHash(row, turn, state) {
  if (!oldClip(turn) || !oldSources.has(state)) return '';
  const key = oldKey(accountScopeOf(row), conversationOf(row), turn.ref);
  return oldSources.get(state).get(key) || '';
}

function inboxVersions(dir) {
  dir = path.resolve(dir);
  const archive = path.join(dir, INBOX_ARCHIVE_DIR);
  const files = [path.join(dir, 'memory-inbox.jsonl'), path.join(dir, 'memory-inbox.jsonl.1')];
  const folder = fs.lstatSync(archive, { throwIfNoEntry: false });
  if (folder) {
    if (!folder.isDirectory()) throw Error('收件归档不是本地目录');
    for (const name of fs.readdirSync(archive).filter(f => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort()) files.push(path.join(archive, name));
  }
  const stamps = [];
  for (const file of files) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile()) throw Error('长句来源不是本地文件');
    stamps.push([file, sourceVersion(file, { digest: true })]);
  }
  return stamps;
}

export function inboxVersion(dir) {
  return computeTextHash(JSON.stringify(inboxVersions(dir)));
}

// 同一条消息可能重投到新月份。普通副本没有权力撤销原件上的限制。
// 仅从仍在场的原件派生读权限。不写撤回日志、真删屏障，不存一份新正文。
// 正向署名仅在本次权限读取所核过的目录和收件版本上成立，不把原件路径写入状态。
const receiptSnapshots = new WeakMap();
const authoritySnapshot = dir => JSON.stringify(Object.values(sovereigntyPathsFor(dir))
  .map(file => sourceVersion(file, { digest: true })));
export function receiptVersion(state, dir) {
  const hit = receiptSnapshots.get(state);
  if (!hit || hit.dir !== path.resolve(dir) || state.warnings?.length) return '';
  return hit.version === inboxVersion(dir) && hit.authority === authoritySnapshot(dir) ? hit.version : '';
}

const inboxLimits = new WeakMap();
const limitFiles = new Map();
// Keep at most 128 sets of restriction data. Empty months need only a
// content version, so a second pass over decades need not parse them again.
const emptyLimitVersions = new Map();
function limitedRows(lines, strict = false, notices = null) {
  const rows = [];
  for (const value of lines) {
    let item = value;
    if (typeof value === 'string') {
      if (!value.trim()) continue;
      try { item = JSON.parse(value); } catch (error) { if (strict) throw error; continue; }
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      if (strict) throw Error('收件来源无法核验');
      continue;
    }
    if (notices && (item.eventKind === 'recall' || item.recalledMessageId || item.recalled_message_id)) {
      const notice = {
        recalled_message_id: archiveMessageId(item.recalledMessageId ?? item.recalled_message_id ?? item.messageId ?? item.message_id),
        text_hash: String(item.recalledTextHash ?? item.recalled_text_hash ?? '').trim(),
        conversation_key: conversationOf(item), qq_scope: accountScopeOf(item),
      };
      if (checkRecallRow(notice)) throw Error('收件撤回缺少可核对的指纹或编号');
      notices.push(notice);
    }
    if ((item.eventKind && item.eventKind !== 'message') || !rawOnlyMessage(item)) continue;
    const time = item.at ?? item.createdAt;
    rows.push({
      conversation_key: conversationOf(item), qq_scope: accountScopeOf(item),
      recalled_message_id: archiveMessageId(item.messageId ?? item.message_id),
      text_hash: computeTextHash(item.text), at: typeof time === 'number' ? time : Date.parse(time),
    });
  }
  return rows;
}

function sourceLimits(rows) {
  if (!rows.length) return null;
  // 和撤回共用“编号优先，缺编号才核对同文”的匹配规则，独立于可解封的撤回集合。
  const evidence = {
    recalls: rows,
    recalledIds: new Set(rows.map(r => r.recalled_message_id).filter(Boolean)),
    recalledHashes: new Set(rows.map(r => r.text_hash).filter(Boolean)),
  };
  return {
    signatures: new Set(rows.map(row => computeTextHash(JSON.stringify(row)))),
    version: computeTextHash(JSON.stringify(rows)),
    blocks: row => matchesSource(row, evidence),
    unresolved(row, clipped) {
      const conv = conversationOf(row), account = accountScopeOf(row);
      return rows.some(r => (clipped || (r.recalled_message_id && !r.text_hash)) &&
        (!conv || !r.conversation_key || r.conversation_key === conv) && (!account || !r.qq_scope || r.qq_scope === account));
    },
    separates(item, from, to) {
      const conv = conversationOf(item), account = accountScopeOf(item);
      return rows.some(r => r.at >= from && r.at <= to
        && (!conv || !r.conversation_key || conv === r.conversation_key)
        && (!account || !r.qq_scope || r.qq_scope === account));
    },
  };
}

// 收件提示和独立账本分别追加。后者写失败时仍要承认已落下的撤回，不把提示当作不可解封的屏障。
function recallKey(row) {
  return computeTextHash(JSON.stringify(['recall', accountScopeOf(row), conversationOf(row),
    archiveMessageId(row.recalled_message_id), row.text_hash || '']));
}

function readInboxAccess(dir) {
  const before = inboxVersions(dir);
  const rows = [], notices = new Map(), pending = new Map();
  for (const [file, version] of before) {
    if (emptyLimitVersions.has(file) && emptyLimitVersions.get(file) === version) continue;
    let hit = limitFiles.get(file);
    if (!hit || hit.version !== version) {
      const extra = [];
      hit = { version, rows: limitedRows(readMemoryLines(file, version), true, extra), notices: extra };
      pending.set(file, hit);
    }
    for (const row of hit.rows) rows.push(row);
    for (const row of hit.notices) notices.set(recallKey(row), row);
  }
  // 版本核对前不发布。文件被换走又恢复原字节时，不得把中途读到的空表当成原版。
  if (pending.size && JSON.stringify(inboxVersions(dir)) !== JSON.stringify(before)) throw Error('核对收件限制时原件已变');
  for (const [file, hit] of pending) {
    if (!hit.rows.length && !hit.notices.length) {
      limitFiles.delete(file);
      if (!emptyLimitVersions.has(file) && emptyLimitVersions.size >= 2048)
        emptyLimitVersions.delete(emptyLimitVersions.keys().next().value);
      emptyLimitVersions.set(file, hit.version);
      continue;
    }
    emptyLimitVersions.delete(file);
    if (!limitFiles.has(file) && limitFiles.size >= 128) limitFiles.delete(limitFiles.keys().next().value);
    limitFiles.set(file, hit);
  }
  return { limits: sourceLimits(rows), notices, before };
}

// 独立账本本来就随私有包迁移。只有缺失另一份凭据的撤回，才额外要求带齐收件。
function restrictionKeys(dir, all) {
  const { limits, notices } = readInboxAccess(dir);
  const set = new Set(limits?.signatures);
  if (notices.size || all) {
    const state = loadSovereigntyState({ recalledPath: path.join(dir, RECALLED_MESSAGES_FILE) });
    if (state.warnings.length) throw Error('撤回账本不完整，无法核验收件限制');
    for (const row of state.recalls) {
      if (all) set.add(recallKey(row));
      else notices.delete(recallKey(row));
    }
    for (const key of notices.keys()) set.add(key);
  }
  return set;
}

export function inboxRestrictionVersion(dir) {
  const keys = restrictionKeys(dir, false);
  return keys.size ? computeTextHash([...keys].sort().join('|')) : '';
}

// 旧包覆盖现有角色时，较新的限制不能随收件文件或另一份撤回账本一起被替换掉。
export function preservesInboxRestrictions(previous, candidate) {
  const prior = restrictionKeys(previous, true);
  if (!prior.size) return true;
  const next = restrictionKeys(candidate, true);
  return [...prior].every(key => next.has(key));
}

export function inboxReadPolicy(state, lines = []) {
  const sources = [inboxLimits.get(state), sourceLimits(limitedRows(lines))].filter(Boolean);
  const ids = joinedSources.get(state)?.restricted;
  return {
    blocks: row => dependsOnIds(row, ids) || sources.some(s => s.blocks(row)),
    separates: (item, from, to) => sources.some(s => s.separates(item, from, to)),
  };
}

// 只在第一次遇到旧截段时读。恢复用的是待恢复副本的原件，不能借当前角色的档案猜旧包的来源。
export function attachClippedSources(dir, state, turns) {
  if (!Array.isArray(turns) || !turns.some(oldClip)) return;
  bindOldSources(dir, state);
}

function bindOldSources(dir, state) {
  if (oldSources.has(state)) return;
  const versions = inboxVersions(dir);
  const key = JSON.stringify(versions);
  let index = inboxSnapshots.get(key);
  if (!index) {
    index = new Map();
    for (const [file, version] of versions) for (const line of readMemoryLines(file, version)) {
      if (line === null) throw Error('长句来源编码错误');
      if (!line.trim()) continue;
      const item = JSON.parse(line);
      if (typeof item?.text !== 'string' || (item.eventKind && item.eventKind !== 'message')) continue;
      const text = item.text.trim();
      if (text.length <= 600) continue;
      const time = item.at ?? item.createdAt;
      const at = typeof time === 'number' ? time : Date.parse(String(time));
      if (!Number.isFinite(at)) continue;
      const scope = accountScopeOf(item);
      const conv = String(item.conversationKey ?? (item.private === true ? 'private' : 'unknown'));
      const body = `${at}|${item.senderId ?? ''}|${item.isSelf === true ? 1 : 0}|${text}`;
      const hash = computeTextHash(text);
      index.set(oldKey(scope, conv, dialogueRef(scope, conv, item.messageId, body)), hash);
      if (!scope) index.set(oldKey('', conv, 'msg:' + crypto.hash('sha256', body, 'hex').slice(0, 20)), hash);
    }
    if (JSON.stringify(inboxVersions(dir)) !== key) throw Error('长句来源核对期间发生变化');
    if (inboxSnapshots.size >= 4) inboxSnapshots.delete(inboxSnapshots.keys().next().value);
    inboxSnapshots.set(key, index);
  }
  oldSources.set(state, index);
}

// 问答、连续自述合并成一条之后，任一句命中都隐藏整条，不能从旧档案穿透绕回去。
function hasTextHash(row, hashes) {
  return Boolean(row && hashes?.size && (hashes.has(row.text_hash) || hashes.has(row.original_text_hash)));
}

function matchesCardMessage(record, ids, hashes) {
  const row = record.legacy?.mapped ? record.legacy_raw : record;
  const refs = Array.isArray(row?.messageRefs) ? row.messageRefs : [];
  for (const ref of refs) {
    if (ref?.message_id && ids?.has(ref.message_id)) return true;
    if (hasTextHash(ref, hashes)) return true;
  }
  return Boolean(hashes?.size && row?.botReply && hashes.has(computeTextHash(row.botReply)));
}

/**
 * 这条记录有没有被真删（按 ID 或内容哈希命中）。
 * 命中方式：id / trace_id / messageId；content_hash；按 payload+provenance 复算的原迹哈希；正文哈希；
 * 以及 L1 payload.turns 逐句里的 message_id / ref / 正文哈希。
 */
export function isPurged(record, state) {
  if (!record || typeof record !== 'object' || !state) return false;
  if (state.purgedMessageKeys?.size && protectionKeys(record).some((k) => state.purgedMessageKeys.has(k))) return true;
  const source = record.provenance?.judgment_source ?? record.judgmentSource;
  if (source && (state.purgedIds?.has(source.id) || state.purgedHashes?.has(source.content_hash)
    || matchesCardMessage(source, state.purgedIds, state.purgedHashes)
    || (state.purgedMessageKeys?.size && messageKeysOf(source).some((k) => state.purgedMessageKeys.has(k))))) return true;
  const ids = state.purgedIds;
  const hashes = state.purgedHashes;
  if ((!ids || ids.size === 0) && (!hashes || hashes.size === 0)) return false;
  if (hashes?.size && noteHashHit(record, h => hashes.has(h))) return true;
  if (matchesCardMessage(record, ids, hashes)) return true;
  if (hasTextHash(record, hashes) || hasTextHash(record.payload, hashes)
    || hashes?.has(clippedSourceHash(record, record, state))) return true;
  for (const id of recordIds(record)) if (ids?.has(id)) return true;
  if (hashes && hashes.size) {
    if (nonEmptyString(record.content_hash) && hashes.has(record.content_hash)) return true;
    if (record.payload !== undefined && hashes.has(computeTraceHash(record))) return true;
    const textHash = computeTextHash(recordBodyText(record));
    if (textHash && hashes.has(textHash)) return true;
  }
  const turns = Array.isArray(record.payload?.turns) ? record.payload.turns : null;
  if (turns) {
    for (const turn of turns) {
      if (!turn || typeof turn !== 'object') continue;
      if (hasTextHash(turn, hashes) || hashes?.has(clippedSourceHash(record, turn, state))) return true;
      if (nonEmptyString(turn.message_id) && ids?.has(turn.message_id.trim())) return true;
      if (nonEmptyString(turn.ref) && ids?.has(turn.ref.trim())) return true;
      if (hashes && hashes.size && nonEmptyString(turn.text)) {
        const th = computeTextHash(turn.text);
        if (th && hashes.has(th)) return true;
      }
    }
  }
  return false;
}

// 旧卡上只有拼接后的文字，没有逐气泡编号。只核对自动合并字段里由换行完整包围的片段。
// 一条气泡也可有多行。已有的逐句凭据能逐个、按序拼回全文时，以它们为准，不再猜内部边界。
export function referencedBubbles(row, lines) {
  const parts = [];
  let refs = Array.isArray(row.messageRefs) ? row.messageRefs : [];
  if (row.source === 'qq-owner' && refs[0]?.text_hash === computeTextHash(row.text)) refs = refs.slice(1);
  if (!refs.length || refs.length > lines.length) return null;
  let start = 0;
  for (let i = 0; i < refs.length; i++) {
    const hash = refs[i]?.text_hash;
    if (!hash) return null;
    let found = false;
    const limit = lines.length - (refs.length - i - 1);
    for (let end = i === refs.length - 1 ? limit : start + 1; end <= limit; end++) {
      const text = lines.slice(start, end).join('\n');
      if (computeTextHash(text) !== hash) continue;
      parts.push({ text, ref: refs[i] });
      start = end;
      found = true;
      break;
    }
    if (!found) return null;
  }
  return start === lines.length ? parts : null;
}

function fullyReferenced(row, lines) {
  return referencedBubbles(row, lines) !== null;
}

// 只复用“哪些摘要是完整行片段”。相同文字在不同会话的可见性和逐句编号每次另验。
// 屏障允许同一进程内替换，不能仅靠 Set 身份或数量认定内容未变。
const targetStamps = new WeakMap();
const matchedFragments = new Map();
function fragmentTargets(hashes) {
  const prior = targetStamps.get(hashes);
  if (prior?.items.length === hashes.size && prior.items.every((h) => hashes.has(h))) return prior.key;
  const items = [...hashes].sort();
  const key = computeTextHash(JSON.stringify(items));
  targetStamps.set(hashes, { items, key });
  return key;
}

function fragmentHashes(body, lines, hashes) {
  const key = fragmentTargets(hashes) + '|' + computeTextHash(body);
  if (matchedFragments.has(key)) return matchedFragments.get(key);
  const matches = new Set();
  for (let start = 0; start < lines.length && matches.size < hashes.size; start++) {
    if (!lines[start].trim()) continue; // 外围空白在正文摘要里不计
    let text = '';
    for (let end = start; end < lines.length; end++) {
      if (start === 0 && end === lines.length - 1) break; // 整段已核对
      text += (end === start ? '' : '\n') + lines[end];
      if (!lines[end].trim()) continue;
      const hash = computeTextHash(text);
      if (hash && hashes.has(hash)) matches.add(hash);
      if (matches.size === hashes.size) break;
    }
  }
  const hits = [...matches];
  if (hits.length <= 16) {
    if (matchedFragments.size >= 4096) matchedFragments.delete(matchedFragments.keys().next().value);
    matchedFragments.set(key, hits);
  }
  return hits;
}

function legacyFragmentHit(record, hashes, accepts) {
  if (!hashes?.size) return false;
  const row = rawRecord(record);
  if (!row || row.manual || (row.source !== 'qq-self' && row.source !== 'qq-owner')) return false;
  if (row.source === 'qq-self' && (row.message_id || row.messageId)) return false;
  const body = row.source === 'qq-self' ? row.text : row.botReply;
  if (typeof body !== 'string' || !body.includes('\n')) return false;
  const normalized = body.replace(/\r\n/g, '\n').trim();
  const lines = normalized.split('\n');
  if (lines.length < 2 || fullyReferenced(row, lines)) return false;
  const matches = fragmentHashes(normalized, lines, hashes);
  return accepts ? matches.some(accepts) : matches.length > 0;
}

// 同一记忆在热卡、早期短档、原迹与后续深思之间只有编号可串联。
// 仅跟随显式依赖；相同人名、关键词、相似句子和相近时间都不能构成一条边。
export function memoryIdsOf(row) {
  return [row?.id, row?.trace_id].filter(nonEmptyString).map(id => id.trim());
}
function parentIds(row) {
  return [
    row?.provenance?.judgment_source?.id, row?.judgmentSource?.id, noteOf(row)?.id,
    row?.sourceId, row?.source_id, row?.memoryId, ...(Array.isArray(row?.mergedFrom) ? row.mergedFrom : []),
  ].filter(nonEmptyString).map(id => id.trim());
}

export function dependsOnIds(row, ids) {
  return Boolean(ids?.size && (memoryIdsOf(row).some(id => ids.has(id)) || parentIds(row).some(id => ids.has(id))));
}

export function memoryDependencies() {
  const dependents = new Map();
  return {
    scan(record) {
      const ids = memoryIdsOf(record);
      if (ids.length) for (const parent of parentIds(record)) {
        if (!dependents.has(parent)) dependents.set(parent, new Set());
        for (const id of ids) dependents.get(parent).add(id);
      }
      return ids;
    },
    follow(parent, roots) {
      for (const child of dependents.get(parent) ?? []) roots.add(child);
    },
    expand(roots) {
      // Set 迭代会访问新加的编号，顺序颠倒或引用成环也只访问一次。
      for (const id of roots) for (const child of dependents.get(id) ?? []) roots.add(child);
      return roots;
    },
  };
}

// 旧卡命中后只派生本次读权限。索引只保留隐藏编号，不反向增加屏障，不改写主权事件。
const joinedSources = new WeakMap();
const sourceSnapshots = new Map();
const sourceFiles = ['memory-card.json', 'memory-card-full.jsonl', 'traces.jsonl'];
// 同一进程的读批次可复用稳定文件标记。新近写过的文件仍逐次查内容。
const sourceStamps = (dir, digest = false) => sourceFiles.map(name => sourceVersion(path.join(dir, name), { digest }));

// 一批检索在交付前核一次，而非每条候选各查一次盘。署名的收件凭据和整个
// 可见范围是两件事：单独变更一张卡不否认旧句的署名，但可能改变依赖。
export function visibilityStateCurrent(state, dir = '') {
  const bound = receiptSnapshots.get(state);
  if (state?.warnings?.length) return false;
  if (!bound) return true;
  try {
    if (dir && bound.dir !== path.resolve(dir)) return false;
    return bound.authority === authoritySnapshot(bound.dir) && bound.version === inboxVersion(bound.dir) &&
      sourceStamps(bound.dir).every((stamp, i) => stamp === bound.sources[i]);
  } catch { return false; }
}

// 旧段没有逐句结构。收件缺失时，只用候选整句的摘要收窄读权，绝不据此标说话人、
// 确认引用或生成新屏障。正文可以换行，只有另一条可能的发言开头或段末才能作结。
// 旧写者每句最多保留 600 个 UTF-16 单元。对长度异常的手工文本不作任意子串扫描。
function missingDialogueHashes(row) {
  const body = recordBodyText(row);
  const names = Array.isArray(row.payload?.speakers) ? row.payload.speakers.filter(nonEmptyString) : [];
  const count = row.evidence_refs.length;
  const starts = [];
  for (const m of body.matchAll(/^([^\r\n]{1,80}?)：/gm)) {
    const widths = names.filter(n => body.startsWith(n + '：', m.index)).map(n => n.length + 1);
    starts.push({ pos: m.index, widths: [...new Set([m[0].length, ...widths])] });
  }
  const found = new Set();
  let clipped = false;
  for (const [i, { pos, widths }] of starts.entries()) {
    if (i && count === 1) break;
    for (const width of widths) {
      const begin = pos + width;
      for (let j = i + 1; j <= starts.length; j++) {
        const end = j === starts.length ? body.length : starts[j].pos - 1;
        if (end - begin > 601) break;
        if (end <= begin || (count === 1 && j !== starts.length)) continue;
        if (count === starts.length && j !== i + 1) break;
        if (end - begin >= 599) clipped = true;
        const hash = computeTextHash(body.slice(begin, end));
        if (hash) found.add(hash);
      }
    }
  }
  return { found, clipped };
}

function oldDialogue(row) {
  return row?.provenance?.source_type === 'first_hand_dialogue' && !row.payload?.turns?.length &&
    Array.isArray(row.evidence_refs) && row.evidence_refs.length > 0;
}

// 同号的旧引用可有多份原件。即使不足以证明署名，也不能从未受限的一份取得豁免。
// 这里只产生读取所需的指纹与编号。临时条目不写回原迹，不改变其内容哈希。
export function dialoguePrivacyViews(dir, records, { onFragment, onVerified, onUnresolved } = {}) {
  const bare = records.filter(oldDialogue);
  const ledger = dialogueReceipts(dir, bare);
  const views = new Map();
  for (const row of bare) {
    const entry = ledger.get(row);
    const slots = entry?.slots;
    if (onVerified) {
      const turns = verifiedOldTurns(row, entry);
      if (turns) onVerified(row, turns);
    }
    const refs = [];
    for (const slot of new Set(slots)) for (const { row: item } of slot.hits) {
      const text = item.text.trim();
      const id = archiveMessageId(item.messageId);
      onFragment?.(text, id);
      const hash = computeTextHash(text);
      refs.push({ message_id: id, text_hash: hash, ...originalTextRef(item) });
      if (text.length > 600) {
        const excerpt = computeTextHash(sliceHead(text, 600));
        refs.push({ message_id: id, text_hash: excerpt });
      }
    }
    if (!slots || slots.some(s => s.hits.length !== 1 || s.claims !== 1 || s.hits[0].ambiguous)) {
      // 已命中一句不能排除另一条缺失的同文。未知条目保留无编号的保护依据。
      const { found, clipped } = missingDialogueHashes(row);
      onUnresolved?.(row, clipped);
      for (const hash of found) refs.push({ text_hash: hash });
    }
    views.set(row, { ...row, messageRefs: [...(Array.isArray(row.messageRefs) ? row.messageRefs : []), ...refs] });
  }
  return views;
}

function traceJoinedSources(dir, state, inboxBefore) {
  const limits = inboxLimits.get(state);
  if (!limits && !state.purgedIds.size && !state.purgedHashes.size && !state.recalledIds.size &&
      !state.recalledHashes.size && !state.shieldedMessageKeys.size && ![...state.targets.values()].some(x => x.shielded)) return;
  const files = sourceFiles.map(name => path.join(dir, name));
  const versions = () => [...sourceStamps(dir, true), JSON.stringify(inboxVersions(dir))];
  const before = versions();
  if (before.at(-1) !== JSON.stringify(inboxBefore)) throw Error('收件限制已变');
  const key = JSON.stringify([dir, visibilityFingerprint(state), before]);
  let held = sourceSnapshots.get(key);
  if (!held) {
    const graph = memoryDependencies();
    // 即使最早的卡已经不在热卡、全量档或原迹里，指定编号的决定仍然有效。
    // 撤回号属于平台和会话，必须先按原来的消息规则核实，不能当成跨账号的记忆编号。
    const purged = new Set(state.purgedIds), recalled = new Set(), restricted = new Set(), roots = new Map();
    const shielded = new Set([...state.targets].filter(([, value]) => value.shielded).map(([id]) => id));
    const dialogues = [], byMessage = new Map();
    const collectKeys = shielded.size || purged.size || state.purgedHashes.size;
    const protect = (row, ids) => {
      const source = row.provenance?.judgment_source ?? row.judgmentSource;
      if (limits?.blocks(row)) for (const id of ids) restricted.add(id);
      if (!ids.length) return;
      // 整段决定可能要等旧指针核回后才取得逐句键。暂存键和编号，不保存第二份正文。
      if (collectKeys || state.shieldedMessageKeys.size) {
        const keys = protectionKeys(row);
        if (source) keys.push(...messageKeysOf(source));
        for (const key of keys) {
          if (state.shieldedMessageKeys.has(key)) for (const id of ids) shielded.add(id);
          if (!collectKeys) continue;
          if (!byMessage.has(key)) byMessage.set(key, new Set());
          for (const id of ids) byMessage.get(key).add(id);
        }
      }
      if (state.targets.size && recordIds(row).some(id => state.targets.get(id)?.shielded)) {
        for (const id of ids) shielded.add(id);
      }
      if (blockedByPurge(row, state) || (Array.isArray(row.evidence_refs) &&
          row.evidence_refs.some(ref => state.purgedIds.has(ref)))) for (const id of ids) purged.add(id);
      if (!isRecalled(row, state) && !(source && isRecalled(source, state))) return;
      for (const id of ids) recalled.add(id);
      if (row.source !== 'qq-self' && row.source !== 'qq-owner') return;
      const scope = computeTextHash(conversationOf(row));
      const account = accountScopeOf(row);
      const body = computeTextHash(row.source === 'qq-self' ? row.text : row.botReply);
      // 只有首条来信命中时，另一条已核过编号的同文来信不必替后面每句补齐编号。
      // 回复本身也命中时仍逐句保护。这里只记摘要，不保存消息号或来信正文。
      const first = row.source === 'qq-owner' && row.messageRefs?.[0];
      const owner = first?.message_id && first.text_hash && first.text_hash === computeTextHash(row.text) &&
        !isRecalled({ ...row, text: '', messageRefs: row.messageRefs.slice(1) }, state) ? first.text_hash : '';
      for (const id of ids) {
        if (!roots.has(id)) roots.set(id, []);
        roots.get(id).push({ scope, account, body, owner });
      }
    };
    let needsLegacy = false;
    const scan = row => {
      if (!row || typeof row !== 'object') return;
      if (!needsLegacy && Array.isArray(row.payload?.turns)) needsLegacy = row.payload.turns.some(oldClip);
      const ids = graph.scan(row);
      // 先核回旧对话的编号再比正文，避免把有据可分的同文消息也收起。
      if (row.trace_id && (oldDialogue(row) || Array.isArray(row.payload?.turns))) dialogues.push(row);
      else protect(row, ids);
    };
    if (before[0]) {
      const card = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(files[0], before[0])));
      for (const row of card.records ?? []) scan(row);
    }
    for (let i = 1; i < files.length; i++) {
      if (!before[i]) continue;
      for (const line of readMemoryLines(files[i], before[i])) {
        if (line === null) throw new Error('记忆来源编码错误');
        if (line.trim()) scan(JSON.parse(line));
      }
    }
    // 旧原迹有逐句指针，读者却可能只拿到原迹号。先核每个原件，再沿确切依赖传递读权。
    if (needsLegacy) bindOldSources(dir, state);
    const purgedKeys = new Set(), shieldedKeys = new Set();
    const views = dialoguePrivacyViews(dir, dialogues, {
      onUnresolved(row, clipped) {
        // 指针不可逆。收件丢失后不能让只留编号的限制凭空失效。真删/屏蔽的指纹
        // 也没有反查会话的接口，只收窄本次读权，不修改原件或屏障。
        const scope = conversationOf(row), account = accountScopeOf(row);
        if (state.recalls.some(r => (clipped || (r.recalled_message_id && !r.text_hash)) &&
            (!scope || !r.conversation_key || r.conversation_key === scope) &&
            (!account || !accountScopeOf(r) || accountScopeOf(r) === account))) recalled.add(row.trace_id);
        if (state.purgedMessageKeys.size || (clipped && state.purgedHashes.size)) purged.add(row.trace_id);
        if (state.shieldedMessageKeys.size) shielded.add(row.trace_id);
        if (limits?.unresolved(row, clipped)) restricted.add(row.trace_id);
      },
      onVerified(row, turns) {
        const keys = verifiedDialogueKeys(row, turns);
        // 只有整段本身被指定为目标时才能回溯其余各句。部分命中不能把邻句也当成真删。
        if (state.purgedIds.has(row.trace_id) || state.purgedHashes.has(row.content_hash)) {
          for (const key of keys) purgedKeys.add(key);
        }
        if (state.targets.get(row.trace_id)?.shielded) for (const key of keys) shieldedKeys.add(key);
      },
    });
    for (const row of dialogues) protect(views.get(row) ?? row, memoryIdsOf(row));
    for (const key of shieldedKeys) for (const id of byMessage.get(key) ?? []) shielded.add(id);
    for (const key of purgedKeys) for (const id of byMessage.get(key) ?? []) purged.add(id);
    if (versions().some((v, i) => v !== before[i])) throw new Error('记忆来源核对期间发生变化');
    held = { purged: graph.expand(purged), recalled: graph.expand(recalled), restricted: graph.expand(restricted),
      shielded: graph.expand(shielded), roots, needsLegacy, purgedKeys, shieldedKeys };
    if (sourceSnapshots.size >= 8) sourceSnapshots.delete(sourceSnapshots.keys().next().value);
    sourceSnapshots.set(key, held);
  }
  if (held.needsLegacy) bindOldSources(dir, state);
  joinedSources.set(state, held);
}

// 同号短档要保护。若两端有充分证据区分会话、账号或同文的另一条消息，则沿用原来的精确撤回范围。
function inheritedRecall(row, state) {
  const held = joinedSources.get(state);
  if (!held?.recalled.size) return false;
  if (parentIds(row).some(id => held.recalled.has(id))) return true;
  return memoryIdsOf(row).some(id => {
    if (!held.recalled.has(id)) return false;
    const known = held.roots.get(id);
    if (!known) return true;
    const scope = computeTextHash(conversationOf(row));
    const account = accountScopeOf(row);
    const body = String(row.source === 'qq-self' ? row.text ?? '' : row.botReply ?? '');
    return known.some(ref => {
      if ((ref.scope && scope && ref.scope !== scope) || (ref.account && account && ref.account !== account)) return false;
      if (ref.owner) {
        const first = row.source === 'qq-owner' && row.messageRefs?.[0];
        return !first?.message_id || first.text_hash !== ref.owner || computeTextHash(row.text) !== ref.owner;
      }
      if (ref.body !== computeTextHash(body)) return true;
      if (row.source === 'qq-self' && (row.messageId || row.message_id)) return false;
      return !fullyReferenced(row, body.replace(/\r\n/g, '\n').trim().split('\n'));
    });
  });
}

function recalledFragment(row, state) {
  return legacyFragmentHit(row, state.recalledHashes, hash => {
    const scope = conversationOf(row);
    const account = accountScopeOf(row);
    const same = (state.recalls ?? []).filter(r => r.text_hash === hash);
    return !same.length || same.some(r => (!scope || !r.conversation_key || r.conversation_key === scope) &&
      (!account || !accountScopeOf(r) || accountScopeOf(r) === account));
  });
}

/** 读取、再导出和恢复副本从严。仅部分旧句命中时，不据此物理清理原件。 */
export function blockedByPurge(record, state) {
  const joined = joinedSources.get(state);
  if (isPurged(record, state) || dependsOnIds(record, joined?.purged)) return true;
  if (joined?.purgedKeys?.size && protectionKeys(record).some(k => joined.purgedKeys.has(k))) return true;
  if (!state?.purgedHashes?.size) return false;
  return legacyFragmentHit(record, state.purgedHashes) ||
    legacyFragmentHit(record?.provenance?.judgment_source ?? record?.judgmentSource, state.purgedHashes);
}

/**
 * 这条记录是否已被撤回（按平台 message_id 或正文哈希命中）。
 * 撤回不是真删：日常自动注入与检索隐藏，由她以后决定是否真删（her_explicit_unseal 可查看）。
 */
export function isRecalled(record, state) {
  return matchesSource(record, state);
}

function matchesSource(record, state) {
  if (!record || typeof record !== 'object' || !state) return false;
  const ids = state.recalledIds;
  const hashes = state.recalledHashes;
  if ((!ids || ids.size === 0) && (!hashes || hashes.size === 0)) return false;
  const row = rawRecord(record);
  const conversation = conversationOf(row);
  const recalls = state.recalls ?? [];
  const hit = (id, hash, scope = conversation, account = accountScopeOf(row)) => {
    // 两端均能证明归属时才排除异号记录。旧证据不够完整，仍按原有可见性保护处理。
    const applies = (r) => (!scope || !r.conversation_key || r.conversation_key === scope)
      && (!account || !accountScopeOf(r) || accountScopeOf(r) === account);
    const ref = archiveMessageId(id);
    if (ref && ids?.has(ref)) {
      const matches = recalls.filter((r) => r.recalled_message_id === ref);
      if (!matches.length || matches.some(applies)) return true;
    }
    if (!hash || !hashes?.has(hash)) return false;
    const same = recalls.filter((r) => r.text_hash === hash);
    return !same.length || same.some((r) => applies(r) && (!ref || !r.recalled_message_id));
  };
  if (hashes?.size && noteHashHit(record, h => hit('', h))) return true;
  const direct = row?.messageId ?? row?.message_id;
  const hasHit = (field, id, scope, account) => field && (hit(id, field.text_hash, scope, account)
    || (field.original_text_hash && hit(id, field.original_text_hash, scope, account)));
  if (hasHit(row, direct) || hasHit(row.payload, direct) || hit(direct, clippedSourceHash(row, row, state))) return true;
  const source = record.provenance?.judgment_source ?? record.judgmentSource;
  if (source && hit(source.id, source.content_hash, conversationOf(source) || conversation, accountScopeOf(source))) return true;
  const refs = Array.isArray(row?.messageRefs) ? row.messageRefs : [];
  const turns = Array.isArray(row?.payload?.turns) ? row.payload.turns : [];
  for (const ref of Array.isArray(source?.messageRefs) ? source.messageRefs : []) {
    if (hasHit(ref, ref?.message_id, conversationOf(source) || conversation, accountScopeOf(ref) || accountScopeOf(source))) return true;
  }
  for (const ref of refs) {
    if (hasHit(ref, ref?.message_id, conversationOf(ref) || conversation, accountScopeOf(ref) || accountScopeOf(row))) return true;
  }
  for (const turn of turns) {
    const scope = conversationOf(turn) || conversation;
    if (hasHit(turn, turn?.message_id, scope) || hit(turn?.message_id, clippedSourceHash(row, turn, state), scope)
      || hit(turn?.message_id, hashes?.size ? computeTextHash(turn?.text) : '', scope)) return true;
  }
  for (const id of recordIds(record)) if (hit(id, '')) return true;
  if (hashes?.size) {
    // 旧标记可能只有正文哈希，旧卡也可能只给其中几句留了编号。已能按编号核对的句子不能再按同文误伤。
    const uncovered = (text, id = '') => {
      const hash = computeTextHash(text);
      if (!hashes.has(hash) || refs.some((r) => r?.text_hash === hash)
        || turns.some((r) => computeTextHash(r?.text) === hash)) return false;
      return hit(id, hash);
    };
    if (uncovered(recordBodyText(row), row?.messageId ?? row?.message_id)) return true;
    if (row?.botReply && uncovered(row.botReply)) return true;
    if (recalledFragment(row, state)) return true;
  }
  return inheritedRecall(row, state);
}

// 缩窄本次自动提示的读者。只在内存中生效，不替她产生一条收起事件。
// 读者和材料改变后不能沿用上一轮的原迹、梗概或旧档过闸结果。
const promptReaders = new WeakMap();
let readerSerial = 0;
export function promptReaderKey(context) {
  return promptReaders.get(context)?.serial ?? 0;
}

// 有些旧答复既在一张卡的附文里，又单列为另一张卡。标记只在
// 其中一处时，不能因为展示入口不同就把同一封材料递出去。
const markedBySnapshot = new WeakMap();
function fullyFrozen(value) {
  if (!value || typeof value !== 'object') return true;
  if (!Object.isFrozen(value)) return false;
  for (const k in value) if (Object.hasOwn(value, k) && !fullyFrozen(value[k])) return false;
  return true;
}
function markedRows(rows) {
  let held = markedBySnapshot.get(rows);
  if (!held) {
    held = rows.filter(row => rawRecord(row)?.sensitive);
    if (fullyFrozen(rows)) markedBySnapshot.set(rows, held);
  }
  return held;
}

function numberedField(row, text) {
  if (!conversationOf(row)) return false;
  if (row.text === text && archiveMessageId(row.messageId ?? row.message_id) && !row.mergedFrom?.length) return true;
  return Array.isArray(row.messageRefs) && row.messageRefs.some(ref =>
    archiveMessageId(ref?.message_id) && ref?.text_hash === computeTextHash(text));
}

function markedPolicy(batches) {
  const marked = batches.flatMap(markedRows).map(rawRecord);
  if (!marked.length) return { key: 'search', blocks: record => Boolean(rawRecord(record)?.sensitive) };
  const ids = new Set(), keys = new Set(), words = new Map();
  for (const r of marked) {
    for (const id of memoryIdsOf(r)) ids.add(id);
    for (const key of protectionKeys(r)) keys.add(key);
    for (const field of [recordBodyText(r), r.botReply]) {
      if (typeof field !== 'string' || !field.trim()) continue;
      const text = field.trim();
      words.set(text, (words.get(text) ?? true) && numberedField(r, field));
    }
  }
  // 只有完整字段逐字重合才回避。短语必须整栏相同，不能靠常用词
  // 牵连整段。双方都留下不同编号的同文，仍是两份独立记录。
  const long = [...words].filter(([text]) => text.length >= 8);
  let shortest = Infinity;
  const suffixes = long.length > 24 ? new Map() : null;
  for (const pair of long) {
    const text = pair[0];
    shortest = Math.min(shortest, text.length);
    if (!suffixes) continue;
    const tail = text.slice(-6);
    if (!suffixes.has(tail)) suffixes.set(tail, []);
    suffixes.get(tail).push(pair);
  }
  const echo = (row, field) => {
    if (!field || typeof field !== 'string') return false;
    const text = field.trim();
    let independent;
    const hides = numbered => !numbered || !(independent ??= numberedField(row, field));
    if (words.has(text) && hides(words.get(text))) return true;
    if (text.length <= shortest) return false;
    if (!suffixes) return long.some(([word, numbered]) => text.includes(word) && hides(numbered));
    // 标记很多时按结尾筛候选。只有整段原文逐字相同才算，片段本身不作依据。
    for (let end = shortest; end <= text.length; end++) {
      const candidates = suffixes.get(text.slice(end - 6, end));
      if (candidates?.some(([word, numbered]) => text.endsWith(word, end) && hides(numbered))) return true;
    }
    return false;
  };
  const key = computeTextHash(JSON.stringify([[...ids], [...keys], [...words]]));
  return { key, blocks: record => {
    const row = rawRecord(record);
    return !row || row.sensitive || dependsOnIds(row, ids)
      || (keys.size && protectionKeys(row).some(k => keys.has(k)))
      || echo(row, recordBodyText(row)) || echo(row, row.botReply);
  } };
}

// 主动检索也不展示已标敏的卡。完整本地档案仍由原来的读口保管。
// 筛选只负责缩窄原有主权闸，在外部传入同名字段不能打开权限。
export function searchVisibilityContext(base, batches) {
  if (promptReaders.has(base)) return base;
  const context = Object.freeze(normalizeContext(base));
  const held = markedPolicy(batches);
  promptReaders.set(context, { serial: held.key, blocks: held.blocks });
  return context;
}

function promptSourceBlocked(record, owner, account, original) {
  const row = rawRecord(record);
  if (!row || row.manual || row.source === 'manual' || row.groupId || row.kind === 'group'
      || row.private === false || row.source === 'qq-group' || row.source === 'qq-private'
      || row.platform === 'bili' || row.scope === 'bili' || row.source === 'bili'
      || rawOnlyMessage(row)) return true;
  const conversation = conversationOf(row);
  const keys = [row.conversationKey, row.conversation_key, row.payload?.conversation_key];
  if (keys.some(k => k != null && k !== '' && k !== conversation)) return true;
  const tag = accountScopeOf(row);
  const tags = [row.qqScope, row.qq_scope, row.payload?.qq_scope];
  if (tags.some(k => k != null && k !== '' && k !== tag) || (tag && tag !== account)) return true;
  const pet = row.platform === 'pet' || row.scope === 'pet' || row.source === 'pet-owner' || row.source === 'pet-self';
  if (pet) return Boolean((conversation && conversation !== 'pet') || row.source?.startsWith('qq-'));
  if (conversation && (owner ? conversation !== owner : !conversation.startsWith('private:'))) return true;
  // 实际桥接传当前账号。无账号的旧件只在原账号下读，不能只靠“主人”标签认人。
  if (account !== undefined && (!owner || !conversation || (!tag && account !== original))) return true;
  return false;
}

// 热卡更新不要求重读所有未变的旧档。只有整个输入不可变、读者一致，
// 且标记范围完全相同时，才复用旧档的限制。按数组身份缓存，最多留一组。
const promptLayers = new WeakMap();
function promptLayer(rows, held, owner, account, original) {
  const prior = promptLayers.get(rows);
  if (prior && prior.held === held.key && prior.owner === owner && prior.account === account && prior.original === original) return prior;
  const ids = new Set(), keys = new Set(), graph = memoryDependencies();
  const rejected = new WeakSet(), checked = new WeakSet();
  const permits = row => !held.blocks(row) && !promptSourceBlocked(row, owner, account, original);
  for (const row of rows) {
    const own = graph.scan(row);
    if (permits(row)) {
      checked.add(row);
      continue;
    }
    for (const id of own) ids.add(id);
    for (const key of protectionKeys(row)) keys.add(key);
    rejected.add(row);
  }
  const layer = { held: held.key, owner, account, original, graph, ids, keys, rejected, checked };
  if (markedBySnapshot.has(rows)) promptLayers.set(rows, layer);
  return layer;
}

// 同一封消息若同时在两层或两个编号下，较严的一处也要有效。
// 未命中的旧材料不另存一份编号表。标记变化后再重新交叉核。
function sharedKeys(rows, layer, keys, fingerprint) {
  if (layer.shared?.fingerprint === fingerprint) return layer.shared;
  const ids = new Set(), rejected = new WeakSet();
  for (const row of rows) {
    if (layer.rejected.has(row) || !protectionKeys(row).some(k => keys.has(k))) continue;
    for (const id of memoryIdsOf(row)) ids.add(id);
    rejected.add(row);
  }
  layer.shared = { ids, rejected, fingerprint };
  return layer.shared;
}

export function promptVisibilityContext(batches, { ownerPrivateKey = '', account, originalAccount } = {}) {
  if (account !== undefined && (!/^[0-9a-f]{64}$/.test(account) || !/^private:[1-9]\d*$/.test(ownerPrivateKey))) {
    throw new Error('当前账号未核实');
  }
  const context = Object.freeze({ ...DEFAULT_VISIBILITY_CONTEXT });
  const held = markedPolicy(batches), ids = new Set(), keys = new Set();
  const layers = batches.map(rows => promptLayer(rows, held, ownerPrivateKey, account, originalAccount));
  const rejected = layers.map(layer => layer.rejected);
  for (const layer of layers) {
    for (const id of layer.ids) ids.add(id);
    for (const key of layer.keys) keys.add(key);
  }
  if (keys.size) {
    const fingerprint = computeTextHash(JSON.stringify([...keys]));
    for (const [i, rows] of batches.entries()) {
      const shared = sharedKeys(rows, layers[i], keys, fingerprint);
      for (const id of shared.ids) ids.add(id);
      rejected.push(shared.rejected);
    }
  }
  // 跨层依赖也可能倒序。一次只展开新增编号，所有层加起来每条边只走一次。
  for (const id of ids) for (const { graph } of layers) graph.follow(id, ids);
  promptReaders.set(context, { serial: ++readerSerial, blocks: record => {
    const row = rawRecord(record);
    if (!row || rejected.some(set => set.has(row)) || dependsOnIds(row, ids)
        || (record !== row && dependsOnIds(record, ids))) return true;
    if (layers.some(layer => layer.checked.has(row))) return false;
    // 梗概和原迹先用纯编号询问权限，再核对逐条原件。无会话字段的
    // 指针及梗概预览跟随已核来源。每条实际呈现的发言仍须过闸。
    if (row.id && /^gs_/.test(row.id) && Object.keys(row).every(k => k === 'id' || k === 'text')) return false;
    if ((row.id || row.trace_id) && Object.keys(row).length === 1) return false;
    return held.blocks(row) || promptSourceBlocked(row, ownerPrivateKey, account, originalAccount);
  } });
  return context;
}

function normalizeContext(context = {}) {
  // 未知值一律按最严处理：通道当 external，来源当 system（fail-closed）。
  const channel = VISIBILITY_CHANNELS.includes(context?.channel) ? context.channel : 'external';
  const origin = VISIBILITY_ORIGINS.includes(context?.origin) ? context.origin : 'system';
  return { channel, origin };
}

/**
 * 唯一可见性拦截器。热卡 / 检索 / 联想 / 分析索引 / facts 写入（Step 2）都只能经它过滤。
 *   1. 真删命中 → false（她自己显式解封也不放行）
 *   2. 屏蔽 → false，除非 origin === 'her_explicit_unseal'（置顶不豁免）
 *   3. private_self 走 external 通道 → false，除非显式解封
 *   4. 其余 → true（cold 不拦，只交给上游降权）
 */
export function createVisibilityGate(state = emptySovereigntyState()) {
  const limits = inboxReadPolicy(state);
  const visibleLayer = (record, context) => {
    if (!record || typeof record !== 'object') return false;
    if (state.warnings?.some((w) => w.reason === 'load_failed')) return false;
    if (promptReaders.get(context)?.blocks(record)) return false;
    const { channel, origin } = normalizeContext(context);
    const unsealed = origin === 'her_explicit_unseal';
    if (blockedByPurge(record, state)) return false;
    if (limits.blocks(record)) return false;
    if (!unsealed && isRecalled(record, state)) return false;
    if (!unsealed) {
      const joined = joinedSources.get(state);
      if (dependsOnIds(record, joined?.shielded)) return false;
      if (joined?.shieldedKeys?.size && protectionKeys(record).some(k => joined.shieldedKeys.has(k))) return false;
      if (state.targets?.size && recordIds(record).some((id) => state.targets.get(id)?.shielded === true)) return false;
      if (state.shieldedMessageKeys?.size && protectionKeys(record).some((key) => state.shieldedMessageKeys.has(key))) return false;
      const source = record.provenance?.judgment_source;
      if (source && (state.targets?.get(source.id)?.shielded || isRecalled(source, state)
        || (state.shieldedMessageKeys?.size && messageKeysOf(source).some((key) => state.shieldedMessageKeys.has(key))))) return false;
    }
    // 旧卡与新原迹的字段命名不同，两个域并存时从严。第三方材料不经主动解封流出。
    if (record.privacy_domain === 'external_third_party' || record.privacyDomain === 'external_third_party') return false;
    if ((record.privacy_domain === 'private_self' || record.privacyDomain === 'private_self')
      && channel === 'external' && !unsealed) return false;
    return true;
  };
  const isVisible = (record, context = {}) => {
    if (!visibleLayer(record, context)) return false;
    // 老档案的只读映射承载原文；合并前编号、逐句身份和旧字段仍须对原记录另核一次。
    return !record.legacy?.mapped || visibleLayer(record.legacy_raw, context);
  };
  const filterVisibleRecords = (records, context = {}) => (Array.isArray(records) ? records.filter((record) => isVisible(record, context)) : []);
  return Object.freeze({ isVisible, filterVisibleRecords, state });
}

/** 容量淘汰豁免：她置顶了、且没有被真删。 */
export function isRecordProtectedFromEviction(targetId, state) {
  if (!nonEmptyString(targetId) || !state) return false;
  const id = targetId.trim();
  if (state.purgedIds?.has(id)) return false;
  return state.targets?.get(id)?.pinned === true;
}

// ── Step 2（2026-12-05）：给各条记忆链路用的接线件 ─────────────────────────────

export const SOVEREIGNTY_FILE = 'sovereignty.jsonl';
export const PURGE_BARRIERS_FILE = 'purge-barriers.jsonl';
/** 冷态记忆在检索最终打分上乘的系数：日常低存在感，但高区分度线索仍能把它捞起来。 */
export const COLD_SCORE_FACTOR = 0.35;
/** 默认可见性上下文：所有自动浮现（注入 / 检索 / 联想 / 索引）都按最严的 external + system。 */
export const DEFAULT_VISIBILITY_CONTEXT = Object.freeze({ channel: 'external', origin: 'system' });

/** 某个记忆目录（<角色>/memory）下主权与撤回文件的位置。 */
export function sovereigntyPathsFor(memoryDir) {
  const dir = String(memoryDir ?? '');
  return {
    sovereigntyPath: dir ? path.join(dir, SOVEREIGNTY_FILE) : '',
    purgeBarriersPath: dir ? path.join(dir, PURGE_BARRIERS_FILE) : '',
    recalledPath: dir ? path.join(dir, RECALLED_MESSAGES_FILE) : '',
  };
}

/** 按记忆目录折叠主权状态（文件不存在 → 空状态，老角色零影响）。 */
export function loadSovereigntyForMemoryDir(memoryDir) {
  if (!memoryDir) return emptySovereigntyState();
  try {
    const authority = authoritySnapshot(memoryDir);
    const state = loadSovereigntyState(sovereigntyPathsFor(memoryDir), JSON.parse(authority));
    const { limits, notices, before } = readInboxAccess(memoryDir);
    if (limits) inboxLimits.set(state, limits);
    if (notices.size) {
      for (const row of state.recalls) notices.delete(recallKey(row));
      absorbRecalledMessages(state, [...notices.values()].map((value, i) => ({ line: i + 1, value })), 'inbox');
    }
    const sources = sourceStamps(memoryDir);
    traceJoinedSources(memoryDir, state, before);
    if (authoritySnapshot(memoryDir) !== authority) throw Error('核对来源时权限已变');
    receiptSnapshots.set(state, { dir: path.resolve(memoryDir), authority, sources, version: computeTextHash(JSON.stringify(before)) });
    return state;
  } catch {
    // 读主权文件本身出错时不能「当作什么都没屏蔽」——但也不能让检索整个挂掉。
    // 退回空状态并带一条 warning，调用方可据此报警。
    const state = emptySovereigntyState();
    state.warnings.push({ file: SOVEREIGNTY_FILE, line: 0, reason: 'load_failed' });
    return state;
  }
}

function fileDigest(file) {
  try {
    const buf = fs.readFileSync(file);
    return `${buf.length}:${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32)}`;
  } catch (error) {
    return error?.code === 'ENOENT' ? 'none' : 'unreadable';
  }
}

/**
 * 主权内容水位：操作、真删、撤回三份文件的「存在性 + 大小 + 内容摘要」。
 * 用于识别生成提示时的磁盘状态。内存快照另用 visibilityFingerprint。
 * 按内容判，不按 mtime 判（mtime 会被复制 / 恢复改掉，也可能同一毫秒内连写两次）。
 */
export function sovereigntyVersion(memoryDir) {
  const { sovereigntyPath, purgeBarriersPath, recalledPath } = sovereigntyPathsFor(memoryDir);
  if (!sovereigntyPath) return 'none|none|none';
  const purge = fileDigest(purgeBarriersPath), recall = fileDigest(recalledPath);
  const control = fileDigest(sovereigntyPath);
  const version = [control, purge, recall].join('|');
  // 旧指针的来源可能后来才补进月档。有限制、撤回或屏蔽时，消息编号随原件重新核对。
  if (![control, purge, recall].some(value => /^[1-9]/.test(value))) {
    try {
      const { limits, notices } = readInboxAccess(memoryDir);
      if (!limits && !notices.size) return version;
    } catch { return version + '|unreadable'; }
  }
  try { return version + '|' + inboxVersion(memoryDir); }
  catch { return version + '|unreadable'; }
}

// 一次查询实际用到的状态可能由调用方传入，也可能在读盘后发生变化。不能用稍后读到的磁盘
// 水位给它贴标签，否则一次旧快照查询会污染下次的可见原迹、联想池与分析索引。
export function visibilityFingerprint(state) {
  const values = (set) => [...(set ?? [])];
  return crypto.createHash('sha256').update(JSON.stringify([
    values(state.targets), values(state.purgedIds), values(state.purgedHashes),
    values(state.purgedMessageKeys), values(state.shieldedMessageKeys),
    values(state.recalledIds), values(state.recalledHashes), state.recalls, state.warnings,
    inboxLimits.get(state)?.version, values(joinedSources.get(state)?.restricted), values(joinedSources.get(state)?.shielded),
    values(joinedSources.get(state)?.purgedKeys), values(joinedSources.get(state)?.shieldedKeys),
    values(oldSources.get(state)), values(joinedSources.get(state)?.purged), values(joinedSources.get(state)?.recalled), values(joinedSources.get(state)?.roots),
  ])).digest('hex');
}

/** 一条记录是不是冷的（只看她 / 系统写下的温度事件）。 */
export function isCold(record, state) {
  if (!state?.targets?.size) return false;
  for (const id of recordIds(record)) {
    const hit = state?.targets?.get(id);
    if (hit) return hit.temperature === 'cold';
  }
  return false;
}

// 读盘时把主权状态挂到卡对象上（不进 JSON：WeakMap 不会被 JSON.stringify 带出去）。
// 这样任何拿着「从盘上读出来的卡」的渲染 / 淘汰路径，都自动经过同一份状态。
const CARD_SOVEREIGNTY = new WeakMap();

export function attachSovereignty(card, state) {
  if (card && typeof card === 'object' && state) CARD_SOVEREIGNTY.set(card, state);
  return card;
}

export function cardSovereignty(card) {
  return card && typeof card === 'object' ? CARD_SOVEREIGNTY.get(card) ?? null : null;
}

/**
 * 解析一条链路该用哪份主权状态：显式传入 > 按记忆目录现读 > 卡上挂的 > 空。
 * 现读排在卡上挂的前面：卡可能是她新加屏蔽之前读的（检索方常缓存卡对象），
 * 主权文件才是此刻的真相——宁可多读一次小文件，也不能用旧状态放出刚屏蔽的东西。
 * 「空」只出现在纯内存的卡（测试 / 预览）上——那时也没有任何屏蔽可言。
 */
export function resolveSovereignty({ sovereigntyState = null, card = null, memoryDir = '' } = {}) {
  if (sovereigntyState) return sovereigntyState;
  if (memoryDir) return loadSovereigntyForMemoryDir(memoryDir);
  const attached = cardSovereignty(card);
  if (attached) return attached;
  return emptySovereigntyState();
}
