/**
 * 单写者锁 + 静默期离线巩固（记忆 v2.1 Step 6，2026-12-05）
 *
 * ── 为什么 ──────────────────────────────────────────────────────────────────
 * 人是在安静下来以后才把白天的事整理进长期记忆的（睡眠 / 静息期的重放，Rasch & Born 2013），
 * 而且不是每件事都重放：心理分量重的、没想通的、和以后有关的优先。和已有认识一致的事很快就能并进去，
 * 和已有认识冲突的要慢慢来、交替地多过几遍（CLS 2016）。这里照这个做，但只做「整理」，不替她「想」：
 *   · 只在真正安静的时候跑：≥45 分钟没新消息、距上次 ≥6 小时、每天最多 2 次、拿得到写锁；
 *     每处理一簇前都问一句要不要让出——她一开口就立刻放锁退出，下次再接着来；
 *   · 优先队列：上次之后新增的、可见的（没被收起 / 删掉）L1 原迹按事件簇排，显著性 + 未解冲突 + 和以后有关，最多 8 簇；
 *   · 快通道：和她词典 / 相信对得上、但梗概还不完整的簇，给梗概追加一版（补时期标签、关联的词）——只追加，不改 L1；
 *   · 慢通道：冲突缓冲里没定论的，每个安静周期推进一轮，满两轮标「可以请她看了」——绝不替她定论；
 *   · 留给她的线索：只在真有事（冲突可以看了 / 很重的事还没认领 / 很久没动的承诺）时，留 0~2 条客观线索在运行状态里，
 *     不替她写日记，不往她的本子里写第一人称的话。没事就是 []，安静是合法的输出。
 * 全部本地确定性规则，0 次模型调用。
 *
 * 运行文件（不是灵魂，不进备份）：memory/.writer.lock、memory/.consolidation-state.json
 */
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { appendGist, gistReader, GISTS_FILE, readGists } from './memory-gist.js';
import { computeTextHash, readTracesWithIntegrityCheck, recordBodyText } from './memory-trace.js';
import { traceIndex, traceSource } from './memory-source-cache.js';
import { CONFLICT_BUFFER_FILE, advanceConflictCycle, conflictPair, readConflicts } from './memory-conflict-buffer.js';
import { createVisibilityGate, loadSovereigntyForMemoryDir } from './memory-sovereignty.js';
import { CONCEPTS_FILE, conceptAsRecord, readConcepts } from './memory-concepts.js';
import { hasHerJudgment, readJudgmentHistory } from './memory-judgments.js';
import { DEFAULT_CAPACITY, isLongTerm, isProtected } from './memory-capacity.js';
import { readSection, reminderExpired } from './soul-notes.mjs';
import { chaptersNeedAttention } from './memory-chapters.js';

export const WRITER_LOCK_FILE = '.writer.lock';
export const CONSOLIDATION_STATE_FILE = '.consolidation-state.json';
export const WRITER_LOCK_STALE_MS = 5 * 60 * 1000;
const INTERNAL = Object.freeze({ channel: 'internal', origin: 'system' });
const FUTURE_RE = /(明天|后天|下周|下个月|以后|将来|约好|说好|打算|计划|准备|要去|到时候|周[一二三四五六日天]|星期[一二三四五六日天])/u;
/** 长期 / 周期性人生约定：不应因为 14 天没编辑就被当成「陈旧承诺」反复催促。 */
const LONG_TERM_DUE_RE = /(毕业|1314|每天|每次|以后|将来|那天|什么时候|20\d{2}\s*年|一直|长期|永远)/u;
/** 纯无聊 / 寒暄短闲聊（不含实质事件与情绪标签）：不当成「分量很重的事」催认领。 */
const SMALL_TALK_RE = /^(?:(?:[^\s：:，。！？]{1,12}[：:]\s*)?(?:唔|嗯+|哦+|哈+|嘿+|在吗|干嘛呢?|好无聊[啊呀嘛]?|无聊死了?|有没有什么有意思的(?:东西|事)?[啊呀吗]?|吃了吗|早安|晚安|睡了吗|回来了|来了)[，,、。！？!?\s~～…]*)+$/u;

function normCompact(text) {
  return String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/** 读取热卡里已被她认领过的记录（用于弥合 EST L1 `tr_ev_*` 与热卡 `mem_*` 的 ID 空间错位）。 */
function claimedCardEntries(memoryDir, judgedIds) {
  const card = readJson(path.join(memoryDir, 'memory-card.json'));
  const records = Array.isArray(card?.records) ? card.records : [];
  const out = [];
  for (const r of records) {
    if (!hasHerJudgment(r) && !judgedIds.has(r?.id)) continue;
    const compact = normCompact(r?.text);
    if (compact.length < 8) continue;
    out.push({ id: String(r.id ?? ''), compact, ts: Date.parse(r?.createdAt ?? '') });
  }
  return out;
}

/** 判断一条 L1 原迹是否已被她认领（按 trace_id / 关联热卡正文匹配）。 */
function isTraceClaimed(trace, judgedIds, claimedCards) {
  if (!trace) return false;
  if (judgedIds.has(trace.trace_id)) return true;
  const body = normCompact(recordBodyText(trace));
  if (body.length < 8 || !claimedCards.length) return false;
  const traceTs = Date.parse(trace?.event_span?.start_at ?? trace?.created_at ?? '');
  for (const c of claimedCards) {
    if (Number.isFinite(traceTs) && Number.isFinite(c.ts) && Math.abs(traceTs - c.ts) > 2 * 86_400_000) continue;
    if (body.includes(c.compact)) return true;
  }
  return false;
}

/** 一条原迹是否只是没有实质内容的纯闲聊。 */
function isTrivialSmallTalk(trace) {
  const body = recordBodyText(trace).trim();
  const hasAffect = Array.isArray(trace?.phenomenology?.affect_tags) && trace.phenomenology.affect_tags.length > 0;
  if (hasAffect) return false;
  return body.length < 40 && SMALL_TALK_RE.test(body);
}

/** 判断一条关系开环是不是长期 / 远期 / 已设未来提醒的约定（不归类为陈旧承诺）。 */
export function isLongTermCommitment(entry, now = Date.now()) {
  if (!entry || typeof entry !== 'object') return false;
  const remindMs = Date.parse(entry.remind_at ?? '');
  if (Number.isFinite(remindMs) && remindMs > now) return true;
  const due = String(entry.due ?? '').trim();
  if (due && LONG_TERM_DUE_RE.test(due)) return true;
  return false;
}

function memoryDirOf(dirOrCharacter) {
  const base = String(dirOrCharacter ?? '');
  if (!base) throw new Error('memory-consolidate：缺角色目录');
  return path.basename(base) === 'memory' ? base : path.join(base, 'memory');
}

/**
 * 进程互斥由本地 SQLite 的写事务提供，不向数据库写入记忆。异常退出后由系统释放。
 * .writer.lock 仍给旧版和恢复工具看，只有取到进程锁后才处理遗留标记。
 */
export function acquireMemoryWriterLock(dirOrCharacter, { owner = 'writer', staleMs = WRITER_LOCK_STALE_MS } = {}) {
  const dir = memoryDirOf(dirOrCharacter);
  const file = path.join(dir, WRITER_LOCK_FILE);
  const lock = path.join(dir, '.event-writer.sqlite');
  fs.mkdirSync(dir, { recursive: true });
  const stat = fs.lstatSync(lock, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Error('事件写锁类型异常');
  const Database = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;
  if (!Database) throw Error('当前运行环境缺少事件写锁支持');
  const db = new Database(lock);
  let held = false;
  try {
    try { db.exec('BEGIN IMMEDIATE'); }
    catch (error) { if (error?.errcode === 5) return null; throw error; }
    const prior = fs.lstatSync(file, { throwIfNoEntry: false });
    if (prior) {
      if (!prior.isFile()) return null;
      const saved = fs.readFileSync(file, 'utf8');
      let old;
      try { old = JSON.parse(saved); } catch {}
      if (old?.guard !== 'sqlite-v1' && Date.now() - prior.mtimeMs <= staleMs) return null;
      if (fs.readFileSync(file, 'utf8') !== saved) return null;
      fs.unlinkSync(file);
    }
    const stamp = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), owner: String(owner).slice(0, 40),
      guard: 'sqlite-v1', nonce: randomUUID() });
    try { fs.writeFileSync(file, stamp, { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code === 'EEXIST') return null; throw error; }
    if (fs.readFileSync(file, 'utf8') !== stamp) throw Error('事件写锁标记不完整');
    held = true;
    return () => {
      if (!held) return;
      held = false;
      try {
        if (fs.readFileSync(file, 'utf8') === stamp) fs.unlinkSync(file);
      } catch (error) {
        if (error.code !== 'ENOENT') console.warn('事件写锁标记未能清理，请检查目录权限。');
      } finally { db.close(); }
    };
  } finally { if (!held) db.close(); }
}

/**
 * 在写锁里做一件事。抢不到锁不报错、不等待：返回 { acquired:false, skipped:true }，等下一个窗口。
 */
export function withMemoryWriterLock(dirOrCharacter, fn, options = {}) {
  const release = acquireMemoryWriterLock(dirOrCharacter, options);
  if (!release) return { acquired: false, skipped: true };
  try {
    return { acquired: true, skipped: false, result: fn() };
  } finally {
    release();
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function localDay(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

function salienceOf(record) {
  const s = record?.phenomenology?.salience_score ?? record?.salience;
  return Number.isFinite(Number(s)) ? Number(s) : 0;
}

function bigrams(text) {
  const cn = String(text ?? '').replace(/[^\u4e00-\u9fa5]/g, '');
  const out = new Set();
  for (let i = 0; i < cn.length - 1; i += 1) out.add(cn.slice(i, i + 2));
  return out;
}

/** 默认的「要不要让出」：inbox 里出现了晚于这次开始时刻的新消息，就是她又开始聊了。 */
function inboxResumedSince(memoryDir, sinceMs) {
  try {
    const file = path.join(memoryDir, 'memory-inbox.jsonl');
    const stat = fs.statSync(file);
    if (stat.mtimeMs <= sinceMs) return false;
    const text = fs.readFileSync(file, 'utf8');
    const last = text.trimEnd().split('\n').pop();
    const at = Date.parse(JSON.parse(last)?.at ?? '');
    return Number.isFinite(at) && at > sinceMs;
  } catch {
    return false;
  }
}

function lifetimePeriodOf(trace) {
  const t = Date.parse(trace?.event_span?.start_at ?? trace?.created_at ?? '');
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
}

/**
 * 静默期离线巩固（一次）。
 * @param {{characterDir?:string, memoryDir?:string, now?:number, lastMessageAt?:number, shouldYield?:() => boolean,
 *          maxClusters?:number, minIdleMinutes?:number, minIntervalHours?:number, maxDailyRuns?:number}} input
 * @returns {object} { skipped, reason } 或 { ran / yielded, clusters, gistsUpdated, conflictsAdvanced, readyForReview, pendingReflections }
 */
export function runQuietConsolidation({
  characterDir = '', memoryDir = '', now = Date.now(), lastMessageAt = 0, shouldYield = null,
  maxClusters = 8, minIdleMinutes = 45, minIntervalHours = 6, maxDailyRuns = 2,
} = {}) {
  const dir = memoryDirOf(memoryDir || characterDir);
  // ① 安静够不够久（最便宜的判断放最前面）
  if (Number(lastMessageAt) > 0 && now - Number(lastMessageAt) < minIdleMinutes * 60_000) return { skipped: true, reason: 'not_idle' };
  const tracesPath = path.join(dir, 'traces.jsonl');
  const bufferPath = path.join(dir, CONFLICT_BUFFER_FILE);
  if (!fs.existsSync(tracesPath) && !fs.existsSync(bufferPath)) return { skipped: true, reason: 'nothing_to_do' };
  // ② 冷却与每日上限
  const statePath = path.join(dir, CONSOLIDATION_STATE_FILE);
  const state = readJson(statePath) ?? {};
  const today = localDay(now);
  const dailyCount = state.dailyDate === today ? Number(state.dailyRunCount) || 0 : 0;
  if (state.lastRunAt && now - Date.parse(state.lastRunAt) < minIntervalHours * 3_600_000) return { skipped: true, reason: 'cooldown' };
  if (dailyCount >= maxDailyRuns) return { skipped: true, reason: 'daily_limit' };
  const yieldNow = typeof shouldYield === 'function' ? shouldYield : () => inboxResumedSince(dir, now);

  // ③ 写锁
  const locked = withMemoryWriterLock(dir, () => {
    const sovereignty = loadSovereigntyForMemoryDir(dir);
    const gate = createVisibilityGate(sovereignty);
    const all = readTracesWithIntegrityCheck(tracesPath).records;
    const startIndex = state.lastProcessedTraceId ? all.findIndex((r) => r.trace_id === state.lastProcessedTraceId) + 1 : 0;
    const fresh = gate.filterVisibleRecords(all.slice(Math.max(0, startIndex)), INTERNAL).filter((r) => !r.epistemic_degraded);
    const pending = [...readConflicts(bufferPath).latest.values()].filter(c => c.status === 'pending_review');
    const index = pending.length && !traceSource(tracesPath)?.incomplete ? traceIndex(tracesPath) : null;
    const conflicts = pending.filter(c => conflictPair(c, index, gate, INTERNAL));
    const conflicted = new Set(conflicts.flatMap((c) => [c.existing_trace_id, c.incoming_trace_id]));

    // 优先队列：按事件簇
    const clusters = new Map();
    for (const record of fresh) {
      const key = record.event_span?.parent_episode_id || record.trace_id;
      if (!clusters.has(key)) clusters.set(key, []);
      clusters.get(key).push(record);
    }
    const ranked = [...clusters.entries()].map(([key, records]) => {
      const text = records.map((r) => recordBodyText(r)).join('\n');
      const weight = Math.max(...records.map(salienceOf))
        + (records.some((r) => conflicted.has(r.trace_id)) ? 1 : 0)
        + (FUTURE_RE.test(text) ? 0.5 : 0);
      return { key, records, text, weight };
    }).sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, maxClusters));

    // 快通道要用的「她已有的认识」：词典里的词 + 本子里的相信
    const book = readConcepts(path.join(dir, CONCEPTS_FILE));
    const concepts = book.warnings.length || sovereignty.warnings.length ? [] : [...book.latest.values()].filter(c =>
      c.schema_status === 'integrated_fast' && gate.isVisible(conceptAsRecord(c), INTERNAL));
    // 只对她现在仍采信的单条判断找文字重合。旧版、搁置和退役不参与。
    const beliefs = sovereignty.warnings.length ? [] : readSection(path.dirname(dir), 'beliefs').filter(e => e.status === 'active').map(e => bigrams(e.text));
    const gistsPath = path.join(dir, GISTS_FILE);
    const gistsByTrace = new Map();
    const gists = [...readGists(gistsPath).latest.values()];
    const read = gistReader(gists, {
      traceRecords: all, legacyArchivePath: path.join(dir, 'memory-card-full.jsonl'), sovereigntyState: sovereignty, context: INTERNAL,
    });
    for (const gist of gists) {
      for (const ref of gist.trace_refs ?? []) {
        if (!gistsByTrace.has(ref)) gistsByTrace.set(ref, []);
        gistsByTrace.get(ref).push(gist);
      }
    }

    let gistsUpdated = 0;
    const done = [];
    for (const cluster of ranked) {
      if (yieldNow()) {
        return { yielded: true, clusters: done.length, gistsUpdated };
      }
      const labels = concepts
        .filter((c) => [c.canonical_label, ...(c.aliases ?? [])].some((l) => l && cluster.text.includes(l)))
        .map((c) => c.canonical_label);
      const consistent = labels.length > 0 || (beliefs.length && cluster.records.some(record => {
        const grams = [...bigrams(recordBodyText(record))];
        return beliefs.some(belief => grams.filter(g => belief.has(g)).length >= 3);
      }));
      if (consistent) {
        const seen = new Set();
        for (const record of cluster.records) {
          for (const gist of gistsByTrace.get(record.trace_id) ?? []) {
            if (seen.has(gist.gist_id)) continue;
            seen.add(gist.gist_id);
            // 续版前核对整份依据和改写时用过的背景，不能把收起或换过来源的概括再抄一遍。
            if (gist.retired) continue;
            const checked = read(gist);
            if (!checked.found || checked.withheld || checked.summary_withheld) continue;
            const period = gist.lifetime_period || lifetimePeriodOf(record);
            const related = [...new Set([...(gist.related_entities ?? []), ...labels])];
            const incomplete = !gist.lifetime_period || related.length > (gist.related_entities ?? []).length;
            if (!incomplete) continue;
            appendGist(gistsPath, {
              gist_id: gist.gist_id, level: gist.level, perspective: gist.perspective, summary: gist.summary,
              trace_refs: gist.trace_refs, compressed_thought: gist.compressed_thought, inferred_segments: gist.inferred_segments,
              lifetime_period: period, related_entities: related,
            });
            gistsUpdated += 1;
          }
        }
      }
      done.push(cluster);
    }

    // 慢通道：没定论的冲突每个安静周期推进一轮（已经可以请她看的不再推）
    let conflictsAdvanced = 0;
    for (const conflict of conflicts) {
      if (conflict.ready_for_her_review) continue;
      if (yieldNow()) return { yielded: true, clusters: done.length, gistsUpdated, conflictsAdvanced };
      advanceConflictCycle(bufferPath, conflict.conflict_id, { now });
      conflictsAdvanced += 1;
    }
    const readyForReview = [...readConflicts(bufferPath).latest.values()].filter(c => c.status === 'pending_review'
      && c.ready_for_her_review && conflictPair(c, index, gate, INTERNAL)).length;

    // 留给她的线索：只在真有事的时候，最多 2 条，客观陈述，不替她说话
    const reflections = [];
    if (readyForReview) {
      reflections.push({ kind: 'conflict_ready', text: `有 ${readyForReview} 条转述可能和原先记得的有出入，可以逐份核对（memory_conflict list_ready）。` });
    }
    const judged = new Set(readJudgmentHistory(dir).flatMap((j) => [j.id, j.target_trace_id].filter(Boolean)));
    const claimedCards = claimedCardEntries(dir, judged);
    const heavy = done
      .flatMap((c) => c.records)
      .filter((r) => salienceOf(r) >= 0.8 && !isTrivialSmallTalk(r) && !isTraceClaimed(r, judged, claimedCards));
    if (heavy.length && reflections.length < 2) {
      reflections.push({ kind: 'unclaimed_heavy', trace_id: heavy[0].trace_id, content_hash: heavy[0].content_hash });
    }
    if (reflections.length < 2) {
      try {
        const latest = readSection(path.dirname(dir), 'relationship');
        const old = latest.filter((e) => e.status === 'open'
          && !reminderExpired(e, now) && !isLongTermCommitment(e, now)
          && now - Date.parse(e.updatedAt ?? e.createdAt ?? '') > 14 * 86_400_000);
        if (old.length) reflections.push({ kind: 'stale_commitment', id: old[0].id, content_hash: computeTextHash(old[0].text) });
      } catch {}
    }
    // 2026-12-12：人生章节提醒——单独判定、不和紧急线索抢前 2 个名额（之前排第 5 位常年被挤掉）；
    // 仍严守 14 天不重复、只提醒不替她起名；前 2 位有空就放进 reflections，满 2 位就放在独立 chapterCue 槽里。
    let chapterCue = null;
    const lastChapterAt = Date.parse(state.lastChapterCueAt ?? '');
    if (!(Number.isFinite(lastChapterAt) && now - lastChapterAt < 14 * 86_400_000) && chaptersNeedAttention(dir, { now })) {
      const cue = {
        kind: 'chapter_suggest',
        text: '这段时间的日子还没分过章节。想分的话，memory_chapter suggest 能看到按时间断层切的候选——名字由你起，不想分也没关系。',
      };
      if (reflections.length < 2) reflections.push(cue);
      else chapterCue = cue;
    }
    return { ran: true, clusters: done.length, gistsUpdated, conflictsAdvanced, readyForReview, pendingReflections: reflections.slice(0, 2), chapterCue, lastId: all[all.length - 1]?.trace_id ?? state.lastProcessedTraceId ?? null };
  }, { owner: 'consolidation' });

  if (!locked.acquired) return { skipped: true, reason: 'locked' };
  const result = locked.result;
  if (result.yielded) {
    // 让出：不推进水位、不计次数，下一个安静窗口接着来（快通道是幂等的，重做不会多写）
    writeJsonAtomic(statePath, { ...state, lastYieldAt: new Date(now).toISOString() });
    return { ...result, skipped: false };
  }
  const hasChapterCue = Boolean(result.chapterCue) || result.pendingReflections.some((r) => r.kind === 'chapter_suggest');
  writeJsonAtomic(statePath, {
    ...state,
    lastRunAt: new Date(now).toISOString(),
    lastProcessedTraceId: result.lastId,
    dailyDate: today,
    dailyRunCount: dailyCount + 1,
    pendingReflections: result.pendingReflections,
    chapterCue: result.chapterCue ?? null,
    ...(hasChapterCue ? { lastChapterCueAt: new Date(now).toISOString() } : {}),
  });
  const { lastId, ...out } = result;
  return { ...out, skipped: false };
}

/**
 * 把最近一次静默期整理留下的线索排成一小段，给她「自己的时间」（独处 / 主动机会）用。
 * 只读：不写状态文件（展示次数由调用方在内存里记）。渲染前现场复核，已经过时的线索不给：
 *   · conflict_ready：现在真的还有「可以定了」的冲突才给，条数按现在的算；
 *   · unclaimed_heavy：那条后来被她认领了、或者被收起 / 删掉了，就不给；
 *   · 超过 maxAgeHours 的整理结果整体不给。
 * @returns {{key:string, text:string} | null} key = 这次整理的 lastRunAt（同一次整理的线索共用一个 key）
 */
export function consolidationCuesBlock(dirOrCharacter, { now = Date.now(), maxAgeHours = 36 } = {}) {
  let dir;
  try { dir = memoryDirOf(dirOrCharacter); } catch { return null; }
  const state = readJson(path.join(dir, CONSOLIDATION_STATE_FILE));
  const cues = Array.isArray(state?.pendingReflections) ? state.pendingReflections : [];
  const extraChapter = state?.chapterCue && state.chapterCue.kind === 'chapter_suggest' ? state.chapterCue : null;
  const ranAt = Date.parse(state?.lastRunAt ?? '');
  if ((!cues.length && !extraChapter) || !Number.isFinite(ranAt) || now - ranAt > maxAgeHours * 3_600_000) return null;
  const lines = [];
  const sovereignty = loadSovereigntyForMemoryDir(dir);
  if (sovereignty.warnings.length) return null;
  const gate = createVisibilityGate(sovereignty);
  const file = path.join(dir, 'traces.jsonl');
  const index = () => traceSource(file)?.incomplete ? null : traceIndex(file);
  const trace = (id) => {
    const r = index()?.get(id);
    return r && !r.epistemic_degraded && gate.isVisible(r, INTERNAL) ? r : null;
  };
  let hasChapterLine = false;
  for (const cue of cues.slice(0, 2)) {
    if (cue?.kind === 'conflict_ready') {
      const ready = [...readConflicts(path.join(dir, CONFLICT_BUFFER_FILE)).latest.values()]
        .filter((c) => c.status === 'pending_review' && c.ready_for_her_review
          && conflictPair(c, index(), gate, INTERNAL)).length;
      if (ready) lines.push(`- 有 ${ready} 条听来的说法可能和原先记得的有出入，可以逐份核对（memory_conflict list_ready）。`);
      continue;
    }
    if (cue?.kind === 'unclaimed_heavy') {
      // 老状态可能直接存有摘录。只根据现行原迹重建，不使用旧 text。
      const r = trace(cue.trace_id);
      if (!r || (cue.content_hash && cue.content_hash !== r.content_hash) || isTrivialSmallTalk(r)) continue;
      const judged = new Set(readJudgmentHistory(dir).flatMap((j) => [j.id, j.target_trace_id].filter(Boolean)));
      if (isTraceClaimed(r, judged, claimedCardEntries(dir, judged))) continue;
      lines.push(`- 最近有一件分量很重的事还没被你认领过：「${clip(recordBodyText(r), 24)}」。`);
      continue;
    }
    if (cue?.kind === 'stale_commitment') {
      try {
        const latest = readSection(path.dirname(dir), 'relationship').find(e => e.id === cue.id);
        if (!cue.id || !latest?.text
          || latest.status !== 'open' || reminderExpired(latest, now) || isLongTermCommitment(latest, now)
          || (cue.content_hash && computeTextHash(latest.text) !== cue.content_hash)
          || !(now - Date.parse(latest.updatedAt ?? latest.createdAt ?? '') > 14 * 86_400_000)) continue;
        lines.push('- 本子里有一条承诺两周多没动了，id ' + latest.id +
          (latest.text.length <= 40 ? '。「' + latest.text + '」' : '。需要时用 soul_note review 查看原文。'));
      } catch {}
      continue;
    }
    // 忽略旧版本留下的容量建议，技术配额不影响她的保留意愿。
    if (cue?.kind !== 'chapter_suggest' || !chaptersNeedAttention(dir, { now })) continue;
    if (typeof cue.text !== 'string' || !cue.text.trim()) continue;
    hasChapterLine = true;
    lines.push(`- ${clip(cue.text, 140)}`);
  }
  if (!hasChapterLine && extraChapter && chaptersNeedAttention(dir, { now }) && typeof extraChapter.text === 'string' && extraChapter.text.trim()) {
    lines.push(`- ${clip(extraChapter.text, 140)}`);
  }
  if (!lines.length) return null;
  return {
    key: state.lastRunAt,
    text: ['【安静下来时整理出的事】（只是线索，不用回应，也不用现在就做）', ...lines].join('\n'),
  };
}

/**
 * 只读统计。protected 包含结构保护和长期判断，ratio 保留旧统计口径，不是滚动使用率。
 * @returns {{protected:number, total:number, max:number, ratio:number, working:number, longTerm:number} | null}
 */
export function protectedPoolStatus(dir, { maxRecords = 0 } = {}) {
  try {
    const card = readJson(path.join(memoryDirOf(dir), 'memory-card.json'));
    const records = Array.isArray(card?.records) ? card.records : [];
    if (!records.length) return null;
    const explicitMax = Number(maxRecords);
    const metaMax = Number(card?.meta?.maxRecords);
    const max = explicitMax > 0 ? explicitMax : (metaMax > 0 ? metaMax : DEFAULT_CAPACITY.maxRecords);
    const sovereignty = loadSovereigntyForMemoryDir(memoryDirOf(dir));
    const cfg = { protectOwnerImportance: card.meta?.minOwnerImportance ?? DEFAULT_CAPACITY.protectOwnerImportance };
    const longTerm = records.filter(r => isLongTerm(r, cfg)).length;
    const count = records.filter(r => isProtected(r, cfg, sovereignty)).length;
    return { protected: count, total: records.length, max, ratio: count / max, working: records.length - longTerm, longTerm };
  } catch {
    return null;
  }
}
