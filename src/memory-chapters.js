/**
 * 人生章节。只给日期候选，章名、说明与改动理由都由她写。
 * 旧章的区间、当时记录下来的名字和今天的名字是三件事。
 * chapters.jsonl 每次追加一版。看不清末版时不推举任何旧版。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { createVisibilityGate, loadSovereigntyForMemoryDir, visibilityStateCurrent } from './memory-sovereignty.js';
import { appendMemoryLine, readVersionedFile, recordBodyText, sourceVersion } from './memory-trace.js';
import { traceSource, archiveSource } from './memory-source-cache.js';
import { explicitInboxDomain } from './memory-tape-fields.js';
import { sliceHead } from './safe-text.js';
import { SECRET_TOKEN_RE, SENSITIVE_RE } from './sensitive.js';

export const CHAPTERS_FILE = 'chapters.jsonl';
export const CHAPTER_TITLE_MAX = 30;
export const CHAPTER_NOTE_MAX = 120;
export const CHAPTER_SILENCE_GAP_DAYS = 21;
export const CHAPTER_MIN_DAYS = 14;
const SELF_CONTEXT = Object.freeze({ channel: 'internal', origin: 'system' });
const DISPLAY = Object.freeze({ channel: 'external', origin: 'system' });
const DAY = 86_400_000;
const stamp = file => sourceVersion(file, { digest: true });
const fileOf = dir => path.join(dir, CHAPTERS_FILE);
const secret = new RegExp(SECRET_TOKEN_RE.source);
const printable = s => typeof s === 'string' && s.isWellFormed() &&
  !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069\ufffd]/u.test(s);
const clean = s => printable(s) && !!s.trim();
const iso = s => typeof s === 'string' && /^\d{4}-/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const fields = new Set(['schema_version', 'chapter_id', 'version', 'origin', 'status', 'title', 'note',
  'start_at', 'end_at', 'created_at', 'updated_at', 'start_day', 'end_day', 'end_exclusive_at',
  'change_reason', 'chapter_hash', 'previous_hash']);

export class ChapterError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const broken = () => new ChapterError('CHAPTER_UNVERIFIED', '有一部分章节或依据暂时无法核对。');
function ensure(ok, code, message) {
  if (!ok) throw code ? new ChapterError(code, message) : broken();
}

export function chapterDay(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function dayNumber(day) {
  if (typeof day !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(day)) return NaN;
  const value = Date.parse(day + 'T00:00:00.000Z');
  return Number.isFinite(value) && new Date(value).toISOString().startsWith(day) ? value / DAY : NaN;
}
const dayText = n => new Date(n * DAY).toISOString().slice(0, 10);

export function parseChapterDate(text) {
  if (typeof text !== 'string') return null;
  const m = /^([1-9]\d{3})-(\d{1,2})-(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d.getTime() : null;
}

function nextDay(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

// Day labels retain the writer's calendar even after moving time zones. The
// exclusive end instant accounts for short and long days. Legacy rows did
// not store a label. For them report the local conversion explicitly.
export const chapterStart = c => c.start_day ?? chapterDay(Date.parse(c.start_at));
export const chapterEnd = c => !c.end_at ? null : c.end_day ?? chapterDay(Date.parse(c.end_at));
export const chapterTime = c => c.updated_at ?? c.created_at;
const endTime = c => c.end_exclusive_at ? Date.parse(c.end_exclusive_at) : nextDay(Date.parse(c.end_at));
// Conversion for a closed query interval. This is calendar navigation
// only. It never assigns a record to an episode or confers read access.
export function chapterWindow(c, knownAt) {
  const range = { from: c.start_at };
  if (c.end_at) range.to = new Date(endTime(c) - 1).toISOString();
  if (knownAt !== undefined) range.knownAt = new Date(knownAt).toISOString();
  return range;
}
const spanOK = (text, at) => Math.abs(dayNumber(text) * DAY - Date.parse(at)) <= 14 * 3600_000;

function validate(row, prior) {
  ensure(row && row.schema_version === '2.1' && row.origin === 'her' && clean(row.chapter_id) &&
    /^[A-Za-z0-9_.:-]{1,120}$/.test(row.chapter_id) && ['active', 'retired'].includes(row.status) &&
    clean(row.title) && (row.note === undefined || clean(row.note)) &&
    (row.change_reason === undefined || clean(row.change_reason)) &&
    iso(row.created_at) && iso(row.start_at) && (row.end_at === null ||
      (iso(row.end_at) && row.end_at >= row.start_at)) &&
    Object.keys(row).every(k => fields.has(k)));
  ensure(row.version === (prior?.version ?? 0) + 1 && (prior ?
    (iso(row.updated_at) && row.created_at === prior.created_at) : row.updated_at === undefined));
  if (row.start_day !== undefined) ensure(spanOK(row.start_day, row.start_at));
  if (row.end_day !== undefined || row.end_exclusive_at !== undefined) {
    ensure(row.end_at && spanOK(row.end_day, row.end_at) && iso(row.end_exclusive_at) &&
      row.end_exclusive_at > row.end_at && spanOK(dayText(dayNumber(row.end_day) + 1), row.end_exclusive_at));
  }
  if (row.start_day && row.end_day) ensure(row.start_day <= row.end_day);
}

const sum = value => crypto.hash('sha256', JSON.stringify(value));
function step(state, row) {
  const id = row?.chapter_id, tail = state.latest.get(id);
  validate(row, tail);
  const previous = state.links.get(id) ?? null;
  const { chapter_hash, ...body } = row;
  if (chapter_hash !== undefined || row.previous_hash !== undefined || tail?.chapter_hash) {
    ensure(row.previous_hash === previous && chapter_hash === sum(body));
  }
  // Cover the whole older unsealed prefix when sealing its next revision.
  state.links.set(id, chapter_hash ?? sum([previous, row]));
  if (tail && chapterTime(tail) > chapterTime(row)) state.reversed.add(id);
  state.all.push(row);
  state.latest.set(id, row);
}

function readText(file, expected = stamp(file)) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) { ensure(!expected); return ''; }
  ensure(stat.isFile());
  return new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(file, expected));
}

export function readChapters(memoryDir) {
  try {
    const file = fileOf(memoryDir), key = stamp(file);
    const state = { ok: true, all: [], latest: new Map(), links: new Map(), reversed: new Set(), key };
    for (const line of readText(file, key).split(/\r?\n/)) {
      if (line.trim()) step(state, JSON.parse(line));
    }
    ensure(key === stamp(file));
    return state;
  } catch {
    return { ok: false, all: [], latest: new Map(), code: 'CHAPTER_UNVERIFIED' };
  }
}

function book(memoryDir) {
  const state = readChapters(memoryDir);
  ensure(state.ok);
  return state;
}

const sortStart = (a, b) => chapterStart(a).localeCompare(chapterStart(b));
export function activeChapters(memoryDir) {
  return [...book(memoryDir).latest.values()].filter(c => c.status === 'active').sort(sortStart);
}

// Optional time cutoff selects when a name, boundary or retirement was
// recorded. The calendar day selects what period the name describes.
export function chapterView(memoryDir, {
  id, knownAt, onDay, includeRetired = false, through, now = Date.now(),
} = {}) {
  const state = book(memoryDir);
  const filter = id !== undefined;
  const cutoff = knownAt ?? Infinity;
  ensure(knownAt === undefined || Number.isSafeInteger(knownAt));
  if (onDay !== undefined) ensure(!filter && Number.isFinite(dayNumber(onDay)));
  if (through !== undefined) ensure(filter && knownAt === undefined && Number.isSafeInteger(through) &&
    through > 0 && state.latest.get(id)?.version >= through);
  const reversed = filter ? state.reversed.has(id) : state.reversed.size !== 0;
  ensure(knownAt === undefined || !reversed, 'CHAPTER_TIME_ORDER', '章节的记录时间有倒退。请改按版次回看。');
  const selected = state.all.filter(c => (!filter || c.chapter_id === id) &&
    (through === undefined || c.version <= through) && Date.parse(chapterTime(c)) <= cutoff);
  const latest = new Map();
  for (const row of selected) latest.set(row.chapter_id, row);
  const horizon = chapterDay(Math.min(now, cutoff));
  const rows = filter ? selected : [...latest.values()].filter(c =>
    (includeRetired || c.status !== 'retired') &&
    (!onDay || (chapterStart(c) <= onDay && (chapterEnd(c) ?? horizon) >= onDay))).sort(sortStart);
  return { rows, reversed, key: state.key, current: () => state.key === stamp(fileOf(memoryDir)) };
}

// A result with only a day should not be placed at noon to test membership.
// In particular an open chapter already covers the morning of its first day.
export function chapterForDay(chapters, day, now = Date.now()) {
  if (!Number.isFinite(dayNumber(day))) return null;
  let found = null, width = Infinity;
  for (const c of chapters) {
    const start = chapterStart(c), end = chapterEnd(c) ?? chapterDay(now);
    if (c.status === 'retired' || day < start || day > end) continue;
    const days = dayNumber(end) - dayNumber(start);
    if (days < width) {
      found = c;
      width = days;
    }
  }
  return found;
}

/** Most specific period first. A tied choice is only for a short label. */
export function chapterAt(chapters, ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return null;
  let found = null, width = Infinity;
  for (const c of chapters) {
    const start = Date.parse(c.start_at);
    const end = c.end_at ? endTime(c) : now + 1;
    if (c.status !== 'retired' && start <= ms && ms < end && end - start < width) {
      found = c;
      width = end - start;
    }
  }
  return found;
}

function wording(text, name, limit, required = false) {
  if (required && (text === undefined || typeof text === 'string' && !text.trim()))
    throw new ChapterError('CHAPTER_NO_TITLE', '章节的名字只能由你来起。');
  ensure(printable(text) && [...text.trim()].length <= limit, 'CHAPTER_TEXT',
    name + '请用不超过 ' + limit + ' 字的单行文字。不会截短。');
  return text.trim();
}

function boundary(row, key, date) {
  if (key === 'end' && (date === '' || date === null)) {
    row.end_at = null;
    delete row.end_day;
    delete row.end_exclusive_at;
    return;
  }
  const ms = parseChapterDate(date);
  ensure(ms !== null, 'CHAPTER_BAD_DATE', '请用实际存在的日历日期，如 2030-08-01。');
  row[key + '_at'] = new Date(ms).toISOString();
  row[key + '_day'] = chapterDay(ms);
  if (key === 'end') row.end_exclusive_at = new Date(nextDay(ms)).toISOString();
}

function describe(row, note, reason) {
  if (note !== undefined) {
    const text = wording(note, '章节说明', CHAPTER_NOTE_MAX);
    if (text) row.note = text;
    else delete row.note;
  }
  // A section description can persist; a reason belongs to just this edit.
  delete row.change_reason;
  if (reason !== undefined) {
    const text = wording(reason, '本次理由', CHAPTER_NOTE_MAX);
    if (text) row.change_reason = text;
  }
  ensure(!row.end_at || (row.end_at >= row.start_at && chapterEnd(row) >= chapterStart(row)),
    'CHAPTER_BAD_RANGE', '结束不能早于开始。');
}

// Only memory_chapter writes in production, under the shared memory writer
// lock. Physical short writes are uncertain. Never rewrite the earlier rows.
function appendChapter(memoryDir, state, row) {
  const file = fileOf(memoryDir);
  row.previous_hash = state.links.get(row.chapter_id) ?? null;
  row.chapter_hash = sum(row);
  step(state, row);
  fs.mkdirSync(memoryDir, { recursive: true });
  ensure(stamp(file) === state.key);
  try {
    appendMemoryLine(file, row, { flush: !process.permission });
    const after = book(memoryDir);
    ensure(after.all.length === state.all.length && after.latest.get(row.chapter_id)?.chapter_hash === row.chapter_hash);
    return row;
  } catch {
    throw new ChapterError('CHAPTER_UNCERTAIN', '没有确认追加结果。请先回看原件，避免重复写入。');
  }
}

export function addChapter(memoryDir, { title, start, end = '', note, change_reason, now = Date.now() } = {}) {
  const state = book(memoryDir);
  const row = { schema_version: '2.1', chapter_id: 'ch_' + crypto.randomUUID(), version: 1,
    origin: 'her', status: 'active', title: wording(title, '章名', CHAPTER_TITLE_MAX, true),
    created_at: new Date(now).toISOString() };
  boundary(row, 'start', start);
  boundary(row, 'end', end);
  describe(row, note, change_reason);
  return appendChapter(memoryDir, state, row);
}

export function updateChapter(memoryDir, chapterId, {
  title, start, end, note, status, expected_version, change_reason, now = Date.now(),
} = {}) {
  const state = book(memoryDir);
  const cur = state.latest.get(chapterId);
  ensure(cur, 'CHAPTER_NOT_FOUND', '没有找到对应的章节。');
  ensure(expected_version === undefined || expected_version === cur.version,
    'CHAPTER_STALE', '章节已改版。请先看最新版，再决定怎么改。');
  ensure(cur.status !== 'retired' && (status === undefined || status === 'retired'),
    'CHAPTER_STATUS', '已放下的章节只保留历史。');
  const next = { ...cur, version: cur.version + 1, updated_at: new Date(now).toISOString() };
  delete next.chapter_hash;
  if (title !== undefined) next.title = wording(title, '章名', CHAPTER_TITLE_MAX, true);
  if (start !== undefined) boundary(next, 'start', start);
  if (end !== undefined) boundary(next, 'end', end);
  if (status !== undefined) next.status = status;
  describe(next, note, change_reason);
  return appendChapter(memoryDir, state, next);
}

// A date can count privately without the wording being a safe example.
// Count at most one copy of a same-day text across the three stores. Neither
// this grouping nor a gap is proof of one event, who wrote it, or silence.
function timeline(dir, now, gate) {
  const calendar = new Map();
  function add(record, ms, text, weight) {
    if (!Number.isFinite(ms) || ms > now || !gate.isVisible(record, SELF_CONTEXT) ||
        record.recalled || record.shielded || record.sensitive || record.purged || record.epistemic_degraded) return;
    const day = dayNumber(chapterDay(ms));
    if (!Number.isFinite(day)) return;
    const body = typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim() : '';
    if (!body) return;
    const identity = body.normalize('NFC').replace(/[。！？!?.]+$/u, '').trim();
    const key = day + '|' + (identity || body);
    const share = explicitInboxDomain(record) === 'shared_with_owner' && gate.isVisible(record, DISPLAY) &&
      printable(body) && !SENSITIVE_RE.test(body) && !secret.test(body);
    const existing = calendar.get(key);
    if (existing) {
      if (!share && explicitInboxDomain(record)) existing.text = '';
      return;
    }
    calendar.set(key, { ms, day, text: share ? body : '', weight: Number.isFinite(weight) ? weight : 0 });
  }
  const traces = traceSource(path.join(dir, 'traces.jsonl'));
  const archive = archiveSource(path.join(dir, 'memory-card-full.jsonl'));
  ensure(!traces?.incomplete && !archive?.incomplete);
  for (const r of traces?.rows ?? []) add(r, Date.parse(r.event_span?.start_at ?? r.created_at),
    recordBodyText(r), r.phenomenology?.salience_score ?? r.salience ?? 0.5);
  const file = path.join(dir, 'memory-card.json');
  const current = stamp(file);
  if (current) {
    const card = JSON.parse(readText(file, current));
    ensure(Array.isArray(card?.records));
    for (const r of card.records) add(r, Date.parse(r.createdAt), r.text, (r.herImportance ?? 40) / 100);
  }
  for (const r of archive?.rows ?? []) add(r, Date.parse(r.createdAt), r.text, 0.3);
  return [...calendar.values()].sort((a, b) => a.ms - b.ms);
}

// Only read dates from this file, never copy its words into a sample or title.
function milestoneDays(file, now, expected) {
  const days = new Set();
  for (const line of readText(file, expected).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    const value = m.at ?? m.date ?? m.createdAt;
    const ms = typeof value === 'number' ? value :
      typeof value === 'string' && value.length === 10 ? parseChapterDate(value) : Date.parse(value);
    if (Number.isFinite(ms) && ms <= now) days.add(dayNumber(chapterDay(ms)));
  }
  return [...days].sort((a, b) => a - b);
}

// Merge overlaps before measuring coverage. Two adjacent named chapters
// can cover more than half a period even if neither one alone does.
function coverage(chapters, today) {
  const ranges = [];
  for (const c of chapters) {
    const start = dayNumber(chapterStart(c)), end = c.end_at ? dayNumber(chapterEnd(c)) : today;
    const last = ranges.at(-1);
    if (last && last.end + 1 >= start) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }
  let first = 0;
  return (start, end) => {
    let overlap = 0;
    while (ranges[first]?.end < start) first++;
    for (let i = first; i < ranges.length && ranges[i].start <= end; i++) {
      const range = ranges[i];
      overlap += Math.max(0, Math.min(end, range.end) - Math.max(start, range.start) + 1);
    }
    return overlap * 2 >= end - start + 1;
  };
}

function segments(items, moments, chapters, today, memoryDir) {
  if (items.length < 5) return [];
  const covered = coverage(chapters, today);
  const result = [];
  let begin = 0, start = items[0].day, reason = 'start', milestone = 0;
  function finish(index, until) {
    const active = until === null;
    const end = until ?? today;
    if (index - begin < 3 || covered(start, end)) return;
    const inside = items.slice(begin, index);
    const samples = inside.filter(item => item.text.length >= 4)
      .sort((a, b) => b.weight - a.weight).slice(0, 2).sort((a, b) => a.ms - b.ms)
      .map(item => {
        const text = item.text;
        return dayText(item.day) + ' ' + (text.length > 36 ? sliceHead(text, 35) + '…' : text);
      });
    const start_at = dayText(start), end_at = active ? null : dayText(end);
    const candidate_id = 'cc_' + sum([path.resolve(memoryDir), start_at, end_at, reason]).slice(0, 24);
    result.push({ candidate_id, start_at, end_at, days: end - start + 1,
      days_active: new Set(inside.map(r => r.day)).size, ongoing: active, items: inside.length, reason, samples });
  }
  for (let i = 1; i < items.length; i++) {
    const day = items[i].day, prev = items[i - 1].day;
    if (day === prev) continue;
    let mark;
    while (moments[milestone] <= day) mark = moments[milestone++];
    const gap = day - prev >= CHAPTER_SILENCE_GAP_DAYS;
    const next = gap ? day : mark;
    if (next === undefined || next <= start || next <= prev) continue;
    // Do not stretch a short preceding fragment over weeks with no entries.
    const end = gap ? prev : next - 1;
    if (!gap && (end - start + 1 < CHAPTER_MIN_DAYS || i - begin < 3)) continue;
    if (end - start + 1 >= CHAPTER_MIN_DAYS) finish(i, end);
    begin = i;
    start = next;
    reason = gap ? 'silence_gap' : 'milestone';
  }
  finish(items.length, null);
  return result;
}

function candidates(memoryDir, now) {
  try {
    const events = path.join(path.dirname(memoryDir), 'life', 'milestones.jsonl');
    const state = loadSovereigntyForMemoryDir(memoryDir);
    ensure(!state.warnings?.length);
    const chapters = fileOf(memoryDir);
    const chapterVersion = stamp(chapters), eventVersion = stamp(events);
    const items = timeline(memoryDir, now, createVisibilityGate(state));
    const today = dayNumber(chapterDay(now));
    const list = segments(items, milestoneDays(events, now, eventVersion), activeChapters(memoryDir), today, memoryDir);
    ensure(stamp(chapters) === chapterVersion && stamp(events) === eventVersion && visibilityStateCurrent(state, memoryDir));
    return { list, age: items.length ? today - items[0].day : 0 };
  } catch { throw broken(); }
}

export function suggestChapterCandidates(memoryDir, { now = Date.now(), maxCandidates = 6 } = {}) {
  ensure(Number.isSafeInteger(maxCandidates) && maxCandidates > 0);
  return candidates(memoryDir, now).list.slice(-maxCandidates);
}

export const CHAPTER_ATTENTION_MIN_DAYS = 21;
export const CHAPTER_ATTENTION_MAX_DAYS = 60;
export function chapterAttentionThresholdDays(ageDays) {
  const age = Number(ageDays);
  if (!Number.isFinite(age) || age <= 0) return CHAPTER_ATTENTION_MAX_DAYS;
  return Math.min(CHAPTER_ATTENTION_MAX_DAYS, Math.max(CHAPTER_ATTENTION_MIN_DAYS, Math.floor(age / 2)));
}

// The prompt is optional. A bad ledger must not revive a stale suggestion.
export function chaptersNeedAttention(memoryDir, { now = Date.now() } = {}) {
  try {
    const { list, age } = candidates(memoryDir, now);
    const earliest = list[0]?.start_at;
    return !!earliest && dayNumber(chapterDay(now)) - dayNumber(earliest) >= chapterAttentionThresholdDays(age);
  } catch { return false; }
}
