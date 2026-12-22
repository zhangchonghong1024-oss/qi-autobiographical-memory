/**
 * 分析索引（2026-12-02）—— 移植上游 `kernel/memory/analysis-index.js` 的思路。
 *
 * 上游存的是「关键事实 / 当时的分析 / 当时的认识」；本地对应的是：
 *   · 事实    = 那条记忆的正文（她说/他说过的话）
 *   · 当时的分析 = 她的判断理由（她的判断.jsonl 里的 why）
 *   · 当时的重要度 = importance / keep
 *
 * 为什么值得有：检索原来只能翻原文。她当时怎么理解这件事、为什么觉得重要，
 * 只躺在判断日志里，搜不到。有了索引，她用「难受」「顶配电脑」这种词，
 * 能翻到"当时我是怎么想的"，而不只是"当时说了什么"。
 *
 * 实现：node:sqlite（Node ≥22.5）。没有 sqlite 就返回 null，调用方退回到只用记忆卡。
 *
 * 记忆 v2.1 Step 2（2026-12-05）——「构建 + 查询」双保险：
 *   · 构建期：被真删 / 被屏蔽的记录（连同它们的判断理由）根本不进表；
 *   · meta 里记下主权内容水位（sovereigntyVersion），她一新增屏蔽或真删，下次查询即重建；
 *   · 查询期：返回前再过一次 VisibilityGate。
 * 索引始终按最严的 external + system 构建（它是可重建的派生物，宁可少收不可多收）。
 */
import { hadJudgmentJournal, herScore, judgmentFields, judgmentReviewKey, promptJudgmentProjection } from './memory-judgments.js';
import { sourceFits } from './autobiography/source.mjs';
import { sourceVersion } from './memory-source-cache.js';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_VISIBILITY_CONTEXT, createVisibilityGate, loadSovereigntyForMemoryDir, visibilityFingerprint,
} from './memory-sovereignty.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}

export const ANALYSIS_INDEX_FILE = 'analysis-index.sqlite';

/** sqlite 在这台机器上可不可用。 */
export function analysisIndexAvailable() {
  return Boolean(DatabaseSync);
}

/**
 * 打开（必要时创建）索引。没有 sqlite 返回 null。
 * @param {string} file
 */
export function openAnalysisIndex(file) {
  if (!DatabaseSync || !file) return null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE IF NOT EXISTS analyses(
        id TEXT PRIMARY KEY,
        at TEXT,
        importance INTEGER,
        keep INTEGER,
        why TEXT,
        text TEXT,
        tags TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_analyses_at ON analyses(at);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
    `);
    return db;
  } catch {
    return null;
  }
}

/** 把一条记忆 + 她的判断拼成索引行。 */
export function analysisRow(record, judgment = null) {
  const id = String(record?.id ?? judgment?.id ?? '').trim();
  if (!id || !sourceFits(record, judgment)) return null;
  const view = judgment ? judgmentFields(judgment) : record;
  const why = String(view?.herNote ?? '').trim();
  const text = `${record?.text ?? ''} ${record?.botReply ?? ''}`.trim();
  if (!why && !text) return null;
  const tags = Array.isArray(record?.tags)
    ? record.tags.filter((tag) => typeof tag === 'string' && !/^(platform:|scene:|scope:|nexus\.)/i.test(tag))
    : [];
  return {
    id,
    at: String(record?.createdAt ?? judgment?.at ?? ''),
    importance: herScore(view),
    keep: view?.herKeep === true ? 1 : 0,
    why,
    text,
    tags: tags.join(','),
  };
}

/**
 * 全量重建索引（原子替换：先写临时表、再切）。
 * @param {string} file
 * @param {{card?:object, judgments?:object[], judgmentsMtimeMs?:number,
 *          memoryDir?:string, sovereigntyState?:object, sovereigntyVersion?:string}} opts
 *   独立构建传 memoryDir 时按原件重新核验，不接受旧日志副本覆盖。
 *   已经核对过的检索传本轮快照和主权状态，避免重复扫描。
 * @returns {{ok:boolean, rows:number, filtered?:number, reason?:string}}
 */
export function rebuildAnalysisIndex(file, {
  card = null, judgments = [], judgmentsMtimeMs = 0, judgmentsWatermark: judgmentsMark = '', reviewKey = '',
  memoryDir = '', sovereigntyState = null, sovereigntyVersion: version = '',
} = {}) {
  if (memoryDir && Array.isArray(card?.records)) {
    try {
      judgmentsMark = judgmentsWatermark(memoryDir);
      const hadJournal = hadJudgmentJournal(memoryDir);
      const view = promptJudgmentProjection(card, memoryDir, { hadJournal });
      reviewKey = judgmentReviewKey(card.records, hadJournal, view.sources);
      card = view.card;
      judgments = [];
      if (judgmentsMark === 'unreadable' || judgmentsWatermark(memoryDir) !== judgmentsMark
        || hadJournal !== hadJudgmentJournal(memoryDir)) return { ok: false, rows: 0, reason: 'judgments-changed' };
    } catch { return { ok: false, rows: 0, reason: 'judgments-unreadable' }; }
  }
  const db = openAnalysisIndex(file);
  if (!db) return { ok: false, rows: 0, reason: 'no-sqlite' };
  const state = sovereigntyState ?? (memoryDir ? loadSovereigntyForMemoryDir(memoryDir) : null);
  const gate = state ? createVisibilityGate(state) : null;
  const allRecords = Array.isArray(card?.records) ? card.records : [];
  const visible = gate ? gate.filterVisibleRecords(allRecords, DEFAULT_VISIBILITY_CONTEXT) : allRecords;
  const visibleIds = new Set(visible.map((record) => String(record?.id ?? '')));
  const byId = new Map();
  for (const item of Array.isArray(judgments) ? judgments : []) {
    // 不可见记录的判断理由同样不进表（理由里常常就复述了原话）
    if (item?.id && visibleIds.has(String(item.id))) byId.set(String(item.id), item);
  }
  const rows = [];
  for (const record of visible) {
    const row = analysisRow(record, byId.get(String(record.id)));
    if (row) rows.push(row);
  }
  const builtVersion = version || (state ? visibilityFingerprint(state) : '');
  try {
    db.exec('BEGIN');
    db.exec('DELETE FROM analyses');
    const insert = db.prepare('INSERT OR REPLACE INTO analyses VALUES (?,?,?,?,?,?,?)');
    for (const row of rows) insert.run(row.id, row.at, row.importance, row.keep, row.why, row.text, row.tags);
    // 记下「这份索引是按哪一刻的卡/判断建的」。只看文件 mtime 会永远判旧：
    // memory-card.json 每 10 分钟维护一次都会被重写，mtime 永远比索引新 → 每次检索都重建。
    db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run('builtFrom', JSON.stringify({
      cardUpdatedAt: String(card?.updatedAt ?? ''),
      judgmentsMtimeMs: Number(judgmentsMtimeMs) || 0,
      // 收尾（2026-12-05）：判断日志按内容水位判新旧（大小 + 尾部摘要），不再只看 mtime——
      // 复制 / 恢复会改 mtime（白重建），同一毫秒连写两次又可能看不出来（漏重建）。
      judgmentsWatermark: String(judgmentsMark || (memoryDir ? judgmentsWatermark(memoryDir) : '')),
      // 主权内容水位（2026-12-05）：和现在不一致就重建——新加的屏蔽 / 真删不会被旧索引缓存漏出去。
      projectionVersion: 2, reviewKey,
      sovereigntyVersion: String(builtVersion || ''),
      rows: rows.length,
      builtAt: Date.now(),
    }));
    db.exec('COMMIT');
    return { ok: true, rows: rows.length, filtered: allRecords.length - visible.length };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    return { ok: false, rows: 0, reason: String(error?.message ?? error) };
  } finally {
    try { db.close(); } catch {}
  }
}

// 全本摘要识别头部的等长替换，单独改时间不会触发重建。
export function judgmentsWatermark(memoryDir) {
  const file = path.join(String(memoryDir ?? ''), '她的判断.jsonl');
  try { return sourceVersion(file, { digest: true }) || 'none'; }
  catch { return 'unreadable'; }
}

/** 读「这份索引是按哪一刻建的」；没有返回 null。 */
export function readAnalysisIndexMeta(file) {
  const db = openAnalysisIndex(file);
  if (!db) return null;
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('builtFrom');
    if (!row?.value) return null;
    return JSON.parse(String(row.value));
  } catch {
    return null;
  } finally {
    try { db.close(); } catch {}
  }
}

/** 索引里有多少条；没索引返回 0。 */
export function analysisIndexCount(file) {
  const db = openAnalysisIndex(file);
  if (!db) return 0;
  try {
    const row = db.prepare('SELECT COUNT(*) AS n FROM analyses').get();
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  } finally {
    try { db.close(); } catch {}
  }
}

/**
 * 按话题查「当时她怎么理解」。关键词命中 why 优先，其次命中正文。
 * 查询期兜底：传了 sovereigntyState / visibility 就在返回前再过一次闸。
 * @returns {Array<{id:string, at:string, importance:number|null, keep:boolean, why:string, text:string}>}
 */
export function searchAnalyses(file, query, { limit = 5, tokens = [], sovereigntyState = null, visibility = null, context = null } = {}) {
  const gate = visibility ?? (sovereigntyState ? createVisibilityGate(sovereigntyState) : null);
  const db = openAnalysisIndex(file);
  if (!db) return [];
  const list = (Array.isArray(tokens) && tokens.length ? tokens : [String(query ?? '').trim()]).filter(Boolean);
  if (!list.length) { try { db.close(); } catch {} return []; }
  try {
    const clauses = [];
    const params = [];
    for (const token of list) {
      clauses.push('(why LIKE ? OR text LIKE ?)');
      params.push(`%${token}%`, `%${token}%`);
    }
    const sql = `SELECT id, at, importance, keep, why, text FROM analyses WHERE ${clauses.join(' OR ')} LIMIT ?`;
    const rows = db.prepare(sql).all(...params, Math.max(1, Math.min(50, Number(limit) || 5)));
    const mapped = rows.map((row) => ({
      id: String(row.id),
      at: String(row.at ?? ''),
      importance: row.importance === null || row.importance === undefined ? null : Number(row.importance),
      keep: Number(row.keep) === 1,
      why: String(row.why ?? ''),
      text: String(row.text ?? ''),
    }));
    return gate ? mapped.filter((row) => gate.isVisible(row, context ?? DEFAULT_VISIBILITY_CONTEXT)) : mapped;
  } catch {
    return [];
  } finally {
    try { db.close(); } catch {}
  }
}

/** 索引文件该放在记忆目录下。 */
export function analysisIndexPath(memoryDir) {
  return memoryDir ? path.join(String(memoryDir), ANALYSIS_INDEX_FILE) : '';
}
