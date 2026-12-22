// The caller chooses which records to check together. Nothing in this
// module chooses a premise, reauthorizes an origin, or evaluates a claim.
import { proofView } from './ledger.mjs';
import { extendOrigins, receiptInput, tag as receiptTag } from './receipts.mjs';

const unresolved = () => ({ status: 'unresolved' });
const bit = n => 1 << (n - 1);
const contains = (mask, i) => Boolean(mask & bit(i));

function plainList(a, max) {
  // Arrays parsed by another realm (e.g. the bridge) need not share our prototype.
  if (!Array.isArray(a) || !Array.isArray(Object.getPrototypeOf(a)) ||
      a.length < 1 || a.length > max || Reflect.ownKeys(a).length !== a.length + 1) return null;
  const result = [];
  for (let i = 0; i < a.length; i++) {
    const item = Object.getOwnPropertyDescriptor(a, i);
    if (!item?.enumerable || !Object.hasOwn(item, 'value')) return null;
    result.push(item.value);
  }
  return result;
}

// One-based positions into the submitted receipts. No silently ignored
// receipt. No implicit alternatives, and a permutation is not a second route.
export function readingRoutes(input, count) {
  if (!Number.isInteger(count) || count < 1 || count > 8) return null;
  const groups = plainList(input, 8);
  if (!groups) return null;
  const paths = [], unique = new Set();
  let used = 0;
  for (const value of groups) {
    const route = plainList(value, count);
    if (!route) return null;
    let mask = 0;
    for (const n of route) {
      if (!Number.isInteger(n) || n < 1 || n > count || contains(mask, n)) return null;
      mask |= bit(n);
    }
    if (unique.has(mask)) return null;
    unique.add(mask);
    used |= mask;
    paths.push(route);
  }
  return used === (1 << count) - 1 ? paths : null;
}

function single(input) {
  if (!input || typeof input !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).length !== 2) return null;
  const a = Object.getOwnPropertyDescriptor(input, 'ids');
  const b = Object.getOwnPropertyDescriptor(input, 'tag');
  if (!a?.enumerable || !b?.enumerable || !Object.hasOwn(a, 'value') || !Object.hasOwn(b, 'value')) return null;
  const ids = plainList(a.value, 1);
  if (!ids || typeof ids[0] !== 'string' || !ids[0] ||
      typeof b.value !== 'string' || !/^v1\.[a-f0-9]{64}$/.test(b.value)) return null;
  return { id: ids[0], tag: b.value };
}

function mark(index, key, mask) {
  index.set(key, (index.get(key) || 0) | mask);
}

// A bit represents a route. Each mask lists all routes broken by losing
// one record. We count bound dependencies, never statistically independent
// witnesses. Even nonoverlapping routes can have a common unrecorded cause.
function structure(all, masks) {
  if (!all) return { separate: 0, cut: 0 };
  const conflicts = new Uint8Array(8);
  const cost = new Uint8Array(256).fill(9);
  cost[0] = 0;
  for (const item of masks) {
    for (let i = 0; i < 8; i++) if (item & (1 << i)) conflicts[i] |= item;
    // OR never decreases a bit set. Visit each subset before the update
    // can be used again. At most 255 unique nonempty masks.
    for (let bits = all; ; bits = (bits - 1) & all) {
      cost[bits | item] = Math.min(cost[bits | item], cost[bits] + 1);
      if (!bits) break;
    }
  }
  let separate = 0;
  for (let set = all; set; set = (set - 1) & all) {
    let size = 0, clash = false;
    for (let i = 0; i < 8; i++) {
      if (!(set & (1 << i))) continue;
      if ((conflicts[i] & set) !== (1 << i)) { clash = true; break; }
      size++;
    }
    if (!clash) separate = Math.max(separate, size);
  }
  return { separate, cut: cost[all] };
}

// Internal adapter. Each non-null id must already have passed a complete,
// current receipt check against this exact projection, including all origins.
// A non-null entry in a failed group is not exposed by that group either.
export function routeSummary(byId, resolved, groups, held = () => false) {
  const reached = new Map(), leaders = new Map();
  const matched = [], unflagged = [], speech = [], old = [], review = [], context = [];
  let all = 0;
  for (let i = 0; i < groups.length; i++) {
    const route = groups[i], number = i + 1;
    if (!route.every(n => resolved[n - 1])) continue;
    matched.push(number);
    all |= bit(number);
    let stale = false, pending = false, voice = false, framed = false;
    for (const n of route) {
      const id = resolved[n - 1], row = byId.get(id);
      mark(leaders, id, bit(number));
      stale ||= !row.current || Boolean(row.basisChanged);
      pending ||= Boolean(row.review || row.basisReview || held(row));
      voice ||= row.kind === 'speech';
      framed ||= Boolean(row.basisFrame && row.basisFrame !== 'recalled') ||
        !['speech', 'event', 'judgment'].includes(row.kind);
    }
    if (stale) old.push(number);
    if (pending) review.push(number);
    if (voice) speech.push(number);
    if (framed) context.push(number);
    if (!stale && !pending && !framed) unflagged.push(number);
  }
  if (!all) return unresolved();
  // Follow all explicit edges, including ones through unselected records.
  // Multiple hops through the same origin incur one loss, not many votes.
  for (const [id, mask] of leaders) {
    const ids = new Set([id]);
    for (const key of ids) {
      const r = byId.get(key);
      if (!r || !extendOrigins(ids, r)) return unresolved();
      mark(reached, key, mask);
    }
  }
  const same = new Map();
  for (const [id, mask] of leaders) mark(same, byId.get(id).text, mask);
  const masks = [...new Set(reached.values())], repeats = [...new Set(same.values())];
  const pairs = [], identical = [];
  for (const a of matched) for (const b of matched) if (a < b) {
    const both = bit(a) | bit(b);
    if (masks.some(m => (m & both) === both)) pairs.push([a, b]);
    if (repeats.some(m => (m & both) === both)) identical.push([a, b]);
  }
  // Do not probe whether an unbound or unmatched input could be a shared
  // ancestor. Removing n tests loss of the original row, not mere loss of
  // the receipt. Existing projections are never edited to simulate this.
  const without = [];
  for (let i = 0; i < resolved.length; i++) {
    const id = resolved[i];
    if (!leaders.has(id)) continue;
    without.push({ input: i + 1, remaining: matched.filter(n => !contains(reached.get(id), n)) });
  }
  return {
    status: matched.length === groups.length ? 'matched' : 'partial',
    matched, unflagged, old, review, speech, context, pairs, identical, without,
    ...structure(all, masks),
    separateIfSameWords: structure(all, new Set([...masks, ...repeats])).separate,
  };
}

// Compare untrusted individual receipts against one fresh snapshot. Capture
// all inputs before the first await. A complete result still needs the
// caller's permission recheck if the outside world can change while reading.
export async function checkRoutes(records, options, receipts, routes) {
  const items = plainList(receipts, 8);
  const groups = items && readingRoutes(routes, items.length);
  if (!groups) return unresolved();
  const entries = items.map(single);
  if (entries.includes(null) || new Set(entries.map(e => e.id)).size !== entries.length) return unresolved();
  const { byId, accepts } = proofView(records, options);
  const resolved = [];
  for (const { id, tag } of entries) {
    const row = byId.get(id);
    const input = accepts(row) ? receiptInput(byId, [id]) : null;
    if (input === null) { resolved.push(null); continue; }
    resolved.push(await receiptTag(input) === tag ? id : null);
  }
  return routeSummary(byId, resolved, groups);
}
