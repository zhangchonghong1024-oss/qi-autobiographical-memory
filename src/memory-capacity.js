/**
 * 容量策略（2026-12-02）—— 移植上游 `kernel/memory/capacity.js`。
 *
 * 上游的三条规矩，本地全部保留，只是字段名换成本地的：
 *   · 先丢**最不重要**的，同分再丢最老的
 *   · **保护**：置顶、最初的日子、她标了保留的、她给分 ≥ 阈值的
 *   · 淘汰只是从衰减卡里出去 —— 全量档案里原文仍在（append-only）
 *
 * 本地补一条上游没有的：**淘汰要留痕**。被挤出去的记忆记进 `memory/evicted.jsonl`，
 * 她（或主人）事后能看见"我忘了什么、为什么忘的"，而不是只看到一个 counts 数字。
 *
 * 记忆 v2.1 Step 2（2026-12-05）：
 *   · 她在 sovereignty.jsonl 里置顶（且没真删）的记录，和卡上的 pinned 一样受保护；
 *   · 被真删的记录不参与排队：直接离开（planEviction 的 purged），**不写 evicted.jsonl**——
 *     淘汰留痕会带一段原文，写进去就等于绕过了她的真删。
 */
import { isPurged, isRecordProtectedFromEviction } from './memory-sovereignty.js';

/** 默认保护线：和她判断的重要度阈值保持一致（config.memoryCard.minOwnerImportance）。 */
export const DEFAULT_CAPACITY = Object.freeze({
  maxRecords: 2000,
  protectOwnerImportance: 65,
});

/**
 * 2026-12-12（Claude 灵魂体检）：新记下、她还没机会看过的记忆有一段宽限期，不参与淘汰。
 * 否则受保护池逼近上限时，最新发生的事会在她认领之前就被挤出热卡（「新发生的事挤不进来」）。
 * 只护「没认领过」的：她已经看过并给了低分的，照常按她给的分走。宽限按天数算、有上界，不会让卡无限长。
 */
export const RECENT_UNJUDGED_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

/** 这条记忆是不是「刚记下、她还没认领」的（在宽限期内）。 */
export function isRecentUnjudged(record, { now = Date.now(), graceMs = RECENT_UNJUDGED_GRACE_MS } = {}) {
  if (!record || !(Number(graceMs) > 0)) return false;
  const her = record.herImportance;
  if ((her !== null && her !== undefined && her !== '') || record.herKeep === true) return false;
  const t = Date.parse(record.createdAt ?? '');
  return Number.isFinite(t) && now - t >= 0 && now - t < Number(graceMs);
}

/** 长期判断独立于条数配额。它不改变置顶、可见性、判断历史或本次提示能读的字数。 */
export function isLongTerm(record, cfg = DEFAULT_CAPACITY) {
  return record?.herKeep === true || evictionRank(record) >= Number(cfg.protectOwnerImportance ?? DEFAULT_CAPACITY.protectOwnerImportance);
}

/** 这条记忆受不受保护（不参与淘汰）。sovereigntyState 可选：她在主权日志里的置顶等同卡上的 pinned。 */
export function isProtected(record, cfg = DEFAULT_CAPACITY, sovereigntyState = null) {
  if (!record) return false;
  if (record.pinned === true) return true;
  if (sovereigntyState && isRecordProtectedFromEviction(record.id, sovereigntyState)) return true;
  if (record.isInitial === true) return true;      // 最初的日子（结构性保护）
  if (record.firstMet === true) return true;        // 第一次相遇
  return isLongTerm(record, cfg);
}

/** 淘汰时的排序键：她给分低的先，同分老的先；没认领过的排在最前（她没说要，就最先走）。 */
function evictionRank(record) {
  const her = record?.herImportance;
  const score = her === null || her === undefined || her === '' ? -1 : Number(her);
  return Number.isFinite(score) ? score : -1;
}

function createdAtOf(record) {
  const t = Date.parse(record?.createdAt ?? '');
  return Number.isFinite(t) ? t : 0;
}

/**
 * 算该淘汰谁。
 * @param {Array} records
 * @param {{maxRecords?:number, cfg?:object, protect?:Function, sovereigntyState?:object}} [opts]
 * @returns {{keep:Array, evict:Array, purged:Array, over:number, protectedCount:number}}
 *   purged：被她真删的记录——直接离开、不占淘汰名额、调用方不该为它们写淘汰留痕。
 */
export function planEviction(records = [], { maxRecords, cfg = DEFAULT_CAPACITY, protect = null, sovereigntyState = null, recentGraceMs = 0, now = Date.now() } = {}) {
  const max = Number(maxRecords) > 0 ? Number(maxRecords) : cfg.maxRecords;
  const input = Array.isArray(records) ? records : [];
  const purged = sovereigntyState ? input.filter((record) => isPurged(record, sovereigntyState)) : [];
  const purgedSet = new Set(purged);
  const all = purged.length ? input.filter((record) => !purgedSet.has(record)) : input;
  const sovereignPinned = (record) => Boolean(sovereigntyState) && isRecordProtectedFromEviction(record?.id, sovereigntyState);
  const graced = (record) => isRecentUnjudged(record, { now, graceMs: recentGraceMs });
  const herGuarded = typeof protect === 'function'
    ? (record) => protect(record) || sovereignPinned(record)
    : (record) => isProtected(record, cfg, sovereigntyState);
  const guarded = (record) => herGuarded(record) || graced(record);
  // protectedCount 只数指定保护，宽限期里的新记忆不算进去。
  const protectedCount = all.filter((record) => herGuarded(record)).length;
  if (all.length <= max) return { keep: all.slice(), evict: [], purged, over: 0, protectedCount };

  const over = all.length - max;
  const candidates = all
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => !guarded(record))
    .sort((a, b) => (evictionRank(a.record) - evictionRank(b.record)) || (createdAtOf(a.record) - createdAtOf(b.record)));

  const evictSet = new Set(candidates.slice(0, over).map((x) => x.index));
  const keep = [];
  const evict = [];
  all.forEach((record, index) => (evictSet.has(index) ? evict : keep).push(record));
  return { keep, evict, purged, over, protectedCount };
}

/**
 * 容量档位（给她/给主人看的告警级别）。
 * @returns {'ok'|'warn80'|'warn90'|'full'}
 */
export function capacityLevel(count, maxRecords = DEFAULT_CAPACITY.maxRecords) {
  const max = Number(maxRecords) > 0 ? Number(maxRecords) : DEFAULT_CAPACITY.maxRecords;
  const pct = (Number(count) || 0) / max * 100;
  if (pct >= 100) return 'full';
  if (pct >= 90) return 'warn90';
  if (pct >= 80) return 'warn80';
  return 'ok';
}

/** 一句话说清现在的容量状况（带"受保护多少条"）。 */
export function describeCapacity(records = [], { maxRecords, cfg = DEFAULT_CAPACITY, sovereigntyState = null } = {}) {
  const all = Array.isArray(records) ? records : [];
  const max = Number(maxRecords) > 0 ? Number(maxRecords) : cfg.maxRecords;
  const longTerm = all.filter(r => isLongTerm(r, cfg)).length;
  const working = all.length - longTerm;
  const level = capacityLevel(working, max);
  const guarded = all.filter((record) => isProtected(record, cfg, sovereigntyState)).length;
  const label = { ok: '还有余量', warn80: '八成满了', warn90: '九成满了', full: '到上限了，开始淘汰' }[level];
  return `滚动 ${working}/${max} · ${label} · 长期 ${longTerm} 条 · 共受保护 ${guarded} 条`;
}

/** 从记录里摘出"被淘汰时值得留一眼"的信息（写进 evicted.jsonl）。 */
export function evictionNote(record, { at = new Date().toISOString(), reason = 'capacity' } = {}) {
  return {
    at,
    reason,
    id: record?.id ?? '',
    createdAt: record?.createdAt ?? '',
    herImportance: record?.herImportance ?? null,
    herKeep: record?.herKeep === true,
    clarity: record?.clarity ?? '',
    text: String(record?.text ?? '').slice(0, 200),
    reply: String(record?.botReply ?? '').slice(0, 120),
  };
}
