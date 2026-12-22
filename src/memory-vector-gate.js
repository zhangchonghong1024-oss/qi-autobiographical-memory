/**
 * 向量记忆过闸（记忆 v2.1 收尾，2026-12-05）。
 *
 * 向量记忆是另一套独立存储（vector-memory.jsonl + 索引），条目 id 是 vm_…，和热卡 / 原迹的 id 对不上，
 * 之前检索时完全没经过可见性闸门：记忆方式切到「向量」时，她收起或真删的话还能从【想起的旧事】里冒出来。
 * 这里按「正文」把两边对上：
 *   · 真删：屏障本来就存正文哈希，isPurged 直接命中；
 *   · 收起：把她收起的那些记忆（热卡 / 全量档案 / 原迹）的正文哈希收齐，向量条目正文命中就不给；
 *   · 旧向量和派生事实可能只剩引用。即使没有主权事件，三种来源也都要检查隐私域。
 * 收起集合按「主权文件内容水位 + 热卡 / 原迹文件大小与修改时间」缓存，平时每次唤醒只是一次 Map 查表。
 */
import { accountScopeOf } from './qq-account-scope.js';
import path from 'node:path';

import { createVisibilityGate, DEFAULT_VISIBILITY_CONTEXT, blockedByPurge, dialoguePrivacyViews, inboxVersion, loadSovereigntyForMemoryDir, messageKeysOf, sovereigntyVersion, visibilityFingerprint } from './memory-sovereignty.js';
import { computeTextHash, readVersionedFile, recordBodyText } from './memory-trace.js';
import { sourceVersion, visitHiddenSources } from './memory-source-cache.js';

const cache = new Map(); // 角色目录 + 读取范围 → 只供这个范围使用的来源索引

// 事实可能只带来源 id，老向量可能只带正文。按完整来源建一次内存索引，区分可解封与真删。
// 逐句哈希只用于缺少消息身份的旧向量，有精确身份的条目由原生闸门核对，避免误伤别的同文消息。
function hiddenSources(dir, state, gate, context, extra = []) {
  const shieldedHashes = new Set();
  const shieldedTexts = [];
  const hiddenIds = new Set();
  const purgedIds = new Set();
  const fragments = new Set();
  const deletedFragments = new Set();
  const legacy = new Set();
  const hiddenMessages = new Map(); // 旧记录的空标签保守匹配所有账号。
  const purgedMessages = new Set();
  const view = { shieldedHashes, shieldedTexts, hiddenIds, purgedIds, fragments, deletedFragments, legacy, hiddenMessages, purgedMessages };
  // 仅在已经隐藏的来源上核对逐句截段，去掉拼接标签，不能把精确异号的同文当成同一条。
  const hiddenDialogues = [];
  const remember = (text, exact) => {
    const body = String(text ?? '').normalize('NFC').trim();
    const hash = computeTextHash(body);
    if (!hash) return;
    if (!exact) legacy.add(hash);
    if (!shieldedHashes.has(hash)) { shieldedHashes.add(hash); shieldedTexts.push(body); }
  };
  const take = (row) => {
    if (!row) return;
    const deleted = blockedByPurge(row, state);
    for (const key of messageKeysOf(row)) {
      if (!hiddenMessages.has(key)) hiddenMessages.set(key, new Set());
      hiddenMessages.get(key).add(accountScopeOf(row));
      if (deleted) purgedMessages.add(key);
    }
    for (const id of [row.trace_id, row.id, row.sourceId].filter(Boolean)) {
      hiddenIds.add(id);
      if (deleted) purgedIds.add(id);
    }
    const fragment = (hash) => {
      if (!hash) return;
      fragments.add(hash);
      if (deleted) deletedFragments.add(hash);
    };
    const refs = Array.isArray(row.messageRefs) ? row.messageRefs : [];
    const turns = Array.isArray(row.payload?.turns) ? row.payload.turns : [];
    const precise = Boolean(row.conversationKey || row.payload?.conversation_key)
      && (refs.length || turns.length) && [...refs, ...turns].every((ref) => ref?.message_id);
    for (const ref of [row, row.payload, ...refs, ...turns]) {
      for (const hash of [ref?.text_hash, ref?.original_text_hash]) {
        fragment(hash);
        if (!precise && hash) legacy.add(hash);
      }
    }
    for (const turn of turns) {
      fragment(computeTextHash(turn?.text));
      remember(turn?.text, precise);
    }
    for (const text of [recordBodyText(row), row.botReply]) {
      fragment(computeTextHash(text));
      remember(text, precise);
    }
  };
  for (const row of extra) if (!gate.isVisible(row, context)) take(row);
  if (!dir) return view;
  try {
    const file = path.join(dir, 'memory-card.json');
    const stamp = sourceVersion(file, { digest: true });
    if (stamp) {
      // A transient other edition must not seed a reusable visibility filter.
      const bytes = readVersionedFile(file, stamp);
      const card = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!Array.isArray(card?.records)) view.failed = true;
      else for (const r of card.records) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) view.failed = true;
        else if (!gate.isVisible(r, context)) take(r);
      }
      if (sourceVersion(file, { digest: true }) !== stamp) view.failed = true;
    }
  } catch { view.failed = true; }
  try {
    const visitTrace = row => {
      if (row?.provenance?.source_type === 'first_hand_dialogue' && !row.payload?.turns?.length && row.evidence_refs?.length) {
        hiddenDialogues.push(row);
      } else take(row);
    };
    if (!visitHiddenSources(path.join(dir, 'traces.jsonl'), 'traces', gate, context, visitTrace)
      || !visitHiddenSources(path.join(dir, 'memory-card-full.jsonl'), 'archive', gate, context, take)) view.failed = true;
    const old = dialoguePrivacyViews(dir, hiddenDialogues, { onFragment: remember });
    for (const row of hiddenDialogues) take(old.get(row) ?? row);
  } catch { view.failed = true; }
  return view;
}

function indexFor(dir, context) {
  // 事实注入是她自己的上下文。不能借用普通检索的索引挡掉她的内省，反过来也不能借此放行。
  const scope = {
    channel: context?.channel === 'internal' ? 'internal' : 'external',
    origin: context?.origin === 'her_explicit_unseal' ? 'her_explicit_unseal' : 'system',
  };
  const slot = `${scope.channel}:${scope.origin}:${dir}`;
  const version = () => [sovereigntyVersion(dir), inboxVersion(dir), ...['memory-card.json', 'traces.jsonl', 'memory-card-full.jsonl']
    .map((file) => sourceVersion(path.join(dir, file)))].join('|');
  let hit = cache.get(slot);
  try {
    const key = version();
    if (key.includes('unreadable')) return { state: {}, failed: true };
    if (!hit || hit.key !== key) {
      cache.delete(slot);
      const state = loadSovereigntyForMemoryDir(dir);
      const gate = createVisibilityGate(state);
      hit = { key, state, gate, ...hiddenSources(dir, state, gate, scope) };
      if (state.warnings.length || version() !== key) hit.failed = true;
      if (!hit.failed) cache.set(slot, hit);
      if (cache.size > 16) cache.delete(cache.keys().next().value);
    }
  } catch { return { state: {}, failed: true }; }
  return hit;
}

/**
 * 给「没有 id 对得上」的派生文本（事实层、向量条目）用的可见性索引：
 * 主权状态 + 闸门 + 她收起的那些记忆的正文（哈希与原文，只在内存里，不写盘）。
 * @returns {{state:object, gate:object, shieldedHashes:Set<string>, shieldedTexts:string[]}|null}
 */
export function shieldedTextIndex(memoryDir, context = DEFAULT_VISIBILITY_CONTEXT) {
  const dir = String(memoryDir ?? '');
  if (!dir) return null;
  return indexFor(dir, context);
}

// 调用方手里的热卡或状态可能比落盘进度更新，也可能是旧快照。事实必须同时满足
// 本轮和磁盘两边的限制，任何一边的“可见”都不能覆盖另一边的“不可见”。
export function factSourceFilters(dir, context, gate, hotRows) {
  const disk = shieldedTextIndex(dir, context);
  if (!disk || disk.failed) return [disk];
  const state = gate.state;
  const same = visibilityFingerprint(state) === visibilityFingerprint(disk.state);
  const local = hiddenSources(same ? '' : dir, state, gate, context, hotRows);
  return [disk, { state, gate, ...local, failed: Boolean(state.warnings?.length || local.failed) }];
}

/**
 * 给一个记忆目录返回向量条目的过滤函数（entry => 可不可以出现）。
 * @param {string} memoryDir
 * @param {{context?:object}} [opts] 默认按最严的 external（自动浮现）
 */
export function vectorEntryGate(memoryDir, { context = DEFAULT_VISIBILITY_CONTEXT } = {}) {
  const dir = String(memoryDir ?? '');
  if (!dir) return () => true;
  const hit = indexFor(dir, context);
  // 已经按本次 origin 过闸。解封之后仍被拦下的来源（真删、第三方材料）不能再放行。
  return (entry) => {
    if (hit.failed || !entry || typeof entry !== 'object') return false;
    // 2026-12-06：向量条目若记了来源 id（sourceId / source_id / memoryId），先按 id 过闸；
    // 正文哈希只是兜底（向量库会把正文截到 1000 字，超长记忆的哈希对不上）。
    const sourceId = String(entry.sourceId ?? entry.source_id ?? entry.memoryId ?? '').trim();
    const text = String(entry.text ?? '');
    if (sourceId && (hit.purgedIds.has(sourceId) || hit.hiddenIds.has(sourceId)
      || !hit.gate.isVisible({ id: sourceId, text: '' }, context))) return false;
    if (!hit.gate.isVisible(entry, context)) return false;
    const hash = computeTextHash(text);
    const exact = entry.messageId && entry.conversationKey;
    if (exact && messageKeysOf(entry).some((k) => {
      if (hit.purgedMessages.has(k)) return true; // 真删仍是全域屏障。
      if (!hit.hiddenMessages.has(k)) return false;
      const account = accountScopeOf(entry), hidden = hit.hiddenMessages.get(k);
      return !account || hidden.has('') || hidden.has(account);
    })) return false;
    if ((!exact || hit.legacy.has(hash)) && (hit.deletedFragments.has(hash) || hit.fragments.has(hash))) return false;
    // 被截断的长条目：和她收起的某条正文前缀一致，也不给。
    if (text.length >= 200 && hit.shieldedTexts.some((s) => (!exact || hit.legacy.has(computeTextHash(s))) && s.length >= text.length && s.startsWith(text.replace(/…$/, '')))) return false;
    return true;
  };
}
