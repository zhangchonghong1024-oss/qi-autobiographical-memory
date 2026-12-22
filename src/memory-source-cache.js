/**
 * 搜索和派生材料核对共用同一份文件快照。只保留进程内的原件，未附任何读者的
 * 权限、判断或排序。这里不放行内容，调用方仍须逐项过闸。
 */
import path from 'node:path';
import { accountScopeOf } from './qq-account-scope.js';
import { promptReaderKey, receiptVersion, visibilityFingerprint } from './memory-sovereignty.js';
import { dialogueReceipts, receiptAttribution } from './memory-inbox.js';
import { computeTextHash, computeTraceHash, freezeReadRecord, mapLegacyArchiveRecord, readMemoryLines, readVersionedFile,
  readTracesWithIntegrityCheck, sourceReadBinding, sourceVersion, traceTurnLayout, validTextHash } from './memory-trace.js';
export { sourceVersion };

const archives = new Map();
const traces = new Map();

// 各版仍有自己的整表与过闸缓存。只有不可改的原始行可以按块共享，
// 不保留上一版快照的引用。新加的限制仍能跨块收起旧件。
const archiveParts = new WeakMap();
const PART_ROWS = 4096;
export function promptArchiveBatches(archive) {
  return archive ? archiveParts.get(archive)?.parts ?? [archive.rows] : [];
}
function rememberParts(source, prior, next) {
  const parts = [];
  for (let i = 0; i < source.rows.length; i += PART_ROWS) {
    const previous = prior?.parts[parts.length];
    parts.push(previous?.length === PART_ROWS ? previous : Object.freeze(source.rows.slice(i, i + PART_ROWS)));
  }
  archiveParts.set(source, { parts: Object.freeze(parts), next });
}

function parseArchive(file, expected, visit, append) {
  const rows = [];
  let incomplete = false;
  for (const line of readMemoryLines(file, expected, append)) {
    if (line === null) { incomplete = true; continue; }
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (!row?.id) { incomplete = true; continue; }
      if (visit) visit(row);
      else rows.push(freezeReadRecord(row));
    } catch { incomplete = true; }
  }
  return { rows: Object.freeze(append?.reused ? append.rows.concat(rows) : rows), incomplete };
}

function parseTraces(file, expected) {
  const { records, corrupted, missing } = readTracesWithIntegrityCheck(file, { immutable: true, expected });
  // 可解析但降级的原迹仍在 records 里，会检查其来源。无法解析的行则不能证明引用可见。
  const incomplete = missing || corrupted.some((r) => ['invalid_utf8', 'json_parse_error', 'not_an_object'].includes(r.reason));
  return { rows: Object.freeze(records), incomplete };
}

function snapshot(cache, file, parse) {
  const key = sourceVersion(file);
  if (!key) { cache.delete(file); return null; }
  const hit = cache.get(file);
  if (hit?.key === key) return hit;
  cache.delete(file);
  const prior = !hit?.incomplete && archiveParts.get(hit);
  const append = cache === archives ? { prior: prior?.next, rows: hit?.rows } : undefined;
  const loaded = Object.freeze({ key, ...parse(file, sourceReadBinding(file, key), undefined, append) });
  if (key !== sourceVersion(file)) throw new Error('记忆文件读取期间发生变化');
  if (append) rememberParts(loaded, append.reused ? prior : null, append.next);
  selections.set(loaded.rows, {});
  cache.set(file, loaded);
  if (cache.size > 4) cache.delete(cache.keys().next().value);
  return loaded;
}

// For a historical read pinned to a specific content digest. A cached
// selection from another instant must never replace the requested bytes.
export function visitBoundArchive(file, expected, visit) {
  if (typeof expected !== 'string' || !expected || typeof visit !== 'function') throw new Error('全档版本或核验方法缺失');
  return !parseArchive(file, expected, visit).incomplete;
}

export function archiveSource(file) {
  return snapshot(archives, file, parseArchive);
}

export function traceSource(file) {
  return snapshot(traces, file, parseTraces);
}

// 同一份不可修改的原件，按实际主权水位、读者和用途分开保留过闸结果。
// 水位改变整组失效。热卡和外部传入的可变材料不使用此缓存。
const selections = new WeakMap();
export function sourceVisibility(rows, gate, context) {
  const version = visibilityFingerprint(gate.state);
  let epoch = selections.get(rows);
  if (epoch?.version !== version) {
    const cacheable = Boolean(epoch);
    epoch = { version, scopes: new Map() };
    if (cacheable) selections.set(rows, epoch);
  }
  const key = JSON.stringify([context?.channel, context?.origin, promptReaderKey(context)]);
  const existing = epoch.scopes.get(key);
  if (existing) return existing;
  const mask = new Uint8Array(rows.length);
  for (let i = 0; i < rows.length; i++) if (gate.isVisible(rows[i], context)) mask[i] = 1;
  const selection = Object.freeze({ has: (index) => mask[index] === 1 });
  epoch.scopes.set(key, selection);
  if (epoch.scopes.size > 4) epoch.scopes.delete(epoch.scopes.keys().next().value);
  return selection;
}

/** 只核对派生材料时，未加载的文件逐行读过即放，不为它分配整份检索缓存。 */
export function visitHiddenSources(file, kind, gate, context, visit) {
  const key = sourceVersion(file);
  if (!key) return true;
  const loaded = (kind === 'archive' ? archives : traces).get(file);
  if (loaded?.key === key) {
    if (loaded.incomplete) return false;
    const visible = sourceVisibility(loaded.rows, gate, context);
    for (let i = 0; i < loaded.rows.length; i++) if (!visible.has(i)) visit(loaded.rows[i]);
  } else {
    for (const line of readMemoryLines(file, sourceReadBinding(file, key))) {
      if (line === null) return false;
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object' || Array.isArray(row) || (kind === 'archive' && !row.id)) return false;
      if (!gate.isVisible(row, context)) visit(row);
    }
  }
  return key === sourceVersion(file);
}

const traceMaps = new WeakMap();
export function traceIndex(file) {
  const source = traceSource(file);
  if (!source) return new Map();
  if (traceMaps.has(source)) return traceMaps.get(source);
  const byId = new Map();
  for (const row of source.rows) if (row?.trace_id) {
    byId.set(row.trace_id, byId.has(row.trace_id) ? null : row);
  }
  traceMaps.set(source, byId);
  return byId;
}

// 只缓存不可变快照的行号，不缓存上一轮的放行结果。同号不唯一时不能靠读到的顺序决定来处。
const referencePositions = new WeakMap();
function locate(source, key, id) {
  if (!source) return undefined;
  let positions = referencePositions.get(source);
  if (!positions) {
    positions = new Map();
    for (const [i, row] of source.rows.entries()) {
      const value = row?.[key];
      if (value) positions.set(value, positions.has(value) ? -1 : i);
    }
    referencePositions.set(source, positions);
  }
  return positions.get(id);
}

// 旧段只建立临时视图。索引依附已校验且不可变的原迹，不向外传递收件、账号、
// 消息号或引用关系。隐私闸门在每次读取时另过，不能继承上一次的放行结果。
const layouts = new WeakMap();
function receiptLayouts(file, state) {
  const dir = path.dirname(file);
  const version = receiptVersion(state, dir);
  if (!version || path.basename(file) !== 'traces.jsonl') return;
  const source = traceSource(file);
  if (!source || source.incomplete) return;
  const cached = layouts.get(source.rows);
  if (cached?.version === version) return cached.index;
  const index = new Map();
  const unique = traceIndex(file);
  for (const [row, entry] of dialogueReceipts(dir, source.rows)) {
    if (unique.get(row.trace_id) !== row) continue;
    const turns = receiptAttribution(row, entry);
    if (!turns) continue;
    const view = traceTurnLayout({ ...row, payload: { ...row.payload, turns } });
    if (view.turnLayout?.length !== turns.length) continue;
    const times = turns.map(t => Date.parse(t.at));
    const excerpts = turns.map(t => Boolean(t.text_hash));
    for (const [i, clipped] of excerpts.entries()) if (clipped) view.turnLayout[i].excerpt = true;
    const key = computeTextHash(JSON.stringify([memoryReferenceKey(row), times, view.turnLayout, excerpts]));
    view.fromReceipts = true;
    if (times.some((value, i) => i && value === times[i - 1])) view.receiptTies = true;
    index.set(row.trace_id, { row, ...freezeReadRecord({ view, times, key }) });
  }
  if (receiptVersion(state, dir) !== version || traceSource(file) !== source) return;
  layouts.set(source.rows, { version, index });
  return index;
}

// 每次同步搜索创建一个读者。原生结构一旦存在，即便损坏也不可从别处替换。
// 这里的时间与校验键只供同一次查询使用，输出只带 view。
export function turnReader(file, gate, context) {
  return makeTurnReader(gate, context, file && (() => receiptLayouts(file, gate.state)));
}

// 同一次同步查找内，命中一万段也只在首尾核两次磁盘版本。每段仍独立过闸。
// 不把临时读者留给下一次请求。变化期间得到的页不交付。
export function readTurnBatch(file, gate, context, collect) {
  let active = true, index;
  const read = makeTurnReader(gate, context, file && (() => {
    if (!active) return;
    if (index === undefined) index = receiptLayouts(file, gate.state) ?? null;
    return index;
  }));
  try {
    const result = collect(read);
    if (index && index !== receiptLayouts(file, gate.state)) throw Error('核对旧段位置期间，原件或权限发生变化');
    return result;
  } finally {
    active = false;
    index = null;
  }
}

function makeTurnReader(gate, context, resolve) {
  return r => {
    const native = () => ({ view: traceTurnLayout(r) });
    if (!resolve || r?.provenance?.source_type !== 'first_hand_dialogue' || r.payload?.turns !== undefined ||
        r.epistemic_degraded || r.epistemic?.claim_level !== 'observed_utterance' || !gate.isVisible(r, context)) return native();
    let hit;
    try { hit = resolve()?.get(r.trace_id); }
    catch { return native(); }
    if (!hit || !gate.isVisible(hit.row, context) || (r !== hit.row &&
        (r.content_hash !== computeTraceHash(r) || memoryReferenceKey(r) !== memoryReferenceKey(hit.row)))) return native();
    return { view: hit.view, times: hit.times, key: hit.key };
  };
}

// 只核一段私聊的结构和来路。调用方先核对可见范围与绑定的版本，临时表不传给读者。
const localMessageId = s => typeof s === 'string' && /^-?[1-9]\d{0,15}$/.test(s) && Number.isSafeInteger(Number(s));

export function dialogueProof(r, layout) {
  const present = value => typeof value === 'string' && value.trim().length > 0;
  if (!layout?.length || !Array.isArray(r.payload?.turns) || r.epistemic?.claim_level !== 'observed_utterance') return {};
  // 在已可见的私聊内，署名缺失不抹去核过的引用。不能靠会话键将旧外域升级为主人材料。
  const unresolved = layout.some(t => t.attribution === 'unknown' || t.attribution === 'conflict');
  if (unresolved ? r.privacy_domain !== 'shared_external' || r.payload.private_dialogue !== true
    : r.privacy_domain !== 'shared_with_owner' || r.payload.private_dialogue !== undefined) return {};
  const { turns, conversation_key: key, message_count: count, qq_scope: account } = r.payload;
  const refs = r.evidence_refs;
  if (!present(key) || !/^private:[^\s]+$/.test(key) || key !== r.provenance?.channel ||
      turns.length !== count || !Array.isArray(refs) || count !== refs.length || new Set(refs).size !== count ||
      r.event_span?.start_at !== turns[0].at || r.event_span?.end_at !== turns.at(-1).at ||
      computeTraceHash(r) !== r.content_hash) return {};
  const slots = new Map(), times = [];
  for (const [i, t] of turns.entries()) {
    if (!present(t.ref) || t.ref !== refs[i] || !present(t.speaker) || !present(t.text)) return {};
    const ms = typeof t.at === 'string' ? Date.parse(t.at) : NaN;
    if (!Number.isSafeInteger(ms) || new Date(ms).toISOString() !== t.at || (i && ms < times[i - 1])) return {};
    times.push(ms);
    if (localMessageId(t.message_id)) slots.set(t.message_id, slots.has(t.message_id) ? -1 : i);
  }
  // 旧档没有核过账号，可以读同段的发言先后，不能用碰巧相同的编号连边。
  const scoped = Boolean(account && account === accountScopeOf(r));
  const canonical = turns.every(t => t.message_id === undefined || localMessageId(t.message_id));
  return { slots, times, scoped, canonical };
}

// 新指针锚定的是当时那份资料。评分、清晰度与入档动作本身不改变出处。
// 只把摘要交给派生记录，不把原句、平台号、会话或账号复制过去。
export function memoryReferenceKey(row) {
  if (!row?.trace_id || !row.content_hash) return null;
  const raw = row.legacy_raw;
  return computeTraceHash({
    payload: {
      id: row.trace_id, hash: row.content_hash,
      at: raw ? raw.createdAt ?? raw.at ?? raw.created_at ?? null : row.created_at,
      domain: row.privacy_domain, legacy: !!raw,
    },
    provenance: raw ? {
      conversation: raw.conversationKey ?? raw.conversation_key, scope: accountScopeOf(raw),
      sender: !!raw.isSelf, owner: !!raw.isOwner, speaker: raw.speaker ?? '', message: raw.messageId ?? raw.message_id,
      refs: raw.messageRefs ?? raw.message_refs ?? [], original: raw.original_text_hash,
      source: raw.sourceId ?? raw.source_id ?? '', merged: raw.mergedFrom ?? [], platform: raw.platform ?? '',
      reply: raw.botReply || '', replyAt: raw.botReplyAt || '',
    } : row.provenance,
  });
}

// 只比较已过闸的原件实际保存的标记，不凭措辞、回答次序或名称推断共同来路。
function messageMarks(row) {
  const raw = row.legacy?.mapped ? row.legacy_raw : null;
  const box = raw ?? row.payload;
  const scope = accountScopeOf(box);
  const thread = raw ? raw.conversationKey ?? raw.conversation_key : box?.conversation_key;
  if (!scope || row.privacy_domain !== 'shared_with_owner' || typeof thread !== 'string' || !/^private:[^\s]+$/.test(thread)
    || (box.qqScope !== undefined && box.qq_scope !== undefined && box.qqScope !== box.qq_scope)) return null;
  if (raw) {
    if ((raw.platform && raw.platform !== 'qq') || (raw.conversation_key !== undefined && raw.conversation_key !== thread)
        || !Array.isArray(raw.messageRefs)) return null;
  } else {
    const proof = dialogueProof(row, traceTurnLayout(row).turnLayout);
    if (!proof.scoped || !proof.canonical) return null;
  }
  const byId = new Map();
  for (const item of raw ? raw.messageRefs : box.turns) {
    const id = item?.message_id;
    if (!localMessageId(id) || byId.has(id)) return null;
    if (raw && (item.qq_scope !== scope || (item.qqScope !== undefined && item.qqScope !== scope))) return null;
    const hash = !raw && item.text_hash === undefined ? computeTextHash(item.text) : item.text_hash;
    const original = item.original_text_hash;
    if (!validTextHash(hash) || (original !== undefined && !validTextHash(original))) return null;
    byId.set(id, [hash, original ?? ''].join('|'));
  }
  return { scope, thread, byId };
}

export function sourceRelation(a, b) {
  if (!a || !b) return 'unbound';
  if (a.trace_id === b.trace_id) return memoryReferenceKey(a) === memoryReferenceKey(b) ? 'same_record' : 'same_id';
  const left = messageMarks(a), right = messageMarks(b);
  let overlap = false, conflict = false;
  if (left && right && left.scope === right.scope && left.thread === right.thread) {
    for (const [id, digest] of left.byId) {
      if (!right.byId.has(id)) continue;
      if (digest === right.byId.get(id)) overlap = true;
      else conflict = true;
    }
  }
  if (conflict) return overlap ? 'mixed_marker' : 'check_marker';
  return overlap ? 'shared_marker' : 'different_records';
}

export function memoryReferenceReader(dir, gate, context, {
  tracesPath = path.join(dir, 'traces.jsonl'), archivePath = path.join(dir, 'memory-card-full.jsonl'),
} = {}) {
  let traces, archive, hot, loaded = false;
  function load() {
    traces = tracesPath ? traceSource(tracesPath) : null;
    archive = archivePath ? archiveSource(archivePath) : null;
    const file = path.join(dir, 'memory-card.json');
    const stamp = sourceVersion(file, { digest: true });
    if (stamp) {
      const card = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(file, stamp)));
      if (!Array.isArray(card?.records) || sourceVersion(file, { digest: true }) !== stamp) throw Error('热卡无法核对');
      hot = { rows: card.records };
    }
    loaded = true;
  }
  return (id, { key, view } = {}) => {
    if (!id || gate.state?.warnings?.length || (view !== undefined && !['card', 'archive'].includes(view))) return null;
    try {
      if (!loaded) load();
      if (traces?.incomplete || archive?.incomplete) return null;
      const a = locate(traces, 'trace_id', id), b = locate(archive, 'id', id), c = locate(hot, 'id', id);
      if ([a, b, c].includes(-1) || (a !== undefined && (b !== undefined || c !== undefined))) return null;
      const choices = [];
      if (a !== undefined) choices.push(['trace', traces.rows[a]]);
      if (b !== undefined) choices.push(['archive', mapLegacyArchiveRecord(archive.rows[b])]);
      if (c !== undefined) choices.push(['card', mapLegacyArchiveRecord(hot.rows[c])]);
      if (!choices.length || choices.some(([, row]) => row.epistemic_degraded || !gate.isVisible(row, context))) return null;
      // 同号长短、回复、来处或逐句依据不同，不能默认先取热卡或档案。
      if (choices.length > 1 && !key && !view && memoryReferenceKey(choices[0][1]) !== memoryReferenceKey(choices[1][1])) return null;
      return choices.find(([kind, row]) => (!view || view === kind) && (!key || memoryReferenceKey(row) === key))?.[1] ?? null;
    } catch { return null; }
  };
}
