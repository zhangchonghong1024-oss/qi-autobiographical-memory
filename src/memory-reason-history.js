// Reverse lookup inside an already authorized owner conversation. Nothing here
// is a new fact or an autonomous action. In particular a second grading is NOT
// evidence of a change of mind. Never create an index of private explanations.
import path from 'node:path';
import { hash } from 'node:crypto';
import { parsedCardSourceKey } from './autobiography/source.mjs';
import { accountKey } from './qq-account-scope.js';
import { continuedTurn } from './memory-archive-query.js';
import { cardSourceVeto, cardSourceWindow } from './memory-inbox-evidence.js';
import { originalGap } from './memory-archive-proof.js';
import { inspectJudgments, judgmentPaths, reviewSourceKey } from './memory-judgments.js';
import { sourceVersion, visitBoundArchive } from './memory-source-cache.js';
import { OWNER_REPLY_MS, computeTextHash, isCollectedMemory, readMemoryLines, readVersionedFile } from './memory-trace.js';
import { createVisibilityGate, DEFAULT_VISIBILITY_CONTEXT, receiptVersion, searchVisibilityContext, visibilityStateCurrent } from './memory-sovereignty.js';
import { rawOnlyMessage } from './memory-tape-fields.js';
import { recordedInstant } from './memory-view-chain.js';
import { snapshotHints } from './memory-reason-snapshots.js';
import { SENSITIVE_RE, SECRET_TOKEN_RE } from './sensitive.js';

const memoryId = /^mem_[A-Za-z0-9_.:-]{1,116}$/;
const accountId = /^[a-f0-9]{64}$/;
const secret = new RegExp(SECRET_TOKEN_RE.source);
const digest = value => hash('sha256', JSON.stringify(value));
const stamp = file => sourceVersion(file, { digest: true });

// The words must occur together in a single field. A cue in a letter or a
// later reason must not join one in an earlier version to create a match.
function matchingField(j, version, { focus, cues }) {
  if (focus === 'again' && version < 2) return;
  if (focus === 'reappraisal' && j.trigger_type !== 'mismatch_reappraisal') return;
  if (focus === 'mismatch' && !j.mismatch_note) return;
  if (focus === 'reflection' && j.trigger_type !== 'deep_reflection') return;
  const reason = j.why || '', gap = j.mismatch_note || '';
  if (!reason && !gap) return;
  for (const s of [reason, gap]) if (s.includes('\ufffd') || SENSITIVE_RE.test(s) || secret.test(s)) return;
  if (!cues.length) return '按类别查阅';
  const contains = text => text && cues.every(word => text.includes(word));
  if (contains(gap)) return contains(reason) ? '理由与落差各自命中' : '命中落差';
  if (focus !== 'mismatch' && contains(reason)) return '命中理由';
}

// A negative filter on the exact terms can spare hundreds of thousands
// of version names. A backslash may encode any part of a match, including
// the identifier. In that case always decode. The complete authoritative
// scan still checks the log and every reuse of a selected version name.
function sparseTargets(file, revision, { cues }) {
  if (!cues.length || Number.parseInt(revision, 10) < 8 * 1024 * 1024) return;
  const ids = new Set();
  let mentions = 0;
  for (const line of readMemoryLines(file, revision)) {
    if (!line || (!line.includes('\\') && !cues.every(word => line.includes(word)))) continue;
    const row = JSON.parse(line);
    if (typeof row?.id !== 'string' || !memoryId.test(row.id)) continue;
    if (![row.why, row.mismatch_note].some(s => typeof s === 'string' && cues.every(word => s.includes(word)))) continue;
    ids.add(row.id);
    // Abandon the optimization only. No result is accepted from a prefix.
    if (ids.size > 1024 || ++mentions > 4096) return;
  }
  return ids;
}

// Keep positions and source bindings, never a copy of every reason. The
// verifier assigns the physical version while checking predecessor links.
// A slot is local to this scan, never stored or sent to another reader.
function candidates(dir, revision, query, requested) {
  const slots = new Map(), ids = [], target = [], versions = [], lines = [];
  // Slots and result positions are already dense local numbers. The
  // corresponding arrays hold no notes or card texts, only comparisons.
  const bindings = [], checkedCards = [];
  // Inverse calls normally select only one or two records. Their already
  // verified full fields can serve this page after the last line passes.
  // A large match falls back to the existing position-only second read.
  let small = requested ? new Map() : null, chars = 0;
  const checked = inspectJudgments(dir, {
    expectedContent: revision, verifyRows: [],
    recordedTargets: requested ?? sparseTargets(judgmentPaths(dir).file, revision, query),
    visitRecorded(j, number, version) {
      if (!memoryId.test(j.id) || !matchingField(j, version, query)) return;
      let slot = slots.get(j.id);
      if (slot === undefined) {
        slot = ids.length;
        slots.set(j.id, slot);
        ids.push(j.id);
      }
      const source = j.reviewed_source ?? j.recorded_source;
      if (source) checkedCards[slot] = true;
      bindings.push(source);
      if (small) {
        chars += (j.why?.length ?? 0) + (j.mismatch_note?.length ?? 0);
        if (small.size >= 32 || chars > 65536) small = null;
        else small.set(number, j);
      }
      target.push(slot);
      versions.push(version);
      lines.push(number);
    },
  });
  if (checked.unreadable || checked.malformed) throw new Error('未能核对判断记录');
  const blocked = new Uint8Array(ids.length);
  for (const id of checked.unverified) if (slots.has(id)) blocked[slots.get(id)] = 1;
  return { slots, ids, blocked, target, versions, lines, bindings, checkedCards, keys: [], small };
}

function ownerCard(row, { key, account, originalAccount }) {
  if (!row || row.conversationKey !== key || rawOnlyMessage(row) || row.private !== true || row.groupId || row.groupName ||
    [row.conversation_key, row.payload?.conversation_key].some(k => k !== undefined && k !== key) ||
    row.kind === 'group' || (row.platform ?? 'qq') !== 'qq' || (row.scope ?? 'qq') !== 'qq' ||
    (row.privacy_domain ?? 'shared_with_owner') !== 'shared_with_owner' ||
    (row.privacyDomain ?? 'shared_with_owner') !== 'shared_with_owner' ||
    typeof row.text !== 'string' || !row.text.trim()) return false;
  const who = row.source;
  if (who !== 'qq-owner' && who !== 'qq-self') return false;
  if (row.isSelf !== undefined && row.isSelf !== (who === 'qq-self')) return false;
  if (row.isOwner !== undefined && row.isOwner !== (who === 'qq-owner')) return false;
  const labels = [row.qqScope, row.qq_scope, row.payload?.qq_scope].filter(x => x !== undefined);
  return labels.length ? labels.every(x => x === account) : account === originalAccount;
}

// An id only binds to one readable card. For same-turn aliases we err on the
// side of withholding: even a separately numbered long bubble cannot unlock a
// hidden twin. The key is used only to exclude, never to assign a judgment.
const turn = row => row.createdAt && row.source && row.conversationKey && row.text
  ? digest([row.createdAt, row.source, row.conversationKey, row.text]) : '';
const location = row => JSON.stringify([row.createdAt, row.speaker, row.source, row.conversationKey]);

// Only a card at one of the selected times can suppress a different id.
// This prefilter never authorizes anything. It is only used on large
// immutable reads. bind() still validates all rows and every id collision.
function archiveTimes(archive, older, slots) {
  const times = new Set();
  // Candidate ids have a restricted alphabet. When a valid JSON object
  // has one and contains no escapes, the literal key and quoted id must
  // occur together. Include duplicates, nested ids and escaped forms.
  // bind() below still parses and validates every line of this archive.
  const pair = /"id"\s*:\s*"(mem_[A-Za-z0-9_.:-]{1,116})"/g;
  for (const line of readMemoryLines(archive, older)) {
    if (line === null) throw new Error('全档不可核');
    if (!line.trim()) continue;
    if (!line.includes('\\')) {
      pair.lastIndex = 0;
      let m;
      while ((m = pair.exec(line)) && !slots.has(m[1])) {}
      if (!m) continue;
    }
    const row = JSON.parse(line);
    if (slots.has(row?.id)) times.add(row.createdAt);
  }
  return times;
}

function bind({ slots, blocked, checkedCards, keys, present, sourceTimes }, scope, state, sourceVeto) {
  if (!slots.size) return;
  const file = path.join(scope.memoryDir, 'memory-card.json');
  const archive = path.join(scope.memoryDir, 'memory-card-full.jsonl');
  const current = stamp(file), older = stamp(archive);
  if (!current) throw new Error('热卡不可核');
  const hot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(file, current)))?.records;
  if (!Array.isArray(hot)) throw new Error('热卡不可核');
  const hidden = new Set(), gate = createVisibilityGate(state);
  if (!sourceTimes && slots.size <= 8192 && Number.parseInt(older, 10) >= 8 * 1024 * 1024)
    sourceTimes = archiveTimes(archive, older, slots);
  const veto = sourceVeto ?? cardSourceVeto(scope, gate, slots.size <= 8192);
  const active = new Map(), places = new Map(), times = sourceTimes ?? new Set(), repeated = new Set(), continued = [];
  const saved = new Uint8Array(slots.size);
  for (const row of hot) {
    const slot = slots.get(row?.id);
    if (slot === undefined) continue;
    if (active.has(slot)) blocked[slot] = 1;
    active.set(slot, row);
    times.add(row.createdAt);
    const key = location(row);
    if (!places.has(key)) places.set(key, row.id);
    else repeated.add(key);
  }
  // In a passage view an otherwise unrelated marked copy can still be
  // the very same message. Check it even outside the candidate time span.
  // For large sets keep one bounded batch and rescan after selection.
  const marks = [];
  let rescan = false;
  function inspect(row, fromArchive) {
    if (!row || typeof row !== 'object') throw new Error('卡片不可核');
    if (present && row.sensitive && !rescan) {
      if (marks.length < 128) marks.push(row);
      else { rescan = true; marks.length = 0; }
    }
    if (times.has(row.createdAt)) {
      const key = location(row);
      if (places.has(key) && places.get(key) !== row.id) repeated.add(key);
    }
    const slot = slots.get(row.id);
    // A different id can veto a candidate only at the exact same stored
    // createdAt (turn() and location() both include it). For an inverse
    // lookup and for a sparse scan all archive candidates added their times.
    // An id collision itself is NEVER pruned, even at another time.
    if (slot === undefined && sourceTimes && typeof row.createdAt === 'string' && !times.has(row.createdAt)) return;
    if (slot === undefined && (row.conversationKey !== scope.key || !['qq-owner', 'qq-self'].includes(row.source))) return;
    if (row.sensitive || row.manual || row.firstMet || isCollectedMemory(row) ||
      !gate.isVisible(row, DEFAULT_VISIBILITY_CONTEXT) || !ownerCard(row, scope) || veto(row)) {
      const key = turn(row);
      if (key) hidden.add(key);
      if (slot !== undefined) blocked[slot] = 1;
      return;
    }
    if (slot === undefined || blocked[slot]) return;
    if (fromArchive) {
      if (saved[slot]) { blocked[slot] = 1; return; }
      saved[slot] = 1;
      const card = active.get(slot);
      if (card) {
        const gap = originalGap(card, row);
        if (gap) {
          if (gap !== 'content' || !continuedTurn(card, row)) blocked[slot] = 1;
          else continued.push(slot);
        }
        return;
      }
    }
    if (present) present.set(slot, row);
    if (checkedCards?.[slot]) keys[slot] = parsedCardSourceKey(row);
  }
  for (const row of hot) inspect(row, false);
  if (older && !visitBoundArchive(archive, older, row => inspect(row, true))) throw new Error('全档不可核');
  if (present?.size && (marks.length || rescan)) {
    const restrict = () => {
      if (!marks.length) return;
      const reader = searchVisibilityContext(DEFAULT_VISIBILITY_CONTEXT, [marks]);
      for (const [slot, card] of present) {
        if (!blocked[slot] && !gate.isVisible(card, reader)) blocked[slot] = 1;
      }
      marks.length = 0;
    };
    if (rescan) {
      const check = row => {
        if (row.sensitive) marks.push(row);
        if (marks.length === 128) restrict();
      };
      for (const row of hot) check(row);
      if (older && !visitBoundArchive(archive, older, check)) throw new Error('全档变化');
    }
    restrict();
  }
  for (const slot of continued) if (repeated.has(location(active.get(slot)))) blocked[slot] = 1;
  let needAliases = false;
  for (let slot = 0; slot < saved.length; slot++) {
    const card = active.get(slot);
    if (card) {
      if (hidden.size && hidden.has(turn(card))) blocked[slot] = 1;
    } else if (!saved[slot]) blocked[slot] = 1;
    else if (!blocked[slot]) needAliases = true;
  }
  // Only an excluded peer can suppress a distinct id. With such peers we
  // rescan archive-only targets, instead of retaining every conversation.
  if (hidden.size && needAliases && !visitBoundArchive(archive, older, row => {
    const slot = slots.get(row.id);
    if (slot !== undefined && !blocked[slot] && !active.has(slot) && hidden.has(turn(row))) blocked[slot] = 1;
  })) throw new Error('全档变化');
  if (stamp(file) !== current || stamp(archive) !== older) throw new Error('原件已变');
  return { hot: current, older };
}

// Optional, separate pass for the at most eight requested judgments. No
// private source text is retained for the complete set of matching cards.
function cardHints({ slots, blocked }, { memoryDir: dir }, wanted, versions) {
  const current = path.join(dir, 'memory-card.json');
  const archive = path.join(dir, 'memory-card-full.jsonl');
  const ids = new Set(wanted.map(hit => hit.id));
  const keep = new Map();
  function locate(row) {
    if (!ids.has(row.id) || blocked[slots.get(row.id)]) return;
    ids.delete(row.id);
    const at = recordedInstant(row.createdAt), first = row.messageRefs?.[0];
    if (!Number.isFinite(at) || row.mergedFrom?.length || first?.truncated || first?.original_text_hash ||
      (first && first.text_hash !== computeTextHash(row.text))) return;
    keep.set(row.id, { at, self: row.source === 'qq-self', text: row.text, number: first?.message_id || null });
  }
  const hot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(current, versions.hot)));
  for (const row of hot.records) locate(row);
  if (ids.size && (!versions.older || !visitBoundArchive(archive, versions.older, locate))) throw new Error('原件变化');
  if (stamp(current) !== versions.hot || stamp(archive) !== versions.older) throw new Error('原件变化');
  if (ids.size) throw new Error('原件缺失');
  return keep;
}

// For a broad lookup we need the next eight positions and evidence for
// the next cursor, not the exact size of the ledger. In pass one the most
// recent eligible match per id wins. Once an unbroken suffix supplies
// offset + 9 such ids, no older entry can displace any item on this page.
// Never infer exhaustion from this window. Fall back to the complete sort.
function leadingPage(index, offset, scope, state, veto) {
  const { ids, target, versions, lines, bindings } = index;
  const slots = new Map();
  const size = Math.max(64, 2 * (offset + 9));
  let start = target.length;
  while (start && slots.size < size) {
    const id = ids[target[--start]];
    if (!slots.has(id)) slots.set(id, slots.size);
  }
  const blocked = new Uint8Array(slots.size), keys = [], checkedCards = [];
  for (const [id, dest] of slots) {
    const src = index.slots.get(id);
    blocked[dest] = index.blocked[src];
    checkedCards[dest] = index.checkedCards[src];
  }
  const files = bind({ slots, blocked, keys, checkedCards }, scope, state, veto);
  const wanted = [];
  let distinct = 0;
  for (let i = target.length - 1; i >= start; i--) {
    const id = ids[target[i]], slot = slots.get(id);
    if (blocked[slot] || (bindings[i] && bindings[i] !== keys[slot])) continue;
    blocked[slot] = 1;
    if (distinct++ < offset) continue;
    if (wanted.length === 8) return { wanted, files, more: true };
    wanted.push({ id, version: versions[i], number: lines[i], source: bindings[i] });
  }
}

// Interleave by memory, then by physical append order, not by claimed dates
// or score. Neither an excluded entry nor another matching field consumes a slot.
function arrange({ target, versions, ids, lines, keys, bindings, blocked }, offset) {
  const seen = new Uint32Array(ids.length), pass = new Uint32Array(lines.length);
  const order = new Uint32Array(lines.length);
  let count = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const slot = target[i];
    if (blocked[slot] || (bindings[i] && bindings[i] !== keys[slot])) continue;
    pass[i] = seen[slot]++;
    order[count++] = i;
  }
  // Stable sort preserves reverse file order within each pass.
  const eligible = order.subarray(0, count).sort((a, b) => pass[a] - pass[b]);
  const wanted = Array.from(eligible.subarray(offset, offset + 8), i => ({
    id: ids[target[i]], version: versions[i], number: lines[i], source: bindings[i],
  }));
  return { total: count, wanted };
}

const date = value => Number.isFinite(recordedInstant(value)) ? value : null;
const origins = new Map([
  ['mismatch_reappraisal', '重评标记'], ['deep_reflection', '深思标记'],
  ['initial_impression', '初次印象标记'], ['routine_note', '随记标记'],
]);

function extract(file, revision, wanted, query, small) {
  if (!wanted.length) return [];
  const requested = new Map(wanted.map((hit, index) => [hit.number, { hit, index }]));
  const result = [];
  function take({ hit, index }, row) {
    const match = matchingField({ ...row, why: row.why?.trim(), mismatch_note: row.mismatch_note?.trim() }, hit.version, query);
    if (!match || row.id !== hit.id || (row.reviewed_source ?? row.recorded_source) !== hit.source) throw new Error('判断定位已变');
    result[index] = {
      id: hit.id, version: hit.version, match, bound: Boolean(row.reviewed_source), recordedSource: Boolean(row.recorded_source),
      trigger: origins.get(row.trigger_type), recorded: date(row.recorded_at), marked: date(row.at),
      why: (row.why ?? '').trim(), mismatch: (row.mismatch_note ?? '').trim(),
    };
  }
  if (small) {
    for (const [number, slot] of requested) take(slot, small.get(number));
  } else {
    let number = 0;
    for (const line of readMemoryLines(file, revision)) {
      const item = requested.get(++number);
      if (item) take(item, JSON.parse(line));
    }
  }
  if (result.filter(Boolean).length !== wanted.length) throw new Error('判断缺失');
  return result;
}

function allowedScope(scope, state) {
  const { memoryDir, key, account, originalAccount } = scope;
  const peer = typeof key === 'string' && /^private:[1-9]\d{0,15}$/.test(key) && accountKey(key.slice(8));
  if (!peer || ![account, originalAccount].every(a => typeof a === 'string' && accountId.test(a)) ||
      account === peer || !path.isAbsolute(memoryDir) || state.warnings?.length ||
      !receiptVersion(state, memoryDir) || !visibilityStateCurrent(state, memoryDir)) return null;
  return true;
}

// Internal to an explicit comparison, not a raw card endpoint. Select only
// the authorized input to the match. Hot and historical copies must pass
// the same dependency checks as the private reason lookup.
export function passageCard(scope, state, id, expected) {
  if (!memoryId.test(id) || !allowedScope(scope, state)) return null;
  const blocked = new Uint8Array(1), present = new Map();
  bind({ slots: new Map([[id, 0]]), blocked, present }, scope, state);
  const row = present.get(0);
  if (blocked[0] || !visibilityStateCurrent(state, scope.memoryDir)) return null;
  if (expected && (!row || parsedCardSourceKey(row) !== expected)) return null;
  return passageFields(row);
}

function passageFields(row) {
  if (!row || row.mergedFrom?.length || !date(row.createdAt)) return null;
  const self = row.source === 'qq-self';
  const refs = row.messageRefs ?? [];
  // Older owner cards can acquire new self replies. In that case the
  // first stored reference is a self bubble, not a number for the owner.
  const firstSelf = !self && !!refs[0]?.inbox_key;
  const body = self ? refs : firstSelf ? [] : refs.slice(0, 1);
  const answer = self ? [] : firstSelf ? refs : refs.slice(1);
  const pieces = entries => entries.map(r => ({
    number: r.message_id ? String(r.message_id) : '', hash: r.text_hash,
    incomplete: Boolean(r.truncated || r.original_text_hash),
  }));
  return {
    self, at: row.createdAt, text: row.text, body: pieces(body),
    ...(typeof row.botReply === 'string' && row.botReply && !self &&
      { reply: row.botReply, answer: pieces(answer), end: row.botReplyAt || null }),
  };
}

// First narrow an inverse lookup by exact text and time. This is only a
// negative filter. Re-read all aliases of each selected card with bind(),
// then verify the entire arrangement of utterances using the forward rules.
function cardsAtSpeech(scope, state, query, open) {
  const { memoryDir: dir } = scope;
  const gate = createVisibilityGate(state);
  const area = cardSourceWindow(scope, gate, query.refs[0].split('.')[1]);
  if (area.limited) return { limited: true };
  const current = open(area);
  if (!current) return null;
  const { anchor, locate } = current;
  const when = recordedInstant(anchor.recordedAt);
  const slots = new Map(), sourceTimes = new Set();
  let limited = false;
  const consider = row => {
    if (limited || typeof row?.id !== 'string') return;
    const self = row.source === 'qq-self';
    if (self && anchor.speaker !== 'self') return;
    const attached = !self && anchor.speaker === 'self';
    const text = attached ? row.botReply : row.text;
    if (typeof text !== 'string' || text.length > 8192 || !text.includes(anchor.text)) return;
    const at = recordedInstant(row.createdAt);
    if (!Number.isFinite(at) || Math.abs(when - at) > (attached ? OWNER_REPLY_MS : self ? 180000 : 0) ||
        !memoryId.test(row.id) || !ownerCard(row, scope) || row.mergedFrom?.length ||
        row.manual || row.sensitive || row.firstMet || isCollectedMemory(row) ||
        !gate.isVisible(row, DEFAULT_VISIBILITY_CONTEXT) || area.veto(row)) return;
    sourceTimes.add(row.createdAt);
    if (!slots.has(row.id)) {
      if (slots.size === 256) limited = true;
      else slots.set(row.id, slots.size);
    }
  };
  const hot = path.join(dir, 'memory-card.json'), cold = path.join(dir, 'memory-card-full.jsonl');
  const first = stamp(hot), other = stamp(cold);
  if (!first) return null;
  const saved = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(hot, first)));
  if (!Array.isArray(saved?.records)) return null;
  for (const row of saved.records) consider(row);
  if (other) {
    // No match can lose literal text unless JSON escaping was used. Read
    // all escaped lines. bind() still validates the ENTIRE archive; when
    // no candidate remains, perform that full validation here instead.
    for (const line of readMemoryLines(cold, other)) {
      if (line === null) return null;
      if (!line.includes('\\') && !line.includes(anchor.text)) continue;
      consider(JSON.parse(line));
    }
    if ((!slots.size || limited) && !visitBoundArchive(cold, other, () => {})) return null;
  }
  if (stamp(hot) !== first || stamp(cold) !== other) return null;
  if (limited) return { limited: true };
  const blocked = new Uint8Array(slots.size), present = new Map();
  const snapshots = bind({ slots, blocked, present, sourceTimes }, scope, state, area.veto);
  if (slots.size && (snapshots.hot !== first || snapshots.older !== other)) return null;
  const cards = new Map();
  for (const [id, slot] of slots) {
    if (blocked[slot]) continue;
    const row = present.get(slot), card = passageFields(row);
    if (card) cards.set(id, { card, key: reviewSourceKey(row) });
  }
  const selected = locate(cards);
  if (selected.limited) return { limited: true };
  const sources = new Map();
  for (const [id, position] of selected) {
    if (!cards.has(id)) return null;
    sources.set(id, { key: cards.get(id).key, position });
  }
  return { sources, recordedAt: anchor.recordedAt, speaker: anchor.speaker, legacy: current.legacy,
    ...(query.sameField && { sameField: current.sameField }) };
}

function speechOrigin(route, ref) {
  return { at: route.recordedAt, speaker: route.speaker, legacy: route.legacy, ref, cards: route.sources.size };
}

// Location alone does not require an annotation. This path does not open
// the judgment journal or depend on its contents, version, or availability.
export function sourceLocations(scope, state, query, offset, open) {
  if (!allowedScope(scope, state) || !query.refs) return null;
  const route = cardsAtSpeech(scope, state, query, open);
  if (!route || route.limited || !visibilityStateCurrent(state, scope.memoryDir)) return route?.limited ? route : null;
  // An utterance may be part of overlapping fields. Let the reader
  // intersect its direct links with ALL confirmed cards before pagination.
  if (query.sameField) {
    if (offset || !route.sameField) return null;
    return { origin: speechOrigin(route, query.refs[0]), peers: route.sameField(route.sources) };
  }
  const ids = [...route.sources.keys()].sort();
  if (offset && offset >= ids.length) return null;
  const rows = ids.slice(offset, offset + 8).map(id => ({ id, position: route.sources.get(id).position }));
  return { origin: speechOrigin(route, query.refs[0]), total: ids.length, rows };
}

// Internal to the owner-only episode reader. The host independently checks
// the permissions and bound files again after the worker returns.
export function reasonRows(scope, state, query, offset, open, sheet) {
  if (!allowedScope(scope, state)) return null;
  const { memoryDir } = scope;
  const file = judgmentPaths(memoryDir).file;
  const revision = stamp(file);
  if (!revision) return null;
  const route = query.refs && cardsAtSpeech(scope, state, query, open);
  if (query.refs && (!route || route.limited)) return route;
  const index = candidates(memoryDir, revision, query, route && new Set(route.sources.keys()));
  let versions, page;
  if (route) {
    // These cards already passed the full bind() check in this snapshot.
    // A version naming a different card revision is never reassigned.
    for (const [id, slot] of index.slots) index.keys[slot] = route.sources.get(id).key;
  } else {
    const windowed = index.ids.length >= 65536 && offset < 4096;
    const veto = windowed ? cardSourceVeto(scope, createVisibilityGate(state), true) : null;
    if (windowed) page = leadingPage(index, offset, scope, state, veto);
    versions = page?.files ?? bind(index, scope, state, veto);
  }
  const { wanted, total } = page ?? arrange(index, offset);
  if (!page && offset && offset >= total) return null;
  const rows = extract(file, revision, wanted, query, index.small);
  snapshotHints(sheet, scope, file, revision, wanted, rows);
  if (route) for (const r of rows) r.position = route.sources.get(r.id).position;
  const cards = !route && query.receipts && rows.length ? cardHints(index, scope, wanted, versions) : null;
  if (stamp(file) !== revision || !visibilityStateCurrent(state, memoryDir)) return null;
  const origin = route && speechOrigin(route, query.refs[0]);
  return { total, rows, cards, origin, more: page?.more };
}
