/**
 * 事实层（facts）—— 她「确凿知道」的关于他的事。
 *
 * 为什么在记忆卡之外再要一层（2026-11-17）：
 *   · 记忆卡是**情景**的：600 条按时间/重要度挑 12 条注入，日常闲聊会把「生日、目标、约定」
 *     这类稳定事实挤出名额；压缩/淘汰又最爱丢细节。
 *   · 事实层是**语义**的：一次写清楚、每轮都注入、永远不被淘汰，也不会被会话压缩吃掉。
 *   · 人类记忆也是这两套：情景记忆（那天说了什么）+ 语义记忆（他几岁、他要去日本）。
 *
 * 两条边界：
 *   1. 这里只放**可核对的事实**（日期、数字、原话关键词、约定），不放雨里雾里的感受。
 *   2. 它每轮都进提示词，所以有硬上限（默认 4000 字，2026-11-19 由 2000 上调：事实层是她和他之间
 *      长期成立的约定/雷点，值得完整进提示词）；超了只截断注入，不删文件。
 *
 * 谁写：主人（persona_file / 直接编辑）与她自己（memory_note，有每日配额）。
 * 文件：`<角色>/memory/facts.md`；配额状态在同目录 `facts-quota.json`。
 *
 * 来源标记（记忆 v2.1 Step 2，2026-12-05）：
 *   新追加的条目尾部带 `[src:<source_type>|at:YYYY-MM-DD]`，人能读、程序能解析；
 *   source_type 只能是 memory-trace 的新写入枚举（不许 legacy_unclassified）。
 *   老条目一个字不动、不补标；只读解析时视为 legacy_unclassified（来源未分类）。
 *
 * 注入分块 + 过闸（2026-12-06，三家评审 P0）：
 *   · 以前整块都渲染成「你确凿知道的事 / 已经确认过」，转述和推断也被说成确认过的——
 *     现在只有 他亲口说的 / 你们一起定的 / 老条目 进「确凿」块；
 *     转述、推断、她自己的推想单列【听来的 / 推断的，还没核实】，写明别当成确定的事说。
 *   · 老条目（没有来源标记）保持在「确凿」块：它们大多是主人当初整理的，不因为没标就降级。
 *   · 每一行都过可见性：标了 ref 的，被收起 / 真删就不注入；正文命中真删屏障、或和她收起的记忆同文 / 互相包含的，也不注入。
 *     文件一个字不动，只是不进提示词。
 */
import fs from 'node:fs';
import path from 'node:path';

import { LEGACY_UNCLASSIFIED, TRACE_SOURCE_TYPES, computeTextHash } from './memory-trace.js';
import { shieldedTextIndex } from './memory-vector-gate.js';

/** 新写入允许的来源（= L1 原迹的来源枚举，去掉只读过渡值）。 */
export const FACT_SOURCE_TYPES = Object.freeze(TRACE_SOURCE_TYPES.filter((type) => type !== LEGACY_UNCLASSIFIED));
/** memory_note 没说来源时：她记下的是他亲口说的事。 */
export const DEFAULT_FACT_SOURCE = 'first_hand_dialogue';
/**
 * 事实层注入的是**她自己的上下文**，不是对外通道：private_self 的原迹对她可见；
 * 收起 / 真删仍然照拦（isVisible 对 shielded / purged 一视同仁）。
 * 2026-12-06：之前这里用了 external，导致她自己的内省事实（ref 指向 private_self）从她自己的提示里消失。
 */
export const FACTS_VISIBILITY_CONTEXT = Object.freeze({ channel: 'internal', origin: 'system' });
const FACT_TAG_RE = /\s*\[src:([a-z_]+)\|at:(\d{4}-\d{2}-\d{2})(?:\|ref:([A-Za-z0-9_:.\-]{1,80}))?\]\s*$/;

/** 进「确凿」块的来源：他亲口说的、你们一起定的、老条目（主人整理的）。 */
export const CONFIRMED_FACT_SOURCES = Object.freeze(['first_hand_dialogue', 'shared_agreement', LEGACY_UNCLASSIFIED]);
/** 其余来源单列待核，前面带上怎么来的。 */
const PENDING_LABEL = Object.freeze({
  external_hearsay: '听来的',
  recoded_inference: '你推断的',
  first_hand_internal: '你自己想的',
});

export const FACTS_FILE = 'facts.md';
export const FACTS_QUOTA_FILE = 'facts-quota.json';

/** 注入给模型的内容上限（字符）。2026-12-12：从 4000 上调至 6000，超限时改为保头保尾（不静默砍掉最新记下的事），不删原文。 */
export const FACTS_INJECT_MAX_CHARS = 6000;
/** 她自己一条能追加多少字。 */
export const FACT_NOTE_MAX_CHARS = 240;
/** 她一天最多自己追加几条（防止「为了用而用」把事实层刷满）。
 * 2026-12-12（Claude 灵魂体检）：3 → 5。实测 12-12 他第一次说出自残的那天，她第 4 条撞了配额，
 * 转而用 PowerShell 直接改 facts.md（绕开了原子写、去重和统一来源标记，还写进了 CRLF）。
 * 重要的日子往往就是要多记几条的日子；单条仍限 240 字、注入仍有 6000 字保头保尾兜底。 */
export const FACT_NOTES_PER_DAY = 5;

export function factsPath(memoryDir) {
  return path.join(String(memoryDir ?? ''), FACTS_FILE);
}

function readJsonSafe(file, fallback) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** 写文件：UTF-8 无 BOM（PowerShell 的 BOM 会让下游 readJson 静默失效，PITFALLS 记过一次）。 */
function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 读事实层原文；没有就是空串（不报错——大多数新角色一开始没有这层）。 */
export function readFacts(memoryDir) {
  const file = factsPath(memoryDir);
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  } catch {
    return '';
  }
}

function label(value, fallback) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return text || fallback;
}

/**
 * 一行事实能不能进提示词（只看可见性，不看来源）。
 * @param {{text:string, ref?:string|null}} entry
 * @param {{gate:object, state:object, shieldedHashes:Set<string>, shieldedTexts:string[]}|null} vis
 */
export function factEntryVisible(entry, vis, context = FACTS_VISIBILITY_CONTEXT) {
  if (!entry) return true;
  if (!vis) return true;
  // 2026-12-12（DeepSeek 复核）：可见性索引构建失败时，对带 ref 的行 fail-closed，避免泄漏收起 / 真删关联记忆
  if (vis.failed === true && (entry.ref || vis.state)) return false;
  const text = String(entry.text ?? '').trim();
  if (entry.ref) {
    if (vis.state?.purgedIds?.has(entry.ref) || vis.purgedIds?.has(entry.ref)) return false;
    if (vis.hiddenIds?.has(entry.ref)) return false;
    if (!vis.gate.isVisible({ id: entry.ref, text: '' }, context)) return false;
  }
  if (!text) return true;
  const hash = computeTextHash(text);
  if (hash && vis.state?.purgedHashes?.has(hash)) return false;
  if (hash && (vis.shieldedHashes?.has(hash) || (!entry.ref && vis.fragments?.has(hash)))) return false;
  for (const s of vis.shieldedTexts ?? []) {
    if (s.length >= 8 && text.includes(s)) return false;
    if (text.length >= 8 && s.includes(text)) return false;
  }
  return true;
}

function clipTo(text, max) {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/**
 * 确凿事实块超限时的保头保尾裁剪（2026-12-12）：
 *   · 不超限原样返回；
 *   · 超限时按行保留前半核心（基础身份/约定/底线）与尾部最新条目（她刚记下的事），中间插省略提示，
 *     不再像以前那样从末尾硬截断、把她最新记下的要紧事静默砍掉。
 */
export function clipFactsBody(text, max) {
  const s = String(text ?? '').trim();
  const limit = Math.max(40, Number(max) || 0);
  if (s.length <= limit) return s;
  const lines = s.split('\n');
  if (lines.length < 4 || limit < 160) return clipTo(s, limit);
  const marker = (omitted) => `…（中间省略 ${omitted} 行较早记录，需核对可用 memory_search 查事实层）…`;
  const reserve = marker(lines.length).length + 2;
  const usable = limit - reserve;
  if (usable < 80) return clipTo(s, limit);
  const headBudget = Math.floor(usable * 0.55);
  const tailBudget = usable - headBudget;

  const head = [];
  let headChars = 0;
  let hi = 0;
  while (hi < lines.length) {
    const add = (head.length ? 1 : 0) + lines[hi].length;
    if (head.length && headChars + add > headBudget) break;
    if (!head.length && lines[hi].length > headBudget) break;
    head.push(lines[hi]);
    headChars += add;
    hi += 1;
  }
  const tail = [];
  let tailChars = 0;
  let ti = lines.length - 1;
  while (ti >= hi) {
    const add = (tail.length ? 1 : 0) + lines[ti].length;
    if (tail.length && tailChars + add > tailBudget) break;
    if (!tail.length && lines[ti].length > tailBudget) break;
    tail.unshift(lines[ti]);
    tailChars += add;
    ti -= 1;
  }
  // 头部若停在孤零零的小节标题上，把那个空标题让给省略段
  while (head.length && (/^##+\s/.test(head[head.length - 1].trim()) || !head[head.length - 1].trim())) {
    head.pop();
    hi -= 1;
  }
  while (tail.length && !tail[0].trim()) {
    tail.shift();
    ti += 1;
  }
  if (!head.length || !tail.length) return clipTo(s, limit);
  const omitted = Math.max(1, ti - hi + 1);
  const combined = `${head.join('\n')}\n${marker(omitted)}\n${tail.join('\n')}`;
  return combined.length <= limit ? combined : clipTo(combined, limit);
}

/**
 * 把新的一行事实插入「## 已经不成立的」小节之前，紧贴上一条事实，避免反复插入堆出多余空行。
 */
function insertBeforeRetired(lines, newLine, { ensureLaterHeading = false } = {}) {
  const at = lines.findIndex((l) => RETIRED_SECTION_RE.test(l.trim()));
  let insertAt = at;
  while (insertAt > 0 && !lines[insertAt - 1].trim()) insertAt -= 1;
  const before = lines.slice(0, insertAt);
  const after = lines.slice(at);
  const hasLater = /^##+\s*\S{0,8}后来记下的/m.test(before.join('\n'));
  const middle = ensureLaterHeading && !hasLater ? ['', '## 她后来记下的', newLine] : [newLine];
  return [...before, ...middle, '', ...after].join('\n').replace(/\n{3,}/g, '\n\n');
}

/** 搜索和提示共用有效小节与来源核对。旧版无列表符号的正文也可能引用私密来源。 */
export function* visibleFactLines(raw, vis, context = FACTS_VISIBILITY_CONTEXT) {
  const filters = Array.isArray(vis) ? vis : [vis];
  let inRetired = false;
  for (const line of raw.split(/\r\n?|\n/)) {
    const body = line.trim();
    if (/^##+\s/.test(body)) inRetired = RETIRED_SECTION_RE.test(body);
    if (inRetired || /\[retired:/i.test(body)) continue;
    const entry = parseFactLine(line) ?? (body ? parseFactLine(`- ${body}`) : null);
    if (entry && filters.some((filter) => !factEntryVisible(entry, filter, context))) continue;
    yield { line, entry };
  }
}

/**
 * 每轮注入的块。空文件返回空串，不会在提示词里留一个空标题。
 * 2026-12-06：分「确凿」与【听来的 / 推断的】两块；每行先过可见性（见文件头）。
 */
export function factsPromptBlock(memoryDir, { maxChars = FACTS_INJECT_MAX_CHARS, ownerLabel = '他', visibility = undefined } = {}) {
  const raw = readFacts(memoryDir);
  if (!raw) return '';
  let vis = visibility;
  if (vis === undefined) {
    try { vis = shieldedTextIndex(memoryDir, FACTS_VISIBILITY_CONTEXT); } catch { vis = { failed: true, state: {} }; }
  }
  const confirmed = [];
  const pending = [];
  for (const { line, entry } of visibleFactLines(raw, vis)) {
    if (/^#\s/.test(line.trim())) continue;
    if (!entry) { confirmed.push(line); continue; }
    // 2026-12-12：注入给她的确凿事实去掉尾部给程序解析用的 [src:...|at:...|ref:...] 机器标签，省出注入预算（磁盘原文不动）
    if (CONFIRMED_FACT_SOURCES.includes(entry.source_type)) { confirmed.push(line.replace(FACT_TAG_RE, '').trimEnd()); continue; }
    pending.push(`- （${PENDING_LABEL[entry.source_type] ?? '没核实的'}）${entry.text}`);
  }
  // 压紧列表项之间多余的空行（保留小节标题前的空行）
  const compactConfirmed = [];
  for (let i = 0; i < confirmed.length; i += 1) {
    const cur = confirmed[i];
    if (!cur.trim()) {
      const prev = compactConfirmed[compactConfirmed.length - 1] ?? '';
      const next = confirmed.slice(i + 1).find((l) => l.trim()) ?? '';
      if (/^\s*[-*·]\s+/.test(prev) && /^\s*[-*·]\s+/.test(next)) continue;
    }
    compactConfirmed.push(cur);
  }
  const body = compactConfirmed
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(^|\n)##+[^\n]*\n*(?=##|$)/g, '$1')
    .trim();
  const pendingBody = pending.join('\n');
  if (!body && !pendingBody) return '';
  const who = label(ownerLabel, '他');
  const out = [];
  if (body) {
    out.push(
      `【你确凿知道的事（关于${who}）】`,
      `（这些是已经确认过的事实，不是设定；和零散的记忆冲突时以这里为准。如果今天的${who}和这里不一样，以${who}今天说的为准。）`,
      '',
      clipFactsBody(body, Math.max(200, maxChars - pendingBody.length)),
      '',
    );
  }
  if (pendingBody) {
    out.push(
      '【听来的 / 推断的（还没核实）】',
      `（这些不是${who}亲口确认的，别当成确定的事说；要用就说「听说」「我猜」，或者找机会问${who}。）`,
      '',
      clipTo(pendingBody, Math.min(1200, maxChars)),
      '',
    );
  }
  return out.join('\n');
}

/** 今天已经自己写了几条。日期用本地时区（跨零点自然重置）。 */
function todayKey(now = Date.now()) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function quotaPath(memoryDir) {
  return path.join(String(memoryDir ?? ''), FACTS_QUOTA_FILE);
}

export function factNoteQuota(memoryDir, { now = Date.now() } = {}) {
  const state = readJsonSafe(quotaPath(memoryDir), {}) || {};
  const day = todayKey(now);
  const used = state.day === day ? Number(state.used) || 0 : 0;
  return { day, used, left: Math.max(0, FACT_NOTES_PER_DAY - used) };
}

/**
 * 她自己追加一条事实。
 * 追加到文件末尾的「她后来记下的」小节；同一天且同内容的重复直接忽略（不算配额）。
 * 2026-12-05：尾部自动带 `[src:<source>|at:<日期>]`；source 不在 FACT_SOURCE_TYPES 里直接拒绝。
 */
export function appendFact(memoryDir, text, { now = Date.now(), source = DEFAULT_FACT_SOURCE, ref = '' } = {}) {
  const refId = String(ref ?? '').trim();
  if (refId && !/^[A-Za-z0-9_:.\-]{1,80}$/.test(refId)) {
    throw Object.assign(new Error(`关联的记忆 id 格式不对：${refId.slice(0, 40)}`), { code: 'FACT_BAD_REF' });
  }
  const sourceType = String(source ?? '').trim() || DEFAULT_FACT_SOURCE;
  if (!FACT_SOURCE_TYPES.includes(sourceType)) {
    throw Object.assign(
      new Error(`来源不对：${sourceType}。只能是 ${FACT_SOURCE_TYPES.join(' / ')}`),
      { code: 'FACT_BAD_SOURCE' }
    );
  }
  // 2026-11-30：原来 here 硬 slice(0, 120)，她会把一句话记到一半被切断、直接污染永久层。
  // 现在放宽到 240，超长就礼貌退回让她自己压——删改权还给她，程序不再替她砍半句。
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[-·\s]+/, '')
    .replace(FACT_TAG_RE, '') // 她自己手打的标记不算数，由这里统一加
    .trim();
  if (!clean) throw Object.assign(new Error('内容是空的，没写'), { code: 'FACT_EMPTY' });
  if (clean.length > FACT_NOTE_MAX_CHARS) {
    throw Object.assign(
      new Error(`这条有点长啦（${clean.length} 字，上限 ${FACT_NOTE_MAX_CHARS}）：压到 ${FACT_NOTE_MAX_CHARS} 字以内再存，或者拆成两条。`),
      { code: 'FACT_TOO_LONG' }
    );
  }

  const quota = factNoteQuota(memoryDir, { now });
  const current = readFacts(memoryDir);
  const activePart = current.split('\n').findIndex((l) => RETIRED_SECTION_RE.test(l.trim())) >= 0
    ? current.split('\n').slice(0, current.split('\n').findIndex((l) => RETIRED_SECTION_RE.test(l.trim()))).join('\n')
    : current;
  if (activePart.includes(clean)) {
    return { ok: true, duplicate: true, text: clean, left: quota.left };
  }
  if (quota.left <= 0) {
    throw Object.assign(new Error(`今天已经记了 ${FACT_NOTES_PER_DAY} 条（配额用完）。可以用 replaces 把它并进今天已记的某一条（改正不占配额），或者明天再记。`
      + `真想现在改，也可以直接改文件：${factsPath(memoryDir)}（一行一条，写成「- 内容 [src:来源|at:YYYY-MM-DD]」，放在「## 已经不成立的」上面）。`), { code: 'FACT_QUOTA' });
  }

  const line = `- ${clean} [src:${sourceType}|at:${todayKey(now)}${refId ? `|ref:${refId}` : ''}]`;
  let next;
  if (!current) {
    next = `# 关于他（事实层）\n\n## 她后来记下的\n${line}\n`;
  } else if (current.split('\n').some((l) => RETIRED_SECTION_RE.test(l.trim()))) {
    // 2026-12-06：文件末尾是「已经不成立的」小节时，新事实插在它前面（否则会被注入跳过）
    // 2026-12-12：紧贴上一条插入，不再每次多叠一行空行
    const all = current.replace(/\s+$/, '').split('\n');
    next = `${insertBeforeRetired(all, line, { ensureLaterHeading: true })}\n`;
  } else if (/^##+\s*\S{0,8}后来记下的/m.test(current)) {
    // 已有小节：追加到文件末尾（该小节约定放在最后）。
    next = `${current.replace(/\s+$/, '')}\n${line}\n`;
  } else {
    next = `${current.replace(/\s+$/, '')}\n\n## 她后来记下的\n${line}\n`;
  }
  writeTextAtomic(factsPath(memoryDir), next);

  const state = { day: quota.day, used: quota.used + 1 };
  writeTextAtomic(quotaPath(memoryDir), `${JSON.stringify(state, null, 2)}\n`);
  return { ok: true, duplicate: false, text: clean, source: sourceType, ref: refId || null, left: Math.max(0, FACT_NOTES_PER_DAY - state.used) };
}

/**
 * 只读解析一行事实：`- 正文 [src:…|at:…]` → { text, source_type, at, tagged }。
 * 没有标记（老条目 / 主人手写）→ source_type = legacy_unclassified。非列表行返回 null。
 */
export function parseFactLine(line) {
  const raw = String(line ?? '').replace(/\r+$/, '');
  const m = /^\s*[-*·]\s+(.*)$/.exec(raw);
  if (!m) return null;
  const body = m[1];
  const tag = FACT_TAG_RE.exec(body);
  if (tag && FACT_SOURCE_TYPES.includes(tag[1])) {
    return { text: body.replace(FACT_TAG_RE, '').trim(), source_type: tag[1], at: tag[2], ref: tag[3] ?? null, tagged: true };
  }
  return { text: body.trim(), source_type: LEGACY_UNCLASSIFIED, at: null, ref: null, tagged: false };
}

/** 整份事实层的只读解析（不写盘）。 */
export function readFactEntries(memoryDir) {
  return readFacts(memoryDir).split('\n').map(parseFactLine).filter(Boolean);
}

export function factsStatus(memoryDir, { now = Date.now() } = {}) {
  const raw = readFacts(memoryDir);
  const quota = factNoteQuota(memoryDir, { now });
  return {
    path: factsPath(memoryDir),
    exists: Boolean(raw),
    chars: raw.length,
    injectChars: factsPromptBlock(memoryDir).length,
    notesLeftToday: quota.left,
    notesPerDay: FACT_NOTES_PER_DAY,
  };
}

// ── 事实的改写 / 归档（2026-12-06，Gemini 评审：十年下来事实层会变成一堵前后矛盾的墙）──────────
// 搬家了、换工作了、约定完成了、雷点释怀了：旧的那一行搬进文件末尾的「## 已经不成立的」小节（注入时整段跳过），
// 尾部加 [retired:日期]；原话一字不删，留着备查。只由她的 memory_note 调用（或主人直接改文件）。

export const RETIRED_SECTION_TITLE = '## 已经不成立的';
export const RETIRED_SECTION_RE = /^##+\s*已经不成立/;

/**
 * 把一条事实标成「已经不成立」。match 是那一行里的一段原话（≥4 字），必须恰好命中一行。
 * replacement 给了就顺手追加新的一行（不占今天的配额：这是改正，不是新记）。
 * @returns {{ok:true, retired:string, added?:string} | never}
 */
export function retireFact(memoryDir, match, { now = Date.now(), replacement = '', source = DEFAULT_FACT_SOURCE, ref = '' } = {}) {
  const needle = String(match ?? '').replace(/\s+/g, ' ').trim();
  if (needle.length < 4) throw Object.assign(new Error('要改哪一条？给那一行里的一段原话（至少 4 个字）'), { code: 'FACT_MATCH_SHORT' });
  const raw = readFacts(memoryDir);
  if (!raw) throw Object.assign(new Error('事实层还是空的'), { code: 'FACT_EMPTY_FILE' });
  const lines = raw.split('\n');
  let inRetired = false;
  const hits = [];
  lines.forEach((line, index) => {
    if (/^##+\s/.test(line.trim())) inRetired = RETIRED_SECTION_RE.test(line.trim());
    if (inRetired) return;
    const entry = parseFactLine(line);
    if (entry && entry.text.replace(/\s+/g, ' ').includes(needle)) hits.push(index);
  });
  if (!hits.length) throw Object.assign(new Error(`没找到包含「${needle.slice(0, 30)}」的事实`), { code: 'FACT_NOT_FOUND' });
  if (hits.length > 1) throw Object.assign(new Error(`有 ${hits.length} 条都包含「${needle.slice(0, 30)}」，再多给几个字，让它只对得上一条`), { code: 'FACT_AMBIGUOUS' });
  const old = lines[hits[0]].replace(/\s+$/, '');
  const kept = lines.filter((_, i) => i !== hits[0]);
  let text = kept.join('\n').replace(/\s+$/, '');
  const stamped = `${old} [retired:${todayKey(now)}]`;
  if (RETIRED_SECTION_RE.test(text.split('\n').find((l) => RETIRED_SECTION_RE.test(l.trim())) ?? '')) {
    text = `${text}\n${stamped}`;
  } else {
    text = `${text}\n\n${RETIRED_SECTION_TITLE}\n${stamped}`;
  }
  // 新的一行要放在「已经不成立的」小节之前（否则会被注入跳过）
  let added = '';
  if (String(replacement ?? '').trim()) {
    const clean = String(replacement).replace(/\s+/g, ' ').replace(/^[-·\s]+/, '').replace(FACT_TAG_RE, '').trim();
    if (clean.length > FACT_NOTE_MAX_CHARS) throw Object.assign(new Error(`新的这条太长了（上限 ${FACT_NOTE_MAX_CHARS} 字）`), { code: 'FACT_TOO_LONG' });
    const sourceType = FACT_SOURCE_TYPES.includes(source) ? source : DEFAULT_FACT_SOURCE;
    const refId = /^[A-Za-z0-9_:.\-]{1,80}$/.test(String(ref ?? '')) ? String(ref) : '';
    added = `- ${clean} [src:${sourceType}|at:${todayKey(now)}${refId ? `|ref:${refId}` : ''}]`;
    const all = text.split('\n');
    text = insertBeforeRetired(all, added);
  }
  writeTextAtomic(factsPath(memoryDir), `${text}\n`);
  return { ok: true, retired: parseFactLine(old)?.text ?? old, ...(added ? { added: parseFactLine(added)?.text } : {}) };
}

/**
 * memory_note 的整条逻辑（2026-12-06：从 mcp-host 挪出来，好测）。
 *   · replaces + text：换掉旧的；replaces 没给 text 直接报错（以前会静默退化成只收旧的，DeepSeek 复核提出）；
 *   · retire：只把旧的收进「已经不成立的」；
 *   · 只有 text：新记一条。
 * @returns {{kind:'replaced'|'retired'|'added'|'duplicate', retired?:string, added?:string, text?:string, left?:number}}
 */
export function applyFactNote(memoryDir, { text = '', source = '', ref = '', replaces = '', retire = '', now = Date.now() } = {}) {
  const body = String(text ?? '').trim();
  const opts = { now, ...(source ? { source } : {}), ...(ref ? { ref } : {}) };
  if (replaces) {
    if (!body) throw Object.assign(new Error('replaces 需要配上 text（换成什么）。只想把旧的收起来的话用 retire。这次什么都没改。'), { code: 'FACT_REPLACE_NEEDS_TEXT' });
    const out = retireFact(memoryDir, replaces, { ...opts, replacement: body });
    return { kind: 'replaced', retired: out.retired, added: out.added };
  }
  if (retire) {
    const out = retireFact(memoryDir, retire, { now });
    return { kind: 'retired', retired: out.retired };
  }
  if (!body) throw Object.assign(new Error('要记什么？text 不能为空（只想收掉旧的就用 retire）。'), { code: 'FACT_EMPTY' });
  const out = appendFact(memoryDir, body, opts);
  return { kind: out.duplicate ? 'duplicate' : 'added', text: out.text, left: out.left };
}
