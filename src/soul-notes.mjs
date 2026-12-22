/**
 * 她的本子（soul notes）—— 2026-11-19，SOUL.md Phase 3。
 *
 * ── 为什么是「一个本子三个分区」，而不是三套系统 ─────────────────────────────
 * 关系开环（约定/没完成的事）、项目线程（她手上在做的事）、相信（她自己想明白的事）
 * 本质上是同一种东西：**她的认知里正在维持的东西**。分成三套工具/三个页面，
 * 她要学三遍、提示词要塞三块、设置页要开三页——成本都落在她身上。
 * 所以只给一个工具 `soul_note` 和一个本子，三个分区共用「写上 → 更新 → 结掉」的生命周期。
 *
 * ── 谁能写 ───────────────────────────────────────────────────────────────────
 * **只有她**（mcp-host 的 soul_note 工具）。主人可以在设置页「她的世界」看只读视图，
 * 但不能替她改——关系和相信是她自己的判断，不是管理员的配置。
 *
 * ── 注入策略（为什么不是全都每轮塞）────────────────────────────────────────
 *   · 关系开环：每轮唤醒都注入（≤8 条）——答应过的事不能因为没提起就忘了。
 *   · 项目线程 / 相信：只在**她自己的时间**（idleWindow / proactiveCheck）注入——
 *     正常对话里塞一堆"你手上的项目"会稀释眼前这句话。
 *
 * 存储（append-only JSONL，最后一条同 id 生效；同时写一份 .md 人类视图）：
 *   <角色>/soul/relationship.jsonl / relationship.md
 *   <角色>/soul/threads.jsonl      / threads.md
 *   <角色>/soul/beliefs.jsonl      / beliefs.md
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { commonCues, reminderWord } from './autobiography/reconsider.mjs';
import { instant } from './autobiography/ledger.mjs';
import { bookmarkTrail } from './autobiography/bookmarks.mjs';
import path from 'node:path';
import { appendMemoryLine, computeTextHash, readVersionedFile, sourceVersion } from './memory-trace.js';
import { createVisibilityGate, loadSovereigntyForMemoryDir, sovereigntyVersion,
  visibilityFingerprint, visibilityStateCurrent } from './memory-sovereignty.js';

// 两类条目共用 relationship.jsonl。把恢复包与正常读取都需要的格式留在冷恢复也能读取的本子里。
export const DUAL_RECORD_TYPE = 'dual_perspective_event';

// 确认只属于当时那一对说法。另一份暂不可读或恢复时已剥离，共同标题和确认说明也不单独出场。
export function partialRelationship(event, her, his) {
  return {
    schema_version: event.schema_version, record_type: DUAL_RECORD_TYPE, rel_event_id: event.rel_event_id,
    version: event.version, updated_at: event.updated_at, alignment_status: 'partial', topic: '共同经历',
    her_account: her, his_account: his, ...(event.history_only && { history_only: true }),
  };
}

export const SOUL_SECTIONS = Object.freeze(['relationship', 'threads', 'beliefs']);

const SECTION_LIMITS = Object.freeze({
  relationship: { text: 200, why: 120, next: 120, due: 40, openMax: 30 },
  threads: { text: 120, why: 120, next: 160, due: 40, openMax: 20 },
  beliefs: { text: 160, why: 160, next: 0, due: 0, openMax: 30 },
});

const SECTION_STATUS = Object.freeze({
  relationship: Object.freeze(['open', 'done', 'dropped']),
  threads: Object.freeze(['open', 'paused', 'done']),
  beliefs: Object.freeze(['active', 'retired', 'tentative']),
});

const SECTION_LABEL = Object.freeze({
  relationship: '关系',
  threads: '线程',
  beliefs: '相信',
});

/** 路径：<角色>/soul/<section>.jsonl + .md 视图。 */
export function soulNotesPaths(characterDir) {
  const base = path.join(String(characterDir ?? ''), 'soul');
  const out = { dir: base };
  for (const section of SOUL_SECTIONS) {
    out[section] = path.join(base, `${section}.jsonl`);
    out[`${section}View`] = path.join(base, `${section}.md`);
  }
  return out;
}

function hash(value, len = 12) {
  return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, len);
}

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function iso(now) {
  return new Date(now).toISOString();
}

// 旧记录按各自编号的追加顺序编号。新记录另外校验上一版摘要，不能因时钟回拨重排。
// 部分读取不能冒充“只有这些”或让已经收尾的判断重新生效。
const REMOVED = 'note_gap';
const TEXT_FIELDS = ['text', 'why', 'next', 'due', 'reconsider_if', 'change_reason', 'cue'];
const parts = (entry, name) => (Array.isArray(entry[name]) ? entry[name] : [entry[name]]).filter(Boolean);

// 内省用原编号、版次和字段摘要指向写入时的材料。看见同一关键词不构成依赖。
export function noteReference(entry) {
  return {
    id: entry.id, version: entry.version,
    field_hashes: [...new Set(TEXT_FIELDS.flatMap(k => parts(entry, k)).map(computeTextHash).filter(Boolean))],
  };
}

function noteAccess(characterDir) {
  const dir = path.join(characterDir, 'memory');
  const revision = () => sovereigntyVersion(dir);
  const stamp = revision();
  const state = loadSovereigntyForMemoryDir(dir);
  if (state.warnings.length || stamp.includes('unreadable')) throw Error('本子可见范围无法核对');
  const gate = createVisibilityGate(state);
  const context = { channel: 'internal', origin: 'system' };
  const visible = (entry, original = entry) => gate.isVisible({ ...original, noteSource: noteReference(entry) }, context);
  return { visible, stamp: [stamp, visibilityFingerprint(state)],
    fresh: () => stamp === revision() && visibilityStateCurrent(state, dir) };
}

// 原列中的一版被恢复屏障拦下，只占原位置。旧读者也按非现行处理。
// original_hash 是下一版已用的链接。空位自己的摘要另外计算，绝不能拿它重签后续正文。
function gapRecord(section, link, fragment) {
  const data = {
    record_type: REMOVED, section, id: link.id, version: link.version,
    text: '此版未完整恢复', status: section === 'beliefs' ? 'retired' : 'done',
    previous_hash: link.previous, original_hash: link.hash, original_versioned: link.sealed,
    ...(fragment && { fragment }),
  };
  return { ...data, note_hash: noteDigest(data) };
}

function checkNotes(condition) {
  if (!condition) throw Error('本子有无法核对的行');
}

// Only a visible, explicitly selected cue may become a question. A raw cue
// array in an old row does not authorize surfacing it. Carry the choice
// through annotations only if its complete meaning and version chain survive.
function confirmsQuestion(entry, row, prior) {
  if (!entry.cue?.length || !entry.cue.every(reminderWord) || !entry.reconsider_if ||
      entry.why_origin || entry.reconsider_if_origin || entry.status === 'retired' ||
      entry.reconsider_if.length > 160 || !validIso(row.updatedAt) || !validIso(row.createdAt) ||
      Date.parse(row.updatedAt) < Date.parse(row.createdAt) ||
      JSON.stringify(entry.cue) !== JSON.stringify(row.cue)) return false;
  if (row.cue_supplied === true && row.reconsider_if_supplied === true) return true;
  return Boolean(prior?.question && sameQuestion(prior, entry));
}

function sameQuestion(prior, entry) {
  return ['text', 'why', 'status', 'reconsider_if'].every(k => entry[k] === prior[k]) &&
    JSON.stringify(prior.cue) === JSON.stringify(entry.cue);
}

// 日常读取和恢复共用同一个版本核对过程。先验完整原行，再按当下的权限遮掉不可看的版次。
function parseNotes(raw, section, { visible = () => true, visit, editions } = {}) {
  const items = new Map();
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let pos = 0; pos < lines.length; pos++) {
    if (!lines[pos].trim()) continue;
    const row = JSON.parse(lines[pos]);
    if (section === 'relationship' && row?.record_type === DUAL_RECORD_TYPE) {
      checkNotes(!row.id && !row.note_hash && !row.previous_hash);
      continue;
    }
    checkNotes(row && typeof row.text === 'string' && typeof row.id === 'string' &&
      (row.section === undefined || row.section === section));
    const id = row.id;
    checkNotes(/^[A-Za-z0-9_.:-]{1,120}$/.test(id));
    let item = items.get(id);
    if (!item) { item = { versions: [], last: null, sealed: false }; items.set(id, item); }
    const version = item.versions.length + 1;
    const prior = item.versions.at(-1);
    const gap = row.record_type === REMOVED;
    const { note_hash, ...data } = row;
    const digest = noteDigest(data);
    const numbered = row.version !== undefined || note_hash !== undefined || row.previous_hash !== undefined;
    if (numbered) checkNotes(version === row.version && note_hash === digest && row.previous_hash === item.last);
    const sealed = gap ? row.original_versioned : numbered;
    const hash = gap ? row.original_hash : digest;
    const link = { id, version, previous: item.last, hash, sealed };
    checkNotes(typeof sealed === 'boolean' && (!item.sealed || sealed));
    if (gap) {
      checkNotes(/^sha256:[0-9a-f]{64}$/.test(hash) &&
        JSON.stringify(row) === JSON.stringify(gapRecord(section, link, row.fragment)));
    }
    const original = gap ? row.fragment : row;
    let entry = null;
    if (original) {
      entry = normalizeEntry(section, original);
      checkNotes(entry && entry.id === id && typeof original.text === 'string');
      if (gap) entry.incomplete = true;
      // 早期版本即使有整行校验，也未区分“又填了一遍”和“系统照抄”。
      // 只比较当前可见的相邻版本。上一版有缺口时，不用被遮住的正文替她判断。
      if (version > 1 && section === 'beliefs') {
        const uncertain = (field, origin) => entry[field] && !entry[origin] &&
          !(numbered && !gap && row[field + '_supplied'] === true) &&
          (!prior || prior.incomplete || (entry[field] === prior[field] &&
            (entry.text !== prior.text || entry.status !== prior.status || prior[origin])));
        if (uncertain('why', 'why_origin')) entry.why_origin = 'legacy';
        if (uncertain('reconsider_if', 'reconsider_if_origin')) entry.reconsider_if_origin = 'legacy';
      } else if (!sealed && entry.why && version > 1 && (!prior || prior.incomplete ||
          (entry.why === prior.why && (entry.text !== prior.text || prior.why_origin === 'legacy')))) {
        entry.why_origin = 'legacy';
      }
      entry.version = version;
      if (section === 'beliefs' && numbered && !gap && confirmsQuestion(entry, row, prior)) entry.question = true;
    }
    if (editions && entry && !gap && (validIso(row.updatedAt) ||
        (!Object.hasOwn(row, 'updatedAt') && version === 1 && validIso(row.createdAt)))) {
      editions.set(entry, { pos, hash, sealed, createdAt: row.createdAt, marks: numbered ? row.reading_marks_v1 : undefined });
    }
    if (visit) visit({ pos, entry, link });
    item.versions.push(entry && visible(entry, original) ? entry : null);
    item.last = hash;
    item.sealed = sealed;
  }
  const current = [...items.values()].map(x => x.versions.at(-1)).filter(e => e && !e.incomplete);
  return { items, current, lines };
}

function readBook(characterDir, section, strictDates = false, marks = false) {
  const file = soulNotesPaths(characterDir)[section];
  try {
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    checkNotes(!info || info.isFile());
    const stamp = sourceVersion(file, { digest: true });
    const raw = stamp ? new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(file, stamp)) : '';
    const access = noteAccess(characterDir);
    const editions = marks ? new WeakMap() : null;
    const { items, current } = parseNotes(raw, section, strictDates ? {
      editions,
      visible: (e, row) => access.visible(e, row) && (validIso(row.updatedAt)
        ? (!validIso(row.createdAt) || Date.parse(row.createdAt) <= Date.parse(row.updatedAt))
        : (!Object.hasOwn(row, 'updatedAt') && e.version === 1 && validIso(row.createdAt))),
    } : { visible: access.visible, editions });
    checkNotes(sourceVersion(file, { digest: true }) === stamp && access.fresh());
    return { ok: true, file, stamp, items, current, access, editions };
  } catch {
    return { ok: false, error: '无法核对本子或当前可见范围。先保留原文件并检查，不把早版当现行，也不继续追加。' };
  }
}

/** 切换前验证原件。恢复流程不能仅凭清单一致就接受损坏的本子。 */
export function verifyNoteHistory(text, section) {
  checkNotes(SOUL_SECTIONS.includes(section));
  parseNotes(text, section);
}

// 只供带真删屏障的恢复过程。只剥离精确命中的字段，不拿某个词的出现推断同意删除整本。
export function filterNoteVersions(text, section, blocked) {
  checkNotes(SOUL_SECTIONS.includes(section));
  const changed = new Map();
  let removed = 0, pruned = 0;
  const { lines } = parseNotes(text, section, { visit({ pos, entry, link }) {
    if (blocked({ id: link.id })) {
      changed.set(pos, null);
      removed++;
      return;
    }
    if (!entry) return;
    const lost = TEXT_FIELDS.filter(k => parts(entry, k).some(value => blocked({ text: value })));
    if (!lost.length) return;
    let fragment;
    if (lost.includes('text')) {
      removed++;
    } else {
      // 只剩一部分的版本可按原号回看。自动使用和继续编辑都不能假设它仍然完整。
      fragment = { ...entry };
      for (const k of [...lost, 'version', 'incomplete', 'question']) delete fragment[k];
      if (lost.includes('why')) delete fragment.why_origin;
      if (lost.includes('reconsider_if')) delete fragment.reconsider_if_origin;
      pruned++;
    }
    changed.set(pos, JSON.stringify(gapRecord(section, link, fragment)));
  } });
  if (!changed.size) return { text, removed, pruned, unparsable: 0 };
  const body = lines.map((line, i) => changed.has(i) ? changed.get(i) : line)
    .filter(line => line !== null).join(text.includes('\r\n') ? '\r\n' : '\n');
  parseNotes(body, section);
  return { text: body, removed, pruned, unparsable: 0 };
}

function noteDigest(value) {
  return 'sha256:' + crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// 写权限在原宿主。先把原件写稳、逐字节回查，再单独更新派生的 Markdown 视图。
function saveEntry(characterDir, book, entry, now, supplied) {
  const { id, section } = entry;
  const item = book.items.get(id);
  const version = (item?.versions.length ?? 0) + 1;
  // 仅记此版是否显式填写，不复制理由。下一版不能继承这个标志。
  const data = { ...entry, ...supplied, version, previous_hash: item?.last ?? null };
  // 旧读者不懂待核状态。磁盘上按非现行保存，避免换回旧工具时被当作已确认。
  if (section === 'beliefs' && data.status === 'tentative') {
    data.status = 'retired';
    data.pending_review = true;
  }
  const record = { ...data, note_hash: noteDigest(data) };
  try {
    fs.mkdirSync(path.dirname(book.file), { recursive: true });
    if (!book.access.visible({ ...entry, version })) {
      return { ok: false, error: '条目与现有收起、撤回或删除记录冲突，未写入。' };
    }
    if (!book.access.fresh() || book.stamp !== sourceVersion(book.file, { digest: true })) {
      return { ok: false, error: '本子刚刚有改动，请先核对最新一版。' };
    }
    appendMemoryLine(book.file, record, { flush: !process.permission });
  } catch {
    return { ok: false, uncertain: true, error: '追加结果无法确认。请先查本子和磁盘再决定是否补写，避免留下两条。' };
  }
  const saved = readBook(characterDir, section);
  if (!saved.ok || !saved.items.get(id)?.versions.at(-1) || saved.items.get(id).last !== record.note_hash) {
    return { ok: false, uncertain: true, error: '原行已写入，完整回读未确认。先检查文件，不要重写。' };
  }
  let viewPending = false;
  try { writeSectionView(characterDir, section, saved.current, now); }
  catch { viewPending = true; }
  return { ok: true, entry: saved.items.get(id).versions.at(-1), counts: sectionCounts(saved.current, section),
    ...(viewPending && { viewPending }), ...(process.permission && { syncPending: true }) };
}

function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomBytes(12).toString('hex') + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, text, 'utf8'); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}

function normalizeEntry(section, raw) {
  // 2026-12-05（记忆 v2.1 Step 5）：relationship.jsonl 里还会有「双视角关系事件」（memory-relationship.js 写），
  // 它们不是承诺 / 开环，本子的读取、注入、计数一律不认它们。
  if (raw?.record_type === DUAL_RECORD_TYPE) return null;
  const statuses = SECTION_STATUS[section];
  const id = String(raw?.id ?? '').trim();
  const text = cleanText(raw?.text);
  if (!id || id !== raw.id || !text || !text.isWellFormed() || !/^[A-Za-z0-9_.:-]{1,120}$/.test(id)) return null;
  for (const key of ['why', 'next', 'due', 'change_reason', 'reconsider_if']) {
    if (raw[key] != null && (typeof raw[key] !== 'string' || !raw[key].isWellFormed())) return null;
  }
  if (raw.status !== undefined && !statuses.includes(raw.status)) return null;
  if (raw.pending_review !== undefined && (section !== 'beliefs' || raw.status !== 'retired' || raw.pending_review !== true)) return null;
  return {
    id,
    section,
    text,
    why: cleanText(raw.why),
    next: cleanText(raw.next),
    due: cleanText(raw.due),
    ...(raw.why && ['carried', 'legacy'].includes(raw.why_origin) && { why_origin: raw.why_origin }),
    ...(cleanText(raw.change_reason) && { change_reason: cleanText(raw.change_reason) }),
    ...(section === 'beliefs' && cleanText(raw.reconsider_if) && { reconsider_if: cleanText(raw.reconsider_if) }),
    ...(section === 'beliefs' && raw.reconsider_if && raw.reconsider_if_origin === 'legacy' && { reconsider_if_origin: 'legacy' }),
    status: raw.pending_review ? 'tentative' : raw.status ?? statuses[0],
    createdAt: validIso(raw.createdAt) ? raw.createdAt : '',
    updatedAt: validIso(raw.updatedAt) ? raw.updatedAt : validIso(raw.createdAt) ? raw.createdAt : '',
    closedAt: validIso(raw.closedAt) ? raw.closedAt : '',
    // 2026-12-06 前瞻记忆：到点提醒 / 到什么话题时想起 / 过了哪天就不再主动提醒（都可选；老行没有）
    ...(validIso(raw?.remind_at) ? { remind_at: raw.remind_at } : {}),
    ...(validIso(raw?.expires_at) ? { expires_at: raw.expires_at } : {}),
    ...(cleanCues(raw?.cue).length ? { cue: cleanCues(raw.cue) } : {}),
  };
}

function validIso(value) {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
}

/** 触发词：最多 3 个，每个 2~12 字；字符串可以用逗号 / 顿号 / 空格分隔。
 * 2026-12-06（DeepSeek 复核）：「今天」「什么」这类高频词会让每句话都触发，直接不收（cueRejected 告诉她哪些没收）。 */
export const GENERIC_CUES = Object.freeze(new Set(commonCues));
function partitionCues(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,，、;；\s]+/u);
  const unique = new Set(list.map(c => String(c ?? '').trim()).filter(Boolean));
  const accepted = [], rejected = [];
  for (const word of unique) {
    if (word.length < 2 || word.length > 12 || GENERIC_CUES.has(word)) rejected.push(word);
    else accepted.push(word);
  }
  return { accepted, rejected };
}

export function cueRejected(value) {
  const { accepted, rejected } = partitionCues(value);
  return rejected.concat(accepted.slice(3));
}

// 兼容旧版读取。新写入在截取之前核对数量，不改变已经入档的字段和摘要。
export function cleanCues(value) {
  return partitionCues(value).accepted.slice(0, 3);
}

/**
 * 「什么时候」的解析：只认明确格式（YYYY-MM-DD / YYYY-MM-DD HH:mm / ISO），按本机时区。
 * 「下周二」这种说法由她自己换算成日期（她的提示里有现在的时间）；程序不替她猜。解析不了返回 null。
 */
export function parseWhen(text, { expiry = false } = {}) {
  const s = String(text ?? '').trim();
  const date = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(s);
  const m = date ?? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (!m) return null;
  const [year, month, day] = m.slice(1, 4).map(Number);
  const wholeDay = m[4] === undefined;
  const hour = wholeDay ? (expiry ? 0 : 9) : Number(m[4]);
  const minute = Number(m[5] ?? 0), second = Number(m[6] ?? 0);
  const ms = Number((m[7] ?? '').padEnd(3, '0').slice(0, 3));
  // Date.parse 会把 2 月 30 日等归到下个月。先在输入所指的日历里检查，再换算时差。
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()
    || hour > 23 || minute > 59 || second > 59) return null;
  if (m[8]) {
    const parsed = Date.parse(s);
    return Number.isFinite(parsed) ? iso(parsed) : null;
  }
  const d = new Date(year, month - 1, day, hour, minute, second, ms);
  if (d.getDate() !== day || d.getHours() !== hour || d.getMinutes() !== minute) return null;
  // 只写截止日期表示当天仍有效。用本机下一日零点，不能加固定的 24 小时。
  if (wholeDay && expiry) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

export const PROSPECTIVE_STALE_MS = 7 * 86_400_000;

// 同一项的显式截止和七天时限一起管时间、话题及整理线索。未定时的条目没有七天时限。
// 到了明确截止就停，七天整仍是最后的有效瞬间。两者都不改变本子状态。
export function reminderExpired(entry, now = Date.now()) {
  return (Boolean(entry?.expires_at) && !(Date.parse(entry.expires_at) > now))
    || (Boolean(entry?.remind_at) && now - Date.parse(entry.remind_at) > PROSPECTIVE_STALE_MS);
}

// 只查一个原词。用同一编号追到今天，不用相同措辞把两份独立判断合并。
// 末版残缺时整条不选。中间有缺口时，不越过缺口串起一次看似连续的改变。
export function matchBeliefs(characterDir, topic) {
  if (typeof topic !== 'string' || !topic.trim()) return null;
  const book = readBook(characterDir, 'beliefs');
  if (!book.ok) return null;
  const matches = [];
  const fields = ['text', 'why', 'change_reason', 'reconsider_if'];
  for (const { versions } of book.items.values()) {
    const current = versions.at(-1);
    const found = [];
    for (let i = versions.length - 1; i >= 0 && found.length < 2; i--) {
      const entry = versions[i];
      if (!entry || entry.incomplete) break;
      const field = fields.find(k => entry[k]?.includes(topic));
      if (field) found.push({ entry, field });
      if (found.length && found[0].entry !== current) break;
    }
    if (!found.length) continue;
    const latest = found[0].entry === current;
    matches.push({ current, field: latest ? found[0].field : null, earlier: latest ? found[1] : found[0] });
  }
  return { matches: matches.reverse(),
    current: () => book.access.fresh() && sourceVersion(book.file, { digest: true }) === book.stamp };
}

// 取证需要独立的记入时刻。旧行若只有初次创建时间，不拿它替后续改口定年。
// 每次重建同号的一条线，任何版本受限或残缺都不跳过缺口拼成完整经历。
export function readBeliefSequences(characterDir, bookmark) {
  const book = readBook(characterDir, 'beliefs', true, bookmark !== undefined);
  if (!book.ok) return null;
  const sequences = [];
  for (const { versions } of book.items.values()) {
    if (versions.every(e => e && !e.incomplete)) sequences.push(versions);
  }
  // A selection is local to this exact readable book. Resolve only the page
  // itself. No marks, linked pages or historical identifiers go to recall.
  let selected;
  if (bookmark !== undefined) {
    selected = bookmarkIndex(book, Date.now()).locate(bookmark);
    if (!selected || !sequences.some(chain => chain.includes(selected))) return null;
  }
  return { sequences, ...(selected && { selected }), current: () => book.access.fresh() &&
    sourceVersion(book.file, { digest: true }) === book.stamp };
}

/** 读一个分区，只取可核的完整末版。 */
export function readSection(characterDir, section) {
  if (!SOUL_SECTIONS.includes(section)) return [];
  return readBook(characterDir, section).current ?? [];
}

/** 读全部三个分区。 */
export function readSoulNotes(characterDir) {
  return inspectSoulNotes(characterDir).notes;
}

function defaultStatus(section) {
  return SECTION_STATUS[section]?.[0] ?? 'open';
}

function isClosedStatus(status) {
  return status === 'done' || status === 'dropped' || status === 'retired';
}

// Bookmarks are not dependencies. They say "read these editions together".
// Do not copy any other page, its id, a local ticket or a hidden count into
// the new note. Ordinary projections, traces and prompts never see this map.
function bookmarkIndex(book, now) {
  const until = iso(now);
  const scope = noteDigest(['review-book-v1', path.resolve(book.file), book.stamp, book.access.stamp]);
  const token = id => 'bm1.' + noteDigest([scope, id]).slice(7);
  const pages = new Map(), records = [], keys = new Map(), tickets = new Map(), choices = [];
  const positions = new Map();
  for (const item of book.items.values()) {
    const whole = [], entries = item.versions;
    let previous = null;
    for (const entry of entries) {
      if (!entry || entry.incomplete) break;
      const meta = book.editions.get(entry);
      if (!meta) break;
      let at;
      try {
        const time = instant(entry.updatedAt);
        if (meta.createdAt !== undefined && instant(meta.createdAt) > time) break;
        at = iso(time);
      } catch { break; }
      if (at > until || (previous && previous.recordedAt > at)) break;
      // Use the entire preceding series even for rows from before on-disk
      // version chains. It identifies this reading; it cannot certify history.
      const id = noteDigest(['book-edition-v1', entry.id, entry.version, meta.hash, previous?.id]).slice(7);
      const record = { id, scope, recordedAt: at, text: entry.text, kind: 'judgment', speaker: 'self',
        ...(previous && { revises: previous.id }) };
      whole.push({ entry, meta, record });
      previous = record;
    }
    if (whole.length !== entries.length) continue;
    for (const { entry, meta, record } of whole) {
      const { id } = record;
      const receipt = token(id);
      checkNotes(!pages.has(id) && !tickets.has(receipt));
      positions.set(id, meta.pos);
      records.push(record);
      pages.set(id, { id: entry.id, version: entry.version, sealed: meta.sealed,
        current: entry === entries.at(-1) });
      tickets.set(receipt, record);
      keys.set(entry, id);
      const earlier = meta.marks;
      if (Array.isArray(earlier) && earlier.length >= 1 && earlier.length <= 3 &&
          new Set(earlier).size === earlier.length && earlier.every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)))
        choices.push({ id, earlier });
    }
  }
  return {
    locate(code) {
      const page = pages.get(tickets.get(code)?.id);
      return page && book.items.get(page.id)?.versions[page.version - 1];
    },
    review(entry, page, walk, open) {
      const id = keys.get(entry);
      if (!id) return;
      // A future-dated page can become readable even without a file change.
      // Bind continuations to the visible editions as well as scope and walk.
      let visible;
      const cursor = offset => {
        visible ??= noteDigest(records.map(r => r.id));
        return 'bp1.' + offset + '.' + noteDigest([scope, visible, id, walk ?? 'direct', offset]).slice(7);
      };
      const offset = page === undefined ? 0 : Number(/^bp1\.([1-9]\d{0,6})\.[0-9a-f]{64}$/.exec(page)?.[1]);
      if (page !== undefined && (!offset || offset % 8 || page !== cursor(offset))) return;
      // A backdated entry appended afterward cannot complete an old link.
      const ordered = choices.filter(row => row.earlier.every(k => positions.get(k) < positions.get(row.id)));
      const r = bookmarkTrail(records, { scope, choices: ordered, id, offset, ...(walk && { walk }) });
      if (r.status !== 'ok') return;
      const base = { code: token(id), selected: pages.get(id),
        ...(r.nextOffset !== null && { cursor: cursor(r.nextOffset) }) };
      const marks = walk ? { ...base, walk, offset, total: r.total,
        entries: r.entries.map(({ id, via, steps, multiple, oldBetween }) =>
          ({ page: pages.get(id), via: pages.get(via), steps, multiple, oldBetween })) }
        : { ...base, earlier: r.earlier.map(k => pages.get(k)), later: r.later.map(k => pages.get(k)) };
      // The same id/version can name two different branches after a restore.
      // Recompute this exact page. A via, an off-page hit or a bare id is not a selection.
      const shown = walk ? marks.entries.map(v => v.page) : [...marks.earlier, ...marks.later];
      if (shown.length) {
        const list = noteDigest(['book-list-v1', page ?? null, marks]);
        marks.list = 'bl1.' + list.slice(7);
      }
      if (open === undefined) return { entry, bookmarks: marks };
      if (!marks.list || open.list !== marks.list) return;
      const selected = shown.find(v => v.id === open.id && v.version === open.version);
      if (!selected) return;
      const target = book.items.get(selected.id)?.versions[selected.version - 1];
      const key = keys.get(target);
      if (!key || pages.get(key) !== selected) return;
      const steps = walk ? marks.entries.find(v => v.page === selected).steps : 1;
      const direction = walk ?? (marks.earlier.includes(selected) ? 'earlier' : 'later');
      return { entry: target, bookmarks: { code: token(key), selected,
        openedFrom: { page: base.selected, direction, steps } } };
    },
    select(codes, existing) {
      if (existing && !keys.has(existing)) return;
      const selected = codes.map(code => tickets.get(code));
      if (selected.some(r => !r || r.recordedAt >= until)) return;
      return selected.map(r => r.id);
    },
  };
}

export function formatBookmarks(marks) {
  const describe = p => 'id:' + p.id + ' v' + p.version + (p.current ? '（末版）' : '（历史版）') +
    (p.sealed ? '' : '（旧式记录）');
  const lines = [
    '【本次选版码】' + marks.code,
    '回查这版，可单独把首行选版码放进 episode.refs 用 reflect。只从这一版的一栏查早先发言，用 retell 加 fromField，想换种说法另查可用 meaning。须另核原件，不能拿选版码当复核码。',
    '本页 ' + describe(marks.selected) + '。旧式记录只核对现存版本。同刻不分先后，末版也可能已放下。书签只表示写下那一版时选过一起看，不表示原意、依据或认同。',
  ];
  if (marks.openedFrom) {
    const { page, direction, steps } = marks.openedFrom;
    lines.push('已核对原书单。从 ' + describe(page) + (direction === 'earlier' ? ' 往前 ' : ' 往后 ') +
      steps + ' 步。首行选版码和下方存文均属于本次打开的目标版。');
    return lines.join('\n');
  }
  if (marks.list) lines.push('【本次书单码】' + marks.list,
    '沿用本次 review 原参数，加 bookmark_open 打开一版。list 填书单码，id 和 version 填书单列出的目标编号与版次。');
  if (marks.walk) {
    const way = marks.walk === 'earlier' ? '沿当时选过的页往前' : '沿后来选过它的页往后';
    lines.push(way + '，共 ' + marks.total + ' 个可核版次。每次只沿同一方向。一步表示直接选择，多步只说明书签相连。');
    for (const [i, item] of marks.entries.entries()) {
      const route = item.steps === 1 ? '直接' : '距本页 ' + item.steps + ' 步，其中更靠近本页的相邻页是 ' + describe(item.via);
      lines.push((marks.offset + i + 1) + '. ' + describe(item.page) + ' · ' + route +
        (item.oldBetween ? '，中间含 ' + item.oldBetween + ' 个历史版' : '') +
        (item.multiple ? '，另有可走的路' : ''));
    }
    if (marks.cursor) lines.push('续查同一方向，原参数加 bookmark_cursor=' + marks.cursor);
    lines.push('只列整组可核的书签。多路也不增加证据。没列出不能推断从未想过。');
    return lines.join('\n');
  }
  if (marks.earlier.length) lines.push('写这版时选的旧页　' + marks.earlier.map(describe).join('、'));
  if (marks.later.length) lines.push('后来选过这一版　' + marks.later.map(describe).join('、'));
  if (marks.cursor) lines.push('继续查后来选过它的页，原参数加 bookmark_cursor=' + marks.cursor);
  lines.push('仅列现在整组可核的书签。没列出不能推断从未想过。');
  return lines.join('\n');
}

/** 版本按同一编号的追加顺序排列。未写过理由的地方不能借用后来的解释。 */
export function writeSoulNote(characterDir, {
  section, action = 'add', id = '', text = '', why = '', next = '', due = '', status = '',
  remind_at = '', cue = '', expires_at = '', clear = [], reconsider_if = '', change_reason = '',
  view_version, expected_version, include_closed = false, note_cursor,
  with_bookmarks, bookmark_cursor, bookmark_walk, bookmark_open, read_with,
}, now = Date.now()) {
  const error = message => ({ ok: false, error: message });
  if (!SOUL_SECTIONS.includes(section)) return error('请选择关系、线程或相信分区');
  if (!['add', 'update', 'close', 'list', 'review'].includes(action)) return error('不支持该操作');
  const limits = SECTION_LIMITS[section];
  const belief = section === 'beliefs';
  const editing = action === 'update' || action === 'close';
  const supplied = { text, why, next, due, reconsider_if, change_reason };
  const capacity = { ...limits, reconsider_if: belief ? 160 : 0, change_reason: 160 };
  for (const [key, value] of Object.entries(supplied)) {
    if (typeof value !== 'string' || !value.isWellFormed()) return error(key + ' 请填写完整文字');
    if (value && !cleanText(value)) return error(key + ' 不能只有空白。清除请用 clear');
    if (value && !capacity[key]) return error('这个分区不使用 ' + key);
    if (cleanText(value).length > capacity[key]) return error(key + ' 最长 ' + capacity[key] + ' 字，未截断也未写入');
  }
  if (!Array.isArray(clear)) return error('clear 需要字段名列表');
  const invalidVersion = v => !Number.isSafeInteger(v) || v < 1;
  if (view_version !== undefined && (action !== 'review' || invalidVersion(view_version))) {
    return error('回看请用 review 和从 1 开始的 view_version');
  }
  if (expected_version !== undefined && (!editing || invalidVersion(expected_version))) {
    return error('expected_version 只用于更新或收尾，须为正整数');
  }
  if (note_cursor !== undefined && (action !== 'list' || !include_closed || typeof note_cursor !== 'string')) {
    return error('翻页请用 list、include_closed 和上一页给的 note_cursor');
  }
  if (action === 'list' && id) return error('查一个编号请用 review');
  if (include_closed && action !== 'list') return error('include_closed 只用于 list');
  if (action === 'add' && id) return error('新增不用编号，改原条请用 update');
  const marking = read_with !== undefined;
  const reviewing = with_bookmarks !== undefined;
  if (reviewing && (!belief || action !== 'review' || with_bookmarks !== true))
    return error('查看书签只用于相信本的 review，请给 with_bookmarks=true');
  if (bookmark_walk !== undefined && (!reviewing || !['earlier', 'later'].includes(bookmark_walk)))
    return error('连读书签只用于相信本 review。请给 with_bookmarks=true 和 bookmark_walk=earlier 或 later');
  if (bookmark_cursor !== undefined && (!reviewing || typeof bookmark_cursor !== 'string' || bookmark_cursor.length > 84))
    return error('请用原来的分区、版次和书签续查码');
  if (bookmark_open !== undefined && (!reviewing || !bookmark_open || typeof bookmark_open !== 'object' ||
      Array.isArray(bookmark_open) || Object.keys(bookmark_open).length !== 3 ||
      !['id', 'list', 'version'].every(k => Object.hasOwn(bookmark_open, k)) ||
      typeof bookmark_open.list !== 'string' || !/^bl1\.[a-f0-9]{64}$/.test(bookmark_open.list) ||
      typeof bookmark_open.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(bookmark_open.id) ||
      invalidVersion(bookmark_open.version)))
    return error('沿书签打开请保留原 review 参数，给本次书单码、目标编号和版次');
  if (marking && (!belief || !(editing || action === 'add') || (editing && expected_version === undefined) ||
      !Array.isArray(read_with) || read_with.length < 1 || read_with.length > 3 ||
      new Set(read_with).size !== read_with.length || Array.from(read_with).some(v =>
        typeof v !== 'string' || !/^bm1\.[a-f0-9]{64}$/.test(v))))
    return error('只在写相信时选 1 至 3 个不同选版码，改动或放下还要给 expected_version');
  const hasCue = Array.isArray(cue) ? cue.length > 0 : Boolean(cue);
  const book = readBook(characterDir, section, false, marking || reviewing);
  if (!book.ok) return book;
  const current = book.current;
  const item = book.items.get(id);
  const latest = item?.versions.at(-1);
  const existing = latest?.incomplete ? undefined : latest;
  let readings, marks;
  const stale = () => error('本次无法同时核实选版和读写位置。未写入，请重新 review 所选的一版。');
  if (marking || reviewing) {
    try {
      readings = bookmarkIndex(book, now);
      if (marking) {
        marks = readings.select(read_with, existing);
        if (!marks) return stale();
      }
    } catch { return stale(); }
  }
  if (action === 'list' || action === 'review') {
    if (clear.length || status || remind_at || hasCue || expires_at || Object.values(supplied).some(Boolean)) {
      return error('查阅不同时写入，请分开操作');
    }
    if (action === 'review') {
      const entry = view_version === undefined ? existing : item?.versions[view_version - 1];
      if (reviewing) {
        try {
          const result = readings.review(entry, bookmark_cursor, bookmark_walk, bookmark_open);
          if (!result || !book.access.fresh() || book.stamp !== sourceVersion(book.file, { digest: true }))
            return stale();
          return { ok: true, review: true, ...result };
        } catch { return stale(); }
      }
      return entry ? { ok: true, entry, review: true } : error('没有找到可核对的这一版，请检查分区、编号和版次');
    }
    const counts = sectionCounts(current, section);
    const list = { ok: true, section, label: SECTION_LABEL[section], counts };
    if (!include_closed) return { ...list, entries: current.filter(e => !isClosedStatus(e.status)) };
    // 已结可积累一生。倒序按首次写入找编号，翻页不能混进另一册或另一版。
    const key = offset => 'nb_' + offset + '_' + noteDigest([book.file, book.stamp, book.access.stamp, offset]).slice(7, 31);
    const size = 8;
    const offset = note_cursor === undefined ? 0 : Number(/^nb_(\d{1,12})_[a-f0-9]{24}$/.exec(note_cursor)?.[1]);
    if (note_cursor !== undefined && (!offset || offset % size || offset >= current.length || note_cursor !== key(offset))) {
      return error('本子有改动或页码不符，请从第一页重新核对');
    }
    const end = offset + size;
    return { ...list, entries: current.slice(Math.max(0, current.length - end), current.length - offset).reverse(),
      ...(end < current.length && { next_cursor: key(end) }) };
  }
  if (editing && !existing) return error('未找到这条记录，请先 list 核对分区和 id');
  if (expected_version !== undefined && existing.version !== expected_version) return error('本子已经改版，请先看当前内容再决定');
  if (status && (!SECTION_STATUS[section].includes(status) || (action === 'close' && !isClosedStatus(status))
      || (action === 'add' && isClosedStatus(status)))) return error('这个分区不能使用该状态，请检查分区和操作');
  if (action === 'close' && isClosedStatus(existing.status)) return error('这条已经结过，先回看，避免重复收尾');
  if (action === 'update' && !clear.length && !status && !remind_at && !hasCue && !expires_at && !Object.values(supplied).some(Boolean)) {
    return error('未指定要更新的内容');
  }
  if (change_reason && !editing) return error('改口或收尾时才用 change_reason，初次记录的理由可写在 why');
  if (action === 'close' && (text || next || due || reconsider_if || remind_at || hasCue || expires_at || (why && change_reason))) {
    return error('收尾只改状态，原因写在 change_reason 或 why 中的一处');
  }
  const optional = belief ? ['why', 'reconsider_if', 'cue'] : ['why', 'next', 'due', 'remind_at', 'cue', 'expires_at'];
  if ((clear.length && action !== 'update') || clear.some(key => !optional.includes(key))) return error('请检查可清除的字段和分区');
  if (clear.some(key => ({ ...supplied, remind_at, cue: hasCue, expires_at })[key])) return error('同一项不能同时设置和清除');
  // 定时只给关系和线程。相信本可主动留词，须明确这一次的重想条件。
  const remindIso = remind_at ? parseWhen(remind_at) : null;
  const expiresIso = expires_at ? parseWhen(expires_at, { expiry: true }) : null;
  if ((remind_at || expires_at) && belief) return error('定时提醒只用在关系和线程上');
  if (belief && hasCue && !reconsider_if) return error('给判断留词时，请同时写明重想条件 reconsider_if');
  if (remind_at && !remindIso) return { ok: false, error: 'remind_at 的格式：2026-12-09 或 2026-12-09 20:00（「下周二」这种请先换算成日期）' };
  if (expires_at && !expiresIso) return { ok: false, error: 'expires_at 的格式：2026-12-31 或 2026-12-31 23:00' };
  const cueInputs = Array.isArray(cue) ? cue : [cue];
  if (cueInputs.some(c => typeof c !== 'string' || !c.isWellFormed() ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085\u202a-\u202e\u2066-\u2069]/u.test(c)
    || (Array.isArray(cue) && /[\r\n\t\u2028\u2029]/u.test(c.trim())))) {
    return error('触发词请用完整、单行的文字，多个词用逗号分开');
  }
  const { accepted, rejected: rejectedCues } = partitionCues(cue);
  if (accepted.length > 3) return error('触发词最多 3 个，请选好后重试。这次没有写入');
  if (hasCue && !accepted.length) return error('没有可用的触发词。请用 2 到 12 个字符，避开太常见的词，例如改用「面试」「体检」');
  if (belief && accepted.some(w => !reminderWord(w))) return error('请用具体的重想词，每个 2 到 12 字，避免常用词、标点或空白');
  const prospective = {
    ...Object.fromEntries(clear.map((k) => [k, undefined])),
    ...(remindIso ? { remind_at: remindIso } : {}),
    ...(expiresIso ? { expires_at: expiresIso } : {}),
    ...(accepted.length ? { cue: accepted } : {}),
  };
  if (action === 'add' && !text) return error('要写点什么（text 不能为空）');
  const finalStatus = status || (action === 'close' ? (belief ? 'retired' : 'done') : existing?.status ?? defaultStatus(section));
  if (!isClosedStatus(finalStatus) && (!existing || isClosedStatus(existing.status)) &&
    sectionCounts(current, section).open >= limits.openMax) return error('这个分区已满，请先处理还没结的事项');
  const at = iso(now);
  const body = cleanText(text) || existing?.text;
  const changed = existing && body !== existing.text;
  // 旧理由和重想条件留在原版。老读者也不能将“为何存疑”当作“为何重新采信”。
  const retiring = belief && existing && existing.status !== 'retired' && finalStatus === 'retired';
  if (retiring && why && change_reason) return error('放下原因请写在 change_reason 或 why 中的一处');
  const whyGiven = action !== 'close' && !retiring && Boolean(why);
  const reset = belief && existing && (changed || existing.status !== finalStatus);
  const entry = normalizeEntry(section, {
    ...existing,
    id: existing?.id ?? section.slice(0, 3) + '_' + hash(now + '|' + body + '|' + crypto.randomBytes(8).toString('hex')),
    text: body,
    why: whyGiven ? why : reset ? '' : existing?.why,
    why_origin: whyGiven || reset ? undefined : changed && existing?.why ? 'carried' : existing?.why_origin,
    next: next || existing?.next,
    due: due || existing?.due,
    reconsider_if: reconsider_if || (reset ? '' : existing?.reconsider_if),
    reconsider_if_origin: reconsider_if || reset ? undefined : existing?.reconsider_if_origin,
    change_reason: change_reason || (action === 'close' || retiring ? why : ''),
    status: finalStatus, createdAt: existing ? existing.createdAt : at, updatedAt: at,
    closedAt: isClosedStatus(finalStatus) ? (existing?.closedAt || at) : '',
    ...prospective,
  });
  if (!entry) return error('内容为空或格式未通过核对，未写入');
  if (belief && hasCue && (entry.status === 'retired' || entry.why_origin || entry.reconsider_if_origin)) {
    return error('请先核对采信状态和旧理由，再为采信或暂存的判断留词');
  }
  if (belief && !hasCue && entry.cue && (!existing?.question || !sameQuestion(existing, entry))) delete entry.cue;
  if (entry.remind_at && entry.expires_at && Date.parse(entry.expires_at) <= Date.parse(entry.remind_at)) {
    return error('截止时刻必须晚于提醒时刻，请改期或清除截止时间');
  }
  const result = saveEntry(characterDir, book, entry, now, {
    ...(belief && whyGiven && { why_supplied: true }),
    ...(belief && reconsider_if && { reconsider_if_supplied: true }),
    ...(belief && hasCue && { cue_supplied: true }),
    ...(marking && { reading_marks_v1: marks }),
  });
  return { ...result, ...(result.ok && action === 'close' && { closed: true }),
    ...(result.ok && existing?.question && !result.entry.question && { questionStopped: true }),
    ...(rejectedCues.length && { cueRejected: rejectedCues }) };
}

function sectionCounts(entries, section) {
  const openStatuses = section === 'beliefs' ? ['active', 'tentative'] : (section === 'threads' ? ['open', 'paused'] : ['open']);
  return {
    total: entries.length,
    open: entries.filter((entry) => openStatuses.includes(entry.status)).length,
    closed: entries.filter((entry) => !openStatuses.includes(entry.status)).length,
  };
}

/** 同一次读取生成内容和计数。单册不可读时给出明确缺口。 */
export function inspectSoulNotes(characterDir) {
  const notes = {}, counts = {};
  for (const section of SOUL_SECTIONS) {
    const book = readBook(characterDir, section);
    notes[section] = book.current ?? [];
    counts[section] = book.ok ? sectionCounts(book.current, section) : { unavailable: true };
  }
  return { notes, counts };
}

export function soulNotesStatus(characterDir) {
  return inspectSoulNotes(characterDir).counts;
}

function ageDays(entry, now) {
  const at = Date.parse(String(entry.createdAt ?? ''));
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, Math.floor((now - at) / 86400000));
}

/** 关系开环注入块：每轮唤醒都带，≤8 条。 */
export function shortWhen(isoText) {
  const d = new Date(Date.parse(isoText));
  if (!Number.isFinite(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 工具回执和只读视图都给出换算后的本机时刻，便于核对跨年、改期和取消。
export function reminderSummary(entry) {
  const local = (s) => {
    const d = new Date(s);
    const p = (n) => String(n).padStart(2, '0');
    const seconds = d.getSeconds() || d.getMilliseconds() ? ':' + p(d.getSeconds()) : '';
    const fraction = d.getMilliseconds() ? '.' + String(d.getMilliseconds()).padStart(3, '0') : '';
    return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${seconds}${fraction}`;
  };
  const timedLimit = Date.parse(entry.remind_at) + PROSPECTIVE_STALE_MS;
  const earlier = entry.expires_at && Date.parse(entry.expires_at) <= timedLimit;
  return [
    entry.remind_at ? `提醒 ${local(entry.remind_at)} 起，等合适的唤醒` : '',
    entry.remind_at && !earlier ? '超过七天停止本条主动提醒' : '',
    entry.cue?.length ? (entry.section === 'beliefs' ? (entry.question ? '重想词' : '旧词未启用') : '触发词') +
      '「' + entry.cue.join(' / ') + '」' : '',
    entry.expires_at ? (entry.remind_at && !earlier ? '另设的截止更晚，原值 ' + local(entry.expires_at)
      : `${local(entry.expires_at)} 起停止提醒`) : '',
  ].filter(Boolean).join('，');
}

// 日常和主动机会共用同一条的状态与措辞。各自保留原来的选条顺序、数量和编号展示。
export function relationshipNoteText(entry, now = Date.now()) {
  const days = ageDays(entry, now);
  const since = entry.due ? `（${entry.due}）` : (days >= 1 ? `（放了 ${days} 天）` : '');
  const remind = reminderExpired(entry, now) ? '（提醒已截止，条目未结）' :
    entry.remind_at && Date.parse(entry.remind_at) > now
      ? `（${shortWhen(entry.remind_at)} 起，等合适的唤醒再提醒）` : '';
  return entry.text + since + remind;
}

export function threadNoteText(entry, now = Date.now()) {
  const paused = entry.status === 'paused';
  const ended = reminderExpired(entry, now);
  const step = entry.next ? (paused || ended ? ' — 记下的下一步：' : ' — 下一步：') + entry.next : '';
  return entry.text + (paused ? '（暂停）' : '') + (ended ? '（提醒已截止）' : '') + step;
}

export function relationshipPromptBlock(characterDir, { limit = 8, maxChars = 700, now = Date.now() } = {}) {
  const open = readSection(characterDir, 'relationship')
    .filter((entry) => entry.status === 'open')
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
  if (!open.length) return '';
  const lines = ['【你和他之间还没结的事】'];
  for (const entry of open.slice(0, limit)) {
    lines.push(`- id:${entry.id} · ${relationshipNoteText(entry, now)}`);
  }
  lines.push('（做完或说清楚后，可用 soul_note 结掉。是否保留由你决定。）');
  return fitPrompt(lines, maxChars);
}

/** 项目线程注入块：只在她自己的时间用，≤6 条。 */
export function threadsPromptBlock(characterDir, { limit = 6, maxChars = 800, now = Date.now() } = {}) {
  const open = readSection(characterDir, 'threads')
    .filter((entry) => entry.status === 'open' || entry.status === 'paused')
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  if (!open.length) return '';
  const lines = ['【你手上在做的事】'];
  for (const entry of open.slice(0, limit)) {
    lines.push(`- id:${entry.id} · ${threadNoteText(entry, now)}`);
  }
  lines.push('（是否继续由你决定。可用 soul_note 更新下一步或结掉。）');
  return fitPrompt(lines, maxChars);
}

// Both existing quiet-time paths share the order of successfully admitted
// versions. No new wake-up, timer, disk cursor or plaintext in a receipt.
export function prepareBeliefPrompt(characterDir, {
  limit = 5, maxChars = 600, footer = true, enabled = true, scope = '', shown = new Map(), pending = () => false,
} = {}) {
  const empty = { text: '', count: 0, items: [] };
  if (!enabled) return empty;
  const active = readSection(characterDir, 'beliefs').filter(e => e.status === 'active');
  if (!active.length) return empty;
  const order = new Map([...shown.keys()].map((key, i) => [key, i]));
  const rows = active.map(entry => ({
    key: crypto.createHash('sha256').update(JSON.stringify([characterDir, scope, entry.id, entry.version])).digest('hex'),
    line: '- ' + beliefText(entry),
  })).filter(r => !pending(r.key));
  rows.sort((a, b) => (order.get(a.key) ?? -1) - (order.get(b.key) ?? -1));
  let text = '【你自己想明白的事】';
  const items = [];
  for (const row of rows) {
    if (items.length >= limit) break;
    if (maxChars > 0 && text.length + 1 + row.line.length > maxChars) continue;
    text += '\n' + row.line;
    items.push({ end: text.length, receipt: { kind: 'belief', key: row.key } });
  }
  const end = '\n（不同意了可以改，没想定也可以暂不采信。）';
  if (footer && (!(maxChars > 0) || text.length + end.length <= maxChars)) text += end;
  return { text: items.length ? text : '', count: active.length, items };
}

export function noteBeliefDelivery(receipt, shown) {
  if (receipt?.kind !== 'belief' || !/^[a-f0-9]{64}$/.test(receipt.key)) return;
  shown.delete(receipt.key);
  shown.set(receipt.key, true);
  if (shown.size > 500) shown.delete(shown.keys().next().value);
}

export function beliefsPromptBlock(characterDir, options) {
  return prepareBeliefPrompt(characterDir, options).text;
}

// 提示预算只准省掉整行，不能断在暂停、否定或条件之前。
function fitPrompt(lines, maxChars) {
  const [header, ...body] = lines;
  const end = body.pop();
  const kept = [header];
  let length = header.length;
  for (const line of body) {
    if (maxChars > 0 && length + 1 + line.length > maxChars) continue;
    kept.push(line);
    length += 1 + line.length;
  }
  if (kept.length === 1) return '';
  if (!(maxChars > 0) || length + 1 + end.length <= maxChars) kept.push(end);
  return kept.join('\n');
}

export function beliefText(entry) {
  const reason = entry.why && !entry.why_origin ? '（因为：' + entry.why + '）' : '';
  const condition = entry.reconsider_if && !entry.reconsider_if_origin ? '（重新考虑的条件：' + entry.reconsider_if + '）' : '';
  return entry.text + reason + condition;
}

function conditionText(entry) {
  return (entry.reconsider_if_origin ? '旧版重想条件沿用情况不明　' : '重新考虑的条件　') + entry.reconsider_if;
}

export function formatNoteReview(entry) {
  const state = { tentative: '暂不采信，留待再想', active: '当时采信', retired: '当时已放下',
    open: '当时未结', paused: '当时暂停', dropped: '当时放下', done: '当时记为已结' }[entry.status];
  const reasonLabel = entry.why_origin === 'legacy' ? '旧版理由沿用情况不明' :
    entry.why_origin === 'carried' ? '沿用早版理由' : '条目理由';
  return [
    entry.incomplete && '此版恢复时有部分字段被移除，只能回看保留下来的内容。',
    '【' + SECTION_LABEL[entry.section] + ' · id:' + entry.id + ' · v' + entry.version + '】' + state,
    '记录时间　' + (entry.updatedAt || '旧档未记') + '\n正文　' + entry.text,
    entry.why ? reasonLabel + '　' + entry.why : !entry.incomplete && '这版没有写条目理由。',
    entry.reconsider_if && conditionText(entry),
    entry.change_reason ? '这次变动的原因　' + entry.change_reason : !entry.incomplete && entry.version > 1 && '没有另记这次为什么改。',
    entry.due && '约定时间　' + entry.due,
    entry.next && '下一步　' + entry.next,
    reminderSummary(entry),
  ].filter(Boolean).join('\n');
}

function writeSectionView(characterDir, section, entries, now) {
  const stamp = new Date(now).toLocaleString('zh-CN', { hour12: false });
  const file = soulNotesPaths(characterDir)[section + 'View'];
  writeTextAtomic(file, renderSectionView(section, entries, stamp));
}

/** 人类视图可以重建。遇到读不全的原册，不覆盖上次的视图。 */
export function writeViews(characterDir, _oldSnapshot = null, now = Date.now()) {
  // 旧调用者可能仍传之前的快照。必须按今天的权限重读，三册核完再开始替换。
  const books = SOUL_SECTIONS.map(section => {
    const book = readBook(characterDir, section);
    if (!book.ok) throw Error(book.error);
    return { book, section };
  });
  for (const { book, section } of books) {
    checkNotes(book.access.fresh() && book.stamp === sourceVersion(book.file, { digest: true }));
    writeSectionView(characterDir, section, book.current, now);
  }
}

// 在隔离副本核对旧人读页。只沿用时间标注，正文按今天的权限重算。
// 没有原册不能用空册替代。过期的派生页按这次恢复时间重新生成。
export function restoredNoteView(characterDir, section, text, now = Date.now()) {
  checkNotes(SOUL_SECTIONS.includes(section));
  const book = readBook(characterDir, section);
  checkNotes(book.ok);
  const page = text.replace(/\r\n/g, '\n');
  const stamp = /^> 她自己写的。更新时间：(\d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}:\d{2})$/.exec(page.split('\n', 3)[2] ?? '')?.[1];
  if (stamp && page === renderSectionView(section, book.current, stamp)) return text;
  // 未写入过的分区也可能有人读空页。只允许上面原样核实，不能凭缺文件推断原册为空。
  if (!book.stamp) return null;
  return renderSectionView(section, book.current, new Date(now).toLocaleString('zh-CN', { hour12: false }));
}

function renderSectionView(section, entries, stamp) {
  const titles = {
    relationship: '关系 · 还没结的事',
    threads: '线程 · 手上在做的事',
    beliefs: '相信 · 自己想明白的事',
  };
  const open = entries.filter((entry) => !isClosedStatus(entry.status));
  const closed = entries.filter((entry) => isClosedStatus(entry.status));
  const lines = [`# ${titles[section]}`, '', `> 她自己写的。更新时间：${stamp}`, ''];
  lines.push(`## 没结的（${open.length}）`, '');
  if (!open.length) lines.push('（空）');
  for (const entry of open) {
    const step = entry.next ? ` — 下一步：${entry.next}` : '';
    const why = entry.why ? '（' + (entry.why_origin === 'legacy' ? '旧版理由沿用情况不明' : entry.why_origin ? '沿用早版理由' : '因为') + '：' + entry.why + '）' : '';
    const condition = entry.reconsider_if ? ' · ' + conditionText(entry) : '';
    const change = entry.change_reason ? ' · 这次变动　' + entry.change_reason : '';
    const plan = reminderSummary(entry);
    const state = entry.status === 'tentative' ? '暂不采信' : entry.status;
    lines.push('- [' + state + '] ' + entry.text + why + step + condition + change + (plan ? ' · ' + plan : ''));
  }
  lines.push('', `## 已结的（${closed.length}）`, '');
  if (!closed.length) lines.push('（空）');
  for (const entry of closed.slice(-20).reverse()) {
    lines.push('- [' + entry.status + '] ' + entry.text + (entry.change_reason ? ' · 收尾时写下　' + entry.change_reason : ''));
  }
  return `${lines.join('\n')}\n`;
}
