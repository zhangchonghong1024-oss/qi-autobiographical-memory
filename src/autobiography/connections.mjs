// Retrieve a bounded set of original records through explicit stable keys.
// A route is a navigation aid, not a new assertion. Do not infer identity
// from the text or add dependency links between the returned statements.
import { proofView, fields, identifier, arrayItem } from './ledger.mjs';

const OPTIONS = new Set(['scope','from','to','via','knownAt','basisFrame','direction','limit','depth']);
const MAX_WORK = 16384;
const MAX_PATHS = 256;
function valid(ok) {
  if (!ok) throw Object.assign(new Error('CONNECTION_QUERY'), { code:'CONNECTION_QUERY' });
}
function key(value) {
  valid(identifier(value).length <= 512);
}
function request(input) {
  const q = fields(input, OPTIONS);
  key(q.from);
  if ('to' in q) key(q.to);
  if ('via' in q) {
    const list = q.via;
    valid(!('depth' in q) && Array.isArray(list) && Object.getPrototypeOf(list) === Array.prototype &&
      list.length >= 1 && list.length <= 4 && Reflect.ownKeys(list).length === list.length + 1);
    q.via = [];
    for (let i = 0; i < list.length; i++) {
      const token = arrayItem(list, i);
      key(token);
      q.via.push(token);
    }
  }
  if (!('depth' in q)) q.depth = q.via?.length ?? 4;
  if (!('limit' in q)) q.limit = 8;
  if (!('direction' in q)) q.direction = 'forward';
  valid(Number.isInteger(q.limit) && q.limit >= 1 && q.limit <= 100);
  valid(Number.isInteger(q.depth) && q.depth >= 1 && q.depth <= 4);
  valid(q.direction === 'forward' || q.direction === 'reverse');
  return q;
}

function order(a, b) {
  if (a.recordedAt !== b.recordedAt) return a.recordedAt > b.recordedAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Search simple paths on a single authorized snapshot. Recompute before use.
 * Each original counts once toward the caller's budget. Do not return a
 * partial path when a limit is hit. 'one' refers to one matching path in
 * this bounded view, never uniqueness in the world or an instruction.
 */
export function connect(records, input) {
  const { scope, knownAt, basisFrame, from, to, via, depth, direction, limit } = request(input);
  const { byId, accepts } = proofView(records, { scope, knownAt, basisFrame, currentOnly:true });
  const [start, end] = direction === 'reverse' ? ['to','from'] : ['from','to'];
  const graph = new Map();
  for (const row of byId.values()) {
    if (!row.link || !accepts(row)) continue;
    const source = row.link[start];
    if (!graph.has(source)) graph.set(source, []);
    graph.get(source).push(row);
  }
  const sorted = new Set();
  const selected = new Map(), paths = [];
  const output = status => ({ status, matches:[...selected.values()], paths });
  const queue = [{ here:from, seen:[from], ids:[] }];
  let work = 0;
  // Keep separate visited sets for converging paths. A global visited set
  // would silently discard a different explanation of the same endpoint.
  for (let i = 0; i < queue.length; i++) {
    const { here, seen, ids } = queue[i];
    const edges = graph.get(here);
    if (!edges) continue;
    if (!sorted.has(here)) {
      edges.sort(order);
      sorted.add(here);
    }
    for (const row of edges) {
      if (++work > MAX_WORK) return output('limited');
      if (via && via[ids.length] !== row.link.relation) continue;
      const next = row.link[end];
      if (seen.includes(next)) continue;
      const steps = [...ids,row.id];
      if ((!via || steps.length === depth) && (!to || next === to)) {
        const need = steps.filter(id => !selected.has(id));
        if (selected.size + need.length > limit || paths.length === MAX_PATHS) return output('limited');
        for (const id of need) selected.set(id,byId.get(id));
        paths.push({ ids:steps, end:next });
      }
      if (steps.length < depth && next !== to && graph.has(next))
        queue.push({ here:next, seen:[...seen,next], ids:steps });
    }
  }
  if (!paths.length) return output('none');
  if (!to && !via) return output('explored');
  return output(paths.length === 1 ? 'one' : 'multiple');
}
