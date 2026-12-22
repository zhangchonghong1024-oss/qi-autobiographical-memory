/**
 * memory_conflict 工具的实现（记忆 v2.1 Step 6，2026-12-05）——外面听来的说法和你亲历的对不上时，由你来定。
 * 单独成文件的原因同 memory-sovereignty-tool.js：mcp-host 一 import 就连 stdio，测试没法调。
 * 所有裁决硬编码 origin: 'her'（参数里没有 origin）。
 *
 *   compare      只读对照两份原件；也能用原词找回先前尚未定归属的转述
 *   link         对照后，她可指明两份原件说的是同一件事，登记一次、不重复写转述
 *   list_ready   看静默期里已经过了几轮、等你定的冲突
 *   list_all     看全部冲突（含还在缓冲的、已经定过的）
 *   resolve      定论：keep_existing（还是信我亲历的）/ updated_view（我现在这样看）/ dismiss（不重要，放下）
 *                updated_view 时可以顺手写一句「现在我这样看」，追加到那条亲历记忆的看法年轮上（原迹一个字不改）。
 *   note_hearsay （2026-12-05 收尾）她自己登记一条听来的说法：写成【转述/待核】原迹，和她亲历的对不上就进缓冲排队；
 *                绝不覆盖亲历的记忆。写 L1 前拿单写者锁（和 EST / 静默期整理同一把）。
 */
import crypto from 'node:crypto';
import path from 'node:path';

import { sliceHead } from './safe-text.js';
import { hearsayAttribution, recordBodyText } from './memory-trace.js';
import { CONFLICT_BUFFER_FILE, CONFLICT_DECISIONS, HEARSAY_LABEL, appendConflict, conflictPair, detectConflict, firstHandSource, hearsayPrefix,
  ingestExternalClaim, matchesReceipt, readConflicts, resolveConflict, viewDigest } from './memory-conflict-buffer.js';
import { acquireMemoryWriterLock } from './memory-consolidate.js';
import { traceIndex, traceSource } from './memory-source-cache.js';
import { appendJudgmentsDetailed, inspectJudgments, normalizeJudgment } from './memory-judgments.js';
import { createVisibilityGate, loadSovereigntyForMemoryDir } from './memory-sovereignty.js';

export const CONFLICT_ACTIONS = Object.freeze(['list_ready', 'list_all', 'resolve', 'note_hearsay', 'compare', 'link']);
const OWN_CONTEXT = Object.freeze({ channel: 'internal', origin: 'system' });
const STATUS_LABEL = Object.freeze({
  pending_review: '还在缓冲',
  resolved_keep_existing: '你定了：还是信亲历的',
  resolved_updated_view: '你定了：更新了看法',
  dismissed: '你放下了',
});

/** 等一小会儿写锁（EST / 整理通常几百毫秒就放）：拿到返回释放函数，等不到返回 null。 */
function waitForWriterLock(dir, waitMs = 2000) {
  const deadline = Date.now() + (Number.isFinite(waitMs) ? Math.max(0, waitMs) : 2000);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const release = acquireMemoryWriterLock(dir, { owner: 'memory_conflict' });
    if (release || Date.now() >= deadline) return release;
    Atomics.wait(pause, 0, 0, 100);
  }
}

function renderConflict(c, pair) {
  const ready = c.status === 'pending_review' && c.ready_for_her_review ? '（可以定了）' : '';
  const possible = !c.match_basis || c.match_basis === 'candidate';
  return [
    '- ' + c.conflict_id + ' · ' + STATUS_LABEL[c.status] + ready + ' · 静默期过了 ' + c.replay_cycles + '/' + (c.required_cycles || 2) + ' 轮',
    '  ' + excerpt(pair.existing),
    '  ' + excerpt(pair.incoming, 300),
    '  ' + (possible ? '候选，先核对是不是同一次安排。' : '指定对照。') + quoted(c.conflict_reason || '未说明差异'),
  ].join('\n');
}

function failed(code, error, hint) {
  return { ok: false, code, error, hint, text: error + ' ' + hint };
}

function fits(value, limit) {
  return value == null || (typeof value === 'string' && value.trim().length <= limit && value.isWellFormed());
}

function quoted(value) {
  // 引号内只放原件。消息里的换行不能伪造下一条来源或操作指令。
  return JSON.stringify(String(value)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function describe(row) {
  const source = row.provenance.source_type;
  const type = source === 'external_hearsay' ? hearsayPrefix({ source_type: source, ...hearsayAttribution(row) })
    : source === 'first_hand_internal' ? '【自己的记录】' : source === 'first_hand_dialogue' ? '【对话原迹】' : '【已核记录】';
  return type + row.trace_id + ' · 记录于 ' + row.created_at;
}

function excerpt(row, size = 100) {
  const text = recordBodyText(row);
  const short = sliceHead(text, size);
  return describe(row) + (short === text ? ' ' : ' 【节选】') + quoted(short);
}

// 不保留上一次展示的材料。按来源、当前角色、顺序以及当前页码重算。版本号只防换件，
// 不是权限凭证，更不能证明读者已经读懂。下一页和登记时仍要重过可见性。
function fingerprint(dir, kind, rows, page = 0) {
  const data = rows.map(row => [row.trace_id, row.created_at, row.content_hash, row.privacy_domain, row.epistemic?.claim_level]);
  return crypto.createHash('sha256').update(JSON.stringify([dir, kind, data, page])).digest('hex').slice(0, 32);
}

function pageOf(dir, kind, rows, cursor, pages) {
  const token = i => 'page_' + i + '_' + fingerprint(dir, kind, rows, i);
  const page = cursor ? Number(/^page_([1-9]\d*)_[a-f0-9]{32}$/.exec(cursor)?.[1]) : 0;
  if (!Number.isSafeInteger(page) || page >= pages || (cursor && cursor !== token(page))) return null;
  return { page, next_cursor: page + 1 < pages ? token(page + 1) : '' };
}

function changed() {
  return failed('PAIR_CHANGED', '这一次无法核实相同来源。', '请从第一页重新 compare，核对两份记录后再决定。');
}

function comparePage(dir, existing, incoming, cursor, conflict) {
  const a = Array.from(recordBodyText(existing)), b = Array.from(recordBodyText(incoming));
  const width = 780;
  const pages = Math.max(Math.ceil(a.length / width), Math.ceil(b.length / width));
  const at = pageOf(dir, 'compare', [existing, incoming], cursor, pages);
  if (!at) return changed();
  const { page, next_cursor } = at;
  const section = (row, points) => {
    const start = points.length <= width ? 0 : page * width;
    if (start >= points.length) return describe(row) + '（原文在前页结束）';
    const part = points.slice(start, start + width);
    const label = points.length > part.length ? ' 【节选 ' + (start + 1) + ' 至 ' + (start + part.length) + '】' : '';
    return describe(row) + label + '\n' + quoted(part.join(''));
  };
  const lines = [
    '对照原件 ' + (page + 1) + '/' + pages + '。引文是记录。记录时间不一定是事情发生的时间。',
    section(existing, a), section(incoming, b),
  ];
  if (next_cursor) lines.push('两份原话还有未读部分。保留相同参数，再用 compare 和 cursor ' + next_cursor + ' 继续。');
  const answer = { ok: true, incoming_trace_id: incoming.trace_id, contradicts_trace_id: existing.trace_id, next_cursor };
  if (!next_cursor) {
    answer.pair_key = fingerprint(dir, 'pair', [existing, incoming]);
    lines.push('先核对是不是同一件事、同一次安排。证据不够就先放着。');
    lines.push((conflict ? '已有冲突 ' + conflict.conflict_id + '，不用重复登记。' :
      '若你确认是同一件事且说法有出入，可用 link，带上 incoming_trace_id ' + incoming.trace_id
      + ' 和 contradicts_trace_id ' + existing.trace_id + '。') + ' 本次 pair_key ' + answer.pair_key);
  }
  return { ...answer, text: lines.join('\n') };
}

function candidates(dir, rows, clue, cursor, incoming) {
  const width = 5;
  const scope = incoming ? [incoming, ...rows] : rows;
  const at = pageOf(dir, JSON.stringify(['clue', clue, incoming?.trace_id]), scope, cursor, Math.ceil(rows.length / width) || 1);
  if (!at) return changed();
  const { page, next_cursor } = at;
  const shown = rows.slice(page * width, (page + 1) * width);
  const kind = incoming ? '可对照的原件' : '可见的转述';
  const lines = [kind + '有 ' + rows.length + ' 条。没有替你选。'];
  if (incoming) lines.push('要核对的转述 ' + excerpt(incoming));
  for (const row of shown) lines.push('- ' + excerpt(row));
  if (next_cursor) lines.push('保留相同参数，下一页用 cursor ' + next_cursor + '。');
  lines.push(incoming
    ? '按地点、原话等线索缩小范围，或指定 contradicts_trace_id 再 compare。'
    : '用 incoming_trace_id 指定转述，再给亲历原话里的 clue 或 contradicts_trace_id。');
  return { ok: true, candidates: shown.map(r => r.trace_id), next_cursor, text: lines.join('\n') };
}

// 用原话找回孤立转述，或只在她指定的两个原件之间做一次对照。没有相同线索时
// 不退回日期、全局最近或隐藏的材料。原文里提到的人不因此成为说话人。
function compareOrLink(input, dir, file, index, gate, latest, now) {
  const link = input.action === 'link';
  const { conflict_id, incoming_trace_id, contradicts_trace_id, cursor, pair_key } = input;
  const clue = typeof input.clue === 'string' ? input.clue.trim() : '';
  const hint = () => failed('PAIR_INPUT', '对照所需的参数不一致。',
    'compare 可以只给 conflict_id，或用 clue 找转述。指定 incoming_trace_id 后，用另一侧的原词或编号找亲历。');
  const eligible = (row, type) => row && !row.epistemic_degraded && gate.isVisible(row, OWN_CONTEXT)
    && recordBodyText(row).trim() && (type === 'incoming' ? row.provenance?.source_type === 'external_hearsay' : firstHandSource(row));
  const matching = type => [...index.values()].filter(row => eligible(row, type) && recordBodyText(row).includes(clue));
  if (!fits(input.clue, 120) || (link && (clue || cursor || conflict_id || !pair_key || !incoming_trace_id || !contradicts_trace_id))) return hint();
  if (conflict_id) {
    if (incoming_trace_id || contradicts_trace_id || clue) return hint();
    const c = latest.get(conflict_id);
    const pair = conflictPair(c, index, gate, OWN_CONTEXT);
    return pair ? comparePage(dir, pair.existing, pair.incoming, cursor, c) : changed();
  }
  if (!incoming_trace_id) {
    if (!clue || contradicts_trace_id) return hint();
    return candidates(dir, matching('incoming'), clue, cursor);
  }
  const incoming = index.get(incoming_trace_id);
  if (!eligible(incoming, 'incoming')) return changed();
  if (contradicts_trace_id && clue) return hint();
  if (!contradicts_trace_id && !clue) return hint();
  const rows = contradicts_trace_id ? [index.get(contradicts_trace_id)] : matching('existing');
  if (rows.length !== 1) return candidates(dir, rows, clue, cursor, incoming);
  const existing = rows[0];
  if (!eligible(existing, 'existing')) return changed();
  const prior = [...latest.values()].find(c => c.incoming_trace_id === incoming.trace_id && c.existing_trace_id === existing.trace_id);
  if (prior && !conflictPair(prior, index, gate, OWN_CONTEXT)) return changed();
  if (!link) return comparePage(dir, existing, incoming, cursor, prior);
  if (fingerprint(dir, 'pair', [existing, incoming]) !== pair_key) return changed();
  if (prior) return { ok: true, entry: prior, text: '这两份原件已有记录 ' + prior.conflict_id + '，未重复登记。' };
  try {
    const reason = detectConflict(recordBodyText(incoming), recordBodyText(existing)).reason || '对照后指出两份说法有出入';
    const entry = appendConflict(file, existing, incoming, { basis: 'compared', reason, now });
    return { ok: true, entry, text: '已按你确认的两份原件登记为 ' + entry.conflict_id + '，留待复核。两份原文都没有改。' };
  } catch { return failed('CONFLICT_PENDING', '登记未核回。', '先用 compare 核对相同的两份原件，不要再录入转述。'); }
}

function remember(input, dir, gate, index, now) {
  if (!fits(input.claim, 300) || !input.claim?.trim() || !fits(input.actor, 40)) {
    return failed('CLAIM', '转述或来源备注无效。', '用 claim 写 1 到 300 字的完整转述，来源备注最多 40 字。');
  }
  const target = String(input.contradicts_trace_id ?? '').trim();
  // 指明编号只选择对照对象，不表示这次还要求解封原话。
  const pool = [...index.values()].filter(r => firstHandSource(r) && gate.isVisible(r, OWN_CONTEXT) && recordBodyText(r).trim());
  if (target && !pool.some(row => row.trace_id === target)) {
    return failed('TARGET', '找不到可核对的亲历。', '核对编号和原件，未登记转述。');
  }
  let out;
  try {
    out = ingestExternalClaim({ memoryDir: dir, claimText: input.claim, actor: input.actor?.trim(),
      relayedBy: input.relayed_by, signedBy: input.signed_by, contradictsTraceId: target, existingTraces: pool,
      visibilityContext: OWN_CONTEXT, allowTrace: proposed => gate.isVisible(proposed, OWN_CONTEXT), now });
  } catch (error) {
    if (error.code === 'CLAIM_BLOCKED') return failed('CLAIM_BLOCKED', '这份转述当前不能登记。', '原有可见性决定仍生效，未写入原件或冲突。');
    if (error.code === 'CONFLICT_PENDING') return failed('CONFLICT_PENDING', '转述已记下，冲突登记未核回。',
      '请核对原迹 ' + error.traceId + ' 和冲突簿，不要重复登记。');
    if (error.message?.startsWith('ingestExternalClaim：')) return failed('CLAIM', '转述或署名无效。', '只填简短名字，不确定可留空。');
    return failed('WRITE', '转述写入未核回。', '先查原迹，再决定要不要补记。');
  }
  const conflict = out.conflicts[0];
  const text = '记下了，标成' + HEARSAY_LABEL + '。转述编号 ' + out.trace.trace_id + '。';
  const next = conflict ? (target ? '按你指明的两份原件' : '有一条可能对不上的候选，尚未确定是同一件事。')
    + '登记为 ' + conflict.conflict_id + '，可以用 compare 对照后再决定。'
    : (out.ambiguous ? '有多条候选，暂未归到任何一件事。' : '在能核对的亲历里，没发现冲突。')
      + '以后可用 compare，带上 incoming_trace_id 和亲历原话里的 clue。';
  return { ok: true, trace: out.trace, conflicts: out.conflicts, ambiguous: out.ambiguous, text: text + next };
}

function journal(dir, id) {
  const j = inspectJudgments(dir, { history: true, verifyTarget: id, references: true });
  return !j.unreadable && j.continuous && !j.malformed ? j : null;
}

function decide(input, dir, file, current, pair, gate, now) {
  const decision = input.decision;
  const invalid = () => failed('DECISION', '裁决或看法未通过核对。',
    '理由最多 160 字。只有 updated_view 可以带非占位的 view_note，最多 120 字，重要度可选 0 到 100 的整数。');
  if (typeof decision !== 'string' || !Object.hasOwn(CONFLICT_DECISIONS, decision)
    || !fits(input.note, 160) || !fits(input.view_note, 120)) return invalid();
  const note = input.note?.trim() || '', why = input.view_note?.trim() || '';
  // 只有一条线索也可能指错事。把看法接到原迹上前，需要她核对过的这两份原件。
  if (input.pair_key || (decision === 'updated_view' && (!current.match_basis || current.match_basis === 'candidate'))) {
    if (input.pair_key !== fingerprint(dir, 'pair', [pair.existing, pair.incoming])) {
      return failed('COMPARE_FIRST', '还不能确认本次对照的两份原件。', '请用 compare 带 conflict_id 核对。若是同一件事，再带 pair_key 更新看法。');
    }
  }
  const importance = input.importance ?? null;
  if ((why && decision !== 'updated_view') || (importance != null
    && (!why || !Number.isInteger(importance) || importance < 0 || importance > 100))) return invalid();
  const pending = current.status === 'pending_review';
  const already = () => failed('RESOLVED', '这条冲突已经定过。', '用 list_all 核对原决定。只有同一份看法能补记。');
  if (!pending && !(why && decision === 'updated_view' && current.resolution?.view_id)) return already();
  const partial = () => failed('VIEW_PENDING', '裁决已记下，判断年轮未核回。',
    '核对两份原件和判断日志后，用原参数再 resolve 一次。出现后续改口时请先保全原件。');
  const id = current.existing_trace_id;
  const success = (entry, judgment) => ({ ok: true, entry, judgment,
    text: '原来的亲历一个字没改。你的裁决和这次看法都已核回。' });
  let view;
  if (why) {
    const prior = journal(dir, id);
    if (!prior) return pending ? failed('JOURNAL', '判断日志有缺口，未裁决。', '先核对完整日志。') : partial();
    const previous = prior.refs.get(id);
    const r = current.resolution;
    if (!pending) {
      const saved = prior.history.find(j => j.view_id === r.view_id);
      if (saved) {
        if (!matchesReceipt(current, pair, saved)) return partial();
        return why === saved.why && note === (saved.mismatch_note ?? '') && importance === saved.importance
          ? success(current, saved) : already();
      }
    }
    view = normalizeJudgment({
      id, target_trace_id: id, trigger_type: 'mismatch_reappraisal', why, mismatch_note: note, importance,
      keep: prior.latest.get(id)?.keep === true, at: r?.at ?? new Date(now).toISOString(),
      view_id: r?.view_id ?? ('vw_' + now.toString(36) + '_' + crypto.randomBytes(5).toString('hex')),
      ...(previous ? { prev_view_id: previous } : {}), conflict_source: pair.ref,
    });
    if (!view) return invalid();
    if (!pending && !matchesReceipt(current, pair, view)) return already();
  }

  let entry = current;
  if (pending) {
    try {
      const receipt = view && { view_id: view.view_id, view_digest: viewDigest(view) };
      entry = resolveConflict(file, { conflictId: current.conflict_id, origin: 'her', decision, note, receipt, now }).entry;
    } catch { return failed('DECISION_WRITE', '裁决写入未核回。', '先用 list_all 核对冲突簿，保留原参数。'); }
  }
  if (!view) return { ok: true, entry, text: STATUS_LABEL[entry.status] + '。亲历原文没改，未另记看法。' };
  try {
    const detail = appendJudgmentsDetailed(dir, [view], { now, sovereigntyState: gate.state });
    const saved = journal(dir, id)?.latest.get(id);
    if (detail.written === 1 && matchesReceipt(entry, pair, saved)) return success(entry, saved);
  } catch { /* 断在两次落盘之间。只许按同一回执补齐。 */ }
  return partial();
}

function listConflicts(dir, action, latest, pairOf, cursor) {
  const ready = action === 'list_ready';
  const rows = [];
  for (const c of latest.values()) {
    if (ready && !(c.status === 'pending_review' && c.ready_for_her_review)) continue;
    const pair = pairOf(c);
    if (pair) rows.push({ c, pair });
  }
  const total = rows.length, width = 5;
  const state = rows.map(({ c }) => [c.conflict_id, c.status, c.replay_cycles, c.resolution?.view_digest]);
  const sources = rows.flatMap(({ pair }) => [pair.existing, pair.incoming]);
  const at = pageOf(dir, [action, state], sources, cursor, Math.ceil(total / width) || 1);
  if (!at) return failed('LIST_CHANGED', '这份列表已变化或页码无效。', '去掉 cursor，从头核对当前列表。');
  const { page, next_cursor } = at;
  const conflicts = [], lines = [];
  let views;
  for (const { c, pair } of rows.slice(page * width, (page + 1) * width)) {
    conflicts.push({ ...c, incoming_claim: pair.claim });
    lines.push(renderConflict(c, pair));
    if (c.resolution?.note) lines.push('  你当时的理由为 ' + quoted(c.resolution.note));
    if (c.resolution?.view_id) {
      if (!views) {
        const log = inspectJudgments(dir, { history: true });
        views = new Map();
        if (!log.unreadable && !log.malformed) for (const v of log.history) {
          if (v.view_id) views.set(v.view_id, views.has(v.view_id) ? null : v);
        }
      }
      const v = views.get(c.resolution.view_id);
      lines.push(matchesReceipt(c, pair, v) ? '  这一次你写下 ' + quoted(v.why)
        : '  判断年轮未核回。保留原件，核对日志后可用原参数补记。');
    }
  }
  if (total) {
    lines.unshift((ready ? '等你定的' : '能核对的') + '冲突共 ' + total + ' 条。' + (total > width ? '当前第 ' + (page + 1) + ' 页。' : ''));
    lines.push('用 compare 带 conflict_id 看两份原文。候选要先核对，再带 pair_key 更新看法。也可以先放着。');
  }
  if (next_cursor) lines.push('下一页用 ' + action + '，带 cursor ' + next_cursor + '。');
  return { ok: true, conflicts, total, next_cursor, text: total ? lines.join('\n') : ready ? '没有等你定的冲突。' : '现在没有可核对的冲突。' };
}

export function runMemoryConflict(input = {}) {
  const dir = String(input.memoryDir ?? '');
  const action = String(input.action ?? '').trim();
  if (!dir || !CONFLICT_ACTIONS.includes(action)) return failed('INPUT', '目录或动作无效。', '可选 ' + CONFLICT_ACTIONS.join(' / '));
  const file = path.join(dir, CONFLICT_BUFFER_FILE);
  const traces = path.join(dir, 'traces.jsonl');
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  let release;
  try {
    if (action === 'note_hearsay' || action === 'resolve' || action === 'link') {
      release = waitForWriterLock(dir, input.lockWaitMs);
      if (!release) return failed('BUSY', '记忆正在整理。', '请稍后重试。');
    }
    // 取得锁后重读主权、原件和裁决。读取和回执不能沿用上一轮的可见性。
    const gate = createVisibilityGate(loadSovereigntyForMemoryDir(dir));
    const { latest, warnings } = readConflicts(file);
    if (gate.state?.warnings?.length || warnings.length || traceSource(traces)?.incomplete) {
      return failed('SOURCES', '原迹、冲突簿或主权记录有缺口。', '先核对原件，暂不显示或写入。');
    }
    const index = traceIndex(traces);
    if (action === 'note_hearsay') return remember(input, dir, gate, index, now);
    if (action === 'compare' || action === 'link') return compareOrLink({ ...input, action }, dir, file, index, gate, latest, now);
    const pairOf = c => conflictPair(c, index, gate, OWN_CONTEXT);
    if (action === 'resolve') {
      const current = latest.get(String(input.conflict_id ?? '').trim());
      const pair = pairOf(current);
      if (!pair) return failed('UNAVAILABLE', '没有可核对的这条冲突。', '请检查编号和双方原件。');
      return decide(input, dir, file, current, pair, gate, now);
    }
    return listConflicts(dir, action, latest, pairOf, input.cursor);
  } catch { return failed('CONFLICT', '冲突记录无法核对。', '请检查原件和写入权限，再用 list_all 核对。'); }
  finally { release?.(); }
}
