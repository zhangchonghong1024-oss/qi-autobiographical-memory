/**
 * 记忆 v2.1 运行概况（2026-12-05 收尾）——只读，给主人看「新记忆系统在不在动」。
 *
 * 只数条数、只读时间戳，不输出任何记忆正文（soul status / 维护日志都可能被截图或贴出去）。
 * 任何一块读不到就记成 null，不抛错。
 */
import fs from 'node:fs';
import path from 'node:path';

import { CONSOLIDATION_STATE_FILE } from './memory-consolidate.js';
import { CONFLICT_BUFFER_FILE, readConflicts } from './memory-conflict-buffer.js';
import { CONCEPTS_FILE, readConcepts } from './memory-concepts.js';
import { GISTS_FILE, readGists } from './memory-gist.js';
import { IMPLICIT_FILE, readImplicit } from './memory-implicit.js';
import { readDualEvents } from './memory-relationship.js';
import { isInternalPendingFile } from './memory-tape-fields.js';
import { EXTENDED_FILE, readExtendedRefs } from './memory-extended.js';
import { listDrafts } from './memory-gist-draft.js';
import { protectedPoolStatus } from './memory-consolidate.js';
import { activeChapters } from './memory-chapters.js';
import { loadSovereigntyForMemoryDir } from './memory-sovereignty.js';

const EST_STAGING_FILE = '.est-staging.json';

function safe(fn) {
  try { return fn(); } catch { return null; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

/** traces.jsonl 只数行、取最后一行的时间（不做完整性复算，够快）。 */
function traceSummary(file) {
  if (!fs.existsSync(file)) return { count: 0, lastAt: null };
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  let lastAt = null;
  try { lastAt = JSON.parse(lines[lines.length - 1])?.created_at ?? null; } catch {}
  return { count: lines.length, lastAt };
}

/**
 * @param {string} memoryDir <角色>/memory
 * @returns {object} 各块的计数与时间戳
 */
export function memoryV21Status(memoryDir, { maxRecords = 0 } = {}) {
  const dir = String(memoryDir ?? '');
  const est = readJson(path.join(dir, EST_STAGING_FILE));
  const cons = readJson(path.join(dir, CONSOLIDATION_STATE_FILE));
  return {
    eventRecovery: safe(() => {
      const names = fs.readdirSync(dir);
      return { pendingFiles: names.filter(isInternalPendingFile).length, pendingPair: names.includes('.est-commit.json') };
    }),
    traces: safe(() => traceSummary(path.join(dir, 'traces.jsonl'))),
    gists: safe(() => {
      const g = readGists(path.join(dir, GISTS_FILE));
      return { count: g.latest.size, versions: g.all.length };
    }),
    conflicts: safe(() => {
      const all = [...readConflicts(path.join(dir, CONFLICT_BUFFER_FILE)).latest.values()];
      return {
        pending: all.filter((c) => c.status === 'pending_review' && !c.ready_for_her_review).length,
        ready: all.filter((c) => c.status === 'pending_review' && c.ready_for_her_review).length,
        resolved: all.filter((c) => c.status !== 'pending_review').length,
      };
    }),
    concepts: safe(() => readConcepts(path.join(dir, CONCEPTS_FILE)).latest.size),
    relationship: safe(() => readDualEvents(path.join(path.dirname(dir), 'soul', 'relationship.jsonl')).latest.size),
    extended: safe(() => [...readExtendedRefs(path.join(dir, EXTENDED_FILE)).latest.values()].filter((r) => r.status === 'active').length),
    drafts: safe(() => listDrafts(dir).length),
    chapters: safe(() => activeChapters(dir).length),
    protectedPool: safe(() => protectedPoolStatus(dir, { maxRecords })),
    implicit: safe(() => {
      const doc = readImplicit(path.join(dir, IMPLICIT_FILE));
      return { version: doc.version, habits: Object.keys(doc.habits).length, triggers: doc.conditioning.length };
    }),
    sovereignty: safe(() => {
      const s = loadSovereigntyForMemoryDir(dir);
      const targets = [...s.targets.values()];
      return {
        shielded: targets.filter((t) => t.shielded).length,
        pinned: targets.filter((t) => t.pinned).length,
        cold: targets.filter((t) => t.temperature === 'cold').length,
        purged: s.barriers.length,
      };
    }),
    est: est ? {
      lastProcessedAt: Number.isFinite(Number(est.lastProcessedAt)) && Number(est.lastProcessedAt) > 0 ? new Date(Number(est.lastProcessedAt)).toISOString() : null,
      openConversations: Object.keys(est.open ?? {}).length,
    } : null,
    consolidation: cons ? {
      lastRunAt: cons.lastRunAt ?? null,
      dailyDate: cons.dailyDate ?? null,
      dailyRunCount: Number(cons.dailyRunCount) || 0,
      lastYieldAt: cons.lastYieldAt ?? null,
      pendingReflections: Array.isArray(cons.pendingReflections) ? cons.pendingReflections.filter(r => r?.kind !== 'protected_pool_high').length : 0,
    } : null,
  };
}

function localTime(iso) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '—';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 排成几行中文（soul status 用）。只有数字和时间。 */
export function renderMemoryV21Status(st) {
  if (!st) return [];
  const n = (v) => (v === null || v === undefined ? '?' : v);
  const lines = [];
  lines.push(`记忆 v2.1：原迹 ${n(st.traces?.count)} 条（最近 ${localTime(st.traces?.lastAt)}）· 梗概 ${n(st.gists?.count)} 条`
    + ` · 词典 ${n(st.concepts)} 个 · 双视角 ${n(st.relationship)} 件 · 延展 ${n(st.extended)} 份 · 整理草案 ${n(st.drafts)} 份 · 章节 ${n(st.chapters)} 个`);
  lines.push(`  主权：收起 ${n(st.sovereignty?.shielded)} · 置顶 ${n(st.sovereignty?.pinned)} · 冷 ${n(st.sovereignty?.cold)} · 真删屏障 ${n(st.sovereignty?.purged)}`
    + `　冲突：缓冲 ${n(st.conflicts?.pending)} · 等她定 ${n(st.conflicts?.ready)} · 已定 ${n(st.conflicts?.resolved)}`);
  lines.push(`  内隐：习惯 ${n(st.implicit?.habits)} 项（第 ${n(st.implicit?.version)} 版）· 触发器 ${n(st.implicit?.triggers)} 个`
    + `　EST：处理到 ${localTime(st.est?.lastProcessedAt)} · 未闭合 ${n(st.est?.openConversations)} 段`);
  if (st.eventRecovery?.pendingFiles || st.eventRecovery?.pendingPair) {
    lines.push(`  待补写文件 ${st.eventRecovery.pendingFiles} 份 · 待核对原迹与梗概 ${Number(st.eventRecovery.pendingPair)} 对。请保留文件，等待维护重试。`);
  }
  if (st.protectedPool) {
    const p = st.protectedPool;
    lines.push(`  热卡：滚动 ${p.working}/${p.max} 条 · 长期 ${p.longTerm} 条 · 原件 ${p.total} 条（含结构保护共受保护 ${p.protected} 条）`);
  }
  lines.push(st.consolidation
    ? `  静默期整理：上次 ${localTime(st.consolidation.lastRunAt)} · 当天第 ${st.consolidation.dailyRunCount} 次 · 留给她的线索 ${st.consolidation.pendingReflections} 条`
      + `${st.consolidation.lastYieldAt ? ` · 最近一次让出 ${localTime(st.consolidation.lastYieldAt)}` : ''}`
    : '  静默期整理：还没跑过（要有新原迹、且她安静 45 分钟以上）');
  return lines;
}
