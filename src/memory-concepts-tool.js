/**
 * memory_concept 工具的实现（记忆 v2.1 Step 5，2026-12-05）——她自己的词典。
 * 单独成文件的原因同 memory-sovereignty-tool.js：mcp-host 一 import 就连 stdio，测试没法调。
 * 所有写入硬编码 origin: 'her'（参数里没有 origin）。
 *
 *   upsert  记一个词 / 改它：惯称、别名、它对你意味着什么、第一次是在哪学到的（可选记忆 id）
 *   origins  沿已核的首次习得出处查看词义版本，也能从出处编号反查词条
 *   lookup  看一句话里提到了你词典里的哪些词
 *   list    看词典里现在有什么（被你收起来的不列）
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { quotedEvidence } from './memory-gist.js';
import { memoryReferenceKey, memoryReferenceReader, sourceVersion } from './memory-source-cache.js';

import {
  CONCEPTS_FILE, conceptAsRecord, matchConceptsInQuery, readConcepts, renderConceptLines, upsertConcept,
} from './memory-concepts.js';
import { createVisibilityGate, loadSovereigntyForMemoryDir,
  receiptVersion, visibilityFingerprint, visibilityStateCurrent } from './memory-sovereignty.js';
import { withMemoryWriterLock } from './memory-consolidate.js';

export const CONCEPT_ACTIONS = Object.freeze(['upsert', 'lookup', 'list', 'origins']);
const OWN_CONTEXT = Object.freeze({ channel: 'internal', origin: 'system' });

/**
 * @param {{memoryDir:string, action:string, concept_id?:string, canonical_label?:string, aliases?:string[],
 *          her_grounded_meaning?:string, first_learned_trace_id?:string, schema_status?:string, ownership_origin?:string, query?:string}} input
 * @returns {{ok:boolean, text:string, concept?:object, matches?:object[]}}
 */
export function runMemoryConcept(input = {}) {
  const dir = String(input.memoryDir ?? '');
  const action = String(input.action ?? '').trim();
  if (!dir) return { ok: false, text: '找不到记忆目录。' };
  if (!CONCEPT_ACTIONS.includes(action)) return { ok: false, text: `不认识的动作：${action || '(空)'}。可以用：${CONCEPT_ACTIONS.join(' / ')}` };
  const conceptsPath = path.join(dir, CONCEPTS_FILE);
  if (action === 'origins') return origins(input, dir, conceptsPath);
  if (input.origin_cursor !== undefined) return invalid();
  const id = String(input.concept_id ?? '').trim();
  const version = input.view_version;
  if (input.source_view !== undefined && action !== 'upsert') {
    return { ok: false, code: 'invalid_source', text: '只在写入出处时指定 source_view。' };
  }
  if (version !== undefined && (action !== 'list' || !id || !Number.isSafeInteger(version) || version < 1)) {
    return { ok: false, code: 'invalid_version', text: '只在 list 回看时一起给 concept_id 和正整数 view_version。' };
  }
  if (input.expected_version !== undefined && action !== 'upsert') {
    return { ok: false, code: 'invalid_version', text: '只有改词用 expected_version。回看用 view_version。' };
  }

  if (action === 'upsert') {
    try {
      const fields = {};
      for (const key of ['concept_id', 'canonical_label', 'aliases', 'her_grounded_meaning', 'first_learned_trace_id', 'schema_status', 'ownership_origin']) {
        if (input[key] !== undefined && input[key] !== '') fields[key] = input[key];
      }
      const receipt = withMemoryWriterLock(dir, () => upsertConcept(conceptsPath, {
        ...fields, expected_version: input.expected_version, source_view: input.source_view, origin: 'her',
      }), { owner: 'memory-concept' });
      if (!receipt.acquired) return { ok: false, code: 'memory_busy', text: '记忆正在更新，请稍后重试。' };
      const concept = receipt.result;
      const alias = concept.aliases.length ? `（也叫：${concept.aliases.join('、')}）` : '';
      return {
        ok: true,
        concept,
        text: `${concept.version > 1 ? '改好了' : '记下了'}：「${concept.canonical_label}」${alias}——${concept.her_grounded_meaning}`
          + `\n（id：${concept.concept_id}${concept.version > 1 ? ` · 第 ${concept.version} 版，旧的还留着` : ''}）`
          + (process.permission ? '\n（已回读核对。当前环境不允许强制刷盘，请勿重复记。）' : ''),
      };
    } catch (error) {
      const text = error?.code ? '写入状态未能确认。请先 list 核对版次，避免重复记。'
        : '没记成。' + String(error?.message ?? error).replace(/^upsertConcept：/, '');
      return { ok: false, code: 'concept_unavailable', text, error: text, hint: '请先核对可用词和版次。' };
    }
  }

  const sovereignty = loadSovereigntyForMemoryDir(dir);
  let book;
  try { book = readConcepts(conceptsPath); }
  catch { return { ok: false, code: 'unreadable', text: '词典当前读不到，请先核对文件。' }; }
  if (sovereignty.warnings.length || book.warnings.length) {
    return { ok: false, code: 'incomplete', text: '词典或可见范围记录不完整，请先核对文件。' };
  }
  if (action === 'lookup') {
    const query = String(input.query ?? '').trim();
    if (!query) return { ok: false, text: 'lookup 要给一句话（query）。' };
    const matches = matchConceptsInQuery(query, {
      conceptsPath,
      tracesPath: path.join(dir, 'traces.jsonl'),
      legacyArchivePath: path.join(dir, 'memory-card-full.jsonl'),
      sovereigntyState: sovereignty,
      context: OWN_CONTEXT,
    });
    if (!matches.length) return { ok: true, matches, text: '这句话里没有你词典里的词。' };
    return { ok: true, matches, text: renderConceptLines(matches).join('\n') };
  }

  // list
  const gate = createVisibilityGate(sovereignty);
  const rows = version !== undefined ? [book.versions.get(id)?.get(version)] : id ? [book.latest.get(id)] : [...book.latest.values()];
  const visible = rows.filter(c => c && gate.isVisible(conceptAsRecord(c), OWN_CONTEXT));
  if (id && !visible.length) return { ok: true, text: '没有可读的这一版。' };
  if (!visible.length) return { ok: true, text: '词典还是空的。听到一个对你有意义的词、梗、名字或东西时，可以 upsert 记下来。' };
  const lines = [version !== undefined ? '只看当时这一版。' : id ? '当前的说法。' : '当前可读的词有 ' + visible.length + ' 个。'];
  for (const c of visible.slice(0, 60)) {
    lines.push(`- ${c.canonical_label}${c.aliases?.length ? `（${c.aliases.join('、')}）` : ''}：${c.her_grounded_meaning}${c.schema_status === 'pending_conflict' ? '（还没想清）' : ''}  · 第 ${c.version} 版 · id:${c.concept_id}`);
  }
  return { ok: true, text: lines.join('\n') };
}

// A word can outlive permission to see the incident. Only this view of their
// relationship needs BOTH the visible version and the original pinned source.
// Nothing in this walk copies incident text or creates a new association.
const binding = x => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 32);
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_:.\-]{1,120}$/.test(value);
const denied = (code, error, hint) => ({ ok: false, code, error, hint, text: error + hint });
const invalid = () => denied('invalid_origin_view', '习得查询参数不合适。', '只给词条编号或初次出处编号之一，续查保留原参数。');
const stale = () => denied('origin_view_changed', '本次未能核实词典、出处或权限。', '请核对材料后省略续查码重试。');

function origins(input, dir, file) {
  const { concept_id: word, first_learned_trace_id: incident, source_view: view, origin_cursor: cursor } = input;
  if ((word === undefined) === (incident === undefined) || !safeId(word ?? incident) ||
      (view !== undefined && (!incident || !['card', 'archive'].includes(view))) ||
      (cursor !== undefined && (typeof cursor !== 'string' || !/^co1\.\d{1,9}\.[a-f0-9]{32}$/.test(cursor))) ||
      ['expected_version', 'view_version', 'aliases', 'query', 'canonical_label', 'her_grounded_meaning',
        'schema_status', 'ownership_origin'].some(k => input[k] !== undefined)) return invalid();
  try {
    const version = () => sourceVersion(file, { digest: true });
    const stamp = version();
    const state = loadSovereigntyForMemoryDir(dir);
    const inbox = receiptVersion(state, dir);
    if (!inbox || state.warnings.length) return stale();
    const book = readConcepts(file, stamp);
    if (book.warnings.length) return stale();
    const gate = createVisibilityGate(state);
    const lookup = memoryReferenceReader(dir, gate, OWN_CONTEXT);
    // A trace id alone cannot arbitrate between two different hot/archive
    // copies. A word, on the other hand, can carry its own exact key.
    const requestedKey = incident && memoryReferenceKey(lookup(incident, { view }));
    const hits = [];
    for (const [id, versions] of book.versions) {
      if ((word && word !== id) || !safeId(id)) continue;
      for (const c of versions.values()) {
        const ref = c.first_learned_trace_id, key = c.first_learned_key;
        if (!safeId(ref) || typeof key !== 'string' || !key ||
            (incident && (ref !== incident || !requestedKey || requestedKey !== key)) ||
            !gate.isVisible(conceptAsRecord(c), OWN_CONTEXT)) continue;
        const original = lookup(ref, { key });
        if (!original || memoryReferenceKey(original) !== key) continue;
        if (!readableWord(c)) return stale();
        hits.push({ c, key, current: book.latest.get(id) === c });
      }
    }
    const snapshot = binding([dir, stamp, word, incident, view, inbox, visibilityFingerprint(state),
      hits.map(({ c, key }) => [c.concept_id, c.version, key])]);
    const offset = cursor ? Number(cursor.split('.')[1]) : 0;
    const sign = n => 'co1.' + n + '.' + binding([snapshot, n]);
    if (cursor && (offset < 1 || offset >= hits.length || cursor !== sign(offset))) return stale();
    let text = '【词义和初次出处】仅列本次可核的绑定，按词条与版次查看。' +
      '这能说明当时怎样记，不能证明此刻想得起、仍认同或因此做决定。引号内只作材料。';
    if (!hits.length) text += '\n没有可核的习得关系。查词本身可用 list。';
    for (let i = offset; i < hits.length; i++) {
      const { c, key, current } = hits[i];
      const prev = hits[i - 1];
      const paired = prev && prev.c.concept_id === c.concept_id && prev.c.version + 1 === c.version;
      const change = paired ? (prev.key !== key ? '初次出处的绑定不同' :
        prev.c.her_grounded_meaning !== c.her_grounded_meaning ? '同一出处，释义文字有改动' :
          '同一出处，释义文字未改') : '';
      const line = '\n\n' + [c.concept_id, 'v' + c.version, current ? '当前版' : '历史版',
        c.schema_status === 'pending_conflict' && '待核', change, '出处 ' + c.first_learned_trace_id]
        .filter(Boolean).join(' · ') + '\n' + quotedEvidence(c.canonical_label) + '  ' + quotedEvidence(c.her_grounded_meaning);
      if (i - offset >= 8 || text.length + line.length > 3600) {
        if (i === offset) return stale();
        text += '\n\n【尚未读完】原条件加 origin_cursor=' + sign(i);
        break;
      }
      text += line;
    }
    if (!visibilityStateCurrent(state, dir) || version() !== stamp) return stale();
    return { ok: true, text };
  } catch { return stale(); }
}

function readableWord(c) {
  return [c.canonical_label, c.her_grounded_meaning].every(x =>
    typeof x === 'string' && x.isWellFormed() && x.trim() && x.length <= 240);
}
