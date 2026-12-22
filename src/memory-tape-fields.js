/**
 * 灵魂底片字段注册表（TAPE_FIELDS · 2026-12-12）
 *
 * ── 为什么要有这张表 ────────────────────────────────────────────────────────
 * 2026-12-12 四家合议定规：高保真底片只存最难造假的原始互动纹理，
 * 且「首日绑真删」必须是审计铁闸，而不是靠自觉。
 *
 * 规则：
 *   1. 任何写入原始收件箱（memory-inbox.jsonl / inbox-archive/YYYY-MM.jsonl）、
 *      L1 原迹（payload / provenance）或撤回日志的新字段，必须先在此注册；
 *   2. 凡 containsUserText === true 或可唯一识别某条发言的字段，必须声明有效的
 *      purgeStrategy，并由 scripts/test-tape-fidelity.mjs 静态+动态核验；
 *   3. 严禁把模型厂商思维链（CoT / reasoning / thinking）写入任何底片层。
 */

export const TAPE_SCHEMA_VERSION = '1.5';
export const INBOX_ARCHIVE_DIR = 'inbox-archive';
export const RECALLED_MESSAGES_FILE = 'recalled-messages.jsonl';
export const INTERNAL_PENDING_FILE = '.internal-pending.jsonl';
/** 旧版处理中断遗留的批次，以及新版同锁排队的独立条目，均须参与真删核对。 */
export function isInternalPendingFile(name) {
  return name === INTERNAL_PENDING_FILE || /^\.internal-pending(?:\.jsonl\.\d+\.\d+\.draining|-[a-f0-9]{32}\.jsonl)$/.test(name);
}

/** 严禁写入底片的厂商思维链键名。 */
export const FORBIDDEN_COT_KEYS = Object.freeze([
  'reasoning',
  'reasoning_content',
  'thinking',
  'cot',
  'chain_of_thought',
  'internal_monologue',
  'scratchpad',
]);

/** 允许的真删/隐藏策略枚举。 */
export const TAPE_PURGE_STRATEGIES = Object.freeze([
  'content_hash_and_derived_fragments',
  'trace_hash_and_turns_hash',
  'id_barrier_and_recall_gate',
  'recall_visibility_gate',
  'non_identifying_metadata',
]);

/** 允许的底片事件类型（未标或 'message' 表示正常对话文本）。 */
export const TAPE_EVENT_KINDS = Object.freeze([
  'message',
  'poke',
  'recall',
  'media_only',
]);

/** 底片隐私域分类：与主人的私聊、角色私域、外部第三方发言、纯元数据。 */
export const TAPE_PRIVACY_DOMAINS = Object.freeze([
  'shared_with_owner',
  'private_self',
  'external_third_party',
  'metadata',
]);

/**
 * 全仓底片字段权威注册表。
 * key 格式：<layer>.<field>
 */
export const TAPE_FIELDS = Object.freeze({
  // ── 原始收件箱 & 按月归档（memory-inbox.jsonl / inbox-archive/YYYY-MM.jsonl）──
  'inbox.platformTimeSec': {
    layer: 'inbox', field: 'platformTimeSec', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: 'QQ 入站私聊上报的 Unix 整秒，随原件一同真删。缺失时省略，入箱时间仍用 at',
  },
  'inbox.at': {
    layer: 'inbox', field: 'at', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: 'ISO 毫秒级时间戳（还原连发节奏与沉默停顿）',
  },
  'inbox.platform': {
    layer: 'inbox', field: 'platform', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '来源平台（qq / pet）',
  },
  'inbox.kind': {
    layer: 'inbox', field: 'kind', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '会话类型（private）',
  },
  'inbox.sender': {
    layer: 'inbox', field: 'sender', containsUserText: false,
    privacyDomain: 'shared_with_owner', purgeStrategy: 'non_identifying_metadata',
    note: '说话人显示名',
  },
  'inbox.senderId': {
    layer: 'inbox', field: 'senderId', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '发送方 ID',
  },
  'inbox.groupId': {
    layer: 'inbox', field: 'groupId', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '历史兼容字段（私聊恒为空串）',
  },
  'inbox.groupName': {
    layer: 'inbox', field: 'groupName', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '历史兼容字段（私聊恒为空串）',
  },
  'inbox.isOwner': {
    layer: 'inbox', field: 'isOwner', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '是否主人发言',
  },
  'inbox.isSelf': {
    layer: 'inbox', field: 'isSelf', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '经她的账号发出。不能单凭这个布尔值推断作者',
  },
  'inbox.qqSend': {
    layer: 'inbox', field: 'qqSend', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '桥接看到逐条受理后，记下文字经助手正文、工具还是来源不明的旧队列发出，以及是否补发。随原件一同真删',
  },
  'inbox.conversationKey': {
    layer: 'inbox', field: 'conversationKey', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '私聊会话键',
  },
  'inbox.qqScope': {
    layer: 'inbox', field: 'qqScope', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: 'QQ 登录账号的归属摘要，只用于防止异号的同编号消息、回复和撤回串在一起',
  },
  'inbox.private': {
    layer: 'inbox', field: 'private', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '是否私聊',
  },
  'inbox.privacyDomain': {
    layer: 'inbox', field: 'privacyDomain', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '原件明确声明的隐私范围，不能单独授予共享权限',
  },
  'inbox.sensitive': {
    layer: 'inbox', field: 'sensitive', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '显式标为敏感，不参与日常记忆派生',
  },
  'inbox.shielded': {
    layer: 'inbox', field: 'shielded', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '显式屏蔽，保留受保护的原件',
  },
  'inbox.recalled': {
    layer: 'inbox', field: 'recalled', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'recall_visibility_gate',
    note: '旧来源仅标明已撤回，不推造撤回时刻',
  },
  'inbox.direct': {
    layer: 'inbox', field: 'direct', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '是否直接对话',
  },
  'inbox.quoteSelf': {
    layer: 'inbox', field: 'quoteSelf', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '是否引用了她自己的话',
  },
  'inbox.text': {
    layer: 'inbox', field: 'text', containsUserText: true,
    privacyDomain: 'shared_with_owner', purgeStrategy: 'content_hash_and_derived_fragments',
    note: '脱敏后的消息原文（按正文哈希与碎片哈希接入真删屏障）',
  },
  'inbox.original_text_hash': {
    layer: 'inbox', field: 'original_text_hash', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'content_hash_and_derived_fragments',
    note: '仅在入箱有截段时保留脱敏、整理后的整句摘要，不记录脱敏前摘要',
  },
  'inbox.messageId': {
    layer: 'inbox', field: 'messageId', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'id_barrier_and_recall_gate',
    note: 'QQ 平台原始 message_id（用于精确引用指向、撤回关联与真删屏障）',
  },
  'inbox.replyToMessageId': {
    layer: 'inbox', field: 'replyToMessageId', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'id_barrier_and_recall_gate',
    note: '被引用消息的 message_id（还原异步对话指向）',
  },
  'inbox.replyToMessageIds': {
    layer: 'inbox', field: 'replyToMessageIds', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'id_barrier_and_recall_gate',
    note: '多条或有缺口的回复，按首次出现次序保存可信格式的不同编号。访问目标仍须按账号、会话和可见性复核',
  },
  'inbox.replyIncomplete': {
    layer: 'inbox', field: 'replyIncomplete', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '存在无法确证的回复段，不得将剩余编号当成唯一对象',
  },
  'inbox.wakeReason': {
    layer: 'inbox', field: 'wakeReason', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '客观唤醒起因（仅标系统触发源，绝不含模型思考内容）',
  },
  'inbox.eventKind': {
    layer: 'inbox', field: 'eventKind', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '底片事件类型（message / poke / recall / media_only）',
  },
  'inbox.recalledMessageId': {
    layer: 'inbox', field: 'recalledMessageId', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'recall_visibility_gate',
    note: '被撤回消息的 message_id',
  },
  'inbox.recalledAt': {
    layer: 'inbox', field: 'recalledAt', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'recall_visibility_gate',
    note: '撤回事件发生时间（ISO）',
  },
  'inbox.recalledTextHash': {
    layer: 'inbox', field: 'recalledTextHash', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'recall_visibility_gate',
    note: '被撤回消息的正文 sha256 哈希（不存原文）',
  },
  'inbox.media': {
    layer: 'inbox', field: 'media', containsUserText: false,
    privacyDomain: 'shared_with_owner', purgeStrategy: 'content_hash_and_derived_fragments',
    note: '非文字媒体轻量摘要（仅 kind/faceId/summary，不含本地路径与 URL）',
  },

  // ── L1 原迹 payload 字段 ──
  'trace_payload.text': {
    layer: 'trace_payload', field: 'text', containsUserText: true,
    privacyDomain: 'shared_with_owner', purgeStrategy: 'trace_hash_and_turns_hash',
    note: '向后兼容的合并正文（供所有既有读取器使用）',
  },
  'trace_payload.conversation_key': {
    layer: 'trace_payload', field: 'conversation_key', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '所属会话键',
  },
  'trace_payload.qq_scope': {
    layer: 'trace_payload', field: 'qq_scope', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: 'QQ 登录账号的归属摘要，只用于防止异号的同编号消息、回复和撤回串在一起',
  },
  'trace_payload.private_dialogue': {
    layer: 'trace_payload', field: 'private_dialogue', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '逐句确认是私聊但作者未齐的事件。仅核句序和引用，不赋予主人共享资格',
  },
  'trace_payload.message_count': {
    layer: 'trace_payload', field: 'message_count', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '本事件包含的原始消息条数',
  },
  'trace_payload.speakers': {
    layer: 'trace_payload', field: 'speakers', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '本事件涉及的说话人列表',
  },
  'trace_payload.turns': {
    layer: 'trace_payload', field: 'turns', containsUserText: true,
    privacyDomain: 'shared_with_owner', purgeStrategy: 'trace_hash_and_turns_hash',
    note: '逐句微时间轴数组 [{at,speaker,is_self,attribution?,text,ref,text_hash?,original_text_hash?,message_id?,qq_send?,reply_to_message_id?,reply_to_message_ids?,reply_incomplete?,wake_reason?}]（进原迹哈希，且逐句接入真删与撤回门）',
  },
  ...Object.fromEntries([
    ['at', '发生时刻'], ['speaker', '说话人'], ['is_self', '自己为 true，已知对方为 false，待核为 null'],
    ['attribution', '收件角色依据 self / owner / unknown / conflict，旧迹无此项'], ['text', '逐句摘录'],
    ['ref', '事件切分前的凭据'], ['message_id', '平台消息编号'], ['reply_to_message_id', '所回复的消息编号'],
    ['reply_to_message_ids', '多个或有缺口的回复编号'], ['reply_incomplete', '回复指向不完整'],
    ['qq_send', '逐条受理的发送入口及补发状态，与作者、认领和已读分开核对'],
    ['wake_reason', '唤醒来源'], ['text_hash', '切分前的入箱正文摘要'], ['original_text_hash', '入箱前的脱敏整句摘要'],
  ].map(([field, note]) => ['trace_turn.' + field, {
    layer: 'trace_turn', field, containsUserText: field === 'text',
    privacyDomain: field === 'text' ? 'shared_with_owner' : 'metadata', purgeStrategy: 'trace_hash_and_turns_hash', note,
  }])),
  'trace_payload.text_hash': {
    layer: 'trace_payload', field: 'text_hash', containsUserText: false,
    privacyDomain: 'private_self', purgeStrategy: 'trace_hash_and_turns_hash',
    note: '内源文字截段以前的整句摘要，排队原件同步保留',
  },
  'trace_payload.kind': {
    layer: 'trace_payload', field: 'kind', containsUserText: false,
    privacyDomain: 'private_self', purgeStrategy: 'non_identifying_metadata',
    note: '内源原迹类别（reflection / belief 等）',
  },

  // ── L1 原迹 provenance 字段 ──
  'trace_provenance.source_type': {
    layer: 'trace_provenance', field: 'source_type', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '来源类型枚举',
  },
  'trace_provenance.channel': {
    layer: 'trace_provenance', field: 'channel', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '来源通道',
  },
  'trace_provenance.wake_reasons': {
    layer: 'trace_provenance', field: 'wake_reasons', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '本事件内涉及的客观唤醒起因集合（去重）',
  },
  'trace_provenance.wake_reason': {
    layer: 'trace_provenance', field: 'wake_reason', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '单条内源原迹的客观触发源',
  },
  'trace_provenance.judgment_source': {
    layer: 'trace_provenance', field: 'judgment_source', containsUserText: false,
    privacyDomain: 'private_self', purgeStrategy: 'id_barrier_and_recall_gate',
    note: '判断摘录所依赖的记忆编号、逐句编号和正文摘要。新记录另存卡片署名类别和来源校验值，不复制姓名或原文',
  },
  'trace_provenance.parent_id': {
    layer: 'trace_provenance', field: 'parent_id', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'id_barrier_and_recall_gate',
    note: '内源反思指向的源记忆 ID',
  },

  // ── 撤回标记日志（recalled-messages.jsonl，只存 ID 与哈希，严禁存原文）──
  'recall_log.recalled_message_id': {
    layer: 'recall_log', field: 'recalled_message_id', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'recall_visibility_gate',
    note: '被撤回消息的平台 message_id',
  },
  'recall_log.recalled_at': {
    layer: 'recall_log', field: 'recalled_at', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'recall_visibility_gate',
    note: '撤回时间戳（ISO）',
  },
  'recall_log.text_hash': {
    layer: 'recall_log', field: 'text_hash', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'recall_visibility_gate',
    note: '被撤回消息正文 sha256 哈希（不存原文）',
  },
  'recall_log.conversation_key': {
    layer: 'recall_log', field: 'conversation_key', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '发生撤回的私聊会话键',
  },
  'recall_log.qq_scope': {
    layer: 'recall_log', field: 'qq_scope', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: 'QQ 登录账号的归属摘要，只用于防止异号的同编号消息、回复和撤回串在一起',
  },
  'recall_log.operator_is_owner': {
    layer: 'recall_log', field: 'operator_is_owner', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '是否为主人撤回',
  },
  'recall_log.source': {
    layer: 'recall_log', field: 'source', containsUserText: false,
    privacyDomain: 'metadata', purgeStrategy: 'non_identifying_metadata',
    note: '撤回事件来源（qq_friend_recall）',
  },
});

/** 列出指定层的所有已注册字段名集合。 */
export function registeredFieldsForLayer(layer) {
  const out = new Set();
  for (const spec of Object.values(TAPE_FIELDS)) {
    if (spec.layer === layer) out.add(spec.field);
  }
  return out;
}

// 逐句、媒体、判断依据和待写事件也可能嵌套字段。只检查键名，不记录原文。
export function assertNoCoTKeys(record, context = 'tape') {
  const stack = [record];
  const seen = new Set();
  while (stack.length) {
    const item = stack.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    for (const key of Object.keys(item)) {
      if (FORBIDDEN_COT_KEYS.includes(key.toLowerCase())) throw new Error(`${context} 禁止写入厂商思维链字段：${key}`);
      if (item[key] && typeof item[key] === 'object') stack.push(item[key]);
    }
  }
}

// 收件限制只会缩小使用范围。两个拼法冲突时取严，未知值不带进底片。
// 没有声明 ≠ 声明为主人私聊。共享资格还需要单独核对会话和作者。
export function explicitInboxDomain(item) {
  const values = [item?.privacyDomain, item?.privacy_domain].filter(v => v != null && v !== '');
  if (values.some(v => !TAPE_PRIVACY_DOMAINS.includes(v) || v === 'external_third_party')) return 'external_third_party';
  if (values.includes('private_self')) return 'private_self';
  if (values.includes('metadata')) return 'metadata';
  return values[0] || '';
}

function held(item) {
  return Boolean(item.sensitive || item.shielded || item.purged || item.recalled);
}

// 只解释记忆收件。实时聊天的 isOwner 还可能指向会话，不能套用这里的作者约定。
// false 也可能是旧收件写者填的默认值。显示名、私聊和上下句都不证明角色。
export function inboxAuthor(row) {
  if (row?.isSelf === true) return row.isOwner === true ? 'conflict' : 'self';
  return row?.isOwner === true ? 'owner' : 'unknown';
}

// 旧记录不一定有 kind。至少要有一项私聊依据，群号或明确的否定优先。
export function inboxPrivate(row) {
  const key = String(row?.conversationKey ?? '').trim();
  return Boolean(row && row.kind !== 'group' && row.private !== false && !String(row.groupId ?? '').trim()
    && !key.startsWith('group:') && (row.private === true || row.kind === 'private' || key.startsWith('private:')));
}

// 只接收桥接的枚举和布尔。内容相同、时间相近也不能把旧回显补签为助手正文。
function sendFields(ref, allowLegacy = false) {
  return Boolean(ref && typeof ref === 'object' && !Array.isArray(ref)
    && Object.keys(ref).length === 2 && Object.hasOwn(ref, 'via') && Object.hasOwn(ref, 'replayed')
    && typeof ref.replayed === 'boolean'
    && (ref.via === 'assistant' || ref.via === 'tool' || (allowLegacy && ref.via === 'legacy' && ref.replayed)));
}

function validReceiptId(id) {
  return typeof id === 'string' && /^-?[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
}

export function validQqSend(row) {
  return sendFields(row?.qqSend, true) && row.platform === 'qq' && row.kind === 'private' && inboxPrivate(row)
    && row.isSelf === true && row.isOwner !== true && (!row.eventKind || row.eventKind === 'message')
    && /^private:[1-9]\d*$/.test(row.conversationKey) && validReceiptId(row.messageId);
}

// 仅在通过 rawOnlyMessage 的原始收件上调用。不要把输入里自带的 qq_send 直接转存。
export function inboxSendFields(row) {
  return validQqSend(row) && row.qqSend.via !== 'legacy'
    ? { qq_send: { via: row.qqSend.via, replayed: row.qqSend.replayed } } : {};
}

// 二次读取时区分旧件无字段与已有字段损坏。后者只保留待核状态，不能带出额外文字或退回原署名。
export function storedSendFields(row, eligible, id = row.message_id) {
  if (!Object.hasOwn(row, 'qq_send')) return {};
  const ref = row.qq_send;
  return { qq_send: eligible && validReceiptId(id) && sendFields(ref)
    ? { via: ref.via, replayed: ref.replayed } : null };
}

// Labels for a display, never a delivery receipt or a recovered signature.
// The short label has the same length as 自己当时说 so it cannot cost a turn.
export const QQ_SIDE = '本方曾发出';
export const QQ_ORIGIN = '本方发出·执笔未核';
export function reservedSideName(value) {
  if (typeof value !== 'string') return false;
  const name = value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\s]/gu, '');
  return /^(?:本方|本方曾发出|本方发出|本方发出·执笔未核|(?:后录·)?.{1,24}这边|助手正文|经工具发出|经工具补发|发送来源待核|合并多条,发送入口或补发状态不同)(?:\(补发\)|\(执笔未核\))?$/u.test(name);
}

export function sendLabel(ref) {
  if (ref === undefined) return '';
  if (!sendFields(ref)) return '发送来源待核';
  if (ref.via === 'tool') return ref.replayed ? '经工具补发（执笔未核）' : '经工具发出（执笔未核）';
  return ref.replayed ? '助手正文（补发）' : '助手正文';
}

// 一张卡可能含多条发言，不能用末条入口为整段署名。第一条主人问题不参与回答的署名。
export function cardSendLabel(row) {
  const refs = row?.messageRefs;
  if (!Array.isArray(refs) || !refs.some(r => r && Object.hasOwn(r, 'qq_send'))) return '';
  if (!['qq-owner', 'qq-self'].includes(row.source)) return '';
  if (row.mergedFrom?.length) return sendLabel(null);
  const reply = row.source === 'qq-owner';
  if (row.platform !== 'qq' || row.private !== true || !/^private:[1-9]\d*$/.test(row.conversationKey)
    || (reply ? row.isSelf || !row.botReply || !refs[0] || Object.hasOwn(refs[0], 'qq_send') : !row.isSelf || row.isOwner)) return sendLabel(null);
  const labels = new Set();
  for (const ref of (reply ? refs.slice(1) : refs)) {
    if (!ref || !/^[a-f0-9]{20}$/.test(ref.inbox_key) || !validReceiptId(ref.message_id)
      || !sendFields(ref.qq_send) || (row.qqScope ?? '') !== (ref.qq_scope ?? '')) return sendLabel(null);
    labels.add(sendLabel(ref.qq_send));
  }
  return labels.size === 1 ? [...labels][0] : '合并多条，发送入口或补发状态不同';
}

// 在复制字段、裁剪正文等有损变换前检查。只有普通消息可进入日常记忆。
export function rawOnlyMessage(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return true;
  const domain = explicitInboxDomain(item);
  if (Object.hasOwn(item, 'qqSend') && (!validQqSend(item) || item.qqSend.via === 'legacy')) return true;
  return Boolean((item.eventKind && item.eventKind !== 'message') || held(item)
    || item.recalledAt || item.recalled_at || item.recalledMessageId || item.recalled_message_id
    || (domain && domain !== 'shared_with_owner') || /^\s*\[撤回消息\]/.test(item.text ?? ''));
}

/**
 * 判定一条底片记录所属隐私域（DeepSeek ④ 外域防线）：
 *   - 凡群聊（kind === 'group'）、非私聊（private === false）或既非主人也非她本人的发言，
 *     一律归为 `external_third_party`（外域，不得默认混入她的训练/导出底片）；
 *   - 显式标记 `private_self` 的保留为 `private_self`；
 *   - 主人与她本人的私聊（含历史改昵称的旧记录，以 isOwner / isSelf 布尔为准）归为 `shared_with_owner`。
 */
export function tapePrivacyDomainOf(record) {
  if (!record || typeof record !== 'object') return 'external_third_party';
  if (!inboxPrivate(record)) return 'external_third_party';
  const domain = explicitInboxDomain(record);
  if (domain === 'private_self' || domain === 'external_third_party') return domain;
  if (domain === 'metadata' && record.eventKind !== 'recall') return 'external_third_party';
  if (record.eventKind === 'recall') return 'metadata';
  const author = inboxAuthor(record);
  if (author === 'owner' || author === 'self') return 'shared_with_owner';
  return 'external_third_party';
}

/**
 * 过滤出可纳入「主人与她共享底片」的记录，剔除第三方外域（external_third_party）与角色私域（private_self）。
 */
export function filterOwnerShareableTape(records) {
  const kept = [];
  const excluded = [];
  const excludedByDomain = {};
  for (const rec of Array.isArray(records) ? records : []) {
    const domain = tapePrivacyDomainOf(rec);
    const notice = domain === 'metadata' && !held(rec) && (!rec.text || rec.text === '[撤回消息]');
    if (notice || (domain === 'shared_with_owner' && !held(rec)
      && (rec.eventKind === 'poke' || rec.eventKind === 'media_only' || !rawOnlyMessage(rec)))) {
      kept.push(rec);
    } else {
      excluded.push(rec);
      excludedByDomain[domain] = (excludedByDomain[domain] || 0) + 1;
    }
  }
  return { kept, excluded, excludedByDomain };
}

/** 校验注册表自身完整自洽（供审计门禁调用）。 */
export function validateTapeFieldsRegistry() {
  const errors = [];
  for (const [fullKey, spec] of Object.entries(TAPE_FIELDS)) {
    if (fullKey !== `${spec.layer}.${spec.field}`) {
      errors.push(`键名不匹配：${fullKey} !== ${spec.layer}.${spec.field}`);
    }
    if (!TAPE_PURGE_STRATEGIES.includes(spec.purgeStrategy)) {
      errors.push(`${fullKey} 声明了未知的 purgeStrategy：${spec.purgeStrategy}`);
    }
    if (spec.containsUserText && spec.purgeStrategy === 'non_identifying_metadata') {
      errors.push(`${fullKey} 含用户文本，禁止声明为 non_identifying_metadata`);
    }
    if (FORBIDDEN_COT_KEYS.includes(String(spec.field).toLowerCase())) {
      errors.push(`${fullKey} 触碰禁用思维链字段`);
    }
    if (!spec.note || spec.note.length < 2) {
      errors.push(`${fullKey} 缺说明 note`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// 字段之间互斥。旧版保留其他载体的单一编号，新版多项只收网关核过格式的字符串。
export function validStoredReplies({ messageId, replyToMessageId: one, replyToMessageIds: many, replyIncomplete: gap }) {
  if (many === undefined && gap === undefined) return one === undefined || typeof one === 'string';
  if (one !== undefined || (gap !== undefined && gap !== true)) return false;
  if (many === undefined) return gap === true;
  if (!Array.isArray(many) || many.length < (gap ? 1 : 2) || new Set(many).size !== many.length) return false;
  for (const id of many) {
    if (typeof id !== 'string' || !/^-?[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) ||
        id === String(messageId)) return false;
  }
  return true;
}

// 落盘和事件切分使用同一形状。错误类型不转成编号，缺项不能推成唯一指向。
export function inboxReplyFields(item) {
  const { replyToMessageId: one, replyToMessageIds: many, replyIncomplete: gap } = item;
  if (many === undefined && gap === undefined) {
    if (one == null || one === '') return {};
    if (typeof one !== 'string' && !Number.isSafeInteger(one)) return { replyIncomplete: true };
    const id = String(one).trim();
    return id ? { replyToMessageId: id } : {};
  }
  if (!validStoredReplies(item)) return { replyIncomplete: true };
  return { ...(many && { replyToMessageIds: many.slice() }), ...(gap && { replyIncomplete: true }) };
}
