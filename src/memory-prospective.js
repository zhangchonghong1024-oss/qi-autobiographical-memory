/**
 * 前瞻记忆（2026-12-06，三家评审共识的头号缺口）——「到了那个时候，我还有一件想做的事」。
 *
 * 关系和线程可记时间和词。相信本另可在明确写下重想条件时留词，只有核过原私聊才给指路。
 * 前两类仍优先。相信本从不因为留了词就在这里复述判断或唤醒。
 *   · remind_at  到点提醒（她自己换算好的日期时间；程序不猜「下周二」是哪天）
 *   · cue        到什么话题时想起（≤3 个触发词：他的话里出现就算）
 *   · expires_at 过了这天就不再主动提醒（条目本身不动，结不结由她）
 *
 * 规则（ChatGPT：条件到了只递一条线索，由她决定是否提起）：
 *   · 每次唤醒最多递 1 条；时间到了的优先，其次是话题对上的；
 *   · 同一条：时间提醒 12 小时内不重复，话题提醒 6 小时内不重复；时间过了 7 天还没结的不再主动提（关系块里照样看得见）；
 *   · 只读：不改本子、不替她结掉；递没递过只记在进程内存里（重启就清零，宁可多提一次也不写她的目录）；
 *   · 0 次模型调用。
 */
import { createHash } from 'node:crypto';
import { meetsReminder } from './autobiography/reconsider.mjs';
import { readSection, readBeliefSequences, reminderExpired, shortWhen, PROSPECTIVE_STALE_MS } from './soul-notes.mjs';

export const PROSPECTIVE_TIME_REPEAT_MS = 12 * 3_600_000;
export const PROSPECTIVE_CUE_REPEAT_MS = 6 * 3_600_000;
/** 关键词刚触发过后的短防抖窗口（30 分钟）：避免贴脸连弹两次，但绝不压掉数小时后的正点提醒。 */
export const PROSPECTIVE_CUE_TO_TIME_GRACE_MS = 30 * 60_000;
export { PROSPECTIVE_STALE_MS };

// 冷却属于这一项的实际约定时刻。改正文不重置，改到另一个时刻不沿用旧的 12 小时。
const surfacedDefault = new Map();
const noCue = () => ({ text: '', id: '', trigger: '' });
function scopeOf(dir, entry) {
  return createHash('sha256').update(JSON.stringify([
    dir, entry.section, entry.id, entry.remind_at ? Date.parse(entry.remind_at) : null,
  ])).digest('hex');
}

function matches(word, phrase) {
  const target = word.normalize('NFKC').toLowerCase();
  const text = phrase.normalize('NFKC').toLowerCase();
  if (!target || !target.isWellFormed() || /[\r\n\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(target)) return false;
  // 英文关键词可以紧邻汉字，不能嵌进另一个英文单词。
  if (!/^[a-z0-9_]+$/.test(target)) return text.includes(target);
  return text.split(/[^a-z0-9_]+/).includes(target);
}

// 原文还在手里时只核两处相邻字符。不把预览外的字、位置或新字段带入消息、磁盘和提示。
// 键是桥接持有的同一条消息，撤回后不再读。重载得到的新对象没有这份证据。
const boundaries = new WeakMap();
export function rememberProspectiveEdges(row, whole) {
  if (!row?.isOwner || typeof whole !== 'string' || !row.plain || !row.tail ||
      whole.length <= row.plain.length || whole.length <= row.tail.length ||
      !whole.startsWith(row.plain) || !whole.endsWith(row.tail)) return;
  const at = row.plain.length, end = whole.length - row.tail.length;
  const after = whole.slice(at, at + 2).normalize('NFKC').toLowerCase();
  const before = whole.slice(Math.max(0, end - 2), end).normalize('NFKC').toLowerCase();
  boundaries.set(row, { right: !/^[a-z0-9_\p{M}]/u.test(after), left: !/[a-z0-9_]$/.test(before) });
}

const marker = /^\[(?:引用|图片|表情|动画表情|商城表情|文件|语音|视频|转发|拍一拍|媒体|音乐|链接|位置|分享|卡片|撤回消息|未知)/u;

// 只处理桥接已给的两端。切点不能当英语词界，半截文件名不能当作他说过的话。
function previewParts(raw, cutLeft, cutRight, edge) {
  let text = raw.normalize('NFKC');
  if (cutLeft) {
    // 有配对的内括号可能只是文件名的一部分。先跳过所有无左端的闭括号。
    let depth = 0, start = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '[') depth++;
      if (text[i] === ']') {
        if (depth) depth--;
        else start = i + 1;
      }
    }
    if (start) text = text.slice(start);
    else if (!edge?.left) text = text.replace(/^[a-z0-9_]+/i, '');
  }
  if (cutRight && !edge?.right) text = text.replace(/[a-z0-9_]+$/i, '');
  const out = [];
  let start = 0, depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (depth) {
      if (text[i] === '[') depth++;
      if (text[i] === ']' && --depth === 0) start = i + 1;
    } else if (text[i] === '[' && marker.test(text.slice(i))) {
      out.push(text.slice(start, i));
      depth = 1;
    }
  }
  if (!depth) out.push(text.slice(start));
  return out.filter(p => p.trim());
}

/** 每条气泡独立匹配。不要把引用展开、文件名或前后两条消息拼成他说的话。 */
export function prospectiveMessages(rows, { seen, included, now = Date.now() } = {}) {
  const ids = new Set(), parts = [];
  const list = [...rows].filter(Boolean).sort((a, b) => b.seq - a.seq);
  const recalled = new Set(list.filter(r => r.recalled && r.messageId).map(r => String(r.messageId)));
  for (const row of list) {
    if (!row?.isOwner || row.isSelf || row.history || row.recalled || row.kind === 'poke'
      || seen?.has(row.seq) || (included && !included.has(row.seq))) continue;
    // 长期离线积压不能冒充“刚才”。不读缺乏时间依据的旧行。
    const age = now - Number(row.time);
    if (!Number.isFinite(age) || age < 0 || age > 30 * 60_000) continue;
    const id = row.messageId && String(row.messageId);
    if (id && (recalled.has(id) || ids.has(id))) continue;
    if (id) ids.add(id);
    if (typeof row.plain !== 'string' || !row.plain) continue;
    const tail = typeof row.tail === 'string' ? row.tail : '';
    const split = tail ? tail !== row.plain : row.plain.length >= 199;
    const edge = boundaries.get(row);
    parts.push(...previewParts(row.plain, false, split, edge));
    if (split && tail && !row.hasMedia && !row.hasForward) parts.push(...previewParts(tail, true, false, edge));
  }
  return parts;
}

// Only inspect a complete body present in this very prompt. A reply preview,
// forward, recalled message or media filename must not stand in for his words.
export function questionMessages(rows, snapshot, owner, seen, now = Date.now()) {
  if (!owner || snapshot?.conversationKey !== 'private:' + owner || !snapshot.messages?.length) return [];
  const delivered = new Map(snapshot.messages.map(m => [m.seq, m]));
  const list = [...rows].filter(Boolean).sort((a, b) => b.seq - a.seq);
  const used = new Set(list.filter(r => r.recalled && r.messageId).map(r => String(r.messageId)));
  const parts = [];
  for (const r of list) {
    if (!Number.isSafeInteger(r.seq) || r.seq < 1 ||
        !r.isOwner || r.isSelf || r.history || r.recalled || r.kind === 'poke' || seen?.has(r.seq) ||
        String(r.userId) !== String(owner) || !r.messageId || !r.plain || r.hasForward || r.hasMedia ||
        r.media?.length || r.forwardIds?.length || r.replyIds?.length || r.quoteTargetIsSelf ||
        !Number.isSafeInteger(r.time) || now < r.time || now - r.time > 30 * 60_000) continue;
    const id = String(r.messageId), m = delivered.get(r.seq);
    if (used.has(id) || !m || m.recalled || String(m.messageId) !== id || m.truncationUnknown) continue;
    used.add(id);
    const plain = m.plain ?? m.text;
    const cut = m.plain == null ? m.textTruncated : m.plainTruncated ?? m.textTruncated;
    if (typeof plain !== 'string' || !plain.isWellFormed() || !plain.startsWith(r.plain) ||
        (m.plain == null && r.text !== r.plain) || cut || (plain.length >= 199 && cut !== false) ||
        (r.tail && !plain.endsWith(r.tail)) || /[\[\]［］]/u.test(plain)) continue;
    parts.push({ at: r.time, plain });
  }
  return parts;
}

function questionCue(characterDir, incoming, surfaced, pending, recent, now) {
  if (!incoming.length) return null;
  const book = readBeliefSequences(characterDir);
  if (!book) return null;
  const choices = [];
  for (const chain of book.sequences) {
    const entry = chain.at(-1);
    if (!entry?.question || chain.some((v, i) => i && Date.parse(v.updatedAt) < Date.parse(chain[i - 1].updatedAt))) continue;
    const key = scopeOf(characterDir, entry);
    if (pending(key) || recent(key, 'cue', PROSPECTIVE_CUE_REPEAT_MS)) continue;
    if (incoming.some(m => Number.isSafeInteger(m.at) && m.at <= now && now - m.at <= 30 * 60_000 &&
        m.at >= Date.parse(entry.updatedAt) && entry.cue.some(w => meetsReminder(w, m.plain)))) {
      choices.push({ entry, key, last: surfaced.get(key + '|cue') ?? -Infinity });
    }
  }
  if (!choices.length || !book.current()) return null;
  const { entry, key } = choices.sort((a, b) => a.last - b.last)[0];
  const status = entry.status === 'tentative' ? '暂不采信' : '先前采信';
  const text = '【你留的重想词】这次来信里碰到了字样。只是一条线索，不说明条件成立，无须追问或改口。' +
    '想看可用 soul_note，section=beliefs，action=review，id=' + entry.id +
    '（' + status + '，刚核到第 ' + entry.version + ' 版，再看时以最新为准）。';
  return { text, id: entry.id, trigger: 'cue', receipt: { kind: 'prospective', key, trigger: 'cue', question: true } };
}

/** 只选择，不登记已送达。receipt 不含本子正文、触发词和消息。 */
export function prepareProspectiveCue(characterDir, {
  now = Date.now(), message = '', messages = null, incoming = [], surfaced = surfacedDefault, pending = () => false,
} = {}) {
  if (!characterDir) return noCue();
  const open = [
    ...readSection(characterDir, 'relationship').filter((e) => e.status === 'open'),
    ...readSection(characterDir, 'threads').filter((e) => e.status === 'open' || e.status === 'paused'),
  ].filter((e) => !reminderExpired(e, now) && (e.remind_at || e.cue?.length))
    .map((entry) => ({ entry, key: scopeOf(characterDir, entry) }))
    .filter(({ key }) => !pending(key));
  const recent = (key, trigger, windowMs) => {
    const at = surfaced.get(key + '|' + trigger);
    return Number.isFinite(at) && now - at < windowMs;
  };
  const due = open.filter(({ entry, key }) => {
    const at = Date.parse(entry.remind_at);
    return at <= now
      && !recent(key, 'time', PROSPECTIVE_TIME_REPEAT_MS) && !recent(key, 'cue', PROSPECTIVE_CUE_TO_TIME_GRACE_MS);
  });
  const deadline = ({ entry }) => Math.min(entry.expires_at ? Date.parse(entry.expires_at) : Infinity,
    Date.parse(entry.remind_at) + PROSPECTIVE_STALE_MS);
  // 每次仍只一条。先给即将错过的那个机会，同期限按未提醒过、约定较早排序。
  due.sort((a, b) => deadline(a) - deadline(b)
    || Number(surfaced.has(a.key + '|time')) - Number(surfaced.has(b.key + '|time'))
    || Date.parse(a.entry.remind_at) - Date.parse(b.entry.remind_at));
  let pick = due[0], word = '';
  if (!pick) {
    const candidates = open.filter(({ key }) => !recent(key, 'cue', PROSPECTIVE_CUE_REPEAT_MS)
      && !recent(key, 'time', PROSPECTIVE_CUE_REPEAT_MS));
    for (const phrase of messages ?? [String(message ?? '')]) {
      if (!phrase) continue;
      for (const item of candidates) {
        word = (item.entry.cue ?? []).find((c) => matches(c, phrase)) ?? '';
        if (word) { pick = item; break; }
      }
      if (pick) break;
    }
  }
  if (!pick) return questionCue(characterDir, incoming, surfaced, pending, recent, now) ?? noCue();
  const trigger = word ? 'cue' : 'time';
  const why = word ? `他刚提到了「${word}」` : `到了你定的时间（${shortWhen(pick.entry.remind_at)}）`;
  const note = pick.entry;
  const label = note.status === 'paused' ? '这条仍在暂停，提醒不代表已经恢复。' : '';
  const text = `【到了想起的】${label}你之前惦记着：「${note.text}」——${why}。`
    + `提不提、怎么提由你。需要收尾可用 soul_note（${note.section}，id:${note.id}，刚看到第 ${note.version} 版）。`;
  return { text, id: pick.entry.id, trigger, receipt: { kind: 'prospective', key: pick.key, trigger } };
}

export function noteProspectiveDelivery(receipt, now = Date.now(), surfaced = surfacedDefault) {
  if (receipt?.kind !== 'prospective') return;
  const key = receipt.key + '|' + receipt.trigger;
  surfaced.delete(key);
  surfaced.set(key, now);
  if (surfaced.size > 500) surfaced.delete(surfaced.keys().next().value);
}

// 兼容直接同步递送的调用者。桥接使用上面的两步接口。
export function prospectiveCue(characterDir, opts = {}) {
  const { receipt, ...cue } = prepareProspectiveCue(characterDir, opts);
  if (receipt) noteProspectiveDelivery(receipt, opts.now, opts.surfaced);
  return cue;
}

export function prospectiveCueLine(characterDir, opts = {}) {
  return prospectiveCue(characterDir, opts).text;
}
