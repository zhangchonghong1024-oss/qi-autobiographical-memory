// Read-only evidence selection. A retrieval rank never changes the account or its authority.
import { fields, projectTable, instant, KINDS, SPEAKERS, FRAMES, pending, within } from './ledger.mjs';
import { revisit, prepareQuestions, speechScanner, neighborWindowMs, entryChecks } from './revisit.mjs';
import { compareWording } from './wording.mjs';
import { sentenceSelections } from './sentences.mjs';

const requestKeys = new Set(['scope', 'knownAt', 'from', 'to', 'speaker', 'kind', 'mode', 'cues',
  'episode', 'id', 'limit', 'offset', 'clock', 'favor', 'checks', 'since', 'parts', 'unit', 'offsetMinutes', 'basisFrame', 'currentOnly', 'across', 'sameEntry', 'direction', 'sameSentence', 'verbatim']);
const common = new Set(['mode', 'scope', 'knownAt', 'limit', 'offset', 'parts', 'currentOnly', 'sameSentence']);
function check(ok) {
  if (!ok) throw Object.assign(new TypeError('Invalid recall request.'), { code: 'QUERY' });
}
const clean = (s, min = 1, max = 160) => typeof s === 'string' && s.length <= 2 * max &&
  s.trim() === s && s.isWellFormed() && [...s].length >= min && [...s].length <= max &&
  !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(s);
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const order = (a, b) => cmp(b.recordedAt, a.recordedAt) || cmp(a.id, b.id);

// Copy only JSON data properties. Query arrays are small and must be dense.
// A getter or a custom iterator must not change the question mid-read.
function list(value) {
  check(Array.isArray(value) && value.length <= 8 && Object.getPrototypeOf(value) === Array.prototype &&
    Reflect.ownKeys(value).length === value.length + 1);
  const copy = [];
  for (let i = 0; i < value.length; i++) {
    const part = Object.getOwnPropertyDescriptor(value, i);
    check(part?.enumerable && Object.hasOwn(part, 'value'));
    copy.push(part.value);
  }
  return copy;
}

// Only an explicit long-form lookup may fold whitespace. Never shorten a
// retelling silently, change a stored body, or spend this budget per part.
function retelling(text, verbatim) {
  check(typeof text === 'string' && text.length <= 8192 && text.isWellFormed() && [...text].length <= 4096 &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(text));
  if (verbatim) {
    check(text.trim());
    return text;
  }
  const cue = text.trim().replace(/\s+/gu, ' ');
  check(clean(cue, 2, 4096));
  return cue;
}

function request(input, part = false, currentOnly) {
  check(input && typeof input === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(input)));
  const opts = Object.create(null);
  for (const k of Reflect.ownKeys(input)) {
    const field = Object.getOwnPropertyDescriptor(input, k);
    check(requestKeys.has(k) && field?.enumerable && Object.hasOwn(field, 'value'));
    const value = field.value;
    opts[k] = (k === 'cues' || k === 'checks') && value !== undefined ? list(value) : value;
  }
  if (Object.hasOwn(opts, 'verbatim')) {
    check(!part && opts.mode === 'retell' && opts.verbatim === true &&
      (opts.kind === undefined || opts.kind === 'speech') &&
      (opts.currentOnly === undefined || opts.currentOnly === true) &&
      !['checks', 'favor', 'across', 'sameEntry'].some(k => Object.hasOwn(opts, k)));
    opts.kind = 'speech';
    opts.currentOnly = true;
  }
  const { speaker, kind, id, episode, offset = 0, cues, basisFrame } = opts;
  const retell = opts.mode === 'retell';
  const rawRetelling = retell && !opts.checks ? cues?.[0] : null;
  const mode = retell ? 'revisit' : opts.mode === undefined ? 'find' : opts.mode;
  const centered = mode === 'timeline' && id !== undefined;
  const { limit = mode === 'context' || centered ? contextRadius * 2 + 1 : part || mode === 'compare' ? 8 : 6 } = opts;
  check(['find', 'explore', 'revisit', 'trace', 'basis', 'follow', 'changes', 'review', 'timeline', 'compare', 'calendar', 'context', 'standing'].includes(mode) && Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 &&
    Number.isSafeInteger(offset) && offset >= 0 && offset < 1e9);
  if (Object.hasOwn(opts, 'direction')) check(centered && (opts.direction === 'before' || opts.direction === 'after'));
  if (centered) {
    check(!part && clean(id, 1, 512) && opts.clock === 'recorded' &&
      Object.keys(opts).every(k => ['scope', 'mode', 'knownAt', 'id', 'clock', 'offset', 'limit', 'direction'].includes(k)));
    return { opts, mode, offset, limit, id, centered };
  }
  if (mode === 'standing') {
    check(!part && Object.keys(opts).every(k => ['scope', 'mode', 'knownAt', 'cues', 'offset', 'limit'].includes(k)));
    check(cues?.length >= 1 && cues.length <= 4 && new Set(cues).size === cues.length &&
      cues.every(word => clean(word, 2, 96)));
    return { opts, mode, offset, limit, cues };
  }
  if (part) check(!retell && ['find', 'revisit'].includes(mode) &&
    Object.keys(opts).every(k => k === 'mode' || !common.has(k)));
  if (part) opts.currentOnly = currentOnly;
  if (opts.currentOnly !== undefined) check(typeof opts.currentOnly === 'boolean' &&
    ['find', 'explore', 'revisit', 'timeline', 'calendar', 'compare'].includes(mode));
  if (Object.hasOwn(opts, 'across')) check(!part && mode === 'revisit' && typeof opts.across === 'boolean' &&
    episode === undefined && (kind === undefined || kind === 'speech'));
  if (Object.hasOwn(opts, 'sameSentence')) check(!part && mode === 'compare' && opts.sameSentence === true);
  if (mode === 'compare') {
    check(Object.keys(opts).every(k => common.has(k)));
    const parts = list(opts.parts);
    check(parts.length >= 2 && parts.length <= 4);
    const questions = parts.map(value => request(value, true, opts.currentOnly));
    if (opts.sameSentence) check(questions.every(p => p.mode === 'find' && p.cues.length >= 2 && p.cues.length <= 4));
    return { opts, mode, offset, limit, parts: questions };
  }
  check(!Object.hasOwn(opts, 'parts'));
  if (basisFrame !== undefined) check(FRAMES.includes(basisFrame) &&
    ['find', 'explore', 'revisit', 'review', 'timeline', 'calendar'].includes(mode));
  check((speaker === undefined || SPEAKERS.includes(speaker)) && (kind === undefined || KINDS.includes(kind)) &&
    (episode === undefined || clean(episode)));
  if (mode !== 'changes') check(opts.since === undefined);
  if (opts.checks !== undefined) {
    check(mode === 'revisit' && Array.isArray(opts.checks) && opts.checks.length >= 1 && opts.checks.length <= 4);
    for (const text of opts.checks) check(clean(text, 1, 48));
    check(new Set(opts.checks).size === opts.checks.length);
  }
  if (Object.hasOwn(opts, 'sameEntry')) check(!part && mode === 'revisit' && opts.checks &&
    typeof opts.sameEntry === 'boolean' && (!opts.sameEntry || (opts.favor === undefined && !Object.hasOwn(opts, 'across'))));
  if (opts.favor !== undefined) check(mode === 'revisit' && !speaker &&
    ['self', 'other'].includes(opts.favor));
  if (opts.clock !== undefined) check(['recorded', 'occurred'].includes(opts.clock) &&
    (opts.from !== undefined || opts.to !== undefined || mode === 'timeline' || mode === 'calendar'));
  if (mode === 'calendar') {
    check(opts.clock !== undefined && Number.isSafeInteger(opts.offsetMinutes) && Math.abs(opts.offsetMinutes) <= 840 &&
      ['year', 'month', 'day', 'hour', 'entry'].includes(opts.unit));
  } else check(opts.unit === undefined && opts.offsetMinutes === undefined);
  if (mode === 'changes') {
    check(opts.since !== undefined && cues === undefined && opts.from === undefined && opts.to === undefined &&
      episode === undefined && (id === undefined || (clean(id, 1, 512) && speaker === undefined && kind === undefined)));
    check(opts.knownAt === undefined || instant(opts.since) <= instant(opts.knownAt));
  } else if (mode === 'calendar') {
    check(id === undefined);
    if (cues !== undefined) check(cues.length && new Set(cues).size === cues.length &&
      cues.every(word => clean(word, 2, 96)));
  } else if (mode === 'timeline' && cues !== undefined) {
    check(id === undefined && opts.clock === 'recorded' && cues.length >= 2 && cues.length <= 4 &&
      new Set(cues).size === cues.length && cues.every(word => clean(word, 2, 96)) &&
      Object.keys(opts).every(k => ['scope', 'mode', 'knownAt', 'cues', 'clock', 'from', 'to',
        'speaker', 'limit', 'offset', 'basisFrame'].includes(k)));
  } else if (mode === 'timeline') {
    check(cues === undefined && id === undefined &&
      (episode !== undefined || (opts.from !== undefined && opts.to !== undefined && opts.clock !== undefined)));
  } else if (mode === 'review') {
    check(id === undefined && cues === undefined);
  } else if (mode === 'trace' || mode === 'basis' || mode === 'follow' || mode === 'context') {
    check(clean(id, 1, 512) && cues === undefined && speaker === undefined && kind === undefined &&
      episode === undefined && opts.from === undefined && opts.to === undefined);
  } else if (mode === 'revisit') {
    check(id === undefined && Array.isArray(cues) && cues.length === 1);
    if (retell) cues[0] = retelling(cues[0], opts.verbatim);
    else check(clean(cues[0], 2, 384));
  } else {
    check(id === undefined && Array.isArray(cues) && cues.length && cues.length <= 8);
    for (const word of cues) check(clean(word, 2, 96));
    check(new Set(cues).size === cues.length);
  }
  const lo = opts.from === undefined ? -Infinity : instant(opts.from);
  const hi = opts.to === undefined ? Infinity : instant(opts.to);
  check(lo <= hi);
  if (mode === 'calendar' && ['hour', 'entry'].includes(opts.unit)) check(Number.isFinite(lo) && Number.isFinite(hi) &&
    dayAt(lo, opts.offsetMinutes) === dayAt(hi, opts.offsetMinutes));
  const clock = opts.clock === 'recorded' || (mode === 'timeline' && !opts.clock) ? 'recordedAt' : 'occurredAt';
  return { opts, mode, id, limit, offset, cues, rawRetelling, clock, eligible(r) {
    if (!within(r, opts)) return false;
    if (speaker !== undefined && speaker !== r.speaker || kind !== undefined && kind !== r.kind ||
        episode !== undefined && episode !== r.episode) return false;
    if (mode === 'calendar' && r[clock] === null) return false;
    if (lo === -Infinity && hi === Infinity && mode !== 'timeline') return true;
    const t = r[clock] === null ? null : Date.parse(r[clock]);
    return t !== null && t >= lo && t <= hi;
  } };
}

// Each cue has a location. Crossing a turn is allowed only along one explicit reply.
// Even within the same episode, two unrelated lines must not be joined.
function locate(row, word) {
  const index = row.text.indexOf(word);
  if (index !== -1) return { id: row.id, field: 'text', start: index, end: index + word.length };
  const cue = row.cues.findIndex(c => c.includes(word));
  if (cue === -1) return null;
  const start = row.cues[cue].indexOf(word);
  return { id: row.id, field: 'cues', cue, start, end: start + word.length };
}

function exact(r, cues, byId, opts) {
  const locations = cues.map(c => locate(r, c));
  if (locations.every(Boolean)) return { via: locations.every(l => l.field === 'text') ? 'text' : 'cue', locations };
  if (!r.replyTo || !locations.some(Boolean)) return null;
  const prior = byId.get(r.replyTo);
  if (!prior || !within(prior, opts) || cues.every(c => locate(prior, c))) return null;
  const paired = locations.map((l, i) => l || locate(prior, cues[i]));
  return paired.every(Boolean) ? { via: 'reply', locations: paired } : null;
}

// Suggestions never add evidence edges. For continuous text use adjacent
// characters. Also keep whole alphabetic words so "light" does not rank behind
// a paragraph with "flight" and several unrelated fragments. All statistics
// come from this request's already-authorized candidates only.
// High-frequency question framing is a weak retrieval signal. Keep negations
// and number words. This applies to exploration only, never to exact lookup.
const framing = new Set(('a an the am are did do does had has have how is it she he their they them ' +
  'him her his in on with of for as and by to at was were what when where which who whom whose why ' +
  'can could would will may might from about that this').split(' '));
function features(text, add, pairs, words = true) {
  const input = text.normalize('NFKC').toLowerCase();
  let n = 0;
  for (const match of input.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (framing.has(match[0])) continue;
    if (pairs) n += pairs(match[0]);
    else {
      let last = '';
      for (const char of match[0]) {
        if (last) { add(last + char); n++; }
        last = char;
      }
    }
    if (!words) continue;
    for (const [word] of match[0].matchAll(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]{2,}/gu)) {
      add(':' + word);
    }
  }
  return n;
}

// Internal adapter. Omitted speech can affect count, length and term
// frequencies. No notes or links may be synthesized by this plan.
export const speechPlan = parts => speechScanner(parts, features);

function suggestions(candidates, cues, omitted) {
  const sets = cues.map(cue => {
    const set = new Set();
    features(cue, g => set.add(g));
    return set;
  });
  if (sets.some(s => !s.size)) return [];
  const vocabulary = new Set(sets.flatMap(s => [...s]));
  const grams = [...vocabulary].filter(t => !t.startsWith(':')).length;
  const freq = new Map(omitted?.df), matches = [];
  let length = 0;
  for (const r of candidates) {
    const terms = new Map();
    const add = t => {
      if (vocabulary.has(t)) terms.set(t, (terms.get(t) || 0) + 1);
    };
    let size = features(r.text, add);
    for (const cue of r.cues) size += features(cue, add);
    length += size;
    if (!terms.size) continue;
    for (const term of terms.keys()) freq.set(term, (freq.get(term) || 0) + 1);
    if (sets.every(set => [...set].some(g => terms.has(g)))) matches.push({ r, terms, size });
  }
  const count = candidates.length + (omitted?.count || 0);
  const mean = Math.max(1, (length + (omitted?.size || 0)) / count);
  const ranked = [];
  const oneCue = sets.length === 1;
  const rareHan = /^\p{Script=Han}{2}$/u;
  for (const { r, terms, size } of matches) {
    const full = cues.every(c => locate(r, c));
    let overlap = 0, shared = 0, anchor = false;
    // BM25 length correction and saturating term frequency, with a separate
    // weight for entire words. Overlap is only a rank within this view.
    const norm = 1.2 * (0.3 + 0.7 * size / mean);
    const parts = new Set();
    for (const [t, tf] of terms) {
      const word = t.startsWith(':');
      // One distinctive two-character Chinese term can be the only link
      // between a question and a short reply. Do not relax an AND query.
      if (word && t.length >= 4 || oneCue && count >= 10 && rareHan.test(t) &&
          freq.get(t) <= Math.max(1, count * 0.05)) anchor = true;
      if (!word) shared++;
      const idf = Math.log((count + 1) / ((freq.get(t) || 0) + 0.5));
      overlap += idf * tf * 2.2 / (tf + norm) * (word ? 8 : 1);
      parts.add(word ? t.slice(1) : t);
    }
    if (!full && !anchor && (shared < Math.min(2, grams) || shared < grams * 0.25)) continue;
    ranked.push({ r, via: 'suggestion', terms: [...parts].sort(), rank: Number(full), overlap });
  }
  return ranked.sort((a, b) => b.rank - a.rank || b.overlap - a.overlap || order(a.r, b.r));
}

function lineage(id, byId, next) {
  let r = byId.get(id);
  if (!r) return [];
  while (r.revises) r = byId.get(r.revises);
  const history = [];
  for (; r; r = next.get(r.id)) history.push({ r, via: 'revision' });
  return history;
}

// Revisit only the stated basis of an entry. A shared topic, similar time or a
// later reply does not join the path. Each source appears once, even in a diamond.
// Anchor first, then parents breadth-first. Link fields preserve edge direction.
function basis(id, byId) {
  if (!byId.has(id)) return [];
  const seen = new Set([id]);
  const trail = [{ r: byId.get(id), via: 'anchor', depth: 0 }];
  for (let i = 0; i < trail.length; i++) {
    const { r, depth } = trail[i];
    for (const ref of [r.replyTo, ...(r.quotes ?? []), r.revises, ...r.sources]) {
      if (!ref || seen.has(ref)) continue;
      seen.add(ref);
      trail.push({ r: byId.get(ref), via: 'basis', depth: depth + 1 });
    }
  }
  return trail;
}

// The graph points from records to earlier material. A follow-up search
// reverses the approved links for this call only. Two separate walks make
// "was referred to" distinguishable from "declared as a basis at every step".
function follow(id, rows, byId) {
  if (!byId.has(id)) return [];
  const children = new Map();
  function link(r, parent, relation) {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push({ r, relation });
  }
  for (const r of rows) {
    if (r.replyTo) link(r, r.replyTo, 'reply');
    if (r.quotes) for (const parent of r.quotes) link(r, parent, 'quote');
    if (r.revises) link(r, r.revises, 'revision');
    for (const parent of r.sources) link(r, parent, 'source');
  }
  function distances(basisOnly) {
    const depth = new Map([[id, 0]]);
    for (const [parent, d] of depth) {
      const next = children.get(parent);
      if (!next) continue;
      for (const { r, relation } of next) {
        if (basisOnly && relation !== 'source' || depth.has(r.id)) continue;
        depth.set(r.id, d + 1);
      }
    }
    return depth;
  }
  const any = distances(false), bySource = distances(true), out = [];
  for (const [key, depth] of any) {
    const r = byId.get(key);
    if (!depth) { out.push({ r, via: 'anchor', depth }); continue; }
    // Keep all reachable parent links, including converging paths of
    // different lengths. A reply, quote or revision cannot confer sourceDepth.
    const links = [];
    function from(parent, relation) {
      if (any.has(parent)) links.push({ id: parent, relation });
    }
    if (r.replyTo) from(r.replyTo, 'reply');
    if (r.quotes) for (const ref of r.quotes) from(ref, 'quote');
    if (r.revises) from(r.revises, 'revision');
    for (const ref of r.sources) from(ref, 'source');
    out.push({ r, via: 'follow', depth, links, sourceDepth: bySource.get(key) ?? null });
  }
  return out.sort((a, b) => a.depth - b.depth || cmp(a.r.recordedAt, b.r.recordedAt) || cmp(a.r.id, b.r.id));
}

// A revision is an event, including when it returns to an older wording.
// A source revision can trigger a review without altering any later wording.
// This walks the already visible graph; no query revives a hidden successor.
function changes(since, focus, rows, byId, next, eligible) {
  if (focus !== undefined && !byId.has(focus)) return [];
  const wanted = focus && new Set(lineage(focus, byId, next).map(x => x.r.id));
  const include = r => wanted ? wanted.has(r.id) : eligible(r);
  const events = [], users = new Map(), updates = [];
  for (const r of rows) {
    for (const id of r.sources) {
      if (!users.has(id)) users.set(id, []);
      users.get(id).push(r);
    }
    if (r.revises) continue;
    let previous, number = 0, changed;
    for (let v = r; v; v = next.get(v.id)) {
      number++;
      if (v.recordedAt > since) {
        if (include(v)) {
          const change = { number, at: v.recordedAt, root: r.id };
          if (previous) {
            change.fields = ['text', 'occurredAt', 'episode', 'review', 'replyTo', 'quotes', 'cues', 'sources', 'frame', 'link']
              .filter(k => JSON.stringify(previous[k]) !== JSON.stringify(v[k]));
          }
          events.push({ r: v, via: previous ? 'step' : v.occurredAt && v.occurredAt <= since ? 'late' : 'entry',
            change, previous });
        }
        if (previous) changed = v;
      }
      previous = v;
    }
    // A current record written before the start can still rely on any
    // earlier version of this source. Show one verifiable route back.
    if (changed) updates.push({ root: r, changed });
  }
  if (users.size && updates.length) {
    updates.sort((a, b) => order(a.changed, b.changed));
    const queue = [], seen = new Set();
    for (const { root, changed } of updates) {
      for (let v = root; v && v.recordedAt <= since; v = next.get(v.id)) {
        if (users.has(v.id)) queue.push({ r: v, corrected: changed, source: v.id, depth: 0 });
      }
    }
    // Propagate only along declared premises, never through reply, version,
    // quotation or proximity. A closer example takes precedence.
    for (let i = 0; i < queue.length; i++) {
      const { r, corrected, source, depth } = queue[i];
      for (const user of users.get(r.id) ?? []) {
        if (user.recordedAt > since || seen.has(user.id)) continue;
        seen.add(user.id);
        if (user.current && include(user)) events.push({ r: user, via: 'recheck', depth: depth + 1,
          change: { at: corrected.recordedAt, source, corrected: corrected.id } });
        if (users.has(user.id)) queue.push({ r: user, corrected, source, depth: depth + 1 });
      }
    }
  }
  return events.sort(({ change: a, r: x }, { change: b, r: y }) => cmp(a.at, b.at) ||
    Number(!a.number) - Number(!b.number) || cmp(a.root, b.root) ||
    (a.number ?? 0) - (b.number ?? 0) || cmp(x.id, y.id));
}

// Interleave separate questions in one authorized snapshot. This is a
// bounded view, never an assertion that two events are related. A rank,
// neighbor or literal from one question must not satisfy another.
function compareParts({ parts, mode, limit, offset }, select, byId) {
  const pages = parts.map(select);
  const summary = pages.map((p, i) => ({
    part: i + 1, mode: p.mode, total: p.total, considered: p.matches.length,
    ...(p.inspection && { inspection: p.inspection }), ...(p.alignment && { alignment: p.alignment }),
  }));
  const distinct = new Map();
  for (let i = 0; i < 8; i++) {
    for (const [index, page] of pages.entries()) {
      const hit = page.matches[i];
      if (!hit) continue;
      const { id, via, question, revision, locations, terms, observed, neighbors, proximity, sentence } = hit;
      if (!distinct.has(id)) distinct.set(id, { ...byId.get(id), via: 'comparison',
        ...(question && { question }), ...(revision !== undefined && { revision }), hits: [] });
      distinct.get(id).hits.push({ part: index + 1, rank: i + 1, via,
        ...(locations && { locations }), ...(terms && { terms }),
        ...(observed && { observed }), ...(neighbors && { neighbors }), ...(proximity && { proximity }), ...(sentence && { sentence }) });
    }
  }
  const total = distinct.size;
  check(!offset || offset < total);
  const matches = [...distinct.values()].slice(offset, offset + limit);
  const nextOffset = offset + matches.length < total ? offset + matches.length : null;
  const partial = offset > 0 || nextOffset !== null || pages.some(p => p.status !== 'ok');
  return { mode, parts: summary, total, offset, nextOffset, matches,
    status: !total ? 'none' : partial ? 'partial' : 'ok' };
}

// An entry can have two dates and the recording can also be revised. Count
// entries (including each revision), never "lives", experiences, or messages
// that might have existed. The unexpanded periods contain no text or row ids.
// The host supplies a fixed offset, not the viewer's mutable local time zone.
const dayAt = (ms, offset) => Math.floor((ms + offset * 60_000) / 86_400_000);
const hourAt = (ms, offset) => Math.floor((ms + offset * 60_000) / 3_600_000);

// Convert a verified instant, never words in a passage, to an inclusive
// interval on the selected local day. No system time zone or DST rules.
export function calendarBounds(when, offsetMinutes, hour) {
  check(Number.isSafeInteger(offsetMinutes) && Math.abs(offsetMinutes) <= 840 &&
    (hour === undefined || (Number.isSafeInteger(hour) && hour >= 0 && hour < 24)));
  const day = dayAt(instant(when), offsetMinutes) * 86_400_000;
  const lo = day - offsetMinutes * 60_000 + (hour ?? 0) * 3_600_000;
  const span = hour === undefined ? 86_400_000 : 3_600_000;
  const from = new Date(lo).toISOString(), to = new Date(lo + span - 1).toISOString();
  check(new Date(day).toISOString().length === 24 && from.length === 24 && to.length === 24);
  return { from, to };
}

function calendar(query, rows, speechDates) {
  const { opts, eligible, clock, offset, limit } = query;
  const { unit, offsetMinutes } = opts;
  const hourly = unit === 'hour';
  const buckets = new Map(), periods = new Map(), detail = [];
  const base = { mode: 'calendar', clock: opts.clock, unit, offsetMinutes };
  let entries = 0;
  function include(r) {
    if (!eligible(r)) return;
    if (unit === 'entry') {
      detail.push(r);
      return;
    }
    const time = r[clock], ms = Date.parse(time), day = dayAt(ms, offsetMinutes);
    const bucket = hourly ? hourAt(ms, offsetMinutes) : day;
    let group = buckets.get(bucket);
    if (!group) {
      const stamp = new Date(bucket * (hourly ? 3_600_000 : 86_400_000)).toISOString();
      check(stamp.length === 24);
      const period = stamp.slice(0, hourly ? 13 : unit === 'year' ? 4 : unit === 'month' ? 7 : 10);
      group = periods.get(period);
      if (!group) {
        // Inclusive limits refer only to the first and last matching items.
        group = { period, from: time, to: time, entries: 0, activeDays: 0,
          noOccurrence: 0, otherDay: 0, historical: 0, review: 0 };
        periods.set(period, group);
      }
      if (hourly) group.otherHour = 0;
      buckets.set(bucket, group);
      group.activeDays++;
    }
    entries++;
    group.entries++;
    if (time < group.from) group.from = time;
    if (time > group.to) group.to = time;
    if (!r.current) group.historical++;
    else if (pending(r)) group.review++;
    if (r.occurredAt === null) group.noOccurrence++;
    else if (r.recordedAt !== r.occurredAt) {
      const other = Date.parse(clock === 'recordedAt' ? r.occurredAt : r.recordedAt);
      if (dayAt(other, offsetMinutes) !== day) group.otherDay++;
      if (hourly && hourAt(other, offsetMinutes) !== bucket) group.otherHour++;
    }
  }
  for (const r of rows) if (!opts.cues || opts.cues.every(c => r.text.includes(c))) include(r);
  if (speechDates) {
    const cutoff = opts.knownAt === undefined ? null : new Date(instant(opts.knownAt)).toISOString();
    // The host checked the literal cues before discarding the speech texts.
    // Do not trust the host for kind, revision or review information here.
    for (const { speaker, recordedAt, occurredAt } of speechDates) {
      check(recordedAt.length === 24 && (speaker === 'self' || speaker === 'other'));
      if (!cutoff || recordedAt <= cutoff)
        include({ speaker, recordedAt, occurredAt, kind: 'speech', current: true });
    }
  }
  const total = unit === 'entry' ? detail.length : periods.size;
  check(!offset || offset < total);
  const nextOffset = offset + limit < total ? offset + limit : null;
  const status = !total ? 'none' : nextOffset !== null || offset ? 'partial' : 'ok';
  const res = { ...base, total, offset, nextOffset, status };
  if (unit === 'entry') {
    // Context outside the chosen day may still be an explicit premise. Do
    // not bring its body into this view. Inspect it separately through basis.
    detail.sort((a, b) => cmp(a[clock], b[clock]) || cmp(a.id, b.id));
    return { ...res, matches: detail.slice(offset, offset + limit).map(r => ({ ...r, via: clock })) };
  }
  const sorted = [...periods.values()].sort((a, b) => cmp(a.period, b.period));
  // An hourly query must be bounded to one local day, even when paginated.
  const activeDays = hourly ? Number(entries > 0) : buckets.size;
  return { ...res, entries, activeDays, periods: sorted.slice(offset, offset + limit) };
}

// Internal adapter for coarse counts only. The caller has already resolved
// identities, all dependencies and visibility for standalone speech. It
// cannot link to or replace ledger entries. Recheck the knowledge horizon.
// A count must never be used as a source for a quotation or receipt.
export function calendarSummary(records, input, speech) {
  const query = request(input);
  const { scope, knownAt, unit } = query.opts;
  check(query.mode === 'calendar' && unit !== 'entry' && query.opts.episode === undefined);
  const byId = projectTable(records, knownAt === undefined ? { scope } : { scope, knownAt });
  check(Array.isArray(speech));
  return calendar(query, byId.values(), speech);
}

// Look up an old expression without treating an old version as a current
// position. A missing field cannot be borrowed from a different version.
const places = ['text', 'cue', 'split', 'history'];
// Enumerate the actual lines counted by inspection.together, including
// lines with no lexical score. Never attach an unchecked parent's body
// or a different version as though it, too, contained all the markers.
function checkedPage({ opts, eligible, offset, limit }, byId) {
  const test = opts.verbatim ? { matches: r => r.text === opts.cues[0] } : entryChecks(opts.cues[0], opts.checks);
  const rows = [];
  let current = 0;
  for (const row of byId.values()) {
    if (!eligible(row) || !test.matches(row)) continue;
    rows.push(row);
    if (row.current) current++;
  }
  rows.sort(order);
  const total = rows.length;
  check(!offset || offset < total);
  const matches = rows.slice(offset, offset + limit).map(r => opts.verbatim ? { ...r, via: 'verbatim' } : {
    ...r, via: 'sameEntry', locations: opts.checks.map(word => locate(r, word)),
  });
  const nextOffset = offset + matches.length < total ? offset + matches.length : null;
  return { status: !matches.length ? 'none' : nextOffset !== null || offset ? 'partial' : 'ok',
    mode: opts.mode, ...(opts.verbatim ? { verbatim: true } : { sameEntry: { current, markers: test.markers } }),
    total, offset, nextOffset, matches };
}

function concentration(row, cues) {
  if (cues.every(w => row.text.includes(w))) return 0;
  if (row.cues.some(s => cues.every(w => s.includes(w)))) return 1;
  if (cues.every(w => row.text.includes(w) || row.cues.some(s => s.includes(w)))) return 2;
  return 3;
}

function positionsFor(row, cues, place) {
  if (place !== 1) return cues.map(word => locate(row, word));
  // One word may be present in the body too. Point to the single cue that
  // actually contains the whole set instead of mixing fields in the result.
  const cue = row.cues.findIndex(s => cues.every(word => s.includes(word)));
  return cues.map(word => {
    const start = row.cues[cue].indexOf(word);
    return { id: row.id, field: 'cues', cue, start, end: start + word.length };
  });
}

function standingHit(tip, cues, byId) {
  let versions = 0, matching = 0, body = 0, runs = 0, inRun = false;
  let first, best, anchor;
  for (let row = tip; row; row = row.revises && byId.get(row.revises)) {
    const place = concentration(row, cues);
    if (row === tip) first = best = place;
    else if (place < best) { best = place; anchor = row; }
    versions++;
    if (place !== 3) matching++;
    if (place === 0) {
      body++;
      if (!inRun) runs++;
    }
    inRun = place === 0;
  }
  const standing = { where: places[first], versions, matching, body, returns: Math.max(0, runs - 1) };
  return { ...tip, via: 'standing', standing,
    ...(first !== 3 && { locations: positionsFor(tip, cues, first) }),
    ...(anchor && { witness: { ...anchor, via: places[best], locations: positionsFor(anchor, cues, best) } }) };
}

function standingPage(query, byId) {
  const { cues, limit, offset } = query;
  const buckets = places.map(() => []);
  // Start only at a visible tip. The projection has already checked every
  // source and ancestor, even if a later row conceals the end of the line.
  // Off-page entries need only a group and a sort key, no location arrays.
  for (const tip of byId.values()) {
    if (!tip.current || tip.kind !== 'judgment') continue;
    const place = concentration(tip, cues);
    if (place === 3) {
      let prior = tip.revises && byId.get(tip.revises);
      while (prior && concentration(prior, cues) === 3) prior = prior.revises && byId.get(prior.revises);
      if (!prior) continue;
    }
    buckets[place].push(tip);
  }
  const coverage = Object.fromEntries(places.map((p, i) => [p, buckets[i].length]));
  const total = buckets.reduce((n, rows) => n + rows.length, 0);
  check(!offset || offset < total);
  const matches = [], standingIds = [];
  for (const rows of buckets) {
    const start = standingIds.length;
    // A group not intersecting the page contributes only to the totals.
    if (start < offset + limit && start + rows.length > offset) {
      const page = rows.sort(order).slice(Math.max(0, offset - start), offset + limit - start);
      for (const tip of page) matches.push(standingHit(tip, cues, byId));
    }
    for (const r of rows) standingIds.push(r.id);
  }
  const nextOffset = offset + matches.length < total ? offset + matches.length : null;
  return { byId, standingIds, result: {
    status: !total ? 'none' : nextOffset !== null || offset ? 'partial' : 'ok',
    mode: 'standing', coverage, total, offset, nextOffset, matches } };
}

export function recall(records, opts) {
  return readWithIndex(records, opts).result;
}

// Internal adapter hook. A host can issue references from the identical
// projection used for selection. The public result never contains the index.
// A trusted reader may close additional chronology boundaries. This can
// only suppress neighbours, never grant access to a record.
export function readWithIndex(records, input, background, timeStops, boundary) {
  const query = input && Object.hasOwn(input, 'fromRecord') ? selectedRetelling(records, input) : request(input);
  // An adapter may already have verified the receipts against its complete
  // snapshot. A skinny index need not contain the endpoints themselves.
  if (boundary) {
    check(!query.start && query.opts.mode === 'retell' && query.opts.kind === 'speech' && query.opts.currentOnly === true);
    narrowRetelling(query, boundary);
  }
  if (query.centered) query.timeStops = timeStops;
  const { scope, knownAt } = query.opts;
  const byId = projectTable(records, knownAt === undefined ? { scope } : { scope, knownAt });
  if (query.mode === 'timeline' && query.cues)
    return { result: wordWindows(query, byId, timeStops), byId };
  if (query.mode === 'calendar') return { result: calendar(query, byId.values()), byId };
  if (query.mode === 'standing') return standingPage(query, byId);
  if (query.opts.sameEntry || query.opts.verbatim) {
    const result = checkedPage(query, byId);
    if (query.start) result.start = query.start;
    return { result, byId };
  }
  const rows = [...byId.values()];
  const next = new Map();
  for (const r of rows) if (r.revises) next.set(r.revises, r);
  const heads = new Map();
  function latest(row) {
    let r = row;
    const path = [];
    while (next.has(r.id) && !heads.has(r.id)) { path.push(r); r = next.get(r.id); }
    const head = heads.has(r.id) ? heads.get(r.id) : r.current ? r : null;
    for (const item of path) heads.set(item.id, head);
    return head;
  }
  const precompute = query.mode === 'revisit' && (rows.length > 8192 || query.opts.mode === 'retell');
  const tasks = query.parts ?? (precompute ? [query] : null);
  const shared = tasks && prepareQuestions(rows, tasks);
  const narrowed = query.opts.sameSentence && sentenceSelections(query.parts, rows, order);
  const select = (part, i = 0) => choose(part, rows, byId, next, latest, shared?.get(part), background?.[i], narrowed?.[i]);
  const result = query.mode === 'compare' ? compareParts(query, select, byId) : select(query);
  if (query.start) result.start = query.start;
  if (query.rawRetelling && result.matches.length) {
    const wording = compareWording(query.rawRetelling, result.matches);
    for (const part of wording) {
      // One positive hint at the start of a search. No negative claim:
      // a compressed index may not have retained all otherwise eligible
      // bodies. The exact lookup must satisfy *every* marker on one row.
      if (query.offset || part.comparisons.some(c => c.exact)) continue;
      const word = query.rawRetelling.slice(part.start, part.end);
      if (!clean(word, 1, 48)) continue;
      const test = entryChecks(query.cues[0], [word]);
      if (rows.some(row => query.eligible(row) && test.matches(row))) part.elsewhere = true;
    }
    if (wording.length) result.wording = wording;
  }
  return { result, byId };
}

// Look for short stretches of the recorded chronology containing each
// requested literal. This never creates an event, a reply, or a quotation.
// Work on the complete authorized speech sequence before speaker filtering.
function wordWindows({ cues, eligible, offset, limit }, byId, stops) {
  const rows = [...byId.values()].filter(r => r.kind === 'speech')
    .sort((a, b) => cmp(a.recordedAt, b.recordedAt) || cmp(a.id, b.id));
  const masks = new Uint8Array(rows.length);
  const count = new Uint32Array(rows.length + 1);
  const spans = [];
  let total = 0;
  function barrier(r, i) {
    if (stops?.has(r.id) || !r.current || pending(r)) return true;
    if (r.basisFrame === 'mixed' || r.basisFrame === 'unknown') return true;
    return rows[i - 1]?.recordedAt === r.recordedAt || rows[i + 1]?.recordedAt === r.recordedAt;
  }
  const latest = cues.map(() => -1), voices = [-1, -1];
  let previous = -1, priorBoth = -1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], left = rows[i - 1];
    if (i && (barrier(row, i) || barrier(left, i - 1) ||
        row.episode !== left.episode || row.basisFrame !== left.basisFrame)) {
      latest.fill(-1);
      voices.fill(-1);
      previous = priorBoth = -1;
    }
    count[i + 1] = count[i];
    if (!row.current || pending(row) || !eligible(row)) continue;
    for (let c = 0; c < cues.length; c++) {
      if (!row.text.includes(cues[c])) continue;
      masks[i] |= 1 << c;
      latest[c] = i;
    }
    if (!masks[i]) continue;
    count[i + 1]++;
    if (row.speaker === 'self') voices[0] = i;
    if (row.speaker === 'other') voices[1] = i;
    // The least recent required occurrence is the beginning of the
    // shortest suffix. An unchanged beginning means a redundant endpoint.
    // Repeat with the two named sides as additional requirements. This
    // keeps both originals in reach even if one side repeats both terms.
    const first = Math.min(...latest);
    const both = Math.min(first, ...voices);
    const add = (j, twoSides) => {
      const ms = Date.parse(row.recordedAt) - Date.parse(rows[j].recordedAt);
      if (ms > neighborWindowMs) return;
      const hits = count[i + 1] - count[j];
      spans.push({ j, i, ms, hits, twoSides });
      total += hits;
    };
    if (first > previous) add(first, first === both);
    if (both > priorBoth && (both !== first || first === previous)) add(both, true);
    previous = first;
    priorBoth = both;
  }
  spans.sort((a, b) => a.ms - b.ms || cmp(rows[b.i].recordedAt, rows[a.i].recordedAt) ||
    cmp(rows[a.i].id, rows[b.i].id));
  if (spans.length && !spans[0].twoSides) {
    const both = spans.findIndex(span => span.twoSides);
    if (both > 1) spans.splice(1, 0, spans.splice(both, 1)[0]);
  }
  check(!offset || offset < total);
  const matches = [];
  let pos = 0;
  for (let n = 0; n < spans.length && matches.length < limit; n++) {
    const { i, j, ms, hits, twoSides } = spans[n];
    if (pos + hits <= offset) { pos += hits; continue; }
    let item = 0;
    for (let k = j; k <= i && matches.length < limit; k++) {
      if (!masks[k]) continue;
      item++;
      if (pos++ < offset) continue;
      const r = rows[k], locations = [];
      for (let c = 0; c < cues.length; c++) if (masks[k] & (1 << c)) {
        const start = r.text.indexOf(cues[c]);
        locations.push({ cue: c, start, end: start + cues[c].length });
      }
      matches.push({ ...r, via: 'timeWords', locations,
        window: { number: n + 1, item, hits, ms, twoSides, start: rows[j].recordedAt, end: rows[i].recordedAt } });
    }
  }
  const nextOffset = offset + matches.length < total ? offset + matches.length : null;
  return { mode: 'timeline', clock: 'recorded', windows: spans.length, total, offset, nextOffset, matches,
    status: !total ? 'none' : nextOffset !== null || offset ? 'partial' : 'ok' };
}

// Context requires a named episode. A deliberate recorded-time lookup
// may also read unsegmented speech. It must STOP at a label change, not
// skip it. Count only visible speech, never unseen conversation turns.
export const contextRadius = 4;
function surroundings(id, rows, byId, centered, stops, direction) {
  const anchor = byId.get(id);
  if (anchor?.kind !== 'speech') return [];
  const center = { r: anchor, via: 'anchor', relative: 0 };
  const result = [center];
  if (centered ? stops?.has(id) : !anchor.episode) return result;
  const t = Date.parse(anchor.recordedAt);
  const nearby = rows.filter(r => r.kind === 'speech' && (centered || r.episode === anchor.episode) &&
    Math.abs(Date.parse(r.recordedAt) - t) <= neighborWindowMs)
    .sort((a, b) => cmp(a.recordedAt, b.recordedAt));
  const at = nearby.indexOf(anchor);
  const tied = i => nearby[i - 1]?.recordedAt === nearby[i].recordedAt ||
    nearby[i + 1]?.recordedAt === nearby[i].recordedAt;
  if (tied(at)) return result;
  // One fixed origin even on later pages. Directed reads start at the
  // receipt and work outwards. Nothing on the other side can fill a page.
  const steps = direction ? [direction === 'before' ? -1 : 1] : [-1, 1];
  for (const step of steps) {
    for (let n = 1; n <= (direction ? nearby.length : contextRadius); n++) {
      const i = at + step * n;
      if (!nearby[i] || tied(i)) break;
      if (centered && (nearby[i].episode !== anchor.episode || stops?.has(nearby[i].id))) break;
      const item = { r: nearby[i], via: centered ? 'recordedAt' : 'context', relative: step * n };
      if (step < 0 && !direction) result.unshift(item);
      else result.push(item);
    }
  }
  return result;
}

function choose(query, rows, byId, next, latest, shared, omitted, narrow) {
  const { opts, mode, id, limit, offset, cues, clock, eligible } = query;
  let results, inspection, total, across;
  if (narrow) ({ results, total } = narrow);
  else if (mode === 'context' || query.centered) results = surroundings(id, rows, byId, query.centered, query.timeStops, opts.direction);
  else if (mode === 'trace') results = lineage(id, byId, next);
  else if (mode === 'basis') results = basis(id, byId);
  else if (mode === 'follow') results = follow(id, rows, byId);
  else if (mode === 'changes') {
    const since = new Date(instant(opts.since)).toISOString();
    results = changes(since, id, rows, byId, next, eligible);
  }
  else if (mode === 'timeline') results = rows.filter(eligible)
    .sort((a, b) => cmp(a[clock], b[clock]) || cmp(a.id, b.id))
    .map(r => ({ r, via: clock }));
  else if (mode === 'review') results = rows.filter(r => eligible(r) && r.current && pending(r))
    .sort(order).map(r => ({ r, via: 'review' }));
  else if (mode === 'revisit') {
    ({ ranked: results, inspection, total, across } = revisit(shared ? rows : rows.filter(eligible),
      cues[0], opts.favor, opts.checks, offset, limit, shared, omitted, opts.across));
  }
  else if (mode === 'explore') results = suggestions(rows.filter(eligible), cues, omitted);
  else {
    const priority = { text: 0, cue: 1, reply: 2 };
    results = [];
    for (const r of rows) if (eligible(r)) {
      const hit = exact(r, cues, byId, opts);
      if (hit) results.push({ r, ...hit });
    }
    results.sort((a, b) => priority[a.via] - priority[b.via] || order(a.r, b.r));
  }
  if (total === undefined) {
    total = results.length;
    results = results.slice(offset, offset + limit);
  }
  check(!offset || offset < total);
  const matches = results.map(({ r, via, locations, terms, sentence, depth, neighbors, proximity, observed, links, sourceDepth, previous, change, relative, usualRank }) => {
    if (mode === 'context' || query.centered) return { ...r, via, relative };
    const current = latest(r);
    const prior = r.replyTo && byId.get(r.replyTo);
    return { ...r, via, ...(usualRank && { usualRank }), ...(change && { change }), ...(previous && { previous }),
      ...(observed && { observed }), ...(neighbors && { neighbors }), ...(proximity && { proximity }), ...(sentence && { sentence }),
      ...(locations && { locations }), ...(terms && { terms }),
      ...(depth !== undefined && { depth }), ...(links && { links, sourceDepth }),
      ...(mode !== 'basis' && mode !== 'follow' && mode !== 'changes' &&
        prior && (query.start ? eligible(prior) : within(prior, opts)) && { question: prior }),
      ...(!r.current && { revision: current && within(current, opts) ? current : null }) };
  });
  const nextOffset = offset + matches.length < total ? offset + matches.length : null;
  return { status: !matches.length ? 'none' : nextOffset !== null || offset ? 'partial' : 'ok',
    mode: opts.mode === 'retell' ? 'retell' : mode, ...(inspection && { inspection }),
    ...(query.centered && { centered: true }), ...(opts.direction && { direction: opts.direction }),
    ...(across && { across }), ...(narrow && { alignment: narrow.alignment }), total, offset, nextOffset, matches };
}

// Resolve a single explicit starting point under the requested knowledge
// horizon. No material or identifier from a second field reaches the reader.
// Resolve before narrowing time: an invisible start cannot open a window.
const startKeys = new Set(['id', 'fromCue', 'direction', 'asBoundary', 'beforeId']);
function selectedQuestion(records, opts) {
  check(!Object.hasOwn(opts, 'recordedAfter'));
  let choice;
  try { choice = fields(opts.fromRecord, startKeys); } catch { check(false); }
  const slot = Object.hasOwn(choice, 'fromCue');
  const later = choice.direction === 'after';
  const boundary = Object.hasOwn(choice, 'asBoundary');
  const closed = Object.hasOwn(choice, 'beforeId');
  check(boundary ? choice.asBoundary === true && !slot && Object.hasOwn(opts, 'cues') :
    !Object.hasOwn(opts, 'cues'));
  check(!closed || (boundary && later && clean(choice.beforeId, 1, 512)));
  check(clean(choice.id, 1, 512) && (!Object.hasOwn(choice, 'direction') || choice.direction === 'before' || later) &&
    (!slot || (Number.isSafeInteger(choice.fromCue) && choice.fromCue >= 0)));
  const { scope, knownAt } = opts;
  const byId = projectTable(records, { scope, knownAt });
  const row = byId.get(choice.id), end = closed && byId.get(choice.beforeId);
  if (boundary) {
    check(row?.kind === 'speech' && row.current);
    check(!closed || (end?.kind === 'speech' && end.current && end.recordedAt > row.recordedAt));
  } else {
    check(row && ['speech', 'judgment', 'reflection'].includes(row.kind));
    const cue = slot ? row.cues[choice.fromCue] : row.text;
    check(typeof cue === 'string');
    opts.cues = [cue];
  }
  const { id, recordedAt, current, review, basisChanged, basisReview } = row;
  const start = { id, recordedAt, current, direction: later ? 'after' : 'before',
    ...(slot && { fromCue: choice.fromCue }), ...(review && { review }),
    ...(boundary && { asBoundary: true }), ...(end && { beforeId: end.id, before: end.recordedAt }),
    ...(basisChanged && { basisChanged }), ...(basisReview && { basisReview }) };
  delete opts.fromRecord;
  if (later) opts.recordedAfter = recordedAt;
  if (!later || end) {
    // Re-project the original complete ledger at this boundary. Filtering
    // today's visible rows would lose the status of an earlier revision.
    const until = end ? end.recordedAt : recordedAt;
    const previous = new Date(instant(until) - 1).toISOString();
    opts.knownAt = previous.length === 24 ? previous : until;
  }
  return start;
}

// The two ways of searching from a page share the exact edition, column
// and clock. The lexical path has no model, vector budget or fallback.
// Keep the full projection for graph integrity. Only strictly in-range
// speech can contribute to relevance, checks, and displayed reply context.
const anchoredKeys = new Set(['mode', 'scope', 'knownAt', 'fromRecord', 'cues', 'from', 'to', 'clock',
  'speaker', 'episode', 'basisFrame', 'offset', 'limit', 'checks', 'sameEntry', 'favor', 'across', 'kind', 'verbatim']);
function selectedRetelling(records, input) {
  let opts;
  try { opts = fields(input, anchoredKeys); } catch { check(false); }
  check(opts.mode === 'retell' && (opts.kind === undefined || opts.kind === 'speech'));
  const start = selectedQuestion(records, opts);
  check(!opts.verbatim || start.asBoundary);
  delete opts.recordedAfter;
  const query = request({ ...opts, kind: 'speech', currentOnly: true });
  narrowRetelling(query, start);
  return query;
}

function narrowRetelling(query, start) {
  const eligible = query.eligible;
  query.eligible = row => eligible(row) && (start.direction === 'after' ?
    row.recordedAt > start.recordedAt && (!start.before || row.recordedAt < start.before) :
    row.recordedAt < start.recordedAt);
  query.start = start;
}

// Project the complete ledger before passing any speech to a local encoder.
// Applying dates or speaker selection earlier could bring back superseded text.
export function meaningScope(records, input) {
  check(input && typeof input === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(input)));
  const opts = Object.create(null);
  for (const name of Reflect.ownKeys(input)) {
    const p = Object.getOwnPropertyDescriptor(input, name);
    check(['mode', 'scope', 'knownAt', 'from', 'to', 'clock', 'speaker', 'basisFrame',
      'episode', 'cues', 'offset', 'limit', 'checks', 'recordedAfter', 'changeWords', 'fromRecord'].includes(name) && p?.enumerable && Object.hasOwn(p, 'value'));
    opts[name] = p.value;
  }
  check(opts.mode === undefined || opts.mode === 'meaning');
  const start = Object.hasOwn(opts, 'fromRecord') ? selectedQuestion(records, opts) : null;
  let checks;
  if (Object.hasOwn(opts, 'checks')) {
    checks = list(opts.checks);
    check(checks.length >= 1 && checks.length <= 4 && new Set(checks).size === checks.length &&
      checks.every(t => clean(t, 1, 48)));
    delete opts.checks;
  }
  // Strictly later *recording* is independent of the user's optional
  // occurred-at range. Keep the whole projection for dependency checks.
  let after = -Infinity;
  if (Object.hasOwn(opts, 'recordedAfter')) {
    try { after = instant(opts.recordedAfter); } catch { check(false); }
    delete opts.recordedAfter;
  }
  const changeWords = opts.changeWords;
  if (Object.hasOwn(opts, 'changeWords')) {
    check(after !== -Infinity && (changeWords === true || changeWords === 'shared'));
    delete opts.changeWords;
  }
  const q = request({ ...opts, mode: 'retell', kind: 'speech', currentOnly: true });
  check(/[\p{L}\p{N}]/u.test(q.cues[0]));
  const { scope, knownAt } = q.opts;
  const byId = projectTable(records, knownAt === undefined ? { scope } : { scope, knownAt });
  const rows = [...byId.values()].filter(r => q.eligible(r) &&
    (start?.direction !== 'before' || r.recordedAt < start.recordedAt) &&
    (after === -Infinity || instant(r.recordedAt) > after)).sort(order);
  return { byId, rows, question: q.cues[0], checks, changeWords, limit: q.limit, offset: q.offset, start };
}

// A material request over statements uses the same validation, time filters
// and permission projection as browse. Only the author of the response may
// be selected by speaker. Its explicitly cited question can have another.
export function statementScope(records, input, mode = 'statements') {
  check(input && typeof input === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(input)));
  const opts = Object.create(null);
  for (const name of Reflect.ownKeys(input)) {
    const p = Object.getOwnPropertyDescriptor(input, name);
    check(['mode', 'scope', 'knownAt', 'from', 'to', 'clock', 'speaker', 'kind', 'basisFrame',
      'episode', 'cues', 'checks', 'offset', 'limit', 'withStatements'].includes(name) &&
      p?.enumerable && Object.hasOwn(p, 'value'));
    opts[name] = p.value;
  }
  const withStatements = Object.hasOwn(opts, 'withStatements');
  check(!withStatements || mode === 'weigh' && opts.withStatements === true);
  delete opts.withStatements;
  check((opts.mode === undefined || opts.mode === mode) && (mode === 'statements' || !Object.hasOwn(opts, 'checks')) &&
    (opts.kind === undefined || ['speech', 'judgment'].includes(opts.kind)));
  const q = request({ ...opts, mode: 'revisit' });
  check(/[\p{L}\p{N}]/u.test(q.cues[0]));
  const { scope, knownAt } = q.opts;
  const byId = projectTable(records, knownAt === undefined ? { scope } : { scope, knownAt });
  const rows = [...byId.values()].filter(r => (r.kind === 'speech' || r.kind === 'judgment') && q.eligible(r));
  const prior = request({ ...q.opts, speaker: undefined, kind: 'speech' });
  return { byId, rows, withStatements, acceptsQuestion: prior.eligible, question: q.cues[0], checks: q.opts.checks ?? [],
    offset: q.offset, limit: q.limit };
}
