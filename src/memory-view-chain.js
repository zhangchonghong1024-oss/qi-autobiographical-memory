/**
 * L3 看法年轮（记忆 v2.1 Step 3，2026-12-05）
 *
 * 一条记忆她可能看过很多次：当时觉得是抱怨，后来明白他在难受，再后来释怀了。
 * 这些看法都留在 `她的判断.jsonl`（append-only，不覆写），这里只负责把它们
 * 整理成「当初 → 转折 → 现在」的一条线，而不是把旧分数和新理由缝成一个她没做过的判断。
 *
 * 十年代谢：看法越积越多也不能让上下文越来越长——
 *   1 条 → [当初]；2 条 → [当初, 现在]；
 *   ≥3 条 → [当初, 最多 maxInflections 个拐点, 现在]，其余只报一个 omittedCount。
 *   拐点优先用她自己标的 inflection_point；她没标就自动挑一个分数变化最大的中间节点。
 */

import { createHash } from 'node:crypto';

// 只接受含秒和明确时区的 ISO 时刻。Date.parse 会把 2 月 30 日滚到 3 月。
function instant(value) {
  if (typeof value !== 'string' || value.length > 29) return NaN;
  const match = /^(\d{4}-\d\d-\d\d)T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);
  if (!match || match[3] === '-00:00') return NaN;
  const day = Date.parse(match[1] + 'T00:00:00Z');
  return Number.isFinite(day) && new Date(day).toISOString().startsWith(match[1]) ? Date.parse(value) : NaN;
}

export { instant as recordedInstant };

function datesUncertain(timeline) {
  let last = -Infinity;
  let saved = -Infinity;
  for (const item of timeline) {
    const t = instant(item.at);
    if (!Number.isFinite(t) || t < last) return true;
    last = t;
    if (item.recorded_at !== undefined) {
      const next = instant(item.recorded_at);
      if (!Number.isFinite(next) || next < saved) return true;
      saved = next;
    }
  }
  return false;
}

function matchesTarget(judgment, targetId) {
  return judgment && (judgment.id ?? judgment.target_trace_id) === targetId;
}

/**
 * 整理同一编号的看法。输入就是写入次序，署时不决定哪一版有效。
 * @param {string} targetId 记忆 / 原迹 id
 * @param {object[]|Map<string,object[]>} judgments 判断历史（readJudgmentHistory 的结果，或 judgmentHistoryById 的 Map）
 */
export function buildViewChain(targetId, judgments) {
  const id = String(targetId ?? '');
  const source = judgments instanceof Map ? (judgments.get(id) ?? []) : (Array.isArray(judgments) ? judgments : []);
  const timeline = id && Array.isArray(source) ? source.filter(j => matchesTarget(j, id)) : [];
  return {
    targetId: id,
    totalCount: timeline.length,
    initial: timeline[0] ?? null,
    inflections: timeline.slice(1, -1).filter((node) => node.inflection_point === true),
    latest: timeline[timeline.length - 1] ?? null,
    timeline,
  };
}

function scoreOf(node) {
  const n = node?.importance;
  return n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? null : Number(n);
}

/**
 * 十年代谢折叠。
 * @returns {{totalCount:number, nodes:Array<object & {role:'initial'|'inflection'|'latest', auto?:boolean}>, omittedCount:number}}
 */
export function foldViewChain(chain, { maxInflections = 2 } = {}) {
  const timeline = Array.isArray(chain?.timeline) ? chain.timeline : [];
  const n = timeline.length;
  if (!n) return { totalCount: 0, nodes: [], omittedCount: 0 };
  const timing = datesUncertain(timeline) ? { uncertainDates: true } : {};
  if (n === 1) return { ...timing, totalCount: 1, nodes: [{ ...timeline[0], role: 'initial' }], omittedCount: 0 };
  if (n === 2) {
    return { ...timing, totalCount: 2, nodes: [{ ...timeline[0], role: 'initial' }, { ...timeline[1], role: 'latest' }], omittedCount: 0 };
  }
  const limit = Math.max(0, Math.floor(Number(maxInflections) || 0));
  const middle = timeline.slice(1, -1).map((node, i) => {
    const prev = scoreOf(timeline[i]);
    const cur = scoreOf(node);
    return { node, pos: i, delta: prev !== null && cur !== null ? Math.abs(cur - prev) : 0 };
  });
  let picked = middle.filter((item) => item.node.inflection_point === true);
  let auto = false;
  if (picked.length > limit) {
    // 她标的拐点比名额多：留变化最大的那几个，再按记录顺序排回去
    picked = [...picked].sort((a, b) => (b.delta - a.delta) || (a.pos - b.pos)).slice(0, limit);
  }
  if (!picked.length && limit > 0) {
    const biggest = [...middle].sort((a, b) => (b.delta - a.delta) || (a.pos - b.pos))[0];
    if (biggest && biggest.delta > 0) { picked = [biggest]; auto = true; }
  }
  picked.sort((a, b) => a.pos - b.pos);
  const nodes = [
    { ...timeline[0], role: 'initial' },
    ...picked.map((item) => ({ ...item.node, role: 'inflection', ...(auto ? { auto: true } : {}) })),
    { ...timeline[n - 1], role: 'latest' },
  ];
  return { ...timing, totalCount: n, nodes, omittedCount: middle.length - picked.length };
}

function dayOf(value) {
  const t = instant(value);
  if (!Number.isFinite(t)) return '????-??-??';
  const d = new Date(t);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nodeText(node) {
  const score = scoreOf(node);
  const parts = [];
  if (score !== null) parts.push(`${score} 分`);
  parts.push(node.why ? `「${node.why}」` : '（理由未记）');
  if (node.keep === true) parts.push('·保留');
  if (node.mismatch_note) parts.push(`（落差：${node.mismatch_note}）`);
  return parts.join('');
}

const ROLE_LABEL = { initial: '当初', inflection: '转折', latest: '现在' };

/** 人读的一条线：当初(日期)：… → 转折(日期)：… → 现在(日期)：…；单条看法就只写那一条。 */
export function formatViewEvolution(folded) {
  const nodes = Array.isArray(folded?.nodes) ? folded.nodes : [];
  if (!nodes.length) return '';
  if (nodes.length === 1) return `${dayOf(nodes[0].at)} ${nodeText(nodes[0])}`;
  const line = nodes.map((node) => `${node.auto ? '按分差选出' : ROLE_LABEL[node.role] ?? '其间'}(${dayOf(node.at)})：${nodeText(node)}`).join(' → ');
  const order = folded.uncertainDates ? '（日期有疑点，按记录顺序）' : '';
  return order + line + (folded.omittedCount ? `（中间还有 ${folded.omittedCount} 次改动没展开）` : '');
}

/** 只对已过当前可见性和连续性校验的链使用。绝不返回条数、后继、正文或当前卡上的字段。 */
export function selectRecordedView(chain, at) {
  const timeline = chain?.timeline;
  if (!Array.isArray(timeline) || !timeline.length) return null;
  let index = -1;
  if (Number.isSafeInteger(at) && at > 0) {
    index = at - 1;
  } else {
    const cutoff = instant(at);
    if (!Number.isFinite(cutoff)) return null;
    // 旧行没有独立入档时间。若后来已有可定位的版本，仍能证明在那一版之后的区间。
    let last = -Infinity;
    for (let i = 0; i < timeline.length; i++) {
      const item = timeline[i];
      if (!Object.hasOwn(item, 'recorded_at') && last === -Infinity) continue;
      const t = instant(item.recorded_at);
      if (!Number.isFinite(t) || t < last) return null;
      if (t <= cutoff) index = i;
      last = t;
    }
  }
  const item = timeline[index];
  if (!item) return null;
  return {
    version: index + 1,
    recordedAt: Number.isFinite(instant(item.recorded_at)) ? item.recorded_at : null,
    markedAt: Number.isFinite(instant(item.at)) ? item.at : null,
    importance: scoreOf(item), keep: item.keepUnknown ? null : item.keep === true,
    why: item.why || '', mismatch: item.mismatch_note || '',
    ...(item.reviewed_source ? { sourceCheck: 'reviewed' } : item.recorded_source ? { sourceCheck: 'recorded' } : {}),
  };
}

// This is historical evidence only. Whether today's card would match
// is a different question and must not leak into a dated view.
function sourceLine(view) {
  if (view.sourceCheck === 'reviewed') return '提交时用核对码核过原件和前版。';
  if (view.sourceCheck === 'recorded') return '保存时留有卡片摘要，不证明当时读过。';
  return '';
}

/** 单独的一次判断，连未展开的版本数也不提示。过长整条退回，避免切掉否定或限定。 */
export function formatRecordedView(view, { unsealed = false, maxChars = 1800 } = {}) {
  const limit = Number.isSafeInteger(maxChars) && maxChars >= 0 ? maxChars : 1800;
  const lines = [
    (unsealed ? '〔本次解封〕' : '') + '这条记忆的第 ' + view.version + ' 版判断，仅代表那次记录。',
    view.recordedAt ? '入档标记 ' + view.recordedAt : '入档时间未知',
    view.markedAt ? '判断署时 ' + view.markedAt : '判断署时未知',
    '重要度 ' + (view.importance ?? '未写') + '，保留标记' + (view.keep === null ? '未写' : view.keep ? '开启' : '关闭') + '。',
    view.why ? '当时写的理由 ' + quoted(view.why) : '当时没写理由。',
  ];
  if (view.mismatch) lines.push('当时写的落差 ' + quoted(view.mismatch));
  if (sourceLine(view)) lines.push(sourceLine(view));
  const text = lines.join('\n');
  return text.length <= limit ? text : '篇幅不足，请放宽长度后再查。'.slice(0, limit);
}

const rangeFields = new Set(['from', 'through', 'cursor']);
const pageCode = /^vr1\.[1-9]\d{0,8}\.[a-f0-9]{32}$/;
const itemNames = [
  ['importance', '重要度'], ['keep', '保留标记'], ['why', '理由'], ['mismatch', '落差'],
];
function viewRangeRequest(value) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
  const q = Object.create(null);
  for (const field of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, field);
    if (!rangeFields.has(field) || !d?.enumerable || !Object.hasOwn(d, 'value')) return null;
    q[field] = d.value;
  }
  if ('cursor' in q && (typeof q.cursor !== 'string' || !pageCode.test(q.cursor))) return null;
  const { from, through } = q;
  const latest = through === 'latest';
  if (Number.isSafeInteger(from) && from > 0) {
    if (!latest && (!Number.isSafeInteger(through) || through < from)) return null;
  } else if (!Number.isFinite(instant(from)) ||
      (!latest && (!Number.isFinite(instant(through)) || instant(through) < instant(from)))) return null;
  return q;
}

function changed(a, b) {
  return itemNames.filter(([k]) => a[k] !== b[k]).map(([, name]) => name);
}
function quoted(text) {
  return JSON.stringify(text).replace(/[\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function entry(view, previous, marked) {
  const modified = previous ? changed(previous, view) : [];
  const heading = '第 ' + view.version + ' 版' + (marked ? ' · 标作转折' : '') +
    (!previous ? ' · 区间起点' : modified.length ? ' · 变动 ' + modified.join('、') : ' · 四项与前版相同');
  return [
    heading,
    '入档 ' + (view.recordedAt || '时间未知') + '　署时 ' + (view.markedAt || '未知'),
    '重要度 ' + (view.importance ?? '未写') + '　保留 ' + (view.keep === null ? '未写' : view.keep ? '开' : '关'),
    '理由 ' + (view.why ? quoted(view.why) : '未写'),
    '落差 ' + (view.mismatch ? quoted(view.mismatch) : '未写'),
    ...(sourceLine(view) ? [sourceLine(view)] : []),
  ].join('\n');
}

// Both bounds name snapshots. A time selects the last add at or before
// that instant, including the last of equal-time writes. Between them
// use append order, even when a judgment describes a much earlier day.
export function recordedRangePage(chain, range, { binding, unsealed = false, maxChars = 1800 } = {}) {
  const q = viewRangeRequest(range);
  if (!q || !chain?.timeline?.length || !Number.isSafeInteger(maxChars) || maxChars < 1 || !binding) return null;
  const lo = selectRecordedView(chain, q.from)?.version;
  const hi = q.through === 'latest' ? chain.timeline.length : selectRecordedView(chain, q.through)?.version;
  if (!lo || !hi || hi < lo) return null;
  const prefix = (unsealed ? '〔本次解封〕' : '') + '按写入顺序回看本段判断。只比较重要度、保留标记、理由和落差。';
  const head = selectRecordedView(chain, lo);
  const tail = selectRecordedView(chain, hi);
  const differences = changed(head, tail);
  const fingerprint = createHash('sha256');
  fingerprint.update(JSON.stringify(['memory-view-range-v1', binding, q.from, q.through, lo, hi, maxChars, unsealed]));
  let transition = false;
  let widest = 0;
  const block = version => '\n\n' + entry(selectRecordedView(chain, version),
    version === lo ? null : selectRecordedView(chain, version - 1), chain.timeline[version - 1].inflection_point === true);
  const onward = '\n\n【尚未读完】保留原条件，在 view_at 内加 cursor=';
  const done = '\n\n【本段读完】';
  const fixedCodeLength = 'vr1.'.length + 1 + 32;
  for (let version = lo; version <= hi; version++) {
    const row = chain.timeline[version - 1];
    if (!transition && changed(head, selectRecordedView(chain, version)).length) transition = true;
    // Verify even the last page can stand on its own before returning any of them.
    const suffixSize = version === hi ? done.length : onward.length + fixedCodeLength + String(version + 1).length;
    widest = Math.max(widest, block(version).length + suffixSize);
    fingerprint.update('\n' + JSON.stringify(row));
  }
  const summary = lo === hi ? '' : differences.length ? '\n首尾写法不同的项有' + differences.join('、') + '。'
    : transition ? '\n首尾四项相同，中间有过不同的记录。' : '\n这段记录的四项相同。';
  const header = prefix + summary;
  if (header.length + widest > maxChars) return null;
  // A cursor compares two reads. It grants no authority. The caller rechecks
  // the original, all dependencies and present visibility on every page.
  const digest = fingerprint.digest('hex');
  const token = n => 'vr1.' + n + '.' + createHash('sha256').update(digest + '/' + n).digest('hex').slice(0, 32);
  const start = q.cursor ? Number(q.cursor.split('.')[1]) : lo;
  if (q.cursor && (start <= lo || start > hi || q.cursor !== token(start))) return null;
  let text = header;
  for (let version = start; version <= hi; version++) {
    const chunk = block(version);
    const next = version < hi ? token(version + 1) : '';
    const end = next ? onward + next : done;
    if (text.length + chunk.length + end.length > maxChars) {
      if (version === start) return null;
      const cursor = token(version);
      return { text: text + onward + cursor, cursor };
    }
    text += chunk;
    if (!next) return { text: text + end };
  }
  return null;
}
