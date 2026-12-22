/**
 * L4 个人化概念词典（记忆 v2.1 Step 5，2026-12-05）
 *
 * 她的语义记忆不是百科：听到「莎娜」，她脑子里先跳出来的是她自己的叫法「琴女」，
 * 和她当时怎么理解的这个词——必要时还能顺着指针回到第一次学到它的那件事。
 *
 *   memory/concepts.jsonl   append-only；同一个 concept_id 改版 = 追加一行、version + 1
 *   写入只能 origin: 'her'（模块不能替她定义一个词对她意味着什么）
 *   读取一律过 VisibilityGate：概念自己被收起 / 真删就整条不出；
 *   初次习得的原迹被收起 / 真删时，只藏原迹细节，概念本身照常可读。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_VISIBILITY_CONTEXT, createVisibilityGate, loadSovereigntyForMemoryDir, readJsonlWithWarnings,
} from './memory-sovereignty.js';
import { memoryReferenceKey, memoryReferenceReader } from './memory-source-cache.js';
import { appendMemoryLine, recordBodyText } from './memory-trace.js';

export const CONCEPT_SCHEMA_VERSION = '2.1';
export const CONCEPTS_FILE = 'concepts.jsonl';
export const CONCEPT_SCHEMA_STATUSES = Object.freeze(['integrated_fast', 'pending_conflict']);
export const CONCEPT_OWNERSHIP = Object.freeze(['external_cultural', 'self_created', 'shared_with_owner', 'owned_item']);
const SAFE_ID_RE = /^[A-Za-z0-9_:.\-]{1,120}$/;

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

/** 读词典：latest = concept_id → 最新版。 */
export function readConcepts(conceptsPath, expected) {
  const { rows, warnings, missing } = readJsonlWithWarnings(conceptsPath, CONCEPTS_FILE, expected);
  const latest = new Map();
  const versions = new Map();
  for (const { value, line } of rows) {
    const series = versions.get(value.concept_id) ?? new Map();
    if (!nonEmpty(value.concept_id) || !Number.isSafeInteger(value.version) || value.version < 1 || (latest.get(value.concept_id)?.version ?? 0) >= value.version) {
      warnings.push({ file: CONCEPTS_FILE, line, reason: 'invalid_version' });
      continue;
    }
    series.set(value.version, value);
    versions.set(value.concept_id, series);
    const current = latest.get(value.concept_id);
    if (!current || Number(value.version) >= Number(current.version)) latest.set(value.concept_id, value);
  }
  for (const [id, row] of latest) if (row.history_only) latest.delete(id);
  return { latest, versions, warnings, missing };
}

/** 概念在闸门眼里的样子：id = concept_id，正文 = 惯称 + 她的理解（这样她能收起 / 真删一个词）。 */
export function conceptAsRecord(concept) {
  return { id: concept.concept_id, text: `${concept.canonical_label}：${concept.her_grounded_meaning}` };
}

/**
 * 新建或改版一个概念（只有她能写）。
 * @returns {object} 实际落盘的那一版
 */
export function upsertConcept(conceptsPath, input = {}) {
  if (!conceptsPath) throw new Error('upsertConcept：缺 conceptsPath');
  const src = input && typeof input === 'object' ? input : {};
  if (src.origin !== 'her') throw new Error(`upsertConcept：只有她能定义这个词对她意味着什么（origin 必须是 her，收到 ${String(src.origin)}）`);
  const dir = path.dirname(conceptsPath);
  const state = loadSovereigntyForMemoryDir(dir);
  const gate = createVisibilityGate(state);
  const context = { channel: 'internal', origin: 'system' };
  const book = readConcepts(conceptsPath);
  if (book.warnings.length || state.warnings.length) throw Error('词典或可见范围记录不完整，请先核对文件。');
  const existing = nonEmpty(src.concept_id) ? book.latest.get(src.concept_id.trim()) : null;
  if (src.concept_id && (!existing || !gate.isVisible(conceptAsRecord(existing), context))) {
    throw Error('没有可修改的这个词。请先用 list 核对。');
  }
  if (src.expected_version !== undefined && (!existing || src.expected_version !== existing.version)) {
    throw Error('这个词的版本已经不同。请先用 list 核对。');
  }
  const pick = (key, fallback) => (src[key] !== undefined ? src[key] : (existing ? existing[key] : fallback));
  const aliases = pick('aliases', []);
  const concept = {
    schema_version: CONCEPT_SCHEMA_VERSION,
    concept_id: nonEmpty(src.concept_id) ? src.concept_id.trim() : `cp_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`,
    version: existing ? Number(existing.version || 0) + 1 : 1,
    created_at: new Date().toISOString(),
    origin: 'her',
    canonical_label: String(pick('canonical_label', '') ?? '').trim().slice(0, 40),
    aliases: Array.isArray(aliases) ? [...new Set(aliases.map((a) => String(a ?? '').trim()).filter(Boolean))].slice(0, 12).map((a) => a.slice(0, 40)) : aliases,
    her_grounded_meaning: String(pick('her_grounded_meaning', '') ?? '').trim().slice(0, 240),
    first_learned_trace_id: pick('first_learned_trace_id', null) || null,
    schema_status: pick('schema_status', 'integrated_fast'),
    ownership_origin: pick('ownership_origin', 'external_cultural'),
  };
  const errors = [];
  if (!concept.canonical_label) errors.push('canonical_label 不能为空');
  if (!concept.her_grounded_meaning) errors.push('her_grounded_meaning 不能为空（这个词对你来说是什么）');
  if (!Array.isArray(concept.aliases)) errors.push('aliases 必须是数组');
  if (!CONCEPT_SCHEMA_STATUSES.includes(concept.schema_status)) errors.push(`schema_status 只能是 ${CONCEPT_SCHEMA_STATUSES.join(' / ')}`);
  if (!CONCEPT_OWNERSHIP.includes(concept.ownership_origin)) errors.push(`ownership_origin 只能是 ${CONCEPT_OWNERSHIP.join(' / ')}`);
  if (concept.first_learned_trace_id !== null && !(typeof concept.first_learned_trace_id === 'string' && SAFE_ID_RE.test(concept.first_learned_trace_id))) {
    errors.push('first_learned_trace_id 必须是记忆 id');
  }
  if (errors.length) throw new Error(`upsertConcept：${errors.join('；')}`);
  if (!gate.isVisible(conceptAsRecord(concept), context)) throw Error('这份定义当前不可用，请核对可见范围。');
  const ref = concept.first_learned_trace_id;
  if (src.source_view !== undefined && !src.first_learned_trace_id) throw Error('指定出处版本时请一起给 first_learned_trace_id。');
  const oldKey = src.first_learned_trace_id === undefined && ref && existing?.first_learned_key;
  const key = ref && memoryReferenceKey(memoryReferenceReader(dir, gate, context)(ref, { key: oldKey, view: src.source_view }));
  const readable = !ref || !!key;
  if (!readable && src.first_learned_trace_id !== undefined) {
    throw Error('找不到唯一可用的出处。请核对编号。热卡与全档同号而内容不同时，用 source_view 指明 card 或 archive。');
  }
  if (state.purgedIds?.has(ref)) concept.first_learned_trace_id = null;
  else if (oldKey || key) concept.first_learned_key = oldKey || key;
  fs.mkdirSync(dir, { recursive: true });
  // 受限宿主不允许按描述符刷盘。不能在行已写入后因刷盘被拒而诱发重复改版。
  appendMemoryLine(conceptsPath, concept, { flush: !process.permission });
  if (!readable) {
    const { first_learned_key, ...visible } = concept;
    return { ...visible, first_learned_trace_id: null };
  }
  return concept;
}

function labelMatches(query, label) {
  const l = String(label ?? '').trim();
  if (!l) return false;
  if (/^[\x00-\x7F]+$/.test(l)) {
    // 英文别名：大小写不敏感，按词边界匹配（「Sona」不该匹配「Sonata」）
    const escaped = l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^A-Za-z0-9])`, 'i').test(query);
  }
  return query.includes(l);
}

/**
 * 一句话里提到了她词典里的哪些词（按惯称或别名）。
 * @returns {Array<{concept_id:string, canonical_label:string, matched:string, aliases:string[], her_grounded_meaning:string,
 *   ownership_origin:string, schema_status:string, first_learned:{trace_id:string, text:string, date:string}|null, first_learned_hidden:boolean}>}
 */
export function matchConceptsInQuery(query, {
  conceptsPath = '', tracesPath = '', legacyArchivePath = '', sovereigntyState = null, context = DEFAULT_VISIBILITY_CONTEXT,
} = {}) {
  const q = String(query ?? '');
  if (!q.trim() || !conceptsPath || !fs.existsSync(conceptsPath)) return [];
  const dir = path.dirname(conceptsPath);
  const disk = createVisibilityGate(loadSovereigntyForMemoryDir(dir));
  const local = sovereigntyState && createVisibilityGate(sovereigntyState);
  if (local?.state.warnings?.length) return [];
  const gate = local ? { state: disk.state, isVisible: (row, ctx) => local.isVisible(row, ctx) && disk.isVisible(row, ctx) } : disk;
  const ctx = context ?? DEFAULT_VISIBILITY_CONTEXT;
  const book = readConcepts(conceptsPath);
  if (gate.state.warnings?.length || book.warnings.length) return [];
  const lookup = memoryReferenceReader(dir, gate, ctx, { tracesPath, archivePath: legacyArchivePath });
  const out = [];
  for (const concept of book.latest.values()) {
    if (!gate.isVisible(conceptAsRecord(concept), ctx)) continue; // 她收起 / 删掉的词整条不出
    const labels = [concept.canonical_label, ...(Array.isArray(concept.aliases) ? concept.aliases : [])];
    const matched = labels.find((label) => labelMatches(q, label));
    if (!matched) continue;
    let firstLearned = null;
    let hidden = false;
    if (concept.first_learned_trace_id) {
      const trace = lookup(concept.first_learned_trace_id, { key: concept.first_learned_key });
      if (trace) {
        firstLearned = { trace_id: trace.trace_id, text: clip(recordBodyText(trace), 160), date: trace.legacy?.created_at_known === false ? '' : String(trace.created_at ?? '').slice(0, 10) };
      } else {
        hidden = true; // 原迹被收起 / 删掉 / 找不到：概念照常给，原迹细节不给
      }
    }
    out.push({
      concept_id: concept.concept_id,
      canonical_label: concept.canonical_label,
      matched,
      aliases: concept.aliases ?? [],
      her_grounded_meaning: concept.her_grounded_meaning,
      ownership_origin: concept.ownership_origin,
      schema_status: concept.schema_status,
      first_learned: firstLearned,
      first_learned_hidden: hidden,
    });
  }
  return out;
}

/** 【她的词典】一段。 */
export function renderConceptLines(concepts) {
  if (!Array.isArray(concepts) || !concepts.length) return [];
  const lines = ['【她的词典】'];
  for (const c of concepts) {
    const alias = c.matched !== c.canonical_label ? `「${c.matched}」就是` : '';
    const pending = c.schema_status === 'pending_conflict' ? '（这个词你还没完全想清楚）' : '';
    lines.push(`- ${alias}「${c.canonical_label}」：${c.her_grounded_meaning}${pending}`);
    if (c.first_learned) {
      const when = c.first_learned.date ? '第一次是在 ' + c.first_learned.date : '初次出处没有记时间';
      lines.push('  · ' + when + '：' + c.first_learned.text);
    }
  }
  return lines;
}
