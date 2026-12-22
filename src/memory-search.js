/**
 * 记忆检索 —— 让她能"想一想"，而不是只靠每轮注入的那十几条。
 *
 * 为什么需要它（2026-11-17）：
 *   记忆卡里有 600 条、全量档案里有 739 条，而她每轮只看到 14~20 条。
 *   以前她没有别的入口，问"我们之前是不是说过 X"只能碰运气。这个模块给一个
 *   关键词检索：她说出人名/地名/物件/日期，就能把那几条翻出来。
 *
 * 为什么不上向量检索：
 *   vectorMemory 那条链在这台机器上是空的（没有 embedding 服务、没有索引、没有向量），
 *   而中文短句用二元组（bigram）重叠已经够准；更重要的是它零依赖、可解释、能离线跑。
 *
 * 排序（和 memory-card 的复习算法同一套口径）：
 *   · 至少命中 2 个二元组（短查询 1 个）；
 *   · 命中数除以记录长度开方，避免长文只靠体量赢；
 *   · 再乘重要度与新鲜度的小幅加权。
 *
 * 记忆 v2.1 Step 2（2026-12-05）：
 *   · G5：热卡 / 全量档案的候选、联想的种子与候选池、分析索引的构建与结果，全部在打分前过 VisibilityGate
 *     （默认 external + system；保留 visibilityContext 参数给以后她本人显式解封用）。
 *   · G3：每个线索词按本次候选语料里的文档频率衰减，cueWeight = 1/(1+ln(1+df))；
 *     门槛从「命中几个」变成「加权命中达到 need × 平均权重」——线索频率均匀时和原来完全一致，
 *     只靠满大街都是的词凑够命中数的记录会被压下去；冷态记忆最终分 × 0.35。
 *   · G1：只读。除了版本过期时重建可派生的 analysis-index.sqlite，不写任何权威文件、不改记录对象。
 */
import { accountScopeOf } from './qq-account-scope.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { cueWeight, relatedTo } from './memory-associate.js';
import {
  hadJudgmentJournal, hasConflictMark, hasHerJudgment, hotJudgmentHistory, inspectJudgments, judgmentFields, pendingLine, reviewSourceKey,
  judgmentReview, judgmentReviewKey, legacyViewMatches, multiLineSpeech, PASSAGE_NOTE, withoutJudgment,
} from './memory-judgments.js';
import { analysisRow, analysisIndexPath, analysisIndexCount, judgmentsWatermark, readAnalysisIndexMeta, rebuildAnalysisIndex, searchAnalyses } from './memory-analysis-index.js';
import {
  COLD_SCORE_FACTOR, DEFAULT_VISIBILITY_CONTEXT, createVisibilityGate, promptReaderKey, searchVisibilityContext, isCold, isRecalled, resolveSovereignty, sameArchiveTurn, sovereigntyVersion, visibilityFingerprint, visibilityStateCurrent,
} from './memory-sovereignty.js';
import { foldQuery } from './memory-query-index.js';
import { ambiguousMemoryIds, archiveQuery, continuedTurn, reflectionReader } from './memory-archive-query.js';
import { selectExcerpt } from './autobiography/excerpt.mjs';
import { cardSourceKey, compareCardSource, sourceFits } from './autobiography/source.mjs';
import { buildViewChain, foldViewChain, formatViewEvolution, formatRecordedView, selectRecordedView, recordedRangePage } from './memory-view-chain.js';
import { originalGap } from './memory-archive-proof.js';
import { GISTS_FILE, INFERRED_FILL_MARK, drillDownGist, visibleGistBodies, gistsReferencing, readGists,
  memoryDay as dayOf, traceExcerpt, quotedEvidence, boundedSearchText } from './memory-gist.js';
import { archiveSource, visitBoundArchive, sourceRelation, traceIndex, traceSource, sourceVersion, sourceVisibility, turnReader } from './memory-source-cache.js';
import { cardSendLabel, QQ_ORIGIN, reservedSideName } from './memory-tape-fields.js';
import { mapLegacyArchiveRecord, readMemoryLines, readVersionedFile, recordBodyText, hearsayAttribution, qqReplyOrderUnknown, isCollectedMemory } from './memory-trace.js';
import { CONFLICT_BUFFER_FILE, conflictPair, hearsayPrefix, matchesReceipt, pendingConflictsFor, readConflicts } from './memory-conflict-buffer.js';
import { classifyWorkingSelfMode } from './memory-working-self.js';
import { affectTags, fadedSalience, moodCongruence } from './memory-phenomenology.js';
import { CONFIRMED_FACT_SOURCES, visibleFactLines } from './memory-facts.js';
import { factSourceFilters } from './memory-vector-gate.js';
import { CHAPTERS_FILE, activeChapters, chapterForDay } from './memory-chapters.js';
import { EXTENDED_FILE, matchExtendedRefs } from './memory-extended.js';

/** 状态依存提取（编码特异性）：情绪标签重叠时的最大加权（完全重叠 ×1.3）。收尾 2026-12-05。 */
export const STATE_MATCH_ALPHA = 0.3;
import { CONCEPTS_FILE, matchConceptsInQuery, renderConceptLines } from './memory-concepts.js';
import path from 'node:path';

const MEMORY_ID_RE = /^mem_[A-Za-z0-9_.:-]{1,116}$/;
const GIST_CACHE = new Map(); // file -> { key, latest }

function statKey(file) {
  try { return sourceVersion(file); } catch { return ''; }
}

function cachedTraces(file) {
  return traceSource(file)?.rows ?? [];
}

// 过闸结果拥有自己的词面索引。文件、权限变化或读者切换都不能复用另一份结果。
const TRACE_VIEW_CACHE = new WeakMap();
function traceView(file, gate, context) {
  const rows = cachedTraces(file);
  if (!rows.length) return null;
  const selection = sourceVisibility(rows, gate, context);
  const hit = TRACE_VIEW_CACHE.get(selection);
  if (hit) return hit;
  const byId = traceIndex(file);
  const visible = rows.filter((r, i) => selection.has(i) && !r.epistemic_degraded && byId.get(r.trace_id) === r);
  const view = { visible, bodies: visible.map((r) => recordBodyText(r)), index: null, posById: null };
  TRACE_VIEW_CACHE.set(selection, view);
  return view;
}

function cjkBigramsOf(text) {
  const out = new Set();
  for (const run of String(text ?? '').match(/[\u4e00-\u9fa5]+/g) ?? []) {
    for (let i = 0; i + 2 <= run.length; i += 1) out.add(run.slice(i, i + 2));
  }
  return out;
}

function viewIndex(view) {
  if (view.index) return view.index;
  const index = new Map();
  view.bodies.forEach((body, i) => {
    for (const g of cjkBigramsOf(body)) {
      const list = index.get(g);
      if (list) list.push(i); else index.set(g, [i]);
    }
  });
  view.index = index;
  return index;
}

// 用最短的一列缩小“包含一整段原话”的范围。原句仍须逐字核对。
// 只有汉字双字词的列与 includes 完全相等。纯拉丁词和混排也必须能查到。
function matchingPositions(view, term, query = false) {
  const index = viewIndex(view);
  if (/^[\u4e00-\u9fa5]{2}$/.test(term)) return index.get(term) ?? [];
  let smallest = null;
  for (const g of cjkBigramsOf(term)) {
    const list = index.get(g);
    if (!list) return [];
    if (!smallest || list.length < smallest.length) smallest = list;
  }
  if (query && /[a-z]/.test(term)) {
    if (!view.latin) {
      view.latin = new Map();
      for (let i = 0; i < view.bodies.length; i++) {
        if (/[A-Za-z]/.test(view.bodies[i])) view.latin.set(i, foldQuery(view.bodies[i]));
      }
    }
    const out = [];
    for (const i of smallest ?? view.latin.keys()) if (view.latin.get(i)?.includes(term)) out.push(i);
    return out;
  }
  if (smallest) return smallest.filter((i) => view.bodies[i].includes(term));
  const out = [];
  for (let i = 0; i < view.bodies.length; i++) if (view.bodies[i].includes(term)) out.push(i);
  return out;
}

// 最多 24 个线索，用位掩码记录命中。保证按线索顺序累加以免浮点数改变并列顺序。
function weightedHits(mask, weights) {
  let sum = 0;
  for (let bits = mask; bits; bits &= bits - 1) sum += weights[31 - Math.clz32(bits & -bits)];
  return sum;
}

// 梗概和原迹最多各展开三条。原迹仍先按词面排、再按情绪温和加权，同分时保持原有次序。
function topInView(view, tokens, { exclude = null, stateTags = [] } = {}) {
  if (!tokens.length || !view?.bodies.length) return [];
  const masks = new Uint32Array(view.bodies.length);
  const docs = [];
  const weights = tokens.map((term, i) => {
    let count = 0;
    for (const pos of matchingPositions(view, term, true)) {
      if (!masks[pos]) {
        if (exclude?.(pos)) continue;
        docs.push(pos);
      }
      masks[pos] |= 1 << i;
      count++;
    }
    return cueWeight(count);
  });
  const need = tokens.length <= 2 ? 1 : 2;
  const mean = weights.reduce((a, b) => a + b, 0) / weights.length;
  const best = [];
  for (const index of docs) {
    const mask = masks[index];
    if (need === 2 && !(mask & (mask - 1))) continue;
    const weight = weightedHits(mask, weights);
    if (weight + 1e-9 < need * mean) continue;
    const base = weight / Math.sqrt(1 + view.bodies[index].length / 120);
    const tags = stateTags.length && view.visible[index]?.phenomenology?.affect_tags;
    const match = tags?.length ? moodCongruence(stateTags, tags) : 0;
    const score = base * (1 + STATE_MATCH_ALPHA * match);
    let i = 0;
    for (const item of best) {
      if (item.score < score || (item.score === score && (item.base < base || (item.base === base && item.index > index)))) break;
      i++;
    }
    if (i >= 3) continue;
    best.splice(i, 0, { index, match, base, score });
    if (best.length > 3) best.pop();
  }
  return best;
}

// 先过闸再算词频。被收起或损坏的轮廓不能挤掉正常命中，部分可见时只索引仍可读的原句。
// 缓存不保留可变的主权对象或返回结果。排名后用这一次的读者再读命中的几条。
const gistViews = new WeakMap();
function currentGists(file, tracesPath, legacyArchivePath, gate, context) {
  const all = cachedGists(file);
  const stamp = JSON.stringify([sourceVersion(tracesPath), legacyArchivePath, sourceVersion(legacyArchivePath),
    visibilityFingerprint(gate.state), context?.channel, context?.origin, promptReaderKey(context)]);
  let views = gistViews.get(all);
  if (!views) gistViews.set(all, views = new Map());
  const hit = views.get(stamp);
  if (hit) return hit;
  const traceById = traceIndex(tracesPath);
  const view = { ...visibleGistBodies(all, traceById, legacyArchivePath, gate, context), stamp };
  views.set(stamp, view);
  if (views.size > 4) views.delete(views.keys().next().value);
  return view;
}

/** 她的章节（按文件水位缓存）。 */
const CHAPTER_CACHE = new Map(); // file -> { key, list }
function cachedChapters(memoryDir) {
  const file = path.join(String(memoryDir), CHAPTERS_FILE);
  const key = sourceVersion(file, { digest: true });
  if (!key) return { list: [], current: () => true };
  const hit = CHAPTER_CACHE.get(file);
  if (hit && hit.key === key) return hit;
  const list = activeChapters(memoryDir);
  const current = () => {
    try { return sourceVersion(file, { digest: true }) === key; } catch { return false; }
  };
  if (!current()) throw Error('章节在读取时发生变化');
  const view = { key, list, current };
  CHAPTER_CACHE.set(file, view);
  if (CHAPTER_CACHE.size > 4) CHAPTER_CACHE.delete(CHAPTER_CACHE.keys().next().value);
  return view;
}

/** 把 `YYYY-MM-DD` 变成 `YYYY-MM-DD·「她起的名字」`（只在那天落在她的某个章节里时）。 */
function annotateChapters(out, chapters, now) {
  if (!chapters.length) return;
  const tag = (item) => {
    if (!item || typeof item.date !== 'string' || item.chapter) return;
    const c = chapterForDay(chapters, item.date, now);
    if (!c) return;
    item.chapter = c.title;
    item.chapter_version = c.version;
    item.date += '·「' + c.title + '」〔现名 v' + c.version + '〕';
  };
  for (const h of out.hits ?? []) tag(h);
  for (const t of out.recall?.traces ?? []) tag(t);
  for (const g of out.recall?.gists ?? []) for (const t of g.traces ?? []) tag(t);
  for (const d of out.drift ?? []) tag(d);
  for (const a of out.analyses ?? []) tag(a);
}

function cachedGists(file) {
  const key = statKey(file);
  if (!key) return [];
  const hit = GIST_CACHE.get(file);
  if (hit && hit.key === key) return hit.latest;
  const latest = [...readGists(file).latest.values()];
  GIST_CACHE.set(file, { key, latest });
  if (GIST_CACHE.size > 4) GIST_CACHE.delete(GIST_CACHE.keys().next().value);
  return latest;
}

function textTokens(text, limit = 24) {
  const tokens = [];
  const raw = String(text ?? '');
  for (const segment of raw.split(/[^\u4e00-\u9fa5A-Za-z0-9]+/)) {
    if (!segment) continue;
    if (/[\u4e00-\u9fa5]/.test(segment)) {
      for (let i = 0; i + 2 <= segment.length && tokens.length < limit; i += 1) {
        const token = segment.slice(i, i + 2);
        if (/^(一个|这个|那个|就是|什么|怎么|可以|不是|没有|还是|已经|我们|你们|他们|自己|现在|今天|明天|昨天|然后|因为|所以)$/.test(token)) continue;
        tokens.push(token);
      }
    } else if (segment.length >= 3 && tokens.length < limit) {
      tokens.push(segment.toLowerCase());
    }
  }
  return [...new Set(tokens)].slice(0, limit);
}

/** 同一天里两件事也要能分开：带上时分。 */
function timeOf(value) {
  const t = Date.parse(String(value ?? ''));
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 截断时留省略号，别让她把半句话当成原话。 */
const clip = (value, max) => boundedSearchText(value ?? '', max);

// 展示只能从过闸后选出的一个栏取一段。日常变换关键词时，冷却仍按
// 整栏内容判断。摘要只留在本次命中对象旁，不进入工具输出或缓存文件。
const excerptVersions = new WeakMap();
// The presenter can bind a rendered item to its exact source. Neither the
// source itself nor its digest travels in hits, JSON or model-facing text.
const hitSources = new WeakMap();
export function hitSourceKey(hit) { return hitSources.get(hit); }
export function cardVersion(hit, field) {
  return excerptVersions.get(hit)?.[field] ?? hit[field];
}

export function cardExcerpt(value, query, limit, tokens = textTokens(foldQuery(query))) {
  const text = String(value ?? '');
  if (!text.isWellFormed() || text.length > 1048576) return { text: '', excerpt: { unavailable: true } };
  if (text.length <= limit) return { text };
  const safe = s => s.length >= 2 && s.length <= 512 && s.isWellFormed() && s.trim();
  const cues = query.split(/\s+/u, 12).filter(safe);
  const piece = selectExcerpt(text, { cues, fragments: tokens.filter(safe).slice(0, 24), limit });
  if (!piece.text) return { text: '', excerpt: { unavailable: true } };
  const { before, after, more } = piece;
  return { text: (before ? '…' : '') + piece.text + (after ? '…' : ''),
    excerpt: { before, after, more } };
}

export function excerptLabel(part) {
  return !part ? '' : part.unavailable ? '【本栏未展示】' : '【节选】' + (part.more ? '【另有命中】' : '');
}

/** 整句已展示才省略。相同开头后面还可能有一句订正。 */
export function alreadyShown(hotText, text, sent) {
  const probe = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (probe.length < 6 || !hotText) return false;
  const shown = String(hotText).replace(/\s+/g, ' ');
  // 日常提示只有排版后的文字，不能用同文的另一个入口替代这条。也不据此绑定两条消息。
  if (sent) return shown.includes(sent + '：' + probe) || shown.includes(sent + '（私聊）：' + probe);
  return shown.includes(probe);
}

export function originalPart(text, part) {
  return text.slice(part?.before ? 1 : 0, part?.after ? -1 : undefined);
}

function withExcerpts(hit, row, query, tokens, hotText) {
  const versions = {};
  for (const [field, original, limit] of [['text', row.text, 220], ['reply', row.botReply, 120]]) {
    const piece = cardExcerpt(original, query, limit, tokens);
    hit[field] = piece.text;
    if (piece.excerpt) {
      hit[field + 'Excerpt'] = piece.excerpt;
      if (hotText && alreadyShown(hotText, original, field === 'text' ? hit.selfSendLabel : hit.replySendLabel)) {
        hit[field + 'AlreadyShown'] = true;
      }
      if (piece.text) versions[field] = [String(original).length, crypto.createHash('sha256').update(String(original)).digest('hex')];
    }
  }
  if (versions.text || versions.reply) excerptVersions.set(hit, versions);
  if (!hit.unsealed && (row.source === 'qq-owner' || row.source === 'qq-self')) {
    const key = cardSourceKey(row);
    if (key) hitSources.set(hit, key);
  }
  return hit;
}

export function readFullArchive(file, { maxRecords = Infinity } = {}) {
  return readFullArchiveReport(file, { maxRecords }).rows;
}

/**
 * 带"读没读到"的全量档案读取。
 * 2026-11-26（参考 dsh-world 的 coverage 设计）：读失败时不能只回一个空数组——
 * 那会让检索把「没读到」说成「没找到」。调用方据此区分这两种情况。
 */
export function readFullArchiveReport(file, { maxRecords = Infinity } = {}) {
  const target = String(file ?? '');
  if (!target) return { rows: [], ok: true, reason: '' };
  try {
    const snapshot = archiveSource(target);
    if (!snapshot) return { rows: [], ok: false, reason: `全量档案文件不存在（ENOENT）：${target}` };
    const rows = snapshot.rows;
    const limit = Number.isSafeInteger(maxRecords) && maxRecords > 0 && maxRecords < rows.length;
    return { rows: limit ? rows.slice(-maxRecords) : rows, ok: true, reason: '',
      ...(snapshot.incomplete ? { incomplete: true } : {}) };
  } catch (error) {
    return { rows: [], ok: false, reason: `全量档案读失败（${error?.code ?? error?.message ?? 'unknown'}）：${target}` };
  }
}

function rowBody(row) {
  return `${row.title ?? ''} ${row.text ?? ''} ${row.botReply ?? ''}`;
}

// 只裁这次要显示的原迹，先在正文里找线索，再把完整的相邻发言尽量带上。
// 整段过闸后才调用。省略标记放在引号外，不拼两段，也不把话里的换行当换人。
export function traceWindow(t, query, tokens = textTokens(foldQuery(query)), capacity = 220) {
  const text = t.text;
  if (text.length <= capacity) return t;
  const key = foldQuery(query);
  const layout = t.turnLayout?.length ? t.turnLayout : null;
  let next = 0, selected = 0, best = -1, at = 0, width = 0;
  const lines = (layout ?? [{ prefix: 0, length: text.length }]).map(({ prefix, length }, i) => {
    const start = next, end = start + length;
    next = end + 1;
    const body = foldQuery(text.slice(start + prefix, end));
    const pos = key ? body.indexOf(key) : -1;
    let score = 0, first = Infinity, size = 0;
    if (pos >= 0) { score = tokens.length + 1; first = pos; size = key.length; }
    else for (const word of tokens) {
      const j = body.indexOf(word);
      if (j < 0) continue;
      score++;
      if (j < first) { first = j; size = word.length; }
    }
    if (score > best) {
      best = score;
      selected = i;
      at = score ? first : 0;
      width = size;
    }
    return { start, end, prefix };
  });
  const { start, end, prefix } = lines[selected];
  if (end - start > capacity) {
    // 放不下整句，只保留一段连续正文。异常长的名字不能挤出正文，也不能靠名字猜身份。
    const named = layout && prefix <= capacity / 2;
    const room = capacity - (named ? prefix : 0), body = start + prefix;
    const readableStart = from => {
      // 字数够用时从附近的句首读起。不能越过命中处，也不能把分隔符当作下一句的开头。
      if (from === body) return from;
      const boundary = /[。！？!?；;\n]/;
      let lo = from;
      if (/[\uDC00-\uDFFF]/.test(text[lo])) lo++;
      if (boundary.test(text[lo - 1])) return lo;
      for (let i = lo; i < Math.min(lo + 24, body + at); i++) if (boundary.test(text[i])) return i + 1;
      return lo;
    };
    const following = lines[selected + 1];
    if (named && width && following && following.end - body - at <= room) {
      // 线索靠近句尾，左边让出的位置足够带上紧接的一整句。
      const lo = readableStart(following.end - room);
      return { ...t, text: text.slice(start, body) + text.slice(lo, following.end), excerpt: true,
        turnLayout: [{ ...layout[selected], length: prefix + end - lo, excerpt: true }, layout[selected + 1]] };
    }
    const offset = Math.max(0, Math.min(at - Math.floor(Math.max(0, room - width) / 2), end - body - room));
    const lo = readableStart(body + offset);
    let hi = Math.min(end, body + offset + room);
    if (/[\uD800-\uDBFF]/.test(text[hi - 1])) hi--;
    // 保留原文的可用边界。不要留下一个已知的表情或附件标记的前半截。
    const begin = text.lastIndexOf('[', hi - 1);
    if (begin > lo && hi - begin <= 40) {
      const marker = /^\[(?:表情|图片|动画表情|商城表情|转发消息|拍一拍|语音|视频|文件)[^\]\n]{0,30}\]/u.exec(text.slice(begin, end));
      if (marker && begin + marker[0].length > hi) hi = begin;
    }
    const snippet = (named ? text.slice(start, body) : '') + text.slice(lo, hi);
    const turnLayout = named ? [{ ...layout[selected], length: snippet.length, excerpt: true }] : [];
    if (t.reflection && !layout) {
      // 窗口只会缩小。累加在原迹内的位置，不能拿理由中的第二个「对…」重新划界。
      const offset = (t.reflection.offset ?? 0) + lo;
      return { ...t, text: snippet, reflection: { ...t.reflection, offset }, excerpt: true };
    }
    return { ...t, text: snippet, turnLayout, excerpt: true };
  }
  let left = selected, right = selected;
  while (right + 1 < lines.length || left) {
    const after = right, before = left;
    if (right + 1 < lines.length && lines[right + 1].end - lines[left].start <= capacity) right++;
    if (left && lines[right].end - lines[left - 1].start <= capacity) left--;
    if (after === right && before === left) break;
  }
  return { ...t, text: text.slice(lines[left].start, lines[right].end),
    turnLayout: layout.slice(left, right + 1), excerpt: true };
}

// 只比较这次确实呈现的记录。引用重合、文字相同、整段已经给过是三个不同的问题。
function tracePreviews(picked, hits, query, tokens) {
  const cards = picked.map(({ row }, i) => ({
    id: row.id,
    words: ['text', 'reply'].map(k => originalPart(hits[i][k], hits[i][k + 'Excerpt'])).filter(s => s.length >= 4),
    source: row.messageRefs?.length && accountScopeOf(row) ? mapLegacyArchiveRecord(row) : null,
  }));
  return (t, original) => {
    const out = traceWindow(t, query, tokens);
    let note = '';
    for (const card of cards) {
      if (card.id && t.trace_id === card.id) { note = '同一记录编号，版本另核'; break; }
      if (original && card.source) {
        const relation = sourceRelation(original, card.source);
        if (relation === 'shared_marker') { note = '与卡片的消息标记重合'; break; }
        if (relation === 'mixed_marker') { note = '与卡片有重合，另有消息摘要待核'; break; }
        if (relation === 'check_marker') note = '与卡片的同号消息摘要待核';
      }
      if (!note && card.words.some(word => out.text.includes(word))) note = '卡片有同文，来路另核';
    }
    return note ? { ...out, cardNote: note } : out;
  };
}

/**
 * 两段式钻取（记忆 v2.1 Step 4）：
 *   Stage 1：在 L2 梗概（每个 gist_id 只取最新版）里按轮廓词找事件簇，沿 trace_refs 无损穿透回 L1；
 *   Stage 2：直接在 L1 原迹里找未由此次梗概列出的细节。
 * 两段都过 VisibilityGate（穿透由 drillDownGist 把关）；转述显式标【转述/待核】。
 * 角色目录下没有 traces.jsonl / gists.jsonl 时返回 null（和 Step 3 完全一致）。
 */
function twoStageRecall({ memoryDir, archiveFile, query, tokens, gate, context, sovereignty, picked, hits, unreadable, stateTags = [] }) {
  const dir = String(memoryDir);
  const tracesPath = path.join(dir, 'traces.jsonl');
  const gistsPath = path.join(dir, GISTS_FILE);
  const hasTraces = fs.existsSync(tracesPath);
  const hasGists = fs.existsSync(gistsPath);
  if (!hasTraces && !hasGists) return null;
  const snapshot = hasTraces ? traceSource(tracesPath) : null;
  const traceRecords = snapshot?.rows ?? [];
  if (snapshot?.incomplete) unreadable.push({ source: 'traces', reason: '部分原迹行无法解析' });
  const shownTraceIds = new Set();
  const preview = tracePreviews(picked, hits, query, tokens);
  const turns = turnReader(tracesPath, gate, context);
  const reflection = reflectionReader(tracesPath, gate, context);

  const gists = [];
  let complete = null;
  if (hasGists) {
    // 在算词频、取前三名之前排除已失效的草案梗概，避免不可见正文挤掉正常命中。
    const traceById = hasTraces ? traceIndex(tracesPath) : new Map();
    const view = currentGists(gistsPath, tracesPath, archiveFile || path.join(dir, 'memory-card-full.jsonl'), gate, context);
    complete = view.complete;
    for (const { index } of topInView(view, tokens)) {
      const drill = drillDownGist(view.visible[index], {
        tracesPath, legacyArchivePath: archiveFile || path.join(dir, 'memory-card-full.jsonl'),
        sovereigntyState: sovereignty, context, traceRecords, traceById,
      });
      if (!drill.found || drill.withheld) continue; // 依托的原迹都看不见：连梗概也不给
      // 梗概里有被收起 / 删掉的部分：梗概正文不给；而且只有当查询本身对得上还看得见的原迹时才出现，
      // 否则「用被删那件事的词去搜、搜出和它绑在一起的另一件事」也是一种间接泄露。
      if (drill.summary_withheld && !topInView({ bodies: drill.traces.map((t) => t.text ?? '') }, tokens).length) continue;
      const readable = drill.traces.filter(t => !t.epistemic_degraded);
      if (!readable.length) continue;
      for (const t of readable) shownTraceIds.add(t.trace_id);
      gists.push({
        gist_id: drill.gist.gist_id,
        version: drill.gist.version,
        summary: drill.summary_withheld ? '' : clip(drill.gist.summary, 120),
        summary_withheld: Boolean(drill.summary_withheld),
        ...(drill.includes_relay && { includes_relay: true }),
        traces: readable.map(t => preview({ ...t, date: dayOf(t.event_start ?? t.created_at) },
          t.layer === 'l1' ? traceById.get(t.trace_id) : null)),
        inferred_segments: drill.inferred_segments,
        epistemic_degraded: drill.epistemic_degraded,
        brokenRefs: drill.brokenRefs,
        hiddenCount: drill.hiddenCount,
      });
    }
  }

  const traces = [];
  if (traceRecords.length) {
    // 卡片含有本段一句话，不能说明后面的改口也已经给过。
    const view = traceView(tracesPath, gate, context);
    const exclude = i => shownTraceIds.has(view.visible[i].trace_id);
    for (const { index, match } of topInView(view, tokens, { exclude, stateTags })) {
      const record = view.visible[index];
      traces.push(preview({
        trace_id: record.trace_id,
        ...(context.origin === 'her_explicit_unseal' && !gate.isVisible(record, DEFAULT_VISIBILITY_CONTEXT)
          && { unsealed: true, includes_recall: isRecalled(record, gate.state) }),
        date: dayOf(record.event_span?.start_at ?? record.created_at),
        text: view.bodies[index],
        ...turns(record).view, ...reflection(record),
        ...hearsayAttribution(record),
        source_type: record.provenance?.source_type ?? null,
        hearsay: record.provenance?.source_type === 'external_hearsay',
        ...(Array.isArray(record.payload?.speakers) && record.payload.speakers.length ? { speakers: record.payload.speakers } : {}),
        ...(match > 0 ? { state_match: Math.round(match * 100) / 100 } : {}),
        ...(record.epistemic_degraded ? { epistemic_degraded: true } : {}),
      }, record));
    }
    if (traces.length) {
      // 梗概没有用这个词，原话仍可能在其中。只提示此刻全部依据可用的当前梗概。
      if (complete?.length) {
        const refs = gistsReferencing(gistsPath, traces.map(t => t.trace_id), complete);
        for (const t of traces) {
          const ids = refs.get(t.trace_id);
          if (ids?.length) t.gist_ids = ids;
        }
      }
      const pending = pendingConflictsFor(path.join(dir, CONFLICT_BUFFER_FILE), traces.map((t) => t.trace_id));
      const index = pending.length && !traceSource(tracesPath)?.incomplete ? traceIndex(tracesPath) : null;
      const safe = pending.filter(c => conflictPair(c, index, gate, context));
      for (const t of traces) {
        const conflict = safe.find((c) => c.incoming_trace_id === t.trace_id || c.existing_trace_id === t.trace_id);
        if (conflict) t.conflict = { conflict_id: conflict.conflict_id, reason: conflict.conflict_reason, role: conflict.incoming_trace_id === t.trace_id ? 'incoming' : 'existing' };
      }
    }
  }
  return gists.length || traces.length ? { gists, traces } : null;
}

/**
 * 一条原迹的显著性：优先 phenomenology.salience_score，其次 EST 写的 salience。
 * 2026-12-06：只有负向情绪的旧事随时间变淡（fadedSalience）——只影响它会不会自己浮上来，原文和检索命中不变。
 */
function salienceOf(record) {
  return fadedSalience(record);
}

/**
 * 单跳受控漂移（Step 5 · 路径 C）：以最高分的首跳命中为种子，在已过闸的 L1 原迹里只跳一步：
 *   1. 同一粗粒度事件簇（event_span.parent_episode_id）里显著性最高的情感峰值；
 *   2. 否则，和种子共享高区分度线索（低 df 的二元组）的跨时期高显著原迹。
 * 显著性低于 minSalience 就安静返回 []；最多 budget 条（策略里是 1）。不调模型。
 */
const MEDIA_ONLY_RE = /^(?:(?:[^\s：:，。！？]{1,12}[：:]\s*)?(?:\[(?:表情|图片|动画表情|商城表情|转发消息|拍一拍|语音|视频|文件)(?:[^\]\n]{0,30})?\]\s*)+)+$/u;

function singleHopDrift({ memoryDir, gate, context, picked, recall, budget = 1, minSalience = 0.72 }) {
  if (!budget) return [];
  const tracesPath = path.join(String(memoryDir), 'traces.jsonl');
  if (!fs.existsSync(tracesPath)) return [];
  const view = traceView(tracesPath, gate, context);
  const visible = view?.visible ?? [];
  if (!visible.length) return [];
  const exclude = new Set([
    ...(recall?.traces ?? []).map((t) => t.trace_id),
    ...(recall?.gists ?? []).flatMap((g) => g.traces.map((t) => t.trace_id)),
    ...picked.map((item) => item.row.trace_id ?? item.row.id),
  ].filter(Boolean));

  // 种子：热卡首跳命中（找到包含它原话的那条事件原迹），没有就用两段式钻取的第一条原迹
  let seedText = '';
  let seedTrace = null;
  if (picked.length) {
    seedText = String(picked[0].row.text ?? '');
    const core = seedText.slice(0, 60);
    seedTrace = core.length >= 4 ? (visible[matchingPositions(view, core)[0]] ?? null) : null;
  } else {
    const firstId = recall?.traces?.[0]?.trace_id ?? recall?.gists?.[0]?.traces?.[0]?.trace_id;
    if (firstId && !view.posById) {
      view.posById = new Map();
      visible.forEach((r, pos) => { if (!view.posById.has(r.trace_id)) view.posById.set(r.trace_id, pos); });
    }
    seedTrace = firstId ? visible[view.posById.get(firstId)] ?? null : null;
    seedText = seedTrace ? recordBodyText(seedTrace) : '';
  }
  if (!seedText) return [];
  if (seedTrace) exclude.add(seedTrace.trace_id);
  // 只检查同事件或稀有线索实际指到的原迹。显著性会随时间衰减，不能缓存达标结论。
  const eligible = (r) => !exclude.has(r.trace_id) && salienceOf(r) >= minSalience && !MEDIA_ONLY_RE.test(recordBodyText(r).trim());
  const episode = seedTrace?.event_span?.parent_episode_id;
  let via = '';
  if (episode && !view.episodes) {
    view.episodes = new Map();
    for (const r of visible) {
      const id = r.event_span?.parent_episode_id;
      if (!id) continue;
      if (!view.episodes.has(id)) view.episodes.set(id, []);
      view.episodes.get(id).push(r);
    }
  }
  let candidates = episode ? view.episodes.get(episode).filter(eligible) : [];
  if (candidates.length) {
    via = 'same_episode';
  } else {
    // 高区分度线索：种子的中文二元组里，在可见原迹中出现不超过 3 次的（用倒排索引数，不再逐条切二元组）
    const index = viewIndex(view);
    const rareDocs = new Set();
    for (const g of cjkBigramsOf(seedText)) {
      const list = index.get(g);
      if (list && list.length <= 3) for (const d of list) rareDocs.add(d);
    }
    candidates = [...rareDocs].sort((a, b) => a - b).map((i) => visible[i]).filter(eligible);
    via = 'shared_rare_cue';
  }
  return candidates
    .sort((a, b) => salienceOf(b) - salienceOf(a))
    .slice(0, Math.max(0, Math.min(1, budget)))
    .map((r) => traceWindow({
      trace_id: r.trace_id,
      date: dayOf(r.event_span?.start_at ?? r.created_at),
      text: recordBodyText(r),
      source_type: r.provenance?.source_type ?? null,
      ...turnReader(tracesPath, gate, context)(r).view, ...reflectionReader(tracesPath, gate, context)(r),
      ...hearsayAttribution(r),
      ...(Array.isArray(r.payload?.speakers) && r.payload.speakers.length ? { speakers: r.payload.speakers } : {}),
      salience: Math.round(salienceOf(r) * 100) / 100,
      via,
    }, '', [], 160));
}

// 工具、主动检索与自动召回共享同版本的判断。手传 Map 或数组仅在该次查询内生效。
const journals = new Map();
function journalFor(memoryDir, hotRows) {
  const dir = String(memoryDir);
  const key = judgmentsWatermark(dir);
  const had = key !== 'unreadable' && hadJudgmentJournal(dir);
  const prior = journals.get(dir);
  if (prior?.key === key && prior.reviewKey === judgmentReviewKey(hotRows, had, prior.review.sources)) return prior;
  const raw = inspectJudgments(dir, { history: true, confirmedOnly: true, verifyRows: hotRows });
  const stable = !raw.unreadable && key !== 'unreadable' && key === judgmentsWatermark(dir);
  // 跨版本重新读取时尤其不能只清空历史，否则打分还会悄悄采用卡里的旧字段。
  const review = judgmentReview(hotRows, stable ? raw : { ...raw, unreadable: true }, had);
  const reviewKey = judgmentReviewKey(hotRows, had, review.sources);
  const originals = stable ? historyMap(raw.history) : new Map();
  const history = cardHistory(originals, review);
  // 只有热卡能承接旧来源号。正式编号一旦有过自己的判断或移除记录，不再借旧号。
  const hot = review.aliases.size ? new Map(history) : history;
  for (const [id, alias] of review.aliases) {
    const series = history.get(alias);
    if (series) hot.set(id, series.map(item => ({ ...item, id })));
  }
  const snapshot = { key, reviewKey, review, originals, history, hot, unverified: raw.unverified, removed: raw.removedTargets,
    // 损坏后保留旧的保护位供兼容查询。它不进当前判断、权重、索引或自动回想。
    protectedKeep: stable && raw.malformed ? new Map([...raw.latest].map(([id, j]) => [id, j.keep])) : null,
    incomplete: !stable || review.unavailable };
  if (stable) {
    journals.set(dir, snapshot);
    if (journals.size > 4) journals.delete(journals.keys().next().value);
  }
  return snapshot;
}

function currentJournal(dir, snapshot, records) {
  if (!snapshot) return true;
  try {
    return snapshot.key === judgmentsWatermark(dir)
      && snapshot.reviewKey === judgmentReviewKey(records, snapshot.key !== 'unreadable' && hadJudgmentJournal(dir), snapshot.review.sources);
  } catch { return false; }
}

// 冲突裁决只挂在原迹上，不能写入普通卡片的理由、持久分析索引或全档缓存。
// 之后独立写下的新看法仍然成立，不能把转述带进年轮。
function cardHistory(history, review) {
  if (review?.unavailable) return new Map();
  let cards;
  for (const [id, series] of history) {
    const cut = review?.withheld(id) ? series.length - 1 : series.findLastIndex(j => hasConflictMark(j)
      || (j.trigger_type === 'mismatch_reappraisal' && j.id === j.target_trace_id && String(id).startsWith('tr_')));
    if (cut < 0) continue;
    cards ??= new Map(history);
    if (cut === series.length - 1) cards.delete(id);
    else cards.set(id, series.slice(cut + 1));
  }
  return cards ?? history;
}

function traceViews(dir, history, gate, context, disk) {
  const file = path.join(dir, 'traces.jsonl');
  let book, index;
  return id => {
    if (disk.incomplete || disk.unverified.has(id)) return [];
    let series = history.get(id);
    if (!series?.length) return [];
    // 手传历史没有空位行。凡本机有过真删断点，只能沿用断点后的原版，并核对最后一条。
    if (history !== disk.originals && disk.removed.has(id)) {
      const retained = disk.originals.get(id);
      if (disk.incomplete || !retained?.length || !retained.at(-1).view_id
        || retained.at(-1).view_id !== series.at(-1)?.view_id) return [];
      const ids = new Set(series.map(j => j.view_id));
      series = retained.filter(j => j.view_id && ids.has(j.view_id));
    }
    let cut = 0;
    for (const [i, j] of series.entries()) {
      if (j.id !== id || j.removed_conflict) { cut = i + 1; continue; }
      if (!hasConflictMark(j) && !(j.trigger_type === 'mismatch_reappraisal' && j.id === j.target_trace_id)) continue;
      book ??= readConflicts(path.join(dir, CONFLICT_BUFFER_FILE));
      if (book.warnings.length || traceSource(file)?.incomplete) { cut = i + 1; continue; }
      index ??= traceIndex(file);
      const pair = c => conflictPair(c, index, gate, context);
      if (j.conflict_source) {
        const c = book.latest.get(j.conflict_source.conflict_id);
        if (!matchesReceipt(c, pair(c), j)) cut = i + 1;
        continue;
      }
      const links = legacyViewMatches(j, book.all);
      if (links.length ? links.length !== 1 || !pair(links[0]) : hasConflictMark(j)
        || book.all.some(c => j.view_id && c.resolution?.view_id === j.view_id)) cut = i + 1;
    }
    // 不能把断点前的旧版当成今天的判断。后续独立写下的观点仍然可以单独成立。
    return cut ? series.slice(cut) : series;
  };
}

function historyMap(list) {
  const map = new Map();
  for (const judgment of Array.isArray(list) ? list : []) {
    if (!map.has(judgment.id)) map.set(judgment.id, []);
    map.get(judgment.id).push(judgment);
  }
  return map;
}

// Do not use a later version to bridge a judgment whose source no longer
// matches. Older versions can still be read on their own with view_at.
function viewsForCard(row, history) {
  const series = history?.get(row.id);
  if (!series?.length) return [];
  const cut = series.findLastIndex(j => !sourceFits(row, j));
  return cut === -1 ? series : series.slice(cut + 1);
}

function evolutionOf(row, judgmentHistory) {
  if (!row?.id || !judgmentHistory) return null;
  const chain = buildViewChain(row.id, viewsForCard(row, judgmentHistory));
  if (chain.totalCount < 2) return null;
  const folded = foldViewChain(chain);
  return { folded, text: formatViewEvolution(folded) };
}

// 回看只接受精确编号。不能先做通用搜索再裁剪结果，连排序、联想、梗概都可能带入后见信息。
// 这条低频路径现读卡和权限，只核对目标与同轮副本。完整判断日志仅在本次读取中使用。
export function readRecordedView(memoryDir, id, at, context = DEFAULT_VISIBILITY_CONTEXT) {
  return readViewSnapshot(memoryDir, id, at, context);
}

export function readRecordedRange(memoryDir, id, range, context = DEFAULT_VISIBILITY_CONTEXT, maxChars = 1800) {
  return readViewSnapshot(memoryDir, id, range, context, { maxChars });
}

// 查阅和写入都走同一条严格的原件与前驱核验路径。只允许当前普通可读的正式热卡。
// 不开放解封选项，不把卡片附文、目录、其他判断或原件摘要送出本机工具。
export function readJudgmentReview(memoryDir, id) {
  return readViewSnapshot(memoryDir, id, null, DEFAULT_VISIBILITY_CONTEXT, null, true);
}

function prepareReview(dir, row, chain, previous, current) {
  const latest = chain.latest;
  const display = pendingLine(row, { withReply: false });
  const source = reviewSourceKey(row);
  if (!source) return null;
  const relation = latest && compareCardSource(latest, source);
  if (relation === 'invalid') return null;
  const prior = latest ? formatRecordedView(selectRecordedView(chain, chain.totalCount)) : '没有可接续的既有判断。';
  if (!display || prior.startsWith('篇幅不足')) return null;
  const origin = path.resolve(dir);
  const token = 'jr1.' + crypto.createHash('sha256').update(JSON.stringify([
    origin, source, display, previous ?? null, chain.timeline,
  ])).digest('hex');
  const text = [
    '当前卡片预览，仅供认领前核对。节选可能缺少后半句，先核清原话。',
    display, prior,
    relation === 'reviewed' && '这份原件与上次核对时相符。',
    relation === 'recorded' && '这份卡片与上次保存判断时相符。只核写入时的卡片，不证明当时读过。',
    relation === 'unknown' && '上版没有写入时的原件摘要，不能确定当时的卡片内容。',
    relation === 'changed' && (latest.reviewed_source
      ? '原件与上次核对时不同。不能将旧判断当成对现有文字的确认。'
      : '这份卡片与上次保存判断时不同。不能将旧判断当成对现有文字的确认。'),
    '如要依据此版改动，在同一项 verdicts 中填入下面的核对码，单独提交。',
    'expected_review=' + token,
  ].filter(Boolean).join('\n');
  if (text.length > 1800) return null;
  return Object.freeze({ text, source, token, current,
    accepts: (memoryDir, candidate, ref) => path.resolve(memoryDir) === origin &&
      ref === previous && reviewSourceKey(candidate) === source,
  });
}

function readViewSnapshot(memoryDir, id, at, context, rangeOptions, forReview = false) {
  if (!memoryDir || typeof id !== 'string' || !MEMORY_ID_RE.test(id)) return null;
  const cardFile = path.join(memoryDir, 'memory-card.json');
  const archiveFile = path.join(memoryDir, 'memory-card-full.jsonl');
  const versions = () => [
    sourceVersion(cardFile, { digest: true }), sourceVersion(archiveFile, { digest: true }),
    judgmentsWatermark(memoryDir), sovereigntyVersion(memoryDir),
  ];
  try {
    const before = versions();
    if (!before[0] || before.some(v => v.includes('unreadable'))) return null;
    const state = resolveSovereignty({ memoryDir });
    if (state.warnings?.length) return null;
    const gate = createVisibilityGate(state);
    const hot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(cardFile, before[0])))?.records;
    if (!Array.isArray(hot)) return null;
    const active = hot.filter(row => row?.id === id);
    if (active.length > 1 || (forReview && !active.length)) return null;
    let saved, duplicate = false;
    const locate = item => {
      if (item.id !== id) return;
      if (saved) duplicate = true;
      saved = item;
    };
    // 没有热卡时先定位唯一原件，随后重扫。异号旧副本可能排在原件前面。
    if (!active.length && before[1]) {
      for (const line of readMemoryLines(archiveFile, before[1])) {
        if (!line || (!line.includes(id) && !line.includes('\\'))) continue;
        locate(JSON.parse(line));
      }
    }
    const row = active[0] ?? saved;
    if (duplicate || !row || typeof row.text !== 'string' || !row.text.trim()) return null;
    let unsealed = false, denied = false, other = false;
    const review = item => {
      if (item && item.id !== id && item.createdAt === row.createdAt && item?.speaker === row.speaker
        && item?.source === row.source && item?.conversationKey === row.conversationKey) other = true;
      if (item?.id !== id && !sameArchiveTurn(row, item)) return;
      if (!gate.isVisible(item, context) || (forReview && (item.sensitive || item.manual || item.firstMet || isCollectedMemory(item)))) denied = true;
      if (!gate.isVisible(item, DEFAULT_VISIBILITY_CONTEXT)) unsealed = true;
    };
    for (const item of hot) review(item);
    if (before[1] && !visitBoundArchive(archiveFile, before[1], item => {
      if (active.length) locate(item);
      review(item);
    })) return null;
    if (denied || duplicate) return null;
    const extended = active.length && saved && originalGap(row, saved);
    if (extended && (other || extended !== 'content' || !continuedTurn(row, saved))) return null;
    const j = inspectJudgments(memoryDir, { history: true, verifyTarget: id, expectedContent: before[2], onlyTarget: true,
      ...(forReview && { references: true, checkAlias: String(row.sourceId ?? '').trim() }),
    });
    if (j.unreadable || j.malformed || !j.continuous || j.removedTargets.has(id)) return null;
    const chain = buildViewChain(id, j.history);
    // 真删的空位不能悄悄重编号。涉及转述的裁决只在双原迹均可核对的专用路径展示。
    if (chain.timeline.some(hasConflictMark)) return null;
    if (forReview) {
      if (unsealed || (!chain.latest && (hasHerJudgment(row) || hasHerJudgment(saved) || j.aliasSeen ||
        (!j.anyRow && hadJudgmentJournal(memoryDir))))) return null;
      const current = () => versions().every((v, i) => v === before[i]) &&
        visibilityStateCurrent(state, memoryDir) && (!!j.anyRow || !hadJudgmentJournal(memoryDir));
      const result = prepareReview(memoryDir, row, chain, j.refs.get(id), current);
      return result && current() ? result : null;
    }
    const result = rangeOptions ? recordedRangePage(chain, at, {
      ...rangeOptions, unsealed,
      binding: [path.resolve(memoryDir), id, context.channel, context.origin, before[0], before[1], before[3]],
    }) : selectRecordedView(chain, at);
    if (!result || versions().some((v, i) => v !== before[i]) || !visibilityStateCurrent(state, memoryDir)) return null;
    return rangeOptions ? result : { view: result, unsealed };
  } catch {
    return null;
  }
}

// 读时投影最新整版，0 分和空理由同样有效。档案通常早于认领写入，绝不能就地改缓存。
function judgedRow(row, history) {
  const latest = history?.get(row.id)?.at(-1);
  if (!latest) return row;
  return { ...row, ...judgmentFields(latest) };
}

// 自动回想比主动检索更窄。旧记录未必保存 isOwner，核对入库来源及会话范围，未知来源不放行。
function isPrivateConversation(row, ownerPrivateKey) {
  if (!/^private:.+/.test(ownerPrivateKey)) return false;
  if (row.private !== true || row.groupId || row.kind === 'group' || row.sensitive) return false;
  if (row.privacy_domain && row.privacy_domain !== 'shared_with_owner') return false;
  if (row.privacyDomain && row.privacyDomain !== 'shared_with_owner') return false;
  if (row.source === 'pet-owner' || row.source === 'pet-self') return row.conversationKey === 'pet';
  return (row.source === 'qq-owner' || row.source === 'qq-self') && row.conversationKey === ownerPrivateKey;
}

function speakerOf(row) {
  if (row.isSelf === true || ['qq-self', 'pet-self'].includes(row.source)) return '她自己';
  if (row.isOwner === true || ['qq-owner', 'pet-owner'].includes(row.source)) return '主人';
  // 旧卡没有 source 字段，以当年写入的主人角色标记为准。有来源的聊天不能靠昵称冒充。
  if (!row.source && row.speaker === '主人') return '主人';
  if (!row.speaker) return ['qq-private', 'qq-group'].includes(row.source) ? '别人' : '说话人未标明';
  if (reservedSideName(row.speaker) || /^(我|你|她自己|主人|你说|我说|自己当时说)$|[\n\r：:]/.test(row.speaker)) return '别人';
  return row.speaker;
}

/**
 * 检索。
 * @param {object} options
 * @param {string[]} options.sources  要查的集合：'card'（当前记忆卡）/ 'full'（全量档案）/ 'kept'（仅明确保留的私聊旧事）/ 'facts'（事实层）
 * @param {object} [options.sovereigntyState] 主权状态；不传就按 memoryDir 现读，缺目录时用卡上挂的
 * @param {object} [options.visibilityContext] 默认 { channel: 'external', origin: 'system' }
 */
export function searchMemories({
  query = '',
  hotText = '',
  card = null,
  archiveFile = '',
  ownerPrivateKey = '',
  memoryDir = '',
  sources = ['card', 'full', 'facts'],
  limit = 6,
  now = Date.now(),
  judgmentHistory = null,
  sovereigntyState = null,
  visibilityContext = DEFAULT_VISIBILITY_CONTEXT,
  // Step 5：Working Self 三态门控 + 会话启动效应（纯内存）+ 单跳漂移
  mode = 'auto',
  hasToolCall = false,
  idleMinutes = 0,
  enableDrift = true,
  primingCache = null,
  driftMinSalience = 0.72,
  // 收尾（2026-12-05）：当下的情绪状态（情绪标签）。不传就从查询本身读；用来给情绪相近的原迹温和加权。
  stateTags = null,
  wholePhrase = false,
} = {}) {
  const q = String(query ?? '').trim();
  const directId = MEMORY_ID_RE.test(q) ? q : '';
  const lexical = !directId && /[a-zA-Z]/.test(q) ? foldQuery : (text) => text;
  const normalized = lexical(q);
  // 只给明确的短引文用。先按一段连续文字查，再取前几名，
  // 否则一排较短的近似句会先挤掉唯一的原话。展示层还要在实际发言中复核。
  const phrase = wholePhrase === true && !directId && q.length >= 3 && q.length <= 36;
  const tokens = directId ? [directId] : phrase ? [normalized] : textTokens(normalized, 24);
  const out = { query: q, hits: [], scanned: 0, sourceCounts: {}, unreadable: [] };
  if (!tokens.length) {
    return { ...out, error: '查询词太短（至少两个字，或一个英文词）' };
  }
  const sovereignty = resolveSovereignty({ sovereigntyState, card, memoryDir });
  const changed = (reason = '原件或权限发生变化，请稍后重查。') => ({
    query: q, hits: [], scanned: 0, sourceCounts: {}, unreadable: [{ source: 'visibility', reason }], drift: [], error: reason,
  });
  if (sovereignty.warnings?.length) return changed('权限或来源不完整，请先核对原件。');
  const gate = createVisibilityGate(sovereignty);
  const reader = visibilityContext ?? DEFAULT_VISIBILITY_CONTEXT;
  const policy = classifyWorkingSelfMode(q, {
    mode: mode === 'auto' ? undefined : mode, hasToolCall, channel: reader.channel, idleMinutes, enableDrift,
  });
  out.workingSelf = { mode: policy.mode, reason: policy.reason };
  out.drift = [];
  // 专注态不看情绪（排错时不该因为心情去翻旧事）；其余用调用方给的，或从查询本身读
  const state = policy.mode === 'focused' ? [] : (Array.isArray(stateTags) && stateTags.length ? stateTags.filter((t) => typeof t === 'string') : affectTags(q));
  if (state.length) out.stateTags = state;
  const full = sources.includes('full');
  const keptOnly = !full && sources.includes('kept');
  const hotRows = Array.isArray(card?.records) ? card.records : [];
  if (Array.isArray(judgmentHistory)) judgmentHistory = historyMap(judgmentHistory);
  const supplied = Boolean(judgmentHistory);
  // 即使只查事实层，分析索引也可能被用到。不能另走未经核验的重建路径。
  const disk = memoryDir ? journalFor(memoryDir, hotRows) : null;
  const journal = supplied ? null : disk;
  const review = disk?.review;
  const sourcesCurrent = () => visibilityStateCurrent(sovereignty, memoryDir) && currentJournal(memoryDir, disk, hotRows);
  const originalHistory = supplied ? judgmentHistory : disk?.originals;
  if (journal) judgmentHistory = journal.history;
  else if (supplied) judgmentHistory = cardHistory(judgmentHistory, review);
  if (disk?.incomplete) out.unreadable.push({ source: 'judgments', reason: '判断日志缺失或不完整，当前判断待核' });
  if (!archiveFile && memoryDir && (full || keptOnly)) {
    const fallback = path.join(String(memoryDir), 'memory-card-full.jsonl');
    if (fs.existsSync(fallback)) archiveFile = fallback;
  }
  const report = full || keptOnly ? readFullArchiveReport(archiveFile) : null;
  const context = searchVisibilityContext(reader, [hotRows, report?.rows ?? []]);
  const archive = report?.ok ? archiveQuery(report.rows, hotRows, {
    gate, context, full, card: sources.includes('card'), bodyOf: rowBody, journal,
    history: judgmentHistory, owner: ownerPrivateKey, isPrivate: isPrivateConversation,
  }) : null;
  if (sources.includes('card')) {
    judgmentHistory = journal ? journal.hot : hotJudgmentHistory(hotRows, judgmentHistory, review);
  }
  // A full-archive row may share the hot card id while its actual words
  // differ. Recheck the row used for this particular score and display.
  const withheld = (row, history = judgmentHistory) => review?.withheld(row.id, row) ||
    !sourceFits(row, history?.get(row.id)?.at(-1));
  const hiddenTwins = archive?.hiddenTwins ?? ambiguousMemoryIds(hotRows);
  const visibleCardRecords = Array.isArray(card?.records) ? gate.filterVisibleRecords(
    hiddenTwins.size ? hotRows.filter((row) => !hiddenTwins.has(row.id)) : hotRows, context,
  ) : null;
  const need = tokens.length <= 2 ? 1 : 2;
  const rawQuery = q.length <= 4 ? normalized : '';

  // 第一遍：只收至少碰到一个线索的候选，顺手数每个线索的文档频率 df。
  const candidates = [];
  const df = new Array(tokens.length).fill(0);
  let rawDf = 0;
  const collect = (list, kind) => {
    for (const row of list) {
      if (directId && row.id !== directId) continue;
      if (phrase && ![row.text, row.botReply].some(field => typeof field === 'string' && field.includes(q))) continue;
      const body = directId || lexical(rowBody(row));
      let mask = 0;
      let hits = 0;
      for (let i = 0; i < tokens.length; i++) {
        if (!body.includes(tokens[i])) continue;
        mask |= 1 << i;
        df[i]++;
        hits++;
      }
      const rawHit = Boolean(rawQuery) && body.includes(rawQuery);
      if (rawHit) { rawDf++; hits += 2; }
      if (hits >= need) candidates.push({ row, kind, length: body.length, hits, mask, rawHit });
    }
  };

  if (sources.includes('card')) {
    if (visibleCardRecords) {
      out.scanned += visibleCardRecords.length;
      out.sourceCounts.card = visibleCardRecords.length;
      collect(visibleCardRecords, 'card');
    } else {
      out.unreadable.push({ source: 'card', reason: '记忆卡这次没读到' });
    }
  }
  if (archive) {
    if (report.incomplete) out.unreadable.push({ source: 'full', reason: '全量档案有部分行无法核对' });
    out.scanned += archive.count;
    out.sourceCounts.full = archive.count;
    const terms = rawQuery ? [...tokens, rawQuery] : tokens;
    collect(archive.select({ terms, directId, preferHot: sources.includes('card') && !directId }), 'full');
  } else if (report) {
    out.unreadable.push({ source: 'full', reason: report.reason });
  }

  // 第二遍：按线索区分度加权打分。
  const weights = df.map((n) => cueWeight(n));
  const rawWeight = cueWeight(rawDf);
  const meanWeight = weights.reduce((a, b) => a + b, 0) / weights.length;
  const rows = [];
  for (const { row: original, kind, length, hits, mask, rawHit } of candidates) {
    const weighted = weightedHits(mask, weights) + (rawHit ? 2 * rawWeight : 0);
    if (weighted + 1e-9 < need * meanWeight) continue;
    // 若有启动效应，回调仍拿到完整投影。其余查询只对最后选出的几条展开判断。
    const pending = withheld(original);
    const base = pending ? withoutJudgment(original) : original;
    const row = primingCache && !pending ? judgedRow(base, judgmentHistory) : base;
    const latest = !pending && !primingCache && judgmentHistory?.get(row.id)?.at(-1);
    const score = weighted / Math.sqrt(1 + length / 120);
    const created = Date.parse(row.createdAt ?? '');
    const ageDays = Math.max(0, (now - created) / 86400000);
    const recency = Number.isFinite(ageDays) ? 1 + Math.min(0.35, 0.35 / (1 + ageDays / 3)) : 1;
    // 2026-11-19：检索排序也看她的判断；没认领不加权（中性 1）。
    const herRaw = latest ? latest.importance : row.herImportance;
    const her = herRaw === null || herRaw === undefined || herRaw === '' ? null : Number(herRaw);
    const importance = Number.isFinite(her) ? 1 + Math.min(0.5, her / 200) : 1;
    const temperature = isCold(row, sovereignty) ? policy.coldFactor : 1;
    // 会话启动效应（纯内存）：刚聊过的温和升温，同一件事里没被选中的短暂微降
    const primed = primingCache ? 1 + primingCache.getAdjustment(row, now) : 1;
    rows.push({ row, kind, pending, protectedKeep: original.herKeep === true, created, score: score * recency * importance * temperature * primed, hits });
  }

  rows.sort((a, b) => (b.score - a.score) || (b.created - a.created));

  // 同刻同文可以是不同的人、不同会话，或者接着不同的答复。跨层副本已在 archiveQuery 核对。
  const pickedIds = new Set();
  const picked = [];
  for (const item of rows) {
    if (item.row.id && pickedIds.has(item.row.id)) continue;
    if (item.row.id) pickedIds.add(item.row.id);
    if (!primingCache && !item.pending) item.row = judgedRow(item.row, judgmentHistory);
    picked.push(item);
    if (picked.length >= Math.max(1, Math.min(20, Math.round(limit) || 6))) break;
  }

  // QQ 旧卡可能只有两端时间。可以说明先后，不能从时间推断她在回答哪条。
  const replyEvidence = row => {
    const label = cardSendLabel(row);
    const order = qqReplyOrderUnknown(row) ? { replyOrderUnknown: true }
      : row.source === 'qq-owner' && row.botReply ? { replySequenceOnly: true } : {};
    if (multiLineSpeech(row)) order.multiLineSpeech = true;
    if (!label) {
      // Do not sign a legacy line by changing who, selfSendLabel or
      // replySendLabel. They also control deduplication and cooldowns.
      if (row.source === 'qq-self') order.qqBody = true;
      if (row.source === 'qq-owner' && row.botReply) order.qqAttachment = true;
      return order;
    }
    // 只向展示层传固定标签，不交出消息号、账号或用户输入的自定义名称。
    return row.source === 'qq-owner' ? { ...order, replySendLabel: label } : { ...order, who: label, selfSendLabel: label };
  };
  out.hits = picked.map(({ row, kind, score, hits, pending, protectedKeep }) => withExcerpts({
    kind,
    // id 供认领和跨区去重，trace_id 供穿透原迹。
    id: row.id,
    ...(context.origin === 'her_explicit_unseal' && !gate.isVisible(row, DEFAULT_VISIBILITY_CONTEXT) ? { unsealed: true } : {}),
    ...(pending ? {
      judgmentUnverified: true,
      herKeep: disk?.protectedKeep ? (disk.protectedKeep.get(row.id) ?? protectedKeep) : null,
    } : { herKeep: row.herKeep === true }),
    trace_id: row.trace_id ?? row.id ?? null,
    date: dayOf(row.createdAt),
    time: timeOf(row.createdAt),
    who: speakerOf(row),
    ...(row.botReply && ['qq-owner', 'pet-owner'].includes(row.source) && isPrivateConversation(row, ownerPrivateKey)
      ? { ownerReply: true } : {}),
    ...replyEvidence(row),
    // 2026-11-22：把「后来她怎么理解」一起给出来——当时说的话和后来的判断是两回事。
    note: clip(row.herNote, 160),
    judgedAt: dayOf(row.judgedAt),
    // 她改过口的话，回看时要看得到先后；没有历史就空着，不臆造。
    // Step 3：≥3 次看法折叠成「当初 → 拐点 → 现在」，十年后也不会把上下文撑爆。
    history: (() => {
      const evo = !pending && evolutionOf(row, judgmentHistory);
      if (!evo) return [];
      return evo.folded.nodes.map((j) => ({
        date: dayOf(j.at),
        importance: Number.isFinite(Number(j.importance)) && j.importance !== null ? Number(j.importance) : null,
        why: clip(j.why, 80),
        keep: j.keep === true,
        role: j.role,
      }));
    })(),
    evolution: pending ? '' : evolutionOf(row, judgmentHistory)?.text ?? '',
    // 2026-11-19：只返回她的判断；插件老评分不再出现在检索结果里。
    herImportance: (() => {
      const raw = row.herImportance;
      if (raw === null || raw === undefined || raw === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    })(),
    clarity: row.clarity ?? '',
    score: Math.round(score * 1000) / 1000,
    hits,
  }, row, directId ? '' : q, directId ? [] : tokens, hotText));

  // Step 3：哪些 L2 梗概指向这条命中（她可以拿 gist_id 去穿透回原迹）
  if (memoryDir && out.hits.length) {
    try {
      const file = path.join(String(memoryDir), GISTS_FILE);
      const view = currentGists(file, path.join(String(memoryDir), 'traces.jsonl'),
        archiveFile || path.join(String(memoryDir), 'memory-card-full.jsonl'), gate, context);
      const refs = gistsReferencing(file, out.hits.map((hit) => hit.trace_id), view.complete);
      for (const hit of out.hits) {
        const ids = refs.get(hit.trace_id);
        if (ids?.length) hit.gist_ids = ids;
      }
    } catch {}
  }

  // 编号查询只返回该条和它自己的判断，不能在未命中时用通用的 mem 前缀找相似项。
  if (directId) return sourcesCurrent() ? out : changed();

  if (sources.includes('facts') && memoryDir) {
    const factsFile = path.join(String(memoryDir), 'facts.md');
    try {
      const facts = fs.readFileSync(factsFile, 'utf8');
      if (facts.trim()) {
        out.sourceCounts.facts = facts.length;
        // 2026-12-06（G10 动态检查抓到的）：事实层摘录也要过闸；转述 / 推断标上「未核实」，和注入块一致
        // 2026-12-12：可见性索引构建失败时对带 ref 的行 fail-closed，避免泄漏收起 / 真删关联记忆
        let vis = null;
        // 后面的两段式检索也需要整份验过哈希的 L1，先读一次供派生来源核对复用。
        try {
          cachedTraces(path.join(String(memoryDir), 'traces.jsonl'));
          vis = factSourceFilters(memoryDir, context, gate, hotRows);
        } catch { vis = [{ failed: true, state: {} }]; }
        if (vis.some((v) => v?.failed)) out.unreadable.push({ source: 'facts', reason: '事实出处核对不完整，已略去相关内容' });
        out.factsExcerpt = [...visibleFactLines(facts, vis, context)]
          .filter(({ line }) => tokens.some((token) => lexical(line).includes(token)))
          .map(({ line, entry }) => (entry && !CONFIRMED_FACT_SOURCES.includes(entry.source_type) ? `- （未核实）${entry.text}` : line))
          .slice(0, 6)
          .join('\n')
          .slice(0, 600);
      }
    } catch (error) {
      if (fs.existsSync(factsFile)) {
        out.unreadable.push({ source: 'facts', reason: `事实层这次没读到（${error?.code ?? 'unknown'}）` });
      }
    }
  }

  // 联想召回（2026-12-02，移植上游 associate）：关键词之外，按共有标签 / 2-gram 找出相关的事。
  // 只从当前记忆卡的可见记录里找（种子和候选池都已过闸），且不重复已经在 hits 里的条目。
  if (visibleCardRecords && visibleCardRecords.length) {
    const hitIds = new Set(out.hits.map((hit) => hit.id));
    const probe = out.hits.length
      ? (visibleCardRecords.find((record) => record.id === out.hits[0].id) ?? { text: q })
      : { text: q };
    const related = relatedTo(probe, visibleCardRecords, { max: 6, exclude: probe, visibility: gate, context })
      .filter((item) => item.record?.id && !hitIds.has(item.record.id))
      .slice(0, 3)
      .map((item) => ({
        id: item.record.id,
        date: dayOf(item.record.createdAt),
        text: clip(item.record.text ?? item.record.title ?? '', 120),
        reply: clip(item.record.botReply ?? '', 80),
        ...replyEvidence(item.record),
        via: item.via,
        score: item.score,
      }));
    if (related.length) out.related = related;
  }

  // 分析索引（2026-12-02）：关键词之外，再翻"当时她怎么理解这件事"。
  // 索引不存在或为空时先重建一次（1300 多条也只要几十毫秒）。
  if (memoryDir) {
    // 自动短提示不使用分析索引。不要把窄读者的过滤结果写进共用索引。
    if (typeof promptReaderKey(context) !== 'number') try {
      const indexFile = analysisIndexPath(memoryDir);
      const version = visibilityFingerprint(sovereignty);
      // 索引该重建的条件：没有、空、或者建索引时的卡版本 / 判断文件时刻 / 主权水位已经变了。
      let indexReady = Boolean(indexFile) && !supplied;
      const mark = judgmentsWatermark(memoryDir);
      if (!journal || mark === 'unreadable' || journal.incomplete || journal.key !== mark) indexReady = false;
      if (indexReady && analysisIndexStale(indexFile, card, version, mark, journal.reviewKey)) {
        const judgmentsFile = path.join(String(memoryDir), '她的判断.jsonl');
        const judgmentsMtimeMs = fs.existsSync(judgmentsFile) ? fs.statSync(judgmentsFile).mtimeMs : 0;
        const built = rebuildAnalysisIndex(indexFile, {
          card: card && { ...card, records: hotRows.map(row => review.withheld(row.id) ? withoutJudgment(row) : row) },
          judgments: [...journal.hot.values()].map(series => series.at(-1)), reviewKey: journal.reviewKey,
          judgmentsMtimeMs, judgmentsWatermark: mark,
          sovereigntyState: sovereignty, sovereigntyVersion: version,
        });
        indexReady = built.ok;
        if (!indexReady && built.reason !== 'no-sqlite') out.unreadable.push({ source: 'analyses', reason: '判断索引更新失败，已跳过旧结果' });
      }
      const hitIds = new Set(out.hits.map((hit) => hit.id));
      // 索引里没有逐句引用。只用它找候选，返回前对照本轮完整热卡，重建失败绝不读旧表。
      const rows = indexReady ? searchAnalyses(indexFile, q, { limit: 6, tokens, visibility: gate, context }) : [];
      // 手传的判断只对本次生效，不能读写另一版的理由。持久索引只提供候选号，
      // 展示前回到当前原件取整版，挡住同时间戳、同正文但判断已变的旧表。
      const live = rows.length ? new Map((visibleCardRecords ?? []).map((r) => [r.id, r])) : null;
      const candidates = supplied ? (visibleCardRecords ?? []) : rows.map((item) => live.get(item.id));
      const analyses = candidates.flatMap((row) => {
          if (!row || hitIds.has(row.id) || hiddenTwins.has(row.id)
            || !gate.isVisible(row, DEFAULT_VISIBILITY_CONTEXT)) return [];
          if (withheld(row, journal?.hot ?? judgmentHistory)) return [];
          const current = analysisRow(row, (journal?.hot ?? judgmentHistory)?.get(row.id)?.at(-1));
          if (!current) return [];
          const why = lexical(current.why), text = lexical(current.text);
          return tokens.some((token) => why.includes(token) || text.includes(token)) ? [{ ...current, row }] : [];
        })
        .slice(0, 3)
        .map((item) => ({
          id: item.id,
          date: dayOf(item.at),
          importance: item.importance,
          keep: item.keep === 1,
          why: clip(item.why, 120),
          text: clip(item.text, 90),
          evolution: evolutionOf(item.row, journal?.hot ?? judgmentHistory)?.text ?? '',
        }));
      if (analyses.length) out.analyses = analyses;
    } catch {}

    // SQLite 只索引热卡。离卡后仍可按她写的理由找回，复用本次已过闸的档案，不扩写数据库。
    if (full && archive?.count && judgmentHistory?.size) {
      const seen = new Set([...out.hits, ...(out.analyses ?? [])].map((hit) => hit.id));
      const matches = [];
      for (const row of archive.select({ terms: tokens, reason: true })) {
        if (seen.has(row.id)) continue;
        const latest = judgmentHistory.get(row.id)?.at(-1);
        const reason = latest?.why && lexical(latest.why);
        if (!reason || !tokens.some((token) => reason.includes(token)) || withheld(row)) continue;
        if (!gate.isVisible(row, DEFAULT_VISIBILITY_CONTEXT)) continue; // 解封另走下方带标记的通道
        seen.add(row.id);
        matches.push({ id: row.id, date: dayOf(latest.at), importance: latest.importance ?? null,
          keep: latest.keep === true, why: clip(latest.why, 120), text: clip(row.text, 90),
          evolution: evolutionOf(row, judgmentHistory)?.text ?? '' });
      }
      if (matches.length) {
        out.analyses = [...matches, ...(out.analyses ?? [])]
          .sort((a, b) => Number(lexical(b.why).includes(normalized)) - Number(lexical(a.why).includes(normalized))
            || Number(b.keep) - Number(a.keep) || (b.importance ?? -1) - (a.importance ?? -1))
          .slice(0, 3);
      }
    }

    // 她显式解封时的年轮回落（Step 3）：sqlite 索引永远按 external 建，里面没有她收起来的记忆。
    // 这里不碰索引，直接读判断日志，只拼「她收起来、并且这次解封放行」的那些（真删的闸门照样拦）。
    if (context?.origin === 'her_explicit_unseal') {
      try {
        const history = judgmentHistory ?? disk.history;
        const viewsOf = traceViews(memoryDir, originalHistory ?? disk.originals, gate, context, disk);
        const verified = new WeakMap();
        const pool = [...(visibleCardRecords ?? [])];
        if (full && archive) for (const row of archive.select({ unsealedOnly: true })) pool.push(row);
        // Step 6（2026-12-05）：v2.1 之后她收起的多半是 L1 原迹（tr_…），也要能解封看到她当时的看法
        const tracesFile = memoryDir ? path.join(String(memoryDir), 'traces.jsonl') : '';
        if (tracesFile && fs.existsSync(tracesFile)) {
          const originals = cachedTraces(tracesFile);
          const ordinary = sourceVisibility(originals, gate, DEFAULT_VISIBILITY_CONTEXT);
          const selected = sourceVisibility(originals, gate, context);
          for (let i = 0; i < originals.length; i++) {
            if (ordinary.has(i) || !selected.has(i)) continue;
            const r = originals[i];
            if (!gate.isVisible(r, context) || r.epistemic_degraded) continue;
            const views = viewsOf(r.trace_id);
            if (!views.length) continue;
            const row = { id: r.trace_id, text: recordBodyText(r), createdAt: r.created_at, privacy_domain: r.privacy_domain };
            verified.set(row, views);
            pool.push(row);
          }
        }
        const seen = new Set([...out.hits, ...(out.analyses ?? [])].map((item) => item.id));
        const extra = [];
        for (const record of pool) {
          if (!record?.id || seen.has(record.id)) continue;
          if (gate.isVisible(record, DEFAULT_VISIBILITY_CONTEXT)) continue; // 平时就看得见的，上面已经查过
          if (!verified.has(record) && withheld(record, history)) continue;
          const chain = buildViewChain(record.id, verified.get(record) ?? viewsForCard(record, history));
          if (!chain.totalCount) continue;
          const haystack = `${rowBody(record)} ${chain.timeline.map((j) => j.why).join(' ')}`;
          if (!tokens.some((token) => lexical(haystack).includes(token))) continue;
          seen.add(record.id);
          const latest = chain.latest;
          extra.push({
            id: record.id,
            date: dayOf(latest.at),
            importance: latest.importance ?? null,
            keep: latest.keep === true,
            why: clip(latest.why, 120),
            text: clip(record.text, 90),
            evolution: formatViewEvolution(foldViewChain(chain)),
            unsealed: true,
          });
          if (extra.length >= 3) break;
        }
        if (extra.length) out.analyses = [...(out.analyses ?? []), ...extra];
      } catch {
        out.unreadable.push({ source: 'judgments', reason: '主动回看时无法核对来源，已跳过相关判断' });
      }
    }

    // 两段式钻取（Step 4）：梗概 → 原迹，再加热卡没覆盖到的冷门原迹。没有 L1/L2 文件时什么也不加。
    try {
      const recall = twoStageRecall({ memoryDir, archiveFile, query: q, tokens, gate, context, sovereignty, picked, hits: out.hits, unreadable: out.unreadable, stateTags: state });
      if (recall) out.recall = recall;
    } catch {
      out.unreadable.push({ source: 'recall', reason: '梗概或原迹读取失败，可稍后重试' });
    }

    // M3 延展记忆（收尾 2026-12-05）：她登记过的外部笔记 / 清单 / 工件——词面对上，或者连着这次翻到的经历
    try {
      const extFile = path.join(String(memoryDir), EXTENDED_FILE);
      if (fs.existsSync(extFile)) {
        const traceIds = [
          ...(out.recall?.traces ?? []).map((t) => t.trace_id),
          ...(out.recall?.gists ?? []).flatMap((g) => g.traces.map((t) => t.trace_id)),
          ...out.hits.map((h) => h.trace_id).filter(Boolean),
        ];
        const ext = matchExtendedRefs(extFile, { tokens, traceIds, limit: 2, sovereigntyState: sovereignty, context });
        if (ext.length) out.extended = ext.map((r) => ({ ref_id: r.ref_id, title: r.title, kind: r.kind, locator: r.locator, note: r.note ?? '', via: r.via }));
      }
    } catch {}

    // 路径 A · 她的词典（Step 5）：别名直达她的叫法和理解；概念 / 初次习得原迹都过闸。
    try {
      const conceptsPath = path.join(String(memoryDir), CONCEPTS_FILE);
      if (fs.existsSync(conceptsPath)) {
        const concepts = matchConceptsInQuery(q, {
          conceptsPath,
          tracesPath: path.join(String(memoryDir), 'traces.jsonl'),
          legacyArchivePath: archiveFile || path.join(String(memoryDir), 'memory-card-full.jsonl'),
          sovereigntyState: sovereignty,
          context,
        });
        if (concepts.length) out.concepts = concepts;
      }
    } catch {}

    // 路径 C · 单跳受控漂移（Step 5）：只在非专注态、开关开着、并且有首跳命中时才走；最多 1 条，宁缺毋滥。
    if (policy.driftEnabled) {
      try {
        out.drift = singleHopDrift({
          memoryDir, gate, context, picked, recall: out.recall, budget: policy.driftBudget, minSalience: driftMinSalience,
        });
      } catch {
        out.drift = [];
      }
    }
  }

  // 人生章节（2026-12-06）：给翻到的日期挂上她自己起的章节名（只用她起的名字，系统不生成任何标签）。
  // 排名后：只改展示用的 date 字段，前面所有打分 / 去重都已经做完。
  let labels;
  if (memoryDir) {
    try { labels = cachedChapters(memoryDir); }
    catch { out.unreadable.push({ source: 'chapters', reason: '章节无法核对，未附章名' }); }
    if (labels) annotateChapters(out, labels.list, now);
  }

  // 旧快照不能触发本次输出，也不能借会话中的升温把旧命中带进下一轮。
  if (!sourcesCurrent() || (labels && !labels.current())) return changed();

  // 会话启动效应只记在内存里（primingCache 不碰磁盘）：这次翻到的升温，同一天同一会话里没被选中的相近项微降
  // 自动短提示只借用排序。由调用者在实际排版、复核权限后记下显示过的卡。
  if (primingCache?.recordActivation && picked.length) {
    const top = picked[0].row;
    const pickedRows = new Set(picked.map((item) => item.row));
    const cluster = (row) => JSON.stringify([accountScopeOf(row), row.conversationKey ?? '', dayOf(row.createdAt)]);
    const clusterKeys = new Set(picked.map((item) => cluster(item.row)));
    // 「刚聊过的实体」= 这次对上的词典词 + 首条命中的话题标签（不用查询词本身：所有候选都含查询词，拿它升温会抵消 RIF）
    const entities = [
      ...(out.concepts ?? []).map((c) => c.canonical_label),
      ...(Array.isArray(top.tags) ? top.tags : []).filter((t) => typeof t === 'string' && !/^(owner|self|qq|pet|bili|private|group|platform:|scene:|scope:|nexus\.)/i.test(t)),
    ];
    primingCache.recordActivation({
      hitIds: picked.map((item) => item.row.id ?? item.row.trace_id).filter(Boolean),
      entities,
      clusterCompetitorIds: rows
        .filter((item) => !pickedRows.has(item.row) && clusterKeys.has(cluster(item.row)))
        .map((item) => item.row.id ?? item.row.trace_id)
        .filter(Boolean),
      now,
    });
  }

  return out;
}

/**
 * 索引旧不旧：没有文件、空表，或者**建索引时记下的卡版本/判断时刻**和现在不一样，就要重建。
 *
 * 不能用文件 mtime 比：memory-card.json 每 10 分钟维护都会重写一次，mtime 永远比索引新，
 * 结果就是每次检索都整表重建（2026-12-02 修的）。重建时把 {card.updatedAt, 判断文件 mtime}
 * 写进 sqlite 的 meta 表，按「内容」判断才准。
 * 2026-12-05：meta 里再记主权内容水位（本次实际使用的主权与撤回状态摘要），
 * 她一新增屏蔽或真删，下次查询就重建——不会因为索引缓存把屏蔽的内容漏出去。
 */
function analysisIndexStale(indexFile, card, version, mark, reviewKey) {
  try {
    if (!fs.existsSync(indexFile)) return true;
    if (analysisIndexCount(indexFile) === 0) return true;
    const meta = readAnalysisIndexMeta(indexFile);
    if (!meta || meta.projectionVersion !== 2 || meta.reviewKey !== reviewKey) return true;
    if (String(meta.sovereigntyVersion ?? '') !== String(version ?? '')) return true;
    if (String(meta.cardUpdatedAt ?? '') !== String(card?.updatedAt ?? '')) return true;
    // 收尾（2026-12-05）：按判断日志的内容水位判；旧索引没有这个字段 → 重建一次就有了
    return String(meta.judgmentsWatermark ?? '') !== mark;
  } catch {
    return true;
  }
}

/** 「这次有块没读到」的一行说明；没缺块返回空串。 */
function unreadableNote(result) {
  const list = Array.isArray(result?.unreadable) ? result.unreadable : [];
  if (!list.length) return '';
  return `这次没读到：${list.map((item) => (item.reason || item.source)).join('；')}。`;
}

/** 【记在外面的】段（收尾）：只给名字、在哪、她的备注；内容要看就自己去打开。 */
function extendedLines(list) {
  if (!Array.isArray(list) || !list.length) return [];
  return ['【记在外面的】', ...list.map((r) => `- ${r.title}（${r.locator?.type === 'url' ? '链接' : '文件'}：${r.locator?.value ?? ''}）${r.note ? ` · ${r.note}` : ''}${r.via === 'linked' ? ' · 和上面这件事连着' : ''}`)];
}

function driftLinesOf(drift) {
  if (!Array.isArray(drift) || !drift.length) return [];
  return ['【隐约联想到】', ...drift.map((d) => `- ${d.date} ${describedTrace(d)}`)];
}

/** 【回溯原迹】段（Step 4）：梗概穿透 + 热卡没覆盖的原迹；推演补全、断链、转述都显式标出来。 */
function recallLines(recall, seen = new Set()) {
  if (!recall || (!recall.gists?.length && !recall.traces?.length)) return [];
  const lines = ['【回溯原迹】'];
  const describe = t => {
    if (t.trace_id && seen.has(t.trace_id)) return '（同一份原迹已列在上面）';
    if (t.trace_id) seen.add(t.trace_id);
    return describedTrace(t);
  };
  for (const g of recall.gists ?? []) {
    lines.push(g.summary_withheld ? '- 梗概：（部分依据不可用，先不显示；只列还看得见的）' : `- 梗概：${g.includes_relay || g.traces.some((t) => hearsayPrefix(t)) ? '【含转述/待核】' : ''}${quotedEvidence(g.summary)}`);
    for (const t of g.traces) lines.push(`  · ${t.date} ${describe(t)}${t.epistemic_degraded ? '（⚠ 校验没过）' : ''}`);
    if (g.hiddenCount) lines.push(`  · （还有 ${g.hiddenCount} 条被收起来了）`);
    if (g.inferred_segments?.length) {
      lines.push(`  ${INFERRED_FILL_MARK}`);
      for (const seg of g.inferred_segments) lines.push(`  · ${quotedEvidence(seg)}`);
    }
    if (g.epistemic_degraded) lines.push(`  ⚠ 有 ${g.brokenRefs.length} 条原迹找不到或校验没过，这部分不要凭梗概补。`);
  }
  for (const t of recall.traces ?? []) {
    if (!seen.has(t.trace_id)) lines.push(traceLine(t));
  }
  return lines.length > 1 ? lines : [];
}

function describedTrace(t) {
  const status = t.includes_recall ? '【含撤回】' : t.unsealed ? '【主动回看】' : '';
  return status + (t.cardNote ? '【' + t.cardNote + '】' : '') + (t.excerpt ? '【节选】' : '') + traceExcerpt(t);
}

function traceLine(t) {
  const conflict = t.conflict
    ? (t.conflict.role === 'incoming' ? '（可能与一份原件对不上，没替换任何东西。先核对是不是同一件事）'
      : ['first_hand_dialogue', 'first_hand_internal'].includes(t.source_type)
        ? '（这条是你亲历的。一条转述可能和它对不上，尚待核对）' : '（一条转述可能和它对不上，尚待核对）')
    : '';
  return '- ' + t.date + ' ' + describedTrace(t) + conflict + (t.epistemic_degraded ? '（⚠ 校验没过）' : '');
}

// 查到卡片又能逐句核实同一查询时，给原话与相邻发言留出一部分篇幅。
// 只提前放得下的完整条目。其余仍按梗概和原迹展示，不在人名或梗概里找命中。
function leadDialogue({ query, recall }, maxChars) {
  const lines = [], seen = new Set(), pointers = new Map();
  if (query && recall) {
    const key = foldQuery(query);
    let room = Math.floor(maxChars * 0.45);
    for (const t of [...(recall.traces ?? []), ...(recall.gists ?? []).flatMap(g => g.traces)]) {
      if (!t.trace_id || seen.has(t.trace_id) || t.epistemic_degraded ||
          t.source_type !== 'first_hand_dialogue' || !t.turnLayout?.length) continue;
      let at = 0;
      const words = t.turnLayout.map(turn => {
        const word = t.text.slice(at + turn.prefix, at + turn.length);
        at += turn.length + 1;
        return word;
      });
      if (!words.some(word => foldQuery(word).includes(key))) continue;
      const n = lines.length + 1;
      const line = '- 第' + n + '段 ' + traceLine(t).slice(2);
      if (line.length + 1 > room) continue;
      lines.push(line);
      room -= line.length + 1;
      seen.add(t.trace_id);
      if (t.fromReceipts) continue; // 旧段没有可追的回复编号。同文不代表同一条热卡。
      // 同文只节省排版。保留每张卡的署名、日期、后续和判断。半句不能作为整句的替身。
      for (const [i, word] of words.entries()) {
        const ref = '（同文见第' + n + '段第' + (i + 1) + '句）';
        if (!Object.hasOwn(t.turnLayout[i], 'qq_send') && !t.turnLayout[i].excerpt && word.length > ref.length && !word.endsWith('…') && !pointers.has(word)) {
          pointers.set(word, ref);
        }
      }
    }
  }
  return { lines: lines.length ? ['【回溯原迹 · 命中发言】', ...lines, ''] : [], seen, pointers };
}

function cardText(value, pointers, part) {
  if (part) return excerptLabel(part) + (part.before ? '…' : '') +
    (value ? quotedEvidence(originalPart(value, part)) : '') + (part.after ? '…' : '');
  const ref = pointers?.get(value);
  if (ref) return ref;
  return /[\r\n\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value) ? quotedEvidence(value) : value;
}

function replyText(hit, pointers) {
  if (!hit.reply && !hit.replyExcerpt) return '';
  if (hit.replySendLabel) return (hit.replySequenceOnly ? ' ｜ 【仅知先后】' : ' ｜ ') + hit.replySendLabel + '：' + cardText(hit.reply, null, hit.replyExcerpt);
  const label = hit.qqAttachment ? (hit.replySequenceOnly ? ' ｜ 【仅知先后】' : ' ｜ 【顺序未核】') + QQ_ORIGIN + '：'
    : hit.replyOrderUnknown ? ' ｜ 她说过：' : hit.replySequenceOnly ? ' ｜ 【仅知先后】她说：' : ' → 当时她说：';
  return label + cardText(hit.reply, pointers, hit.replyExcerpt);
}

/** 「当时她怎么理解」的一行：有年轮就写年轮，没有就写那一次的分数和理由。 */
function memoryIdLabel(id) {
  return MEMORY_ID_RE.test(id) ? '[id:' + id + '] ' : '';
}

function analysisLine(item) {
  const label = memoryIdLabel(item.id);
  const sealed = item.unsealed ? '（你收起来的）' : '';
  if (item.evolution) return `- ${label}${item.evolution}${sealed}`;
  const score = item.importance === null || item.importance === undefined ? '' : `${item.importance} 分${item.keep ? '·保留' : ''}`;
  const why = item.why ? `：${item.why}` : '';
  return `- ${label}${item.date} ${score ? `（${score}）` : ''}${why || `（她当时没写理由，原文：${item.text}）`}${sealed}`;
}

/** 把检索结果排成她能读的一段话。 */
export function renderSearchBlock(result, { maxChars = 1600 } = {}) {
  if (!result) return '';
  if (result.error) return `没查成：${result.error}`;
  const missing = unreadableNote(result);
  const lines = [];
  if (result.factsExcerpt) {
    lines.push('【事实层里对得上的】', result.factsExcerpt, '');
  }
  if (!result.hits.length) {
    const scanned = result.scanned ? `翻过 ${result.scanned} 条` : '';
    // 有块没读到时，不能把「没找到」说成「没发生过」——覆盖不全时明说。
    const miss = MEMORY_ID_RE.test(result.query)
      ? '按这个编号没核到唯一的可见原件。不能据此认定没发生过。' + (missing ? '这次还有未能读取的来源。' : '')
      : missing
      ? `${scanned ? `${scanned}，` : ''}在这些读到的记录里没有对得上的。\n注意：${missing}这个「没找到」只覆盖读到的部分，不等于没发生过——换个词再试一次，或者过一会儿再查。`
      : `${scanned ? `${scanned}，` : ''}没有找到对得上的。换个词再试：人名、地名、物件、日期比整句话好用。`;
    // 原话没对上，但她当时的理由对上了（2026-12-05）：把「当时她怎么理解」也给出来，别吞掉。
    const understood = Array.isArray(result.analyses) && result.analyses.length
      ? `\n\n【当时她怎么理解】\n${result.analyses.map(analysisLine).join('\n')}`
      : '';
    // 两段式钻取找到的原迹（Step 4）：热卡没命中不代表 L1 / L2 里也没有
    const recalled = recallLines(result.recall);
    const recallText = recalled.length ? `\n\n${recalled.join('\n')}` : '';
    // 她的词典 / 隐约联想到（Step 5）
    const conceptLines = renderConceptLines(result.concepts);
    const conceptText = conceptLines.length ? `${conceptLines.join('\n')}\n\n` : '';
    const driftLines = driftLinesOf(result.drift);
    const driftText = driftLines.length ? `\n\n${driftLines.join('\n')}` : '';
    const extLines = extendedLines(result.extended);
    const extText = extLines.length ? `\n\n${extLines.join('\n')}` : '';
    // 情景记忆没命中，不代表事实层里也没有——别把已经查到的内容吞掉。
    const body = `${conceptText}${recalled.length && !understood ? `${recalled.join('\n')}` : `${miss}${understood}${recallText}`}${extText}${driftText}`;
    return boundedSearchText(result.factsExcerpt ? `【事实层里对得上的】\n${result.factsExcerpt}\n\n${body}` : body, maxChars);
  }
  const lead = leadDialogue(result, maxChars);
  lines.push(...lead.lines);
  lines.push(`翻过 ${result.scanned} 条，找到 ${result.hits.length} 条：`);
  for (const hit of result.hits) {
    const when = hit.time ? `${hit.date} ${hit.time}` : hit.date;
    const reply = replyText(hit, lead.pointers);
    // 当时说过什么 vs 后来怎么理解：两段分开写，不合并成一句。
    // A later entry may affirm the first. The reader can see both versions.
    const multiple = Array.isArray(hit.history) && hit.history.length > 1;
    const assessment = hit.judgmentUnverified ? '当前判断待核' : result.query === hit.id && !multiple
      ? [hit.herImportance != null ? hit.herImportance + ' 分' : '', hit.herKeep ? '保留' : ''].filter(Boolean).join(' · ')
      : '';
    const note = multiple
      ? `（她写下的几版判断：${hit.evolution || hit.history
        .map((h) => `${String(h.date || '').slice(5)} ${h.importance ?? '?'} 分「${h.why || '没写理由'}」${h.keep ? '·保留' : ''}`)
        .join(' → ')}）`
      : (hit.note ? `（后来她说：${hit.note}）` : '');
    lines.push(`- ${memoryIdLabel(hit.id)}${hit.unsealed ? '（你收起来的）' : ''}${when} [${hit.qqBody ? QQ_ORIGIN : hit.who}] ${hit.multiLineSpeech ? PASSAGE_NOTE : ''}${cardText(hit.text, hit.selfSendLabel ? null : lead.pointers, hit.textExcerpt)}${reply}${note}${assessment ? '（' + assessment + '）' : ''}`);
  }
  // 她当时怎么理解（分析索引，2026-12-02）
  if (Array.isArray(result.analyses) && result.analyses.length) {
    lines.push('', '【当时她怎么理解】');
    for (const item of result.analyses) lines.push(analysisLine(item));
  }
  // 回溯原迹中只列一次同一份原话。前面用过的仍在对应的梗概下标出来。
  const recalled = recallLines(result.recall, lead.seen);
  if (recalled.length) lines.push('', ...recalled);
  // 她的词典（Step 5）：放在最前面（事实层之后），听到别名先对上自己的叫法
  const conceptLines = renderConceptLines(result.concepts);
  if (conceptLines.length) {
    const at = result.factsExcerpt ? lines.indexOf('') + 1 : 0;
    lines.splice(at, 0, ...conceptLines, '');
  }

  // 联想召回：关键词之外"想起相关的"（2026-12-02，移植上游 associate）。
  if (Array.isArray(result.related) && result.related.length) {
    lines.push('', '【想起相关的】');
    for (const item of result.related) {
      const reply = replyText(item);
      const label = item.selfSendLabel || (item.qqBody ? QQ_ORIGIN : '');
      lines.push(`- ${item.date} ${item.multiLineSpeech ? memoryIdLabel(item.id) + PASSAGE_NOTE : ''}${label ? '[' + label + '] ' : ''}${cardText(item.text)}${reply}（关联：${item.via}）`);
    }
  }
  // 命中不全时也要说清楚：下面这些只是「读到的部分」。
  const extLines = extendedLines(result.extended);
  if (extLines.length) lines.push('', ...extLines);
  if (missing) lines.push('', `（注意：${missing}结果只覆盖读到的部分。）`);
  // 隐约联想到（Step 5）：最多一条，轻轻附在最后
  const driftLines = driftLinesOf(result.drift);
  if (driftLines.length) lines.push('', ...driftLines);
  return boundedSearchText(lines.join('\n'), maxChars);
}
