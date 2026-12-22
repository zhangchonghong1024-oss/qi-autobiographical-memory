// Optional, private reading choices. A bookmark is navigation, NOT support,
// derivation, authorship verification or permission to quote another entry.
// The host supplies one verified stream, immutable content-bound edition IDs,
// and the choices sealed WITH each edition. Never extract them from prose.
// No text or neighboring record is returned here.
import { arrayItem, fields, identifier, projectTable } from './ledger.mjs';

const options = new Set(['scope', 'knownAt', 'id', 'choices', 'limit', 'offset', 'walk']);
const pair = new Set(['id', 'earlier']);
const check = ok => {
  if (!ok) throw Object.assign(new TypeError('BOOKMARK_QUERY'), { code: 'BOOKMARK_QUERY' });
};
function list(a, min, max) {
  check(Array.isArray(a) && Object.getPrototypeOf(a) === Array.prototype &&
    a.length >= min && a.length <= max && Reflect.ownKeys(a).length === a.length + 1);
  const rows = [];
  for (let i = 0; i < a.length; i++) rows.push(arrayItem(a, i));
  return rows;
}
const eligible = row => row?.speaker === 'self' && (row.kind === 'judgment' || row.kind === 'reflection');
const cmp = (a, b) => a === b ? 0 : a < b ? -1 : 1;

// Every usable choice points strictly back in recorded time. Visit whole
// choices once in temporal order (reversed when reading back). At that point
// every way to the nearer page is known, including longer alternatives.
// Keep one shortest route and one bit, never a list or a count of paths.
function walkPages(table, groups, id, walk, offset, limit) {
  const forward = walk === 'later';
  const chronological = (a, b) => (forward ? 1 : -1) *
    cmp(table.get(a.id).recordedAt, table.get(b.id).recordedAt) || cmp(a.id, b.id);
  const older = new Set();
  // Only count a page as older if its successor is actually readable.
  for (const row of table.values()) if (row.revises && eligible(row)) older.add(row.revises);
  const found = new Map([[id, { steps: 0, multiple: false, oldBetween: 0 }]]);
  function visit(via, next) {
    const parent = found.get(via);
    if (!parent) return;
    const existing = found.get(next);
    const steps = parent.steps + 1;
    const oldBetween = parent.oldBetween + Number(via !== id && older.has(via));
    if (!existing || steps < existing.steps ||
        (steps === existing.steps && (oldBetween < existing.oldBetween ||
          (oldBetween === existing.oldBetween && via < existing.via)))) {
      found.set(next, { id: next, steps, via, multiple: !!existing || parent.multiple, oldBetween });
    } else existing.multiple = true;
  }
  for (const group of groups.sort(chronological)) {
    for (const target of group.earlier) {
      if (forward) visit(target, group.id);
      else visit(group.id, target);
    }
  }
  found.delete(id);
  const total = found.size;
  check(!offset || offset < total);
  const ordered = [...found.values()].sort((a, b) => a.steps - b.steps || chronological(a, b));
  return { status: 'ok', id, walk, entries: ordered.slice(offset, offset + limit), total, offset,
    nextOffset: offset + limit < total ? offset + limit : null };
}

export function bookmarkTrail(records, input) {
  const q = fields(input, options);
  const id = identifier(q.id);
  const { offset = 0, limit = 8, walk } = q;
  check(!Object.hasOwn(q, 'walk') || walk === 'earlier' || walk === 'later');
  check(Number.isSafeInteger(offset) && offset >= 0 && offset <= (walk === 'earlier' ? 3000000 : 1000000) &&
    Number.isSafeInteger(limit) && limit >= 1 && limit <= 100);
  const table = projectTable(records, { scope: q.scope, knownAt: q.knownAt });
  if (!eligible(table.get(id))) return { status: 'unresolved' };
  let earlier = [];
  const seen = new Set(), later = [], groups = [];
  for (const choice of list(q.choices, 0, 1000000)) {
    const row = fields(choice, pair);
    const from = identifier(row.id);
    check(!seen.has(from));
    seen.add(from);
    const targets = list(row.earlier, 1, 3).map(identifier);
    check(new Set(targets).size === targets.length);
    if (!walk && from !== id && !targets.includes(id)) continue;
    const source = table.get(from);
    // All or none for this selection. No counts, hints or partial peers from
    // an unresolvable group. Equal clocks cannot establish an earlier reading.
    if (!eligible(source) || !targets.every(k => {
      const r = table.get(k);
      return eligible(r) && r.recordedAt < source.recordedAt;
    })) continue;
    if (walk) groups.push({ id: from, earlier: targets });
    else if (from === id) earlier = targets;
    else later.push(source);
  }
  if (walk) return walkPages(table, groups, id, walk, offset, limit);
  later.sort((a, b) => cmp(b.recordedAt, a.recordedAt) || cmp(a.id, b.id));
  check(!offset || offset < later.length);
  const nextOffset = offset + limit < later.length ? offset + limit : null;
  return { status: 'ok', id, earlier, later: later.slice(offset, offset + limit).map(r => r.id),
    totalLater: later.length, offset, nextOffset };
}
