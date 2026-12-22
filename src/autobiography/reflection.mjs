// Compare material chosen *now*. Co-selection, repetition, and a later
// explanation cannot manufacture an earlier reason. No clock, I/O or writes.
import { arrayItem, fields, identifier, projectTable, SPEAKERS } from './ledger.mjs';

import { reminderWord, nextQuestions } from './reconsider.mjs';

const keys = new Set(['ids', 'scope', 'knownAt', 'checks', 'questions', 'separately']);
const questionKeys = new Set(['id', 'condition', 'words']);
function questionList(xs) {
  check(Array.isArray(xs) && Object.getPrototypeOf(xs) === Array.prototype && xs.length <= 30 &&
    Reflect.ownKeys(xs).length === xs.length + 1);
  const seen = new Set(), items = [];
  for (let i = 0; i < xs.length; i++) {
    const item = fields(arrayItem(xs, i), questionKeys);
    const id = identifier(item.id), condition = identifier(item.condition);
    const terms = list(item.words, 3, true);
    check(!seen.has(id) && condition.length <= 160 && terms.every(reminderWord));
    items.push({ id, condition, words: terms });
    seen.add(id);
  }
  return items;
}

const periods = ['before', 'sameTime', 'later', 'beyond'];
function check(value) {
  if (!value) throw Object.assign(new Error('REFLECTION_QUERY'), { code: 'REFLECTION_QUERY' });
}

function list(xs, max, words) {
  check(Array.isArray(xs) && Object.getPrototypeOf(xs) === Array.prototype &&
    xs.length > 0 && xs.length <= max && Reflect.ownKeys(xs).length === xs.length + 1);
  const result = new Set();
  for (let i = 0; i < xs.length; i++) {
    const s = identifier(arrayItem(xs, i));
    if (words) check(s.length <= 96 && [...s].length <= 48 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s));
    check(!result.has(s));
    result.add(s);
  }
  return [...result];
}

function order(a, b) {
  if (a.recordedAt !== b.recordedAt) return a.recordedAt < b.recordedAt ? -1 : 1;
  // Display order only. Never use the identifier to establish precedence.
  return a.id < b.id ? -1 : Number(a.id !== b.id);
}

function hit(row, words) {
  if (!words) return null;
  const contains = value => words.every(w => value.includes(w));
  const cues = [];
  for (let i = 0; i < row.cues.length; i++) if (contains(row.cues[i])) cues.push(i);
  const text = contains(row.text);
  return text || cues.length ? { text, cues } : null;
}

// Two words supplied by the reader, never inferred from prior statements.
// For a non-overlapping pair in one field it suffices to try the first
// occurrence of each as the left span. Keep positions in the original UTF-16.
function pairIn(value, words, first) {
  for (const n of [0, 1]) {
    const end = first[n] + words[n].length;
    const other = first[1 - n] >= end ? first[1 - n] : value.indexOf(words[1 - n], end);
    if (other >= 0) return n ? [other, first[1]] : [first[0], other];
  }
}

function appearances(row, words) {
  const fields = [row.text, ...row.cues];
  const first = [null, null], complete = { text: false, cues: [] };
  let together, overlap;
  for (let i = 0; i < fields.length; i++) {
    const starts = words.map(w => fields[i].indexOf(w));
    const marks = starts.map((start, j) => start < 0 ? null :
      { field: i, start, end: start + words[j].length });
    for (let j = 0; j < 2; j++) first[j] ??= marks[j];
    if (!marks[0] || !marks[1]) continue;
    const positions = pairIn(fields[i], words, starts);
    if (!positions) { overlap ??= marks; continue; }
    if (i === 0) complete.text = true;
    else complete.cues.push(i - 1);
    together ??= positions.map((start, j) => ({ field: i, start, end: start + words[j].length }));
  }
  if (!first[0] && !first[1]) return null;
  const form = together ? 'together' : overlap ? 'overlap' :
    first[0] && first[1] ? 'split' : first[0] ? 'firstOnly' : 'secondOnly';
  return { form, positions: together ?? overlap ?? first, hit: together ? complete : null };
}

// Earliest here always means earliest *recorded among available rows*.
// A tie has one deterministic sample, never an inferred first speaker.
function mention(groups, r, seen) {
  const key = r.speaker + '/' + r.kind;
  if (!groups.has(key)) groups.set(key, { speaker: r.speaker, kind: r.kind,
    counts: { firstOnly: 0, secondOnly: 0, split: 0, overlap: 0, together: 0 },
    earliest: [null, null, null] });
  const g = groups.get(key);
  g.counts[seen.form]++;
  for (const [i, present] of [...seen.positions, seen.hit].entries()) {
    if (!present) continue;
    const previous = g.earliest[i];
    if (!previous || previous.at > r.recordedAt)
      g.earliest[i] = { id: r.id, at: r.recordedAt, ties: 1 };
    else if (previous.at === r.recordedAt) {
      previous.ties++;
      if (previous.id > r.id) previous.id = r.id;
    }
  }
}

function period(row, point, end) {
  const at = row.recordedAt;
  return at < point ? 'before' : at === point ? 'sameTime' : at <= end ? 'later' : 'beyond';
}

// A note may change without repeating the search term. Include both ends
// of its visible revision history. A missing tip never reactivates a prior row.
function editions(byId, ids) {
  const successor = new Map();
  for (const r of byId.values()) if (r.revises) successor.set(r.revises, r);
  return ids.map(id => {
    let first = byId.get(id), last = first;
    while (first.revises) first = byId.get(first.revises);
    while (successor.has(last.id)) last = successor.get(last.id);
    return { id, first: first.id, current: last.current ? last.id : null };
  });
}

// Process each visited ancestor once per returned row. A common ancestor
// proves dependence of the records, not agreement about its contents.
function links(rows, byId) {
  const positions = new Map(rows.map((r, i) => [r.id, i]));
  const hits = rows.map(() => ({ buildsOn: [], shares: [], repeats: [] }));
  const owners = new Map();
  let budget = 2_000_000;
  for (let i = 0; i < rows.length; i++) {
    const seen = new Set([rows[i].id]), related = new Set();
    for (const id of seen) {
      const row = byId.get(id);
      budget -= row.sources.length + (row.quotes?.length ?? 0) + 1;
      if (budget < 0) throw Object.assign(new Error('REFLECTION_LIMIT'), { code: 'REFLECTION_LIMIT' });
      if (id !== rows[i].id && positions.has(id)) hits[i].buildsOn.push(positions.get(id));
      const previous = owners.get(id);
      if (previous) {
        for (const n of previous) related.add(n);
        previous.push(i);
      } else owners.set(id, [i]);
      if (row.revises) seen.add(row.revises);
      if (row.replyTo) seen.add(row.replyTo);
      for (const p of row.quotes ?? []) seen.add(p);
      for (const p of row.sources) seen.add(p);
    }
    hits[i].buildsOn.sort((a, b) => a - b);
    for (let n = 0; n < i; n++) {
      if (related.has(n)) { hits[n].shares.push(i); hits[i].shares.push(n); }
      if (rows[n].text === rows[i].text) { hits[n].repeats.push(i); hits[i].repeats.push(n); }
    }
  }
  return hits;
}

// Internal adapter view. Recheck any external receipts against this exact
// projection before releasing even counts. Never expose byId from reflect().
export function readReflection(records, options) {
  const q = fields(options, keys);
  const ids = list(q.ids, 8, false);
  const words = 'checks' in q ? list(q.checks, 4, true) : null;
  const apart = 'separately' in q;
  if (apart) {
    const fold = s => s.normalize('NFKC').toLowerCase().normalize('NFC');
    check(q.separately === true && words?.length === 2 && words.every(w => [...w].length >= 2) &&
      fold(words[0]) !== fold(words[1]));
  }
  const questions = 'questions' in q ? questionList(q.questions) : null;
  const byId = projectTable(records, { scope: q.scope, knownAt: q.knownAt });
  if (ids.some(id => !byId.has(id))) return { result: { status: 'unresolved' } };
  const point = byId.get(ids[0]).recordedAt;
  const end = ids.reduce((p, id) => p > byId.get(id).recordedAt ? p : byId.get(id).recordedAt, point);
  const versions = editions(byId, ids);
  const chosen = new Set(ids);
  const picked = new Set(ids);
  for (const v of versions) {
    picked.add(v.first);
    if (v.current) picked.add(v.current);
  }
  // Split at both clocks: the original point and the newest *chosen* record.
  // A second call can bring back what came after the previous thought.
  const groups = [];
  const cells = new Map(), origins = new Map();
  if (words) {
    for (const when of periods) for (const speaker of SPEAKERS) {
      const group = { when, speaker, count: 0, chosen: 0 };
      cells.set(when + speaker, group);
      groups.push(group);
    }
    for (const r of byId.values()) {
      if (apart) {
        const seen = appearances(r, words);
        if (!seen) continue;
        mention(origins, r, seen);
        if (!seen.hit) continue;
      } else if (!hit(r, words)) continue;
      const g = cells.get(period(r, point, end) + r.speaker);
      g.count++;
      if (chosen.has(r.id)) { g.chosen++; continue; }
      if (!g.first || order(r, g.first) < 0) g.first = r;
      if (!g.last || order(r, g.last) > 0) g.last = r;
    }
  }
  // Include the extremes of additional literal matches as leads. Counts
  // include the chosen matches; first/last below concern only additional rows.
  const coverage = [];
  for (const g of groups) {
    if (!g.count) continue;
    const extra = [];
    if (g.first) {
      extra.push(g.first.id);
      if (g.last !== g.first) extra.push(g.last.id);
      for (const id of extra) picked.add(id);
    }
    coverage.push({ when: g.when, speaker: g.speaker, count: g.count, chosen: g.chosen, extra });
  }
  const mentions = [...origins.keys()].sort().map(key => origins.get(key));
  for (const g of mentions) for (const sample of g.earliest) if (sample) picked.add(sample.id);
  const rows = [...picked].map(id => byId.get(id)).sort(order);
  const paths = links(rows, byId);
  const entries = rows.map((record, pos) => {
    const seen = apart ? appearances(record, words) : null;
    return {
      record, selected: ids.indexOf(record.id), when: period(record, point, end),
      hit: apart ? seen?.hit ?? null : hit(record, words), ...paths[pos],
      ...(apart && { appearance: seen ? { form: seen.form, positions: seen.positions } : null }),
    };
  });
  // A reconstruction restricted to a past date must not carry today's conditions.
  const leads = questions && q.knownAt == null ? nextQuestions(byId, ids, versions, questions) : [];
  return { result: { status: 'ok', point, end, versions, entries, coverage,
    ...(apart && { mentions }), ...(questions && { leads }) }, byId };
}

export function reflect(records, options) {
  return readReflection(records, options).result;
}
