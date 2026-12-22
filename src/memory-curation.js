/**
 * 她的记忆整理节奏（2026-11-20）。
 *
 * 背景：记忆的重要性由她认领（memory_judge）；但旧注入只在「独处/主动机会」里给 20 条，
 * 而独处唤醒本身不多——737 条热记忆按这个速度要认几周。这里只解决"什么时候给她整理时间"，
 * **不替她判断**：每次把一批还没认领的记忆递给她，由她用 memory_judge 自己认。
 *
 * 硬边界：
 *   · 安静时段不叫醒（默认 23:30~08:30）；
 *   · 每天最多 maxPerDay 次、两次至少隔 minGapMs；
 *   · 她正在聊天（30 分钟内有过消息）时不打断；
 *   · 只在她自己的会话里触发，且当前模式是 reserved2。
 */
import fs from 'node:fs';
import path from 'node:path';
import { inQuietHours, localDateKey } from './purpose-engine.js';

export const DEFAULT_CURATION_CONFIG = Object.freeze({
  enabled: true,
  // 一批给多少条（她一次可以分几次调 memory_judge，每次最多 30 条）
  batch: 100,
  // 这批提示词的字数上限（防止提示词过长）
  batchChars: 9000,
  // 还剩多少条没认领时才值得开一次整理时间
  threshold: 40,
  // 每天最多几次
  maxPerDay: 3,
  // 两次整理至少隔多久
  minGapMs: 2 * 60 * 60 * 1000,
  // 她正在聊天（最近一条消息/发言距今小于此值）时不打断
  activeGuardMs: 30 * 60 * 1000,
  // 安静时段（复用 purpose-engine 的解析）
  quietStart: '23:30',
  quietEnd: '08:30',
  // 2026-11-22：展示过的记忆往后排。只记 id + 时间在 curation-state.json，
  // 不进她的判断日志、不改记忆本身。展示过 ≠ 读过，更 ≠ 不重要。
  shownTtlDays: 7,
  shownMax: 500,
});

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeCurationConfig(input = {}) {
  const raw = input && typeof input === 'object' ? input : {};
  return {
    enabled: raw.enabled !== false,
    batch: clampInt(raw.batch, DEFAULT_CURATION_CONFIG.batch, 10, 200),
    batchChars: clampInt(raw.batchChars, DEFAULT_CURATION_CONFIG.batchChars, 1000, 30000),
    threshold: clampInt(raw.threshold, DEFAULT_CURATION_CONFIG.threshold, 1, 500),
    maxPerDay: clampInt(raw.maxPerDay, DEFAULT_CURATION_CONFIG.maxPerDay, 1, 12),
    minGapMs: clampInt(raw.minGapMs, DEFAULT_CURATION_CONFIG.minGapMs, 10 * 60 * 1000, 12 * 60 * 60 * 1000),
    activeGuardMs: clampInt(raw.activeGuardMs, DEFAULT_CURATION_CONFIG.activeGuardMs, 0, 6 * 60 * 60 * 1000),
    quietStart: String(raw.quietStart ?? DEFAULT_CURATION_CONFIG.quietStart),
    quietEnd: String(raw.quietEnd ?? DEFAULT_CURATION_CONFIG.quietEnd),
    shownTtlDays: clampInt(raw.shownTtlDays, DEFAULT_CURATION_CONFIG.shownTtlDays, 1, 60),
    shownMax: clampInt(raw.shownMax, DEFAULT_CURATION_CONFIG.shownMax, 50, 2000),
  };
}

/** 展示记忆的有效期（毫秒）。 */
export function shownTtlMs(config = {}) {
  const cfg = normalizeCurationConfig(config);
  return cfg.shownTtlDays * 24 * 60 * 60 * 1000;
}

export function curationStateFile(memoryDir) {
  return path.join(String(memoryDir), 'curation-state.json');
}

export function createCurationState(now = Date.now()) {
  return { day: localDateKey(now), count: 0, lastWakeAt: 0, lastJudgedAt: 0 };
}

export function readCurationState(memoryDir, now = Date.now()) {
  try {
    const raw = JSON.parse(fs.readFileSync(curationStateFile(memoryDir), 'utf8'));
    const state = createCurationState(now);
    if (raw && typeof raw === 'object') {
      if (raw.day) state.day = String(raw.day);
      state.count = Math.max(0, Number(raw.count) || 0);
      state.lastWakeAt = Math.max(0, Number(raw.lastWakeAt) || 0);
      state.lastJudgedAt = Math.max(0, Number(raw.lastJudgedAt) || 0);
      if (Array.isArray(raw.shown)) {
        state.shown = raw.shown
          .filter((row) => row && typeof row.id === 'string' && row.id)
          .map((row) => ({ id: row.id, at: Math.max(0, Number(row.at) || 0) }))
          .filter((row) => row.at > 0);
      }
    }
    return state;
  } catch {
    return createCurationState(now);
  }
}

export function saveCurationState(memoryDir, state) {
  try {
    fs.mkdirSync(String(memoryDir), { recursive: true });
    fs.writeFileSync(curationStateFile(memoryDir), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch {}
}

/** 记一次「已经给她安排了整理时间」。 */
export function markCurationWake(state, now = Date.now()) {
  const day = localDateKey(now);
  if (state.day !== day) {
    state.day = day;
    state.count = 0;
  }
  state.count += 1;
  state.lastWakeAt = now;
  return state;
}

/**
 * 是否该给她一次整理时间。
 * 纯函数，便于单测；调用方负责读写 state 和真正唤醒。
 */
export function evaluateCuration({
  now = Date.now(),
  config = {},
  state = {},
  unjudged = 0,
  lastActiveAt = 0,
} = {}) {
  const cfg = normalizeCurationConfig(config);
  if (!cfg.enabled) return { fire: false, reason: 'disabled' };
  if (!(Number(unjudged) > 0)) return { fire: false, reason: 'empty' };
  if (Number(unjudged) < cfg.threshold) return { fire: false, reason: 'below-threshold' };
  const day = localDateKey(now);
  const countToday = state.day === day ? Math.max(0, Number(state.count) || 0) : 0;
  if (countToday >= cfg.maxPerDay) return { fire: false, reason: 'daily-limit' };
  if (Number(lastActiveAt) > 0 && now - Number(lastActiveAt) < cfg.activeGuardMs) {
    return { fire: false, reason: 'active-conversation' };
  }
  if (inQuietHours(now, cfg)) {
    return { fire: false, reason: 'quiet' };
  }
  if (Number(state.lastWakeAt) > 0 && now - Number(state.lastWakeAt) < cfg.minGapMs) {
    return { fire: false, reason: 'gap' };
  }
  return { fire: true, reason: 'due', countToday };
}

// ── 展示过的记忆（第二轮）──────────────────────────────────────────────────
// 「她今天没想好」不等于「她不想看」。同一批记忆如果每天原样再递一次，
// 放下的记忆就永远没有机会往后排。这里只记「递给过她看」的 id + 时间，
// 存在 curation-state.json 里；绝不写进她的判断日志，也不改记忆卡本身。

/** id → 最近一次展示时间。 */
export function shownIndex(state) {
  const map = new Map();
  for (const row of Array.isArray(state?.shown) ? state.shown : []) {
    if (row && typeof row.id === 'string' && row.id) {
      map.set(row.id, Math.max(0, Number(row.at) || 0));
    }
  }
  return map;
}

/** 记下这一批「已经递给她看过」。过期清理 + 有界截断。 */
export function noteCurationShown(state, ids, now = Date.now(), { ttlMs = 7 * 24 * 60 * 60 * 1000, max = 500 } = {}) {
  const keep = shownIndex(state);
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id === 'string' && id) keep.set(id, now);
  }
  const cutoff = now - ttlMs;
  state.shown = [...keep.entries()]
    .filter(([, at]) => at >= cutoff)
    .sort((a, b) => a[1] - b[1])
    .slice(-Math.max(1, Number(max) || 500))
    .map(([id, at]) => ({ id, at }));
  return state;
}

/**
 * 批次排序：最近展示过的排后面。
 * 如果全都展示过，就按「最久没出现」排——至少换个顺序，而不是原样重来。
 * 纯函数，方便单测；不改入参。
 */
export function orderCurationCandidates(records, state, now = Date.now(), { ttlMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
  const list = Array.isArray(records) ? records : [];
  const shown = shownIndex(state);
  const fresh = [];
  const seen = [];
  for (const record of list) {
    const at = shown.get(record?.id);
    if (at === undefined || now - at >= ttlMs) fresh.push(record);
    else seen.push({ record, at });
  }
  if (fresh.length) return [...fresh, ...seen.sort((a, b) => a.at - b.at).map((x) => x.record)];
  return seen.sort((a, b) => a.at - b.at).map((x) => x.record);
}
