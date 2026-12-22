/**
 * EST 事件切分 + 内源事件（记忆 v2.1 Step 4，2026-12-05）
 *
 * ── 为什么 ──────────────────────────────────────────────────────────────────
 * 人记事不是按「每 10 条」记，是按「一件事」记：一段话题从开始到收尾，中间隔了很久、
 * 话题突然换了、有人说了晚安，就是一件事的边界（Event Segmentation Theory，Kurby & Zacks 2008）。
 * 这里用便宜的本地启发式找边界（0 次模型调用，单次判定远低于 2ms）：
 *   · 静默跃迁：相邻两句间隔 > 18 分钟；
 *   · 显式收束：上一句是「晚安 / 先去忙了 / 回头聊」这类收尾；
 *   · 话题 / 意图切换：窗口里已有 ≥2 句，新一句和最近几句的字面重合骤降，且带新话题 / 新提问信号；
 *   · 情绪翻转：最近几句和新一句情绪极性明显反向；
 *   · 长度兜底：一段超过 24 句平滑切开。
 * 没闭合的尾巴先留在 staging（memory/.est-staging.json，运行文件、不是灵魂、不进备份），
 * 等下一批消息补齐；闭合的事件原子地写成一条不可变 L1 原迹 + 一条绑着它的 L2 初版轮廓。
 *
 * ── 防重摄 ──────────────────────────────────────────────────────────────────
 * 不碰 memory-card.js 的 inboxWatermarkAt。这里有自己的水位（lastProcessedAt）和近期证据集合，
 * 并且每次都核对 traces.jsonl 里已经落盘的 evidence_refs——staging 丢了也不会重复记。
 *
 * ── 内源事件 ────────────────────────────────────────────────────────────────
 * 她的记忆不只来自聊天：独处时想明白的事、本子里写下的相信 / 线程、深思之后改的看法，
 * 同样是不可变的 L1（first_hand_internal / internal_experience）。私密的默认 private_self：
 * 对外通道（external）一律被 VisibilityGate 拦住，梗概里也只留指针、不放原文。
 */
import { accountScopeOf } from './qq-account-scope.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { sliceHead, wellFormed } from './safe-text.js';
import { attributionName, computeTextHash, judgmentReference, readTracesWithIntegrityCheck, validTextHash, originalTextRef, dialogueRef } from './memory-trace.js';
import { noteReference } from './soul-notes.mjs';
import { commitDialogue, drainInternal, hasPendingEvents, queueInternal, recoverDialogue } from './memory-event-recovery.js';
export { INTERNAL_PENDING_FILE } from './memory-tape-fields.js';
import { isPurged, blockedByPurge, inboxReadPolicy, attachClippedSources, loadSovereigntyForMemoryDir } from './memory-sovereignty.js';
import { WRITER_LOCK_FILE, acquireMemoryWriterLock } from './memory-consolidate.js';
import { phenomenologyOf } from './memory-phenomenology.js';
import { assertNoCoTKeys, inboxAuthor, inboxPrivate, rawOnlyMessage, inboxReplyFields, inboxSendFields, storedSendFields, sendLabel, validStoredReplies } from './memory-tape-fields.js';
import { planInboxRead } from './memory-inbox.js';

export const EST_STAGING_FILE = '.est-staging.json';
// Step 6：和静默期巩固共用同一把单写者锁（memory/.writer.lock），谁也不会和谁同时写 traces / gists。
export const EST_LOCK_FILE = WRITER_LOCK_FILE;
export const SILENCE_GAP_MS = 18 * 60 * 1000;
export const MAX_EVENT_MESSAGES = 24;
export const TOPIC_JACCARD_FLOOR = 0.08;
const PROCESSED_REFS_KEEP = 4000;

const CLOSURE_RE = /(晚安|先去忙了?|先忙了|回头聊|下次聊|改天聊|明天见|待会聊|一会儿?聊|拜拜|再见|先这样吧?|去睡了|睡了啊?|先睡了|先撤了?|886)\s*[。！!~～…]*$/u;
const NEW_TOPIC_RE = /^(对了|话说|另外|突然想到|说起来|问你个?|你知道|顺便|还有个?事|换个话题)|[?？]\s*$/u;
/**
 * 2026-12-06（Gemini 评审）：延续信号。「对了，你刚才说的……」「我回来了，接着说」是同一件事接着聊，
 * 不该因为中间去洗了个澡（静默 18~54 分钟）或者开头带了「对了」就被切成两件。
 */
export const CONTINUATION_RE = /^(刚才|刚刚|前面|接着|继续|说回|话说回来|对了[，,、\s]*(你|我)?(刚才|刚刚|前面|之前))|(刚才|刚刚|前面|上面)(说|讲|聊|提|问)(的|到)|回来了[，,、\s]*(接着|继续|说回)|(接着|继续)(说|聊|讲)/u;
/** 带延续信号时，静默多久以内仍算同一件事（静默阈值的 3 倍）。 */
export const CONTINUATION_GAP_FACTOR = 3;
const POSITIVE_RE = /(开心|高兴|喜欢|哈哈|嘿嘿|好耶|太好了|幸福|好玩|期待|喜欢你|爱你|谢谢|舒服|笑死)/gu;
const NEGATIVE_RE = /(难过|伤心|生气|烦|讨厌|害怕|哭|委屈|失望|难受|累死|崩溃|焦虑|不开心|郁闷)/gu;
const EMOTION_RE = new RegExp(`${POSITIVE_RE.source}|${NEGATIVE_RE.source}|(想你|心疼|感动|紧张|吓|担心)`, 'gu');
const SENSORY_RE = /(红|蓝|绿|黄|白|黑|紫|灰|粉|光|影子|味道|香|甜|苦|声音|雨|风|雪|阳光|月亮|星|云|海|冷|热|暖|凉|软|硬|掉漆|旧|湿|窗|灯|花|猫|狗|叶子)/gu;
const TASK_RE = /(帮我|怎么办|报错|代码|作业|工作|任务|配置|安装|下载|bug|程序|文件|命令)/iu;

function sha(text, n = 20) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, n);
}

function timeOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const t = Date.parse(String(value ?? ''));
  return Number.isFinite(t) ? t : NaN;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${sliceHead(s, Math.max(0, max - 1))}…` : s;
}

function bigrams(text) {
  const s = String(text ?? '').toLowerCase();
  const out = new Set();
  for (const w of s.match(/[a-z0-9]{2,}/g) ?? []) out.add(w);
  const cn = s.replace(/[^\u4e00-\u9fa5]/g, '');
  for (let i = 0; i < cn.length - 1; i += 1) out.add(cn.slice(i, i + 2));
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function count(re, text) {
  return (String(text ?? '').match(re) || []).length;
}

function polarity(text) {
  return count(POSITIVE_RE, text) - count(NEGATIVE_RE, text);
}

// 旧式无账号记录的 ref 没有会话字段。仅在本轮比对旧证据，不落盘第二个编号。
const legacyRef = Symbol('legacyRef');

function authorFields(item, staged = false) {
  // 新暂存保留冲突。旧暂存只有两个布尔，不能再从早先补的“某人”推断昵称。
  const attribution = staged && item.attribution === 'conflict' && item.isSelf === null
    ? 'conflict' : inboxAuthor(item);
  const isOwner = attribution === 'owner';
  const isSelf = attribution === 'self' ? true : isOwner ? false : null;
  const name = staged ? item.speaker : item.sender;
  let speaker;
  if (isSelf) speaker = '我';
  else if (isOwner) speaker = attributionName(name) || (String(name ?? '').trim() ? '对方' : '他');
  else if (attribution === 'conflict') speaker = '署名冲突';
  else {
    const hasName = staged ? item.attribution === 'unknown' : Boolean(String(item.senderId ?? '').trim());
    speaker = (hasName && attributionName(name)) || '未署名';
  }
  return { attribution, isSelf, isOwner, speaker };
}

/** 一条消息（inbox 行或对象）归一化；没有正文 / 时间的返回 null。 */
export function normalizeMessage(raw) {
  let item = raw;
  if (typeof raw === 'string') {
    try { item = JSON.parse(raw); } catch { return null; }
  }
  if (!item || typeof item !== 'object') return null;
  if (rawOnlyMessage(item)) return null;
  const text = wellFormed(item.text).trim();
  const at = timeOf(item.at ?? item.createdAt);
  if (!text || !Number.isFinite(at)) return null;
  if (text.startsWith('/') || /^(?:\[(?:图片|表情|转发消息|拍一拍|语音|动画表情|商城表情|视频|文件)(?:[^\]\n]{0,40})?\]\s*)+$/u.test(text)) return null;
  const isSelf = item.isSelf === true;
  // 去重引用沿用原始自发标记，不能随显示方式改变。
  const conversationKey = String(item.conversationKey ?? (item.private === true ? 'private' : 'unknown'));
  const qqScope = accountScopeOf(item);
  const body = `${at}|${item.senderId ?? ''}|${isSelf ? 1 : 0}|${text}`;
  const ref = dialogueRef(qqScope, conversationKey, item.messageId, body, item.original_text_hash);
  const normalized = {
    ref,
    at,
    text: sliceHead(text, 600),
    ...(text.length > 600 && { text_hash: computeTextHash(text) }),
    ...originalTextRef(item),
    ...authorFields(item),
    ...inboxSendFields(item),
    conversationKey,
    ...(qqScope && { qqScope }),
    private: inboxPrivate(item),
  };
  if (item.messageId != null && String(item.messageId).trim()) normalized.messageId = String(item.messageId).trim();
  Object.assign(normalized, inboxReplyFields(item));
  if (typeof item.wakeReason === 'string' && item.wakeReason.trim()) normalized.wakeReason = sliceHead(item.wakeReason.trim(), 80);
  if (!qqScope) Object.defineProperty(normalized, legacyRef, {
    value: JSON.stringify([conversationKey, 'msg:' + sha(body)]),
  });
  return normalized;
}

/**
 * 事件边界判定（纯本地同步规则）。
 * @param {object[]} currentBuffer 当前还没闭合的这一段（归一化后的消息）
 * @param {object} nextItem 下一条
 * @returns {{split:boolean, reason:string}}
 */
export function shouldSplitEvent(currentBuffer, nextItem, {
  silenceMs = SILENCE_GAP_MS, maxMessages = MAX_EVENT_MESSAGES, topicFloor = TOPIC_JACCARD_FLOOR,
} = {}) {
  const buffer = Array.isArray(currentBuffer) ? currentBuffer : [];
  if (!buffer.length || !nextItem) return { split: false, reason: '' };
  const last = buffer[buffer.length - 1];
  const continues = CONTINUATION_RE.test(String(nextItem.text ?? '').trim());
  if (Number.isFinite(nextItem.at) && Number.isFinite(last.at) && nextItem.at - last.at > silenceMs) {
    if (!(continues && nextItem.at - last.at <= silenceMs * CONTINUATION_GAP_FACTOR)) return { split: true, reason: 'silence' };
  }
  if (CLOSURE_RE.test(String(last.text ?? ''))) return { split: true, reason: 'closure' };
  if (buffer.length >= maxMessages) return { split: true, reason: 'length' };
  const recent = buffer.slice(-3);
  if (buffer.length >= 2 && !continues) {
    const recentGrams = new Set(recent.flatMap((m) => [...bigrams(m.text)]));
    const overlap = jaccard(recentGrams, bigrams(nextItem.text));
    if (overlap < topicFloor && NEW_TOPIC_RE.test(String(nextItem.text ?? ''))) return { split: true, reason: 'topic' };
  }
  const before = recent.reduce((sum, m) => sum + polarity(m.text), 0);
  const after = polarity(nextItem.text);
  if (buffer.length >= 2 && ((before >= 2 && after <= -2) || (before <= -2 && after >= 2))) return { split: true, reason: 'emotion' };
  return { split: false, reason: '' };
}

/** 综合显著性（0~1）：独特性 + 情绪词 + 互动密度。 */
export function eventSalience(messages) {
  const text = messages.map((m) => m.text).join('\n');
  const all = [];
  for (const m of messages) all.push(...bigrams(m.text));
  const uniqueness = all.length ? new Set(all).size / all.length : 0;
  const emotion = Math.min(1, count(EMOTION_RE, text) / 3);
  let turns = 0;
  for (let i = 1; i < messages.length; i += 1) {
    const a = messages[i - 1].isSelf, b = messages[i].isSelf;
    if (typeof a === 'boolean' && typeof b === 'boolean' && a !== b) turns += 1;
  }
  const density = Math.min(1, (turns + 1) / 8);
  return Math.round((0.4 * uniqueness + 0.3 * emotion + 0.3 * density) * 1000) / 1000;
}

/**
 * 微光快照：带具体生活画面 / 感官细节、又不是在办事的片段，按极低配比留个标记
 * （内容哈希决定，约 3%），或者感官细节很密且独特性很高时直接标上。
 */
export function isSerendipitySnapshot(messages, contentKey) {
  const text = messages.map((m) => m.text).join('\n');
  if (TASK_RE.test(text)) return false;
  const sensory = count(SENSORY_RE, text);
  if (!sensory) return false;
  const all = [];
  for (const m of messages) all.push(...bigrams(m.text));
  const uniqueness = all.length ? new Set(all).size / all.length : 0;
  if (sensory >= 2 && uniqueness >= 0.85 && text.length >= 12) return true;
  return parseInt(sha(contentKey, 8), 16) % 100 < 3;
}

function summarize(messages) {
  if (messages.some(m => m.is_self === null || (!m.attribution && m.is_self === false && m.speaker === '某人'))) {
    if (messages.length === 1) return `说话人待核：「${clip(messages[0].text, 40)}」`;
    return `记录了 ${messages.length} 句（有署名待核）：从「${clip(messages[0].text, 18)}」到「${clip(messages.at(-1).text, 18)}」`;
  }
  if (messages.some(m => Object.hasOwn(m, 'qq_send'))) {
    const sample = m => `${m.speaker}「${clip(m.text, messages.length === 1 ? 40 : 18)}」`;
    if (messages.length === 1) return sample(messages[0]);
    return `共 ${messages.length} 句，首句为${sample(messages[0])}，末句为${sample(messages.at(-1))}`;
  }
  const speakers = [...new Set(messages.map((m) => m.speaker))];
  if (messages.length === 1) return `${speakers[0]}说：「${clip(messages[0].text, 40)}」`;
  return `${speakers.join('和')}聊了 ${messages.length} 句：从「${clip(messages[0].text, 18)}」到「${clip(messages[messages.length - 1].text, 18)}」`;
}

// ── 文件：原子写 + 轻锁 ─────────────────────────────────────────────────────

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function readStaging(file) {
  try {
    const data = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(fs.readFileSync(file)));
    if (!data || data.version !== 1 || !data.open || typeof data.open !== 'object' || Array.isArray(data.open)
      || !Object.values(data.open).every(list => Array.isArray(list) && list.every(m => m && m.ref && m.text && validStoredReplies(m)
         && (m.text_hash === undefined || validTextHash(m.text_hash))
         && (m.original_text_hash === undefined || validTextHash(m.original_text_hash))))
      || !Number.isFinite(Number(data.lastProcessedAt))) throw new Error();
    return data;
  } catch { throw new Error('事件暂存文件未能完整读取，已保留原件，请检查后重试'); }
}

/** 同一个记忆目录同一时间只允许一个写者（staging / traces / gists）。拿不到锁返回 null。 */
function acquireLock(dir) {
  return acquireMemoryWriterLock(dir, { owner: 'est' });
}

/** 内源事件等不起 EST 那样「下次再来」：先等一小会儿（写锁通常几百毫秒就放）。 */
function acquireLockWaiting(dir, waitMs) {
  const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const release = acquireMemoryWriterLock(dir, { owner: 'internal' });
    if (release || Date.now() >= deadline) return release;
    Atomics.wait(pause, 0, 0, 80);
  }
}

function resolveMemoryDir({ memoryDir = '', characterDir = '' } = {}) {
  if (memoryDir) return String(memoryDir);
  if (characterDir) return path.join(String(characterDir), 'memory');
  throw new Error('memory-est：缺 memoryDir / characterDir');
}

// 平台消息可能重投到另一个批次。旧原迹即使使用旧版 ref，也能按账号、会话和编号识别。
function messageIdentity(row) {
  const id = String(row.messageId ?? '').trim();
  return id && row.conversationKey ? JSON.stringify([accountScopeOf(row), row.conversationKey, id]) : '';
}
function rememberEvidence(refs, row) {
  if (row.ref) {
    refs.add(row.ref);
    if (!accountScopeOf(row)) refs.add(JSON.stringify([row.conversationKey, row.ref]));
  }
  const id = messageIdentity(row);
  if (id) refs.add(id);
}
function committedEvidence(tracesPath) {
  const refs = new Set();
  for (const record of readTracesWithIntegrityCheck(tracesPath).records) {
    for (const ref of Array.isArray(record.evidence_refs) ? record.evidence_refs : []) {
      refs.add(ref);
      if (!accountScopeOf(record)) refs.add(JSON.stringify([record.payload?.conversation_key, ref]));
    }
    for (const turn of Array.isArray(record.payload?.turns) ? record.payload.turns : []) {
      if (turn?.message_id) rememberEvidence(refs, {
        messageId: turn.message_id, conversationKey: record.payload.conversation_key, qqScope: accountScopeOf(record),
      });
    }
  }
  return refs;
}

// 即使混在同一段里，一句未核实也不能随第一句进入可供整理的主人材料。
export function dialogueScope(messages) {
  const direct = messages.length > 0 && messages.every(m => m.private === true);
  const shared = direct && messages.every(m => ['self', 'owner'].includes(inboxAuthor(m)));
  return { domain: shared ? 'shared_with_owner' : 'shared_external',
    privateDialogue: direct && !shared && /^private:[^\s]+$/.test(messages[0].conversationKey) };
}

function commitEvent(dir, messages, now) {
  const { domain, privateDialogue } = dialogueScope(messages);
  const first = messages[0];
  const last = messages[messages.length - 1];
  const conv = first.conversationKey;
  const day = iso(first.at).slice(0, 10);
  const evidence = messages.map((m) => m.ref);
  const contentKey = evidence.join('|');
  const salience = eventSalience(messages);
  // 暂存可能跨进程。逐句重核，派生正文和梗概都用同一份记录。
  const turns = messages.map((m) => {
    const eligible = m.isSelf === true && m.attribution === 'self' && m.private === true && /^private:[1-9]\d*$/.test(conv);
    const sent = storedSendFields(m, eligible, m.messageId);
    return {
      at: iso(m.at),
      speaker: (m.isSelf && sendLabel(sent.qq_send)) || m.speaker,
      ...sent,
      is_self: m.isSelf,
      attribution: m.attribution,
      text: m.text,
      ref: m.ref,
      ...(validTextHash(m.text_hash) && { text_hash: m.text_hash }),
      ...originalTextRef(m),
      ...(m.messageId ? { message_id: m.messageId } : {}),
      ...(m.replyToMessageId ? { reply_to_message_id: m.replyToMessageId } : {}),
      ...(m.replyToMessageIds ? { reply_to_message_ids: m.replyToMessageIds.slice() } : {}),
      ...(m.replyIncomplete && { reply_incomplete: true }),
      ...(m.wakeReason ? { wake_reason: m.wakeReason } : {}),
    };
  });
  const wakeReasons = [...new Set(messages.map((m) => m.wakeReason).filter(Boolean))];
  const payload = {
    text: turns.map((m) => `${m.speaker}：${m.text}`).join('\n'),
    conversation_key: conv,
    ...(privateDialogue && { private_dialogue: true }),
    ...(accountScopeOf(first) && { qq_scope: accountScopeOf(first) }),
    message_count: messages.length,
    speakers: [...new Set(turns.map((m) => m.speaker))],
    turns,
  };
  const provenance = {
    source_type: 'first_hand_dialogue',
    channel: conv,
    ...(wakeReasons.length ? { wake_reasons: wakeReasons } : {}),
  };
  assertNoCoTKeys(payload, 'trace.payload');
  assertNoCoTKeys(provenance, 'trace.provenance');
  return commitDialogue(dir, {
    trace_id: `tr_ev_${sha(contentKey, 16)}`,
    created_at: iso(now),
    payload,
    provenance,
    epistemic: { claim_level: 'observed_utterance' },
    privacy_domain: domain,
    event_span: { start_at: iso(first.at), end_at: iso(last.at), granularity: 'fine', parent_episode_id: `ep_${sha(`${conv}|${day}`, 12)}` },
    evidence_refs: evidence,
    salience,
    serendipity_snapshot: isSerendipitySnapshot(messages, contentKey),
    // 收尾（2026-12-05）：现象学维度——鲜活度与情绪标签（显著性仍用上面的 salience）
    phenomenology: phenomenologyOf(messages.map((m) => m.text).join('\n')),
  }, dialogueOutline);
}
function dialogueOutline(trace) {
  return { perspective: 'first_person_immersed', summary: summarize(trace.payload.turns) };
}

/**
 * 把一批消息切成事件写进 L1 / L2。可以反复喂同一批（幂等）。
 * @param {{memoryDir?:string, characterDir?:string, messages:Array, now?:number, stagingPath?:string,
 *          flushAll?:boolean, initialWatermark?:number, options?:object}} input
 *   initialWatermark：staging 还不存在时从哪个时刻开始（维护管线传热卡摄取前的水位，避免把整个 inbox 历史倒灌进来）。
 * @returns {{committed:Array<{trace:object, gist:object}>, staged:number, skipped:number, locked:boolean}}
 */
export function ingestMessagesToTraces({
  memoryDir = '', characterDir = '', messages = [], now = Date.now(), stagingPath = '',
  flushAll = false, initialWatermark = 0, options = {}, journal = null, recovery = null,
} = {}) {
  const dir = resolveMemoryDir({ memoryDir, characterDir });
  const staging = stagingPath || path.join(dir, EST_STAGING_FILE);
  const lines = Array.isArray(messages) ? messages : [];
  if (!journal && !lines.length && !fs.existsSync(staging) && !hasPendingEvents(dir)) return { committed: [], staged: 0, skipped: 0, locked: false };

  const release = acquireLock(dir);
  if (!release) return { committed: [], staged: 0, skipped: lines.length, locked: true };
  try {
    const internal = drainInternal(dir, internalInput, internalOutline).stats;
    const repaired = recoverDialogue(dir, dialogueOutline);
    const hasStaging = fs.existsSync(staging);
    const state = hasStaging ? readStaging(staging) : {
      version: 1, lastProcessedAt: Number(initialWatermark) || 0, processedRefs: [], open: {},
    };
    const batch = planInboxRead(lines, {
      journal, checkpoint: state.inboxCursor, recovery: hasStaging ? null : recovery,
      watermark: Number(state.lastProcessedAt) || 0,
    });
    const normalized = [];
    for (const { value, appended } of batch.entries) {
      const item = normalizeMessage(value);
      if (item) normalized.push({ item, appended });
    }
    if (!normalized.length && !hasStaging && !journal) return { committed: [], staged: 0, skipped: 0, locked: false, internal, repaired };
    state.open = Object.assign(Object.create(null), state.open);
    const seen = new Set(Array.isArray(state.processedRefs) ? state.processedRefs : []);
    for (const list of Object.values(state.open)) for (const m of list) rememberEvidence(seen, m);
    const evidence = committedEvidence(path.join(dir, 'traces.jsonl'));
    const watermark = batch.watermark;
    // 她真删过的那句话如果还躺在 inbox / staging 里，不许借事件原迹复活
    const sovereignty = loadSovereigntyForMemoryDir(dir);
    if (sovereignty.warnings?.length) throw Error('原迹权限未能核对');
    if (sovereignty.purgedHashes.size) attachClippedSources(dir, sovereignty, Object.values(state.open).flat());
    const limits = inboxReadPolicy(sovereignty, journal ? [] : lines);
    const excluded = m => limits.blocks(m) || isPurged(m, sovereignty);
    for (const conv of Object.keys(state.open)) {
      // 原迹成功而梗概或暂存失败时，上次的未闭合片段可能已经被封存。
      state.open[conv] = state.open[conv].filter(m => !rawOnlyMessage(m) && !excluded(m) && !evidence.has(m.ref)
        && !evidence.has(messageIdentity(m))).map(m => ({ ...m, ...authorFields(m, true) }));
    }

    let skipped = batch.skipped;
    const fresh = [];
    for (const { item: m, appended } of normalized) {
      const id = messageIdentity(m);
      const tooOld = !appended && (m.at < watermark || (!hasStaging && m.at <= watermark));
      const covered = key => key && (seen.has(key) || evidence.has(key));
      if (covered(m.ref) || covered(id) || covered(m[legacyRef]) || tooOld || excluded(m)) {
        skipped++;
        continue;
      }
      rememberEvidence(seen, m);
      fresh.push(m);
    }

    const committed = [];
    const close = buffer => {
      const pair = commitEvent(dir, buffer, now);
      if (pair) committed.push(pair);
    };
    const byConv = new Map();
    for (const m of fresh) {
      const group = m.qqScope ? JSON.stringify([m.qqScope, m.conversationKey]) : m.conversationKey;
      if (!byConv.has(group)) byConv.set(group, []);
      byConv.get(group).push(m);
    }
    const convs = new Set([...Object.keys(state.open), ...byConv.keys()]);
    let maxAt = Math.max(watermark, Number(state.lastProcessedAt) || 0);
    for (const conv of convs) {
      // 未封存的一段可以吸收晚到的气泡，按原时间重新切分。已写出的事件不回改。
      const ordered = [...(state.open[conv] ?? []), ...(byConv.get(conv) ?? [])].sort((a, b) => a.at - b.at);
      let buffer = [];
      for (const m of ordered) {
        if ((buffer.length && limits.separates(m, buffer[buffer.length - 1].at, m.at))
          || shouldSplitEvent(buffer, m, options).split) {
          close(buffer);
          buffer = [];
        }
        buffer.push(m);
        if (m.at > maxAt) maxAt = m.at;
      }
      const last = buffer[buffer.length - 1];
      const closed = last && (flushAll || now - last.at >= (options.silenceMs ?? SILENCE_GAP_MS) || CLOSURE_RE.test(last.text));
      if (closed) {
        close(buffer);
        delete state.open[conv];
      } else if (buffer.length) {
        state.open[conv] = buffer;
      } else {
        delete state.open[conv];
      }
    }

    state.lastProcessedAt = maxAt;
    if (journal || lines.length) state.inboxCursor = batch.next;
    const refs = [...(Array.isArray(state.processedRefs) ? state.processedRefs : []), ...fresh.map((m) => m.ref)];
    state.processedRefs = refs.slice(-PROCESSED_REFS_KEEP);
    state.updatedAt = iso(now);
    writeJsonAtomic(staging, state);
    const staged = Object.values(state.open).reduce((sum, list) => sum + list.length, 0);
    return { committed, staged, skipped, locked: false, internal, repaired };
  } finally {
    release();
  }
}

// ── 内源事件 ────────────────────────────────────────────────────────────────

const INTERNAL_PRIVACY = Object.freeze(['private_self', 'shared_with_owner']);

/**
 * 写一条内源原迹（她自己想的、记在本子里的、深思之后的）。
 * @param {string} dirOrCharacter 记忆目录（…/memory）或角色目录
 * @param {{text:string, privacy_domain?:'private_self'|'shared_with_owner', kind?:string, withGist?:boolean, now?:number}} input
 * @returns {{trace:object|null, gist:object|null, queued?:boolean}} 写锁等不到时 queued:true（排进队列，下一个写者补写）
 */
export function recordInternalTrace(dirOrCharacter, { text = '', privacy_domain = 'private_self', kind = 'reflection', withGist = true, wakeReason = '', parentId = '', judgmentSource = null, noteSource = null, now = Date.now(), lockWaitMs = 1500 } = {}) {
  const base = String(dirOrCharacter ?? '');
  const dir = path.basename(base) === 'memory' ? base : path.join(base, 'memory');
  const body = wellFormed(text).trim();
  if (!body) throw new Error('recordInternalTrace：内容是空的');
  if (!INTERNAL_PRIVACY.includes(privacy_domain)) throw new Error(`recordInternalTrace：privacy_domain 只能是 ${INTERNAL_PRIVACY.join(' / ')}`);
  const wake_reason = typeof wakeReason === 'string' && wakeReason.trim() ? sliceHead(wakeReason.trim(), 80) : '';
  const parent_id = typeof parentId === 'string' && parentId.trim() ? sliceHead(parentId.trim(), 120) : '';
  const item = {
    text: sliceHead(body, 2000), ...(body.length > 2000 && { text_hash: computeTextHash(body) }),
    privacy_domain, kind: String(kind || 'reflection'), withGist: withGist !== false,
    ...(wake_reason ? { wakeReason: wake_reason } : {}),
    ...(parent_id ? { parentId: parent_id } : {}),
    ...(judgmentSource ? { judgmentSource } : {}),
    ...(noteSource && { noteSource }),
    at: iso(now),
  };
  const release = acquireLockWaiting(dir, lockWaitMs);
  try {
    const state = loadSovereigntyForMemoryDir(dir);
    if (blockedByPurge(item, state) || blockedByPurge(internalInput(item), state)) return { trace: null, gist: null, purged: true };
    if (process.permission) {
      queueInternal(dir, item);
      return { trace: null, gist: null, queued: true, syncPending: true };
    }
    if (release) drainInternal(dir, internalInput, internalOutline);
    const receipt = queueInternal(dir, item);
    if (release) {
      const { stats, result } = drainInternal(dir, internalInput, internalOutline, receipt);
      if (result && !stats.failed) return result;
    }
    return { trace: null, gist: null, queued: true };
  } finally { release?.(); }
}

function internalInput(item) {
  const { text, kind, at, privacy_domain, wakeReason, parentId, judgmentSource, noteSource } = item;
  const body = wellFormed(text).trim();
  const fullHash = body.length > 2000 ? computeTextHash(body) : item.text_hash;
  const payload = { text: sliceHead(body, 2000), kind: String(kind || 'reflection'),
    ...(validTextHash(fullHash) && { text_hash: fullHash }) };
  const provenance = {
    source_type: 'first_hand_internal',
    channel: String(kind || 'reflection'),
    ...(wakeReason ? { wake_reason: sliceHead(String(wakeReason).trim(), 80) } : {}),
    ...(parentId ? { parent_id: sliceHead(String(parentId).trim(), 120) } : {}),
    ...(judgmentSource ? { judgment_source: judgmentSource } : {}),
    ...(noteSource && { note_source: noteSource }),
  };
  assertNoCoTKeys(payload, 'trace.payload');
  assertNoCoTKeys(provenance, 'trace.provenance');
  return { created_at: iso(Date.parse(at)), payload, provenance,
    epistemic: { claim_level: 'internal_experience' }, privacy_domain, phenomenology: phenomenologyOf(body) };
}

function internalOutline(trace) {
  // 私密的只留指针，首次写入和从中断恢复都不得把原文放进梗概。
  return { perspective: 'third_person_reflective',
    summary: trace.privacy_domain === 'shared_with_owner' ? `我想到的：${clip(trace.payload.text, 40)}` : '（一段只属于我自己的内省）' };
}

/** 她在本子里写下 / 改了一条「相信」或「线程」之后，顺手留一条内源原迹（私密）。失败不影响本子本身。 */
export function traceSoulNote(memoryDir, { section, action, entry } = {}) {
  if (!['beliefs', 'threads'].includes(section) || !['add', 'update', 'close'].includes(action) || !entry?.text) return null;
  const label = section === 'beliefs' ? '相信' : '线程';
  const state = { tentative: '·待核，暂不采信', retired: '·已放下', done: '·已结', paused: '·已暂停' }[entry.status]
    ?? (action === 'update' ? (section === 'beliefs' && entry.status === 'active' ? '·此版采信' : '·改') : '');
  const details = [
    entry.id && Number.isSafeInteger(entry.version) && '本子 ' + entry.id + ' 第 ' + entry.version + ' 版',
    entry.why && !entry.why_origin && (entry.version ? '条目理由：' : '因为：') + entry.why,
    entry.reconsider_if && !entry.reconsider_if_origin && '重新考虑的条件：' + entry.reconsider_if,
    entry.change_reason && '这次变动的原因：' + entry.change_reason,
    section === 'threads' && entry.status !== 'done' && entry.next && '下一步：' + entry.next,
  ].filter(Boolean);
  return recordInternalTrace(memoryDir, {
    text: ['[' + label + state + '] ' + entry.text, ...details].join(' —— '),
    privacy_domain: 'private_self',
    kind: 'soul_note.' + section,
    ...(entry.id && { parentId: entry.id, noteSource: noteReference(entry) }),
  });
}

/** memory_judge 里标了 deep_reflection 的那几次判断：各留一条内源原迹（私密）。 */
export function traceDeepReflections(memoryDir, entries = [], card = null) {
  const records = new Map();
  for (const r of Array.isArray(card?.records) ? card.records : []) {
    if (typeof r?.id !== 'string' || !r.id.trim()) continue;
    records.set(r.id, records.has(r.id) ? null : r);
  }
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry?.trigger_type !== 'deep_reflection') continue;
    const record = records.get(String(entry.id));
    const about = record ? `「${clip(record.text ?? record.title ?? entry.id, 30)}」` : entry.id;
    const score = entry.importance === null || entry.importance === undefined ? '' : `（${entry.importance} 分）`;
    out.push(recordInternalTrace(memoryDir, {
      text: `对${about}想了很久${score}：${entry.why || '没写理由'}${entry.mismatch_note ? ` —— 和以前不一样的地方：${entry.mismatch_note}` : ''}`,
      privacy_domain: 'private_self',
      kind: 'memory_judge.deep_reflection',
      // 复制过摘录的私密原迹仍依赖原件。排队和补写都保留同一来源，不再靠猜测正文来关联。
      judgmentSource: judgmentReference(entry.id, record),
    }));
  }
  return out;
}
