// Run with node assessment.mjs [seed]. Only synthetic data is used.
// Ground truth is set by construction, never by project() or the system under test.
// The comparator and the tested reader share access rules. This measures retrieval
// from explicit cues, not answering a question, interpreting a negation or guessing
// a synonym. Four vocabulary substitutions per pair are robustness checks.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { project } from './ledger.mjs';
import { recall } from './recall.mjs';

const DEFAULT_SEED = 731;
const SCOPE = 'synthetic';
const time = day => '2031-06-' + String(day).padStart(2, '0') + 'T08:30:00Z';

function shuffler(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Invalid uint32 seed.');
  let n = seed;
  return list => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
      const j = Math.floor((n / 2 ** 32) * (i + 1));
      [copy[j], copy[i]] = [copy[i], copy[j]];
    }
    return copy;
  };
}

function row(id, day, text, extra = {}) {
  return { id, scope: SCOPE, episode: 'workshop', kind: 'speech', speaker: 'self',
    text, recordedAt: time(day), occurredAt: time(day), ...extra };
}

// Each pair has exactly one positive and one negative. For each half the same
// distractors, word order and record permutation are used. IDs have no time order.
export function cases(seed = DEFAULT_SEED) {
  const shuffle = shuffler(seed);
  const result = [];
  const places = shuffle(['南堤', '旧港', '西站', '东库', '北坡', '海岬', '茶场', '林场']);
  const objects = shuffle(['绳梯', '线轴', '镜片', '铜尺', '木筏', '砂轮', '水壶', '纸伞']);
  const clues = shuffle(['晚潮', '雨季', '落叶', '晨雾', '雪夜', '晚霞', '晴空', '薄冰']);

  for (let index = 0; index < 4; index++) {
    const [place, other] = places.slice(2 * index);
    const [item, spare] = objects.slice(2 * index);
    const [cue, alternate] = clues.slice(2 * index);
    const mention = '在' + place + '看见了' + item + '。';
    const terms = [place, item];
    const split = '在' + other + '看见了' + item + '。';
    function pair(group, words, variant) {
      const cues = shuffle(words);
      const distractors = Array.from({ length: 10 }, (_, i) =>
        row('n' + i, 8 + i, words[i % 2] + '的登记表只剩下边角。', { episode: 'shelf' + (i % 3) }));
      let order;
      for (const positive of [true, false]) {
        const { rows, expected = ['e'], filter = {} } = variant(positive);
        const pool = rows.concat(distractors);
        order ??= shuffle(pool.map((_, i) => i));
        if (order.length !== pool.length) throw new Error('Unbalanced pair.');
        result.push({
          group, pair: group + '-' + (index + 1), positive,
          records: structuredClone(order.map(i => pool[i])),
          query: { scope: SCOPE, mode: 'find', cues: [...cues], limit: 6, ...filter },
          expected: positive ? expected : [],
        });
      }
    }

    // Both terms occur in the episode. Only the positive has matching rows.
    pair('same-record', terms, yes => ({
      rows: [
        row('e', 1, yes ? mention : split),
        row('g', 2, (yes ? other : place) + '的' + spare + '。'),
        row('k', 3, (yes ? item : spare) + '也在' + place + '。'),
      ],
      expected: ['e', 'k'],
    }));

    // Identical long prefix and suffix. The only discriminating clause is in the middle.
    const prefix = '检查清单上每个格子的编号，按顺序排在午后的货单后面。'.repeat(28);
    const suffix = '下一栏留空，等轮班时再一起核对。'.repeat(44);
    pair('middle', [place, '暂缓入库'], yes => ({
      rows: [
        row('e', 1, prefix + place + (yes ? '暂缓入库。' : '已经入库。') + suffix),
        row('f', 2, prefix + other + (yes ? '已经入库。' : '暂缓入库。') + suffix),
      ],
    }));

    // The cue was supplied with the record. It cannot be borrowed from another row.
    pair('attached-cue', [cue, item], yes => ({
      rows: [
        row('c', 1, '展出了' + spare + '。', { cues: [yes ? alternate : cue] }),
        row('e', 2, '展出了' + item + '。', { cues: [yes ? cue : alternate] }),
      ],
    }));

    // The answer contains only one term. Neither adjacency nor a shared episode
    // identifies which question was answered.
    pair('explicit-reply', terms, yes => ({
      rows: [
        row('p', 1, '那天从' + place + '借了什么？', { speaker: 'other' }),
        row('q', 2, '那天从' + other + '借了什么？', { speaker: 'other' }),
        row('e', 3, '借了' + item + '。', { replyTo: yes ? 'p' : 'q' }),
      ],
      filter: { speaker: 'self' },
    }));

    pair('speaker', terms, yes => ({
      rows: [
        row('e', 1, mention, { speaker: yes ? 'other' : 'self' }),
        row('j', 2, split, { speaker: yes ? 'self' : 'other' }),
      ],
      filter: { speaker: 'other' },
    }));
    pair('kind', terms, yes => ({
      rows: [
        row('e', 1, mention, { kind: yes ? 'event' : 'hearsay' }),
        row('a', 2, mention, { kind: 'plan' }),
        row('b', 3, mention, { kind: 'inference' }),
      ],
      filter: { kind: 'event' },
    }));

    // Occurrence is earlier than recording. Bounds on both clocks are inclusive.
    pair('late-recording', terms, yes => ({
      rows: [row('e', 5, mention, { occurredAt: time(1) })],
      filter: { knownAt: time(yes ? 5 : 4), from: time(1), to: time(2) },
    }));
    pair('unknown-occurrence', terms, yes => ({
      rows: [
        row('e', 4, mention, { occurredAt: yes ? time(2) : null }),
        row('u', 2, mention, { occurredAt: null }),
        row('v', 3, mention),
      ],
      filter: { from: time(2), to: time(2) },
    }));

    // A revision is available as context. It is not another direct lexical hit.
    const versions = [
      row('e', 1, mention, { kind: 'judgment' }),
      row('h', 3, '改为' + other + '的' + spare + '。', { kind: 'judgment', revises: 'e' }),
    ];
    pair('old-wording', terms, yes => ({
      rows: versions, filter: { speaker: yes ? 'self' : 'other', kind: 'judgment' },
    }));
    pair('revision-cutoff', [other, spare], yes => ({
      rows: versions, filter: { knownAt: time(yes ? 3 : 2) }, expected: ['h'],
    }));

    // A currently unreadable source must suppress indirect copies, even as of
    // a prior date. These rows also exercise the policy shared by both readers.
    for (const state of ['hidden', 'withdrawn']) {
      pair('source-' + state, terms, yes => ({
        rows: [
          row('s', 1, '看过一张记事卡。', { state: yes ? 'visible' : state }),
          row('t', 2, '记事卡还有一行脚注。', { kind: 'report', sources: ['s'] }),
          row('e', 3, mention, { kind: 'reflection', sources: ['t'] }),
        ],
        filter: { knownAt: time(4) },
      }));
    }
  }
  return result;
}

// Whole-row comparator, with neither truncation nor extra recall fields.
// Every case has fewer eligible literal matches than the result limit.
function literal(records, query) {
  const { scope, knownAt, from, to, speaker, kind, cues } = query;
  const matches = project(records, { scope, knownAt }).filter(entry => {
    if ((speaker && entry.speaker !== speaker) || (kind && entry.kind !== kind)) return false;
    if (from || to) {
      const instant = Date.parse(entry.occurredAt);
      if (!Number.isFinite(instant) || (from && instant < Date.parse(from)) ||
          (to && instant > Date.parse(to))) return false;
    }
    return cues.every(word => entry.text.includes(word));
  });
  return { status: matches.length ? 'ok' : 'none', matches };
}

function classify(reader, task) {
  const { records, query, expected } = task;
  const { status, matches } = reader(structuredClone(records), structuredClone(query));
  if (!['ok', 'none', 'partial'].includes(status) || !Array.isArray(matches)
      || matches.length > query.limit || (status === 'none') !== (matches.length === 0)) {
    throw new Error('Invalid or incomplete response.');
  }
  const ids = matches.map(match => match.id);
  if (ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
    throw new Error('Invalid or duplicate ID.');
  }
  let outcome;
  if (!expected.length) outcome = ids.length ? 'falsePositive' : 'empty';
  else if (!ids.length) outcome = 'miss';
  else outcome = ids.length === expected.length && ids.every(id => expected.includes(id)) ? 'hit' : 'wrong';
  return { outcome, ids, status };
}

function counts() {
  return { hit: 0, miss: 0, wrong: 0, empty: 0, falsePositive: 0, error: 0, partial: 0, pairsPassed: 0 };
}

function score(reader, tasks) {
  const totals = counts(), groups = {}, failures = [], passed = new Set();
  for (const task of tasks) {
    const { group, pair, positive, expected } = task;
    const bucket = groups[group] ??= counts();
    let result;
    try {
      result = classify(reader, task);
    } catch (error) {
      result = { outcome: 'error', code: error?.code ?? 'INVALID_RESPONSE' };
    }
    const { outcome, status } = result;
    for (const set of [bucket, totals]) {
      set[outcome]++;
      if (status === 'partial') set.partial++;
    }
    if (outcome === 'hit' || outcome === 'empty') {
      if (passed.has(pair)) {
        bucket.pairsPassed++;
        totals.pairsPassed++;
      }
      passed.add(pair);
    } else {
      failures.push({ group, pair, positive, expected, ...result });
    }
  }
  return { totals, groups, failures };
}

export function assess(seed = DEFAULT_SEED) {
  const tasks = cases(seed);
  return {
    seed,
    sha256: createHash('sha256').update(JSON.stringify(tasks)).digest('hex'),
    design: {
      positives: tasks.filter(task => task.positive).length,
      negatives: tasks.filter(task => !task.positive).length,
      groups: new Set(tasks.map(task => task.group)).size,
      variantsPerPair: 4,
      basis: 'Shared projection, permissions, time, kind and speaker. Literal requires every exact term in the same untruncated text. Recall can use linked questions and supplied cues.',
      scoring: 'Exact set of direct match IDs. A positive gives hit, miss or wrong. A negative gives empty or falsePositive. Reader failures count as error. Partial is also reported separately.',
      limits: 'Paired synthetic variations. Does not score free-form answers, reasoning or real-world rates.',
    },
    literal: score(literal, tasks),
    recall: score(recall, tasks),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = process.argv[2] ?? String(DEFAULT_SEED);
  const seed = Number(arg);
  if (process.argv.length > 3 || !/^\d+$/.test(arg) || seed > 0xffffffff) {
    console.error(JSON.stringify({ ok: false, code: 'SEED', error: 'Invalid seed.',
      hint: 'node assessment.mjs [integer from 0 to 4294967295]' }));
    process.exitCode = 2;
  } else {
    const report = assess(seed);
    console.log(JSON.stringify(report, null, 2));
    if (report.recall.failures.length || report.literal.totals.error) process.exitCode = 1;
  }
}
