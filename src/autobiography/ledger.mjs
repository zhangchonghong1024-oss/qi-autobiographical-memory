// Pure, offline projection over a complete, single-scope snapshot.
// Problem: picking the newest *visible* row can revive an old decision. Mark
// revisions at the requested knowledge time, then apply today's permissions
// through every dependency. Tests include hidden tips and late evidence.

export const KINDS = Object.freeze(['speech', 'event', 'judgment', 'plan', 'report', 'reflection', 'hearsay', 'inference']);
export const SPEAKERS = Object.freeze(['self', 'other', 'unknown', 'system']);
// Explicit claims about the account, never predictions from its wording.
export const FRAMES = Object.freeze(['recalled', 'imagined', 'hypothetical', 'dreamed', 'reported', 'mixed', 'unknown']);
const STATES = new Set(['visible', 'hidden', 'withdrawn']);
const FIELDS = new Set(['id', 'scope', 'kind', 'speaker', 'text', 'recordedAt',
  'occurredAt', 'episode', 'sources', 'cues', 'state', 'revises', 'replyTo', 'quotes', 'review', 'frame', 'link']);
const OPTIONS = new Set(['scope', 'knownAt']);

function requireValid(ok, code) {
  if (!ok) throw Object.assign(new Error(code), { code });
}

// Refuse unknown keys, including misspelled permissions. Only read own data
// properties and rebuild plain output rows so no opaque metadata gets copied.
export function fields(value, allowed) {
  requireValid(value && typeof value === 'object' &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value)), 'LEDGER_OBJECT');
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const prop = Object.getOwnPropertyDescriptor(value, key);
    requireValid(allowed.has(key) && prop?.enumerable && Object.hasOwn(prop, 'value'), 'LEDGER_FIELD');
    result[key] = prop.value;
  }
  return result;
}

const LINK = new Set(['from','relation','to']);
// A host-provided retrieval key, never a substitute for text, dependency
// provenance or an authorization boundary. Keep field order canonical.
function association(value) {
  const link = fields(value, LINK);
  for (const k of LINK) requireValid(identifier(link[k]).length <= 512, 'LEDGER_LINK');
  return { from:link.from, relation:link.relation, to:link.to };
}

export function identifier(value) {
  requireValid(typeof value === 'string' && value.length && value.isWellFormed() && value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value), 'LEDGER_ID');
  return value;
}

export function arrayItem(array, index) {
  const prop = Object.getOwnPropertyDescriptor(array, index);
  requireValid(prop?.enumerable && Object.hasOwn(prop, 'value'), 'LEDGER_ARRAY');
  return prop.value;
}

function tokens(array) {
  requireValid(Array.isArray(array) && Object.getPrototypeOf(array) === Array.prototype &&
    Reflect.ownKeys(array).length === array.length + 1, 'LEDGER_ARRAY');
  const items = new Set();
  for (let i = 0; i < array.length; i++) items.add(identifier(arrayItem(array, i)));
  requireValid(items.size === array.length, 'LEDGER_DUPLICATE_TOKEN');
  return [...items];
}

// Fixed four-digit calendar year and explicit offset. Normalize once so that
// string order on UTC output is instant order, even across offset changes.
const ISO = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,3})?(Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/;
export function instant(value) {
  const match = typeof value === 'string' && ISO.exec(value);
  requireValid(match && match[2] !== '-00:00', 'LEDGER_TIME');
  const local = Date.parse(match[1] + 'Z');
  requireValid(Number.isFinite(local) &&
    new Date(local).toISOString().slice(0, 19) === match[1], 'LEDGER_TIME');
  const millis = Date.parse(value);
  requireValid(Number.isFinite(millis), 'LEDGER_TIME');
  const canonical = new Date(millis).toISOString();
  requireValid(canonical.length === 24, 'LEDGER_TIME');
  return millis;
}

function utc(value) {
  // Most archive rows are already in the exact UTC representation. Round-trip
  // them once (including calendar validation) instead of parsing local time too.
  if (typeof value === 'string' && value.length === 24 && value.endsWith('Z')) {
    const stamp = Date.parse(value);
    requireValid(Number.isFinite(stamp) && new Date(stamp).toISOString() === value, 'LEDGER_TIME');
    return value;
  }
  return new Date(instant(value)).toISOString();
}

function normalize(record, scope) {
  const row = fields(record, FIELDS);
  requireValid(row.scope === scope, 'LEDGER_SCOPE');
  identifier(row.id);
  if ('link' in row) row.link = association(row.link);
  requireValid(KINDS.includes(row.kind) && SPEAKERS.includes(row.speaker), 'LEDGER_ROLE');
  if ('frame' in row) {
    requireValid(FRAMES.includes(row.frame), 'LEDGER_FRAME');
    row.basisFrame = row.frame;
  }
  if ('review' in row) requireValid(['tentative', 'inherited'].includes(row.review), 'LEDGER_REVIEW');
  if (!('state' in row)) row.state = 'visible';
  requireValid(STATES.has(row.state), 'LEDGER_STATE');
  // Hidden tombstones may carry an empty body. Their links must survive.
  requireValid(typeof row.text === 'string' && row.text.isWellFormed() && (row.state !== 'visible' || row.text.trim()), 'LEDGER_TEXT');
  for (const key of ['episode', 'revises', 'replyTo']) {
    if (key in row) identifier(row[key]);
  }
  row.recordedAt = utc(row.recordedAt);
  row.occurredAt = !('occurredAt' in row) || row.occurredAt === null ? null : utc(row.occurredAt);
  requireValid(!row.occurredAt || row.occurredAt <= row.recordedAt, 'LEDGER_CAUSALITY');
  row.sources = 'sources' in row ? tokens(row.sources) : [];
  if ('quotes' in row) {
    row.quotes = tokens(row.quotes);
    requireValid(row.kind === 'speech' && !row.replyTo && row.quotes.length >= 2, 'LEDGER_REPLY');
  }
  row.cues = 'cues' in row ? tokens(row.cues) : [];
  row.current = true;
  // Compact after validating the null-prototype copy. Return this independent
  // data record directly; do not keep a second copy while projecting the DAG.
  return { ...row };
}

/**
 * Project a trusted complete snapshot. The host must authorize the scope,
 * identify authors, and declare every source (including for cues). Keep a
 * withdrawn revision's header to prevent silent reactivation of its ancestor.
 * "current" means no known successor, never that a claim has been verified.
 * Integrity errors reject the entire snapshot without echoing any content.
 * Returns independent rows in input order. O(records + links + input size).
 */
export function project(records, options = {}) {
  return [...projectTable(records, options).values()];
}

// The declaration of a derived account is not enough to characterize the
// evidence behind it. Union the bits of itself and all declared sources.
// Carry missing separately: no annotations anywhere must keep the old shape.
// Do not collapse a partly unknown branch too soon: a later source may
// conflict with a definite label inside that branch, independent of order.
const bit = frame => 1 << FRAMES.indexOf(frame);
const missing = 1 << FRAMES.length;
const uncertain = missing | bit('unknown');
function basisFrame(bits) {
  const definite = bits & ~uncertain;
  if ((definite & (definite - 1)) || (bits & bit('mixed'))) return 'mixed';
  return bits & uncertain ? 'unknown' : FRAMES[Math.log2(definite)];
}

// currentOnly combines two tests: no known successor and no pending review.
// Reply and quote relationships still control visibility, not assent.
export const pending = r => r.review || r.basisChanged || r.basisReview;
export function within(r, { basisFrame, currentOnly }) {
  if (currentOnly && (!r.current || pending(r))) return false;
  return basisFrame === undefined || (r.basisFrame ?? 'unknown') === basisFrame;
}

// Validate every requested root against the complete authorized projection.
// Never discard a former version, quotation or reply target before hashing:
// it still belongs to the exact historical chain that must be re-checked.
const PROOF = new Set([...OPTIONS, 'currentOnly', 'basisFrame']);
export function proofView(records, options) {
  const rule = fields(options, PROOF);
  const { scope, knownAt, currentOnly, basisFrame } = rule;
  requireValid(currentOnly === undefined || typeof currentOnly === 'boolean', 'LEDGER_FIELD');
  requireValid(basisFrame === undefined || FRAMES.includes(basisFrame), 'LEDGER_FIELD');
  const byId = projectTable(records, { scope, knownAt });
  return { byId, accepts: row => !!row && within(row, rule) };
}

// Internal. Share a single index between projection and selection. Delete
// every unavailable row before returning it, even when a source is missing.
export function projectTable(records, options = {}) {
  const { scope, knownAt } = fields(options, OPTIONS);
  identifier(scope);
  const cutoff = knownAt === undefined ? null : utc(knownAt);
  requireValid(Array.isArray(records), 'LEDGER_ARRAY');
  const table = new Map(), nodes = new Map(), revised = new Set();
  let tagged = false;
  for (let i = 0; i < records.length; i++) {
    const row = normalize(arrayItem(records, i), scope);
    requireValid(!table.has(row.id), 'LEDGER_DUPLICATE_ID');
    if (Object.hasOwn(row, 'frame')) tagged = true;
    table.set(row.id, row);
  }
  const inTime = row => !cutoff || row.recordedAt <= cutoff;
  const allowed = row => inTime(row) && row.state === 'visible';
  function linked(row) {
    if (!nodes.has(row)) {
      const node = { row, visible: allowed(row), waiting: 0, children: null };
      if (tagged) node.bits = Object.hasOwn(row, 'frame') ? bit(row.frame) : missing;
      nodes.set(row, node);
    }
    return nodes.get(row);
  }
  for (const row of table.values()) {
    if (!row.sources.length && !row.replyTo && !row.quotes && !row.revises) continue;
    const node = linked(row);
    // Allocate only for actual links. Preserve the source flag even for
    // an id that is also a reply target or a previous version.
    const parents = new Map();
    const quoted = row.quotes && new Set(row.quotes);
    if (row.replyTo) parents.set(row.replyTo, false);
    if (quoted) for (const id of quoted) parents.set(id, false);
    for (const id of row.sources) parents.set(id, true);
    if (row.revises) {
      requireValid(!revised.has(row.revises), 'LEDGER_BRANCH');
      revised.add(row.revises);
      if (!parents.has(row.revises)) parents.set(row.revises, false);
    }
    for (const [id, premise] of parents) {
      const original = table.get(id);
      if (!original) {
        node.visible = false;
        continue;
      }
      const parent = linked(original);
      requireValid(original.recordedAt <= row.recordedAt, 'LEDGER_CAUSALITY');
      if (row.replyTo === id || quoted?.has(id)) requireValid(original.kind === 'speech', 'LEDGER_REPLY');
      if (row.revises === id) {
        requireValid(row.kind === original.kind && row.speaker === original.speaker &&
          row.speaker !== 'unknown', 'LEDGER_REVISION');
        if (inTime(row)) original.current = false;
      }
      node.waiting++;
      (parent.children ??= []).push({ child: node, premise });
    }
  }
  const ready = [];
  for (const node of nodes.values()) if (!node.waiting) ready.push(node);

  // Traverse the dependency graph once, including hidden and future nodes.
  // Skipping those nodes would let cycles hide and dependencies leak.
  for (let i = 0; i < ready.length; i++) {
    const parent = ready[i];
    if (tagged && parent.bits !== missing) parent.row.basisFrame = basisFrame(parent.bits);
    if (!parent.children) continue;
    for (const { child, premise } of parent.children) {
      if (!parent.visible) child.visible = false;
      if (tagged && premise) child.bits |= parent.bits;
      // Replacing a source prompts re-examination even several levels downstream.
      // Replacing an entry is itself expected to retire the old version and does
      // not on its own taint the new one. Reply context is not a truth premise.
      if (premise) {
        if (!parent.row.current || parent.row.basisChanged) child.row.basisChanged = true;
        // Preserve the author's own review flag. A pending source does not
        // mean the author declared the derived entry tentative.
        if (parent.row.review || parent.row.basisReview) child.row.basisReview = true;
      }
      if (--child.waiting === 0) ready.push(child);
    }
  }
  requireValid(ready.length === nodes.size, 'LEDGER_CYCLE');
  for (const row of table.values()) {
    const node = nodes.get(row);
    if (!(node ? node.visible : allowed(row))) table.delete(row.id);
  }
  return table;
}
