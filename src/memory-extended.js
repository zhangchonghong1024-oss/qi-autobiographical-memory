/**
 * M3 延展记忆体（记忆 v2.1 收尾，2026-12-05）——「记在外面、但算我记忆的一部分」的东西。
 *
 * 依据延展心智（SEP）：一份外部笔记 / 手账 / 收藏清单 / 代码工件，只要她能随时找到、自动信任、稳定地用，
 * 就和脑子里记的没有本质区别。这里只登记「它在哪、是什么、她确认过、和哪些经历连着」，不搬运内容：
 *   · 只能她登记（origin: 'her'）；登记时记下文件的大小与内容哈希——之后 verify 就知道外面那份有没有变、还在不在；
 *   · 双向链接：登记记录里存 linked_trace_ids（→ 经历）；检索命中这些经历时反查出挂在上面的外部记忆（← 经历）；
 *   · 私密域隔离：指向她的日记（life/日记.md）或她标成 private_self 的，只在她自己的通道里出现，不进对话注入；
 *   · append-only：改动是追加新版本；retire 也是一版（不删，只是不再出现）。
 * 文件：memory/extended-refs.jsonl
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { foldQuery } from './memory-query-index.js';
import { createVisibilityGate, DEFAULT_VISIBILITY_CONTEXT, emptySovereigntyState, readJsonlWithWarnings } from './memory-sovereignty.js';

export const EXTENDED_FILE = 'extended-refs.jsonl';
export const EXTENDED_KINDS = Object.freeze(['note', 'list', 'artifact', 'link', 'other']);
export const EXTENDED_PRIVACY = Object.freeze(['shared_with_owner', 'private_self']);
const SAFE_ID_RE = /^[A-Za-z0-9_:.\-]{1,120}$/;
const DIARY_RE = /[\\/]life[\\/]日记\.md$/u;

function nonEmpty(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function appendLine(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let needsNewline = false;
  try { const t = fs.readFileSync(file, 'utf8'); needsNewline = t.length > 0 && !t.endsWith('\n'); } catch {}
  fs.appendFileSync(file, `${needsNewline ? '\n' : ''}${JSON.stringify(value)}\n`, 'utf8');
}

/** 文件的大小 + sha256（读不到返回 null）。只算摘要，不保存内容。 */
export function fingerprintFile(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    if (st.size > 64 * 1024 * 1024) return { size: st.size, content_hash: null, too_large: true };
    return { size: st.size, content_hash: `sha256:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}` };
  } catch {
    return null;
  }
}

function cleanIds(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((x) => String(x ?? '').trim()).filter((x) => SAFE_ID_RE.test(x)))].slice(0, 20);
}

/** 读全部：latest = ref_id → 最新版；versions = ref_id → 全部版本。 */
export function readExtendedRefs(file) {
  const { rows, warnings } = readJsonlWithWarnings(file, EXTENDED_FILE);
  const latest = new Map();
  const versions = new Map();
  for (const { value } of rows) {
    if (!nonEmpty(value.ref_id)) continue;
    if (!versions.has(value.ref_id)) versions.set(value.ref_id, []);
    versions.get(value.ref_id).push(value);
    const cur = latest.get(value.ref_id);
    if (!cur || Number(value.version) >= Number(cur.version)) latest.set(value.ref_id, value);
  }
  return { latest, versions, warnings };
}

/**
 * 登记一份外部记忆。
 * @param {string} file extended-refs.jsonl
 * @param {{origin:string, title:string, path?:string, url?:string, kind?:string, note?:string, linked_trace_ids?:string[],
 *          privacy_domain?:string, tags?:string[], now?:number}} input
 */
export function registerExtendedRef(file, { origin, title = '', path: target = '', url = '', kind = 'note', note = '', linked_trace_ids = [], privacy_domain = '', tags = [], now = Date.now() } = {}) {
  if (origin !== 'her') throw new Error(`registerExtendedRef：只有她能登记（origin 必须是 her，收到 ${String(origin)}）`);
  const name = String(title ?? '').trim().slice(0, 80);
  if (!name) throw new Error('registerExtendedRef：要给它一个名字（title）');
  if (!EXTENDED_KINDS.includes(kind)) throw new Error(`registerExtendedRef：kind 只能是 ${EXTENDED_KINDS.join(' / ')}`);
  let locator;
  let fp = null;
  if (nonEmpty(target)) {
    const abs = path.resolve(String(target).trim());
    fp = fingerprintFile(abs);
    if (!fp) throw new Error(`registerExtendedRef：找不到这个文件：${abs}`);
    locator = { type: 'file', value: abs };
  } else if (nonEmpty(url)) {
    const u = String(url).trim();
    if (!/^https?:\/\//i.test(u)) throw new Error('registerExtendedRef：链接要以 http(s):// 开头');
    locator = { type: 'url', value: u.slice(0, 500) };
  } else {
    throw new Error('registerExtendedRef：要给 path（本机文件）或 url（链接）');
  }
  const diary = locator.type === 'file' && DIARY_RE.test(locator.value);
  const privacy = diary ? 'private_self' : (EXTENDED_PRIVACY.includes(privacy_domain) ? privacy_domain : 'shared_with_owner');
  const ref = {
    schema_version: '2.1',
    ref_id: `xr_${Number(now).toString(36)}_${crypto.randomBytes(5).toString('hex')}`,
    version: 1,
    updated_at: new Date(now).toISOString(),
    origin: 'her',
    status: 'active',
    kind,
    title: name,
    locator,
    ...(fp ? { size: fp.size, content_hash: fp.content_hash } : {}),
    privacy_domain: privacy,
    linked_trace_ids: cleanIds(linked_trace_ids),
    tags: [...new Set((Array.isArray(tags) ? tags : []).map((t) => String(t ?? '').trim().slice(0, 20)).filter(Boolean))].slice(0, 8),
    ...(nonEmpty(note) ? { note: note.trim().slice(0, 200) } : {}),
  };
  appendLine(file, ref);
  return ref;
}

function nextVersion(file, refId, patch, { now = Date.now(), origin } = {}) {
  if (origin !== 'her') throw new Error('只有她能改外部记忆的登记（origin 必须是 her）');
  const cur = readExtendedRefs(file).latest.get(String(refId ?? '').trim());
  if (!cur) throw new Error(`没有这份外部记忆：${refId}`);
  const next = { ...cur, ...patch, version: Number(cur.version || 0) + 1, updated_at: new Date(now).toISOString(), origin: 'her' };
  appendLine(file, next);
  return next;
}

/** 把一份外部记忆和一段经历连起来（双向：这边存指针，检索时反查）。 */
export function linkExtendedRef(file, { origin, ref_id, trace_id, now = Date.now() } = {}) {
  const id = String(trace_id ?? '').trim();
  if (!SAFE_ID_RE.test(id)) throw new Error('linkExtendedRef：trace_id 必须是记忆 id');
  const cur = readExtendedRefs(file).latest.get(String(ref_id ?? '').trim());
  if (!cur) throw new Error(`没有这份外部记忆：${ref_id}`);
  if ((cur.linked_trace_ids ?? []).includes(id)) return cur;
  return nextVersion(file, ref_id, { linked_trace_ids: cleanIds([...(cur.linked_trace_ids ?? []), id]) }, { now, origin });
}

/** 不再算进记忆（不删，追加一版 status: retired）。 */
export function retireExtendedRef(file, { origin, ref_id, now = Date.now() } = {}) {
  return nextVersion(file, ref_id, { status: 'retired' }, { now, origin });
}

/** 核对外面那份还在不在、变没变（只比大小和哈希，不读内容出来）。可选把新指纹记成新版本（她确认过的变化）。 */
export function verifyExtendedRef(file, { ref_id, origin = '', accept = false, now = Date.now() } = {}) {
  const cur = readExtendedRefs(file).latest.get(String(ref_id ?? '').trim());
  if (!cur) throw new Error(`没有这份外部记忆：${ref_id}`);
  if (cur.locator?.type !== 'file') return { ref: cur, state: 'link', changed: false };
  const fp = fingerprintFile(cur.locator.value);
  if (!fp) return { ref: cur, state: 'missing', changed: true };
  const changed = fp.content_hash !== cur.content_hash || fp.size !== cur.size;
  if (changed && accept) {
    const next = nextVersion(file, ref_id, { size: fp.size, content_hash: fp.content_hash }, { now, origin });
    return { ref: next, state: 'accepted', changed: true };
  }
  return { ref: cur, state: changed ? 'changed' : 'same', changed };
}

/**
 * 过闸后的有效外部记忆：active、自身没被收起 / 真删；外部通道里不给 private_self；
 * 连着的经历都看不见了（全被收起 / 删掉）的也不给。
 */
export function visibleExtendedRefs(file, { sovereigntyState = null, context = DEFAULT_VISIBILITY_CONTEXT } = {}) {
  const gate = createVisibilityGate(sovereigntyState ?? emptySovereigntyState());
  const ctx = context ?? DEFAULT_VISIBILITY_CONTEXT;
  const out = [];
  for (const ref of readExtendedRefs(file).latest.values()) {
    if (ref.status !== 'active') continue;
    const asRecord = { id: ref.ref_id, text: `${ref.title} ${ref.note ?? ''}`, privacy_domain: ref.privacy_domain };
    if (!gate.isVisible(asRecord, ctx)) continue;
    const links = Array.isArray(ref.linked_trace_ids) ? ref.linked_trace_ids : [];
    const visibleLinks = links.filter((id) => gate.isVisible({ id }, ctx));
    if (links.length && !visibleLinks.length) continue;
    out.push({ ...ref, linked_trace_ids: visibleLinks });
  }
  return out;
}

/** 检索用：按词命中标题 / 备注 / 标签，或者连着这次命中的经历。最多 limit 条。 */
export function matchExtendedRefs(file, { tokens = [], traceIds = [], limit = 2, sovereigntyState = null, context = DEFAULT_VISIBILITY_CONTEXT } = {}) {
  const want = new Set((Array.isArray(traceIds) ? traceIds : []).filter(Boolean));
  const list = (Array.isArray(tokens) ? tokens : []).filter((t) => typeof t === 'string' && t.length >= 2);
  const scored = [];
  for (const ref of visibleExtendedRefs(file, { sovereigntyState, context })) {
    const hay = `${ref.title} ${ref.note ?? ''} ${(ref.tags ?? []).join(' ')}`;
    const body = foldQuery(hay);
    const lexical = list.filter((t) => body.includes(foldQuery(t))).length;
    const linked = ref.linked_trace_ids.some((id) => want.has(id));
    if (!lexical && !linked) continue;
    scored.push({ ref, score: lexical + (linked ? 2 : 0), via: linked ? 'linked' : 'lexical' });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(0, limit)).map(({ ref, via }) => ({ ...ref, via }));
}
