// A card and a judgment are separate objects. This digest only witnesses
// the selected representation that was available to the writer. It never
// proves what a reader saw, believed or intended. Check access separately.
import { hash } from 'node:crypto';

const fields = ['id', 'createdAt', 'source', 'sourceId', 'speaker', 'conversationKey',
  'platform', 'scope', 'kind', 'groupId', 'groupName', 'qqScope', 'qq_scope',
  'privacyDomain', 'privacy_domain', 'text', 'botReply', 'botReplyAt', 'original_text_hash'];
const flags = ['private', 'manual', 'isSelf', 'isOwner', 'sensitive', 'firstMet'];
const mark = s => typeof s === 'string' && /^sha256:[a-f0-9]{64}$/.test(s);
const plain = o => o && typeof o === 'object' &&
  (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null);
const fail = () => { throw new TypeError('CARD_SOURCE'); };
function value(o, k, fallback) {
  const item = Object.getOwnPropertyDescriptor(o, k);
  if (!item) return fallback;
  if (!item.enumerable || !Object.hasOwn(item, 'value')) fail();
  return item.value;
}
function scalar(v) {
  if (typeof v === 'string' && v.isWellFormed() || typeof v === 'boolean' ||
      typeof v === 'number' && Number.isFinite(v) || v === null) return v;
  fail();
}

// Preserve the order of the original serialized pointers for compatibility.
// Copy only plain data. A getter, a hole or a custom serializer cannot decide
// which source was recorded. Bound nested work before calling JSON.stringify.
function pointers(list, budget) {
  if (!Array.isArray(list)) fail();
  if (list.length === 0 && Object.getPrototypeOf(list) === Array.prototype && Reflect.ownKeys(list).length === 1) {
    if (--budget.left < 0) fail();
    return [];
  }
  function copy(v, depth) {
    if (--budget.left < 0 || depth > 12) fail();
    if (!v || typeof v !== 'object') return scalar(v);
    if (Array.isArray(v)) {
      if (Object.getPrototypeOf(v) !== Array.prototype || v.length > budget.left ||
          Reflect.ownKeys(v).length !== v.length + 1) fail();
      return Array.from({ length: v.length }, (_, i) => copy(value(v, i), depth + 1));
    }
    if (!plain(v)) fail();
    const result = Object.create(null);
    for (const k of Reflect.ownKeys(v)) {
      if (typeof k !== 'string' || !k.isWellFormed()) fail();
      result[k] = copy(value(v, k), depth + 1);
    }
    return result;
  }
  return copy(list, 0);
}

// Host caches must invalidate on the same fields. No notes, choices,
// clarity, maintenance counters or display labels from a later judgment.

// Serialized storage has already passed JSON.parse without a reviver.
// Its data properties cannot be getters. Do not expose this fast path in
// the public API, which also accepts caller-owned objects.
const direct = (o, k) => Object.hasOwn(o, k) ? o[k] : undefined;
function cardSourceParts(row, get = value) {
  if (!plain(row)) fail();
  const keys = fields.map(k => scalar(get(row, k) ?? ''));
  if (typeof keys[0] !== 'string' || !keys[0].trim() || typeof keys[15] !== 'string' || !keys[15].trim()) fail();
  const payload = get(row, 'payload');
  if (payload != null && !plain(payload)) fail();
  const labels = flags.map(k => scalar(get(row, k) ?? false));
  const budget = { left: 65536 };
  const data = ['card-review-v1', keys, labels, scalar(payload == null ? '' : get(payload, 'qq_scope') ?? ''),
    pointers(get(row, 'mergedFrom') ?? [], budget), pointers(get(row, 'messageRefs') ?? [], budget)];
  // Older snapshots did not disambiguate two standalone message numbers.
  // Never treat an old mark as sufficient if either is now present.
  const ids = ['messageId', 'message_id'].map(k => scalar(get(row, k) ?? ''));
  if (ids.some(id => id !== '')) data.push(ids);
  if (get(row, 'replyInterrupted') === true) data.push('interrupted');
  return data;
}

export function parsedCardSourceKey(card) {
  try {
    return 'sha256:' + hash('sha256', JSON.stringify(cardSourceParts(card, direct)));
  } catch { return null; }
}

export function cardSourceKey(card) {
  try {
    return 'sha256:' + hash('sha256', JSON.stringify(cardSourceParts(card)));
  } catch { return null; }
}

// Internal host adapter. Unmarked legacy records keep the host's earlier
// policy. They still have no positive evidence of a prior source check.
export function sourceFits(row, entry) {
  if (!entry || (!Object.hasOwn(entry, 'recorded_source') && !Object.hasOwn(entry, 'reviewed_source'))) return true;
  const status = compareCardSource(entry, cardSourceKey(row));
  return status === 'recorded' || status === 'reviewed';
}

// Read the mark from the trusted journal, never from a tool argument.
// Invalid is a refusal, not permission to use legacy handling.
export function compareCardSource(entry, currentKey) {
  try {
    if (!plain(entry) || !mark(currentKey)) return 'invalid';
    const explicit = Object.hasOwn(entry, 'reviewed_source');
    const automatic = Object.hasOwn(entry, 'recorded_source');
    if (explicit && automatic) return 'invalid';
    if (!explicit && !automatic) return 'unknown';
    const prior = value(entry, explicit ? 'reviewed_source' : 'recorded_source');
    if (!mark(prior)) return 'invalid';
    return prior === currentKey ? (explicit ? 'reviewed' : 'recorded') : 'changed';
  } catch { return 'invalid'; }
}
