/**
 * 「她来认领记忆」—— 记忆的重要性归她，不归插件的打分公式。
 *
 * ── 为什么（2026-11-19，主人指出）────────────────────────────────────────────
 * 旧实现里 `scoreMemory()` 用一套固定公式给每条记忆打分（主人 +42、直接说 +8、情绪 +N…），
 * 排序、清晰度、淘汰全看这个分数。也就是说「什么重要、什么不重要」是插件替她判断的。
 * 主人认为不合理：重要性是认知的一部分，应该由她认领。
 *
 * ── 现在的分工 ──────────────────────────────────────────────────────────────
 *   · 插件：只负责机械地把话记下来（去重、归档、容量、时间），并保存她写下的判断；
 *   · 她：用 `memory_judge` 工具给记忆写 herImportance / herNote / herKeep；
 *   · 引擎：排序/清晰度/淘汰优先看她的判断；她还没判断的记录按「时间」处理，
 *          插件的 autoImportance 只作为排序兜底提示，不再决定一条记忆的命运。
 *
 * 判断日志是 append-only 的 `memory/她的判断.jsonl`（一行一条，后写的覆盖先写的）。
 * 插件每 10 分钟维护时把日志合并进记忆卡；桥接在独处唤醒时读日志 + 卡，把「还没认领的」
 * 递给她（见 bridge 的 herMemoryPendingBlock）。
 */
import crypto from 'node:crypto';
import { cardSourceKey as reviewSourceKey } from './autobiography/source.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { appendMemoryLines, isCollectedMemory, qqReplyOrderUnknown, readMemoryLines, validTextHash } from './memory-trace.js';
import { sourceVersion } from './memory-source-cache.js';
import { clipText as short, isWellFormed, sliceHead } from './safe-text.js';
import { cardSendLabel } from './memory-tape-fields.js';
import { memoryOrigin } from './purpose-engine.js';
import { DEFAULT_VISIBILITY_CONTEXT, attachSovereignty, cardSovereignty, createVisibilityGate, isRecordProtectedFromEviction, loadSovereigntyForMemoryDir, sameArchiveTurn } from './memory-sovereignty.js';

export const JUDGMENT_FILE_NAME = '她的判断.jsonl';
export const PROMPT_MAP = 'memory-card-prompt-qq-groups.json';

// 只有空日志或缺件时才需要核对旧索引的标记。没有这份历史的旧卡仍可单独使用。
export function hadJudgmentJournal(dir) {
  if (fs.statSync(judgmentPaths(dir).file, { throwIfNoEntry: false })?.size) return true;
  try {
    const bytes = fs.readFileSync(path.join(dir, PROMPT_MAP));
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))?.render?.hadJournal === true;
  } catch { return false; }
}

// 同号换过来源号会改变别名的唯一性。判断写入时有原件摘要的，还要识别
// 没换号、没改卡片时间却改过正文或附文的情况。缓存中只保留比较凭据。
export function judgmentReviewKey(records, hadJournal, sources) {
  return crypto.createHash('sha256').update(JSON.stringify([2, hadJournal, records.map(row =>
    [row?.id, row?.sourceId, sources?.has(row?.id) ? reviewSourceKey(row) : null])])).digest('hex');
}

/**
 * 看法年轮（记忆 v2.1 Step 3，2026-12-05）：每次判断可以说清「为什么这次想法变了」。
 *   initial_impression   第一次印象（没有前序时的默认）
 *   mismatch_reappraisal 发现和之前的理解对不上，重新看（有前序时的默认）
 *   deep_reflection      自己想了很久之后的结论
 *   routine_note         顺手补一句，不算改口
 */
// 2026-12-06：adopted_gist_draft = 她把一份系统整理草案采纳为正式梗概（这件事本身也是她的一次判断）
export const TRIGGER_TYPES = Object.freeze(['initial_impression', 'mismatch_reappraisal', 'deep_reflection', 'routine_note', 'adopted_gist_draft']);
/** 「她很看重的记忆」的分数线，以及算「大幅改口」的分差。只用来提醒，不拦。 */
export const CORE_MEMORY_SCORE = 75;
export const BIG_CHANGE_DELTA = 30;
const PLACEHOLDER = /^(占位|无效\s*ID|重复\s*ID|已在上一批认过)/;
const SAFE_ID_RE = /^[A-Za-z0-9_:.\-]{1,120}$/;

/** 判断日志的位置（和记忆卡同目录：<角色>/memory/）。 */
export function judgmentPaths(memoryDir) {
  const dir = String(memoryDir ?? '').trim();
  return { dir, file: path.join(dir, JUDGMENT_FILE_NAME) };
}

// 冲突的看法属于两份原迹。保留双方的内容校验值和转述正文校验值，避免把转述再抄一份。
// 亲历编号由 id、target_trace_id 共同给出。坏凭据不能降级为一份无条件可读的普通看法。
function conflictSource(ref, row) {
  if (!ref || row.trigger_type !== 'mismatch_reappraisal' || !row.why || row.id !== row.target_trace_id
    || !row.view_id || !SAFE_ID_RE.test(row.id) || typeof ref.conflict_id !== 'string'
    || !SAFE_ID_RE.test(ref.conflict_id) || typeof ref.incoming_trace_id !== 'string'
    || !SAFE_ID_RE.test(ref.incoming_trace_id) || row.id === ref.incoming_trace_id
    || ![ref.existing_hash, ref.incoming_hash, ref.incoming_text_hash].every(validTextHash)) return null;
  const { conflict_id, incoming_trace_id, existing_hash, incoming_hash, incoming_text_hash } = ref;
  return { conflict_id, incoming_trace_id, existing_hash, incoming_hash, incoming_text_hash };
}

// v2.1 早期的工具未写转述编号。只用同一亲历、同次裁决、同一理由查找候选，
// 不认近似文字。多个候选不得挑一条私自署名，真删要考虑每个可能的来源。
export function legacyViewMatches(j, conflicts) {
  if (j?.conflict_source || j?.trigger_type !== 'mismatch_reappraisal' || j.id !== j.target_trace_id
    || !j.at || !j.mismatch_note) return [];
  return conflicts.filter(c => c.existing_trace_id === j.id && c.status === 'resolved_updated_view'
    && !c.resolution?.view_id && c.resolution?.at === j.at && c.resolution?.origin === 'her'
    && c.resolution?.decision === 'updated_view'
    && j.mismatch_note === (c.resolution.note?.trim() || ('听来的说法：' + String(c.incoming_claim ?? '').slice(0, 60)).trim()));
}

export function hasConflictMark(j) {
  return Boolean(j?.conflict_source) || (j?.trigger_type === 'mismatch_reappraisal'
    && j.id === j.target_trace_id && String(j.mismatch_note ?? '').startsWith('听来的说法：'));
}

// 真删转述不应连同不相关的前后两次亲历判断一起删。留一个没有字句、分数、日期、
// 冲突编号或转述指针的空版本，供下一版核对前驱。它不是一次判断，亦不回退到旧决定。
function removedLink(row) {
  if (row?.removed_conflict !== true || ![row.id, row.view_id].every(k => typeof k === 'string' && SAFE_ID_RE.test(k))
    || (Object.hasOwn(row, 'prev_view_id') && (typeof row.prev_view_id !== 'string' || !SAFE_ID_RE.test(row.prev_view_id)))
    || Object.keys(row).some(k => !['id', 'view_id', 'prev_view_id', 'removed_conflict'].includes(k))) return null;
  return row;
}

/** 把一条原始判断归一化；无效返回 null。importance 允许 0（她认为不重要也是判断）。 */
export function normalizeJudgment(raw) {
  if (!raw || typeof raw !== 'object' || Object.hasOwn(raw, 'removed_conflict') || !['string', 'number'].includes(typeof raw.id)
    || (raw.keep != null && typeof raw.keep !== 'boolean')) return null;
  const id = String(raw.id ?? '').trim();
  if (!id) return null;
  let importance = null;
  if (raw.importance !== null && raw.importance !== undefined && raw.importance !== '') {
    if (!['string', 'number'].includes(typeof raw.importance)) return null;
    const n = Number(raw.importance);
    if (!Number.isFinite(n)) return null;
    importance = Math.max(0, Math.min(100, Math.round(n)));
  }
  if ((raw.why != null && typeof raw.why !== 'string')
    || (raw.tags != null && (!Array.isArray(raw.tags) || raw.tags.some((t) => !['string', 'number'].includes(typeof t))))) return null;
  const why = sliceHead(String(raw.why ?? '').trim(), 120);
  // 2026-11-30：维护合并那批会塞进「占位。」「无效 ID。」「重复 ID…」这种伪判断（importance 0），
  // 它会盖掉真实判断，还会被当成她认过 0 分。这类条目在写入和读取两侧都丢掉。
  if (PLACEHOLDER.test(why)) return null;
  const keep = raw.keep === true;
  if (importance === null && typeof raw.keep !== 'boolean' && !why) return null;
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 6)
    : [];
  const out = {
    id,
    importance,
    why,
    keep,
    tags,
    at: raw.at == null ? new Date().toISOString() : typeof raw.at === 'string' ? raw.at : '',
  };
  // 标时可来自补录。写入方的本机时钟另存，不按标时或文件日期补旧行。
  if (Object.hasOwn(raw, 'recorded_at')) out.recorded_at = typeof raw.recorded_at === 'string' ? raw.recorded_at : '';
  // 年轮字段（Step 3）：都是可选的；老行没有它们，归一化结果和以前一模一样。
  for (const key of ['view_id', 'target_trace_id', 'prev_view_id']) {
    if (typeof raw[key] === 'string' && SAFE_ID_RE.test(raw[key].trim())) out[key] = raw[key].trim();
  }
  if (TRIGGER_TYPES.includes(raw.trigger_type)) out.trigger_type = raw.trigger_type;
  const mismatch = sliceHead(String(raw.mismatch_note ?? '').trim(), 160);
  if (mismatch) out.mismatch_note = mismatch;
  if (Object.hasOwn(raw, 'reviewed_source')) {
    if (!validTextHash(raw.reviewed_source) || !out.view_id || out.target_trace_id !== out.id
      || !/^mem_/.test(out.id) || Object.hasOwn(raw, 'conflict_source')) return null;
    out.reviewed_source = raw.reviewed_source;
  }
  if (Object.hasOwn(raw, 'recorded_source')) {
    const recorded = Date.parse(out.recorded_at);
    if (out.reviewed_source || Object.hasOwn(raw, 'conflict_source') || hasConflictMark(out) ||
        !validTextHash(raw.recorded_source) || !out.view_id || out.target_trace_id !== out.id ||
        !/^mem_[A-Za-z0-9_.:-]{1,116}$/.test(out.id) || raw.id !== out.id ||
        !Number.isFinite(recorded) || new Date(recorded).toISOString() !== out.recorded_at) return null;
    out.recorded_source = raw.recorded_source;
  }
  if (Object.hasOwn(raw, 'conflict_source')) {
    const ref = conflictSource(raw.conflict_source, out);
    if (!ref || raw.why !== why || (raw.mismatch_note ?? '') !== mismatch) return null;
    out.conflict_source = ref;
  }
  if (typeof raw.inflection_point === 'boolean') out.inflection_point = raw.inflection_point;
  return out;
}

// 历史点查与会话重读使用同一套前驱规则。旧行按物理行号认。正式编号第一次
// 承接旧来源号，只在这张完整的卡能证明唯一别名时才准许。历史点查不借别名。
function viewVerifier(result, id, rows, positions, targets) {
  if (!id && !rows) return null;
  const owners = new Map(), tails = new Map();
  const target = rows && judgmentTargets(rows);
  const invalid = new Set(), inherited = new Map();
  if (rows) result.unverified = invalid;
  if (id) result.continuous = true;
  const refuse = key => {
    if (key === id) result.continuous = false;
    if (rows) {
      invalid.add(key);
      // 后出现的第二个认领者也会使指向这段历史的正式版本失去唯一前驱。
      if (inherited.has(key)) invalid.add(inherited.get(key));
    }
  };
  return (j, raw, number, line, relevant) => {
    if (j.view_id && (!relevant || relevant.has(j.view_id))) {
      const prior = owners.get(j.view_id);
      if (prior) { refuse(prior); refuse(j.id); }
      owners.set(j.view_id, j.id);
    }
    if ((!rows && j.id !== id) || (targets && !targets.has(j.id))) return;
    let prev = tails.get(j.id);
    if (!prev && j.prev_view_id && target) {
      const row = target(j.id);
      const alias = String(row?.sourceId ?? '').trim();
      if (row?.id === j.id && alias && target(alias) === row && !invalid.has(alias)) {
        prev = tails.get(alias);
        if (prev?.ref === j.prev_view_id) inherited.set(alias, j.id);
      }
    }
    if (['view_id', 'prev_view_id', 'target_trace_id'].some(k => Object.hasOwn(raw, k) && (!j[k] || j[k] !== raw[k]))
      || (j.target_trace_id && j.target_trace_id !== j.id)
      || (Object.hasOwn(raw, 'recorded_at') && (!j.view_id || !j.target_trace_id))
      || (j.prev_view_id && j.prev_view_id !== prev?.ref)
      || (prev && !j.prev_view_id && (j.view_id || prev.named))) refuse(j.id);
    const tail = { ref: j.view_id || lineFingerprint(number, line), named: Boolean(j.view_id) };
    if (positions) tail.version = (prev?.version || 0) + 1;
    tails.set(j.id, tail);
    return tail.version;
  };
}

// 精确回看使用实际落盘的理由。历史导入的长句可能超过今天的录入上限。
// 只有本次点查和区间查阅临时还原，绝不改写投影、旧行、索引或下一次保留决定。
function preserveRecordedFields(j, raw) {
  if (raw.id !== j.id || (raw.mismatch_note != null && typeof raw.mismatch_note !== 'string')
    || (Object.hasOwn(raw, 'inflection_point') && typeof raw.inflection_point !== 'boolean')) return false;
  const score = raw.importance;
  if (score != null && score !== '' && (!String(score).trim() || Number(score) !== j.importance)) return false;
  const why = (raw.why ?? '').trim();
  const note = (raw.mismatch_note ?? '').trim();
  if (!isWellFormed(why) || !isWellFormed(note)) return false;
  j.why = why;
  if (note) j.mismatch_note = note;
  if (!Object.hasOwn(raw, 'keep')) j.keepUnknown = true;
  return true;
}

// 大日志先核可能与本条重号的全部版本名，再逐行检查。只省略暂存无关名称，
// 不跳过正式扫描中的任何校验。转义后的编号可能不含字面值，需解码后再认。
function versionNames(file, expected, id, targets) {
  const names = new Set();
  if (targets?.size === 0) return names;
  const needle = targets ? (targets.size === 1 ? targets.values().next().value : null) : id;
  for (const line of readMemoryLines(file, expected)) {
    if (!line || (needle && !line.includes(needle) && !line.includes('\\')) || !line.trim()) continue;
    const row = JSON.parse(line);
    if ((targets ? targets.has(row?.id) : row?.id === id) && typeof row?.view_id === 'string') names.add(row.view_id.trim());
  }
  return names;
}

// 同一次扫描可用于查阅、投影和追加。不从丢失的时间戳推断「今天判断过」。
// 查阅仍能看到损坏前的历史。产生当前决定时只取最后一处缺口之后能确认的版本，
// 避免一条损坏的更新把旧版的 false、旧分数或理由重新盖到热卡上。
export function inspectJudgments(memoryDir, { confirmedOnly = false, history = false, references = false, verifyTarget = '', verifyRows = null, expectedContent, onlyTarget = false, checkAlias = '', visitRecorded, recordedTargets } = {}) {
  // Reverse lookup uses the very same numbered rows and predecessor check as
  // view_at. No source alias is allowed to stand in for a formal identifier.
  if (visitRecorded !== undefined && (typeof visitRecorded !== 'function' || !expectedContent ||
    !Array.isArray(verifyRows) || verifyRows.length || verifyTarget || history || references || confirmedOnly || onlyTarget))
    throw new Error('按理由查阅需要独立、指定版本的全本核对');
  if (onlyTarget && (!verifyTarget || verifyRows)) throw new Error('单条回看缺少独立编号');
  const { file } = judgmentPaths(memoryDir);
  const result = { latest: new Map(), history: [], refs: new Map(), afterGap: new Set(), malformed: 0, unreadable: false, stamp: '' };
  if (recordedTargets !== undefined && (!visitRecorded || !(recordedTargets instanceof Set)))
    throw new Error('候选范围只用于按理由核对');
  const verify = viewVerifier(result, verifyTarget, verifyRows, Boolean(visitRecorded), recordedTargets);
  const cuts = new Map();
  result.removedTargets = new Set();
  function damaged() {
    result.malformed++;
    if (verifyTarget) result.continuous = false;
    result.afterGap.clear();
    if (confirmedOnly) {
      result.latest.clear();
      result.history.length = 0;
      cuts.clear();
    }
  }
  try {
    result.stamp = sourceVersion(file);
    if (!result.stamp) return result;
    const narrow = onlyTarget && typeof expectedContent === 'string' && Number.parseInt(expectedContent, 10) >= 8 * 1024 * 1024;
    const relevant = narrow || recordedTargets ? versionNames(file, expectedContent, verifyTarget, recordedTargets) : null;
    let number = 0;
    for (const line of readMemoryLines(file, expectedContent)) {
      number++;
      if (line === null) { damaged(); continue; }
      if (!line.trim()) continue;
      let raw;
      try { raw = JSON.parse(line); } catch { damaged(); continue; }
      if (PLACEHOLDER.test(String(raw?.why ?? '').trim())) continue;
      const j = removedLink(raw) ?? normalizeJudgment({ ...raw, at: raw?.at ?? '' });
      if (!j || raw.keep === null) { damaged(); continue; }
      if (expectedContent !== undefined && verifyTarget && j.id === verifyTarget && !j.removed_conflict
        && !preserveRecordedFields(j, raw)) { damaged(); continue; }
      const position = verify?.(j, raw, number, line, relevant);
      // The visitor collects *candidates* only. Later rows can still identify
      // a conflict, gap or duplicate. Nothing may leave before the full check.
      if (visitRecorded) {
        if (recordedTargets && !recordedTargets.has(j.id)) continue;
        if (j.removed_conflict || !preserveRecordedFields(j, raw) || hasConflictMark(j)) result.unverified.add(j.id);
        else visitRecorded(j, number, position);
        continue;
      }
      // 保留全局校验，跨目标重号仍算断链。其余人的历史不积存在回看结果里。
      if (references && onlyTarget) result.anyRow = true;
      if (checkAlias && j.id === checkAlias && !/^(?:mem|tr|gs)_/.test(checkAlias)) result.aliasSeen = true;
      if (onlyTarget && j.id !== verifyTarget) continue;
      if (j.removed_conflict) {
        result.latest.delete(j.id);
        result.removedTargets.add(j.id);
        if (history && confirmedOnly) cuts.set(j.id, result.history.length);
        if (references) result.refs.set(j.id, j.view_id);
        continue;
      }
      result.latest.set(j.id, j);
      if (history) result.history.push(j);
      if (references && result.malformed) result.afterGap.add(j.id);
      if (references) result.refs.set(j.id, j.view_id || lineFingerprint(number, line));
    }
    if (cuts.size) result.history = result.history.filter((j, i) => i >= (cuts.get(j.id) ?? 0));
    if (sourceVersion(file) !== result.stamp) result.unreadable = true;
  } catch { result.unreadable = true; }
  if (result.unreadable) {
    result.latest.clear();
    result.history.length = 0;
    result.refs.clear();
  }
  return result;
}

/** 按编号查阅最后一条可辨认记录。包含缺口之前的历史。 */
export function readJudgments(memoryDir) {
  return [...inspectJudgments(memoryDir).latest.values()];
}

/** 给维护、进度和当前查询。缺口之前的历史不能下调已有的保护。 */
export function confirmedJudgments(memoryDir) {
  return [...inspectJudgments(memoryDir, { confirmedOnly: true }).latest.values()];
}

/** 完整可辨认的历史，保留文件顺序和同号多次改口。 */
export function readJudgmentHistory(memoryDir) {
  return inspectJudgments(memoryDir, { history: true }).history;
}

export function judgmentHistoryById(memoryDir) {
  const map = new Map();
  for (const judgment of readJudgmentHistory(memoryDir)) {
    if (!map.has(judgment.id)) map.set(judgment.id, []);
    map.get(judgment.id).push(judgment);
  }
  return map;
}

// 同一份卡片摘要供显式核对和写入留存。含义由日志字段分别给出。
export { reviewSourceKey };

// Ordinary batches have no proof of a prior read. Pin only the source as it
// stands HERE, in the existing writer's snapshot, with a different journal
// field. Do not promote aliases, missing cards or a partly readable archive.
function automaticSources(items, hot, archive, snapshot, gate, ambiguousIds) {
  const selected = new Map(), byTime = new Map(), saved = new Set();
  if (!Array.isArray(archive) || snapshot.malformed || gate.state?.warnings?.length ||
      !(ambiguousIds instanceof Set)) return selected;
  const ids = new Set(items.map(item => item.id));
  const visible = r => !r.sensitive && !r.manual && !r.firstMet && !isCollectedMemory(r) &&
    gate.isVisible(r, DEFAULT_VISIBILITY_CONTEXT);
  for (const row of hot) {
    const id = row?.id;
    if (typeof id !== 'string' || !ids.has(id) || !/^mem_[A-Za-z0-9_.:-]{1,116}$/.test(id) ||
        ambiguousIds.has(id) || snapshot.unverified.has(id) || snapshot.removedTargets.has(id) ||
        hasConflictMark(snapshot.latest.get(id)) || !visible(row)) continue;
    const key = reviewSourceKey(row);
    if (!key) continue;
    selected.set(id, key);
    const peers = byTime.get(row.createdAt) ?? [];
    peers.push(row);
    byTime.set(row.createdAt, peers);
  }
  if (!selected.size) return selected;
  function inspect(other, cold) {
    if (!other) return;
    if (selected.has(other.id) && cold) {
      if (saved.has(other.id) || !visible(other)) selected.delete(other.id);
      saved.add(other.id);
    }
    const peers = byTime.get(other.createdAt);
    if (peers) for (const row of peers) {
      if (other.id !== row.id && sameArchiveTurn(row, other) && !visible(other)) selected.delete(row.id);
    }
  }
  for (const row of hot) inspect(row, false);
  for (const row of archive) inspect(row, true);
  return selected;
}

// 老档归一化沿用旧规则。新稿不得靠截掉句尾或修改分值来通过。
// 先验完整批次，返回序号和字段说明，避免把原文、编号或旧记录带到报错里。
const REVIEW_FIELDS = new Set(['id', 'importance', 'why', 'keep', 'trigger_type', 'mismatch_note', 'inflection_point', 'expected_review']);
function judgmentProblem(value) {
  if (!value || typeof value !== 'object' || !['string', 'number'].includes(typeof value.id)
    || !String(value.id).trim() || !isWellFormed(value.id)) return '请给出有效编号。';
  for (const [field, name, max] of [['why', '理由', 120], ['mismatch_note', '落差', 160]]) {
    const text = value[field];
    if (text == null) continue;
    if (typeof text !== 'string' || !isWellFormed(text)) return name + '含无法保存的文字。';
    if (text.trim().length > max) return name + '过长。上限 ' + max + ' 个 UTF-16 单元，部分生僻字和表情占两个。';
  }
  if (Object.hasOwn(value, 'reviewed_source') || Object.hasOwn(value, 'recorded_source')) return '不能自行提供原件摘要。';
  if (Object.hasOwn(value, 'expected_review') && (Object.keys(value).some(k => !REVIEW_FIELDS.has(k))
    || typeof value.expected_review !== 'string'
    || !/^jr1\.[a-f0-9]{64}$/.test(value.expected_review) || typeof value.id !== 'string'
    || !/^mem_[A-Za-z0-9_.:-]{1,116}$/.test(value.id))) return '请用同一条原件的完整编号和核对码。';
  if (PLACEHOLDER.test(value.why?.trim() || '')) return '理由与旧档占位标记重合，请换个开头。';
  if (value.importance != null && value.importance !== '') {
    const n = Number(value.importance);
    if (!['string', 'number'].includes(typeof value.importance) || !String(value.importance).trim()
      || !Number.isInteger(n) || n < 0 || n > 100) return '重要度需要 0 到 100 的整数。';
  }
  if (value.keep != null && typeof value.keep !== 'boolean') return '保留标记请填 true 或 false。';
  if (value.importance == null || value.importance === '') {
    if (value.keep == null && !value.why?.trim()) return '至少写下理由、重要度或保留选择之一。';
  }
  if (!normalizeJudgment(value)) return '请核对判断字段。';
  return '';
}

export function invalidJudgmentInput(batch) {
  for (const [index, value] of batch.entries()) {
    const problem = judgmentProblem(value);
    if (problem) return { index: index + 1, problem };
    if (Object.hasOwn(value, 'expected_review') && batch.length !== 1) {
      return { index: index + 1, problem: '含核对码的判断请单独交一项。' };
    }
  }
  return null;
}

// 只返回条数的旧入口接受带零分维护行的列表。仅整句标记能跳过，
// 有保留意愿、落差、正文续句等内容一律按正常批次核验。宿主直接走详细入口。
const MAINTENANCE_ONLY = /^(?:占位|无效\s*ID|重复\s*ID(?:[，,]\s*已在上一批认过)?|已在上一批认过)[。.！!]?$/;
export function appendJudgments(memoryDir, verdicts, { now = Date.now() } = {}) {
  const rows = (Array.isArray(verdicts) ? verdicts : [verdicts]).filter(v => !(
    v?.importance === 0 && typeof v.why === 'string' && MAINTENANCE_ONLY.test(v.why.trim())
    && Object.keys(v).every(k => ['id', 'at', 'why', 'importance'].includes(k))
  ));
  if (!rows.length) return 0;
  return appendJudgmentsDetailed(memoryDir, rows, { now }).written;
}

function newViewId(now) {
  return `vw_${Number(now).toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
}

/** 老行没有 view_id：用「行号 + 那一行的摘要」当指纹，新判断照样能串到它后面。 */
function lineFingerprint(lineNo, line) {
  return `ln:${lineNo}:${crypto.createHash('sha256').update(line, 'utf8').digest('hex').slice(0, 12)}`;
}

function scoreOf(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * 追加判断并串成年轮。
 *   · 自动补 view_id；target_trace_id 优先取她传的，其次 memoryId，再次记忆 id；
 *   · prev_view_id 指向同一条记忆最近的一次判断（老行用行号指纹）；
 *   · trigger_type 不传时：没有前序 = initial_impression，有前序 = mismatch_reappraisal；
 *   · 她很看重的记忆（置顶 / 之前 ≥75 分）大幅改口又没写 mismatch_note、也不是 deep_reflection 时，
 *     **照写**（尊重她），只在 hints 里给一句轻提醒。
 * @param {{now?:number, card?:object, sovereigntyState?:object, ambiguousIds?:Set<string>, targetsCurrent?:Function, reviewFor?:Function, recordSources?:boolean, archiveRows?:Array}} [opts]
 * @returns {{written:number, entries:object[], hints:string[], deferred?:number[], syncPending?:boolean, invalid?:{index:number, problem:string}}}
 */
export function appendJudgmentsDetailed(memoryDir, verdicts, {
  now = Date.now(), card = null, sovereigntyState = null, ambiguousIds, targetsCurrent, reviewFor,
  recordSources = false, archiveRows = null,
} = {}) {
  const input = Array.isArray(verdicts) ? verdicts : [verdicts];
  const invalid = invalidJudgmentInput(input);
  if (invalid) return { written: 0, entries: [], hints: [], invalid };
  const checking = input.length === 1 && Object.hasOwn(input[0], 'expected_review');
  const refuse = problem => ({ written: 0, entries: [], hints: [], invalid: { index: 1, problem } });
  const stale = () => refuse('原件或判断已变，或无法核对。请用 review_id 重新查阅后再决定。');
  const checked = checking && typeof reviewFor === 'function' ? reviewFor(input[0].id) : null;
  if (checking && (!checked || checked.token !== input[0].expected_review)) return stale();
  const { file } = judgmentPaths(memoryDir);
  const pin = !checking && recordSources === true && typeof targetsCurrent === 'function' &&
    Array.isArray(card?.records) && Array.isArray(archiveRows);
  const snapshot = inspectJudgments(memoryDir, { references: true, ...(pin && { verifyRows: [] }) });
  if (snapshot.unreadable) throw new Error('判断日志正在变更或无法读取，请稍后重试');
  const lastById = snapshot.latest;
  const target = judgmentTargets(Array.isArray(card?.records) ? card.records : []);
  const state = sovereigntyState ?? (memoryDir ? loadSovereigntyForMemoryDir(memoryDir) : cardSovereignty(card));
  const gate = createVisibilityGate(state ?? undefined);

  const entries = [];
  const hints = [];
  const deferred = [];
  const sources = pin ? automaticSources(input, card.records, archiveRows, snapshot, gate, ambiguousIds) : null;
  for (const [index, verdict] of input.entries()) {
    if (!verdict || typeof verdict !== 'object') continue;
    const base = normalizeJudgment({ ...verdict, at: verdict.at ?? new Date(now).toISOString() });
    if (!base) continue;
    const record = target(base.id) ?? null;
    // 暂缺原件时仍允许先记判断。已知编号或旧来源号不唯一则不留悬空判断，
    // 否则以后恰好只剩其中一条时，就会把这次的判断自动附给它。
    if (target.ambiguous(base.id) || ambiguousIds?.has(base.id) || ambiguousIds?.has(String(record?.id ?? '').trim())) {
      if (checking) return stale();
      deferred.push(index + 1);
      continue;
    }
    // 新写入统一用已确认的正式编号，避免新日志再次产生别名分支。
    if (record) base.id = String(record.id);
    const alias = String(record?.sourceId ?? '').trim();
    // A platform number alone isn't an earlier judgment. Follow that alias
    // only if this journal actually has a predecessor under it.
    const priorId = !snapshot.refs.has(base.id) && record && alias && snapshot.refs.has(alias) &&
      target(alias) === record ? alias : base.id;
    const prev = lastById.get(priorId) ?? null;
    if (checking && (snapshot.malformed || !record || record.id !== verdict.id || priorId !== verdict.id
      || !checked.accepts(memoryDir, record, snapshot.refs.get(priorId)))) return stale();
    // 保留是持续选择。只有写入时才能区分省略与明确 false，日志一经写下就按整版读。
    // 已有日志优先，只有没有前序时才参考唯一热卡。分数、理由和标签不从旧版补。
    if (typeof verdict.keep !== 'boolean'
      && (prev ? prev.keep || (snapshot.malformed && !snapshot.afterGap.has(priorId) && record?.herKeep) : record?.herKeep)) base.keep = true;
    const entry = {
      ...base,
      recorded_at: new Date(now).toISOString(),
      ...(checked && { reviewed_source: checked.source }),
      view_id: base.view_id || newViewId(now),
      target_trace_id: base.target_trace_id
        || (typeof verdict.memoryId === 'string' && SAFE_ID_RE.test(verdict.memoryId) ? verdict.memoryId : base.id),
      ...(snapshot.refs.has(priorId) ? { prev_view_id: snapshot.refs.get(priorId) } : {}),
      trigger_type: base.trigger_type || (prev ? 'mismatch_reappraisal' : 'initial_impression'),
    };
    if (sources?.has(entry.id) && priorId === entry.id && verdict.id === entry.id &&
        entry.target_trace_id === entry.id && !hasConflictMark(entry) && !hasConflictMark(prev)) {
      entry.recorded_source = sources.get(entry.id);
    }
    // 提醒（不拦）：她很看重的旧记忆被大幅改口，又没说清哪里不一样
    const before = prev ? prev.importance : scoreOf(record?.herImportance);
    const pinned = record?.pinned === true || isRecordProtectedFromEviction(record?.id ?? base.id, state);
    const core = pinned || (before !== null && before >= CORE_MEMORY_SCORE);
    const bigChange = before !== null && entry.importance !== null && Math.abs(entry.importance - before) >= BIG_CHANGE_DELTA;
    // 主权状态优先于旧卡缓存，隐藏记录不经提醒回显原文。
    if (core && bigChange && !entry.mismatch_note && !entry.conflict_source && !prev?.conflict_source && entry.trigger_type !== 'deep_reflection'
      && !state?.warnings?.length && record?.sensitive !== true
      && gate.isVisible(record ?? { id: base.id }, DEFAULT_VISIBILITY_CONTEXT)) {
      const what = short(String(record?.text ?? record?.title ?? base.id).replace(/\s+/g, ' '), 30);
      hints.push(`「${what}」是你很看重的一条旧记忆${pinned ? '（置顶了）' : ''}，之前 ${before} 分，这次是 ${entry.importance} 分。`
        + '改看法完全可以，已经记下了；想的话补一句 mismatch_note，说说这次是哪里不一样了。');
    }
    entries.push(entry);
    lastById.set(base.id, entry);
    if (snapshot.malformed) snapshot.afterGap.add(base.id);
    snapshot.refs.set(base.id, entry.view_id);
  }
  const result = { written: entries.length, entries, hints, ...(deferred.length ? { deferred } : {}) };
  if (!entries.length) return result;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let started = false;
  try {
    appendMemoryLines(file, entries, {
      flush: !process.permission,
      beforeAppend() {
        if (targetsCurrent && !targetsCurrent()) throw new Error('记忆原件已变化，请先重新核对编号');
        if (sourceVersion(file) !== snapshot.stamp) throw new Error('判断日志已变化，请重试');
        if (checked && !checked.current()) throw new Error('核对时原件或判断已变，整批未写入，请重新查阅。');
        started = true;
      },
    });
  } catch (error) {
    if (!started) throw error;
    throw Object.assign(new Error('判断日志追加未能完整核对。可能已写入部分或全部，请先核对记录，勿整批重交。'),
      { code: 'JUDGMENT_WRITE_UNCERTAIN' });
  }
  if (process.permission) result.syncPending = true;
  return result;
}

// 正式记忆编号只按精确匹配。旧平台来源号仅在恰好指向一条时兼容，
// 不能让后读到的别名盖掉另一条的编号，或把已离卡的 mem_… 误认作平台号。
function judgmentTargets(records) {
  const ids = new Map(), sources = new Map();
  function add(map, key, row) {
    const id = String(key ?? '').trim();
    if (id) map.set(id, map.has(id) ? null : row);
  }
  for (const row of records) {
    if (!row?.id) continue;
    add(ids, row.id, row);
    add(sources, row.sourceId, row);
  }
  const target = (key) => {
    if (ids.has(key)) return ids.get(key);
    if (/^(?:mem|tr|gs)_/.test(key)) return null;
    const row = sources.get(key);
    return row && ids.get(String(row.id).trim()) === row ? row : null;
  };
  target.ambiguous = key => ids.has(key) ? ids.get(key) === null
    : !/^(?:mem|tr|gs)_/.test(key) && sources.has(key) && !target(key);
  return target;
}

// 只有热卡能证明旧来源号与正式编号的对应关系。仅在确定存在唯一别名时创建
// 本次的历史视图。全档、日志与其他角色看不到这份临时对应关系。
export function hotJudgmentHistory(records, history, review = null) {
  if (!history?.size || !records?.length) return history;
  let target;
  let result;
  for (const record of records) {
    if (!record?.id || !record.sourceId || history.has(record.id) || review?.withheld(record.id)) continue;
    const key = String(record.sourceId).trim();
    const series = history.get(key);
    if (!series?.length) continue;
    target ??= judgmentTargets(records);
    if (target(key) !== record) continue;
    result ??= new Map(history);
    result.set(record.id, series.map((item) => ({ ...item, id: record.id })));
  }
  return result ?? history;
}

/** 将已经落定的一版完整投影。不借用卡里上一版的分数、保留状态、理由或标签。 */
export function judgmentFields(judgment) {
  return {
    herImportance: judgment.importance ?? null, herNote: judgment.why ?? '', herKeep: judgment.keep === true,
    herTags: Array.isArray(judgment.tags) ? [...judgment.tags] : [], judgedAt: judgment.at ?? '', judgedBy: 'her',
  };
}

// 会话和主动检索对同一份原件给出相同的「待核」。这里只保存编号和别名，
// 禁止把某次传入的卡片对象或正文留在跨次查询缓存中。全档只能直接认正式编号。
export function judgmentReview(records, log, hadJournal) {
  const unavailable = log.unreadable || log.malformed > 0
    || (hadJournal && !log.latest.size && !log.removedTargets.size);
  const blocked = new Set(log.unverified);
  for (const id of log.removedTargets) if (!log.latest.has(id)) blocked.add(id);
  const sources = new Map();
  for (const [id, j] of log.latest) {
    if (hasConflictMark(j)) blocked.add(id);
    const key = j.reviewed_source ?? j.recorded_source;
    if (key) sources.set(id, key);
  }
  const differs = (id, row) => sources.has(id) && sources.get(id) !== reviewSourceKey(row);
  const known = id => log.latest.has(id) || log.removedTargets.has(id);
  const aliases = new Map();
  const target = judgmentTargets(records);
  for (const row of records) {
    if (!row?.id) continue;
    if (known(row.id)) {
      if (target(row.id) !== row || differs(row.id, row)) blocked.add(row.id);
      continue;
    }
    const key = String(row.sourceId ?? '').trim();
    if (!key || !known(key) || /^(?:mem|tr|gs)_/.test(key)) continue;
    if (target(key) === row && !blocked.has(key)) aliases.set(row.id, key);
    else blocked.add(row.id);
  }
  return { unavailable, aliases, sources,
    withheld: (id, row) => unavailable || blocked.has(id) || (!!row && differs(id, row)) };
}

export function withoutJudgment(row) {
  return { ...row, herImportance: null, herNote: '', herKeep: false, herTags: [], judgedAt: '', judgedBy: '' };
}

// 只供展示。写入、淘汰和容量保护按各自的原有规则走，不能拿本次视图覆盖卡片。
export function promptJudgmentCard(card, memoryDir, options) {
  return promptJudgmentProjection(card, memoryDir, options).card;
}

export function promptJudgmentProjection(card, memoryDir, { hadJournal = false } = {}) {
  const raw = card.records;
  const log = inspectJudgments(memoryDir, { confirmedOnly: true, verifyRows: raw });
  if (log.unreadable) throw Error('判断日志读取中断');
  if (!log.stamp && !hadJournal) return { card };
  const review = judgmentReview(raw, log, hadJournal);
  const records = raw.map(row => {
    if (review.withheld(row.id)) return withoutJudgment(row);
    const current = log.latest.get(review.aliases.get(row.id) ?? row.id);
    return current ? { ...row, ...judgmentFields(current) } : row;
  });
  const view = { ...card, records };
  const state = cardSovereignty(card);
  if (state) attachSovereignty(view, state);
  return { card: view, sources: review.sources };
}

/** 仅给工具查询使用。传入的原卡仍属于缓存，不把这一次合并留下来。 */
export function currentJudgmentCard(card, memoryDir, now = Date.now()) {
  if (!Array.isArray(card?.records)) return null;
  const view = { ...card, records: card.records.map((record) => ({
    ...record, ...(Array.isArray(record.herTags) ? { herTags: [...record.herTags] } : {}),
  })) };
  const state = cardSovereignty(card);
  if (state) attachSovereignty(view, state);
  applyJudgments(view, confirmedJudgments(memoryDir), now);
  return view;
}

/**
 * 这一批判断里，哪些 id 在当前热卡里找不到（2026-12-12，Claude 灵魂体检）。
 * 只看这一批，不看整本历史；原迹（tr_…）上的判断是正常的 L3 年轮，不算找不到。
 * @returns {string[]} 去重后的 id 列表
 */
export function unknownJudgmentIds(card, entries) {
  const target = judgmentTargets(Array.isArray(card?.records) ? card.records : []);
  return [...new Set((Array.isArray(entries) ? entries : [])
    .map((e) => String(e?.id ?? '').trim())
    .filter((id) => id && !target(id) && !id.startsWith('tr_')))];
}

/** 她的判断值；没判断过返回 null。 */
export function herScore(record) {
  const raw = record?.herImportance;
  // 注意：Number(null) === 0，必须先排除 null/undefined/''，否则「没认领」会被当成 0 分。
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// 单独写下理由或明确撤销保留也是一次判断。插件评分和空白占位都不算。
export function hasHerJudgment(record) {
  return herScore(record) !== null || record?.herKeep === true || Boolean(String(record?.herNote ?? '').trim())
    || record?.judgedBy === 'her';
}

/** 她已经认领了多少条。 */
export function judgedCount(card) {
  const records = Array.isArray(card?.records) ? card.records : [];
  return records.filter(hasHerJudgment).length;
}

// 进度和实际能递出的候选用同一口径，隐藏、敏感、其他会话的条目不制造假积压。
export function unjudgedCount(card, options = {}) {
  return eligiblePending(card, options).length;
}

/** 今天（本地日期）她认领了几条。 */
export function judgedTodayCount(memoryDir, now = Date.now()) {
  const list = confirmedJudgments(memoryDir);
  const today = new Date(now).toLocaleDateString('sv-SE');
  return list.filter((judgment) => {
    const at = Date.parse(String(judgment.at ?? ''));
    return Number.isFinite(at) && new Date(at).toLocaleDateString('sv-SE') === today;
  }).length;
}

/**
 * 把判断日志合并进记忆卡记录（幂等；不改条数）。
 * 这里只更新热卡投影；全量档案离卡记录的判断由检索读时关联。
 */
export function applyJudgments(card, judgments, now = Date.now()) {
  const records = Array.isArray(card?.records) ? card.records : [];
  const list = Array.isArray(judgments) ? judgments : [];
  if (!records.length || !list.length) return { changed: false, applied: 0, missing: list.length };
  const target = judgmentTargets(records);
  // 有精确判断的条目绝不由旧来源别名覆盖，无论两者出现的顺序如何。
  const exact = new Set();
  const resolved = [];
  let applied = 0;
  let missing = 0;
  for (const input of list) {
    const judgment = normalizeJudgment({ ...input, at: input?.at ?? new Date(now).toISOString() });
    if (!judgment || hasConflictMark(judgment)) continue;
    const record = target(judgment.id);
    if (!record) { missing += 1; continue; }
    if (record.id === judgment.id) exact.add(record);
    resolved.push([record, judgment]);
  }
  for (const [record, judgment] of resolved) {
    if (record.id !== judgment.id && exact.has(record)) continue;
    Object.assign(record, judgmentFields(judgment));
    applied++;
  }
  return { changed: applied > 0, applied, missing };
}

/**
 * 「还没被认领的记忆」——给桥接在独处时递给她。
 * 只挑卡里有、她没判断过、不是初次相遇/手动记录/敏感内容的记录；
 * 她自己的话排在别人后面（先认领别人说过的话）；最新的优先。
 */
function eligiblePending(card, { conversationKey = '', memoryDir = '', sovereigntyState = null, ambiguousIds } = {}) {
  const records = Array.isArray(card?.records) ? card.records : [];
  // 2026-12-06（G10 读路径盘点）：她收起的记忆不再被递给她「认领」；优先用传入的状态，其次按目录现读，最后才用卡的快照。
  const state = sovereigntyState ?? (memoryDir ? loadSovereigntyForMemoryDir(memoryDir) : cardSovereignty(card));
  if (state?.warnings?.length) return [];
  const gate = createVisibilityGate(state ?? undefined);
  const key = String(conversationKey ?? '').trim();
  const isPrivateKey = key.startsWith('private:');
  const target = judgmentTargets(records);
  return records.filter((record) => {
    const id = pendingId(record);
    if (!id || ambiguousIds?.has(id) || target(id) !== record || isCollectedMemory(record)) return false;
    if (hasHerJudgment(record)) return false;
    if (record.firstMet === true || record.manual === true) return false;
    if (record.sensitive === true) return false;
    if (!gate.isVisible(record, DEFAULT_VISIBILITY_CONTEXT)) return false;
    const text = String(record.text ?? record.title ?? '').trim();
    if (text.length < 4) return false;
    const recKey = String(record.conversationKey ?? '');
    if (key && isPrivateKey) {
      // 主人私聊：自己的私聊 + 桌宠 + 没有会话归属的旧记录；别人的私聊/群不往里带。
      // 其它私聊有明确的会话键时，不能靠残留的桌宠标志混进来。
      if (recKey === 'pet') return record.platform === 'pet' || record.scope === 'pet';
      return !recKey || recKey === key;
    }
    if (key) return recKey === key;
    return true;
  });
}

export function pendingMemories(card, { limit = 10, allEligible = false, ...options } = {}) {
  const picked = eligiblePending(card, options);
  picked.sort((a, b) => {
    const selfA = a.isSelf === true ? 1 : 0;
    const selfB = b.isSelf === true ? 1 : 0;
    if (selfA !== selfB) return selfA - selfB;
    return Date.parse(b.createdAt ?? '') - Date.parse(a.createdAt ?? '');
  });
  // 整理批次按实际能放下的摘录计数，可能要从更靠后的候选补足。
  if (allEligible === true) return picked;
  const max = Math.max(1, Math.min(200, Number(limit) || 10));
  return picked.slice(0, max);
}

// 编号本身会交回 memory_judge。不能替换或拼凑，也不能让换行伪造另一条。
function pendingId(record) {
  const value = record?.id;
  return (typeof value === 'string' || Number.isSafeInteger(value)) && /^[\p{L}\p{N}_.:-]+$/u.test(String(value))
    ? String(value) : '';
}

function pendingExcerpt(value, max, clipped) {
  const text = String(value ?? '').replace(/[\s\u0085\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();
  const tag = clipped || text.length > max || /…$/.test(text) ? '〔节选，可能缺段〕' : '';
  return tag + JSON.stringify(short(text, max));
}

// Flattened line breaks can hide old replay or real repeated utterances.
// Report only a need to check, never infer a duplicate from repeated words.
// A body-only preview must not reveal anything about an omitted reply.
export function multiLineSpeech(record, withReply = true) {
  const text = record?.source === 'qq-self' ? record.text :
    withReply && record?.source === 'qq-owner' ? record.botReply : null;
  return typeof text === 'string' && /[\r\n\u0085\u2028\u2029]/u.test(text);
}

export const PASSAGE_NOTE = '〔多行卡，发言次数和顺序待核〕';

// 整理、独处与主动查阅共用。一行只认一个编号。昵称、标题、代发和同卡附文各有边界。
export function pendingLine(record, { withReply = true } = {}) {
  const id = pendingId(record);
  if (!id) return '';
  // 手动预览仍需标明合并。自动入口已在 eligiblePending 排除，不能把摘录认作一人所说。
  const collected = isCollectedMemory(record);
  const date = String(record.createdAt ?? '').slice(0, 10);
  const when = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '日期不详';
  const refs = Array.isArray(record.messageRefs) ? record.messageRefs : [];
  const sent = cardSendLabel(record);
  const ownerCard = record.source === 'qq-owner';
  const origin = collected ? '合并摘录' : record.text == null ? '卡片标题' : memoryOrigin(record, sent);
  const bodyClipped = !!record.original_text_hash || (ownerCard ? refs.slice(0, 1) : refs).some(r => r?.truncated || r?.original_text_hash);
  const text = pendingExcerpt(record.text ?? record.title, 90, bodyClipped);
  const notice = multiLineSpeech(record, withReply) ? PASSAGE_NOTE : '';
  let line = '- id:' + id + ' · ' + when + ' · ' + origin + ' ' + notice + text;
  if (withReply && !collected && !record.isSelf && record.botReply) {
    const order = ownerCard && !qqReplyOrderUnknown(record) ? '随后入箱' : '次序待核';
    const entry = ownerCard && sent ? '·' + sent : '';
    line += ' 〔同卡附文·' + order + entry + '〕 ' + pendingExcerpt(record.botReply, 60, refs.slice(1).some(r => r?.truncated || r?.original_text_hash));
  }
  return line;
}

export const PENDING_CONTEXT = '账号和发送方式不能证明执笔或承诺。摘录有缺，可用 memory_search 查完整 mem_ 编号，仍存疑就先放着。';

function curationHeader(count) {
  return [
    '【整理时间】',
    `这里是 ${count} 条记忆。想认哪几条都可以，没想清楚的就先放着。一条不认，也可以安静结束。`,
    PENDING_CONTEXT,
    'memory_judge 是可选的。这轮不用发 QQ 消息，也不需要调用 QQ 工具收尾。',
    ...(count > 30 ? ['memory_judge 单次最多提交 30 条。'] : []),
    '【你还没认领的记忆】',
  ].join('\n');
}

function fitPending(records, header, maxChars, limit = Infinity, onOversize) {
  const lines = [];
  let lineChars = 0;
  const emptyHeaderChars = header(1).length;
  for (const record of Array.isArray(records) ? records : []) {
    if (lines.length >= limit) break;
    if (!record) continue;
    const line = pendingLine(record);
    if (!line) continue;
    const size = 1 + line.length; // 包括标题或上一条摘录后的换行。
    if (emptyHeaderChars + size > maxChars) {
      onOversize?.(record.id);
      continue;
    }
    // 从 30 到 31 条会多一行说明；只按加入本条后的实际标题计费。
    if (header(lines.length + 1).length + lineChars + size > maxChars) continue;
    lines.push(line);
    lineChars += size;
  }
  const count = lines.length;
  return { text: count ? [header(count), ...lines].join('\n') : '', count };
}

export function renderCurationBatch(records, { maxChars = 9000, limit = 100, onOversize } = {}) {
  return fitPending(records, curationHeader, maxChars, limit, onOversize);
}

/**
 * 渲染「等你认领的记忆」注入块。只在独处的唤醒（idleWindow/proactiveCheck）里用，
 * 不打断正常对话；她可以在自己时间里慢慢认领。
 */
export function renderPendingBlock(records, { maxChars = 1200, backlog = null } = {}) {
  const total = Number(backlog?.total);
  const today = Number(backlog?.today);
  const header = count => [
    '【你还没认领的记忆】',
    PENDING_CONTEXT,
    '可用 memory_judge 记下重要度、理由和是否保留。',
    Number.isFinite(total)
      ? `这次给你 ${count} 条。待认领 ${total} 条${Number.isFinite(today) && today > 0 ? `，今天已认 ${today} 条` : ''}。`
      : '',
  ].filter(Boolean).join('\n');
  return fitPending(records, header, maxChars > 0 ? maxChars : Infinity).text;
}
