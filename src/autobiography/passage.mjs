// How many ways can a card be read as complete recorded utterances?
// A line break is both a valid part of a message and a possible join.
// Reuse is intentional here. It exposes a copied line without treating
// it as a second independent observation or guessing why it was copied.
import { arrayItem, fields, identifier, instant, projectTable } from './ledger.mjs';

const allowed = new Set(['scope', 'knownAt', 'speaker', 'text', 'from', 'to', 'firstAt', 'lastAt', 'ids']);
const invalid = () => { throw Object.assign(new Error('PASSAGE_QUERY'), { code: 'PASSAGE_QUERY' }); };
const missed = () => ({ status: 'unmatched' });
const limited = () => ({ status: 'limit' });

function parameters(options) {
  const p = fields(options, allowed);
  identifier(p.scope);
  if (!['other', 'self'].includes(p.speaker) || typeof p.text !== 'string' || !p.text.trim() ||
      !p.text.isWellFormed() || p.text.length > 8192) invalid();
  for (const key of ['from', 'to', 'firstAt', 'lastAt']) {
    if (key in p) p[key] = new Date(instant(p[key])).toISOString();
  }
  if (!p.from || !p.to || p.from > p.to ||
    [p.firstAt, p.lastAt].some(t => t && (t < p.from || t > p.to))) invalid();
  if ('ids' in p) {
    const ids = p.ids;
    if (!Array.isArray(ids) || Object.getPrototypeOf(ids) !== Array.prototype || !ids.length ||
      ids.length > 4096 || Reflect.ownKeys(ids).length !== ids.length + 1) invalid();
    p.ids = Array.from({ length: ids.length }, (_, i) => identifier(arrayItem(ids, i)));
  }
  return p;
}

const fits = (r, p) => r?.kind === 'speech' && r.speaker === p.speaker &&
  r.recordedAt >= p.from && r.recordedAt <= p.to;

function report(parts, table, method) {
  // At an exact tie use the first appearance in the card for display.
  // Neither that order nor the order of the caller's list establishes time.
  const distinct = [...new Set(parts)].sort((a, b) => a.recordedAt < b.recordedAt ? -1 : a.recordedAt > b.recordedAt ? 1 : 0);
  const number = new Map(distinct.map((r, i) => [r, i + 1]));
  const first = distinct[0].recordedAt, last = distinct.at(-1).recordedAt;
  let intervening = false;
  if (first !== last) {
    for (const r of table.values()) {
      if (r.kind === 'speech' && !number.has(r) && first < r.recordedAt && r.recordedAt < last) {
        intervening = true;
        break;
      }
    }
  }
  return {
    status: 'unique', method,
    ids: distinct.map(r => r.id),
    order: parts.map(r => number.get(r)),
    reused: parts.length - distinct.length,
    reversed: parts.some((r, i) => i > 0 && r.recordedAt < parts[i - 1].recordedAt),
    tied: distinct.some((r, i) => i > 0 && r.recordedAt === distinct[i - 1].recordedAt),
    intervening,
  };
}

// If an adapter knows the ordered references, never fall back to words
// after a missing, withdrawn, rearranged, truncated or changed source.
function linked(table, p) {
  const parts = [];
  let i = 0;
  for (const id of p.ids) {
    const r = table.get(id);
    if (!fits(r, p) || (i && p.text[i++] !== '\n') || !p.text.startsWith(r.text, i)) return missed();
    i += r.text.length;
    parts.push(r);
  }
  if (i !== p.text.length || (p.firstAt && parts[0].recordedAt !== p.firstAt) ||
    (p.lastAt && parts.at(-1).recordedAt !== p.lastAt)) return missed();
  return report(parts, table, 'references');
}

// Nodes represent complete lines, never arbitrary fragments of a line.
// Saturating each suffix count at two is exact for the three outcomes.
// An exhausted work budget cannot turn ambiguity into a positive match.
function byContent(table, p, budget) {
  const lines = p.text.split('\n'), n = lines.length;
  const vocabulary = new Set(lines);
  const root = new Map();
  let nodes = 0, steps = 0;
  for (const r of table.values()) {
    if (!fits(r, p) || r.text.length > p.text.length) continue;
    if (budget && (budget.remaining -= r.text.length) < 0) return limited();
    const parts = r.text.split('\n');
    if (parts.length > n || parts.some(line => !vocabulary.has(line))) continue;
    let current = root;
    for (const line of parts) {
      if (!current.has(line)) {
        if (++nodes > 131072) return limited();
        current.set(line, new Map());
      }
      current = current.get(line);
    }
    (current.matches ??= []).push(r);
  }
  const counts = new Uint8Array(n + 1), next = new Uint32Array(n), choice = [];
  counts[n] = 1;
  for (let i = n - 1; i >= 0; i--) {
    let node = root;
    for (let j = i; j < n && counts[i] < 2; j++) {
      if (++steps > 4000000 || (budget && --budget.remaining < 0)) return limited();
      node = node.get(lines[j]);
      if (!node) break;
      const suffix = counts[j + 1];
      if (!node.matches || !suffix) continue;
      for (const r of node.matches) {
        if (++steps > 4000000 || (budget && --budget.remaining < 0)) return limited();
        if (i === 0 && p.firstAt && r.recordedAt !== p.firstAt) continue;
        if (j + 1 === n && p.lastAt && r.recordedAt !== p.lastAt) continue;
        counts[i] = Math.min(2, counts[i] + suffix);
        if (counts[i] === 2) break;
        choice[i] = r;
        next[i] = j + 1;
      }
    }
  }
  if (!counts[0]) return missed();
  if (counts[0] !== 1) return { status: 'ambiguous' };
  const parts = [];
  for (let i = 0; i < n; i = next[i]) parts.push(choice[i]);
  return report(parts, table, 'content');
}

// Input text is provided by the caller. It must separately be authorized.
// The only candidates returned are currently visible in this projection.
// Uniqueness is relative to that snapshot, time interval and speaker.
export function matchPassage(records, options) {
  const p = parameters(options);
  const table = projectTable(records, { scope: p.scope, knownAt: p.knownAt });
  return p.ids ? linked(table, p) : byContent(table, p);
}

// Exact UTF-16 intervals in the caller's field, never a reordering of it.
// A newline inside an utterance belongs to that utterance; each gap between
// intervals is a single host-inserted LF. Identity is independent of wording.
export function layoutPassage(records, options) {
  const p = parameters(options);
  const table = projectTable(records, { scope: p.scope, knownAt: p.knownAt });
  const match = p.ids ? linked(table, p) : byContent(table, p);
  if (match.status !== 'unique') return match;
  const positions = new Map();
  let offset = 0;
  const spans = [];
  for (const source of match.order) {
    const r = table.get(match.ids[source - 1]);
    if (!r || (offset && p.text[offset++] !== '\n') || !p.text.startsWith(r.text, offset)) return missed();
    const start = offset;
    offset += r.text.length;
    if (!positions.has(source)) positions.set(source, spans.length + 1);
    spans.push({ start, end: offset, source, first: positions.get(source) });
  }
  return offset === p.text.length ? { ...match, spans } : missed();
}

// A passage is supplied by the host, never inferred from temporal proximity.
// Its permissions and the meaning of a stored note are the host's concern.
// This reverse lookup is for the current projection only. A present-day card
// cannot attest to which text existed at some earlier point in time.
const lookup = new Set(['scope', 'id', 'passages', 'sameField']);
const part = new Set(['id', 'speaker', 'text', 'from', 'to', 'firstAt', 'lastAt', 'ids']);
const stop = status => ({ status, matches: [] });

export function locatePassages(records, options) {
  const q = fields(options, lookup);
  if ('sameField' in q && q.sameField !== true) invalid();
  const { scope, id, passages } = q;
  identifier(scope);
  identifier(id);
  if (!Array.isArray(passages) || Object.getPrototypeOf(passages) !== Array.prototype ||
      Reflect.ownKeys(passages).length !== passages.length + 1) invalid();
  if (passages.length > 256) return stop('limit');
  const seen = new Set();
  const requests = Array.from({ length: passages.length }, (_, i) => {
    const { id: key, ...options } = fields(arrayItem(passages, i), part);
    identifier(key);
    if (seen.has(key)) invalid();
    seen.add(key);
    return [key, parameters({ scope, ...options })];
  });
  const table = projectTable(records, { scope });
  const anchor = table.get(id);
  if (anchor?.kind !== 'speech') return stop('unavailable');
  const matches = [];
  const budget = { remaining: 8_000_000 };
  for (const [key, p] of requests) {
    // A substring only saves work. It can never establish identity.
    if (!fits(anchor, p) || !p.text.includes(anchor.text) || (p.ids && !p.ids.includes(id))) continue;
    budget.remaining -= table.size;
    if (budget.remaining < 0) return stop('limit');
    const result = p.ids ? linked(table, p) : byContent(table, p, budget);
    if (result.status === 'limit') return stop('limit');
    if (result.status !== 'unique') continue;
    const position = result.ids.indexOf(id) + 1;
    if (!position) continue;
    const at = [];
    result.order.forEach((n, i) => { if (n === position) at.push(i + 1); });
    matches.push({ ...result, id: key, at });
  }
  return q.sameField ? companions(table, anchor, matches) : { status: 'checked', matches };
}

// Explicitly ask for the other utterances in each *same field*. The
// anchor's mere presence on another card or in a different field does
// not join those cards. Never infer a reply, a contiguous scene, or
// independent corroboration from these positions.
function companions(table, anchor, matches) {
  const links = new Map();
  let left = 65_536;
  for (const row of matches) {
    if ((left -= row.order.length) < 0) return stop('limit');
    const places = new Map();
    for (let i = 0; i < row.order.length; i++) {
      const id = row.ids[row.order[i] - 1];
      if (id === anchor.id) continue;
      if (!places.has(id)) places.set(id, []);
      places.get(id).push(i + 1);
    }
    for (const [id, at] of places) {
      if (!links.has(id)) links.set(id, []);
      links.get(id).push({ id: row.id, at });
    }
  }
  const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;
  const center = instant(anchor.recordedAt);
  const others = [];
  for (const [id, fields] of links) {
    const t = instant(table.get(id).recordedAt);
    fields.sort((a, b) => compare(a.id, b.id));
    others.push({ id, fields, t, distance: Math.abs(t - center) });
  }
  // Time is only a display order AFTER membership was proved by the
  // complete field. A duplicate card cannot boost the rank of a sentence.
  others.sort((a, b) => a.distance - b.distance || a.t - b.t || compare(a.id, b.id));
  return { status: 'checked', matches, others: others.map(({ id, fields }) => ({ id, fields })) };
}

const dialogueKeys = new Set(['scope', 'knownAt', 'turns']);
const turnKeys = new Set(['id', 'speaker', 'recordedAt', 'text']);

// Resolve only explicit turn references supplied by a trusted adapter.
// No splitting on punctuation or names, no matching by time or prose alone.
// No partial transcript or success counts when any turn loses its witness.
export function matchDialogue(records, options) {
  const p = fields(options, dialogueKeys);
  const { turns } = p;
  identifier(p.scope);
  if (!Array.isArray(turns) || Object.getPrototypeOf(turns) !== Array.prototype ||
      !turns.length || turns.length > 64 || Reflect.ownKeys(turns).length !== turns.length + 1) invalid();
  const expected = Array.from({ length: turns.length }, (_, i) => {
    const t = fields(arrayItem(turns, i), turnKeys);
    identifier(t.id);
    if (!['other', 'self'].includes(t.speaker) || typeof t.text !== 'string' ||
        !t.text.trim() || !t.text.isWellFormed() || t.text.length > 16384) invalid();
    t.recordedAt = new Date(instant(t.recordedAt)).toISOString();
    return t;
  });
  const table = projectTable(records, { scope: p.scope, knownAt: p.knownAt });
  const numbers = new Map(), selected = [];
  for (const t of expected) {
    const r = table.get(t.id);
    if (r?.kind !== 'speech' || r.speaker !== t.speaker || r.recordedAt !== t.recordedAt ||
        r.text !== t.text || numbers.has(t.id) || (selected.length && r.recordedAt < selected.at(-1).recordedAt)) return missed();
    selected.push(r);
    numbers.set(t.id, selected.length);
  }
  const links = selected.map(r => {
    const marks = r.replyTo ? [r.replyTo] : (r.quotes ?? []);
    const positions = marks.filter(id => numbers.has(id)).map(id => numbers.get(id));
    return { positions, outside: positions.length !== marks.length };
  });
  return { ...report(selected, table, 'references'), links };
}
