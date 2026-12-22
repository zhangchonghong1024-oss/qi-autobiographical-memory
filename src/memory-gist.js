/**
 * L2 梗概层 + 无损穿透（记忆 v2.1 Step 3，2026-12-05）
 *
 * ── 为什么 ──────────────────────────────────────────────────────────────────
 * 人记事有两条轨：一条是「那阵子大概是什么样」的梗概，一条是「那天具体发生了什么」的原迹。
 * 梗概越写越精简是正常的，但它绝不能吞掉原迹——十年后她只记得「那段时间常去海边」，
 * 也要能顺着指针找回「左手边掉漆的那个铁盒」。
 *
 * ── 三条硬规矩 ──────────────────────────────────────────────────────────────
 *   1. 每条梗概必须带非空 trace_refs（指向 L1 traces.jsonl 或老档案 memory-card-full.jsonl 的 id）；
 *   2. 同一个 gist_id 改版 = 追加一行、version + 1，旧版本永远留着（不覆写）；
 *   3. 穿透读出的原迹一律先过 VisibilityGate；找不到的、被改过的，显式标 epistemic_degraded
 *      并列进 brokenRefs——不丢、不编。梗概里的推演补全（inferred_segments）渲染时明确标出来。
 *
 * 文件：<角色>/memory/gists.jsonl（append-only；本文件是唯一写者）。路径全部由调用方传入。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_VISIBILITY_CONTEXT, createVisibilityGate, emptySovereigntyState, readJsonlWithWarnings, isRecalled, visibilityStateCurrent,
} from './memory-sovereignty.js';
import { recordedInstant } from './memory-view-chain.js';
import { sendLabel, QQ_ORIGIN, validStoredReplies } from './memory-tape-fields.js';
import { archiveSource, dialogueProof, memoryReferenceKey, sourceVisibility, traceSource, turnReader, readTurnBatch } from './memory-source-cache.js';
import { legacyReferences, reflectionReader } from './memory-archive-query.js';
import { hearsayPrefix } from './memory-conflict-buffer.js';
import { appendMemoryLine, displayAttributionName as attributionName, uncertainSpeaker, readTracesWithIntegrityCheck, recordBodyText,
  hearsayAttribution } from './memory-trace.js';

export const GIST_SCHEMA_VERSION = '2.1';
export const GISTS_FILE = 'gists.jsonl';
export const GIST_LEVELS = Object.freeze(['general_event', 'lifetime_period']);
export const GIST_PERSPECTIVES = Object.freeze(['first_person_immersed', 'third_person_reflective']);
export const INFERRED_FILL_MARK = '[INFERRED_FILL: 以下细节系基于轮廓的推演补全，非确凿原迹]';

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function newGistId() {
  return `gs_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

// 无法确认版次时只留维护用原行。末行不完整不能擅自把更早一版当成今天的说法。
export function readGists(gistsPath) {
  const { rows, warnings, missing } = readJsonlWithWarnings(gistsPath, GISTS_FILE);
  const all = [];
  const latest = new Map();
  const ambiguous = new Set();
  let unknown = warnings.at(-1)?.line ?? 0;
  const positions = new Map();
  for (const { line, value } of rows) {
    const id = value.gist_id;
    if (!nonEmptyString(id)) {
      warnings.push({ file: GISTS_FILE, line, reason: 'gist_rejected: 缺 gist_id' });
      unknown = Math.max(line, unknown);
      continue;
    }
    all.push(value);
    if (!Number.isSafeInteger(value.version) || value.version < 1 || value.version <= (latest.get(id)?.version ?? 0)) {
      ambiguous.add(id);
      warnings.push({ file: GISTS_FILE, line, reason: 'gist_rejected: 版次不唯一或顺序异常' });
      continue;
    }
    positions.set(id, line);
    latest.set(id, value);
  }
  for (const [id, g] of latest) {
    if (ambiguous.has(id) || positions.get(id) < unknown || g.history_only) latest.delete(id);
  }
  return { all, latest, ambiguous, warnings, missing };
}

// 草案正文里的引用只负责回看。模型看过的其他原迹也可能影响概括，单独保留依赖，绝不作为引用展开。
function linkedDigest(records, version) {
  const rows = records.map(r => [r.trace_id, version === 1 ? r.content_hash : memoryReferenceKey(r)]);
  return 'sha256:' + crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

export function draftInputs(records) {
  return { refs: records.map(r => r.trace_id), version: 2, hash: linkedDigest(records, 2) };
}

export function draftInputsVisible(inputs, byTrace, gate, context = DEFAULT_VISIBILITY_CONTEXT) {
  if (gate.state.warnings?.length || !Array.isArray(inputs?.refs) || !inputs.refs.length) return false;
  const version = inputs.version === undefined ? 1 : inputs.version;
  if (![1, 2].includes(version) || new Set(inputs.refs).size !== inputs.refs.length) return false;
  const records = inputs.refs.map(id => byTrace.get(id));
  return records.every(r => r && !r.epistemic_degraded && r.privacy_domain === 'shared_with_owner' && gate.isVisible(r, context))
    && linkedDigest(records, version) === inputs.hash;
}

// 只绑定新写入时确实读过的原件。已有梗概补标签不改其来源，也不给旧指针追签。
function bindGist(gist, existing, records) {
  if (existing?.trace_keys !== undefined) {
    if (JSON.stringify(existing.trace_refs) !== JSON.stringify(gist.trace_refs)) {
      throw new Error('appendGist：已绑定原件的梗概不能悄悄改换引用');
    }
    gist.trace_keys = existing.trace_keys;
  } else if (!existing && records) {
    const unique = new Map();
    for (const r of records) unique.set(r.trace_id, unique.has(r.trace_id) ? null : r);
    gist.trace_keys = gist.trace_refs.map(id => {
      const source = unique.get(id);
      const key = !source?.epistemic_degraded && memoryReferenceKey(source);
      if (!key) throw new Error('appendGist：原件不能唯一核对');
      return key;
    });
  }
}

/** 校验一条梗概的结构。 */
export function validateGist(gist) {
  const errors = [];
  if (!gist || typeof gist !== 'object') return { ok: false, errors: ['梗概不是对象'] };
  if (!Array.isArray(gist.trace_refs) || !gist.trace_refs.length || gist.trace_refs.some((ref) => !nonEmptyString(ref))) {
    errors.push('trace_refs 必须是非空字符串数组（梗概必须能回到原迹）');
  }
  if (!GIST_LEVELS.includes(gist.level)) errors.push(`level 只能是 ${GIST_LEVELS.join(' / ')}`);
  if (!GIST_PERSPECTIVES.includes(gist.perspective)) errors.push(`perspective 只能是 ${GIST_PERSPECTIVES.join(' / ')}`);
  if (!nonEmptyString(gist.summary)) errors.push('summary 不能为空');
  if (gist.inferred_segments !== undefined
    && (!Array.isArray(gist.inferred_segments) || gist.inferred_segments.some((s) => typeof s !== 'string'))) {
    errors.push('inferred_segments 必须是字符串数组');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 追加一条梗概。传已有 gist_id = 出新版本（version + 1，旧版本保留）；不传 = 新建。
 * @returns {object} 实际落盘的那一版
 */
export function appendGist(gistsPath, input = {}, options) {
  if (!gistsPath) throw new Error('appendGist：缺 gistsPath');
  const src = input && typeof input === 'object' ? input : {};
  const id = nonEmptyString(src.gist_id) ? src.gist_id.trim() : newGistId();
  const book = nonEmptyString(src.gist_id) ? readGists(gistsPath) : null;
  const existing = book?.latest.get(id);
  if (existing?.retired || book?.ambiguous.has(id) || (!existing && book?.all.some(g => g.gist_id === id))) {
    throw new Error('appendGist：梗概已停用或当前版次无法确认');
  }
  const gist = {
    schema_version: GIST_SCHEMA_VERSION,
    gist_id: id,
    version: existing ? Number(existing.version || 0) + 1 : 1,
    created_at: new Date().toISOString(),
    level: src.level,
    perspective: src.perspective,
    summary: typeof src.summary === 'string' ? src.summary.trim() : src.summary,
    trace_refs: Array.isArray(src.trace_refs) ? src.trace_refs.map((ref) => (typeof ref === 'string' ? ref.trim() : ref)) : src.trace_refs,
  };
  // 补标签和续版都不能把原始依赖抹掉。
  if (existing?.draft_inputs || src.draft_inputs) gist.draft_inputs = existing?.draft_inputs ?? src.draft_inputs;
  if (!existing && options?.adoptionKey !== undefined) {
    if (!/^sha256:[0-9a-f]{64}$/.test(options.adoptionKey)) throw new Error('采纳校验值无效');
    gist.adoption_key = options.adoptionKey;
  }
  if (nonEmptyString(src.lifetime_period)) gist.lifetime_period = src.lifetime_period.trim();
  if (nonEmptyString(src.compressed_thought)) gist.compressed_thought = src.compressed_thought.trim();
  if (Array.isArray(src.inferred_segments) && src.inferred_segments.length) gist.inferred_segments = src.inferred_segments;
  // Step 6：静默期巩固补上的「关联的词」（来自她的词典），只是标签，不是原文
  if (Array.isArray(src.related_entities) && src.related_entities.length) {
    gist.related_entities = [...new Set(src.related_entities.filter(nonEmptyString).map((e) => e.trim().slice(0, 40)))].slice(0, 12);
  }
  const verdict = validateGist(gist);
  if (!verdict.ok) throw new Error(`appendGist：梗概不合法——${verdict.errors.join('；')}`);
  bindGist(gist, existing, options?.sourceRecords);
  fs.mkdirSync(path.dirname(gistsPath), { recursive: true });
  appendMemoryLine(gistsPath, gist, options);
  return gist;
}

// 同一批梗概只读一遍依据。旧档没有逐句校验，不用它补齐损坏的 L1，也不在同号中任选一份。
export function gistReader(gists, options = {}) {
  const { sovereigntyState } = options;
  const read = prepareReader(gists, options);
  return gist => {
    const result = read(gist);
    return visibilityStateCurrent(sovereigntyState) ? result : emptyDrill();
  };
}

// 搜索排名必须先过滤整批梗概。只在交付整批可见内容前核一次来源，不能逐条重扫文件。
export function visibleGistBodies(all, traceById, legacyArchivePath, gate, context) {
  const read = prepareReader(all, { traceById, legacyArchivePath, sovereigntyState: gate.state, context });
  const visible = [], bodies = [], complete = [];
  for (const g of all) {
    if (g.retired || (g.draft_inputs !== undefined && !draftInputsVisible(g.draft_inputs, traceById, gate, context))) continue;
    const d = read(g);
    if (!d.found || d.withheld) continue;
    if (d.summary_withheld) {
      const body = d.traces.filter(t => !t.epistemic_degraded).map(t => t.text).join(' ');
      if (!body) continue;
      bodies.push(body);
    } else {
      complete.push(g);
      bodies.push([g.summary, g.compressed_thought, g.lifetime_period].join(' '));
    }
    visible.push(g);
  }
  if (!visibilityStateCurrent(gate.state)) throw Error('检索梗概期间，原件或权限发生变化');
  return { visible, bodies, complete };
}

function prepareReader(gists, {
  tracesPath = '', legacyArchivePath = '', sovereigntyState = null, context = DEFAULT_VISIBILITY_CONTEXT,
  traceRecords = null, traceById = null, withTurnOrder = false,
}, batch) {
  const state = sovereigntyState ?? emptySovereigntyState();
  const gate = createVisibilityGate(state);
  const byTrace = traceById instanceof Map ? traceById : new Map();
  if (!(traceById instanceof Map)) {
    const records = Array.isArray(traceRecords) ? traceRecords : readTracesWithIntegrityCheck(tracesPath).records;
    for (const r of records) if (nonEmptyString(r?.trace_id)) {
      byTrace.set(r.trace_id, byTrace.has(r.trace_id) ? null : r);
    }
  }
  const refs = new Set();
  for (const g of gists) if (Array.isArray(g?.trace_refs)) for (const ref of g.trace_refs) refs.add(ref);
  let legacy;
  try { legacy = legacyReferences(legacyArchivePath, refs); } catch { legacy = null; }
  const proof = batch ?? turnReader(tracesPath, gate, context);
  const reflection = reflectionReader(tracesPath, gate, context);
  return (gist) => resolveGist(gist, byTrace, legacy, gate, context, withTurnOrder, proof, reflection);
}

function emptyDrill() {
  return { found: false, gist: null, withheld: false, traces: [], hiddenCount: 0, brokenRefs: [], epistemic_degraded: false, inferred_segments: [] };
}

export function drillDownGist(gistOrId, options = {}) {
  const { gistsPath = '', version } = options;
  let gist = gistOrId;
  if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) return emptyDrill();
  if (typeof gistOrId === 'string') {
    const id = gistOrId.trim();
    const book = readGists(gistsPath);
    if (book.ambiguous.has(id)) return emptyDrill();
    gist = version === undefined ? book.latest.get(id) : book.all.find(g => g.gist_id === id && g.version === version);
    if (gist && options.withTurnOrder && nonEmptyString(options.replyQuote) && options.sovereigntyState &&
        options.context === DEFAULT_VISIBILITY_CONTEXT && options.tracesPath && options.legacyArchivePath &&
        !options.traceRecords && !options.traceById) {
      const result = linkedQuotes(book, gist, options);
      return visibilityStateCurrent(options.sovereigntyState) ? result : emptyDrill();
    }
  }
  if (!gist || (version !== undefined && gist.version !== version)) return emptyDrill();
  return gistReader([gist], options)(gist);
}

// 只从一个当前事件回到同一份原件。缺校验的旧版仍可查现存句位，不能用来连两段。
// 同号的旧版只作排除用，不能绕开当前版。绑定历史若自相矛盾，不猜应以哪一份为准。
function dialogueGists(book, wanted = null) {
  const changed = new Set();
  for (const g of book.all) {
    const head = book.latest.get(g.gist_id);
    if (!head || head === g || (wanted && !wanted.has(head.trace_refs?.[0]))) continue;
    if (!Array.isArray(g.trace_refs) || g.trace_refs.length !== 1 || g.trace_refs[0] !== head.trace_refs?.[0] ||
        (g.trace_keys !== undefined && (!Array.isArray(g.trace_keys) || g.trace_keys.length !== 1)) ||
        g.trace_keys?.[0] !== head.trace_keys?.[0]) changed.add(g.gist_id);
  }
  return recordedGists(book, Infinity).map(row => row.g).filter(g =>
    !changed.has(g.gist_id) && g.level === 'general_event' && g.perspective === 'first_person_immersed' &&
    Array.isArray(g.trace_refs) && g.trace_refs.length === 1 && (!wanted || wanted.has(g.trace_refs[0])) &&
    validateGist(g).ok && /^gs_[a-z0-9]{1,16}_[a-f0-9]{12}$/.test(g.gist_id));
}

// 本次核原话才查一次。只给另一版可见梗概的查阅位置，不把另一段当成本段的内容。
// 页码还要绑定双方原件。既不对外显示原件摘要，也不把这组位置存回记忆。
const replyVersions = new WeakMap();
const receiptKeys = new WeakMap();
function linkedQuotes(book, gist, options) {
  const { replyQuote: quote, tracesPath, legacyArchivePath } = options;
  const { records, corrupted } = readTracesWithIntegrityCheck(tracesPath);
  const docs = { ...options, traceRecords: records };
  const answer = prepareReader([gist], docs)(gist);
  const [current] = answer.traces;
  if (answer.traces.length !== 1 || current.citationStatus !== 'checked' || answer.summary_withheld ||
      book.warnings.length || corrupted.length || options.sovereigntyState.warnings?.length ||
      book.latest.get(gist.gist_id) !== gist) return answer;

  const here = records.find(r => r.trace_id === current.trace_id);
  const box = here?.payload;
  if (!box?.turns?.some(t => t.message_id && t.text.includes(quote))) return answer;
  // 同号在同一账号、同一私聊内必须唯一。不可见或未绑定的一份也不能让另一份被冒认。
  const turns = new Map(), pairs = [];
  for (const r of records) {
    const p = r.payload;
    if (p?.qq_scope !== box.qq_scope || p.conversation_key !== box.conversation_key || !Array.isArray(p.turns)) continue;
    if ((p.qqScope !== undefined && p.qqScope !== box.qq_scope) ||
        (p.conversationKey !== undefined && p.conversationKey !== box.conversation_key)) return answer;
    for (const [i, t] of p.turns.entries()) if (t?.message_id !== undefined) {
      const id = t.message_id;
      if (typeof id !== 'string' || typeof t.at !== 'string') return answer;
      turns.set(id, turns.has(id) ? null : { r, t, i });
    }
  }
  for (const from of turns.values()) {
    if (!from) continue;
    const { message_id, reply_to_message_id: one, reply_to_message_ids: many, reply_incomplete: gap } = from.t;
    if (gap !== undefined || !validStoredReplies({ messageId: message_id, replyToMessageId: one, replyToMessageIds: many })) continue;
    for (const id of many ?? (one ? [one] : [])) {
      const to = turns.get(id);
      if (!to || from.r === to.r || (from.r !== here && to.r !== here)) continue;
      const outgoing = from.r === here;
      const [local, remote] = outgoing ? [from, to] : [to, from];
      if (local.t.text.includes(quote) && Date.parse(to.t.at) < Date.parse(from.t.at)) {
        pairs.push({ local, remote, outgoing });
      }
    }
  }
  if (!pairs.length || archiveSource(legacyArchivePath)?.incomplete) return answer;
  const wanted = new Set([here.trace_id, ...pairs.map(p => p.remote.r.trace_id)]);
  const byTrace = new Map();
  for (const g of dialogueGists(book, wanted)) {
    if (!Array.isArray(g.trace_keys) || g.trace_keys.length !== 1) continue;
    const id = g.trace_refs[0];
    byTrace.set(id, byTrace.has(id) ? null : g);
  }
  if (byTrace.get(here.trace_id) !== gist) return answer;
  const read = prepareReader([...byTrace.values()].filter(Boolean), docs);
  const checked = new Map(), keys = new Set([gist.trace_keys[0]]);
  for (const { local, remote, outgoing } of pairs) {
    const g = byTrace.get(remote.r.trace_id);
    if (!g) continue;
    if (!checked.has(g)) {
      const other = read(g);
      checked.set(g, !other.summary_withheld && !other.withheld && other.traces.length === 1 &&
        other.traces[0].citationStatus === 'checked');
    }
    if (!checked.get(g)) continue;
    const point = { outgoing, id: g.gist_id, version: g.version, line: remote.i + 1 };
    (current.order[local.i].elsewhere ??= []).push(point);
    keys.add(g.trace_keys[0]);
  }
  if (keys.size > 1) replyVersions.set(answer, [...keys].sort());
  return answer;
}

// 仅在这条过闸的原迹内核对。局部句序、时间与明确引用是三件事。
// 不向检索层转交账号、会话、消息号、原始时刻或缺口的方向，也不从姓名、正文和相邻关系猜引用。
function conversationOrder(r, { view, times: receiptTimes }, bound) {
  const layout = view.turnLayout;
  const { turns, message_count: count } = r.payload ?? {};
  const { slots, times, scoped, canonical } = view.fromReceipts
    ? { times: receiptTimes } : dialogueProof(r, layout);
  if (!times) return {};
  const linked = !view.fromReceipts && bound && scoped && canonical && slots.size > 0;
  const order = Array.from({ length: count }, () => ({}));
  const following = [null, null];
  let gapAhead = false;
  for (let i = count - 1; i >= 0; i--) {
    const t = turns?.[i];
    // 遇到未署名的一句，不能知道首次换人在哪里。保留句位、原话和明确引用。
    const self = layout[i].self;
    if (self === null) {
      following.fill(null);
      gapAhead = order[i].uncertain = true;
    } else {
      const next = following[Number(!self)];
      if (times[i] === times[i - 1] || times[i] === times[i + 1] ||
          (next !== null && (times[next] === times[next + 1] || times[next] === times[next - 1]))) order[i].tied = true;
      else if (next === null && gapAhead) order[i].uncertain = true;
      else order[i].next = next === null ? null : next + 1;
      following[Number(self)] = i;
    }
    if (layout[i].excerpt || t?.text_hash || t?.original_text_hash) order[i].excerpt = true;
    if (!linked) continue;
    const { message_id: id, reply_to_message_id: one, reply_to_message_ids: many, reply_incomplete: gap } = t;
    if (slots.get(id) !== i || !validStoredReplies({
      messageId: id, replyToMessageId: one, replyToMessageIds: many, replyIncomplete: gap,
    })) continue;
    const matched = [];
    for (const ref of many ?? (one ? [one] : [])) {
      const j = slots.get(ref);
      if (j >= 0 && j < i && times[j] < times[i]) matched.push(j + 1);
    }
    if (matched.length) order[i].cites = matched;
  }
  const citationStatus = view.fromReceipts ? (bound ? 'receipts' : 'old_receipts')
    : !bound ? 'unbound' : !scoped ? 'unscoped' : !canonical ? 'invalid' : !slots.size ? 'no_ids' : 'checked';
  return { order, citationStatus };
}

function resolveGist(gist, byTrace, legacy, gate, context, withTurnOrder, proof, reflection) {
  if (!Array.isArray(gist?.trace_refs) || !gist.trace_refs.length || !gist.trace_refs.every(nonEmptyString)
    || !Number.isSafeInteger(gist.version) || gist.version < 1
    || !gate.isVisible({ id: gist.gist_id }, context)) return emptyDrill();
  const minimal = { gist_id: gist.gist_id, version: gist.version, level: gist.level };
  const brokenRefs = [];
  const found = [];
  let hidden = 0;
  const keys = gist.trace_keys;
  if (keys !== undefined && (!Array.isArray(keys) || keys.length !== gist.trace_refs.length
      || new Set(gist.trace_refs).size !== keys.length)) return emptyDrill();
  for (const [i, ref] of [...new Set(gist.trace_refs)].entries()) {
    // 按编号收起后，文件中即便已没有这条，也不在断链提示里暴露编号。
    if (!gate.isVisible({ trace_id: ref }, context)) { hidden++; continue; }
    const l1 = byTrace.has(ref);
    if (!legacy || (l1 && legacy.has(ref)) || (l1 ? byTrace.get(ref) === null : legacy.get(ref) === null)) {
      brokenRefs.push({ ref, reason: 'unresolved' });
      continue;
    }
    const hit = l1 ? byTrace.get(ref) : legacy.get(ref);
    if (!hit) brokenRefs.push({ ref, reason: 'missing' });
    else if (!gate.isVisible(hit, context)) hidden++;
    else if (keys && (!keys[i] || memoryReferenceKey(hit) !== keys[i])) brokenRefs.push({ ref, reason: 'changed' });
    else found.push(hit);
  }
  const visible = gate.filterVisibleRecords(found, context ?? DEFAULT_VISIBILITY_CONTEXT);
  const hiddenCount = found.length - visible.length + hidden;
  // 撤回的内容仍按原来的主权规则过闸。她显式回看时标出整段的状态，不猜是哪句话或谁改了主意。
  const hasRecall = r => context?.origin === 'her_explicit_unseal' && isRecalled(r, gate.state);
  const stamps = [];
  const traces = visible.map((r) => {
    if (r.epistemic_degraded) {
      brokenRefs.push({ ref: r.trace_id, reason: 'tampered_or_invalid' });
      return { trace_id: r.trace_id, epistemic_degraded: true };
    }
    const read = proof(r);
    if (read.key) stamps.push(read.key);
    return {
      trace_id: r.trace_id, layer: r.legacy_raw ? 'legacy' : 'l1',
      ...(hasRecall(r) && { includes_recall: true }),
      created_at: r.legacy?.created_at_known === false ? null : r.created_at,
      ...(r.event_span?.start_at ? { event_start: r.event_span.start_at, event_end: r.event_span.end_at } : {}),
      text: recordBodyText(r), ...read.view, ...reflection(r), ...hearsayAttribution(r),
      ...(withTurnOrder && conversationOrder(r, read, Boolean(keys))),
      source_type: r.provenance?.source_type ?? null,
      ...(Array.isArray(r.payload?.speakers) && r.payload.speakers.length ? { speakers: r.payload.speakers.slice() } : {}),
    };
  });
  const withheld = !traces.length && hiddenCount > 0 && !brokenRefs.length;
  const inputsHidden = gist.draft_inputs !== undefined && !draftInputsVisible(gist.draft_inputs, byTrace, gate, context);
  // 旧引用不一定列全。每个派生字段都可能原样带出已经撤回或真删的那句话。
  const derived = [gist.summary, gist.compressed_thought, gist.lifetime_period,
    ...(Array.isArray(gist.inferred_segments) ? gist.inferred_segments : []),
    ...(Array.isArray(gist.related_entities) ? gist.related_entities : [])]
    .filter(nonEmptyString).map(text => ({ id: gist.gist_id, text }));
  const partial = !withheld && (hiddenCount > 0 || Boolean(gist.retired) || inputsHidden || brokenRefs.length > 0
    || !nonEmptyString(gist.summary) || !derived.every(item => gate.isVisible(item, context)));
  const derivedRecall = !withheld && !partial && derived.some(hasRecall);
  // 只有来源完整的梗概才给派生内容。词典标签是整理时的中间结果，不向读者转交旧标签或生成依赖。
  const inferred = withheld || partial || !Array.isArray(gist.inferred_segments) ? [] : gist.inferred_segments.filter(nonEmptyString);
  const publicGist = withheld
    ? { ...minimal, withheld: true }
    : partial
      ? { ...minimal, summary: '', compressed_thought: '', inferred_segments: [], summary_withheld: true,
          trace_refs: traces.filter(t => !t.epistemic_degraded).map(t => t.trace_id) }
      : { ...minimal, schema_version: gist.schema_version, perspective: gist.perspective, created_at: gist.created_at,
          summary: gist.summary, trace_refs: gist.trace_refs.slice(),
          ...(nonEmptyString(gist.compressed_thought) && { compressed_thought: gist.compressed_thought }),
          ...(nonEmptyString(gist.lifetime_period) && { lifetime_period: gist.lifetime_period }),
          ...(inferred.length && { inferred_segments: inferred.slice() }) };
  const result = {
    found: true, gist: publicGist, withheld, summary_withheld: partial,
    ...(derivedRecall && { derived_recall: true }),
    ...((derivedRecall || traces.some(t => t.includes_recall) ||
      (!withheld && !partial && gist.draft_inputs?.refs?.some(id => hasRecall(byTrace.get(id)))))
      && { includes_recall: true }),
    ...(!withheld && !partial && gist.draft_inputs?.refs?.some(id => byTrace.get(id)?.provenance?.source_type === 'external_hearsay')
      && { includes_relay: true }),
    traces, hiddenCount, brokenRefs, epistemic_degraded: brokenRefs.length > 0, inferred_segments: inferred,
  };
  if (stamps.length) receiptKeys.set(result, stamps);
  return result;
}

// 与关键词检索用同一个本地日历。时段是记录标注的事件范围，不能推成转述中每个细节的发生时间。
export function memoryDay(value) {
  const d = new Date(Date.parse(String(value ?? '')));
  if (!Number.isFinite(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
}

function when(t) {
  const start = memoryDay(t.event_start), end = memoryDay(t.event_end);
  const recorded = memoryDay(t.created_at);
  const span = !start ? '' : (end && Date.parse(t.event_end) < Date.parse(t.event_start)) ? '时段待核'
    : '事件 ' + start + (end && start !== end ? ' 至 ' + end : '');
  return [span, recorded ? '记入 ' + recorded : '记入日期不详'].filter(Boolean).join(' · ');
}

// 只把有校验的结构化轮次当作说话人边界。正文里的“我：”、换行、引文都只是该句的内容。
function evidenceParts(trace) {
  const text = String(trace.text ?? '');
  if (trace.epistemic_degraded || !text) return [];
  const relay = hearsayPrefix(trace);
  if (relay) return [{ label: relay, text, kind: '转述/待核' }];
  if (trace.source_type === 'first_hand_internal' && trace.reflection) {
    const { role, end, bound, shortened, offset = 0 } = trace.reflection;
    const name = role === 'self' ? '你自己' : role === 'owner' ? '主人' : '';
    // 窗口截去开头时，原来的分界位置已经无效。不能把自己的理由当成了别人的话。
    if (trace.excerpt && name && Number.isSafeInteger(end) && end >= 4 && offset >= end) {
      return [{ label: '【你当时的深思节选·现在是否采信另核】', text, kind: '当时的深思记录' }];
    }
    if (offset || !name || !Number.isSafeInteger(end) || end < 4 || end >= text.length ||
        !text.startsWith('对「') || !text.startsWith('」想了很久', end - 1)) {
      return [{ label: trace.excerpt ? '【当时的深思节选·引文边界待核】' : '【当时的深思·所引卡片署名待核】',
        text, kind: '当时的深思记录' }];
    }
    const basis = bound ? '写入时留有署名' : '据现存热卡与早档核对';
    return [
      { label: '【当时所引卡片' + (shortened ? '摘录' : '') + '·卡片署名为' + name + '·' + basis + '，未逐句核实】',
        text: text.slice(2, end - 1), kind: '深思所引卡片' },
      { label: '【你当时的深思·现在是否采信另核】', text: text.slice(end), kind: '当时的深思记录' },
    ];
  }
  if (trace.source_type === 'first_hand_dialogue' && trace.turnLayout?.length) {
    const parts = [];
    let offset = 0;
    for (const turn of trace.turnLayout) {
      if (offset + turn.prefix >= text.length) break; // 检索摘要可能截在下一个说话人的名字中间
      const name = attributionName(text.slice(offset, offset + turn.prefix - 1));
      const pending = uncertainSpeaker(turn, name);
      const sent = turn.self && !pending ? sendLabel(turn.qq_send) || ((trace.qqDialogue || trace.fromReceipts) ? QQ_ORIGIN : '') : '';
      const label = pending || sent || (turn.self ? '自己当时说' : '对方说' + (name && !['他','她','对方','他说','她说'].includes(name) ? '「' + name + '」' : ''));
      const kind = pending ? '署名待核的发言' : sent || (turn.self ? '自己的发言' : '对方的发言');
      parts.push({ label, kind, ...(sent && { sendLabel: sent }), role: pending ? 'unknown' : turn.self ? 'self' : 'other',
        text: text.slice(offset + turn.prefix, offset + turn.length), excerpt: turn.excerpt });
      offset += turn.length + 1;
    }
    if (parts.length) return parts;
  }
  const kind = ({
    first_hand_dialogue: '对话·未核实逐句身份',
    first_hand_internal: '当时的内在记录',
    recoded_inference: '推断/待核',
    shared_agreement: '共同约定记录',
    legacy_unclassified: '旧档·来源未分类',
  })[trace.source_type] ?? '来源待核';
  return [{ label: '【' + kind + '】', kind, text }];
}

// 原文用可逆的引号包起来，不能换行伪装成另一条原迹或标题。
export function quotedEvidence(text) {
  return JSON.stringify(String(text)).replace(/[\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function receiptLabel(row) {
  return row?.fromReceipts ? (row.receiptTies ? '【收件核回，同刻先后待核，回复指向不明】' : '【收件核回，回复指向不明】') : '';
}

export function traceExcerpt(row) {
  return receiptLabel(row) + evidenceParts(row).map(p => p.label + ' ' + quotedEvidence(p.text)).join(' / ');
}

// 只核对同一段内的逐字出现，不能把两人各说半句拼成证据，也不以“说过”推成“相信或答应过”。
function quoteReport(segments, query) {
  const hits = segments.filter(s => s.text?.includes(query));
  const kinds = [...new Set(hits.map(s => s.kind))];
  if (!kinds.length) return '【逐字核对】可见段落内没找到这串字。不能据此断定没说过。';
  return '【逐字核对】出现位置有' + kinds.join('、') + '。只证明这些字出现过，可能是引用或否定。';
}

// 只在命中的对话段加句序。同一原迹的其他句也保留，防止从两条发言中间剪掉订正。
function localContext(parts, { order, citationStatus }, number, whenText, quote) {
  if (!quote || order?.length !== parts.length || !parts.some(p => p.text.includes(quote))) return;
  const tag = '【原迹 ' + number + '】';
  const note = {
    old_receipts: '旧梗概未绑定。逐句由收件核回，不能确定回复了哪句。',
    receipts: '逐句由收件核回，不能确定回复了哪句。',
    no_ids: '本段没有消息编号，只核发言顺序，回复指向不明。',
    unbound: '旧梗概没有原件校验值，只核现存发言顺序，回复指向不明。',
    unscoped: '缺少账号依据，只核本段发言顺序，回复指向不明。',
    invalid: '消息编号待核，只列发言顺序，回复指向不明。',
    checked: order.some(p => p.elsewhere) ? '只列可核引用，另一段可用编号和版次另查。' : '引用只列本段可核的部分，未列处仍待核。',
  }[citationStatus] ?? '只列发言，回复指向待核。';
  const rows = [{ label: tag + note + '换人只表示先后。都不能证明已读、理解或同意。' }];
  for (const [i, p] of parts.entries()) {
    const { next, tied, uncertain, cites = [], excerpt } = order[i];
    const here = tag + '第' + (i + 1) + '句';
    let label = tag + whenText + ' · 第' + (i + 1) + '句';
    if (p.text.includes(quote)) {
      const after = uncertain ? '署名不齐，换人待核' : tied ? '有同刻记录，先后待核' : next === null ? '本段未见另一方后续发言' : '第' + next + '句换人';
      label += '（命中，' + after + '）';
    }
    else if (tied) label += '（有同刻记录，先后待核）';
    if (excerpt) label += '（只核存下的文字）';
    rows.push({ ...p, label: label + ' · ' + p.label });
    for (let j = 0; j < cites.length; j += 6) {
      rows.push({ label: here + '的引用可核到本段第' + cites.slice(j, j + 6).join('、') + '句。' });
    }
    if (p.text.includes(quote)) for (const link of order[i].elsewhere ?? []) {
      const via = link.outgoing ? '引用了另一段' : '被另一段引用';
      rows.push({ label: here + via + '。可查 gist_id=' + link.id + '，gist_version=' + link.version +
        '，第' + link.line + '句。' });
    }
  }
  return rows;
}

function gistSegments(result, quote) {
  const g = result.gist;
  const relay = result.includes_relay || result.traces.some(t => hearsayPrefix(t)) ? '【含转述/待核】' : '';
  const rows = [];
  if (result.summary_withheld || g.summary_withheld) {
    rows.push({ label: '（部分依据不可用，整段概括先不显示。以下只列能核对的原迹。）' });
  } else {
    rows.push({ label: '梗概' + relay, text: g.summary, kind: '梗概' });
    if (g.lifetime_period) rows.push({ label: '时期标记', text: g.lifetime_period, kind: '时期标记' });
    if (g.compressed_thought) rows.push({ label: '当时的理解' + relay, text: g.compressed_thought, kind: '概括中的理解' });
  }
  if (result.epistemic_degraded) rows.push({ label: '⚠ 有 ' + result.brokenRefs.length + ' 条原迹找不到、重号、已换版或校验没过。不要凭梗概补。' });
  if (result.hiddenCount) rows.push({ label: '还有 ' + result.hiddenCount + ' 条原迹不可见。' });
  let count = 0;
  for (const t of result.traces) {
    if (t.epistemic_degraded) continue;
    const parts = evidenceParts(t);
    const timing = when(t) + (t.includes_recall ? ' · 本段含撤回标记' : '');
    const context = localContext(parts, t, ++count, timing, quote);
    const prefix = '【原迹 ' + count + '】' + timing + ' · ';
    if (context) for (const row of context) rows.push(row);
    else for (const p of parts) rows.push({ ...p, label: prefix + receiptLabel(t) + p.label + (p.excerpt ? '（只核存下的文字）' : '') });
  }
  for (const text of result.inferred_segments) rows.push({ label: INFERRED_FILL_MARK, text, kind: '推演补全' });
  return rows;
}

// 翻页不是授权。每次重新过闸，版次和本次可见内容对不上就从头读。长句每页重复出处。
export function gistCursorVersion(cursor) {
  const version = /^v([1-9]\d{0,14})\.[1-9]\d{0,8}\.[a-f0-9]{20}$/.exec(cursor)?.[1];
  return version ? Number(version) : null;
}

export function boundedSearchText(value, maxChars) {
  const text = String(value);
  if (text.length <= maxChars) return text;
  if (!(maxChars > 0)) return '';
  return text.slice(0, maxChars - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function pageLines(rows, capacity, limit = Infinity) {
  const pages = [];
  let count = 0;
  let page = '';
  const add = line => {
    if (line.length > capacity) return false;
    if (page && (count >= limit || page.length + line.length + 1 > capacity)) {
      pages.push(page); page = ''; count = 0;
    }
    count++;
    page += (page ? '\n' : '') + line;
    return true;
  };
  for (const { label, text } of rows) {
    const line = text === undefined ? label : label + ' ' + quotedEvidence(text);
    if (add(line)) continue;
    const whole = capacity - label.length - 10;
    if (whole < 8 || text === undefined) return null;
    // 第一段就用本页剩余空间。否则两行介绍可以把整条长原迹推到空白的下一页。
    const free = whole - page.length - 1;
    let left = page && free >= 16 ? free : whole;
    let buffer = '', used = 0, part = 1;
    for (const char of text) {
      const n = quotedEvidence(char).length - 2;
      if (used + n > left) {
        add(label + (part++ === 1 ? '（下接）' : '（续，下接）') + ' ' + quotedEvidence(buffer));
        buffer = '';
        used = 0;
        left = whole;
      }
      buffer += char;
      used += n;
    }
    if (buffer) add(label + '（续） ' + quotedEvidence(buffer));
  }
  if (page) pages.push(page);
  return pages;
}

export function formatGistDrilldown(result, { maxChars = Infinity, cursor, quote, scope } = {}) {
  const fit = text => boundedSearchText(text, maxChars);
  if (!result?.found) return fit('没找到这条梗概或指定版次无法核对。');
  if (result.withheld) return fit('这段梗概依托的记忆都被收起来或抹掉了，这里不展开。');
  const g = result.gist;
  const rows = gistSegments(result, quote);
  if (quote) rows.unshift({ label: quoteReport(rows, quote) });
  const header = '【梗概 v' + g.version + '】' + (result.summary_withheld ? '（部分依据不可用）' : '')
    + (result.derived_recall ? '（主动回看，梗概文字有撤回标记）'
      : result.includes_recall ? '（主动回看，依据中有撤回标记）' : '')
    + (result.traces.some(t => t.receiptTies) ? '（含收件核回的旧句，同刻先后待核，回复指向不明）'
      : result.traces.some(t => t.fromReceipts) ? '（含收件核回的旧句，回复指向不明）' : '');
  const binding = [scope, g.gist_id, g.version, quote];
  if (replyVersions.has(result)) binding.push(replyVersions.get(result));
  if (receiptKeys.has(result)) binding.push(receiptKeys.get(result));
  return pageGistRows(rows, header, 'v' + g.version, binding, maxChars, cursor);
}

function pageGistRows(rows, header, prefix, binding, maxChars, cursor, limit = Infinity) {
  const fit = text => boundedSearchText(text, maxChars);
  const full = rows.length <= limit ? pageLines(rows, Infinity)[0] ?? '' : null;
  const changed = '这次的页码、内容或可见范围对不上。请从头读这版。';
  if (full !== null && full.length + header.length + 1 <= maxChars) return cursor ? fit(changed) : header + '\n' + full;
  const tight = '篇幅不足，无法连同来处完整展示。请放宽字数再看。';
  if (maxChars < 160) return fit(tight);
  const pages = pageLines(rows, maxChars - header.length - 79, limit);
  if (!pages?.length) return fit(tight);
  const digest = crypto.createHash('sha256').update(JSON.stringify([...binding, header, pages])).digest('hex').slice(0, 20);
  const token = page => prefix + '.' + page + '.' + digest;
  const index = cursor ? Number(cursor.split('.')[1]) - 1 : 0;
  if (cursor && (cursor !== token(index + 1) || index < 1 || !pages[index])) return fit(changed);
  const hint = prefix === 't1' ? '继续同次回看' : prefix === 'q1' ? '继续查发言位置' : '继续读同一版';
  const next = index + 1 < pages.length ? '\n' + hint + '请加 gist_cursor=' + token(index + 2) : '';
  return header + ' 第' + (index + 1) + '页\n' + pages[index] + next;
}

// 日志中的写入时间决定候选版本。先选当时的最后一版，再核今天的权限和原件。
// 不能先过滤版本再取最新，否则收起的新说法会让旧说法自动复位。不能让事后补的标签改变当时的排序。
const safeGistId = id => typeof id === 'string' && /^gs_[a-zA-Z0-9_.:-]{1,116}$/.test(id);

function recordedGists(book, cutoff, id) {
  const heads = new Map(), chosen = new Map();
  for (const [pos, g] of book.all.entries()) {
    const key = g.gist_id;
    if (!safeGistId(key) || (id && key !== id) || !book.latest.has(key)) continue;
    const previous = heads.get(key);
    const at = recordedInstant(g.created_at);
    if (previous === null || !Number.isFinite(at) || at < (previous?.at ?? -Infinity)
      || g.version !== (previous?.version ?? 0) + 1 || g.history_only) {
      heads.set(key, null);
      chosen.delete(key);
      continue;
    }
    heads.set(key, { at, version: g.version });
    if (at <= cutoff) chosen.set(key, { at, pos, g });
  }
  return [...chosen.values()].sort((a, b) => b.at - a.at || b.pos - a.pos);
}

// 旧梗概的文字可以有写入时刻，即使原迹没有逐条版本绑定。绝不拿今天的原文、姓名、词典或推演补它。
// 仍要核实依据如今可读，且这些依据的登记时间不晚于本版。草案未直接引用的输入也须检查。
function recordedLines(entry, result, byTrace) {
  if (!result.found || result.withheld || result.summary_withheld || result.epistemic_degraded) return;
  const { g, at } = entry;
  const checked = row => recordedInstant(row?.created_at) <= at;
  if (!result.traces.every(checked) || (g.draft_inputs && !g.draft_inputs.refs.every(k => checked(byTrace.get(k))))) return;
  const { gist, traces } = result;
  const sources = new Set(traces.map(t => t.source_type));
  for (const k of g.draft_inputs?.refs ?? []) sources.add(byTrace.get(k)?.provenance?.source_type);
  const flags = [
    !g.trace_keys && '未逐条绑定原件',
    (result.includes_relay || sources.has('external_hearsay')) && '含转述',
    sources.has('recoded_inference') && '含推断',
    (sources.has('legacy_unclassified') || sources.has(null)) && '有未分类依据',
    result.derived_recall ? '梗概文字有撤回标记' : result.includes_recall && '依据中有撤回标记',
  ].filter(Boolean);
  const label = '【' + gist.gist_id + ' v' + gist.version + '】' + g.created_at
    + (flags.length ? '（' + flags.join('、') + '）' : '');
  const lines = [{ label: label + ' 概括', text: gist.summary }];
  if (gist.compressed_thought) lines.push({ label: label + ' 当时的理解', text: gist.compressed_thought });
  return lines;
}

// 回看与定位都需要一份可核实的当前目录。遇到重复原迹号不从中选一个。
function readableBook({ gistsPath, tracesPath, legacyArchivePath, sovereigntyState }) {
  const book = readGists(gistsPath);
  const source = traceSource(tracesPath);
  if (!sovereigntyState || sovereigntyState.warnings?.length || book.warnings.length || source?.incomplete ||
      source?.rows.some(t => t.epistemic_degraded) || (legacyArchivePath && archiveSource(legacyArchivePath)?.incomplete)) return null;
  const byTrace = new Map();
  for (const t of source?.rows ?? []) byTrace.set(t.trace_id, byTrace.has(t.trace_id) ? null : t);
  return { book, byTrace, originals: source?.rows ?? [] };
}

// 逐字找位置不依赖梗概正文、整段长度或相关度名次。先核当前可见性，再看同一次发言。
export function findQuoteLocations({
  gistsPath, tracesPath, legacyArchivePath, sovereigntyState, context, query, limit = 6, cursor, maxChars = 1800, scope,
}) {
  const fit = text => boundedSearchText(text, maxChars);
  if (context !== DEFAULT_VISIBILITY_CONTEXT) return fit('只在日常可见的发言里找位置。主动回看收起内容请给具体梗概编号。');
  const terms = typeof query === 'string' ? query.trim().split(/\s+/u) : [];
  if (!terms.length || terms.length > 4 || query.length > 1000 ||
      terms.some(s => !s.isWellFormed() || [...s].length < 2)) {
    return fit('找位置请给 1 到 4 个原词，空格分开，每个至少两个字，总长不超过 1000。核一句短话也可先给 gist_id。');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) return fit('每页条数请填 1 到 20 的整数。');
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^q1\.[1-9]\d{0,8}\.[a-f0-9]{20}$/.test(cursor))) {
    return fit('查找位置的续读码不符，请从头查。');
  }
  const inputs = readableBook({ gistsPath, tracesPath, legacyArchivePath, sovereigntyState });
  if (!inputs) return fit('无法核实梗概、原迹或权限的完整性。请先核对原件。');
  const gate = createVisibilityGate(sovereigntyState);
  const answer = readTurnBatch(tracesPath, gate, context, proof => quotePages(inputs, gate, proof, {
    tracesPath, legacyArchivePath, context, terms, limit, scope, cursor, maxChars,
  }));
  return visibilityStateCurrent(sovereigntyState) ? answer : fit('原件或权限发生变化，请稍后重查。');
}

function visitQuotes({ book, byTrace, originals }, gate, proof, {
  tracesPath, legacyArchivePath, context, terms, eligible,
}, visit) {
  // 按当前权限缩小范围。命中后仍由同一读者重核原件、梗概和依赖。
  const visible = sourceVisibility(originals, gate, context);
  const matches = text => typeof text === 'string' && terms.every(word => text.includes(word));
  const wanted = new Map();
  for (const [i, r] of originals.entries()) {
    if (!visible.has(i) || byTrace.get(r.trace_id) !== r || r.provenance?.source_type !== 'first_hand_dialogue') continue;
    if (eligible && !eligible(r)) continue;
    const positions = [];
    const turns = r.payload?.turns;
    let receipt;
    if (Array.isArray(turns)) {
      for (const [j, t] of turns.entries()) if (matches(t?.text)) positions.push([j, t.at]);
    } else if (turns === undefined && matches(r.payload?.text)) {
      // 候选整段只能缩小范围。所有原词还要出现在同一条收件正文，不能跨发言或命中姓名。
      const { view, times, key } = proof(r);
      if (!view.fromReceipts) continue;
      receipt = key;
      let start = 0;
      for (const [j, t] of view.turnLayout.entries()) {
        if (matches(r.payload.text.slice(start + t.prefix, start + t.length))) {
          positions.push([j, new Date(times[j]).toISOString()]);
        }
        start += t.length + 1;
      }
    }
    if (positions.length) wanted.set(r.trace_id, { positions, receipt });
  }
  const gists = wanted.size ? dialogueGists(book, wanted) : [];
  const read = prepareReader(gists, { tracesPath, traceById: byTrace, legacyArchivePath,
    sovereigntyState: gate.state, context, withTurnOrder: true }, proof);
  for (const g of gists) {
    const d = read(g);
    if (!d.found || d.withheld || d.summary_withheld || d.traces.length !== 1 || !d.traces[0].order) continue;
    const original = byTrace.get(g.trace_refs[0]);
    const { positions, receipt } = wanted.get(original.trace_id);
    if (receipt && receiptKeys.get(d)?.[0] !== receipt) continue;
    const trace = d.traces[0];
    const location = (i, at) => {
      const mark = (g.trace_keys ? '' : '（旧梗概未绑定）') + (receipt ? receiptLabel(trace) : '') +
        (trace.order[i].excerpt ? '（节选）' : '');
      return memoryDay(at) + ' · gist_id=' + g.gist_id + '，gist_version=' + g.version +
        '，第' + (i + 1) + '句' + mark + '。';
    };
    visit({ original, trace, positions, location, stamp: receipt || memoryReferenceKey(original) });
  }
}

function quotePages(inputs, gate, proof, options) {
  const { terms, limit, scope, cursor, maxChars } = options;
  const rows = [], keys = [];
  visitQuotes(inputs, gate, proof, options, ({ positions, location, stamp }) => {
    for (const [i, at] of positions) rows.push({ label: location(i, at) });
    keys.push(stamp);
  });
  if (!rows.length) return boundedSearchText(cursor ? '位置变了，请从头查。' : '当前可核的同一条发言里没找到这些原词。可分开查，不能断定没说过。', maxChars);
  const header = '【查发言位置】按梗概记入从新到旧。同条发言含各词，不推断立场。带编号、版次和其中一词，加 check_quote=true 再核。';
  return pageGistRows(rows, header, 'q1', [scope, terms, limit, keys], maxChars, cursor, limit);
}

// 只在已经核实的主人私聊下调用。与查位置共用原话证据，不把本子的内部权限传给旧话。
// 有些旧段先于登录标签。仅原始接管账号可看，并将来源不确定性保留在每条位置上。
export function beliefQuotes({ gistsPath, tracesPath, legacyArchivePath, sovereigntyState, key, account, originalAccount, topic, page }) {
  if (!/^private:[1-9]\d*$/.test(key) || !/^[a-f0-9]{64}$/.test(account) ||
      !Number.isSafeInteger(page) || page < 0 || !topic) return null;
  const inputs = readableBook({ gistsPath, tracesPath, legacyArchivePath, sovereigntyState });
  if (!inputs) return null;
  const context = DEFAULT_VISIBILITY_CONTEXT;
  const gate = createVisibilityGate(sovereigntyState);
  const eligible = r => {
    const p = r.payload;
    if (!p || p.conversation_key !== key || r.provenance.channel !== key ||
        (r.privacy_domain !== 'shared_with_owner' && !(r.privacy_domain === 'shared_external' && p.private_dialogue === true))) return false;
    if ([r.qqScope, r.qq_scope, p.qqScope].some(v => v !== undefined && v !== p.qq_scope)) return false;
    return p.qq_scope === undefined ? account === originalAccount : p.qq_scope === account;
  };
  const seen = new Set();
  const byRole = { self: 0, other: 0, unknown: 0 };
  const results = [];
  readTurnBatch(tracesPath, gate, context, proof => visitQuotes(inputs, gate, proof,
    { tracesPath, legacyArchivePath, context, terms: [topic], eligible },
    ({ original, trace, positions, location }) => {
      if (seen.has(original.trace_id)) return;
      seen.add(original.trace_id);
      const parts = evidenceParts(trace);
      if (parts.length !== trace.order.length) return;
      for (const [i, at] of positions) {
        const part = parts[i];
        if (!part?.role || !part.text.includes(topic) || byRole[part.role]++ !== page) continue;
        const speech = quotedEvidence(part.text);
        const clipped = part.excerpt || trace.order[i].excerpt;
        const from = original.payload.qq_scope === undefined ? '（旧档未记账号）' : '';
        const body = clipped || speech.length > 300 ? '只列位置，节选或长句可能漏掉引语、否定和条件。' : speech;
        results.push({ role: part.role, ...(part.sendLabel && { sendLabel: part.sendLabel }), line: location(i, at) + from + body });
      }
    }));
  return { results, more: Object.values(byRole).some(n => n > page + 1) };
}

// 只返回当时写下且今天仍允许核对的概括。调用者与普通展开共用读前、读后的文件与权限核验。
export function searchGistsAt({
  gistsPath, tracesPath, legacyArchivePath, sovereigntyState, context = DEFAULT_VISIBILITY_CONTEXT,
  id = '', query = '', instant, limit = 6, cursor, maxChars = 1800, scope,
}) {
  const fit = text => boundedSearchText(text, maxChars);
  const cutoff = recordedInstant(instant);
  if (!Number.isFinite(cutoff)) return fit('gist_at 需要含秒和时区的完整时刻，例如 2026-12-15T08:00:00+08:00。');
  if (typeof id !== 'string' || (id && !safeGistId(id)) || typeof query !== 'string' || query.length > 1000 || (!id && !query.trim())) {
    return fit('请给出要在当时梗概里逐字找的短句，或用完整的 gs_ 编号配合空查询。');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) return fit('条数请填 1 到 20 的整数。');
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^t1\.[1-9]\d{0,8}\.[a-f0-9]{20}$/.test(cursor))) {
    return fit('时刻回看的续读码不符，请从头查。');
  }
  const inputs = readableBook({ gistsPath, tracesPath, legacyArchivePath, sovereigntyState });
  if (!inputs) return fit('无法核实梗概、原迹或权限的完整性。请先核对原件。');
  const { book, byTrace } = inputs;
  const shortlist = recordedGists(book, cutoff, id);
  const read = prepareReader(shortlist.map(r => r.g), { traceById: byTrace, legacyArchivePath, sovereigntyState, context });
  const rows = [];
  let count = 0;
  for (const entry of shortlist) {
    if (!validateGist(entry.g).ok) continue;
    const lines = recordedLines(entry, read(entry.g), byTrace);
    if (!lines || (query.trim() && !lines.some(s => s.text.includes(query)))) continue;
    rows.push(...lines);
    if (++count === limit) break;
  }
  if (!visibilityStateCurrent(sovereigntyState)) return fit('原件或权限发生变化，请稍后重查。');
  if (!count) return fit('这个时点没有匹配且能核实的梗概。不能据此断定当时没发生、没听过或不知道。');
  const header = '【截至 ' + new Date(cutoff).toISOString() + '】按梗概记入时刻，'
    + (context?.origin === 'her_explicit_unseal' ? '主动回看。' : '沿用今天的权限。') + '不能据此推定当时知情。'
    + (id ? '' : ' 按记入时间从新到旧，最多 ' + limit + ' 条。');
  return pageGistRows(rows, header, 't1', [scope, id, instant, query, limit], maxChars, cursor);
}

// 只对同一次读取的不可变版本建立反查表。输出数组独立，调用方不能改掉下一次结果。
const referencesBySnapshot = new WeakMap();
/** 哪些梗概指向这条记忆（检索时给命中项附上可穿透的 gist_id）。 */
export function gistsReferencing(gistsPath, ids, latest = null) {
  const wanted = new Set((Array.isArray(ids) ? ids : [ids]).filter(nonEmptyString));
  const out = new Map();
  if (!wanted.size || !gistsPath || !fs.existsSync(gistsPath)) return out;
  const snapshot = latest ?? [...readGists(gistsPath).latest.values()];
  let byRef = referencesBySnapshot.get(snapshot);
  if (!byRef) {
    byRef = new Map();
    for (const gist of snapshot) {
      for (const ref of gist.trace_refs ?? []) {
        if (!byRef.has(ref)) byRef.set(ref, []);
        byRef.get(ref).push(gist.gist_id);
      }
    }
    referencesBySnapshot.set(snapshot, byRef);
  }
  for (const id of wanted) if (byRef.has(id)) out.set(id, byRef.get(id).slice());
  return out;
}
