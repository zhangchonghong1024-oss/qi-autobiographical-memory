/**
 * M3 双视角关系记忆（记忆 v2.1 Step 5，2026-12-05）
 *
 * 同一段共同经历，她记得的版本和他说的版本可能不一样。两份都留着、谁也不覆盖谁，
 * 并且记下「从对不上到对上、再到重新核对」的过程：her_only → diverged → aligned → needs_review。
 *
 * 存放：<角色>/soul/relationship.jsonl（和她本子里的承诺 / 开环同一个文件），用 record_type 区分；
 * 本子的读取（soul-notes.mjs）显式忽略这类记录，老条目一个字节不动。append-only：每次改动追加一个新版本。
 *
 * 硬不变式：
 *   · 补上他的版本时，her_account 逐字节继承（构造后再比一遍，不一致直接抛错，不落盘）；
 *   · 写她的版本、宣布「对齐了」只能 origin: 'her'；
 *   · 读取时关联原迹被收起 / 真删的那个视角整体不给；两个视角都不可见就整条不给。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_VISIBILITY_CONTEXT, createVisibilityGate, loadSovereigntyForMemoryDir, readJsonlWithWarnings, visibilityStateCurrent,
} from './memory-sovereignty.js';
import { appendMemoryLine, sourceVersion } from './memory-trace.js';
import { recordedInstant } from './memory-view-chain.js';
import { factSourceFilters } from './memory-vector-gate.js';
import { factEntryVisible } from './memory-facts.js';
import { memoryReferenceKey, memoryReferenceReader, sourceRelation } from './memory-source-cache.js';
import { DUAL_RECORD_TYPE, partialRelationship } from './soul-notes.mjs';

export { DUAL_RECORD_TYPE };
export const ALIGNMENT_STATUSES = Object.freeze(['her_only', 'diverged', 'aligned', 'needs_review', 'partial']);
export const HIS_SOURCE_TYPES = Object.freeze(['external_hearsay', 'first_hand_dialogue']);
const SAFE_ID_RE = /^[A-Za-z0-9_:.\-]{1,120}$/;

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function iso(now) {
  return new Date(now).toISOString();
}

function cleanTraceId(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value.trim())) throw new Error('trace_id 必须是记忆 id');
  return value.trim();
}

const stamp = file => sourceVersion(file, { digest: true });
const complete = text => nonEmpty(text) && text.isWellFormed();
const validId = value => typeof value === 'string' && SAFE_ID_RE.test(value);
function validAccount(account) {
  return account == null || (complete(account.gist) &&
    (account.trace_id == null || account.trace_id === '' || validId(account.trace_id)) &&
    (account.source_key === undefined || (account.trace_id && typeof account.source_key === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(account.source_key))));
}
function validEvent(row) {
  return validId(row.rel_event_id) && complete(row.topic) && ALIGNMENT_STATUSES.includes(row.alignment_status) &&
    (row.history_only === undefined || typeof row.history_only === 'boolean') &&
    (row.alignment_note == null || typeof row.alignment_note === 'string' && row.alignment_note.isWellFormed()) &&
    (row.her_account || row.his_account) && validAccount(row.her_account) && validAccount(row.his_account);
}

/** 读全部双视角事件：latest = rel_event_id → 最新版本；versions = rel_event_id → 全部版本（文件顺序）。老条目不碰。 */
export function readDualEvents(relPath, expected = stamp(relPath)) {
  const { rows, warnings } = readJsonlWithWarnings(relPath, 'relationship.jsonl', expected);
  const latest = new Map();
  const versions = new Map();
  for (const { value, line } of rows) {
    if (value.record_type !== DUAL_RECORD_TYPE) {
      if (Object.hasOwn(value, 'rel_event_id')) warnings.push({ file: 'relationship.jsonl', line, reason: 'invalid_type' });
      continue;
    }
    if (!validEvent(value)) {
      warnings.push({ file: 'relationship.jsonl', line, reason: 'invalid_event' });
      continue;
    }
    if (!versions.has(value.rel_event_id)) versions.set(value.rel_event_id, []);
    const list = versions.get(value.rel_event_id);
    if (!Number.isSafeInteger(value.version) || value.version < 1 || (list.length && list.at(-1).version >= value.version)) {
      warnings.push({ file: 'relationship.jsonl', line, reason: 'invalid_version' });
      continue;
    }
    list.push(value);
    const current = latest.get(value.rel_event_id);
    if (!current || Number(value.version) >= Number(current.version)) latest.set(value.rel_event_id, value);
  }
  // 如果最新一版已真删，恢复件里保留的旧版不能补位成当前说法。
  for (const [id, entry] of latest) if (entry.history_only) latest.delete(id);
  return { latest, versions, warnings };
}

const INTERNAL = Object.freeze({ channel: 'internal', origin: 'system' });
const unavailable = '没有可用的这件事。请先用 list 核对当前可见的两份记录。';
function samePair(a, b) {
  return a && b && a.topic === b.topic
    && JSON.stringify([a.her_account, a.his_account]) === JSON.stringify([b.her_account, b.his_account]);
}

// 派生说明只在本次已过闸的两份说法上生成。不作为下一轮的原件或她的判断。
function sourceCheck(her, his) {
  const relay = row => row?.provenance?.source_type === 'external_hearsay';
  return { relation: sourceRelation(her, his), her_relay: relay(her), his_relay: relay(his) };
}

function wholeField(text, key, max) {
  if (typeof text !== 'string' || !text.isWellFormed()) throw Error(key + ' 请填写完整文字，未写入。');
  const body = text.trim();
  let size = 0;
  for (const _ of body) if (++size > max) throw Error(key + ' 超过 ' + max + ' 字，未写入。请保留原意后缩短重试。');
  return body;
}

function visibleEvents(relPath, { sovereigntyState, context } = {}) {
  const dir = path.join(path.dirname(path.dirname(relPath)), 'memory');
  const gate = createVisibilityGate(sovereigntyState ?? loadSovereigntyForMemoryDir(dir));
  const ctx = context ?? DEFAULT_VISIBILITY_CONTEXT;
  const version = stamp(relPath);
  const book = readDualEvents(relPath, version);
  const priorOf = new WeakMap();
  for (const list of book.versions.values()) for (let i = 1; i < list.length; i++) priorOf.set(list[i], list[i - 1]);
  const filters = factSourceFilters(dir, ctx, gate, []);
  const allowed = (text, ref) => filters.every(view => factEntryVisible({ text, ref }, view, ctx));
  const reference = memoryReferenceReader(dir, gate, ctx);
  const visible = account => {
    if (!account) return [null];
    if (!nonEmpty(account.gist) || !allowed(account.gist, account.trace_id)) return [{ hidden: true }];
    const clean = {
      trace_id: account.trace_id || null, gist: account.gist,
      ...(HIS_SOURCE_TYPES.includes(account.source_type) && { source_type: account.source_type }),
      ...(Number.isFinite(recordedInstant(account.recorded_at)) && { recorded_at: account.recorded_at }),
      ...(account.source_key && { source_key: account.source_key }),
    };
    if (!account.trace_id) return [clean];
    const row = reference(account.trace_id, { key: account.source_key });
    if (!row) return [{ hidden: true }];
    return [clean, account.source_key ? row : null];
  };
  function show(event) {
    if (!event || book.warnings.length || !allowed('', event.rel_event_id)) return null;
    const [her, a] = visible(event.her_account), [his, b] = visible(event.his_account);
    if ((!her || her.hidden) && (!his || his.hidden)) return null;
    const out = {
      schema_version: '2.1', record_type: DUAL_RECORD_TYPE, rel_event_id: event.rel_event_id, version: event.version,
      updated_at: Number.isFinite(recordedInstant(event.updated_at)) ? event.updated_at : null,
      topic: event.topic, her_account: her, his_account: his, alignment_status: event.alignment_status,
      ...(event.history_only && { history_only: true }),
    };
    const expectsBoth = event.alignment_status !== 'her_only';
    if (!her || her.hidden || his?.hidden || event.alignment_status === 'partial' || !allowed(event.topic)
      || Boolean(his) !== expectsBoth) return partialRelationship(out, her, his);
    const { alignment_note, aligned_from_version } = event;
    if (his) out.source_check = sourceCheck(a, b);
    if (event.alignment_status === 'aligned') {
      const prior = priorOf.get(event) ?? book.latest.get(event.rel_event_id);
      const before = prior?.version === event.version - 1 ? prior : null;
      // 旧文件可能在改口时沿用 aligned。没有相同的上一对，就不再展示这一层结论。
      if (!samePair(before, event) || (aligned_from_version === undefined ? before.alignment_status === 'aligned' : aligned_from_version !== before.version)) {
        out.alignment_status = 'needs_review';
      } else {
        out.aligned_from_version = before.version;
        if (alignment_note && allowed(alignment_note)) out.alignment_note = alignment_note;
      }
    }
    return out;
  }
  const sourcesCurrent = () => visibilityStateCurrent(gate.state, dir) &&
    filters.every(f => f && !f.failed && visibilityStateCurrent(f.state, dir));
  return {
    book, show, current: () => version === stamp(relPath) && sourcesCurrent(), sourcesCurrent,
    key: (id, sourceView) => memoryReferenceKey(reference(id, { view: sourceView })),
    failed: gate.state.warnings?.length || filters.some(f => f?.failed),
  };
}

function editSession(relPath, id, expectedVersion) {
  const view = visibleEvents(relPath, { context: INTERNAL });
  if (view.failed || view.book.warnings.length) throw Error('共同经历或来源记录不完整，请先核对文件。');
  const prior = nonEmpty(id) ? view.book.latest.get(id.trim()) : null;
  const snapshot = view.show(prior);
  if ((id && !prior) || (prior && (!snapshot || snapshot.her_account?.hidden || snapshot.his_account?.hidden
    || (snapshot.alignment_status === 'partial' && prior.alignment_status !== 'partial')))) throw Error(unavailable);
  if (expectedVersion !== undefined && (!prior || !Number.isSafeInteger(expectedVersion) || expectedVersion !== prior.version)) {
    throw Error('要改的版本已经不同。请先 list 核对，重新决定。');
  }
  return {
    prior,
    write(event, sourceView) {
      for (const side of ['her_account', 'his_account']) {
        const account = event[side];
        if (!account || account === prior?.[side]) continue;
        if (!account.trace_id) {
          if (sourceView !== undefined) throw Error('指定出处版本时需要相应的记忆编号。');
          continue;
        }
        const previous = prior?.[side];
        const key = sourceView === undefined && previous?.trace_id === account.trace_id && previous?.source_key
          ? previous.source_key : view.key(account.trace_id, sourceView);
        if (!key) throw Error('找不到唯一可用的依据。请核对编号。热卡与全档同号而内容不同时，用 source_view 指明 card 或 archive。');
        account.source_key = key;
      }
      const seen = view.show(event);
      if (!seen || seen.alignment_status !== event.alignment_status || (event.alignment_note && !seen.alignment_note)) {
        throw Error('没有可用的完整依据，请核对记忆编号和可见范围。');
      }
      if (!Number.isSafeInteger(event.version) || !validEvent(event) || !view.current())
        throw Error('共同经历或依据已变化。请重新核对再记。');
      fs.mkdirSync(path.dirname(relPath), { recursive: true });
      // 受限宿主不允许按描述符刷盘。两种环境均逐字节回读，回执区分是否强制刷盘。
      appendMemoryLine(relPath, event, { flush: !process.permission });
      if (!view.sourcesCurrent()) throw Error('版次已追加，依据已变化，请先 list 查看，不要重复记。');
      return seen;
    },
  };
}

/** 她新记一件事或改自己的说法。省略出处时保留这一方已经写明的出处。 */
export function recordHerPerspective(relPath, {
  origin, rel_event_id = '', topic = '', her_account = {}, now = Date.now(), expected_version, source_view,
} = {}) {
  if (origin !== 'her') throw new Error('recordHerPerspective：她的版本只有她能写');
  const { prior, write } = editSession(relPath, rel_event_id, expected_version);
  if (source_view !== undefined && !her_account?.trace_id) throw Error('指定出处版本时请一起给 her_trace_id。');
  const gist = wholeField(her_account?.gist ?? '', 'her_gist', 200);
  if (!gist) throw new Error('recordHerPerspective：her_account.gist 不能为空（你记得的是什么）');
  const title = wholeField(topic, 'topic', 60) || prior?.topic;
  if (!nonEmpty(title)) throw new Error('recordHerPerspective：要给这件事一个标题（topic）');
  return write({
    schema_version: '2.1', record_type: DUAL_RECORD_TYPE,
    rel_event_id: prior?.rel_event_id ?? `re_${Number(now).toString(36)}_${crypto.randomBytes(5).toString('hex')}`,
    version: (prior?.version ?? 0) + 1, updated_at: iso(now), topic: title,
    her_account: { trace_id: cleanTraceId(her_account.trace_id ?? prior?.her_account?.trace_id), gist, recorded_at: iso(now) },
    his_account: prior?.his_account ?? null,
    alignment_status: prior?.his_account ? 'needs_review' : 'her_only',
  }, source_view);
}

/** 补上他的版本。她的原话逐字继承。重复相同字样也不能代她重新确认。 */
export function attachOtherPerspective(relPath, {
  rel_event_id, his_account = {}, diverges = true, now = Date.now(), expected_version, source_view,
} = {}) {
  const { prior, write } = editSession(relPath, rel_event_id, expected_version);
  if (!prior?.her_account) throw Error(unavailable);
  if (source_view !== undefined && !his_account?.trace_id) throw Error('指定出处版本时请一起给 his_trace_id。');
  const gist = wholeField(his_account?.gist ?? '', 'his_gist', 200);
  if (!gist) throw new Error('attachOtherPerspective：his_account.gist 不能为空');
  const sourceType = his_account?.source_type ?? 'external_hearsay';
  if (!HIS_SOURCE_TYPES.includes(sourceType)) throw new Error(`attachOtherPerspective：source_type 只能是 ${HIS_SOURCE_TYPES.join(' / ')}`);
  const differs = diverges !== false && gist !== prior.her_account.gist;
  const { alignment_note, aligned_from_version, source_check, ...rest } = prior;
  const event = {
    ...rest, version: prior.version + 1, updated_at: iso(now),
    his_account: { trace_id: cleanTraceId(his_account.trace_id ?? prior.his_account?.trace_id), gist, source_type: sourceType, recorded_at: iso(now) },
    alignment_status: differs ? 'diverged' : 'needs_review',
  };
  if (JSON.stringify(event.her_account) !== JSON.stringify(prior.her_account)) throw Error('她的版本被改动，拒绝写入');
  return write(event, source_view);
}

/** 只有她能确认这两份记录对上了。旧确认不替代新一对的确认。 */
export function alignRelationshipEvent(relPath, {
  rel_event_id, origin, alignment_note = '', now = Date.now(), expected_version,
} = {}) {
  if (origin !== 'her') throw new Error('alignRelationshipEvent：对没对上只有她能说');
  const { prior, write } = editSession(relPath, rel_event_id, expected_version);
  if (!prior?.her_account || !prior?.his_account) throw Error('需要两份都可读的说法，请先用 list 核对。');
  const { alignment_note: previous, source_check, ...rest } = prior;
  const note = wholeField(alignment_note, 'alignment_note', 200);
  return write({
    ...rest, version: prior.version + 1, updated_at: iso(now),
    alignment_status: 'aligned', aligned_from_version: prior.version,
    ...(note && { alignment_note: note }),
  });
}

// Cut at the first record that could not yet have been used. A clock rollback
// cannot bring a revision that depends on a later one back into the past.
function prefixAt(list, time) {
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const dates = [item.updated_at, ...[item.her_account, item.his_account]
      .filter(account => account?.recorded_at != null).map(account => account.recorded_at)];
    if (!dates.every(at => recordedInstant(at) <= time)) return list.slice(0, i);
  }
  return list;
}

function checkView({ rel_event_id: id, view_version: version, known_at: at }) {
  if (version !== undefined && (!validId(id) || !Number.isSafeInteger(version) || version <= 0 || at !== undefined))
    throw Error('回看要给 rel_event_id 和正整数 view_version，与 known_at 二选一。');
  const time = at === undefined ? undefined : recordedInstant(at);
  if (time !== undefined && !Number.isFinite(time)) throw Error('known_at 须含有效日期、秒和时区。');
  return time;
}

// Select editions before filtering. Hiding one must not make an old account
// current. Call current() again when delivering a rendered page.
export function relationshipView(relPath, options = {}) {
  const { rel_event_id: id, view_version: version, history, known_at: at } = options;
  const time = checkView(options);
  const { book, show, failed, current } = visibleEvents(relPath, options);
  if (book.warnings.length || failed) throw Error('共同经历或来源记录不完整，请先核对文件。');
  const events = [];
  const add = raw => {
    const item = show(raw);
    if (item) events.push(item);
  };
  const groups = nonEmpty(id) ? [[id, book.versions.get(id) ?? []]] : book.versions;
  for (const [key, raw] of groups) {
    if (!history && at === undefined && version === undefined) {
      add(book.latest.get(key));
      continue;
    }
    const list = at === undefined ? raw : prefixAt(raw, time);
    if (history) {
      for (const row of list) {
        if (version !== undefined && row.version > version) break;
        add(row);
      }
    } else if (version !== undefined) add(list.find(row => row.version === version));
    else if (list.length && !list.at(-1).history_only) {
      const next = raw[list.length];
      if (!next || (next.version === list.at(-1).version + 1 && recordedInstant(next.updated_at) > time))
        add(list.at(-1));
    }
  }
  return { events, current };
}

/** 默认只读当前说法。明确指定编号和版次才读旧版，仍要过今天的可见范围。 */
export function loadRelationshipEvents(relPath, options = {}) {
  checkView(options);
  try {
    const view = relationshipView(relPath, options);
    if (!view.current()) throw Error('共同经历或依据已变化，请重查。');
    return view.events;
  } catch (error) {
    if (options.strict) throw error;
    return [];
  }
}
