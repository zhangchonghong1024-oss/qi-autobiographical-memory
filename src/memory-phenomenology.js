/**
 * 现象学维度（记忆 v2.1 收尾，2026-12-05）——「主观上感觉有多鲜活、带着什么情绪」。
 *
 * 蓝图把记忆的三把尺子分开：认识论真实性（有没有发生）/ 现象学真实感（多鲜活）/ 伦理主权（该不该被调出）。
 * 前两步只填了一个启发式 salience；这里补上 vividness 与 affect_tags，并给检索一个「状态依存」的匹配度。
 *
 * 全部本地规则，0 次模型调用；规则透明、可测，宁可少标也不乱标：
 *   · affect_tags：按词表打情绪标签（最多 3 个）；
 *   · vividness：感官 / 具体细节的密度（颜色、声音、天气、身体感觉、具体数量与地点）——
 *     注意它**不代表**事实更准确（闪光灯记忆可以极鲜活而不准确），只是「感觉多清楚」；
 *   · stateMatch：两组情绪标签的重叠度（0~1），给检索的编码特异性加权用。
 */

export const AFFECT_LEXICON = Object.freeze({
  joy: /(开心|高兴|哈哈|嘿嘿|好耶|太好了|好棒|喜欢|快乐|兴奋|乐死|笑死|😊|😄|😂|🥰)/gu,
  tender: /(想你|抱抱|晚安|早安|陪着|陪你|谢谢|心疼|在乎|珍惜|温柔|暖|爱你|么么)/gu,
  sad: /(难过|伤心|哭|委屈|失落|遗憾|唉|心酸|想哭|😢|😭)/gu,
  anxious: /(担心|害怕|紧张|焦虑|不安|慌|怕|忐忑)/gu,
  angry: /(生气|烦死|讨厌|气死|火大|无语|受够)/gu,
  surprised: /(居然|竟然|没想到|哇|天哪|震惊|意外)/gu,
  tired: /(好累|累了|累死|困|疲惫|没力气|熬夜)/gu,
  focused: /(代码|报错|bug|BUG|工作|项目|学习|作业|考试|开会|deadline|DDL)/gu,
});
export const AFFECT_TAGS = Object.freeze(Object.keys(AFFECT_LEXICON));

const SENSORY_RE = /(看见|看到|听见|听到|闻到|尝到|摸到|声音|味道|香|颜色|红|橙|黄|绿|蓝|紫|粉|白|黑|光|亮|暗|雨|雪|风|云|晴|阴|雷|冷|热|凉|烫|暖和|软|硬|甜|苦|酸|辣|咸|疼|痒|晚霞|日落|日出|月亮|星星|海|山|河|街|窗|灯)/gu;
const CONCRETE_RE = /(\d+(?:[.:：]\d+)?\s*(点|号|日|月|年|岁|个|块|元|分钟|小时|天|次|公里|米|斤)|[零一二两三四五六七八九十百]+\s*(点|号|岁|块|分钟|小时|天|次))/gu;

function count(re, text) {
  return (String(text ?? '').match(re) ?? []).length;
}

/** 情绪标签：命中次数最多的前 3 类（命中 0 次的不标）。 */
export function affectTags(text, { max = 3 } = {}) {
  const s = String(text ?? '');
  if (!s) return [];
  return AFFECT_TAGS
    .map((tag) => [tag, count(AFFECT_LEXICON[tag], s)])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || AFFECT_TAGS.indexOf(a[0]) - AFFECT_TAGS.indexOf(b[0]))
    .slice(0, max)
    .map(([tag]) => tag);
}

/** 鲜活度 0~1：感官词 + 具体数量 / 时间的密度，按长度归一（短句里两个感官词就很鲜活）。 */
export function vividness(text) {
  const s = String(text ?? '');
  if (!s.trim()) return 0;
  const sensory = count(SENSORY_RE, s);
  const concrete = count(CONCRETE_RE, s);
  const raw = (sensory + 0.6 * concrete) / Math.max(1, Math.sqrt(s.length / 12));
  return Math.round(Math.min(1, raw / 2.2) * 1000) / 1000;
}

/** 两组情绪标签的重叠（Jaccard）。任一边为空返回 0。 */
export function stateMatch(a, b) {
  const x = new Set((Array.isArray(a) ? a : []).filter(Boolean));
  const y = new Set((Array.isArray(b) ? b : []).filter(Boolean));
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter += 1;
  return inter / (x.size + y.size - inter);
}

/** 一条原迹的现象学字段（EST / 内源事件写入时用）。salience 由调用方给（它已有自己的算法）。 */
export function phenomenologyOf(text, { salience = null } = {}) {
  const out = { vividness: vividness(text), affect_tags: affectTags(text) };
  if (salience !== null && salience !== undefined && Number.isFinite(Number(salience))) out.salience_score = Number(salience);
  return out;
}

/**
 * 2026-12-06（Gemini 评审）：心境一致性的非对称阻尼。
 * 低落 / 焦虑 / 生气 / 疲惫时，把同样负向的旧事加权顶上来，就是反刍螺旋——目标 #4 要去掉的人类缺陷。
 * 所以检索只按「非负向」标签算匹配：开心、温柔、惊讶这类会让相近的旧事更容易浮上来；负向标签不加权（也不减权）。
 */
export const NEGATIVE_AFFECT_TAGS = Object.freeze(['sad', 'anxious', 'angry', 'tired']);
export function moodCongruence(stateTags, recordTags) {
  const keep = (tags) => (Array.isArray(tags) ? tags : []).filter((t) => t && !NEGATIVE_AFFECT_TAGS.includes(t));
  return stateMatch(keep(stateTags), keep(recordTags));
}

/**
 * 2026-12-06（Gemini / DeepSeek 评审：Fading Affect Bias）：情绪随时间变淡，事实不变。
 * 人记得那次吵架的经过，但三年后提起不再带着当天的火气；负向情绪的刺痛感比正向衰减得快。
 * 这里只影响「会不会自己浮上来」的显著性（联想漂移的种子池与排序），原文、检索命中、她的判断都不动：
 *   · 只有负向标签、没有正向标签的原迹才衰减；
 *   · 衰减到最多一半：factor = 1 − 0.5 × (1 − e^(−天数 / 180))，半年约 0.68，一年约 0.57，之后趋近 0.5。
 */
export const FADING_AFFECT_DAYS = 180;
const POSITIVE_AFFECT_TAGS = Object.freeze(['joy', 'tender', 'surprised']);
export function fadedSalience(record, now = Date.now()) {
  const raw = record?.phenomenology?.salience_score ?? record?.salience;
  const base = Number.isFinite(Number(raw)) ? Number(raw) : 0;
  const tags = Array.isArray(record?.phenomenology?.affect_tags) ? record.phenomenology.affect_tags : [];
  if (!tags.some((t) => NEGATIVE_AFFECT_TAGS.includes(t)) || tags.some((t) => POSITIVE_AFFECT_TAGS.includes(t))) return base;
  const at = Date.parse(record?.event_span?.start_at ?? record?.created_at ?? '');
  if (!Number.isFinite(at) || now <= at) return base;
  const days = (now - at) / 86_400_000;
  return base * (1 - 0.5 * (1 - Math.exp(-days / FADING_AFFECT_DAYS)));
}
