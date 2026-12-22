// 只为检索筛候选。不给文件增加索引或判断副本。一个冻结的原始档案快照对应一套位置表。
// 热卡、同轮副本和手传判断可能原地改变，每次都重查。可见性按本次实际读到的主权状态分隔。
import path from 'node:path';
import { sourceFits } from './autobiography/source.mjs';
import { clipText } from './safe-text.js';
import { canonicalJson, computeTextHash, computeTraceHash, judgmentReference, mapLegacyArchiveRecord, validTextHash } from './memory-trace.js';
import { originalGap } from './memory-archive-proof.js';
import { archiveSource, memoryReferenceKey, memoryReferenceReader, sourceVisibility, traceIndex } from './memory-source-cache.js';
import { DEFAULT_VISIBILITY_CONTEXT, receiptVersion, referencedBubbles, sameArchiveTurn, visibilityStateCurrent } from './memory-sovereignty.js';
import { buildPairIndex, candidatePositions } from './memory-query-index.js';

const snapshots = new WeakMap();
const MIN_ROWS = 4096;

function addPosition(map, key, pos) {
  const old = map.get(key);
  if (old === undefined) map.set(key, pos);
  else if (typeof old === 'number') map.set(key, [old, pos]);
  else old.push(pos);
}

function positionsFor(map, key) {
  const value = map.get(key);
  return typeof value === 'number' ? [value] : (value ?? []);
}

function directory(rows) {
  let book = snapshots.get(rows);
  if (book) return book;
  const ids = new Map();
  const repeated = new Set();
  const turns = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (ids.has(row.id)) repeated.add(row.id);
    addPosition(ids, row.id, i);
    if (row.createdAt && row.source && row.conversationKey && row.text) addPosition(turns, row.createdAt, i);
  }
  book = { rows, ids, turns, repeated };
  snapshots.set(rows, book);
  return book;
}

// 这里仅给检索和待写入的编号消歧。不能放宽 continuedTurn 在历史判断、离卡中的证据门槛。
// QQ 先归档问题再收到回答时，已存凭据须原样排在前面，新增各句也要核对账号、编号和内容。
function continuedCard(current, saved) {
  const old = saved.messageRefs, refs = current.messageRefs;
  if (!Array.isArray(old) || !old.length || !Array.isArray(refs) || refs.length <= old.length
    || !['qq-owner', 'qq-self'].includes(current.source) || current.isSelf !== (current.source === 'qq-self')
    || !continuedTurn({ ...current, messageRefs: [] }, { ...saved, messageRefs: [] })) return false;
  const seen = new Set();
  for (const ref of refs) {
    const msg = ref?.message_id;
    if (!msg || seen.has(msg) || !validTextHash(ref.text_hash) || (ref.qq_scope ?? '') !== (current.qqScope ?? '')) return false;
    seen.add(msg);
  }
  if (canonicalJson(refs.slice(0, old.length)) !== canonicalJson(old)) return false;
  const field = current.isSelf ? 'text' : 'botReply';
  const prefix = saved[field] ? saved[field] + '\n' : '';
  const suffix = current[field].slice(prefix.length);
  const added = refs.slice(old.length);
  const parts = added.length === 1 ? [suffix] : suffix.split('\n');
  return parts.length === added.length && added.every((ref, i) => !ref.truncated && computeTextHash(parts[i]) === ref.text_hash);
}

// 必须在可见性、关键词和按长度去重之前核号。只返回本轮不可单独引用的编号。
// 同一份档案的重复位置随快照重用。热卡能原地修改，不能缓存上次的判断。
export function ambiguousMemoryIds(hot, rows) {
  const book = rows?.length ? directory(rows) : null;
  const blocked = new Set(book?.repeated);
  const seen = new Set();
  for (const row of hot) {
    const id = String(row?.id ?? '').trim();
    if (!id) continue;
    if (seen.has(id)) blocked.add(id);
    seen.add(id);
    const pos = book?.ids.get(id);
    if (typeof pos !== 'number' || blocked.has(id)) continue;
    const saved = book.rows[pos];
    // 旧 qq-private 卡读盘归一时会省去 isOwner。只容许字段缺省，不能借此给正文补署名。
    let current = row;
    if (row.source === 'qq-private' && row.isOwner === undefined && saved.isOwner === true && !row.isSelf) {
      current = { ...row, isOwner: true };
    }
    // refreshInitialState 会给首次互动设置 firstMeet，重新指定时还会把旧标记还原成 event。
    if ((row.kind === 'firstMeet' && row.firstMet === true) || (row.kind === 'event' && saved.kind === 'firstMeet')) {
      current = { ...current, kind: saved.kind };
    }
    const gap = originalGap(current, saved);
    if (!gap) continue;
    // 较短的热卡仍能按独有尾句找回长档。只认逐字前缀，另核来源、附文和逐句依据。
    if (gap === 'content' && (continuedTurn(current, saved) || continuedCard(current, saved)
      || (typeof current.text === 'string' && current.text.trim() && typeof saved.text === 'string'
        && saved.text.length > current.text.length && saved.text.startsWith(current.text)
        && !originalGap({ ...current, text: saved.text }, saved)))) continue;
    blocked.add(id);
  }
  return blocked;
}

// 先用宽条件从严收起可能的副本。真的省略旧编号时，再核发言方、逐句来源及旧答复。
// 热卡可能补了当时没入档的答复。这时保留较全的一份，已有的不同回复不能覆盖。
function coveredByHot(hot, old) {
  if (['messageId', 'message_id', 'original_text_hash'].some(k => (hot[k] ?? '') !== (old[k] ?? ''))) return false;
  return !originalGap(hot, { ...old, id: hot.id,
    ...(!old.botReply && hot.botReply && { botReply: hot.botReply, botReplyAt: hot.botReplyAt }) });
}

function overlap(book, hot, gate, context) {
  const duplicates = new Set();
  const hiddenTwins = new Set();
  for (const item of hot) {
    if (!item?.createdAt || !item.source || !item.conversationKey || !item.text) continue;
    for (const pos of positionsFor(book.turns, item.createdAt)) {
      const row = book.rows[pos];
      if (!sameArchiveTurn(item, row)) continue;
      if (item.id !== row.id && coveredByHot(item, row)) duplicates.add(row.id);
      if (!gate.isVisible(row, context) || !gate.isVisible(item, context)) {
        hiddenTwins.add(row.id);
        hiddenTwins.add(item.id);
      }
    }
  }
  return { duplicates, hiddenTwins };
}

function population(book, { gate, context, full, journal, history, owner, isPrivate }) {
  const slot = full ? 'full' : 'kept';
  const selection = sourceVisibility(book.rows, gate, context);
  const key = full ? '' : owner;
  const prior = book[slot];
  // 仅内部的只读判断日志快照有稳定身份。自行传入的 Map 不复用旧的 keep 筛选。
  if (prior?.selection === selection && prior.key === key && (full || (journal && prior.journal === journal))) return prior;
  const mask = new Uint8Array(book.rows.length);
  let count = 0;
  for (let i = 0; i < book.rows.length; i++) {
    const row = book.rows[i];
    if (row.privacyDomain === 'private_self' && context.origin !== 'her_explicit_unseal') continue;
    if (!full) {
      const latest = history?.get(row.id)?.at(-1);
      if (latest?.keep !== true || !isPrivate(row, owner) || !sourceFits(row, latest)) continue;
    }
    if (!selection.has(i)) continue;
    mask[i] = 1;
    count++;
  }
  const view = { key, selection, mask, count, journal: full ? null : journal };
  if (full || journal) book[slot] = view;
  return view;
}

function narrow(book, terms, bodyOf, journal, reason) {
  if (!terms?.length || book.rows.length < MIN_ROWS) return null;
  if (!reason) {
    book.text ??= buildPairIndex(book.rows.length, (i) => bodyOf(book.rows[i]));
    return candidatePositions(book.text, terms);
  }
  if (!journal) return null;
  if (book.why?.journal !== journal) {
    const textAt = (i) => {
      const row = book.rows[i], latest = journal.history.get(row.id)?.at(-1);
      return latest?.why && sourceFits(row, latest) ? latest.why : '';
    };
    book.why = { journal, index: buildPairIndex(book.rows.length, textAt, { maxEntries: 2 * 1024 * 1024 }) };
  }
  return candidatePositions(book.why.index, terms);
}

/** count 是本轮可搜索的档案数，和线索是否命中无关。候选仍按文件顺序过闸、核对和打分。 */
export function archiveQuery(rows, hot, options) {
  const { gate, context, full, card, bodyOf, journal } = options;
  const book = directory(rows);
  const { duplicates, hiddenTwins } = overlap(book, hot, gate, context);
  for (const id of ambiguousMemoryIds(hot, rows)) hiddenTwins.add(id);
  const base = population(book, options);
  const skip = new Set();
  for (const id of hiddenTwins) {
    for (const pos of positionsFor(book.ids, id)) if (base.mask[pos]) skip.add(pos);
  }
  // 同号热卡常含续答，日常保留项不能重复进入。主动查找仍可命中更长的旧档正文。
  for (const current of hot) {
    if (!current?.id) continue;
    for (const pos of positionsFor(book.ids, current.id)) {
      if (!base.mask[pos]) continue;
      if (!full || !gate.isVisible(current, context)
        || (card && String(rows[pos].text ?? '').length <= String(current.text ?? '').length)) skip.add(pos);
    }
  }
  return {
    count: base.count - skip.size,
    hiddenTwins,
    select({ terms = null, directId = '', reason = false, preferHot = false, unsealedOnly = false } = {}) {
      const ordinary = unsealedOnly ? sourceVisibility(book.rows, gate, DEFAULT_VISIBILITY_CONTEXT) : null;
      const positions = directId ? positionsFor(book.ids, directId) : narrow(book, terms, bodyOf, journal, reason);
      const found = [];
      const visit = (i) => {
        if (!base.mask[i] || ordinary?.has(i) || skip.has(i)) return;
        const row = rows[i];
        if (preferHot && duplicates.has(row.id)) return;
        if (gate.isVisible(row, context)) found.push(row);
      };
      if (positions === null) {
        for (let i = 0; i < rows.length; i++) visit(i);
      } else {
        for (const pos of positions) visit(pos);
      }
      return found;
    },
  };
}

// 词典和梗概只映射命中的老档案。保留文件次序、原有域和逐句依据，交回调用方过闸。
export function legacyReferences(file, wanted) {
  const found = new Map();
  if (!file || !wanted.size) return found;
  const source = archiveSource(file);
  if (!source) return found;
  const book = directory(source.rows);
  for (const id of wanted) {
    const positions = positionsFor(book.ids, id);
    if (positions.length > 1) found.set(id, null); // 重号不能靠先后顺序选原件
    else if (positions.length) found.set(id, mapLegacyArchiveRecord(book.rows[positions[0]]));
  }
  return found;
}

// 早期收件有先封存第一句、后在热卡续写的情形。只为定位判断核对唯一原件，
// 不把续句作为旧证据输出，也不改变离卡或恢复时对完整原文的要求。
export function continuedTurn(current, first) {
  if (![current.createdAt, current.speaker, current.source, current.conversationKey, first.text]
    .every(value => typeof value === 'string' && value.trim()) || !Number.isFinite(Date.parse(current.createdAt))) return false;
  const extendsText = (longer, shorter) => typeof longer === 'string' && typeof shorter === 'string'
    && longer.startsWith(shorter + '\n') && longer.slice(shorter.length).trim().length > 0;
  const moreSpeech = current.isSelf === true && extendsText(current.text, first.text) && !current.botReply && !first.botReply;
  const moreReply = !current.isSelf && first.text === current.text && typeof current.botReply === 'string'
    && current.botReply.trim() && (!first.botReply || extendsText(current.botReply, first.botReply));
  if (!moreSpeech && !moreReply) return false;
  if (current.messageRefs?.length || first.messageRefs?.length || current.mergedFrom?.length || first.mergedFrom?.length) return false;
  return !originalGap(current, { ...first, text: current.text, botReply: current.botReply,
    ...(moreReply ? { botReplyAt: current.botReplyAt } : {}) });
}

// 深思里的摘录是归一空白、最多 30 字的片段。只按写者的规则和完整卡片核边界。
// 旧记录没绑定署名，须查看热卡和早档两处。只在一处找到了同样的话，仍不给署名。
function reflectionSource(record, ref, hot, saved) {
  const row = hot ?? saved;
  if (!row || !validTextHash(ref.content_hash)) return;
  const bound = Object.hasOwn(ref, 'card_role') || Object.hasOwn(ref, 'card_key');
  if (!bound && !(hot && saved)) return;
  if (hot && saved) {
    const gap = originalGap(hot, saved);
    if (gap && (gap !== 'content' || !continuedTurn(hot, saved))) return;
    if (['messageId', 'message_id', 'original_text_hash'].some(k => (hot[k] ?? '') !== (saved[k] ?? ''))) return;
  }
  const { card_key, card_role, ...basis } = judgmentReference(row.id, row);
  if (!card_key || card_role === 'unknown') return;
  const check = bound ? { ...basis, card_role, card_key } : basis;
  if (canonicalJson(ref) !== canonicalJson(check)) return;
  const messages = row.messageRefs ?? [];
  if (messages.some(m => !validTextHash(m.text_hash) || (m.qq_scope && m.qq_scope !== basis.qqScope))) return;
  if (messages.length && (card_role === 'owner'
    ? messages[0].text_hash !== computeTextHash(row.text)
    : !referencedBubbles(row, row.text.replace(/\r\n/g, '\n').trim().split('\n')))) return;
  const quote = clipText(row.text, 30);
  const prefix = '对「' + quote + '」';
  if (!record.payload.text.startsWith(prefix + '想了很久')) return;
  return { role: card_role, bound, end: prefix.length, shortened: quote !== row.text };
}

// 仅在已经能看的内省里给摘录加来源提示。识别失败不会从姓名、引号或“我”字猜。
// 可复用的是这轮的查表器。结果仅有切分位置和署名类别，不回传卡号、校验值或原卡全文。
export function reflectionReader(file, gate, context) {
  let lookup;
  return record => {
    if (record?.provenance?.source_type !== 'first_hand_internal' ||
        record.payload?.kind !== 'memory_judge.deep_reflection') return {};
    const uncertain = { reflection: { role: 'unknown' } };
    const ref = record.provenance.judgment_source;
    if (!file || path.basename(file) !== 'traces.jsonl' || !ref?.id ||
        record.epistemic_degraded || record.privacy_domain !== 'private_self' ||
        record.epistemic?.claim_level !== 'internal_experience' || record.provenance.channel !== record.payload.kind ||
        !gate.isVisible(record, context)) return uncertain;
    try {
      const dir = path.dirname(file);
      if (!receiptVersion(gate.state, dir)) return uncertain;
      const original = traceIndex(file).get(record.trace_id);
      if (!original || original.epistemic_degraded || !gate.isVisible(original, context) ||
          record.content_hash !== computeTraceHash(record) || memoryReferenceKey(original) !== memoryReferenceKey(record)) return uncertain;
      lookup ??= memoryReferenceReader(dir, gate, context);
      const hot = lookup(ref.id, { view: 'card' })?.legacy_raw;
      const saved = lookup(ref.id, { view: 'archive' })?.legacy_raw;
      const reflection = reflectionSource(record, ref, hot, saved);
      return reflection && visibilityStateCurrent(gate.state, dir) ? { reflection } : uncertain;
    } catch { return uncertain; }
  };
}
