/**
 * 联想（关联召回）—— 从上游 SurfCore `kernel/memory/associate.js` 移植（2026-12-02）。
 *
 * 为什么移植：本地原来只有「关键词命中」一条召回路径——她说不出具体名词就翻不到。
 * 上游这套是纯函数、零依赖：看两条记忆**共有的东西**（标签、2-gram），不看来源。
 * 两条判据：
 *   · 共有标签 → 强关联（同一个人/同一件事）
 *   · 2-gram 重合 ≥ 2 → 弱关联（「上次说的那个」能找回来）
 *
 * 本地适配：记录字段是 text / title / botReply（上游用 text），标签里带平台前缀的不参与。
 *
 * 记忆 v2.1 Step 2（2026-12-05）：
 *   · 提示过载惩罚（G3）：每个共有线索（标签 / 2-gram）按它在候选池里的文档频率衰减，
 *     cueWeight(c) = 1 / (1 + ln(1 + df(c)))——人人都有的「日常」不该和只有两条有的「怀表」等价；
 *   · 可见性（G5）：传 visibility（createVisibilityGate 的结果）时，种子和候选池都先过闸；
 *     种子本身不可见就什么都不联想（不能拿一条被屏蔽的记忆去「想起」别的）。
 */

/** 线索区分度：出现得越普遍，权重越低（df=0 时为 1）。 */
export function cueWeight(df) {
  const n = Math.max(0, Number(df) || 0);
  return 1 / (1 + Math.log(1 + n));
}

const DEFAULT_CONTEXT = Object.freeze({ channel: 'external', origin: 'system' });

function visiblePool(pool, visibility, context) {
  const list = Array.isArray(pool) ? pool : [];
  return visibility && typeof visibility.filterVisibleRecords === 'function'
    ? visibility.filterVisibleRecords(list, context ?? DEFAULT_CONTEXT)
    : list;
}

function seedVisible(probe, visibility, context) {
  if (!visibility || typeof visibility.isVisible !== 'function') return true;
  // 纯文本探针（她说的话）没有 id，不是一条记忆，不用过闸。
  if (!probe || (!probe.id && !probe.trace_id)) return true;
  return visibility.isVisible(probe, context ?? DEFAULT_CONTEXT);
}

/** 平台/场景类标签不参与联想：否则所有 QQ 记忆都会互相"关联"。 */
const RESERVED_TAG = /^(platform:|scene:|scope:|nexus\.)/i;

function bigramsOf(text) {
  const s = String(text ?? '').toLowerCase();
  const out = new Set();
  for (const w of s.match(/[a-z0-9]{2,}/g) ?? []) out.add(w);
  const cn = s.replace(/[^\u4e00-\u9fa5]/g, '');
  for (let i = 0; i < cn.length - 1; i += 1) out.add(cn.slice(i, i + 2));
  return out;
}

const tagsOf = (record) => (Array.isArray(record?.tags)
  ? [...new Set(record.tags.filter((tag) => typeof tag === 'string' && !RESERVED_TAG.test(tag)))]
  : []);

const bodyOf = (record) => `${record?.title ?? ''} ${record?.text ?? ''} ${record?.botReply ?? ''}`;

// 热卡对象可能被原地编辑，每次都核对实际正文。弱引用不会让离卡记录常驻。
const recordGrams = new WeakMap();
function gramsOfRecord(record) {
  const body = bodyOf(record);
  const cached = recordGrams.get(record);
  if (cached?.body === body) return cached.grams;
  const grams = [...bigramsOf(body)];
  if (record && typeof record === 'object') recordGrams.set(record, { body, grams });
  return grams;
}

/**
 * 和某条记录相关的其他记录。
 * @param {object} probe 可以是记录，也可以是 `{ text, tags }`
 * @param {Array} pool 候选
 * @param {object} opts { max, minSharedGrams, exclude, visibility, context, cueWeighting }
 *   visibility：VisibilityGate（传了就先过闸）；cueWeighting：默认开，按线索频率衰减。
 * @returns {Array<{record:object, score:number, via:string}>}
 */
export function relatedTo(probe = {}, pool = [], {
  max = 3, minSharedGrams = 2, exclude = null, visibility = null, context = null, cueWeighting = true,
} = {}) {
  if (!seedVisible(probe, visibility, context)) return [];
  const probeTags = new Set(tagsOf(probe));
  const probeGrams = bigramsOf(probe?.text ?? bodyOf(probe));

  // 第一遍：只为探针自己的线索数文档频率（顺手缓存每条的标签 / 2-gram，第二遍不再重算）。
  const candidates = [];
  const tagDf = new Map();
  const gramDf = new Map();
  for (const record of visiblePool(pool, visibility, context)) {
    if (!record || record === exclude || record === probe) continue;
    const sharedTags = tagsOf(record).filter((tag) => probeTags.has(tag));
    const sharedGramList = gramsOfRecord(record).filter((gram) => probeGrams.has(gram));
    for (const tag of sharedTags) tagDf.set(tag, (tagDf.get(tag) ?? 0) + 1);
    for (const gram of sharedGramList) gramDf.set(gram, (gramDf.get(gram) ?? 0) + 1);
    if (sharedTags.length || sharedGramList.length) candidates.push({ record, sharedTags, sharedGramList });
  }
  const weightOf = (df) => (cueWeighting ? cueWeight(df) : 1);

  const scored = [];
  for (const { record, sharedTags, sharedGramList } of candidates) {
    const sharedGrams = sharedGramList.length;
    let score = 0;
    let via = '';
    if (sharedTags.length) {
      score += sharedTags.reduce((sum, tag) => sum + 3 * weightOf(tagDf.get(tag)), 0);
      via = `标签:${sharedTags[0]}`;
    }
    if (sharedGrams >= minSharedGrams) {
      const gramScore = sharedGramList.reduce((sum, gram) => sum + weightOf(gramDf.get(gram)), 0);
      score += cueWeighting ? Math.min(gramScore, 6) : Math.min(sharedGrams, 6);
      via = via || `同词:${sharedGrams}`;
    }
    if (score > 0) scored.push({ record, score, via });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(0, Number(max) || 0));
}

/** 用一句话当探针（检索时用）：她说的词 → 想起相关的事。 */
export function relatedFromQuery(query, pool = [], opts = {}) {
  return relatedTo({ text: String(query ?? '') }, pool, opts);
}

/**
 * 把记录按标签聚成簇（主题），给「她想起一件事」用。
 * @returns {Array<{key:string, size:number, records:Array}>}
 */
export function cluster(records = [], { minSize = 2, max = 5, visibility = null, context = null } = {}) {
  const list = visiblePool(records, visibility, context);
  const used = new Set();
  const out = [];

  const byTag = new Map();
  for (const [index, record] of list.entries()) {
    for (const tag of tagsOf(record)) {
      const bucket = byTag.get(tag) ?? [];
      bucket.push({ record, index });
      byTag.set(tag, bucket);
    }
  }
  for (const [tag, bucket] of [...byTag.entries()].sort((a, b) => b[1].length - a[1].length)) {
    if (out.length >= max) break;
    const fresh = bucket.filter(({ index }) => !used.has(index));
    if (fresh.length < minSize) continue;
    for (const { index } of fresh) used.add(index);
    out.push({ key: tag, size: fresh.length, records: fresh.map((entry) => entry.record) });
  }

  return out;
}
