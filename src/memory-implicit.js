/**
 * M2 只记录她主动写下的表达习惯、线索和特定情境的变化。
 * 习惯版本与情境各计自己的时间。找到了字样，不能据此判定当前感受。
 * 有明确来处的记录在每次读取、补充时重核那一版。不会后台录入、推断或注入。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readVersionedFile } from './memory-trace.js';
import { withMemoryWriterLock } from './memory-consolidate.js';
import { memoryReferenceReader, memoryReferenceKey, sourceVersion } from './memory-source-cache.js';
import { createVisibilityGate, loadSovereigntyForMemoryDir, receiptVersion, visibilityFingerprint,
  visibilityStateCurrent } from './memory-sovereignty.js';

export const ASSESSMENTS = Object.freeze(['caution', 'eased', 'comfort', 'unclear']);
export const triggerVersion = t => 1 + t.extinction_traces.length + (t.context_updates?.length ?? 0);
export const IMPLICIT_FILE = 'implicit-habits.json';
export const RESPONSE_TYPES = Object.freeze(['caution_boundary', 'comfort_anchor']);
const KEY_RE = /^[A-Za-z0-9_.\-\u4e00-\u9fa5]{1,40}$/;
const SAFE_ID_RE = /^[A-Za-z0-9_:.\-]{1,120}$/;
const INTERNAL = Object.freeze({ channel: 'internal', origin: 'system' });

function requireHer(origin, what) {
  if (origin !== 'her') throw new Error(`${what}：只有她能改（origin 必须是 her，收到 ${String(origin)}）`);
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function emptyDoc() {
  return { schema_version: '2.1', version: 0, updated_at: null, habits: {}, conditioning: [], history: [] };
}

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const words = value => nonEmpty(value) && value.isWellFormed();
const simple = value => typeof value === 'boolean' || Number.isFinite(value) ||
  (typeof value === 'string' && value.isWellFormed());
const habits = data => object(data) && Object.entries(data).every(([k, v]) => KEY_RE.test(k) && simple(v));
const stamp = file => sourceVersion(file, { digest: true });

export class ImplicitError extends Error {
  constructor(message) { super(message); this.code = 'IMPLICIT_INVALID'; }
}

function ensure(ok, why) {
  if (!ok) throw new ImplicitError(why);
}

function short(value, max, title, optional = false) {
  ensure(typeof value === 'string' && value.isWellFormed() && (optional || value.trim()) &&
    [...value.trim()].length <= max && !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(value.trim()),
  title + '请用' + (optional ? '不超过 ' : '1 到 ') + max + ' 字的单行文字。内容不会自动截短。');
  return value.trim();
}

// No replacement by an empty document when a previously stored field is broken.
// Earlier snapshots may have only a file timestamp. Preserve but do not reinterpret it.
function validate(doc) {
  const bad = '内隐记录结构不完整。请先核对原件。';
  ensure(object(doc) && doc.schema_version === '2.1' && habits(doc.habits) &&
    Number.isSafeInteger(doc.version) && doc.version >= 0 && Array.isArray(doc.conditioning) &&
    Array.isArray(doc.history) && doc.history.length === doc.version, bad);
  for (const [i, row] of doc.history.entries()) {
    ensure(object(row) && row.version === i && habits(row.habits), bad);
  }
  // Do not transfer a note or a rollback target to a different revision.
  // Old rows lack edit metadata. Never infer it from the global timestamp.
  for (let i = 0; i <= doc.version; i++) {
    const row = i === doc.version ? doc : doc.history[i];
    const edit = i === doc.version ? doc.habit_edit : row.edit;
    if (edit === undefined) continue;
    ensure(i > 0 && object(edit) && words(edit.at) && Number.isFinite(Date.parse(edit.at)) &&
      new Date(edit.at).toISOString() === edit.at, bad);
    const before = doc.history[i - 1].habits;
    let expected;
    if (edit.type === 'set') {
      ensure(words(edit.key) && KEY_RE.test(edit.key) && Object.hasOwn(row.habits, edit.key) &&
        (edit.note === undefined || words(edit.note)), bad);
      expected = { ...before, [edit.key]: row.habits[edit.key] };
    } else {
      ensure(edit.type === 'rollback' && Number.isSafeInteger(edit.target) && edit.target >= 0 && edit.target < i, bad);
      expected = doc.history[edit.target].habits;
    }
    ensure(Object.keys(expected).length === Object.keys(row.habits).length &&
      Object.keys(expected).every(k => Object.hasOwn(row.habits, k) && expected[k] === row.habits[k]), bad);
  }
  const ids = new Set();
  for (const t of doc.conditioning) {
    ensure(object(t) && words(t.trigger_id) && !ids.has(t.trigger_id) && t.origin === 'her' &&
      RESPONSE_TYPES.includes(t.response_type) && words(t.original_context) &&
      Array.isArray(t.cue_tags) && t.cue_tags.length && t.cue_tags.every(words) &&
      (t.source_trace_id == null || (words(t.source_trace_id) && SAFE_ID_RE.test(t.source_trace_id))) &&
      (t.source_key === undefined || (t.source_trace_id && words(t.source_key))) &&
      (t.note === undefined || (typeof t.note === 'string' && t.note.isWellFormed())) &&
      Array.isArray(t.extinction_traces) && t.extinction_traces.every(e =>
        object(e) && words(e.safe_context) && (e.relief_note === undefined ||
        (typeof e.relief_note === 'string' && e.relief_note.isWellFormed()))), bad);
    if (t.context_updates !== undefined) {
      ensure(Array.isArray(t.context_updates), bad);
      for (const [i, e] of t.context_updates.entries()) {
        ensure(object(e) && e.version === 2 + t.extinction_traces.length + i &&
          e.origin === 'her' && ASSESSMENTS.includes(e.assessment) && words(e.context) &&
          typeof e.note === 'string' && e.note.isWellFormed() &&
          words(e.at) && Number.isFinite(Date.parse(e.at)) && new Date(e.at).toISOString() === e.at, bad);
      }
    }
    ids.add(t.trigger_id);
  }
  return doc;
}

/** Raw storage reader for migration and isolated checks. Use inspectImplicit for a user-visible view. */
export function readImplicit(filePath, expected = stamp(filePath)) {
  const info = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!info) { ensure(!expected, '内隐记录已变。'); return emptyDoc(); }
  ensure(info.isFile(), '内隐记录路径异常。');
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(filePath, expected));
  return validate(JSON.parse(raw));
}

function fresh(file, version, access) {
  ensure(stamp(file) === version && (!access || access.current()),
    '读取过程中原件或权限有变。请重新核对。');
}

// The event lock also covers other processes using this writer. Recheck the
// source snapshot immediately before publishing. Never include body text in errors.
function update(file, change) {
  const guard = withMemoryWriterLock(path.dirname(file), () => {
    const version = stamp(file);
    const doc = readImplicit(file, version);
    let access;
    const result = change(doc, () => (access ??= sources(file)));
    validate(doc);
    const bytes = Buffer.from(JSON.stringify(doc, null, 2) + '\n', 'utf8');
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    let created = false;
    try {
      const fd = fs.openSync(tmp, 'wx', 0o600);
      created = true;
      try {
        fs.writeFileSync(fd, bytes);
        if (!process.permission) fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      ensure(fs.readFileSync(tmp).equals(bytes), '临时记录回读不一致，保留原件。');
      fresh(file, version, access);
      fs.renameSync(tmp, file);
      created = false;
      let confirmed = false;
      try { confirmed = fs.readFileSync(file).equals(bytes); } catch {}
      if (!confirmed) {
        const error = new ImplicitError('记录可能已经保存。');
        error.code = 'IMPLICIT_UNCERTAIN';
        throw error;
      }
      return result;
    } finally { if (created) fs.unlinkSync(tmp); }
  }, { owner: 'implicit' });
  ensure(guard.acquired, '记忆正在写入，请稍后再试。');
  return guard.result;
}

// Missing, ambiguous, shielded, recalled and superseded sources all yield
// the same non-answer. Never silently upgrade an old id into a sealed link.
function sources(file, snapshot) {
  const dir = path.dirname(file);
  const state = snapshot ?? loadSovereigntyForMemoryDir(dir);
  const inbox = receiptVersion(state, dir);
  ensure(inbox && visibilityStateCurrent(state, dir), '无法核对原件与当前权限。');
  const gate = createVisibilityGate(state);
  const lookup = memoryReferenceReader(dir, gate, INTERNAL);
  const keyFor = (id, options) => memoryReferenceKey(lookup(id, options));
  const visible = t => !t.source_trace_id || (!!t.source_key &&
    t.source_key === keyFor(t.source_trace_id, { key: t.source_key }));
  return { visible, keyFor, fingerprint: [inbox, visibilityFingerprint(state)],
    current: () => visibilityStateCurrent(state, dir) };
}

// Only habit_edit is a date and reason for THIS habit version. The document
// timestamp and last_note used to be shared with unrelated operations.
function changeHabit(doc, next, edit) {
  const now = new Date().toISOString();
  doc.history.push({ version: doc.version, habits: { ...doc.habits },
    at: doc.habit_edit?.at ?? doc.updated_at ?? now, ...(doc.habit_edit && { edit: doc.habit_edit }) });
  doc.habits = next;
  doc.version++;
  doc.habit_edit = { ...edit, at: now };
  doc.updated_at = now;
  if (edit.type === 'rollback') doc.last_note = '回到了第 ' + edit.target + ' 版';
  else if (edit.note) doc.last_note = edit.note;
  return doc;
}

export function updateImplicitHabit(filePath, { origin, key, value, note = '', expected_version } = {}) {
  requireHer(origin, 'updateImplicitHabit');
  ensure(words(key) && KEY_RE.test(key.trim()), '请给习惯一个简短的名字。');
  ensure(simple(value), '习惯的值只能是短文本、数字或布尔值。');
  const name = key.trim();
  const item = typeof value === 'string' ? short(value, 200, '习惯的值') : value;
  const why = short(note, 160, '备注', true);
  return update(filePath, doc => {
    if (expected_version !== undefined) checkVersion(expected_version, doc.version);
    return changeHabit(doc, { ...doc.habits, [name]: item },
      { type: 'set', key: name, ...(why && { note: why }) });
  });
}

export function rollbackImplicitHabit(filePath, { origin, targetVersion, expected_version } = {}) {
  requireHer(origin, 'rollbackImplicitHabit');
  ensure(Number.isSafeInteger(targetVersion) && targetVersion >= 0, '请给出习惯版次。');
  return update(filePath, doc => {
    if (expected_version !== undefined) checkVersion(expected_version, doc.version);
    const previous = targetVersion === doc.version ? doc : doc.history[targetVersion];
    ensure(previous, '没有第 ' + targetVersion + ' 版。');
    return changeHabit(doc, { ...previous.habits }, { type: 'rollback', target: targetVersion });
  });
}

const unavailable = '找不到可核对的标记或出处。请确认原件、版次和当前权限。';

export function recordAffectiveTrigger(filePath, {
  origin, trigger_id = '', cue_tags = [], original_context = '', response_type, note = '',
  source_trace_id = null, source_view,
} = {}) {
  requireHer(origin, 'recordAffectiveTrigger');
  ensure(RESPONSE_TYPES.includes(response_type), 'response_type 不合适。');
  ensure(Array.isArray(cue_tags) && cue_tags.length >= 1 && cue_tags.length <= 12, '请写 1 到 12 个线索。');
  const cues = Array.from(cue_tags, t => short(t, 80, '线索'));
  const context = short(original_context, 120, '原来的情境');
  const message = short(note, 160, '备注', true);
  ensure(source_trace_id === null || (words(source_trace_id) && SAFE_ID_RE.test(source_trace_id)), unavailable);
  ensure(source_view === undefined || (source_trace_id && ['card', 'archive'].includes(source_view)), unavailable);
  const id = trigger_id === '' ? 'tg_' + crypto.randomUUID() : trigger_id;
  ensure(words(id) && SAFE_ID_RE.test(id), '请核对触发器编号。');
  return update(filePath, (doc, access) => {
    ensure(!doc.conditioning.some(t => t.trigger_id === id), unavailable);
    const key = source_trace_id && access().keyFor(source_trace_id, { view: source_view });
    ensure(!source_trace_id || key, unavailable);
    const trigger = {
      trigger_id: id, origin: 'her', created_at: new Date().toISOString(), cue_tags: cues,
      original_context: context, response_type, note: message, source_trace_id,
      ...(key && { source_key: key }), extinction_traces: [],
    };
    doc.conditioning.push(trigger);
    doc.updated_at = trigger.created_at;
    return trigger;
  });
}

function checkVersion(expected, actual) {
  ensure(Number.isSafeInteger(expected) && expected === actual, '请先回看最新一版，确认后带上 expected_version。');
}

function reconsider(doc, t, expected, context, assessment, note) {
  const version = triggerVersion(t);
  checkVersion(expected, version);
  const at = new Date().toISOString();
  (t.context_updates ??= []).push({ version: version + 1, at, origin: 'her', context, assessment, note });
  doc.updated_at = at;
  return t;
}

// A new report can qualify, reverse or leave open any previous description.
// It never edits that description, its original wording or its evidence.
export function reassessContext(filePath, { origin, trigger_id, current_context, assessment,
  note = '', expected_version } = {}) {
  requireHer(origin, 'reassessContext');
  const context = short(current_context, 120, '这次情境');
  const reason = short(note, 160, '这次备注', true);
  ensure(ASSESSMENTS.includes(assessment), '请注明这次判断，尚未确定时可填 unclear。');
  return update(filePath, (doc, access) => {
    const t = doc.conditioning.find(item => item.trigger_id === trigger_id);
    ensure(t && (!t.source_trace_id || access().visible(t)), unavailable);
    return reconsider(doc, t, expected_version, context, assessment, reason);
  });
}

export function recordExtinctionTrace(filePath, { origin, trigger_id, safe_context = '', relief_note = '',
  expected_version } = {}) {
  requireHer(origin, 'recordExtinctionTrace');
  const context = short(safe_context, 120, '后来缓解的情境');
  const note = short(relief_note, 160, '备注', true);
  return update(filePath, (doc, access) => {
    const trigger = doc.conditioning.find(t => t.trigger_id === trigger_id);
    ensure(trigger && (!trigger.source_trace_id || access().visible(trigger)), '没有这个触发器，或暂时无法核对。');
    ensure(trigger.response_type === 'caution_boundary', '只给曾标为警觉的线索补充缓解记录。');
    // Keep existing relief rows byte-for-value. Once the newer sequence
    // starts, all assessments must append to it and name the head they saw.
    if (trigger.context_updates) return reconsider(doc, trigger, expected_version, context, 'eased', note);
    if (expected_version !== undefined) checkVersion(expected_version, triggerVersion(trigger));
    const trace = { safe_context: context, relief_note: note, at: new Date().toISOString() };
    trigger.extinction_traces.push(trace);
    doc.updated_at = trace.at;
    return trigger;
  });
}

// Text equality is still only a match to the description. Partial overlap
// could describe the opposite situation or somebody else's quoted account.
export function contextMatches(a, b) {
  return words(a) && words(b) && a.trim().normalize('NFC') === b.trim().normalize('NFC');
}

function evaluate(triggers, cues, current) {
  const marker = value => value.trim().normalize('NFC').toLowerCase();
  const named = new Set(cues.filter(words).map(marker));
  const context = marker(current);
  const out = [];
  for (const t of triggers) {
    const tags = t.cue_tags.map(marker);
    const explicit = tags.some(tag => named.has(tag));
    if (!explicit && !tags.some(tag => context.includes(tag))) continue;
    const emit = (status, context_match, note = t.note, version = 1) => out.push({
      trigger_id: t.trigger_id, initial_response_type: t.response_type,
      response_type: status === 'recorded_caution' || status === 'active_caution' ? 'caution_boundary' :
        status === 'recorded_comfort' || status === 'comfort_anchor' ? 'comfort_anchor' : null,
      status, context_match, version, latest_version: triggerVersion(t),
      renewal_warning: status === 'renewal_risk', note: note || '',
    });
    if (!explicit) {
      emit('mention_only', 'unknown', '只碰到线索字样，未确认它适用于当下。');
      continue;
    }
    const latest = t.context_updates?.findLast(e => contextMatches(current, e.context));
    if (latest) {
      emit('recorded_' + latest.assessment, 'recorded_update', latest.note, latest.version);
      continue;
    }
    const original = contextMatches(current, t.original_context);
    const relief = t.extinction_traces.findLastIndex(e => contextMatches(current, e.safe_context));
    // A later appraisal may reverse either initial tag. An unseen or absent
    // context does not inherit the tag or the note of a different situation.
    if (t.context_updates?.length && !original && relief < 0) {
      emit(context ? 'context_unverified' : 'context_missing', 'unknown',
        context ? '这次写法未出现在已注明的情境里。' : '没有提供当前情境，不能判断过去哪一笔适用。');
    } else if (t.response_type === 'comfort_anchor') {
      emit('comfort_anchor', original ? 'original' : 'unknown');
    } else if (!t.extinction_traces.length) {
      emit('active_caution', original ? 'original' : 'unknown');
    } else if (!context) {
      emit('context_missing', 'unknown', '没有提供当前情境，不能判断过去哪一笔适用。');
    } else if (relief >= 0) {
      emit('extinguished_in_safe_context', 'recorded_relief', t.extinction_traces[relief].relief_note ?? '', relief + 2);
    } else {
      const reason = original ? '描述与原记录相同，是否回到了当初的情境仍由你判断。' :
        '这次写法不在你觉得安全的情境原文中，实际是否相同还不清楚。';
      emit('renewal_risk', original ? 'original' : 'unknown',
        reason + (t.note ? '当时的记录为 ' + t.note : ''));
    }
  }
  return out;
}

// One read, one visibility gate and one cutoff for the list, the selected
// self-reports and their histories. No source bodies are copied into the view.
export function inspectImplicit(filePath, {
  cues = [], current_context = '', sovereigntyState, source_trace_id, source_view,
} = {}) {
  const version = stamp(filePath);
  const data = readImplicit(filePath, version);
  const access = sources(filePath, sovereigntyState);
  ensure(Array.isArray(cues) && cues.every(words) &&
    typeof current_context === 'string' && current_context.isWellFormed(), '请核对当下的线索与情境。');
  ensure(source_trace_id === undefined || (words(source_trace_id) && SAFE_ID_RE.test(source_trace_id)), unavailable);
  ensure(source_view === undefined || (source_trace_id && ['card', 'archive'].includes(source_view)), unavailable);
  const source = source_trace_id && access.keyFor(source_trace_id, { view: source_view });
  const conditioning = data.conditioning.filter(t => access.visible(t) &&
    (!source_trace_id || (source && t.source_trace_id === source_trace_id && t.source_key === source)));
  const evaluation = evaluate(conditioning, cues, current_context);
  const doc = { version: data.version, habits: data.habits, habit_edit: data.habit_edit,
    history: data.history, conditioning };
  const binding = crypto.hash('sha256', JSON.stringify([path.resolve(filePath), version, access.fingerprint,
    conditioning.map(t => [t.trigger_id, t.source_key])]));
  fresh(filePath, version, access);
  return { doc, evaluation, binding, current: () => fresh(filePath, version, access) };
}

// A deliberately smaller answer than inspect. Match one named cue and one
// recorded context. Absence, another context and an inaccessible dependency
// have the same output. The decision to revisit a story stays with the caller.
export function readImplicitSignal(filePath, { cues, current_context } = {}) {
  ensure(Array.isArray(cues) && cues.length === 1, '一次请明确给一条线索和一个情境。');
  const cue = short(cues[0], 80, '线索');
  const context = short(current_context, 120, '情境');
  const { doc, current } = inspectImplicit(filePath);
  const prior = new Set();
  for (const t of doc.conditioning) {
    if (!t.cue_tags.some(tag => contextMatches(tag, cue))) continue;
    const update = t.context_updates?.findLast(e => contextMatches(e.context, context));
    if (update) prior.add(update.assessment);
    else if (t.response_type === 'caution_boundary' &&
        t.extinction_traces.some(e => contextMatches(e.safe_context, context))) prior.add('eased');
    else if (contextMatches(t.original_context, context))
      prior.add(t.response_type === 'comfort_anchor' ? 'comfort' : 'caution');
  }
  current();
  return prior.size === 0 ? 'none' : prior.size === 1 ? prior.values().next().value : 'mixed';
}

export function evaluateContextTriggers(filePath, options) {
  return inspectImplicit(filePath, options).evaluation;
}
