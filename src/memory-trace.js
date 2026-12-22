/**
 * L1 原迹契约（记忆系统 v2.1 · Step 1，2026-12-05）
 *
 * ── 这是什么 ────────────────────────────────────────────────────────────────
 * L1 是「发生过什么」的最底层：一条原迹一旦落盘，永不覆写、永不改字。
 * 之后的一切（热卡、检索、联想、她的判断）都只是对它的视图或评注。
 *
 *   memory/traces.jsonl      新的 L1 原迹（append-only；本文件是它唯一的写者）
 *   memory/memory-card-full.jsonl
 *                            老的全量档案：**完全只读**。不迁移、不改写，
 *                            只经 mapLegacyArchiveRecord 在内存里映射成 L1 兼容结构。
 *
 * ── 三条硬规矩 ──────────────────────────────────────────────────────────────
 *   1. 内容哈希只覆盖 { payload, provenance }，用确定性键排序的规范化 JSON 计算，
 *      跨平台、跨时间同一内容同一哈希（真删屏障靠它精确命中）。
 *   2. 来源不明就老实写「不明」：旧记录一律 legacy_unclassified，
 *      绝不伪造成 first_hand_dialogue；新写入禁止使用 legacy_unclassified。
 *   3. 发现篡改 / 断行 / 结构不合法：显式标 epistemic_degraded 并上报，绝不静默丢弃。
 *
 * 本模块不读写任何真实角色目录；路径全部由调用方传入。
 */
import crypto from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { reservedSideName, storedSendFields } from './memory-tape-fields.js';
import { accountScopeOf } from './qq-account-scope.js';

export const TRACE_SCHEMA_VERSION = '2.1';

// Windows 同一时钟刻度内可能发生多次等长改写，连 ctimeNs 都相同。在文件刚
// 变化的短窗口内逐次验内容，窗口结束后再验一次才按文件标识复用。判断日志的
// 摘要需要跨进程复现，所以即使文件已稳定，首次读取也会算完整 SHA-256。
// A sequential verification can span a lifetime of monthly journals.
// Keep only path, file identity, timestamps, size and digest here. At 128
// entries the next pass over 129 files evicted every still-needed stamp.
const VERSION_LIMIT = 2048;
const versions = new Map();
const stampOf = (s) => [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join(':');
function checksum(file, expected, stamp) {
  const hash = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(64 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (opened.dev !== expected.dev || opened.ino !== expected.ino)
      throw new Error('记忆文件打开时版本不符');
    let read = 0;
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0; read += n) {
      hash.update(buf.subarray(0, n));
    }
    if (BigInt(read) !== expected.size || stampOf(fs.fstatSync(fd, { bigint: true })) !== stampOf(opened) ||
        stampOf(fs.statSync(file, { bigint: true })) !== stamp) {
      throw new Error('记忆文件验读期间发生变化');
    }
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

export const contentVersion = (size, hash) => size + ':' + hash.slice(0, 24);

// Before/after checks cannot distinguish a transient replacement restored
// before the second check. Bind the bytes actually used to the captured view.
export function readVersionedFile(file, expected = sourceVersion(file, { digest: true })) {
  const bytes = fs.readFileSync(file);
  if (!expected || contentVersion(bytes.length, crypto.hash('sha256', bytes)) !== expected)
    throw new Error('记忆文件与所核版本不符');
  return bytes;
}

export function sourceVersion(file, { digest = false } = {}) {
  let s;
  const now = BigInt(Date.now());
  try {
    s = fs.statSync(file, { bigint: true });
  } catch (error) {
    versions.delete(file);
    if (error?.code === 'ENOENT') return '';
    throw error;
  }
  if (!s.isFile()) throw new Error('记忆路径不是普通文件');
  const stamp = stampOf(s);
  const recent = now - s.ctimeNs / 1000000n < 32n;
  const prior = versions.get(file);
  const same = prior?.stamp === stamp;
  if (!digest && !recent && !same) return stamp;
  if (same && prior.stable && !recent) return digest ? prior.digest : prior.key;
  const hash = checksum(file, s, stamp);
  // 初见时已稳定的文件，普通读者此前拿到的是 stamp。随后只因有人要求内容摘要，
  // 不能改变普通读者手中的版本号。短时窗内仍逐次验算，等长改写必须使旧索引失效。
  const key = same && prior.hash === hash ? prior.key : !recent && !same ? stamp : stamp + ':' + hash;
  const entry = { stamp, key, hash, digest: contentVersion(s.size, hash), stable: !recent };
  versions.set(file, entry);
  if (versions.size > VERSION_LIMIT) versions.delete(versions.keys().next().value);
  return digest ? entry.digest : entry.key;
}

// 首次读到的稳定文件可能只有文件标识。若曾计算过内容版，必须核对实际
// 读到的字节。否则在同一已打开的句柄上核对前后标识，避免再开一次整份档案。
export function sourceReadBinding(file, key) {
  const known = versions.get(file);
  return known && known.key === key ? known.digest : { stamp: key };
}

/** 来源：5 个新枚举 + 1 个历史过渡值（只读映射专用）。 */
export const TRACE_SOURCE_TYPES = Object.freeze([
  'first_hand_dialogue',
  'first_hand_internal',
  'external_hearsay',
  'recoded_inference',
  'shared_agreement',
  'legacy_unclassified',
]);

/** 认知等级：她凭什么知道这件事。 */
export const TRACE_CLAIM_LEVELS = Object.freeze([
  'observed_utterance',
  'internal_experience',
  'verified_fact',
  'legacy_unclassified',
]);

/** 隐私域：这件事属于谁的世界。 */
export const TRACE_PRIVACY_DOMAINS = Object.freeze([
  'private_self',
  'shared_with_owner',
  'shared_external',
]);

export const LEGACY_UNCLASSIFIED = 'legacy_unclassified';

const HASH_RE = /^sha256:[0-9a-f]{64}$/;

// ── 哈希 ────────────────────────────────────────────────────────────────────

function normalizeForHash(value) {
  if (value === null) return null;
  if (typeof value === 'string') return value.normalize('NFC');
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : normalizeForHash(item)));
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const v = value[key];
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      out[key.normalize('NFC')] = normalizeForHash(v);
    }
    return out;
  }
  return null; // undefined / function / symbol / bigint：不参与哈希
}

/** 规范化 JSON：键按码点排序、字符串 NFC、去掉 undefined。同一内容永远同一串。 */
export function canonicalJson(value) {
  return JSON.stringify(normalizeForHash(value));
}

function sha256Hex(text) {
  return crypto.hash('sha256', text, 'hex');
}

// 只承认从 JSONL 重新计算且整棵对象树已冻结的原迹。外部传入的对象即使带
// content_hash 或仅冻结表层也要重算，不能让篡改后的记录绕过真删屏障。
const verifiedImmutable = new WeakSet();

export function freezeReadRecord(value) {
  if (!value || typeof value !== 'object') return value;
  for (const k in value) if (Object.hasOwn(value, k)) freezeReadRecord(value[k]);
  return Object.freeze(value);
}

/**
 * 原迹内容哈希。只取 { payload, provenance } 两块——所以既可以传这两块，
 * 也可以直接传整条记录（trace_id / created_at / content_hash 等元数据不参与）。
 * Step 4（2026-12-05）：事件元数据（event_span / evidence_refs / salience / serendipity_snapshot）
 * 出现时也进哈希——否则改了时间跨度或证据指针校验不出来；没有这些字段的老原迹哈希不变。
 */
export function computeTraceHash(payloadAndProvenance) {
  if (verifiedImmutable.has(payloadAndProvenance)) return payloadAndProvenance.content_hash;
  const src = payloadAndProvenance && typeof payloadAndProvenance === 'object' ? payloadAndProvenance : {};
  const body = { payload: src.payload ?? null, provenance: src.provenance ?? null };
  for (const key of TRACE_META_FIELDS) if (src[key] !== undefined) body[key] = src[key];
  return `sha256:${sha256Hex(canonicalJson(body))}`;
}

/** 原迹上可选的事件元数据（Step 4 EST 写入）。写了就进哈希。 */
export const TRACE_META_FIELDS = Object.freeze(['event_span', 'evidence_refs', 'salience', 'serendipity_snapshot', 'phenomenology']);
export const EVENT_GRANULARITIES = Object.freeze(['fine', 'coarse']);

/** 正文哈希：给没有 content_hash 的记录（热卡 / 老档案 / inbox）按正文命中屏障用。 */
export function computeTextHash(text) {
  const body = String(text ?? '').normalize('NFC').trim();
  return body ? `sha256:${sha256Hex(body)}` : '';
}

export function validTextHash(value) {
  return typeof value === 'string' && HASH_RE.test(value);
}

// 只沿用入箱时已经算好的摘要，不能拿平台随附的任意文字当作摘要写进后续记录。
export function originalTextRef(row) {
  return validTextHash(row?.original_text_hash) ? { original_text_hash: row.original_text_hash } : {};
}

// 深思中的引文另有来处。卡片署名只说明原卡写在谁名下，不证实逐句作者或当前态度。
// 同文换号、换人、换起始时间不沿用原绑定。姓名、账号和原文不再额外抄一份。
export function judgmentReference(id, record) {
  const source = {
    id: String(id), content_hash: computeTextHash(record?.text ?? record?.title ?? ''),
    conversationKey: String(record?.conversationKey ?? ''),
    ...(accountScopeOf(record) && { qqScope: accountScopeOf(record) }),
    messageRefs: (record?.messageRefs ?? []).map(ref =>
      ({ message_id: ref.message_id, text_hash: ref.text_hash, ...originalTextRef(ref),
        ...(ref.qq_scope && { qq_scope: ref.qq_scope }) })),
  };
  const personal = record && /^mem_[a-z0-9_-]+$/i.test(source.id) && record.id === source.id &&
    record.private === true && record.platform === 'qq' &&
    /^private:[^\s]+$/.test(source.conversationKey) && !record.manual && !record.firstMet &&
    !record.mergedFrom?.length && typeof record.text === 'string' && record.text.trim() && Number.isFinite(Date.parse(record.createdAt)) &&
    [record.qqScope, record.qq_scope, record.payload?.qq_scope].every(k => !k || k === source.qqScope);
  const card_role = personal && record.source === 'qq-self' && record.isSelf === true && record.isOwner !== true ? 'self'
    : personal && record.source === 'qq-owner' && record.isSelf === false && record.isOwner !== false ? 'owner' : 'unknown';
  if (card_role === 'unknown') return { ...source, card_role };
  const card_key = computeTextHash(canonicalJson(['judgment-card-v1', source, card_role, record.createdAt,
    record.sourceId ?? '', record.messageId ?? '', record.message_id ?? '', record.original_text_hash ?? '']));
  return { ...source, card_role, card_key };
}

// 手选的多条聊天会成为同一条手动记录，不能按通用手记或某个人的一句原话读取。
// 早期版本保留的字段不同，去重自动合并的普通对话仍按原来源。
export function isCollectedMemory(row) {
  return row?.source === 'manual' && (Boolean(row.mergedFrom?.length)
    || /^(?:merge|first-meet):/.test(row.sourceId ?? '') || row.tags?.includes('merged') === true);
}

// 写入与展示共用拼接窗口。旧卡有时把较早的发言装进下一条的 botReply。
// 只有入箱流程写下的两端时间支持这个顺序时才沿用原来的拼接标签。
// 本地顺序不能证明平台上的引用关系，也不能决定读权。
export const OWNER_REPLY_MS = 30 * 60_000;

function recordedMs(time) {
  if (typeof time !== 'string' || time.length !== 24) return NaN;
  const ms = Date.parse(time);
  return Number.isFinite(ms) && new Date(ms).toISOString() === time ? ms : NaN;
}

export function qqReplyOrderUnknown(record) {
  if (record?.source !== 'qq-owner' || !record.botReply) return false;
  const delay = recordedMs(record.botReplyAt) - recordedMs(record.createdAt);
  return !(delay > 0 && delay <= OWNER_REPLY_MS);
}

// 两条截段即使显示文字相同，整句摘要冲突时也不能据此去重。
export function distinctLongMessages(a, b) {
  if (!a?.truncated && !b?.truncated && !a?.original_text_hash && !b?.original_text_hash) return false;
  const left = a?.original_text_hash || a?.text_hash;
  const right = b?.original_text_hash || b?.text_hash;
  return Boolean(left && right && left !== right);
}

// 旧事件的 ref 也由同样的会话、说话方、时刻和原句生成。缺失任一项时不能按截段猜测身份。
export function dialogueRef(scope, conversation, messageId, body, originalHash = '') {
  const parts = [scope, conversation, messageId ?? ''];
  if (validTextHash(originalHash)) parts.push(originalHash);
  return 'msg:' + sha256Hex(JSON.stringify(parts) + '|' + body).slice(0, 20);
}

/** 一条记录的「正文」：L1 取 payload.text（或字符串 payload），老结构取 text / content。 */
export function recordBodyText(record) {
  if (!record || typeof record !== 'object') return '';
  const payload = record.payload;
  if (typeof payload === 'string') return payload;
  if (payload && typeof payload === 'object' && typeof payload.text === 'string') return payload.text;
  if (typeof record.text === 'string') return record.text;
  if (typeof record.content === 'string') return record.content;
  return '';
}

// ── 校验 ────────────────────────────────────────────────────────────────────

// 只传明确记下的两个名字。旧 actor 语义不唯一，不能当原文署名；也不从正文猜。
// 展示字段不接受账号、换行、标签、角色指代。校验失败的原迹一律不带名字。
export function attributionName(value) {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  return /^[\p{L}][\p{L}·-]{0,15}$/u.test(name) && !/^(我|自己|你|本人|主人|她自己|自己当时说|我说|你说|未知|不详)$/u.test(name)
    ? name : '';
}

export function hearsayAttribution(record) {
  if (record?.provenance?.source_type !== 'external_hearsay' || record.epistemic_degraded) return {};
  const relay = attributionName(record.provenance.relayed_by);
  const signer = attributionName(record.provenance.signed_by);
  return { ...(relay ? { relayed_by: relay } : {}), ...(signer ? { signed_by: signer } : {}) };
}

// 只在展示说话人的位置避开入口标签。原名仍可用于核对旧收件和来源。
export function displayAttributionName(value) {
  return reservedSideName(value) ? '' : attributionName(value);
}

// 逐句署名和昵称分开。旧写者可能把空白补成“某人”，没有凭据复原时保留疑问。
export function uncertainSpeaker(turn, name) {
  if (turn.self !== null) return '';
  if (turn.attribution === 'conflict') return '身份标记冲突，署名待核';
  if (turn.attribution === 'legacy') return '旧档署名待核';
  const alias = displayAttributionName(name);
  return '说话人未标明' + (alias && !['未署名','署名冲突'].includes(alias) ? '（记录昵称「' + alias + '」，身份待核）' : '');
}

// 提供原迹的说话人边界，避免把正文换行后的「我：」当作另一人开口。
// 仅传长度、角色及有凭据的投递入口，不传第二份正文、消息号或被裁掉的内容。空数组表示结构与原文不一致。
export function traceTurnLayout(record) {
  const turns = record?.payload?.turns;
  if (!Array.isArray(turns) || !turns.length) return {};
  const invalid = { turnLayout: [] };
  if (record.epistemic_degraded || record.provenance?.source_type !== 'first_hand_dialogue') return invalid;
  const text = recordBodyText(record);
  const turnLayout = [];
  let offset = 0;
  for (const part of turns) {
    if (typeof part?.speaker !== 'string' || typeof part.text !== 'string') return invalid;
    let { is_self: self, attribution } = part;
    if (attribution === undefined) {
      if (typeof self !== 'boolean') return invalid;
      if (!self && (!part.speaker.trim() || part.speaker === '某人')) {
        self = null;
        attribution = 'legacy';
      }
    } else if (self === null ? !['unknown', 'conflict'].includes(attribution)
      : typeof self !== 'boolean' || attribution !== (self ? 'self' : 'owner')) return invalid;
    const line = part.speaker + '：' + part.text;
    if (offset && text[offset - 1] !== '\n') return invalid;
    if (!text.startsWith(line, offset)) return invalid;
    const eligible = self === true && attribution === 'self' && /^private:[1-9]\d*$/.test(record.payload.conversation_key);
    turnLayout.push({ prefix: part.speaker.length + 1, length: line.length, self, ...(attribution && { attribution }),
      ...storedSendFields(part, eligible) });
    offset += line.length + 1;
  }
  if (offset !== text.length + 1) return invalid;
  // Keep the validated layout and its receipt key unchanged. This field
  // describes the channel, not who typed individual sentences.
  const qqDialogue = /^(?:private|group):[1-9]\d*$/.test(record.payload.conversation_key);
  return { turnLayout, ...(qqDialogue && { qqDialogue: true }) };
}

function isNonEmptyPayload(payload) {
  if (typeof payload === 'string') return payload.trim().length > 0;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) return Object.keys(payload).length > 0;
  return false;
}

function isIsoTime(value) {
  return typeof value === 'string' && value.length >= 10 && Number.isFinite(Date.parse(value));
}

/**
 * 校验一条 L1 记录的结构（不复算哈希；复算在 readTracesWithIntegrityCheck 里）。
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateTraceRecord(record) {
  const errors = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, errors: ['记录不是对象'] };
  }
  if (record.schema_version !== TRACE_SCHEMA_VERSION) errors.push(`schema_version 应为 ${TRACE_SCHEMA_VERSION}`);
  if (typeof record.trace_id !== 'string' || !record.trace_id.trim()) errors.push('缺 trace_id');
  if (!isIsoTime(record.created_at)) errors.push('created_at 不是合法 ISO 时间');
  if (typeof record.content_hash !== 'string' || !HASH_RE.test(record.content_hash)) errors.push('content_hash 缺失或格式不对（应为 sha256:<64 位十六进制>）');
  if (!isNonEmptyPayload(record.payload)) errors.push('payload 为空');
  const sourceType = record.provenance?.source_type;
  if (!TRACE_SOURCE_TYPES.includes(sourceType)) errors.push(`provenance.source_type 不在白名单：${String(sourceType)}`);
  const claim = record.epistemic?.claim_level;
  if (!TRACE_CLAIM_LEVELS.includes(claim)) errors.push(`epistemic.claim_level 不在白名单：${String(claim)}`);
  if (!TRACE_PRIVACY_DOMAINS.includes(record.privacy_domain)) errors.push(`privacy_domain 不在白名单：${String(record.privacy_domain)}`);
  if (record.event_span !== undefined) {
    const span = record.event_span;
    if (!span || typeof span !== 'object' || !isIsoTime(span.start_at) || !isIsoTime(span.end_at)) errors.push('event_span 需要合法的 start_at / end_at');
    else if (span.granularity !== undefined && !EVENT_GRANULARITIES.includes(span.granularity)) errors.push(`event_span.granularity 只能是 ${EVENT_GRANULARITIES.join(' / ')}`);
  }
  if (record.evidence_refs !== undefined && (!Array.isArray(record.evidence_refs) || record.evidence_refs.some((ref) => typeof ref !== 'string' || !ref))) {
    errors.push('evidence_refs 必须是非空字符串数组');
  }
  if (record.salience !== undefined && !(Number.isFinite(record.salience) && record.salience >= 0 && record.salience <= 1)) errors.push('salience 必须是 0~1 的数');
  if (record.serendipity_snapshot !== undefined && typeof record.serendipity_snapshot !== 'boolean') errors.push('serendipity_snapshot 必须是布尔值');
  if (record.phenomenology !== undefined) {
    const p = record.phenomenology;
    if (!p || typeof p !== 'object' || (p.salience_score !== undefined && !(Number.isFinite(p.salience_score) && p.salience_score >= 0 && p.salience_score <= 1))) {
      errors.push('phenomenology.salience_score 必须是 0~1 的数');
    }
    // 收尾（2026-12-05）：鲜活度 0~1、情绪标签是短字符串数组（都可不写）
    if (p && typeof p === 'object') {
      if (p.vividness !== undefined && !(Number.isFinite(p.vividness) && p.vividness >= 0 && p.vividness <= 1)) errors.push('phenomenology.vividness 必须是 0~1 的数');
      if (p.affect_tags !== undefined && !(Array.isArray(p.affect_tags) && p.affect_tags.length <= 8 && p.affect_tags.every((t) => typeof t === 'string' && t.length <= 24))) {
        errors.push('phenomenology.affect_tags 必须是短字符串数组');
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// ── 读写 ────────────────────────────────────────────────────────────────────

function readTextOrEmpty(file) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return text;
  } catch (error) {
    if (error?.code === 'ENOENT') return '';
    throw error;
  }
}

/** 只在完整的一行已经可回读时交出收据。不改坏尾，不把短写当成功。 */
export function appendMemoryLine(file, value, options) {
  return appendMemoryLines(file, [value], options);
}

/** 同一批只发起一次追加，核对起始偏移后的每个实际字节。失败不做整批回滚或重试。 */
export function appendMemoryLines(file, values, { flush = false, beforeAppend } = {}) {
  if (!Array.isArray(values) || !values.length) throw Error('记忆追加缺少条目');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Error('记忆文件类型异常');
  const start = stat?.size ?? 0;
  const matches = (at, bytes) => {
    const fd = fs.openSync(file, 'r');
    try {
      const out = Buffer.allocUnsafe(bytes.length);
      let i = 0;
      while (i < bytes.length) {
        const n = fs.readSync(fd, out, i, bytes.length - i, at + i);
        if (!n) throw Error('记忆追加未完成');
        i += n;
      }
      return out.equals(bytes);
    } finally { fs.closeSync(fd); }
  };
  const separate = start && !matches(start - 1, Buffer.from('\n'));
  const lines = values.map(value => JSON.stringify(value));
  if (lines.some(line => line === undefined)) throw Error('记忆追加无法编码');
  const bytes = Buffer.from((separate ? '\n' : '') + lines.join('\n') + '\n');
  beforeAppend?.();
  fs.appendFileSync(file, bytes, { mode: 0o600, flush });
  if (!matches(start, bytes)) throw Error('记忆追加核对失败');
}

function newTraceId(now = Date.now()) {
  return `tr_${now.toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * 这个 trace_id 是不是已经落盘。
 * 不逐行 JSON.parse（原迹越长越慢，维护每轮都要写）：直接在原文里找 `"trace_id":<id>`，
 * 允许冒号两边有空白（手工改过的行）。线性扫描，保证不变：同一个 trace_id 只能落盘一次。
 */
function traceIdExists(text, id) {
  const quoted = JSON.stringify(id);
  if (text.includes(`"trace_id":${quoted}`)) return true;
  const escaped = quoted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`"trace_id"\\s*:\\s*${escaped}`).test(text);
}

/**
 * 追加一条原迹（唯一写入口）。
 *   · 自动补 schema_version / trace_id / created_at，计算 content_hash；
 *   · 传了 content_hash 就必须和复算一致；
 *   · 禁止 legacy_unclassified（那只属于老档案的只读映射）；
 *   · 同一个 trace_id 只能落盘一次（L1 永不覆写）；
 *   · 单次 append 写一整行；文件末尾缺换行时先补，防止两条拼成一行。
 * @returns {object} 实际落盘的记录
 */
export function appendTrace(tracesPath, input = {}, options) {
  if (!tracesPath) throw new Error('appendTrace：缺 tracesPath');
  const src = input && typeof input === 'object' ? input : {};
  if (src.provenance?.source_type === LEGACY_UNCLASSIFIED || src.epistemic?.claim_level === LEGACY_UNCLASSIFIED) {
    throw new Error('appendTrace：legacy_unclassified 只用于老档案只读映射，新写入禁止使用');
  }
  const record = {
    schema_version: TRACE_SCHEMA_VERSION,
    trace_id: typeof src.trace_id === 'string' && src.trace_id.trim() ? src.trace_id.trim() : newTraceId(),
    created_at: isIsoTime(src.created_at) ? src.created_at : new Date().toISOString(),
    payload: src.payload,
    provenance: src.provenance,
    epistemic: src.epistemic,
    privacy_domain: src.privacy_domain,
  };
  for (const key of TRACE_META_FIELDS) if (src[key] !== undefined) record[key] = src[key];
  record.content_hash = computeTraceHash(record);
  if (src.content_hash !== undefined && src.content_hash !== record.content_hash) {
    throw new Error('appendTrace：传入的 content_hash 与复算结果不一致');
  }
  const verdict = validateTraceRecord(record);
  if (!verdict.ok) throw new Error(`appendTrace：记录不合法——${verdict.errors.join('；')}`);

  const existing = readTextOrEmpty(tracesPath);
  if (traceIdExists(existing, record.trace_id)) {
    throw new Error(`appendTrace：trace_id 已存在（L1 永不覆写）：${record.trace_id}`);
  }
  fs.mkdirSync(path.dirname(tracesPath), { recursive: true });
  appendMemoryLine(tracesPath, record, options);
  return record;
}

/**
 * 顺序读一个 JSONL 文件，不同时保留整份 UTF-8、UTF-16 和分行数组。
 * 按换行字节分块，跨块字符只在整行齐了才解码。空行占物理行号，坏字节用 null
 * 明示给调用方，不能替换成 U+FFFD 后把损坏的出处或隐私域当成有效字段。
 */
// Consumers supplying an expected content version must exhaust the stream
// successfully before publishing any decisions based on these lines.
// 旧档只在上次读到换行、且本次核过整个旧前缀时才能跳到追加段。
// append 是本次私有的核对结果。调用方仍须等到迭代成功结束才能采用。
export function* readMemoryLines(file, expected, append) {
  const fd = fs.openSync(file, 'r');
  try {
    const bound = expected !== null && typeof expected === 'object';
    const initial = fs.fstatSync(fd, { bigint: true });
    if (bound && stampOf(initial) !== expected.stamp) throw new Error('记忆文件打开时版本不符');
    const size = Number(initial.size);
    let verify = append || (expected !== undefined && !bound) ? crypto.createHash('sha256') : null;
    let left = size;
    const buffer = Buffer.allocUnsafe(Math.min(512 * 1024, Math.max(1, left)));
    const parts = [];
    const prior = append?.prior;
    if (prior && prior.bytes > 0 && prior.bytes < size) {
      let read = 0;
      const prefix = crypto.createHash('sha256');
      while (read < prior.bytes) {
        const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, prior.bytes - read), read);
        if (!n) throw new Error('记忆前缀未读完，可能正被替换');
        prefix.update(buffer.subarray(0, n));
        read += n;
      }
      if (prefix.copy().digest('hex') === prior.hash) {
        left -= read;
        append.reused = true;
        verify = prefix;
      }
    }
    let first = left === size, ended = false;
    const decode = (bytes) => {
      const bom = first;
      first = false;
      const line = bytes.toString('utf8');
      if (line.includes('\uFFFD') && !isUtf8(bytes)) return null;
      return bom && line.charCodeAt(0) === 0xFEFF ? line.slice(1) : line;
    };
    while (left > 0) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, left), size - left);
      if (!count) throw new Error('记忆文件未读完，可能正被替换');
      left -= count;
      const chunk = buffer.subarray(0, count);
      verify?.update(chunk);
      ended = chunk[count - 1] === 10;
      let start = 0;
      for (let end; (end = chunk.indexOf(10, start)) >= 0; start = end + 1) {
        const last = chunk.subarray(start, end);
        yield decode(parts.length ? Buffer.concat([...parts, last]) : last);
        parts.length = 0;
      }
      if (start < count) parts.push(Buffer.from(chunk.subarray(start)));
    }
    if (parts.length) yield decode(Buffer.concat(parts));
    if (bound && stampOf(fs.fstatSync(fd, { bigint: true })) !== expected.stamp)
      throw new Error('记忆文件读取期间发生变化');
    const hash = verify?.digest('hex');
    if (hash && expected !== undefined && !bound && contentVersion(size, hash) !== expected)
      throw new Error('记忆内容与所核版本不符');
    if (append && ended) append.next = { bytes: size, hash };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 逐行读原迹并复算哈希。
 * 坏行 / 结构不合法 / 哈希不符 / 重复 trace_id 都进 corrupted；
 * 能解析的记录照样返回，但带 epistemic_degraded: true——绝不静默丢弃。
 * @returns {{records:object[], corrupted:{line:number, trace_id:string|null, reason:string}[], missing:boolean}}
 */
export function readTracesWithIntegrityCheck(tracesPath, { immutable = false, expected } = {}) {
  const out = { records: [], corrupted: [], missing: false };
  if (!tracesPath || !fs.existsSync(tracesPath)) {
    out.missing = true;
    return out;
  }
  const seen = new Set();
  let lineNo = 0;
  for (const line of readMemoryLines(tracesPath, expected)) {
    lineNo += 1;
    if (line === null) {
      out.corrupted.push({ line: lineNo, trace_id: null, reason: 'invalid_utf8' });
      continue;
    }
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      out.corrupted.push({ line: lineNo, trace_id: null, reason: 'json_parse_error' });
      continue;
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      out.corrupted.push({ line: lineNo, trace_id: null, reason: 'not_an_object' });
      continue;
    }
    const traceId = typeof record.trace_id === 'string' ? record.trace_id : null;
    const reasons = [];
    const verdict = validateTraceRecord(record);
    if (!verdict.ok) reasons.push(`schema_invalid: ${verdict.errors.join('；')}`);
    if (computeTraceHash(record) !== record.content_hash) reasons.push('content_hash_mismatch');
    if (traceId && seen.has(traceId)) reasons.push('duplicate_trace_id');
    if (traceId) seen.add(traceId);
    if (reasons.length) {
      for (const reason of reasons) out.corrupted.push({ line: lineNo, trace_id: traceId, reason });
      record.epistemic_degraded = true;
    }
    if (immutable) {
      freezeReadRecord(record);
      if (!reasons.length) verifiedImmutable.add(record);
    }
    out.records.push(record);
  }
  return out;
}

// ── 老档案只读映射 ──────────────────────────────────────────────────────────

/** 老档案里一条记录的时间：createdAt / at / archivedAt 依次取，取不到就是 null。 */
function legacyTime(raw) {
  for (const key of ['createdAt', 'at', 'created_at', 'archivedAt', 'fullArchivedAt']) {
    if (isIsoTime(raw?.[key])) return new Date(Date.parse(raw[key])).toISOString();
  }
  return null;
}

/**
 * 把 memory-card-full.jsonl 里任意一条历史记录映射成 L1 兼容的读结构。
 *   · 只在内存里做，**不改原对象、不碰原文件**；原记录完整保留在 legacy_raw 里（无损）；
 *   · 来源 / 认知等级一律 legacy_unclassified（不伪造来源）；
 *   · 缺 id 时用「时间 + 正文」生成确定性的 legacy_ ID；
 *   · content_hash 只由正文与老来源字段决定，稳定可复算，真删屏障能精确命中。
 * @param {object|string} rawRecord 一条老记录（对象或 JSONL 行）
 */
export function mapLegacyArchiveRecord(rawRecord) {
  const raw = typeof rawRecord === 'string' ? JSON.parse(rawRecord) : rawRecord;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('mapLegacyArchiveRecord：记录不是对象');
  const legacyRaw = JSON.parse(JSON.stringify(raw));
  const text = recordBodyText(raw);
  const createdAt = legacyTime(raw);
  const traceId = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : `legacy_${sha256Hex(`${createdAt ?? ''}\n${text.normalize('NFC')}`).slice(0, 24)}`;
  const payload = { text };
  const provenance = {
    source_type: LEGACY_UNCLASSIFIED,
    legacy_source: typeof raw.source === 'string' ? raw.source : null,
  };
  // 仅无可信标记时沿用老档案假设。两个命名并存时按更严者，第三方域只在老记录只读映射中保留。
  const domains = [raw.privacy_domain, raw.privacyDomain];
  const domain = ['external_third_party', ...TRACE_PRIVACY_DOMAINS].find((d) => domains.includes(d));
  const mapped = {
    schema_version: TRACE_SCHEMA_VERSION,
    trace_id: traceId,
    created_at: createdAt ?? '1970-01-01T00:00:00.000Z',
    payload,
    provenance,
    epistemic: { claim_level: LEGACY_UNCLASSIFIED },
    privacy_domain: domain ?? 'shared_with_owner',
    legacy: { mapped: true, created_at_known: createdAt !== null, privacy_domain_assumed: !domain },
    legacy_raw: legacyRaw,
  };
  mapped.content_hash = computeTraceHash(mapped);
  return mapped;
}
