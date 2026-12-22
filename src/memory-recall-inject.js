/**
 * 每轮按配额浮上来的回忆（记忆 v2.1 收尾，2026-12-05）。
 *
 * 蓝图：热视图 + 钻取细节 + 年轮轨迹按配额动态分配，而不是「每轮固定塞一张热卡」。
 * 热卡照旧每轮注入（她「记得的近况」）；这里只在热卡之外，按他刚说的那句话，补一小段真正对得上、而热卡里没有的东西：
 *   1. L1 原迹 / L2 梗概穿透到的细节（两段式钻取）——最多 2 条；
 *   2. 热卡注入块里没有、但词面对上的长尾旧事——最多 1 条；
 *   3. 她对其中某件事的看法变过（L3 年轮折叠）——最多 1 条；
 *   4. 隐约联想到（单跳漂移）——最多 1 条。
 * 按这个优先级装，装满 maxChars 就停；什么都没有就是空串（安静是合法输出）。
 * 2026-12-06 收紧：默认 0 条、过相关性门槛才给；日常态 ≤2 条 / ≈200 字，独处态才给完整配额与年轮；
 *   在问问题时不漂移；同一条在同一会话 45 分钟内不重复（见 RECALL_MODE_BUDGET）。
 *
 * 硬规则：
 *   · 专注态（工具调用 / 排错 / 代码）一律不给——不在她办事时塞回忆；
 *   · 全部按最严的 external 通道过闸：收起的、真删的、她私密的内省都不会出现；
 *   · 0 次模型调用，只读不写（检索本身是只读的；会话启动效应在调用方的内存缓存里）；
 *   · 热卡 JSON 按 mtime+size 缓存，平时每轮只是一次检索。
 */
import fs from 'node:fs';
import path from 'node:path';

import { hearsayPrefix } from './memory-conflict-buffer.js';
import { quotedEvidence, receiptLabel } from './memory-gist.js';
import { foldQuery } from './memory-query-index.js';
import { cardSourceKey } from './autobiography/source.mjs';
import { recallTextKey } from './wake-cue-receipts.js';
import { alreadyShown, cardExcerpt, cardVersion, excerptLabel, hitSourceKey, originalPart, searchMemories, traceWindow } from './memory-search.js';
import { sendLabel, QQ_SIDE } from './memory-tape-fields.js';
import { displayAttributionName as attributionName, computeTextHash, sourceVersion, uncertainSpeaker } from './memory-trace.js';
import { archiveSource, memoryReferenceKey, promptArchiveBatches, traceIndex, traceSource } from './memory-source-cache.js';
import { createVisibilityGate, loadSovereigntyForMemoryDir, promptVisibilityContext, visibilityStateCurrent } from './memory-sovereignty.js';
import { classifyWorkingSelfMode } from './memory-working-self.js';

export const RECALL_INJECT_DEFAULTS = Object.freeze({ maxChars: 420, maxRecall: 2, maxLongTail: 1, maxEvolution: 1, maxDrift: 1 });
/**
 * 2026-12-06（三家评审共识）：配额是上限不是目标；默认 0 条，过门槛才给。
 *   · 日常态：最多 2 条、约 200 字；独处态保留完整配额（2/1/1/1，420 字）；专注态 0。
 *   · 相关性门槛：候选正文里必须真的出现他这句话里的词——一个 ≥3 字的，或者两个不同的 ≥2 字的；
 *     漂移不看词面，但只在开放闲聊（这句不是在问问题）时才允许。
 *   · 不应期：同一个会话里，同一条 45 分钟内不再浮上来（防止同一个词连聊 5 轮、同一条跟着复读 5 轮）。
 */
export const RECALL_MODE_BUDGET = Object.freeze({
  interactive: Object.freeze({ maxItems: 2, maxChars: 200, clip: 120 }),
  solitary: Object.freeze({ maxItems: 5, maxChars: 420, clip: 120 }),
});
export const RECALL_REFRACTORY_MS = 45 * 60 * 1000;
/** 隐约联想（drift）的跨唤醒不应期：8 小时，避免独处 / 潜水按小时唤醒时同一条旧话反复复读。 */
export const RECALL_DRIFT_REFRACTORY_MS = 8 * 3_600_000;
const HEADER = '【脑海里闪过的】（只是一闪而过的零碎，不自然就别提；记不清就别编）';

const SELF_LABEL = '自己当时说';
const DIRECTION_HEADER = '【脑海里闪过的】（本方指你这边，未必亲笔。不自然别提，不清楚别编）';
const bodySide = hit => hit.qqBody ? QQ_SIDE : SELF_LABEL;
const attachedSide = hit => hit.replySendLabel || (hit.qqAttachment ? QQ_SIDE : SELF_LABEL);
const refractory = new Map(); // 记忆目录、读者和会话 -> Map(itemKey -> { at, ms })

/** 他这句是不是在问问题（问问题时不漂移：先把他的问题接住）。 */
export function isQuestion(text) {
  const s = String(text ?? '').trim();
  return /[?？]\s*$/.test(s) || /(吗|么|什么|怎么|为什么|哪|几|多少|是不是|有没有|能不能|要不要|帮我|告诉我)/u.test(s);
}

/**
 * 相关性门槛：候选正文里出现一个 ≥3 字的关键词；或者至少两个不同的「锚点」二字词
 * （从关键词里切出来、去掉「今天 / 时候 / 感觉」这类到处都有的词）。只撞上一个二字词不算——那更像巧合。
 */
const GENERIC_BIGRAMS = new Set(['今天', '明天', '昨天', '现在', '时候', '什么', '怎么', '一下', '这个', '那个', '感觉', '有点', '还是', '已经', '然后', '因为', '所以', '其实', '真的', '就是', '可以', '没有', '我们', '你们', '他们', '最近', '刚才', '一直', '一个', '一点', '一起', '开始', '不是', '如果']);
export function passesRelevance(keywords, text, { minAnchors = 2 } = {}) {
  const body = foldQuery(String(text ?? ''));
  const anchors = new Set();
  for (const k of new Set(Array.from(keywords, foldQuery))) {
    if (k.length >= 3 && body.includes(k)) return true;
    for (let i = 0; i + 2 <= k.length; i += 1) {
      const bg = k.slice(i, i + 2);
      if (!GENERIC_BIGRAMS.has(bg) && body.includes(bg)) anchors.add(bg);
    }
  }
  return anchors.size >= minAnchors;
}
/** 他在明确地问 / 提过去（「还记得…」「上次…」「想起…」）：一个锚点就够（DeepSeek：只在强线索或明确问过去时注入）。 */
export const PAST_CUE_RE = /(还记得|记不记得|记得吗|想起|那次|上次|以前|当时|那天|之前|记得我们)/u;

// 不保存原文前缀。不可变原迹按编号冷却，卡片连本轮可见的说话人、正文和答复一起核。
const itemKey = (...parts) => computeTextHash(JSON.stringify(parts));
const traceKey = t => itemKey('trace', t.trace_id || t.text);

const cardCache = new Map(); // file -> { key, card }

// 自动闪回不是主动检索。只有排进短提示的卡才参与下一次排序。
// 读分时只给内存缓冲区交读者和原件共同决定的键。没把握核回时不记。
// 这个键不作出处或收件回执，不传给工具，不落盘。
function promptPriming(cache, seat, now) {
  if (!seat || !cache) return null;
  const keys = new Map();
  return {
    ranking: {
      getAdjustment(row) {
        const card = cardSourceKey(row);
        if (!card) return 0;
        const id = itemKey('shown-card', seat, card);
        if (keys.has(row.id) && keys.get(row.id) !== id) {
          keys.set(row.id, null);
          return 0;
        }
        keys.set(row.id, id);
        return cache.getAdjustment({ id }, now);
      },
    },
    selected(shown) {
      return [...new Set(shown.map(id => keys.get(id)).filter(Boolean))];
    },
  };
}

// 只留经本次排版产生的摘要。未决回执被释放时，映射也可回收。
// 不捕获候选原文或整个检索现场。确认时合入最新集合，允许多份请求交错返回。
const waiting = new WeakMap();
const reservedKey = (seat, key) => itemKey('pending', seat, key);

function rememberShown({ seat, used, hitIds }, primingCache, now) {
  if (seat) {
    const seen = refractory.get(seat) ?? new Map();
    for (const u of used) seen.set(u.key, { at: now, ms: u.ms });
    refractory.set(seat, seen);
    if (refractory.size > 200) refractory.delete(refractory.keys().next().value);
  }
  if (hitIds.length) primingCache?.recordActivation({ hitIds, now });
}

// 仅供宿主在受理和入轮都核对完之后调用。拷贝、重放和伪造的标记不能重复计数。
export function noteRecallDelivery(receipt, primingCache, now = Date.now(), pin) {
  const plan = waiting.get(receipt);
  if (!plan || !Number.isFinite(now)) return false;
  waiting.delete(receipt);
  rememberShown(plan, primingCache, now);
  if (plan.selections) for (const item of plan.selections) pin?.(item);
  return true;
}

function loadCard(memoryDir) {
  const file = path.join(String(memoryDir), 'memory-card.json');
  try {
    const key = sourceVersion(file);
    // 新角色可能只有原迹，尚无热卡。读坏的热卡仍返回 null，不能视作空白。
    if (!key) { cardCache.delete(file); return { records: [] }; }
    const hit = cardCache.get(file);
    if (hit && hit.key === key) return hit.card;
    const card = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file)));
    if (sourceVersion(file) !== key) return null;
    cardCache.set(file, { key, card });
    if (cardCache.size > 4) cardCache.delete(cardCache.keys().next().value);
    return card;
  } catch {
    return null;
  }
}

// 固定本次提示可用的三种来源。只有本模块自己读的热卡，以及
// 完全相同的只读档案和读者能复用。外部传入的可变对象每次重新核对。
const promptViews = new WeakMap();
const traceSets = new WeakMap();
// Reuse only the rows of this prompt's immutable snapshot. A duplicate id
// resolves to null. The later read must rebuild both scope and visibility.
function dialogueRow(dir, context, key, account, id) {
  const file = path.join(dir, 'traces.jsonl');
  if (!/^tr_ev_[a-f0-9]{16}$/.test(id)) return;
  const row = traceSets.get(context)?.get(id);
  if (!row || row.epistemic_degraded || row.provenance?.source_type !== 'first_hand_dialogue' ||
      row.provenance.channel !== key || row.payload?.conversation_key !== key ||
      (row.payload.qq_scope !== undefined && row.payload.qq_scope !== account) ||
      row.epistemic?.claim_level !== 'observed_utterance' || row.privacy_domain !== 'shared_with_owner' ||
      row.payload.private_dialogue !== undefined || !row.content_hash || !Array.isArray(row.evidence_refs) ||
      !row.evidence_refs.length || row.evidence_refs.length > 64 || traceIndex(file).get(id) !== row) return;
  return row;
}

export function flashedDialogue({ memoryDir: dir, key, account, originalAccount, sovereigntyState }, id, expected) {
  if (!account || account !== originalAccount || !key || !expected) return;
  const card = loadCard(dir);
  if (!card) return;
  const context = promptView(dir, card, key, account, originalAccount, true);
  const row = context && dialogueRow(dir, context, key, account, id);
  if (row && memoryReferenceKey(row) === expected && createVisibilityGate(sovereigntyState).isVisible(row, context) &&
      visibilityStateCurrent(sovereigntyState, dir)) return row;
}
function promptView(dir, card, ownerPrivateKey, account, originalAccount, reusable) {
  const archive = archiveSource(path.join(dir, 'memory-card-full.jsonl'));
  const traces = traceSource(path.join(dir, 'traces.jsonl'));
  if (archive?.incomplete || traces?.incomplete || !Array.isArray(card?.records)) return null;
  const prior = reusable && promptViews.get(card);
  if (prior && prior.archive === archive && prior.traces === traces && prior.ownerPrivateKey === ownerPrivateKey &&
      prior.account === account && prior.originalAccount === originalAccount) return prior.context;
  const context = promptVisibilityContext([card.records, ...promptArchiveBatches(archive), traces?.rows ?? []],
    { ownerPrivateKey, account, originalAccount });
  if (traces) traceSets.set(context, traceIndex(path.join(dir, 'traces.jsonl')));
  if (reusable) promptViews.set(card, { archive, traces, ownerPrivateKey, account, originalAccount, context });
  return context;
}

const MEDIA_PLACEHOLDER_RE = /\[(?:表情|图片|动画表情|商城表情|转发消息|拍一拍|语音|视频|文件)(?:[^\]\n]{0,30})?\]/gu;
const SPEAKER_PREFIX_RE = /^([^\s：:，。！？]{1,12})[：:]\s*(.*)$/u;

/** 剥离 [表情344] / [图片] 等纯占位符，保留干净的自然语言。 */
export function stripMediaPlaceholders(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(MEDIA_PLACEHOLDER_RE, ' ').replace(/[ \t]+/g, ' ').trim())
    .filter((line) => {
      if (!line) return false;
      const m = SPEAKER_PREFIX_RE.exec(line);
      return m ? m[2].trim().length > 0 : true;
    })
    .join('\n');
}

/** 去掉说话人标签和标点空白后，看有没有足够的实质文字（拦掉纯 [表情344] 候选）。 */
function meaningfulLength(text) {
  return stripMediaPlaceholders(text)
    .split('\n')
    .map((line) => {
      const m = SPEAKER_PREFIX_RE.exec(line);
      return m ? m[2] : line;
    })
    .join('')
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .length;
}

// 标注发言角色，遇到转述保留原文和引号。不能把正文里的换行当成另一人开口。
function quoteMessage(text, label, excerpt = null) {
  const flat = stripMediaPlaceholders(text).split('\n').filter(Boolean).join(' / ');
  if (!flat) return '';
  // 正文中的闭引号、换行和分隔符不能结束一条发言，再伪装出另一条。
  const quoted = excerpt || /[「」\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(flat) ? quotedEvidence(flat)
    : /(^| \/ )[^\s：:，。！？]{1,12}[：:]/u.test(flat) ? '「' + flat + '」' : flat;
  return label + '：' + (excerpt?.before ? '…' : '') + quoted + (excerpt?.after ? '…' : '');
}

export function formatRecallBody(text, { who = '', speakers = null, turnLayout, fromReceipts, receiptTies, qqDialogue, source_type: source, epistemic_degraded: degraded, selfLabel = '你说' } = {}) {
  // 热卡的角色来自消息元数据。正文里的「我：」可能只是对方正在引用的一段文字。
  if (source === 'external_hearsay') return quoteMessage(text, '原文');
  if (who) return quoteMessage(text, who === '她自己' ? selfLabel : who === '主人' ? '他说' : who);
  if (degraded || (source !== undefined && source !== 'first_hand_dialogue')) {
    return quoteMessage(text, '说话人未核实');
  }
  if (Array.isArray(turnLayout)) {
    if (!turnLayout.length) return quoteMessage(text, '说话人未核实');
    const parts = [];
    let offset = 0;
    for (const turn of turnLayout) {
      if (offset + turn.prefix >= text.length) break;
      const name = text.slice(offset, offset + turn.prefix - 1);
      const label = uncertainSpeaker(turn, name) || (turn.self ? sendLabel(turn.qq_send) || (qqDialogue || fromReceipts ? QQ_SIDE : selfLabel) : name === '他' ? '他说'
        : (name === '对方' && turn.attribution === 'owner' ? '对方说' : attributionName(name) || '对方说'));
      const line = quoteMessage(text.slice(offset + turn.prefix, offset + turn.length), label);
      if (line) parts.push(line);
      offset += turn.length + 1;
    }
    return parts.length ? receiptLabel({ fromReceipts, receiptTies }) + parts.join(' / ') : '';
  }
  // 旧对话的名单不提供逐句边界，换行后的“我：”也可能仍是上一人的引文。
  if (!speakers?.length) return quoteMessage(text, '说话人未标明');
  const alias = speakers.length === 1 && attributionName(speakers[0]);
  const label = alias && alias !== '某人' ? '旧档署名「' + alias + '」，逐句待核' : '说话人未核实';
  return quoteMessage(text, label);
}

/**
 * 按句自然截断（2026-12-12）：
 *   · 不超限原样返回；
 *   · 超限时优先在句末标点（。！？；）或对话分隔符（ / ）处自然收尾，不硬砍成半句「…」；
 *   · 找不到整句再在逗号处收尾加「…」，最后兜底按字数切。
 */
export function clipBySentence(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  const limit = Math.max(8, Number(max) || 0);
  if (s.length <= limit) return s;
  const minSentence = Math.floor(limit * 0.45);
  const head = s.slice(0, limit);
  let cut = -1;
  for (let i = head.length - 1; i >= minSentence; i -= 1) {
    if ('。！？!?；;'.includes(head[i])) { cut = i + 1; break; }
  }
  if (cut > 0) return head.slice(0, cut).trim();
  const sepAt = head.lastIndexOf(' / ');
  if (sepAt >= Math.floor(limit * 0.4)) return head.slice(0, sepAt).trim();
  const minComma = Math.floor(limit * 0.55);
  for (let i = Math.min(head.length - 1, limit - 2); i >= minComma; i -= 1) {
    if ('，、,：:'.includes(head[i])) { cut = i; break; }
  }
  if (cut > 0) return `${head.slice(0, cut).trim()}…`;
  return `${s.slice(0, Math.max(0, limit - 1)).replace(/[\uD800-\uDBFF]$/, '').trim()}…`;
}

function clip(text, max) {
  return clipBySentence(text, max);
}

/**
 * 从他说的一整句话里抽关键词（检索对整句不友好：虚词拆出来的二元组会把命中门槛抬高）。
 * 规则：按标点和常见虚词 / 代词 / 语气词切开，留 ≥2 字的片段；最多 6 段。
 */
export function keywordQuery(text) {
  return keywordList(text).join(' ');
}

// 只有整句明确在问一处带引号的旧话，才把容易被当成虚词的字也保留。
// 不从“我/你说过”猜署名，不把转述、多处引文、代码或一般聊天切成查原话。
const CLOSING = new Map([['“', '”'], ['「', '」'], ['『', '』'], ['‘', '’'], ['"', '"']]);
function quotedQuestion(text) {
  const m = /^(?:你)?(?:还记得|记不记得) *(?:(?:那|这)句(?:话)?)? *([“「『‘"])([\u4e00-\u9fa5，、。！？]{4,36})([”」』’"]) *(?:这句(?:话)?)?(?:吗|么)?[？?。]?$/u.exec(text);
  return m && CLOSING.get(m[1]) === m[3] && meaningfulLength(m[2]) >= 4 ? m[2] : '';
}

// 整封信先判任务。仅有一处明确的短回忆问句时可选中间那一句。
// 普通长信保留开头的整句，连续用逗号时至多读到一个分句边界。
// 不把远处的字拼成同一个检索词，也不把转述里的问题当作当前指令。
function recallPassage(text) {
  if (text.length <= 200) return text;
  let first = '', found = '', start = 0;
  const ends = /[。！？!?；;\r\n\u2028\u2029]+|$/gu;
  const quoted = /[“”‘’「」『』"《》]|(?:^|[\r\n])[ \t\u3000]*[>＞]/u;
  for (const m of text.matchAll(ends)) {
    const end = m.index + m[0].length;
    if (end <= start) continue;
    const line = text.slice(start, end).trim();
    start = end;
    if (end <= 200) first = text.slice(0, end).trim();
    if (!/(?:还记得|记不记得|记得吗)/u.test(line) ||
        !/[？?]|[吗么][。！!；;]*$|记不记得/u.test(line)) continue;
    if (found || line.length > 200 || !/^(?:你)?(?:还记得|记不记得)/u.test(line) ||
        line.match(/还记得|记不记得/gu)?.length !== 1 || quoted.test(text)) return '';
    found = line;
  }
  if (found || first) return found || first;
  const last = Math.max(text.lastIndexOf('，', 199), text.lastIndexOf(',', 199));
  if (last < 1 || (text[last] === ',' && /\d/u.test(text[last - 1]) && /\d/u.test(text[last + 1]))) return '';
  const clause = text.slice(0, last).trim();
  return quoted.test(clause) ? '' : clause;
}
function keywordList(text) {
  // 先去掉「还记得 / 想起 / 突然」这类回忆提示短语，否则单字切分会留下「起海边」这样的残片
  const s = String(text ?? '').slice(0, 200).replace(/(还记得|记不记得|记得吗|想起来|想起|突然|好像|其实|是不是|有没有)/gu, ' ');
  // 句首转折词和句尾「到了」会与实词拼成跨词二元组，反而把两个已命中的线索压到阈值下。
  const parts = s.replace(/(^|[\s，。！？、,.!?])(?:但是|不过|可是|但)(?=[\u4e00-\u9fa5]{2})/gu, '$1')
    .replace(/到了(?=$|[\s，。！？、,.!?])/gu, ' ')
    .split(/[\s，。！？、；：“”‘’（）《》【】,.!?;:'"()[\]~…—·]+|[的了吗呢吧啊呀嘛么哦噢喔哈啦哟我你他她它们这那哪是在有和与跟就都也还又很太挺真把被给让对不没别要会能可想说看记得知道觉得好一个些点下去吃]+/u)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  return [...new Set(parts)].slice(0, 6);
}

// 区分正文和署名。引用、旧档缺失或损坏的边界都不能拼出两个发言之间的词。
function traceContent(t) {
  if (!t.turnLayout?.length) return [stripMediaPlaceholders(t.text)];
  let offset = 0;
  return t.turnLayout.map(turn => {
    const body = t.text.slice(offset + turn.prefix, offset + turn.length);
    offset += turn.length + 1;
    return stripMediaPlaceholders(body);
  });
}

// 只去掉这一次展示中已经逐句列出的整栏。同一行里带了一段引文，不能当作其他人也说过。
function shownTurns(t) {
  if (t?.fromReceipts || !t?.turnLayout?.length || t.source_type !== 'first_hand_dialogue' || t.epistemic_degraded) return [];
  let offset = 0;
  return t.turnLayout.map(turn => {
    const text = t.text.slice(offset, offset + turn.length);
    offset += turn.length + 1;
    return formatRecallBody(text, { source_type: t.source_type, turnLayout: [turn], qqDialogue: t.qqDialogue, selfLabel: SELF_LABEL });
  }).filter(Boolean);
}

/**
 * @param {{memoryDir:string, query:string, hotText?:string, now?:number, primingCache?:object, card?:object,
 *          hasToolCall?:boolean, options?:object, delivery?:{key:string, pending:Function}}} input
 * @returns {{text:string, items:number, mode:string, parts:Record<string,number>, receipt?:object}}
 */
// 取量词或明确动作之后的整段。只认这次确实出现的字，不能从一个
// 较长的名字里自行裁出词尾。引文、转述和复合问题留给主动查证。
function detailInClause(text, named = false) {
  if (text.length > 42 || /(?:别|不要)(?:再)?(?:想|提|说)/u.test(text)) return '';
  const s = text.replace(/[。！？?!，,]*$/u, '').replace(/[吗呢呀吧啊]$/u, '');
  if (!/^[\u4e00-\u9fff]+$/u.test(s)) return '';
  const measure = /[这那一][把个片只根张棵份盆双架对枚件条封块台间本顶座杯面串匹瓶盏朵场首次扇支幅副颗缕盅卷辆栋]/u;
  const article = measure.exec(s), boundary = /[的了](?=[^的了]*$)/u.exec(s);
  // 量词可能就在名字里面。“的 / 了”和量词之间有别的字时，不能扔掉中段。
  if (article && boundary && article.index !== boundary.index + 1) return '';
  const m = article || boundary ||
    /拿起|翻出|翻到|提到|怀念|捡到|见到|想起/u.exec(s);
  if (!m) return '';
  const word = s.slice(m.index + m[0].length);
  if (word.length < 3 || word.length > 8 || /[这那你我他她它吗的了呢吧啊呀]|什么|怎么|时候|原来|刚才|一下/u.test(word)) return '';
  // 强约束只给直接回忆问句，以及明确指示的短语。普通谈话里的
  // 数量、人物关系或开放问题仍要看整句，量词不能独自决定查什么。
  if (named && !/^(?:你)?(?:还记得|记不记得)/u.test(s) &&
      !(m.index === 0 && /^[这那]/u.test(m[0]))) return '';
  return word;
}

export function buildRecallInjection(input = {}) {
  const out = collectPrompt(input);
  if (out.reason !== 'below_threshold' || out.mode !== 'interactive' || !input.ownerPrivateKey ||
      input.ownerPrivateKey !== input.sessionKey) return out;
  const detail = detailInClause(recallPassage(String(input.query ?? '').trim()));
  if (!detail || String(input.hotText ?? '').includes(detail)) return out;
  const second = collectPrompt(input, detail);
  return second.text ? second : out;
}

function collectPrompt({ memoryDir, query = '', hotText = '', now = Date.now(), primingCache = null, card = null, hasToolCall = false, sessionKey = '', ownerPrivateKey = '', account, originalAccount, mode: modeHint = 'auto', allowDrift = true, options = {}, delivery = null }, detail = '') {
  const cfg = { ...RECALL_INJECT_DEFAULTS, ...(options ?? {}) };
  const empty = (mode = '', reason = '') => ({ text: '', items: 0, mode, parts: {}, ...(reason ? { reason } : {}) });
  const full = String(query ?? '').trim();
  if (!memoryDir || full.length < 2 || full.length > 40_000 || !full.isWellFormed()) return empty();
  // 这里会查到与主人共享的原迹，未核对会话时不能借跨会话检索带去别人的私聊。
  if (ownerPrivateKey && sessionKey !== ownerPrivateKey) return empty('', 'outside_owner_session');
  // 专注态按原句判（报错 / 路径 / 代码这些信号在原句里），检索用抽出来的关键词
  const rawMode = classifyWorkingSelfMode(full, { hasToolCall }).mode;
  if (rawMode === 'focused') return empty('focused');
  const raw = recallPassage(full);
  if (raw.length < 2) return empty('', 'no_clear_passage');
  const phrase = detail || (ownerPrivateKey && sessionKey === ownerPrivateKey && full.length === raw.length
    ? quotedQuestion(raw) : '');
  const keywords = phrase ? [phrase] : keywordList(raw);
  const q = keywords.join(' ');
  if (q.length < 2) return empty();
  // 在读热卡之前就固定本轮的权限，交付前再验。无效结果不应占用下一次回忆的冷却期。
  const sovereigntyState = loadSovereigntyForMemoryDir(memoryDir);
  if (sovereigntyState.warnings.length) return empty('', 'visibility_unverified');
  const activeCard = card ?? loadCard(memoryDir);
  let context;
  try { context = promptView(memoryDir, activeCard, ownerPrivateKey, account, originalAccount, card == null); }
  catch { return empty('', 'source_unverified'); }
  if (!context) return empty('', 'source_unverified');
  const seat = sessionKey && itemKey(path.resolve(String(memoryDir)), account, originalAccount, ownerPrivateKey, sessionKey);
  // 这次补查不使用先前展示带来的加权，也不因选中自己而加分。
  const priming = !phrase && ownerPrivateKey ? promptPriming(primingCache, seat, now) : null;
  const result = searchMemories({
    query: q, sovereigntyState, hotText, wholePhrase: Boolean(phrase),
    card: activeCard,
    memoryDir,
    // 明确谈到往事才扩展到她亲自保留的私聊档案，仍共用原来的长尾名额、相关性门槛和冷却。
    sources: ownerPrivateKey && sessionKey === ownerPrivateKey && PAST_CUE_RE.test(raw) ? ['card', 'kept'] : ['card'],
    ownerPrivateKey,
    limit: 6,
    now,
    hasToolCall,
    includeJudgments: true,
    visibilityContext: context,
    // 引号里的“打开那扇窗”不等于这一轮要执行的指令。保留明确指定的模式。
    mode: phrase && modeHint === 'auto' ? rawMode : modeHint,
    // 查引号时不让未展示的相似候选升温，也不靠刚提过的内容挤走原句。
    ...(priming ? { primingCache: priming.ranking } : {}),
  });
  const mode = result?.workingSelf?.mode ?? '';
  if (!result || result.error || mode === 'focused') return empty(mode);
  if (detail && (result.hits?.length !== 1 || mode !== 'interactive')) return empty(mode);
  const budget = RECALL_MODE_BUDGET[mode] ?? RECALL_MODE_BUDGET.interactive;
  const maxChars = Math.min(cfg.maxChars, budget.maxChars);
  const clipN = (n) => Math.min(n, budget.clip);
  const minAnchors = PAST_CUE_RE.test(raw) ? 1 : 2;
  // “记事簿”里的“记”也会被当作虚词。明示“那件……”时不能只凭剩下的半个名字。
  const named = !phrase && mode === 'interactive' && ownerPrivateKey && sessionKey === ownerPrivateKey
    ? detailInClause(raw, true) : '';
  const relevant = text => phrase ? text.includes(phrase)
    : (!named || text.includes(named)) && passesRelevance(keywords, text, { minAnchors });
  const sessionSeen = seat ? (refractory.get(seat) ?? new Map()) : null;
  if (sessionSeen) {
    for (const [k, rec] of sessionSeen) {
      const at = typeof rec === 'number' ? rec : rec?.at;
      const ms = typeof rec === 'number' ? RECALL_REFRACTORY_MS : (rec?.ms ?? RECALL_REFRACTORY_MS);
      if (!Number.isFinite(at) || now - at > ms) sessionSeen.delete(k);
    }
  }
  const literals = keywords.filter(k => k.length >= 3).map(foldQuery);
  const exact = text => literals.some(k => foldQuery(text).includes(k));
  const retained = (original, shown) => relevant(shown) && (!exact(original) || exact(shown));
  const canShowReply = hit => mode === 'solitary' || (hit.ownerReply && ownerPrivateKey && ownerPrivateKey === sessionKey);
  const hitKey = hit => itemKey('hit', hit.id, hit.who, cardVersion(hit, 'text'), canShowReply(hit) ? cardVersion(hit, 'reply') : '',
    ...(canShowReply(hit) && hit.replySendLabel ? [hit.replySendLabel] : []));
  const cooling = key => Boolean(sessionSeen?.has(key) || delivery?.pending(reservedKey(seat, key)));
  // 只在最终还看得见的正文或附文上验词。署名、送达说明、节选标记
  // 都不能凑足相关性。二次裁剪继承第一次的省略信息。
  const fitField = (text, initial, label, space, capacity) => {
    for (let n = Math.min(space, capacity); n >= 4;) {
      const view = cardExcerpt(text, q, n);
      const part = !initial ? view.excerpt : !view.excerpt ? initial : {
        before: initial.before || view.excerpt.before, after: initial.after || view.excerpt.after,
        more: initial.more || view.excerpt.more,
      };
      const body = stripMediaPlaceholders(originalPart(view.text, part));
      const line = body && quoteMessage(body, label, part);
      if (!line || (part && !meaningfulLength(body))) return null;
      const rendered = excerptLabel(part) + line;
      if (rendered.length <= space) return { rendered, body, part };
      n = Math.min(n, text.length) - (rendered.length - space);
    }
    return null;
  };
  // 先按当前的可见版本找同词处。冷却和在途只管这次能否再给正文，
  // 不能证明另有出处。也不能靠旧的冷却键推断一张卡现在仍可看。
  const compare = PAST_CUE_RE.test(raw) && literals.length > 0;
  const peers = [];
  function notice(c, body, answer) {
    if (!c.words?.length) return '';
    // 第二次裁剪之后只认确实留下的那一栏。不拿署名或「另有附文」凑词。
    const words = c.words.filter(w => (c.questionMatch && foldQuery(body).includes(w)) ||
      (c.replyMatch && answer && foldQuery(answer).includes(w)));
    return sameWordLabel(c.hit, words, peers);
  }
  function sameWordLabel(hit, words, cards) {
    const others = cards.filter(p => p.hit !== hit && p.words.some(w => words.includes(w)));
    if (!others.length) return '';
    // 搜索层会在 YYYY-MM-DD 后附上章节现名。同一天内不排先后。
    const day = d => /^\d{4}-\d\d-\d\d(?=·「|$)/u.exec(d)?.[0] || '';
    const when = day(hit.date);
    const later = when && others.some(p => day(p.hit.date) > when);
    return later ? '【另有较晚的同词卡】' : '【另有同词卡】';
  }
  const renderCard = (c, limit) => {
    const { hit, prefix, answer, replyMatch, questionMatch } = c;
    const room = limit - prefix.length;
    const label = hit.who === '她自己' ? bodySide(hit) : hit.who === '主人' ? '他说' : hit.who || '说话人未核实';
    const separator = hit.replyOrderUnknown ? ' ｜ ' : hit.replySequenceOnly ? ' ｜ 【仅知先后】' : ' → ';
    // Give a short question its actual width. Trimming it by a single
    // unit would cost more than that in quotes and omission marks.
    const reserve = Math.min(c.body.length + (hit.textExcerpt ? excerptLabel(hit.textExcerpt).length + 2 : 0),
      label.length + (questionMatch ? 32 : 24));
    const a = answer && fitField(answer, hit.replyExcerpt, attachedSide(hit),
      room - separator.length - reserve, 48);
    if (replyMatch && (!a || !retained(answer, a.body))) return null;
    const suffix = a ? separator + a.rendered : answer ? '【另有附文】' : '';
    const b = fitField(hit.text, hit.textExcerpt, label, room - suffix.length, c.preferred);
    if (!b || (!replyMatch && !(questionMatch && retained(stripMediaPlaceholders(hit.text), b.body)))) return null;
    const lead = (prefix + b.rendered).replace(/^- {2}/, '- ');
    const line = { text: lead + suffix, notice: notice(c, b.body, a?.body), complete: !a?.part && !b.part, accountSide: hit.qqBody || (a && hit.qqAttachment) };
    // 先按原来的 48 留位置，等全页排好才考虑读完。只用本轮已经取到、
    // 获准且确实在显示的同一栏。上层已裁过就保留原标记，不借别的卡补字。
    if (a?.part && !hit.replyExcerpt && hit.ownerReply && sessionKey && sessionKey === ownerPrivateKey &&
        answer.length <= 120 && answer.includes(a.body)) {
      // 仍按引文编码。多出的文字即使带署名、引号或换行也不能另起一位说话人。
      line.filled = lead + separator + quoteMessage(answer, attachedSide(hit), {});
      line.fullNotice = notice(c, b.body, answer);
    }
    return line;
  };
  const unmarkedTurn = row => (row?.qqDialogue || row?.fromReceipts) &&
    row.turnLayout?.some(t => t.self && !Object.hasOwn(t, 'qq_send'));
  const renderCandidate = (c, limit) => {
    if (c.hit) return renderCard(c, limit);
    let { prefix, body, suffix } = c;
    let room = Math.max(12, limit - prefix.length - suffix.length);
    const full = body.replace(/\s+/g, ' ').trim();
    const line = text => (prefix + text + suffix).replace(/^- {2}/, '- ');
    if (full.length <= room) return { text: line(full), complete: true, accountSide: unmarkedTurn(c.trace) };
    if (!prefix.includes('【节选】')) {
      prefix += '【节选】';
      room -= 4;
    }
    const row = c.trace;
    if (!row) return { text: line(clip(full, room)) };
    // 220 字的检索片段还要装进本轮剩余篇幅。按署名和换行的实际开销再裁，不从格式化的句首硬截。
    for (let size = Math.min(row.text.length, room); size >= 4;) {
      const fragment = traceWindow(row, q, undefined, size);
      const shown = formatRecallBody(fragment.text, { ...fragment, selfLabel: SELF_LABEL }).replace(/\s+/g, ' ').trim();
      if (!shown) break;
      if (shown.length <= room) {
        if (c.part === 'drift' || (relevant(traceContent(fragment).join('\n')) &&
            (!traceContent(row).some(exact) || traceContent(fragment).some(exact)))) return { text: line(shown), accountSide: unmarkedTurn(fragment) };
        break;
      }
      size -= shown.length - room;
    }
    return null;
  };

  const candidates = [];
  // 1. L1 / L2 穿透到的细节
  const recallTraces = [
    ...(result.recall?.gists ?? []).flatMap((g) => g.traces.map((t) => ({ ...t, gist: g.summary }))),
    ...(result.recall?.traces ?? []),
  ];
  const seen = new Set();
  for (const t of recallTraces) {
    if (detail || cfg.maxRecall <= 0) break;
    if (phrase && !t?.turnLayout?.length) continue;
    if (!t?.text || seen.has(t.trace_id) || meaningfulLength(t.text) < 4 || alreadyShown(hotText, t.text) || !relevant(traceContent(t).join('\n')) || cooling(traceKey(t))) continue;
    seen.add(t.trace_id);
    const label = hearsayPrefix(t);
    const prefix = `- ${t.date ? `${t.date} ` : ''}${label}${t.excerpt ? '【节选】' : ''}`;
    const body = formatRecallBody(t.text, { ...t, selfLabel: SELF_LABEL });
    if (!body) continue;
    candidates.push({ part: 'recall', trace: t, key: traceKey(t), ms: RECALL_REFRACTORY_MS, prefix, body, suffix: '', preferred: clipN(120) });
  }
  // 2. 热卡注入块里没有的长尾旧事
  for (const hit of result.hits ?? []) {
    if (cfg.maxLongTail <= 0) break;
    if (!hit?.text) continue;
    const blocked = cooling(hitKey(hit));
    if (blocked && !compare) continue;
    // 只有已核对的主人私聊才扩展日常回复。问句没命中但回答命中时，仍要把说话人带上。
    const privateReply = Boolean(hit.ownerReply && ownerPrivateKey && ownerPrivateKey === sessionKey);
    const answer = privateReply || mode === 'solitary' ? stripMediaPlaceholders(hit.reply) : '';
    const question = stripMediaPlaceholders(hit.text);
    const replyFits = privateReply && meaningfulLength(answer) >= 4 && relevant(answer);
    const questionFits = meaningfulLength(question) >= 4 && relevant(question);
    if (compare && (questionFits || replyFits)) {
      const words = literals.filter(w => (questionFits && foldQuery(question).includes(w)) ||
        (replyFits && foldQuery(answer).includes(w)));
      if (words.length) peers.push({ hit, words });
    }
    if (blocked) continue;
    const replyShown = hit.replyExcerpt ? hit.replyAlreadyShown : alreadyShown(hotText, answer, hit.replySendLabel);
    const replyMatch = replyFits && !replyShown;
    const questionShown = hit.textExcerpt ? hit.textAlreadyShown : alreadyShown(hotText, hit.text, hit.selfSendLabel);
    const questionMatch = questionFits && !questionShown;
    if (!questionMatch && !replyMatch) continue;
    const reply = mode === 'solitary' || replyMatch || (privateReply && !replyShown) ? answer : '';
    const prefix = `- ${hit.date ? `${hit.date} ` : ''}`;
    const body = formatRecallBody(hit.text, { who: hit.who, selfLabel: bodySide(hit) });
    if (!body) continue;
    candidates.push({ part: 'longTail', hit, key: hitKey(hit), ms: RECALL_REFRACTORY_MS, prefix, body,
      answer: reply, replyMatch, questionMatch, suffix: '', preferred: clipN(120) });
  }
  // 3. 看法变过（L3 年轮）——只在独处态给：日常对话里突然提「我对这件事的看法变过」最像背资料
  const evolved = (result.hits ?? []).find((h) => Array.isArray(h.history) && h.history.length > 1 && h.evolution && meaningfulLength(h.text) >= 4 && relevant(h.text) && !cooling(hitKey(h)));
  if (!phrase && evolved && cfg.maxEvolution > 0 && mode === 'solitary') {
    const topic = cardExcerpt(stripMediaPlaceholders(evolved.text), q, 24);
    if (topic.text && relevant(topic.text)) {
      const mark = excerptLabel(evolved.textExcerpt?.more ? evolved.textExcerpt : topic.excerpt || evolved.textExcerpt);
      const prefix = '- ' + mark + quotedEvidence(topic.text) + '你的看法变过：';
      candidates.push({ part: 'evolution', key: hitKey(evolved), ms: RECALL_REFRACTORY_MS, prefix, body: evolved.evolution, suffix: '', preferred: 80 });
    }
  }
  // 4. 隐约联想到——只在开放闲聊（不是在问问题）且允许漂移时；跨唤醒冷却拉长至 8 小时
  if (!phrase && !named && allowDrift !== false && !isQuestion(full) && !(full.length > 200 && /[?？]/u.test(full))) {
    for (const d of (result.drift ?? []).slice(0, cfg.maxDrift)) {
      if (!d?.text || meaningfulLength(d.text) < 4 || alreadyShown(hotText, d.text) || cooling(traceKey(d))) continue;
      const body = formatRecallBody(d.text, { ...d, selfLabel: SELF_LABEL });
      if (!body) continue;
      candidates.push({ part: 'drift', trace: d, key: traceKey(d), ms: RECALL_DRIFT_REFRACTORY_MS,
        prefix: '- （隐约联想到）' + hearsayPrefix(d) + (d.excerpt ? '【节选】' : ''), body, suffix: '', preferred: clipN(120) });
    }
  }
  if (!candidates.length) return empty(mode, 'below_threshold');

  // 明确在问往事时，让整词先于只重合一两个字的联想。
  // 整词相同仍保留原迹优先，普通聊天不改变原有次序。
  if (compare) {
    for (const c of candidates) {
      const fields = c.part === 'recall' ? traceContent(c.trace) : !c.hit ? [] : [
        c.questionMatch ? stripMediaPlaceholders(c.hit.text) : '', c.replyMatch ? c.answer : '',
      ];
      c.words = literals.filter(w => fields.some(s => foldQuery(s).includes(w)));
    }
    // 照旧给可排版的同词卡预留原来的宽度，避免改变下一条能否入选。
    // 被抑制的正文不预留位置。重合字样最终须用实际显示的栏位再核。
    const cards = candidates.filter(c => c.hit);
    for (const c of cards) {
      c.reserved = sameWordLabel(c.hit, c.words, cards);
      c.prefix += c.reserved;
    }
    candidates.sort((a, b) => Number(!!b.words.length) - Number(!!a.words.length));
  }

  const lines = [detail ? '【脑海里闪过的】（只对上了一处字眼，可能是另一件事，别据此猜答案）' : phrase ? '【脑海里闪过的】（只对上引号里的字，谁说的、是否认同、后来有没有改口还要核对）' : HEADER];
  const endings = [];
  const shownCards = [];
  const choices = [];
  const canPin = delivery && seat && account && account === originalAccount && ownerPrivateKey === sessionKey;
  const notes = [];
  const parts = {};
  const used = [];
  const displayed = new Set();
  for (const c of candidates) {
    if (c.part === 'recall' && (parts.recall ?? 0) >= cfg.maxRecall) continue;
    if (c.hit && (parts.longTail ?? 0) >= cfg.maxLongTail) continue;
    if (c.hit && !c.answer && !c.hit.textExcerpt && displayed.has(c.body)) {
      used.push({ key: c.key, ms: c.ms });
      continue;
    }
    if (lines.length - 1 >= budget.maxItems) continue;
    const currentLen = lines.join('\n').length;
    const remaining = maxChars - currentLen - 1;
    if (remaining < Math.max(20, c.prefix.length + c.suffix.length + 12)) continue;
    const preferredLimit = c.hit ? remaining : Math.min(remaining, c.prefix.length + c.preferred + c.suffix.length);
    const rendered = renderCandidate(c, preferredLimit);
    if (!rendered) continue;
    const { text: line, complete } = rendered;
    if (currentLen + 1 + line.length > maxChars) continue;
    if (rendered.filled) endings.push({ at: lines.length, text: rendered.filled, rendered });
    if (c.reserved || rendered.notice || rendered.fullNotice) {
      notes.push({ at: lines.length, pos: c.prefix.length, reserved: c.reserved, rendered });
    }
    // Only a structural flag can change a label or a header. A quotation
    // in the body cannot supply a delivery mark or change the budget.
    if (lines[0] === HEADER && rendered.accountSide) {
      lines[0] = DIRECTION_HEADER;
    }
    lines.push(line);
    if (c.hit) {
      shownCards.push(c.hit.id);
      if (canPin && /^mem_[A-Za-z0-9_.:-]{1,116}$/.test(c.hit.id)) {
        const version = hitSourceKey(c.hit);
        if (version) choices.push({ line: lines.length - 1, id: c.hit.id, version });
      }
    } else if (canPin && c.trace) {
      const row = dialogueRow(memoryDir, context, ownerPrivateKey, account, c.trace.trace_id);
      if (row) choices.push({ line: lines.length - 1, id: row.trace_id, version: memoryReferenceKey(row) });
    }
    if (complete && c.trace) for (const body of shownTurns(c.trace)) displayed.add(body);
    used.push({ key: c.key, ms: c.ms });
    parts[c.part] = (parts[c.part] ?? 0) + 1;
  }
  if (lines.length === 1) return empty(mode, 'over_budget');
  // Never sacrifice another source, or spend one of its slots or cooldowns.
  let spare = maxChars - lines.join('\n').length;
  for (const { at, text, rendered } of endings) {
    const delta = text.length - lines[at].length;
    if (delta > spare) continue;
    lines[at] = text;
    spare -= delta;
    rendered.notice = rendered.fullNotice;
  }
  // 先排正文和尾句。必要时从固定说明借位置，不裁引文，不挤掉另一条。
  // 默认最多一张长尾卡。调用方另增名额，空间不足时不保证张张有标记。
  for (const { at, pos, reserved, rendered } of notes) {
    const label = rendered.notice;
    if (label === reserved) continue;
    const cost = label.length - reserved.length;
    if (cost > spare) {
      const short = phrase ? '【脑海里闪过的】（只核字，话主和改口待查）'
        : lines[0] === DIRECTION_HEADER ? '【脑海里闪过的】（本方未必亲笔。存疑别编）'
        : '【脑海里闪过的】（零碎。不自然别提，存疑别编）';
      if (lines[0].length - short.length + spare < cost) continue;
      spare += lines[0].length - short.length;
      lines[0] = short;
    }
    lines[at] = lines[at].slice(0, pos - reserved.length) + label + lines[at].slice(pos);
    spare -= cost;
  }
  if (!visibilityStateCurrent(sovereigntyState, memoryDir)) return empty(mode, 'visibility_changed');
  const out = { text: lines.join('\n'), items: lines.length - 1, mode, parts };
  const plan = { seat, used, hitIds: priming?.selected(shownCards) ?? [] };
  // 单独的调用方直接拿到这份结果。桥接只有在实际投递后才确认。
  if (!delivery) rememberShown(plan, primingCache, now);
  else {
    out.receipt = Object.freeze({ kind: 'recall', key: delivery.key,
      reserved: Object.freeze(used.map(u => reservedKey(seat, u.key))) });
    if (choices.length && choices.length <= 5 && shownCards.length <= 1 && lines.every(line => !/[\r\n]/.test(line))) {
      const block = recallTextKey(out.text);
      plan.selections = choices.map(choice => Object.freeze({ ...choice, block }));
    }
    waiting.set(out.receipt, plan);
  }
  return out;
}
