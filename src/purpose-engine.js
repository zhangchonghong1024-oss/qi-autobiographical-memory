/**
 * 目的机制（主动机会）—— 纯逻辑层：调度 / 状态机 / 素材收集 / 回执 / 摘要。
 *
 * 2026-11-19 改版：动机计算链（素材 → 驱动 → 需求 → 目标假设 → 候选 → 选择 → 目的提示词）
 * 已退出主路径。插件现在只负责「什么时候可以找主人」：间隔 / 安静时段 / 每日上限 /
 * 主人是否在忙 / token 额度；要不要说、说什么由她自己决定。
 * 提示词在 src/initiative.mjs（buildInitiativePrompt），本文件不再生成目的。
 *
 * 模块边界：本文件零 import、零 I/O，副作用都在 src/bridge.js / 插件侧。
 *
 * 仍在生产代码里使用的部分：
 *   · 配置归一化：normalizePurposeConfig
 *   · 状态读写归一 / 日切 / 排程：createPurposeState / normalizePurposeState /
 *     ensurePurposeDay / ensurePurposeSchedule / planNextFire / evaluatePurposeTick /
 *     localDateKey / parseClock / inQuietHours / quietEndAfter / nextDayStartAfter
 *   · 回执与状态迁移：markPurposeDelivered / markPurposeSkip / applyPurposeOutcome /
 *     prunePurposeState / addPendingPurpose / resolvePendingPurpose
 *   · 素材：collectMaterials / formatMaterialLine / analyzePersona
 *   · 回执解析与摘要：parsePurposeMemo / summarizePurposeState
 */

export const PURPOSE_STATE_VERSION = 1;

/** 默认值刻意保守：白天每 2.5~5 小时最多一次，一天最多 4 次，23:30~08:30 不打扰。 */
export const DEFAULT_PURPOSE_CONFIG = Object.freeze({
  enabled: true,
  // 空 = 用 config.json 的 ownerQQ；一般不需要改。
  ownerUin: '',
  gapMinMs: 150 * 60 * 1000,
  gapMaxMs: 300 * 60 * 1000,
  initialDelayMinMs: 30 * 60 * 1000,
  dailyMax: 4,
  quietStart: '23:30',
  quietEnd: '08:30',
  // 主人最近说过话 / 她最近发过言时先不打扰，避免在正在进行的聊天里硬插一句。
  idleThresholdMs: 30 * 60 * 1000,
  materialWindowHours: 72,
  maxMaterials: 36,
  // 素材太少就别硬找话；有「心里惦记的事」时例外。
  minMaterials: 2,
  retryMs: 15 * 60 * 1000,
  maxAttempts: 3,
  historyLimit: 60,
  pendingTtlDays: 14,
  // 旧动机链的候选上限，配置兼容保留（提示词/选择器已删，设置页仍可下发）。
  maxCandidates: 6,
  promptMaxChars: 16000,
});

/** 回执备忘里的情绪标签（设置页摘要用；mcp 的工具枚举在 sticker-semantics.js）。 */
export const EMOTION_LABELS = Object.freeze({
  curious: '好奇', excited: '兴奋', lonely: '寂寞', envious: '羡慕',
  worried: '担心', proud: '得意', affectionate: '亲近', bored: '无聊',
  amused: '好笑', content: '平静',
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// 旧 state 的 history / pending 条目里会带 need 字段：归一化时仍按这套维度校验，
// 避免旧文件里的坏值混进摘要；但不再参与任何动机计算。
const NEED_KEYS = Object.freeze([
  'play', 'learn', 'install', 'connect', 'care', 'share', 'identity', 'create', 'consume',
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// 截断不能把 emoji 之类的代理对劈开：孤立的高位代理一旦进了提示词，发给模型 API 就是 400
// （src/safe-text.js 有同样的逻辑；本文件保持零 import，所以这里内联一份）。
function headSafe(s, max) {
  if (s.length <= max) return s;
  let cut = max;
  const c = cut > 0 ? s.charCodeAt(cut - 1) : 0;
  if (c >= 0xD800 && c <= 0xDBFF) cut -= 1;
  return s.slice(0, cut);
}

function clip(text, max = 120) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${headSafe(s, max)}…` : s;
}

/** 群聊素材里常带 QQ 号；给主人看的摘要不带号，只留事。 */
function redactNumbers(text) {
  return String(text ?? '').replace(/\b\d{6,12}\b/g, '[号码]');
}

function hashId(text) {
  let h = 2166136261;
  for (const ch of String(text ?? '')) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function localDateKey(at = Date.now()) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function clockText(hh, mm) {
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** `"8:00"` / `"08:00"` → `{ hh, mm, text }`；非法值回退 fallback。 */
export function parseClock(value, fallback = '08:00') {
  const pick = (raw) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw ?? '').trim());
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh > 23 || mm > 59) return null;
    return { hh, mm };
  };
  const parsed = pick(value) ?? pick(fallback) ?? { hh: 8, mm: 0 };
  return { ...parsed, text: clockText(parsed.hh, parsed.mm) };
}

function minutesOfDay(at) {
  const d = new Date(at);
  return d.getHours() * 60 + d.getMinutes();
}

/** 安静时段是否包含 now；quietStart === quietEnd 视为不启用。 */
export function inQuietHours(now, config = DEFAULT_PURPOSE_CONFIG) {
  const start = parseClock(config.quietStart, '23:30');
  const end = parseClock(config.quietEnd, '08:30');
  if (start.text === end.text) return false;
  const s = start.hh * 60 + start.mm;
  const e = end.hh * 60 + end.mm;
  const m = minutesOfDay(now);
  return s < e ? (m >= s && m < e) : (m >= s || m < e);
}

/** 下一个「安静结束」时刻（严格晚于 now）。 */
export function quietEndAfter(now, config = DEFAULT_PURPOSE_CONFIG) {
  const end = parseClock(config.quietEnd, '08:30');
  const d = new Date(now);
  d.setHours(end.hh, end.mm, 0, 0);
  while (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** 下一天的起点（安静结束优先；没设安静时段就取次日 00:05）。 */
export function nextDayStartAfter(now, config = DEFAULT_PURPOSE_CONFIG) {
  const start = parseClock(config.quietStart, '23:30');
  const end = parseClock(config.quietEnd, '08:30');
  if (start.text !== end.text) return quietEndAfter(now, config);
  const d = new Date(now);
  d.setHours(0, 5, 0, 0);
  while (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function normalizePurposeConfig(input = {}, { ownerQQ = '' } = {}) {
  const src = isPlainObject(input) ? input : {};
  const fallbackOwner = String(ownerQQ ?? '').replace(/[^\d]/g, '').slice(0, 12);
  const rawOwner = String(src.ownerUin ?? '').replace(/[^\d]/g, '').slice(0, 12);
  const gapMinMs = clampInt(src.gapMinMs, DEFAULT_PURPOSE_CONFIG.gapMinMs, 5 * MINUTE, 24 * HOUR);
  const gapMaxMs = clampInt(src.gapMaxMs, Math.max(gapMinMs, DEFAULT_PURPOSE_CONFIG.gapMaxMs), gapMinMs, 24 * HOUR);
  return {
    enabled: src.enabled !== false,
    ownerUin: rawOwner || fallbackOwner,
    gapMinMs,
    gapMaxMs,
    initialDelayMinMs: clampInt(src.initialDelayMinMs, DEFAULT_PURPOSE_CONFIG.initialDelayMinMs, MINUTE, 12 * HOUR),
    // 0 = 不限次数（仍受 token 额度与安静时段约束）。
    dailyMax: clampInt(src.dailyMax, DEFAULT_PURPOSE_CONFIG.dailyMax, 0, 24),
    quietStart: parseClock(src.quietStart, DEFAULT_PURPOSE_CONFIG.quietStart).text,
    quietEnd: parseClock(src.quietEnd, DEFAULT_PURPOSE_CONFIG.quietEnd).text,
    idleThresholdMs: clampInt(src.idleThresholdMs, DEFAULT_PURPOSE_CONFIG.idleThresholdMs, 0, 12 * HOUR),
    materialWindowHours: clampInt(src.materialWindowHours, DEFAULT_PURPOSE_CONFIG.materialWindowHours, 1, 24 * 14),
    maxMaterials: clampInt(src.maxMaterials, DEFAULT_PURPOSE_CONFIG.maxMaterials, 6, 80),
    minMaterials: clampInt(src.minMaterials, DEFAULT_PURPOSE_CONFIG.minMaterials, 0, 20),
    retryMs: clampInt(src.retryMs, DEFAULT_PURPOSE_CONFIG.retryMs, MINUTE, 6 * HOUR),
    maxAttempts: clampInt(src.maxAttempts, DEFAULT_PURPOSE_CONFIG.maxAttempts, 1, 10),
    historyLimit: clampInt(src.historyLimit, DEFAULT_PURPOSE_CONFIG.historyLimit, 10, 200),
    pendingTtlDays: clampInt(src.pendingTtlDays, DEFAULT_PURPOSE_CONFIG.pendingTtlDays, 1, 90),
    maxCandidates: clampInt(src.maxCandidates, DEFAULT_PURPOSE_CONFIG.maxCandidates, 3, 10),
    promptMaxChars: clampInt(src.promptMaxChars, DEFAULT_PURPOSE_CONFIG.promptMaxChars, 4000, 30000),
  };
}

export function createPurposeState(now = Date.now()) {
  return {
    version: PURPOSE_STATE_VERSION,
    day: localDateKey(now),
    countToday: 0,
    lastRunAt: 0,
    lastAttemptAt: 0,
    lastSentAt: 0,
    lastOutcome: '',
    lastPurpose: '',
    lastText: '',
    nextFireAt: 0,
    attempts: 0,
    lastEmotion: '',
    lastEmotionText: '',
    // 给设置页画「这一轮链路」用的计数（不参与决策）。
    lastMaterialCount: 0,
    lastCandidateCount: 0,
    // 「心里还惦记着的事」：回执备忘里写「待续」时记下，下一轮优先接着问。
    pending: [],
    history: [],
    lastSkip: null,
  };
}

function normalizeHistoryEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const at = Number(raw.at) || 0;
  if (!at) return null;
  return {
    at,
    outcome: String(raw.outcome ?? '').slice(0, 20),
    skipReason: String(raw.skipReason ?? '').slice(0, 40),
    kind: String(raw.kind ?? '').slice(0, 20),
    need: NEED_KEYS.includes(raw.need) ? raw.need : '',
    action: String(raw.action ?? '').slice(0, 20),
    emotion: String(raw.emotion ?? '').slice(0, 20),
    purpose: clip(raw.purpose, 120),
    text: clip(raw.text, 200),
    planned: clip(raw.planned, 120),
    sourceId: clip(raw.sourceId, 80),
  };
}

function normalizePendingEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const text = clip(raw.text, 120);
  if (!text) return null;
  return {
    id: String(raw.id ?? '').slice(0, 24) || `p-${hashId(text)}`,
    kind: String(raw.kind ?? 'share').slice(0, 20),
    need: NEED_KEYS.includes(raw.need) ? raw.need : '',
    action: String(raw.action ?? '').slice(0, 20),
    emotion: String(raw.emotion ?? '').slice(0, 20),
    text,
    source: String(raw.source ?? '').slice(0, 20),
    createdAt: Number(raw.createdAt) || Date.now(),
    expiresAt: Number(raw.expiresAt) || 0,
    hits: clampInt(raw.hits, 0, 0, 99),
  };
}

/**
 * 状态文件兼容：旧 state 里的 drives / drivesAt / goals / observations / lastGoalId
 * 是已删除的动机链留下的字段，这里不再读写它们（直接忽略，不崩）。
 */
export function normalizePurposeState(raw, now = Date.now()) {
  const base = createPurposeState(now);
  if (!isPlainObject(raw)) return base;
  base.day = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.day ?? '')) ? String(raw.day) : localDateKey(now);
  base.countToday = clampInt(raw.countToday, 0, 0, 99);
  base.lastRunAt = Number(raw.lastRunAt) || 0;
  base.lastAttemptAt = Number(raw.lastAttemptAt) || 0;
  base.lastSentAt = Number(raw.lastSentAt) || 0;
  base.lastOutcome = String(raw.lastOutcome ?? '').slice(0, 24);
  base.lastPurpose = clip(raw.lastPurpose, 120);
  base.lastText = clip(raw.lastText, 200);
  base.lastSkipReason = String(raw.lastSkipReason ?? '').slice(0, 40);
  base.nextFireAt = Number(raw.nextFireAt) || 0;
  base.attempts = clampInt(raw.attempts, 0, 0, 20);
  base.lastEmotion = String(raw.lastEmotion ?? '').slice(0, 20);
  base.lastEmotionText = clip(raw.lastEmotionText, 30);
  base.lastMaterialCount = clampInt(raw.lastMaterialCount, 0, 0, 999);
  base.lastCandidateCount = clampInt(raw.lastCandidateCount, 0, 0, 99);
  base.pending = (Array.isArray(raw.pending) ? raw.pending : []).map(normalizePendingEntry).filter(Boolean).slice(-20);
  base.history = (Array.isArray(raw.history) ? raw.history : []).map(normalizeHistoryEntry).filter(Boolean).slice(-200);
  base.lastSkip = isPlainObject(raw.lastSkip)
    ? { at: Number(raw.lastSkip.at) || 0, reason: String(raw.lastSkip.reason ?? '').slice(0, 80) }
    : null;
  return base;
}

/** 跨天重置今日次数（不重置 nextFireAt；排程会自己纠正）。 */
export function ensurePurposeDay(state, now = Date.now()) {
  const day = localDateKey(now);
  if (state.day !== day) {
    state.day = day;
    state.countToday = 0;
  }
  return state;
}

/** 首次启动 / 状态里没有 nextFireAt 时，排一个初始延迟（落在安静时段就推到安静结束）。 */
export function ensurePurposeSchedule(state, { now = Date.now(), config = DEFAULT_PURPOSE_CONFIG, random = Math.random } = {}) {
  if (!state.nextFireAt) {
    let at = now + Math.max(MINUTE, Math.min(config.initialDelayMinMs, config.gapMinMs));
    if (inQuietHours(at, config)) at = quietEndAfter(at, config) + Math.round(random() * 20 * MINUTE);
    state.nextFireAt = at;
  }
  return state;
}

/**
 * 下一次该在什么时候主动找主人。
 * · 距上次「真正完成」至少 gapMin~gapMax；
 * · 桥接停机很久后只补一枪（不连着补）；
 * · 算出来落在安静时段就推到安静结束 + 0~20 分钟抖动。
 */
export function planNextFire({
  now = Date.now(),
  config = DEFAULT_PURPOSE_CONFIG,
  lastRunAt = 0,
  countToday = 0,
  random = Math.random,
} = {}) {
  const min = Math.max(5 * MINUTE, Number(config.gapMinMs) || DEFAULT_PURPOSE_CONFIG.gapMinMs);
  const max = Math.max(min, Number(config.gapMaxMs) || min);
  const gap = Math.round(min + random() * (max - min));
  let at;
  if (config.dailyMax > 0 && countToday >= config.dailyMax) {
    at = nextDayStartAfter(now, config);
  } else if (lastRunAt > 0) {
    at = lastRunAt + gap;
    // 停机很久：别攒一堆补发，只补一枪（2 分钟后）。
    if (at < now + 2 * MINUTE) at = now + 2 * MINUTE;
  } else {
    at = now + Math.max(MINUTE, Math.min(config.initialDelayMinMs, min));
  }
  if (inQuietHours(at, config)) at = quietEndAfter(at, config) + Math.round(random() * 20 * MINUTE);
  return at;
}

function waitUntil(at, reason) {
  return { action: 'wait', reason, nextFireAt: Math.max(0, Math.round(at)) };
}

/**
 * 每次 tick 的判定：能不能现在主动找主人。
 * env 由 bridge 提供（都是便宜的状态，不读大文件）：
 *   enabled / modeOk / dshReady / paused / ownerAllowed / busy / friendOk / budgetBlocked / ownerIdleMs
 */
export function evaluatePurposeTick({ now = Date.now(), config = DEFAULT_PURPOSE_CONFIG, state, env = {}, random = Math.random } = {}) {
  ensurePurposeDay(state, now);
  if (!config.enabled || env.enabled === false) return waitUntil(0, 'disabled');
  if (env.modeOk === false) return waitUntil(now + 5 * MINUTE, 'mode');
  if (env.dshReady === false) return waitUntil(now + 5 * MINUTE, 'dsh');
  if (env.paused === true) return waitUntil(now + 10 * MINUTE, 'paused');
  if (env.ownerAllowed === false) return waitUntil(now + HOUR, 'owner-not-allowed');
  if (inQuietHours(now, config)) {
    // 安静时段不在每次 tick 上抖动（否则状态文件每分钟都在变）；到点后由 planNextFire 再加随机。
    return waitUntil(quietEndAfter(now, config), 'quiet');
  }
  if (config.dailyMax > 0 && state.countToday >= config.dailyMax) {
    return waitUntil(nextDayStartAfter(now, config), 'daily-max');
  }
  if (state.nextFireAt && now < state.nextFireAt) return waitUntil(state.nextFireAt, 'waiting');
  if (env.busy === true) return waitUntil(now + 5 * MINUTE, 'busy');
  const idle = Number(env.ownerIdleMs);
  if (Number.isFinite(idle) && idle >= 0 && idle < config.idleThresholdMs) {
    const remain = Math.max(MINUTE, config.idleThresholdMs - idle);
    return waitUntil(now + Math.min(30 * MINUTE, remain), 'owner-active');
  }
  if (env.friendOk === false) return waitUntil(now + 6 * HOUR, 'not-friend');
  if (env.budgetBlocked === true) return waitUntil(now + 30 * MINUTE, 'budget');
  return { action: 'run', reason: 'due', nextFireAt: now };
}

/** 投递出去就先占今日次数（不管最后她有没有发消息，模型回合已经花钱了）。 */
export function markPurposeDelivered(state, { now = Date.now(), planned = null } = {}) {
  ensurePurposeDay(state, now);
  state.countToday += 1;
  state.lastAttemptAt = now;
  state.attempts = (Number(state.attempts) || 0) + 1;
  state.lastOutcome = 'pending';
  if (planned?.text) state.lastPurpose = clip(planned.text, 120);
  return state;
}

export function markPurposeSkip(state, { now = Date.now(), reason = '', nextFireAt = 0 } = {}) {
  state.lastSkip = { at: now, reason: String(reason ?? '').slice(0, 80) };
  if (nextFireAt > 0) state.nextFireAt = nextFireAt;
  return state;
}

/**
 * 一轮结束后的状态迁移。
 * outcome: sent（真发出）/ silent（她选择不发）/ failed（投递或回合出错）/ delivery-failed
 */
export function applyPurposeOutcome(state, {
  now = Date.now(),
  config = DEFAULT_PURPOSE_CONFIG,
  outcome = 'sent',
  text = '',
  skipReason = '',
  memo = null,
  planned = null,
  random = Math.random,
} = {}) {
  ensurePurposeDay(state, now);
  state.lastRunAt = now;
  state.lastOutcome = String(outcome ?? 'sent').slice(0, 24);
  state.lastPurpose = clip(memo?.purpose || planned?.text || state.lastPurpose || '', 120);
  // 只有 sent 才更新“说了什么”；silent/failed 不能沿用上一次 lastText，
  // 否则目的历史会永远重复同一句、并让复盘误以为“说过”（2026-11-01 验收报告 C）。
  state.lastText = state.lastOutcome === 'sent' ? clip(text || '', 200) : '';
  state.lastSkipReason = state.lastOutcome === 'sent' ? '' : clip(skipReason || state.lastOutcome, 40);
  const need = NEED_KEYS.includes(memo?.need) ? memo.need : (NEED_KEYS.includes(planned?.need) ? planned.need : '');
  const action = memo?.action || planned?.action || '';
  state.lastEmotion = String(planned?.emotion || state.lastEmotion || '').slice(0, 20);
  state.lastEmotionText = clip(memo?.emotionText || state.lastEmotionText || '', 30);
  if (state.lastOutcome === 'sent') {
    state.lastSentAt = now;
    state.attempts = 0;
    // 发出去了但备忘标记待续：记一条「心里还惦记着」，下次优先接着问。
    if (memo?.status === '待续') {
      addPendingPurpose(state, {
        text: memo.followUp && memo.followUp !== '无' ? memo.followUp : (memo.purpose || ''),
        kind: memo.kind || 'curiosity',
        need: need || planned?.need || '',
        action: action || planned?.action || '',
        emotion: planned?.emotion || '',
        now,
        config,
      });
    } else if (memo?.status === '完成') {
      resolvePendingPurpose(state, memo.purpose || '');
    } else if (planned?.fromPending && planned?.text) {
      // 没写备忘，但这次本来就是接着「惦记的事」说的：默认这件事已经推进过一轮。
      resolvePendingPurpose(state, planned.text);
    }
  } else if (state.lastOutcome === 'silent') {
    state.attempts = 0;
    if (memo?.status === '待续') {
      addPendingPurpose(state, {
        text: memo.followUp && memo.followUp !== '无' ? memo.followUp : (memo.purpose || ''),
        kind: memo.kind || 'curiosity',
        need: need || planned?.need || '',
        action: action || planned?.action || '',
        emotion: planned?.emotion || '',
        now,
        config,
      });
    }
  }

  state.history.push({
    at: now,
    outcome: state.lastOutcome,
    kind: clip(memo?.kind || planned?.kind || '', 20),
    need,
    action,
    emotion: planned?.emotion || '',
    purpose: state.lastPurpose,
    text: state.lastText,
    skipReason: state.lastSkipReason || '',
    planned: clip(planned?.text || '', 120),
    sourceId: clip(planned?.sourceId || '', 80),
  });

  const retry = state.lastOutcome !== 'sent' && state.lastOutcome !== 'silent'
    && Number(state.attempts) < Number(config.maxAttempts);
  state.nextFireAt = retry
    ? now + Math.max(MINUTE, Number(config.retryMs) || DEFAULT_PURPOSE_CONFIG.retryMs)
    : planNextFire({ now, config, lastRunAt: now, countToday: state.countToday, random });
  prunePurposeState(state, { now, config });
  return state;
}

export function prunePurposeState(state, { now = Date.now(), config = DEFAULT_PURPOSE_CONFIG } = {}) {
  const ttlMs = Math.max(1, Number(config.pendingTtlDays) || DEFAULT_PURPOSE_CONFIG.pendingTtlDays) * DAY;
  state.pending = (Array.isArray(state.pending) ? state.pending : [])
    .filter((p) => p && p.text && (!p.expiresAt || Number(p.expiresAt) > now))
    .map((p) => ({ ...p, expiresAt: Number(p.expiresAt) || now + ttlMs }))
    .slice(-20);
  const limit = Math.max(10, Number(config.historyLimit) || DEFAULT_PURPOSE_CONFIG.historyLimit);
  state.history = (Array.isArray(state.history) ? state.history : []).slice(-limit);
  return state;
}

// ── 素材 ────────────────────────────────────────────────────────────────────

function convoList(conversations) {
  if (conversations instanceof Map) return [...conversations.entries()].map(([key, value]) => ({ key, ...value }));
  if (Array.isArray(conversations)) return conversations.filter(isPlainObject);
  if (isPlainObject(conversations)) return Object.entries(conversations).map(([key, value]) => ({ key, ...(isPlainObject(value) ? value : {}) }));
  return [];
}

function messageText(msg) {
  return clip(redactNumbers(msg?.text ?? msg?.plain ?? msg?.tail ?? ''), 220);
}

function messageAt(msg) {
  const at = Number(msg?.time);
  return Number.isFinite(at) && at > 0 ? at : 0;
}

// 只描述这条卡片正文的来源。昵称、标题、引文和夹在另一侧的回复都不能用来署名。
// verifiedSend 只接收读卡时核过的发送入口，不能直接信任卡片上同名的提示字段。
export function memoryOrigin(r, verifiedSend = '') {
  const ownerSide = (r.isSelf === false || r.isSelf === undefined) && (r.isOwner === true || r.isOwner === undefined);
  const selfSide = r.isSelf === true && (r.isOwner === false || r.isOwner === undefined);
  if (r.source === 'manual') return '手记·署名待核';
  if (r.source === 'pet-owner' || r.source === 'pet-self' || r.source === 'pet-unknown') {
    if ((r.platform && r.platform !== 'pet') || (r.conversationKey && r.conversationKey !== 'pet')) return '署名待核';
    if (r.source === 'pet-owner' && ownerSide) return '桌宠输入';
    if (r.source === 'pet-self' && selfSide) return '桌宠回复';
    return '桌宠·署名待核';
  }
  if (r.source === 'qq-owner' || r.source === 'qq-self' || r.source === 'qq-private') {
    if ((r.platform && r.platform !== 'qq') || r.conversationKey === 'pet') return '署名待核';
    if (r.source === 'qq-owner' && ownerSide) return 'QQ·主人账号';
    if (r.source === 'qq-self' && selfSide) {
      return 'QQ·本方账号' + (verifiedSend ? '·' + verifiedSend : '');
    }
    return 'QQ·署名待核';
  }
  return '署名待核';
}

/**
 * 把 QQ 私聊 / 记忆卡 / 她自己的惦记 汇总成一份「最近素材」。
 * 这里只做选取和压缩，不下结论 —— 要不要说、说什么由她自己决定。
 */
export function collectMaterials({
  now = Date.now(),
  config = DEFAULT_PURPOSE_CONFIG,
  ownerUin = '',
  roleName = '',
  conversations = [],
  memoryRecords = [],
} = {}) {
  const windowStart = now - Math.max(1, Number(config.materialWindowHours) || 72) * HOUR;
  const list = convoList(conversations);
  const items = [];
  const seen = new Map();
  const push = (item) => {
    if (!item || !item.text || item.text.length < 2) return;
    // 不因补署名而增加发话机会。沿用原材料计数键，只合排已过筛的相同节选。
    const key = `${item.source}|${item.kind}|${item.text}`;
    const prior = seen.get(key);
    if (prior) {
      if (item.source === 'memory') {
        prior.meta.sameExcerpt = true;
        for (const from of item.meta.origins) {
          if (!prior.meta.origins.includes(from)) prior.meta.origins.push(from);
        }
      }
      return;
    }
    seen.set(key, item);
    items.push(item);
  };
  const stats = { qq: 0, memory: 0, thought: 0 };

  // ① 和主人的私聊：最重要，也最不容易「隔着群」。
  const ownerKey = ownerUin ? `private:${String(ownerUin).replace(/[^\d]/g, '')}` : '';
  const ownerConv = ownerKey ? list.find((c) => c.key === ownerKey) : null;
  if (ownerConv) {
    const recent = (Array.isArray(ownerConv.recentMessages) ? ownerConv.recentMessages : [])
      .filter((m) => m && messageAt(m) >= windowStart)
      .slice(-30);
    for (const m of recent) {
      const text = messageText(m);
      if (!text || text.startsWith('[拍一拍]')) continue;
      // 社交窗口的本方回显会同时带有两面标记，不能优先读成主人来信。
      const kind = m.isSelf === true ? 'self'
        : m.isOwner === true && (m.isSelf === false || m.isSelf === undefined) ? 'owner' : 'member';
      push({
        id: `qq:${ownerKey}:${messageAt(m)}:${kind}`,
        source: 'qq',
        kind,
        at: messageAt(m) || now,
        who: kind === 'self' ? '你' : (kind === 'owner' ? '主人' : '署名待核'),
        text,
        meta: { key: ownerKey },
      });
      stats.qq += 1;
    }
  }

  // ② 群聊 / B站素材：都已随群聊、B站 删除，不再收集。

  // ④ 记忆卡：近期/高重要度/高情绪的经历，给她「想起一件事」的材料。
  const memoryWindowStart = now - 30 * DAY;
  const memories = [];
  for (const record of Array.isArray(memoryRecords) ? memoryRecords : []) {
    if (!record || typeof record !== 'object' || record.sensitive) continue;
    // 主动机会只面向主人。独立的材料池也须校验来源，置顶和分数不能扩大读权。
    const sourceKey = String(record.conversationKey ?? '');
    if (record.groupId || record.source === 'qq-group' || record.scope === 'bili' || record.platform === 'bili') continue;
    if (sourceKey && sourceKey !== 'pet' && (!ownerKey || sourceKey !== ownerKey)) continue;
    if (!sourceKey && !ownerKey && (record.private || record.scope === 'qq' || record.platform === 'qq')) continue;
    const rawAt = Number(record.lastSeenAt ?? record.createdAt ?? 0);
    const at = Number.isFinite(rawAt) && rawAt > 0
      ? rawAt
      : Date.parse(String(record.lastSeenAt ?? record.createdAt ?? ''));
    if (!Number.isFinite(at)) continue;
    // 钉住/锚点/初次相遇是「人格与记忆卡」的骨架：即使超过 30 天也要能成为素材。
    const salient = Boolean(record.pinned || record.anchor || record.isInitial || record.firstMet);
    if (at < memoryWindowStart && !salient) continue;
    // 2026-11-19：不再用插件打分筛选记忆；优先用她的判断，没认领的按情绪/骨架。
    const herRaw = record.herImportance;
    const her = herRaw === null || herRaw === undefined || herRaw === '' ? null : Number(herRaw);
    const importance = Number.isFinite(her) ? her : (Number(record.autoImportance) || 0);
    const emotional = Number(record.emotional) || 0;
    if (!(salient || (Number.isFinite(her) && her >= 35) || emotional >= 6)) continue;
    const text = clip(`${record.title ? `${record.title}：` : ''}${record.text ?? ''}`, 220);
    if (!text) continue;
    memories.push({
      id: `mem:${record.id ?? text}`,
      source: 'memory',
      kind: 'memory',
      at: at || now,
      who: '记忆',
      text,
      meta: {
        importance, emotional, pinned: Boolean(record.pinned), anchor: Boolean(record.anchor),
        initial: Boolean(record.isInitial), origins: [memoryOrigin(record, record.materialSend)],
      },
      weight: importance / 100 + emotional / 20 + (salient ? 0.5 : 0),
    });
  }
  memories.sort((a, b) => b.weight - a.weight || b.at - a.at);
  for (const item of memories.slice(0, 8)) {
    push(item);
    stats.memory += 1;
  }

  // ⑤ 她自己的「活跃话题 / 没说出口的话」：最像人心里惦记着的东西。
  const thoughts = [];
  for (const conv of list) {
    if (conv.key !== ownerKey) continue;
    for (const t of Array.isArray(conv.activeTopics) ? conv.activeTopics : []) {
      if (!t || !t.text) continue;
      thoughts.push({
        id: `topic:${conv.key}:${t.text}`,
        source: 'thought',
        kind: 'thought',
        at: Number(t.lastMentionAt) || now,
        who: '你',
        text: clip(`${t.text}${t.pendingQuestion ? `（还没问：${t.pendingQuestion}）` : ''}`, 200),
        meta: { motivation: 'activeTopic' },
        weight: 1.4,
      });
    }
    for (const t of Array.isArray(conv.pendingThoughts) ? conv.pendingThoughts : []) {
      if (!t || !t.text) continue;
      if (t.expiresAt && Number(t.expiresAt) <= now) continue;
      thoughts.push({
        id: `thought:${conv.key}:${t.text}`,
        source: 'thought',
        kind: 'thought',
        at: Number(t.createdAt) || now,
        who: '你',
        text: clip(t.text, 200),
        meta: { motivation: t.motivation || '' },
        weight: 1.5,
      });
    }
  }
  thoughts.sort((a, b) => b.weight - a.weight || b.at - a.at);
  for (const item of thoughts.slice(0, 6)) {
    push(item);
    stats.thought += 1;
  }

  const rank = { owner: 0, self: 1, thought: 2, video: 3, dynamic: 4, memory: 5, member: 6 };
  items.sort((a, b) => {
    const ra = rank[a.kind] ?? 9;
    const rb = rank[b.kind] ?? 9;
    if (ra !== rb) return ra - rb;
    return b.at - a.at;
  });
  const limited = items.slice(0, Math.max(6, Number(config.maxMaterials) || 36));
  return { items: limited, stats: { ...stats, total: items.length, included: limited.length, windowStart } };
}

// ── 文本相似度（「惦记的事」去重用）──────────────────────────────────────────

function tokenSet(text) {
  const s = String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const set = new Set();
  for (const part of s.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]{2,}$/.test(part)) set.add(part);
    for (let i = 0; i + 1 < part.length; i += 1) set.add(part.slice(i, i + 2));
  }
  return set;
}

/** 中文双字 + 英文词袋的 Jaccard；0~1。 */
export function textSimilarity(a, b) {
  const A = tokenSet(a);
  const B = tokenSet(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/**
 * 人格卡 → 文本概要。
 *
 * 2026-11-19：驱动/目标生成退出主路径后，这里不再算「动机先验」，只回答
 * 「有没有人格卡、人格卡前 300 字是什么」。桌宠侧用它判断 hasSelfSource。
 */
export function analyzePersona(text) {
  const raw = String(text ?? '');
  return {
    text: clip(raw.replace(/\s+/g, ' ').trim(), 300),
    hasText: Boolean(raw.trim()),
  };
}

// ── 素材行 / 回执 / 摘要 ─────────────────────────────────────────────────────

function relTime(at, now = Date.now()) {
  const t = Number(at) || 0;
  if (!t) return '时间未知';
  const diff = now - t;
  if (diff < 0) {
    const ahead = -diff;
    if (ahead < MINUTE) return '马上';
    if (ahead < HOUR) return `${Math.max(1, Math.round(ahead / MINUTE))} 分钟后`;
    const d = new Date(t);
    const today = new Date(now);
    const tomorrow = new Date(now + DAY);
    if (d.toDateString() === today.toDateString()) return `今天 ${clockText(d.getHours(), d.getMinutes())}`;
    if (d.toDateString() === tomorrow.toDateString()) return `明天 ${clockText(d.getHours(), d.getMinutes())}`;
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${clockText(d.getHours(), d.getMinutes())}`;
  }
  if (diff < MINUTE) return '刚刚';
  if (diff < HOUR) return `${Math.max(1, Math.round(diff / MINUTE))} 分钟前`;
  if (diff < 12 * HOUR) return `${Math.max(1, Math.round(diff / HOUR))} 小时前`;
  const d = new Date(t);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return `今天 ${clockText(d.getHours(), d.getMinutes())}`;
  const yesterday = new Date(now - DAY);
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${clockText(d.getHours(), d.getMinutes())}`;
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${clockText(d.getHours(), d.getMinutes())}`;
}

export const MATERIAL_NOTE = '这里是节选，可能含标题或引文。相同节选未必是同一件事。账号只说明发送侧，不能据此认定谁执笔、答应或办完。';

export function formatMaterialLine(material, now = Date.now(), max = 140) {
  if (!material) return '';
  if (material.source === 'bili') {
    const prefix = ({ video: 'B站·视频', dynamic: 'B站·动态', thought: 'B站·想法' }[material.kind] ?? 'B站');
    const title = material.title ? `《${material.title}》` : '';
    const quote = material.quote ? `（你当时评论：「${clip(material.quote, 60)}」）` : '';
    return `- [${prefix}·${relTime(material.at, now)}] ${title}${clip(material.text, max)}${quote}`;
  }
  let origin = '署名待核';
  if (material.source === 'memory') origin = '记忆·' + (material.meta?.origins?.join(' / ') || '署名待核');
  if (material.source === 'thought') origin = '话题或想法';
  if (material.source === 'qq') {
    origin = material.kind === 'owner' ? 'QQ·主人账号' : material.kind === 'self' ? 'QQ·本方账号' : 'QQ·署名待核';
  }
  // 并排的卡片可能只同前缀。不能给它们共用第一张卡的时间。
  const time = relTime(material.at, now);
  const when = material.meta?.sameExcerpt ? '相同节选，分别待核'
    : material.source === 'memory' ? '卡片时间 ' + time : time;
  const body = JSON.stringify(clip(material.text || material.title, max));
  return `- [${origin}·${when}] ${body}`;
}

/** 从回合最后的内部备忘里解析目的。解析不到就返回 null（不阻塞发送）。 */
export function parsePurposeMemo(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return null;
  const grab = (label) => {
    const re = new RegExp(`[【\\[]${label}[】\\]]\\s*[:：]?\\s*([^\\n【\\[]{0,160})`);
    const m = re.exec(raw);
    return m ? m[1].trim() : '';
  };
  const purpose = grab('目的');
  const kindRaw = grab('类型');
  const statusRaw = grab('状态');
  const followUp = grab('待续');
  const needRaw = grab('需求');
  const emotionRaw = grab('情绪');
  const kindMap = { 分享: 'share', 索取: 'ask', 关心: 'care', 好奇: 'curiosity', 追问: 'follow-up' };
  const kind = kindMap[kindRaw] || (kindRaw ? 'share' : '');
  const needMap = {
    玩: 'play', 学: 'learn', 装: 'install', 陪: 'connect', 关心: 'care',
    分享: 'share', 自我: 'identity', 身份: 'identity', 创作: 'create', 体验: 'consume',
  };
  const need = needMap[String(needRaw).trim().slice(0, 2)] || needMap[String(needRaw).trim()] || '';
  const actionMap = { share: 'share', ask: 'ask', care: 'ask', curiosity: 'curiosity', 'follow-up': 'follow' };
  const status = /跳过/.test(statusRaw) ? '跳过' : /待续/.test(statusRaw) ? '待续' : /完成/.test(statusRaw) ? '完成' : '';
  if (!purpose && !kind && !status) return null;
  return {
    purpose: clip(purpose, 120),
    kind: kind || 'share',
    need: need || '',
    action: actionMap[kind] || '',
    emotionText: clip(emotionRaw, 30),
    status: status || '完成',
    followUp: followUp === '无' ? '' : clip(followUp, 120),
  };
}

export function addPendingPurpose(state, {
  text = '',
  kind = 'curiosity',
  need = '',
  action = '',
  emotion = '',
  now = Date.now(),
  config = DEFAULT_PURPOSE_CONFIG,
} = {}) {
  const clean = clip(text, 120);
  if (!clean || clean === '无') return null;
  const existing = (Array.isArray(state.pending) ? state.pending : [])
    .find((p) => textSimilarity(p.text, clean) >= 0.7);
  if (existing) {
    existing.hits = Math.min(99, (Number(existing.hits) || 0) + 1);
    existing.createdAt = existing.createdAt || now;
    if (need) existing.need = need;
    if (action) existing.action = action;
    if (emotion) existing.emotion = emotion;
    return existing;
  }
  const ttl = Math.max(1, Number(config.pendingTtlDays) || DEFAULT_PURPOSE_CONFIG.pendingTtlDays) * DAY;
  const entry = {
    id: `p-${hashId(clean)}`,
    text: clean,
    kind: kind || 'curiosity',
    need: NEED_KEYS.includes(need) ? need : '',
    action: String(action || '').slice(0, 20),
    emotion: String(emotion || '').slice(0, 20),
    source: 'memo',
    createdAt: now,
    expiresAt: now + ttl,
    hits: 0,
  };
  state.pending = [...(Array.isArray(state.pending) ? state.pending : []), entry].slice(-12);
  return entry;
}

export function resolvePendingPurpose(state, text = '') {
  const clean = String(text ?? '').trim();
  if (!clean) return null;
  const list = Array.isArray(state.pending) ? state.pending : [];
  let best = null;
  let bestScore = 0;
  for (const p of list) {
    const score = textSimilarity(p.text, clean);
    if (score > bestScore) { best = p; bestScore = score; }
  }
  if (best && bestScore >= 0.5) {
    state.pending = list.filter((p) => p !== best);
    return best;
  }
  return null;
}

/** API / 设置页用的摘要（不返回提示词全文，避免把记忆内容带进页面日志）。 */
export function summarizePurposeState(state, { config = DEFAULT_PURPOSE_CONFIG, now = Date.now() } = {}) {
  return {
    day: state.day,
    countToday: Number(state.countToday) || 0,
    dailyMax: config.dailyMax,
    lastRunAt: Number(state.lastRunAt) || 0,
    lastAttemptAt: Number(state.lastAttemptAt) || 0,
    lastSentAt: Number(state.lastSentAt) || 0,
    lastOutcome: state.lastOutcome || '',
    lastPurpose: state.lastPurpose || '',
    lastText: state.lastText || '',
    lastSkipReason: state.lastSkipReason || '',
    lastEmotion: state.lastEmotion || '',
    lastEmotionLabel: EMOTION_LABELS[state.lastEmotion] || '',
    lastEmotionText: state.lastEmotionText || '',
    materialCount: Number(state.lastMaterialCount) || 0,
    candidateCount: Number(state.lastCandidateCount) || 0,
    nextFireAt: Number(state.nextFireAt) || 0,
    nextFireText: state.nextFireAt ? relTime(state.nextFireAt, now) : '',
    attempts: Number(state.attempts) || 0,
    pending: (Array.isArray(state.pending) ? state.pending : []).slice(-8).map((p) => ({
      text: p.text, kind: p.kind, need: p.need || '', action: p.action || '', emotion: p.emotion || '',
      hits: Number(p.hits) || 0, createdAt: p.createdAt, expiresAt: p.expiresAt,
    })),
    history: (Array.isArray(state.history) ? state.history : []).slice(-10).map((h) => ({
      at: h.at, outcome: h.outcome, kind: h.kind, need: h.need || '', action: h.action || '',
      emotion: h.emotion || '', purpose: h.purpose, text: h.text,
    })),
    lastSkip: state.lastSkip,
  };
}
