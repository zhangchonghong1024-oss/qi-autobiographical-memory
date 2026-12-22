import { proofView } from './ledger.mjs';

// A portable citation names the complete recorded statement. It certifies no
// substring, paraphrase, speaker intention, factual conclusion, or permission.
// The caller supplies the currently authorized scope, never the citation.
const keys = Object.freeze(['scope', 'id', 'speaker', 'kind', 'text', 'recordedAt', 'occurredAt']);

export function citation(match) {
  return { ...Object.fromEntries(keys.map(k => [k, match[k]])), ...labels(match) };
}

function labels(row) {
  return { ...(Object.hasOwn(row, 'link') && { link: { ...row.link } }),
    ...(Object.hasOwn(row, 'frame') && { frame: row.frame }),
    ...(Object.hasOwn(row, 'basisFrame') && { basisFrame: row.basisFrame }) };
}

function equalLink(candidate, value) {
  if (!candidate || typeof candidate !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(candidate)) ||
      Reflect.ownKeys(candidate).length !== 3) return false;
  return ['from','relation','to'].every(key => {
    const p = Object.getOwnPropertyDescriptor(candidate, key);
    return p?.enumerable && Object.hasOwn(p, 'value') && p.value === value[key];
  });
}

// Re-read the snapshot before use. No partial return if a single item changed.
// A missing record and a withdrawn or inaccessible record look identical.
export function checkCitations(records, options, citations) {
  const { byId: rows, accepts } = proofView(records, options);
  const unresolved = { status: 'unresolved' };
  if (!Array.isArray(citations) || !citations.length || citations.length > 100) return unresolved;
  const seen = new Set();
  const entries = [];
  for (let i = 0; i < citations.length; i++) {
    const item = Object.getOwnPropertyDescriptor(citations, i)?.value;
    if (!item || typeof item !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(item)) ||
        !Object.hasOwn(item, 'id')) return unresolved;
    const row = rows.get(Object.getOwnPropertyDescriptor(item, 'id')?.value);
    if (!accepts(row) || seen.has(row.id)) return unresolved;
    const expected = [...keys, ...Object.keys(labels(row))];
    if (Reflect.ownKeys(item).length !== expected.length || !expected.every(k => {
      const prop = Object.getOwnPropertyDescriptor(item, k);
      return prop?.enumerable && Object.hasOwn(prop, 'value') &&
        (k === 'link' ? equalLink(prop.value, row.link) : prop.value === row[k]);
    })) return unresolved;
    seen.add(row.id);
    entries.push({ id: row.id, current: row.current, ...labels(row), ...(row.review && { review: row.review }),
      ...(row.basisChanged && { basisChanged: true }), ...(row.basisReview && { basisReview: true }) });
  }
  return { status: entries.every(e => e.current) ? 'verbatim' : 'historical', entries };
}
