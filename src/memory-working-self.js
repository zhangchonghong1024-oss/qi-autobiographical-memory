/**
 * Working Self 三态门控 + 会话启动效应缓冲（记忆 v2.1 Step 5，2026-12-05）
 *
 * ── 三态 ────────────────────────────────────────────────────────────────────
 * 人在不同状态下「想起什么」不一样：专心排错时不会突然想起去年的晚霞；
 * 一个人发呆时冷掉的旧事反而容易浮上来。这里不假装测脑波，只用看得见的信号判状态（调用方也可以直接指定）：
 *   focused     有工具调用 / 代码、命令、报错、路径 / 精确核查 / 短指令式强目的 → 关掉漂移和联想，冷记忆照常压低
 *   solitary    内部通道 / 重放 / 静默 ≥30 分钟且不是在排错 → 放开联想，冷记忆门槛放低（0.60）
 *   interactive 日常聊天（默认）→ 允许一跳受控漂移，冷记忆 0.35
 * enableDrift === false 时，任何状态都不漂移、不做大环路联想。
 *
 * ── 会话启动效应（M2-I2）────────────────────────────────────────────────────
 * 刚聊过的东西会更容易被想起（priming），同一件事里没被选中的相近项会短暂地更难想起（RIF）。
 * 这两样**只活在内存里**：带半衰期自动衰减，超过 4 个半衰期归零清掉，**绝不写盘**——
 * 长期存储始终只读（G1），检索不会因为「被翻过」就改写她的记忆。
 * 本文件刻意不 import fs。
 */

export const WORKING_SELF_MODES = Object.freeze(['focused', 'interactive', 'solitary']);

const POLICIES = Object.freeze({
  focused: Object.freeze({ mode: 'focused', driftEnabled: false, driftBudget: 0, bigLoopEnabled: false, serendipityEnabled: false, coldFactor: 0.35 }),
  interactive: Object.freeze({ mode: 'interactive', driftEnabled: true, driftBudget: 1, bigLoopEnabled: true, serendipityEnabled: true, coldFactor: 0.35 }),
  solitary: Object.freeze({ mode: 'solitary', driftEnabled: true, driftBudget: 1, bigLoopEnabled: true, serendipityEnabled: true, coldFactor: 0.6 }),
});

// 代码 / 命令 / 报错 / 路径。只问有没有调用，\w\(\) 已覆盖名字的最后一位。
// 对未必有括号的长信，不在每个字符上重新遍历余下的整段单词。
const TECHNICAL_RE = /(报错|错误码|异常|崩溃|闪退|\berror\b|exception|traceback|stack ?trace|undefined|\bnull\b|\bnpm\b|\bnode\b|\bgit\b|powershell|\bcmd\b|命令行?|代码|函数|脚本|编译|\bbug\b|调试|debug|怎么修|[A-Za-z]:\\|(?:^|\s)\/[\w.-]+\/|\.(js|mjs|ts|py|json|ps1|exe|dll|yml)\b|```|=>|\w\(\))/iu;
// 精确事实核查
const VERIFY_RE = /^(查一下|查查|确认一下|核对|核实|到底是|准确的?是|具体是哪|帮我查)/u;
// 短指令式强目的
const IMPERATIVE_RE = /^(帮我|给我|列出|打开|运行|执行|找一?下|搜一?下|算一?下|改成|设置)/u;

/**
 * 判定这一轮检索处在哪种状态，并给出对应策略。
 * @param {string} query
 * @param {{mode?:string, hasToolCall?:boolean, channel?:string, idleMinutes?:number, enableDrift?:boolean}} [options]
 * @returns {{mode:string, driftEnabled:boolean, driftBudget:number, bigLoopEnabled:boolean, serendipityEnabled:boolean, coldFactor:number, reason:string}}
 */
export function classifyWorkingSelfMode(query, options = {}) {
  const q = String(query ?? '').trim();
  let mode = '';
  let reason = '';
  if (WORKING_SELF_MODES.includes(options.mode)) {
    mode = options.mode;
    reason = 'explicit';
  } else {
    const focused = options.hasToolCall === true ? 'tool_call'
      : TECHNICAL_RE.test(q) ? 'technical'
        : VERIFY_RE.test(q) ? 'verify'
          : (q.length <= 14 && IMPERATIVE_RE.test(q)) ? 'imperative'
            : '';
    if (focused) { mode = 'focused'; reason = focused; }
    else if (options.channel === 'internal' || options.channel === 'replay') { mode = 'solitary'; reason = `channel_${options.channel}`; }
    else if (Number(options.idleMinutes) >= 30) { mode = 'solitary'; reason = 'idle'; }
    else { mode = 'interactive'; reason = 'default'; }
  }
  const policy = { ...POLICIES[mode], reason };
  if (options.enableDrift === false) {
    policy.driftEnabled = false;
    policy.driftBudget = 0;
    policy.bigLoopEnabled = false;
  }
  return policy;
}

/**
 * 纯内存的会话启动缓冲区。
 * @param {{halfLifeMs?:number, maxBoost?:number, maxRifPenalty?:number, maxEntries?:number, boostStep?:number, rifStep?:number}} [opts]
 */
export function createPrimingCache({
  halfLifeMs = 20 * 60 * 1000, maxBoost = 0.25, maxRifPenalty = 0.15, maxEntries = 200, boostStep = 0.12, rifStep = 0.06,
} = {}) {
  const entries = new Map(); // key -> { value, at }
  const horizon = 4 * halfLifeMs;

  const decayed = (entry, now) => {
    const dt = Math.max(0, now - entry.at);
    if (dt > horizon) return 0;
    return entry.value * Math.exp((-Math.LN2 * dt) / halfLifeMs);
  };

  const bump = (key, delta, now, lo, hi) => {
    const current = entries.get(key);
    const base = current ? decayed(current, now) : 0;
    const value = Math.max(lo, Math.min(hi, base + delta));
    entries.delete(key); // 重新插入 = 最近活跃，淘汰时最后才轮到它
    entries.set(key, { value, at: now });
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };

  const idsOf = (record) => [record?.trace_id, record?.id].filter((x) => typeof x === 'string' && x);

  return Object.freeze({
    /** 本轮命中的记忆 / 实体温和升温；同一件事里没被选中的竞争项温和、短暂地压一下（有下限）。 */
    recordActivation({ hitIds = [], entities = [], clusterCompetitorIds = [], now = Date.now() } = {}) {
      const hits = new Set(hitIds.filter(Boolean));
      for (const id of hits) bump(`id:${id}`, boostStep, now, -maxRifPenalty, maxBoost);
      for (const entity of entities) if (typeof entity === 'string' && entity.trim().length >= 2) bump(`ent:${entity.trim()}`, boostStep / 2, now, 0, maxBoost);
      for (const id of clusterCompetitorIds) if (id && !hits.has(id)) bump(`id:${id}`, -rifStep, now, -maxRifPenalty, maxBoost);
    },
    /** 这条记录此刻的净调整（已按半衰期衰减；总和夹在 [-maxRifPenalty, maxBoost]）。过期条目顺手清掉。 */
    getAdjustment(record, now = Date.now()) {
      let total = 0;
      for (const id of idsOf(record)) {
        const entry = entries.get(`id:${id}`);
        if (!entry) continue;
        const v = decayed(entry, now);
        if (v === 0) entries.delete(`id:${id}`); else total += v;
      }
      const body = `${record?.title ?? ''} ${record?.text ?? ''} ${typeof record?.payload === 'object' ? record.payload?.text ?? '' : record?.payload ?? ''}`;
      for (const [key, entry] of entries) {
        if (!key.startsWith('ent:')) continue;
        const v = decayed(entry, now);
        if (v === 0) { entries.delete(key); continue; }
        if (body.includes(key.slice(4))) total += v;
      }
      return Math.max(-maxRifPenalty, Math.min(maxBoost, total));
    },
    reset() { entries.clear(); },
    size() { return entries.size; },
  });
}
