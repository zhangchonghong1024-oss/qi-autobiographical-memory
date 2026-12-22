/**
 * 来源冲突缓冲区（记忆 v2.1 Step 4，2026-12-05 · G4）
 *
 * ── 为什么 ──────────────────────────────────────────────────────────────────
 * 别人转述的事和她亲历的事对不上时，最容易发生的是「转述悄悄改写了记忆」（Loftus 的误导信息效应）。
 * 这里的规矩：
 *   1. 转述一律以 external_hearsay 写进 L1，永远不升级成 first_hand_*；
 *   2. 和亲历原迹冲突时，亲历原迹一个字节都不动，冲突进 memory/conflict-buffer.jsonl 排队（pending_review）；
 *   3. 冲突要在静默期被交替重放够几轮（默认 2 轮，CLS 2016 的慢速交替巩固）才算「可以请她看了」；
 *   4. 怎么定论只能她说了算（origin: 'her'）；就算她采纳了新说法，也不改 L1，而是引导她追加一条看法年轮。
 *
 * 文件 append-only：同一个 conflict_id 的每次推进 / 定论都追加一行，最新一行是当前状态。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { appendMemoryLine, appendTrace, attributionName, computeTextHash, readMemoryLines,
  readTracesWithIntegrityCheck, recordBodyText, validTextHash } from './memory-trace.js';
import { createVisibilityGate, DEFAULT_VISIBILITY_CONTEXT, loadSovereigntyForMemoryDir } from './memory-sovereignty.js';

export const CONFLICT_SCHEMA_VERSION = '2.1';
export const CONFLICT_BUFFER_FILE = 'conflict-buffer.jsonl';
export const CONFLICT_STATUSES = Object.freeze(['pending_review', 'resolved_keep_existing', 'resolved_updated_view', 'dismissed']);
export const CONFLICT_DECISIONS = Object.freeze({
  keep_existing: 'resolved_keep_existing',
  updated_view: 'resolved_updated_view',
  dismiss: 'dismissed',
});
export const DEFAULT_REQUIRED_CYCLES = 2;
export const HEARSAY_LABEL = '【转述/待核】';

export function hearsayPrefix(row) {
  if (row?.source_type !== 'external_hearsay' && !row?.hearsay) return '';
  if (row.epistemic_degraded) return HEARSAY_LABEL;
  const relay = attributionName(row.relayed_by);
  const signer = attributionName(row.signed_by);
  if (!relay && !signer) return HEARSAY_LABEL;
  return HEARSAY_LABEL + (relay ? '转述人「' + relay + '」' : '')
    + (signer ? '原文署名「' + signer + '」' : '未记署名') + '　';
}
const FIRST_HAND = new Set(['first_hand_dialogue', 'first_hand_internal']);

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function resolveDir({ memoryDir = '', characterDir = '' } = {}) {
  if (memoryDir) return String(memoryDir);
  if (characterDir) return path.join(String(characterDir), 'memory');
  throw new Error('conflict-buffer：缺 memoryDir / characterDir');
}

function appendLine(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  appendMemoryLine(file, value, { flush: !process.permission });
}

export function firstHandSource(row) {
  return row && !row.epistemic_degraded && row.provenance?.source_type !== 'external_hearsay'
    && (FIRST_HAND.has(row.provenance?.source_type) || row.epistemic?.claim_level === 'verified_fact');
}

// 只接受完整、唯一、可读的两份原件。旧簿只留 160 字，核过后回到原件读全句。
export function conflictPair(entry, index, gate, context) {
  if (!gate || gate.state?.warnings?.length) return null;
  const pair = conflictOriginals(entry, index);
  return pair && gate.isVisible(pair.existing, context) && gate.isVisible(pair.incoming, context) ? pair : null;
}

// 只证明原件身份。用于恢复时比对两套原件，不授予展示权限。
export function conflictOriginals(entry, index) {
  if (!entry || !index) return null;
  const existing = index.get(entry.existing_trace_id);
  const incoming = index.get(entry.incoming_trace_id);
  if (!firstHandSource(existing) || !incoming || incoming.epistemic_degraded
    || incoming.provenance?.source_type !== 'external_hearsay' || entry.incoming_source_type !== 'external_hearsay'
    || existing.provenance?.source_type !== entry.existing_source_type) return null;
  const claim = recordBodyText(incoming);
  const bound = Object.hasOwn(entry, 'existing_hash') || Object.hasOwn(entry, 'incoming_hash');
  if (!claim || entry.incoming_claim !== (bound ? claim : claim.slice(0, 160))) return null;
  if (bound && (entry.existing_hash !== existing.content_hash || entry.incoming_hash !== incoming.content_hash)) return null;
  return { existing, incoming, claim, ref: {
    conflict_id: entry.conflict_id, incoming_trace_id: incoming.trace_id,
    existing_hash: existing.content_hash, incoming_hash: incoming.content_hash, incoming_text_hash: computeTextHash(claim),
  } };
}

// 裁决先存回执，不另存一份看法。重试时核对同一次意图、原版前驱、来源和实际写出的整版。
export function viewDigest(view) {
  const ref = view.conflict_source;
  return computeTextHash(JSON.stringify([view.id, view.target_trace_id, view.view_id, view.prev_view_id ?? '',
    view.at, view.why, view.mismatch_note ?? '', view.importance, view.keep, view.tags, view.trigger_type,
    ref?.conflict_id, ref?.incoming_trace_id, ref?.existing_hash, ref?.incoming_hash, ref?.incoming_text_hash]));
}

export function matchesReceipt(entry, pair, view) {
  const receipt = entry?.resolution;
  return Boolean(pair && view?.conflict_source && receipt?.view_id && receipt.view_id === view.view_id
    && receipt.origin === 'her' && receipt.decision === 'updated_view' && entry.status === 'resolved_updated_view'
    && receipt.at === view.at && entry.existing_trace_id === view.id && view.id === view.target_trace_id
    && (receipt.note ?? '') === (view.mismatch_note ?? '')
    && Object.entries(pair.ref).every(([key, value]) => view.conflict_source[key] === value)
    && receipt.view_digest === viewDigest(view));
}

// ── 冲突启发式（本地、可解释）────────────────────────────────────────────────

const WEEKDAY_RE = /(周|星期|礼拜)([一二三四五六日天1-7])/gu;
const DAYPART_RE = /(凌晨|早上|上午|中午|下午|傍晚|晚上|半夜)/gu;
const NUMBER_RE = /(\d+(?:[.:：]\d+)?|[零一二两三四五六七八九十百]+)(?=\s*(点|号|日|月|年|岁|个|块|元|分钟|小时|天|次|人|公里|斤))/gu;
const NEGATION_RE = /(不是|没有|没|不|取消|改成|改到|推迟|提前|别|并非|其实)/u;
const CHANGE_RE = /(改成|改到|改为|换成|推迟|提前|取消|改期|其实是|不是.{0,6}而是)/u;
const STOP = new Set(['我们', '你们', '他们', '一个', '这个', '那个', '就是', '什么', '怎么', '可以', '没有', '还是', '已经', '听说', '别人', '有人', '说是', '据说']);

function contentGrams(text) {
  const out = new Set();
  const cn = String(text ?? '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
  for (let i = 0; i < cn.length - 1; i += 1) {
    const g = cn.slice(i, i + 2);
    if (!STOP.has(g)) out.add(g);
  }
  return out;
}

function factsOf(text) {
  const s = String(text ?? '');
  const pick = (re) => new Set([...s.matchAll(re)].map((m) => m[0]));
  return { weekday: pick(WEEKDAY_RE), daypart: pick(DAYPART_RE), number: pick(NUMBER_RE), negated: NEGATION_RE.test(s) };
}

function differs(a, b) {
  return a.size > 0 && b.size > 0 && ![...a].some((x) => b.has(x));
}

/**
 * 一条转述和一条亲历原迹有无字面上的冲突线索，不能据此确定是同一件事。
 * 先找共同实体、字面重合或同类时间变更，
 * 再看事实是否打架（星期 / 时段 / 数字对不上，或一边否定一边没有）。
 * @returns {{conflict:boolean, reason:string, shared:string[], score:number}}
 */
export function detectConflict(claimText, existingText, { relatedEntities = [] } = {}) {
  const a = String(claimText ?? '');
  const b = String(existingText ?? '');
  const entities = (Array.isArray(relatedEntities) ? relatedEntities : []).filter((e) => nonEmpty(e) && a.includes(e) && b.includes(e));
  const prior = contentGrams(b);
  const shared = [...contentGrams(a)].filter(g => prior.has(g));
  const fa = factsOf(a);
  const fb = factsOf(b);
  const sameFactKind = (fa.weekday.size && fb.weekday.size) || (fa.daypart.size && fb.daypart.size) || (fa.number.size && fb.number.size);
  const changeClaim = CHANGE_RE.test(a) && Boolean(sameFactKind);
  const sameTopic = entities.length > 0 || shared.length >= 2 || changeClaim;
  const score = entities.length * 3 + shared.length * 2 + (changeClaim ? 1 : 0) + (sameFactKind ? 1 : 0);
  if (!sameTopic) return { conflict: false, reason: '', shared, score };
  const reasons = [];
  if (differs(fa.weekday, fb.weekday)) reasons.push(`日子对不上（${[...fb.weekday].join('/')} vs ${[...fa.weekday].join('/')}）`);
  if (differs(fa.daypart, fb.daypart)) reasons.push(`时段对不上（${[...fb.daypart].join('/')} vs ${[...fa.daypart].join('/')}）`);
  if (differs(fa.number, fb.number)) reasons.push(`数字对不上（${[...fb.number].join('/')} vs ${[...fa.number].join('/')}）`);
  if (!reasons.length && fa.negated !== fb.negated) reasons.push('一边是肯定、一边是否定 / 改口');
  return { conflict: reasons.length > 0, reason: reasons.join('；'), shared: entities.length ? entities : shared.slice(0, 6), score };
}

// ── 缓冲区读写 ──────────────────────────────────────────────────────────────

/** 读缓冲区：latest 是 conflict_id → 当前状态（最新一行）。 */
export function readConflicts(bufferPath) {
  const latest = new Map(), warnings = [], all = [];
  if (!fs.existsSync(bufferPath)) return { latest, warnings, all };
  const immutable = ['existing_trace_id', 'incoming_trace_id', 'existing_hash', 'incoming_hash',
    'existing_source_type', 'incoming_source_type', 'incoming_claim', 'conflict_reason', 'created_at', 'match_basis'];
  let line = 0;
  for (const text of readMemoryLines(bufferPath)) {
    line++;
    if (text !== null && !text.trim()) continue;
    try {
      const value = JSON.parse(text);
      const prior = latest.get(value?.conflict_id);
      const r = value?.resolution;
      if (!nonEmpty(value?.conflict_id) || !CONFLICT_STATUSES.includes(value.status)
        || !nonEmpty(value.existing_trace_id) || !nonEmpty(value.incoming_trace_id)
        || value.existing_trace_id === value.incoming_trace_id || !nonEmpty(value.incoming_claim)
        || !Number.isSafeInteger(value.replay_cycles) || value.replay_cycles < 0
        || (prior && value.replay_cycles < prior.replay_cycles)
        || (prior && (prior.status !== 'pending_review' || immutable.some(key => value[key] !== prior[key])))
        || (value.status === 'pending_review' ? r != null : !r || r.origin !== 'her'
          || CONFLICT_DECISIONS[r.decision] !== value.status || !nonEmpty(r.at)
          || (r.note != null && !nonEmpty(r.note))
          || ((Object.hasOwn(r, 'view_id') || Object.hasOwn(r, 'view_digest'))
            && (r.decision !== 'updated_view' || !nonEmpty(r.view_id) || !validTextHash(r.view_digest))))) throw Error();
      latest.set(value.conflict_id, value);
      all.push(value);
    } catch { warnings.push({ file: CONFLICT_BUFFER_FILE, line, reason: 'invalid_conflict' }); }
  }
  if (warnings.length) latest.clear(); // 坏尾可能已经定过，不能用上一行再定一次。
  return { latest, warnings, all };
}

// “时间对不上”只是一条待核线索。两个不同原件都符合时，不按最近或最高分替她认领。
// 找到第二份就足够证明不唯一。之后可以凭她给的线索重新核对，转述不必再写。
export function selectConflict(pool, claim, { relatedEntities = [], contradictsTraceId = '' } = {}) {
  const target = String(contradictsTraceId ?? '').trim();
  let match = null;
  for (const existing of pool) {
    if (!firstHandSource(existing) || !recordBodyText(existing).trim() || (target && existing.trace_id !== target)) continue;
    const verdict = detectConflict(claim, recordBodyText(existing), { relatedEntities });
    if (!target && !verdict.conflict) continue;
    if (match) return { ambiguous: true, match: null };
    match = { existing, reason: verdict.reason || '明确指出这两份说法有出入', basis: target ? 'specified' : 'candidate' };
  }
  return { ambiguous: false, match };
}

// 只追加冲突，不重录、改写任何一份原件。调用方负责在写锁内核对原件、权限与重复登记。
export function appendConflict(file, existing, incoming, { reason, basis, now = Date.now() }) {
  if (!['specified', 'candidate', 'compared'].includes(basis) || !firstHandSource(existing)
    || incoming?.provenance?.source_type !== 'external_hearsay' || incoming.epistemic_degraded
    || existing.trace_id === incoming.trace_id || !recordBodyText(existing).trim() || !recordBodyText(incoming).trim()) {
    throw Error('冲突两侧原件无效');
  }
  const entry = {
    schema_version: CONFLICT_SCHEMA_VERSION,
    conflict_id: 'cf_' + Number(now).toString(36) + '_' + crypto.randomBytes(5).toString('hex'),
    created_at: new Date(now).toISOString(), status: 'pending_review', match_basis: basis,
    existing_trace_id: existing.trace_id, existing_source_type: existing.provenance.source_type,
    incoming_trace_id: incoming.trace_id, incoming_source_type: 'external_hearsay',
    existing_hash: existing.content_hash, incoming_hash: incoming.content_hash, incoming_claim: recordBodyText(incoming),
    conflict_reason: reason, replay_cycles: 0, required_cycles: DEFAULT_REQUIRED_CYCLES, resolution: null,
  };
  appendLine(file, entry);
  return entry;
}

/**
 * 接一条外来转述：写成 external_hearsay 原迹；和亲历原迹冲突就进缓冲区排队。
 * @param {{memoryDir?:string, characterDir?:string, claimText:string, actor?:string, relayedBy?:string, signedBy?:string, existingTraces?:object[],
 *          relatedEntities?:string[], contradictsTraceId?:string, allowTrace?:Function, visibilityContext?:object, now?:number}} input
 * @returns {{trace:object, conflicts:object[], ambiguous:boolean, view:{claim:string, label:string, isolated:boolean, overrides:false}}}
 */
export function ingestExternalClaim({
  memoryDir = '', characterDir = '', claimText = '', actor = '', relayedBy = '', signedBy = '', existingTraces = null,
  relatedEntities = [], contradictsTraceId = '', allowTrace = null, visibilityContext = DEFAULT_VISIBILITY_CONTEXT, now = Date.now(),
} = {}) {
  const dir = resolveDir({ memoryDir, characterDir });
  const claim = String(claimText ?? '').trim();
  if (!claim) throw new Error('ingestExternalClaim：转述内容是空的');
  if (claim.length > 1000 || (actor && (!nonEmpty(actor) || actor.trim().length > 40))) throw new Error('ingestExternalClaim：转述或来源备注过长或无效');
  const relay = attributionName(relayedBy);
  const signer = attributionName(signedBy);
  if ((relayedBy && !relay) || (signedBy && !signer)) {
    throw new Error('ingestExternalClaim：转述人和署名只填简短名字，不填账号或角色指代；不确定可留空');
  }
  const tracesPath = path.join(dir, 'traces.jsonl');
  const proposed = {
    created_at: new Date(now).toISOString(),
    payload: { text: claim, ...(nonEmpty(actor) ? { actor: actor.trim() } : {}) },
    provenance: {
      source_type: 'external_hearsay',
      ...(nonEmpty(actor) ? { actor: actor.trim() } : {}),
      ...(relay ? { relayed_by: relay } : {}),
      ...(signer ? { signed_by: signer } : {}),
    },
    epistemic: { claim_level: 'observed_utterance' },
    privacy_domain: 'shared_with_owner',
  };
  const gate = createVisibilityGate(loadSovereigntyForMemoryDir(dir));
  if (gate.state.warnings.length || !gate.isVisible(proposed, visibilityContext) || (allowTrace && !allowTrace(proposed))) {
    throw Object.assign(Error('这份转述当前不宜重录'), { code: 'CLAIM_BLOCKED' });
  }
  const originals = Array.isArray(existingTraces) ? existingTraces : readTracesWithIntegrityCheck(tracesPath).records;
  const pool = gate.filterVisibleRecords(originals, visibilityContext);
  const trace = appendTrace(tracesPath, proposed, { flush: !process.permission });

  const { match, ambiguous } = selectConflict(pool, claim, { relatedEntities, contradictsTraceId });
  const conflicts = [];
  if (match) {
    try {
      conflicts.push(appendConflict(path.join(dir, CONFLICT_BUFFER_FILE), match.existing, trace, { ...match, now }));
    } catch { throw Object.assign(Error('转述已保存，冲突登记未核回'), { code: 'CONFLICT_PENDING', traceId: trace.trace_id }); }
  }
  return {
    trace, conflicts, ambiguous,
    view: { claim: `${HEARSAY_LABEL}${claim}`, label: HEARSAY_LABEL, isolated: true, overrides: false },
  };
}

/** 静默期重放推进一轮（满 required_cycles 后标 ready_for_her_review）。追加新行，不改旧行。 */
export function advanceConflictCycle(bufferPath, conflictId, { now = Date.now() } = {}) {
  const current = readConflicts(bufferPath).latest.get(String(conflictId ?? ''));
  if (!current) throw new Error(`advanceConflictCycle：没有这条冲突：${conflictId}`);
  if (current.status !== 'pending_review') return current;
  const cycles = Number(current.replay_cycles || 0) + 1;
  const next = {
    ...current,
    updated_at: new Date(now).toISOString(),
    replay_cycles: cycles,
    ready_for_her_review: cycles >= Number(current.required_cycles || DEFAULT_REQUIRED_CYCLES),
  };
  appendLine(bufferPath, next);
  return next;
}

/**
 * 她来定论。origin 必须是 'her'——模块没有资格替她裁决哪个是真的。
 * 不管怎么定，L1 原迹都不改；采纳新说法时返回一个「去追加看法年轮」的下一步。
 * @param {{conflictId:string, origin:string, decision:'keep_existing'|'updated_view'|'dismiss', note?:string, now?:number}} input
 */
export function resolveConflict(bufferPath, { conflictId, origin, decision, note = '', receipt = null, now = Date.now() } = {}) {
  if (origin !== 'her') throw new Error(`resolveConflict：只有她能定论（origin 必须是 her，收到 ${String(origin)}）`);
  if (typeof note !== 'string' || note.trim().length > 160) throw Error('resolveConflict：理由限 160 字');
  if (receipt && (decision !== 'updated_view' || !nonEmpty(receipt.view_id) || !validTextHash(receipt.view_digest))) {
    throw Error('resolveConflict：判断回执无效');
  }
  const status = typeof decision === 'string' && Object.hasOwn(CONFLICT_DECISIONS, decision) && CONFLICT_DECISIONS[decision];
  if (!status) throw new Error(`resolveConflict：decision 只能是 ${Object.keys(CONFLICT_DECISIONS).join(' / ')}`);
  const current = readConflicts(bufferPath).latest.get(String(conflictId ?? ''));
  if (!current) throw new Error(`resolveConflict：没有这条冲突：${conflictId}`);
  if (current.status !== 'pending_review') throw new Error(`resolveConflict：这条已经定论过了（${current.status}）`);
  const next = {
    ...current,
    updated_at: new Date(now).toISOString(),
    status,
    resolution: { origin: 'her', decision, at: new Date(now).toISOString(), ...(nonEmpty(note) ? { note: note.trim() } : {}),
      ...(receipt ? { view_id: receipt.view_id, view_digest: receipt.view_digest } : {}) },
  };
  appendLine(bufferPath, next);
  return {
    entry: next,
    nextStep: decision === 'updated_view'
      ? { tool: 'memory_judge', target: current.existing_trace_id, hint: '原来那条亲历记忆不会被改；想记下「现在我这样看」，就对它追加一条看法（trigger_type: mismatch_reappraisal，写上 mismatch_note）。' }
      : null,
  };
}

/** 某条原迹相关的、还没定论的冲突（检索渲染时给转述打标记用）。 */
export function pendingConflictsFor(bufferPath, traceIds) {
  const wanted = new Set((Array.isArray(traceIds) ? traceIds : [traceIds]).filter(nonEmpty));
  const out = [];
  if (!wanted.size || !bufferPath || !fs.existsSync(bufferPath)) return out;
  for (const entry of readConflicts(bufferPath).latest.values()) {
    if (entry.status === 'pending_review' && (wanted.has(entry.existing_trace_id) || wanted.has(entry.incoming_trace_id))) out.push(entry);
  }
  return out;
}
