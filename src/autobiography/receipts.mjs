// A compact comparison receipt over a complete set of origins. The caller
// supplies a fresh, authorized, single-scope snapshot on every read. The hash
// is NOT a signature, a secret, an access capability, or proof of truth.
import { proofView } from './ledger.mjs';

const unresolved = () => ({ status: 'unresolved' });

function rootsOf(ids) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
      Object.getPrototypeOf(ids) !== Array.prototype || Reflect.ownKeys(ids).length !== ids.length + 1) return null;
  const roots = new Set();
  for (let i = 0; i < ids.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(ids, i);
    if (!prop?.enumerable || !Object.hasOwn(prop, 'value') || typeof prop.value !== 'string' ||
        !prop.value.length || roots.has(prop.value)) return null;
    roots.add(prop.value);
  }
  return [...roots].sort();
}

// Keep verification and dependency counting on exactly the same walk.
// A quotation is needed to verify context, even when it is not a premise.
export function extendOrigins(ids, r) {
  if (r.revises) ids.add(r.revises);
  if (r.replyTo) ids.add(r.replyTo);
  if (r.quotes) for (const q of r.quotes) ids.add(q);
  for (const source of r.sources) ids.add(source);
  return ids.size <= 1024;
}

// Internal, for trusted adapters only. The map must be the result of project().
// Canonical v1 is a UTF-8 JSON sequence. Root order and file order are
// irrelevant, but the order and type of each recorded link are preserved.
// Do not bind ranks, adjacent messages, or derived "current" and "basisChanged":
// those are re-evaluated at use time. Extra host facts have a separate domain.
// Append only explicit frame labels, once per origin. This preserves every
// unlabelled v1 input while binding all sources even if their union is unchanged.
// A declared association adds a tagged tuple, distinct from a frame string.
export function receiptInput(byId, roots, supplement) {
  const ids = new Set(roots);
  const budget = 4 * 1024 * 1024;
  let size = 0;
  const lines = [];
  // A Set iterator also visits parents added during the walk. No recursion.
  for (const id of ids) {
    const r = byId.get(id);
    if (!r || r.text.length > budget || r.sources.length > 1024 || (r.quotes?.length ?? 0) > 1024) return null;
    if (!extendOrigins(ids, r)) return null;
    const value = JSON.stringify([r.id, r.scope, r.kind, r.speaker, r.text, r.recordedAt, r.occurredAt,
      r.review ?? null, r.revises ?? null, r.replyTo ?? null, r.quotes ?? [], r.sources, r.cues,
      supplement ? supplement(r) : r.episode ?? null, ...(Object.hasOwn(r, 'frame') ? [r.frame] : []),
      ...(r.link ? [['link', r.link.from, r.link.relation, r.link.to]] : [])]);
    size += value.length + 1;
    if (size > budget) return null;
    lines.push(value);
  }
  return [supplement ? 'host-origins-v1' : 'autobiography-origins-v1', JSON.stringify(roots), ...lines.sort()].join('\n');
}

export async function tag(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return 'v1.' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function currentMap(records, options, roots) {
  const { byId, accepts } = proofView(records, options);
  return roots.every(id => accepts(byId.get(id))) ? byId : null;
}

// Save the receipt separately from the underlying material, if at all.
// A receipt can still identify a record. Treat it as private metadata.
export async function evidenceReceipt(records, options, ids) {
  const roots = rootsOf(ids);
  if (!roots) return unresolved();
  const map = currentMap(records, options, roots);
  if (!map) return unresolved();
  const input = receiptInput(map, roots);
  if (input === null) return unresolved();
  return { status: 'ready', receipt: { ids: roots, tag: await tag(input) } };
}

export async function checkEvidence(records, options, receipt) {
  if (!receipt || typeof receipt !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(receipt)) ||
      Reflect.ownKeys(receipt).length !== 2) return unresolved();
  const ids = Object.getOwnPropertyDescriptor(receipt, 'ids');
  const seal = Object.getOwnPropertyDescriptor(receipt, 'tag');
  if (!ids?.enumerable || !seal?.enumerable || !Object.hasOwn(ids, 'value') ||
      !Object.hasOwn(seal, 'value') || typeof seal.value !== 'string' || !/^v1\.[a-f0-9]{64}$/.test(seal.value))
    return unresolved();
  const roots = rootsOf(ids.value);
  if (!roots) return unresolved();
  const map = currentMap(records, options, roots);
  if (!map) return unresolved();
  const input = receiptInput(map, roots);
  if (input === null) return unresolved();
  const entries = roots.map(id => {
    const r = map.get(id);
    return { id, current: r.current, ...(r.basisChanged && { basisChanged: true }),
      ...(r.basisReview && { basisReview: true }), ...(r.review && { review: r.review }),
      ...(Object.hasOwn(r, 'frame') && { frame: r.frame }),
      ...(Object.hasOwn(r, 'basisFrame') && { basisFrame: r.basisFrame }) };
  });
  if (await tag(input) !== seal.value) return unresolved();
  return { status: 'matched', entries };
}
