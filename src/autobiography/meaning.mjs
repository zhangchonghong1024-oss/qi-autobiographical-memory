// One optional, explicit search of the visible speech in one snapshot.
// No index on disk. An encoder is trusted executable code, never a query field.
import { meaningScope } from './recall.mjs';
import { revisit } from './revisit.mjs';

const requireShape = ok => { if (!ok) throw new TypeError('MEANING_VECTORS'); };
const cap = 32;

function unit(vector, dim) {
  if (vector === null) return null; // All the words were outside the model's vocabulary.
  requireShape(ArrayBuffer.isView(vector) && (vector instanceof Float32Array || vector instanceof Float64Array) &&
    vector.length > 0 && vector.length <= 4096 && (!dim || vector.length === dim));
  const normalized = Float32Array.from(vector);
  let squared = 0;
  for (const x of normalized) squared += x * x;
  requireShape(Number.isFinite(squared) && squared > 0);
  const inv = 1 / Math.sqrt(squared);
  for (let j = 0; j < normalized.length; j++) normalized[j] *= inv;
  return normalized;
}

function rankVisible(rows, question, encode) {
  requireShape(typeof encode === 'function');
  if (rows.length > 32768) throw new RangeError('MEANING_LIMIT');
  const slots = new Map();
  let chars = 0;
  for (const { text } of rows) {
    if (slots.has(text)) continue;
    if ((chars += text.length) > 2_000_000) throw new RangeError('MEANING_LIMIT');
    slots.set(text, slots.size);
  }
  const texts = Object.freeze([...slots.keys()]);
  const info = { eligible: rows.length, distinct: slots.size, encoded: 0, candidates: 0, cap,
    truncated: false, answerSupport: 'unassessed' };
  if (!rows.length) return { ranked: [], info };
  const batch = encode(Object.freeze({ question, passages: texts }));
  requireShape(batch && Array.isArray(batch.passages) && batch.passages.length === slots.size);
  const cue = unit(batch.question);
  const vectors = [];
  let average;
  for (let i = 0; i < slots.size; i++) {
    const v = unit(batch.passages[i], average?.length ?? cue?.length);
    vectors.push(v);
    if (!v) continue;
    if (++info.encoded * v.length > 12_000_000) throw new RangeError('MEANING_LIMIT');
    average ??= new Float64Array(v.length);
    for (let j = 0; j < v.length; j++) average[j] += v[j];
  }
  if (!cue || !average) return { ranked: [], info: { ...info, unrepresented: !cue } };
  // Remove part of the common background direction. Repeated delivery of
  // the same text never gets an extra vote in that estimate.
  const background = 0.8 / info.encoded;
  const probe = Float64Array.from(cue, (x, i) => x - background * average[i]);
  const scores = vectors.map(v => {
    if (!v) return null;
    // Each passage is a unit vector. Add its own share back so only
    // OTHER wordings can suppress it. A lone source has no background.
    let score = background, cosine = 0;
    for (let i = 0; i < v.length; i++) {
      score += v[i] * probe[i];
      cosine += v[i] * cue[i];
    }
    const rounded = Math.round(score * 1e6);
    return cosine > 0 && rounded > 0 ? rounded : null;
  });
  const pool = [];
  for (const r of rows) {
    const group = slots.get(r.text);
    const score = scores[group];
    if (score !== null) pool.push({ r, group, score });
  }
  // Stable ties retain recorded-time order. Keep independent occurrences;
  // prioritize distinct wording before further copies of the same words.
  pool.sort((a, b) => b.score - a.score);
  const distinct = [], repeated = [], seen = new Set();
  for (const item of pool) {
    (seen.has(item.group) ? repeated : distinct).push(item.r);
    seen.add(item.group);
  }
  info.candidates = pool.length;
  info.truncated = pool.length > cap;
  return { ranked: [...distinct, ...repeated].slice(0, cap), info };
}

// One optional second reading. The encoder gets neither IDs nor the ledger.
// All current/scope/speaker/time filters have already run in meaningScope.
function reread(rows, question, first, refine) {
  requireShape(typeof refine === 'function');
  const fromWords = revisit(rows, question, undefined, undefined, 0, cap).ranked;
  const ids = new Set([...fromWords.map(x => x.r.id), ...first.ranked.map(r => r.id)]);
  // Canonical order for ties. The two channels can agree on an occurrence,
  // but it still has only one slot and one score.
  const entries = rows.filter(r => ids.has(r.id));
  const index = new Map();
  for (const r of entries) if (!index.has(r.text)) index.set(r.text, index.size);
  const passages = Object.freeze([...index.keys()]);
  const info = { ...first.info, refined: true, fromWords: fromWords.length, fromVectors: first.ranked.length,
    candidates: entries.length, reread: passages.length, truncated: entries.length > cap };
  if (!entries.length) return { ranked: [], info };
  const scores = refine(Object.freeze({ question, passages }));
  requireShape((scores instanceof Float32Array || scores instanceof Float64Array) &&
    scores.length === passages.length);
  const values = Array.from(scores, x => {
    requireShape(Number.isFinite(x) && Math.abs(x) <= 1.000001);
    return Math.round(x * 1e6);
  });
  const score = r => values[index.get(r.text)];
  const sorted = entries.filter(r => score(r) > 0).sort((a, b) => score(b) - score(a));
  const seen = new Set(), front = [], rest = [];
  for (const r of sorted) {
    (seen.has(r.text) ? rest : front).push(r);
    seen.add(r.text);
  }
  info.truncated = sorted.length > cap;
  return { ranked: [...front, ...rest].slice(0, cap), info };
}

// Optional narrow view for a second question about an earlier speech.
// An occurrence is an auditable text feature, not a claim about intent,
// subject identity, factual validity or the continuing force of a decision.
const changeMarker = /改成|改了|更改|改为|改口|改主意|改到|变成|换成|换到|变更|更新|不再|废止|纠正|更正|作废|取消|取代|说错|弄错|调整|改动|迁至|迁移|切换|替代|升级|重定|收紧|\b(?:changed|replaced|instead|correction|updated|cancelled|canceled|no longer|switched)\b/iu;
// An optional, stricter *text* relation. Exact code points, no folding or
// stemming. Offsets describe the later speech, not a normalized question.
// Lookahead keeps overlapping runs, including ones after astral characters.
function* fragments(text) {
  const scan = /(?=(\p{Script=Han}{4}))|(?<![\p{Script=Latin}\p{N}_])\p{Script=Latin}{5,}(?![\p{Script=Latin}\p{N}_])/gu;
  for (const m of text.matchAll(scan)) yield [m[1] ?? m[0], m.index];
}
function firstOverlap(source, text) {
  for (const [piece, start] of fragments(text)) {
    if (source.has(piece)) return { start, end: start + piece.length };
  }
}
// Only a word presence mask is needed while a host is still validating
// message numbers, visibility and reply chains. Count a mask exactly once
// AFTER that validation. undefined means outside the question's range.
// The public reader uses the same test on the final authorized projection.
export function meaningFilter(checks, changeWords, question) {
  const words = checks ?? [], all = (1 << words.length) - 1;
  const markedBit = 16, sharedBit = 32;
  const strict = changeWords === 'shared';
  const required = all | (changeWords ? markedBit : 0) | (strict ? sharedBit : 0);
  const source = strict && new Set(Array.from(fragments(question), x => x[0]));
  function measure(text) {
    let mask = 0;
    for (let i = 0; i < words.length; i++) if (text.includes(words[i])) mask |= 1 << i;
    if (changeWords && mask === all && changeMarker.test(text)) {
      mask |= markedBit;
      if (strict && firstOverlap(source, text)) mask |= sharedBit;
    }
    return mask;
  }
  function position(text) {
    const hit = changeMarker.exec(text);
    return { change: { start: hit.index, end: hit.index + hit[0].length },
      shared: source && firstOverlap(source, text) };
  }
  function counter() {
    const counts = words.map(() => 0);
    let scanned = 0, together = 0, marked = 0, matching = 0;
    return {
      add(mask) {
        if (mask === undefined) return;
        scanned++;
        for (let i = 0; i < counts.length; i++) if (mask & (1 << i)) counts[i]++;
        if ((mask & all) === all) together++;
        if (mask & markedBit) marked++;
        if (mask === required) matching++;
      },
      report() {
        return {
          ...(checks && { literal: { scanned, together, counts } }),
          ...(changeWords && { changeWords: { scanned: together, matching, ...(strict && { marked }) } }),
        };
      },
    };
  }
  return { measure, counter, position, accepts: mask => mask === required };
}

export function readMeaning(records, input, encode, refine) {
  const { byId, rows: visible, checks, changeWords, question, limit, offset, start } = meaningScope(records, input);
  const gate = (checks || changeWords) && meaningFilter(checks, changeWords, question);
  const counter = gate && gate.counter();
  const rows = !gate ? visible : visible.filter(r => {
    const mask = gate.measure(r.text);
    counter.add(mask);
    return gate.accepts(mask);
  });
  const first = rankVisible(rows, question, encode);
  const { ranked, info } = refine === undefined ? first : reread(rows, question, first, refine);
  const total = ranked.length;
  if (offset && offset >= total) throw new RangeError('MEANING_OFFSET');
  if (counter) Object.assign(info, counter.report());
  const matches = ranked.slice(offset, offset + limit).map(r => {
    const hit = { ...r, via: 'meaning' };
    if (changeWords) {
      const positions = gate.position(r.text);
      hit.changePosition = { ...positions.change };
      if (positions.shared) hit.sharedPosition = { ...positions.shared };
    }
    if (checks) hit.literalPositions = checks.map(t => {
      const start = r.text.indexOf(t);
      return { start, end: start + t.length };
    });
    return hit;
  });
  const nextOffset = offset + matches.length < total ? offset + matches.length : null;
  const result = { mode: 'meaning', status: !total ? 'none' : nextOffset !== null || offset ? 'partial' : 'ok',
    total, offset, nextOffset, matches, meaning: info, ...(start && { start }) };
  return { result, byId, ...(refine !== undefined && { order: ranked.map(r => r.id) }) };
}

export function recallByMeaning(records, options, encode, refine) {
  return readMeaning(records, options, encode, refine).result;
}
