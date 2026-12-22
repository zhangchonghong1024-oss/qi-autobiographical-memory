// Offline study only. Never imported by the host or by index.mjs.
// Input is a deliberately prepared exercise, not a trace of someone's
// choices. Repeated retrieval, silence, clicks and model output aren't labels.
import { planReading } from './weigh.mjs';
import { mass, common, parallel } from './shortlist.mjs';

const present = /现在|当前|目前|最新|现行|如今|后来|当下|最近|最终|至今|这次|以后|今后|往后|\b(?:now|today|current(?:ly)?|newest|latest|later|by (?:now|then))\b/iu;
const keep = /还能|还可以|能不能|可不可以|仍然|依然|继续|照[旧原]|默认|还算|还[是会]|还用|有效|原[来先]|以前|之前|哪[版套]|不再|\b(?:still|anymore|continue|old|previous|keep|just|only|assume|same|again|hold|standing|default)\b/iu;
const negative = /不|没|从未|无[需法]|未[能定]|别|勿|否认|\b(?:not|no|never|cannot|without|nothing|don['’]t|can['’]t)\b/iu;

function observations(question, pool) {
  for (const row of pool) row.size = mass(row.body);
  const now = present.test(question), carry = keep.test(question);
  for (const a of pool) {
    let shared = 0, other = 0, hasEarlier = false, correctionClue = false;
    for (const b of pool) {
      if (!parallel(a, b)) continue;
      const similarity = Math.min(1, 2 * mass(common(a.body, b.body)) / Math.max(1, Math.sqrt(a.size * b.size)));
      shared = Math.max(shared, similarity);
      if (!common(a.span, b.span).length) continue;
      other = Math.max(other, b.ratio);
      correctionClue ||= b.changed;
      hasEarlier ||= b.old || b.single;
    }
    a.values = [1, 1 / (1 + a.i), a.ratio, a.newer, a.changed, negative.test(a.text), a.rule, a.old,
      a.guess, a.single, now, carry, shared, other, correctionClue, hasEarlier, now || carry ? shared : 0]
      .map(v => Math.round(Number(v) * 1e5) / 1e5);
  }
}

function pick(plan, weights, threshold) {
  if (plan.noAct) return [];
  return plan.eligible.filter(a => {
    if (plan.history) return true;
    if (a.defer) return false;
    if (a.protect || !weights) return true;
    const score = a.values.reduce((s, v, i) => s + weights[i] * v, 0);
    return score < threshold;
  });
}

const dimensions = 17;
function check(value) {
  if (!value) throw new TypeError('READING_STUDY_INPUT');
}

// An exercise has one anonymous speaker and an unordered set of available
// snippets. Run this *before* attaching labels. The result contains no text.
// Its numerical observations can still reveal information. Keep them local.
export function observeReading(question, snippets) {
  check(Array.isArray(snippets) && snippets.length > 0 && snippets.length <= 512);
  const rows = Array.from(snippets, (text, i) => {
    check(typeof text === 'string' && text.length <= 32768);
    return { id: 'r' + String(i).padStart(8, '0'), scope: 'exercise', text,
      speaker: 'other', kind: 'speech', recordedAt: '2000-01-01T00:00:00Z' };
  });
  const { plan } = planReading(rows, { scope: 'exercise', cues: [question] });
  observations(question.normalize('NFKC'), plan.pool);
  return { count: rows.length, history: plan.history, noAct: plan.noAct,
    pool: plan.pool.map(a => ({ index: Number(a.r.id.slice(1)), values: a.values })),
    eligible: plan.eligible.map(a => ({ index: Number(a.r.id.slice(1)), values: a.values,
      protect: Boolean(a.protect), defer: Boolean(a.defer) })) };
}

function unique(indices, count) {
  check(Array.isArray(indices) && indices.length <= count && new Set(indices).size === indices.length);
  for (const i of indices) check(Number.isSafeInteger(i) && i >= 0 && i < count);
}
function exercise(row) {
  const { view, wanted, forbid, missing = 0, group } = row;
  check(typeof group === 'string' && group.trim() && group.length <= 256);
  check(view && Number.isSafeInteger(view.count) && view.count >= 1 && view.count <= 512);
  check(Number.isSafeInteger(missing) && missing >= 0);
  unique(wanted, view.count);
  unique(forbid, view.count);
  check(!wanted.some(i => forbid.includes(i)));
  check(typeof view.history === 'boolean' && typeof view.noAct === 'boolean');
  check(Array.isArray(view.pool) && view.pool.length <= 8);
  check(Array.isArray(view.eligible) && view.eligible.length <= 3);
  unique(view.pool.map(x => x.index), view.count);
  unique(view.eligible.map(x => x.index), view.count);
  for (const { values } of view.pool) {
    check(Array.isArray(values) && values.length === dimensions && values[0] === 1);
    for (const x of values) check(Number.isFinite(x) && x >= 0 && x <= 1);
  }
  for (const x of view.eligible) {
    const source = view.pool.find(a => a.index === x.index);
    check(source && Array.isArray(x.values) && x.values.length === dimensions && source.values.every((v, i) => x.values[i] === v));
    check(typeof x.protect === 'boolean' && typeof x.defer === 'boolean');
  }
}

// Ridge logistic regression fitted by Newton steps. Only the two kinds
// explicitly marked in the key vote. Unmarked rows are neither successes
// nor mistakes. Inaccessible targets are scored, but not used for fitting.
export function fitReading(training, penalty = 2) {
  check(Array.isArray(training) && training.length > 0 && training.length <= 50000);
  check([1, 2, 4].includes(penalty));
  const points = [];
  let avoid = 0;
  for (const row of training) {
    exercise(row);
    if (row.missing) continue;
    for (const { index, values } of row.view.pool) {
      const y = Number(row.forbid.includes(index));
      if (!y && !row.wanted.includes(index)) continue;
      points.push({ values, y });
      avoid += y;
    }
  }
  check(avoid > 0 && avoid < points.length);
  const n = dimensions, w = new Float64Array(n);
  for (let step = 0; step < 28; step++) {
    const h = Array.from({ length: n }, () => new Float64Array(n));
    const g = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const lambda = i ? penalty : 0.01;
      h[i][i] = lambda;
      g[i] = -lambda * w[i];
    }
    for (const { values: v, y } of points) {
      let z = 0;
      for (let i = 0; i < n; i++) z += w[i] * v[i];
      const p = 1 / (1 + Math.exp(-z));
      for (let i = 0; i < n; i++) {
        g[i] += v[i] * (y - p);
        const curvature = v[i] * p * (1 - p);
        for (let j = 0; j <= i; j++) h[i][j] += curvature * v[j];
      }
    }
    solve(h, g);
    for (let i = 0; i < n; i++) w[i] += g[i];
    if (Math.hypot(...g) < 1e-7) return Array.from(w, x => Number(x.toFixed(3)));
  }
  throw new RangeError('READING_STUDY_CONVERGENCE');
}

// Cholesky solve of a positive definite system, lower triangle only.
function solve(h, g) {
  for (let i = 0; i < g.length; i++) {
    const row = h[i];
    for (let j = 0; j < i; j++) {
      for (let k = 0; k < j; k++) row[j] -= row[k] * h[j][k];
      row[j] /= h[j][j];
      g[i] -= row[j] * g[j];
      row[i] -= row[j] * row[j];
    }
    check(row[i] > 0);
    row[i] = Math.sqrt(row[i]);
    g[i] /= row[i];
  }
  for (let i = g.length - 1; i >= 0; i--) {
    for (let j = i + 1; j < g.length; j++) g[i] -= g[j] * h[j][i];
    g[i] /= h[i][i];
  }
}

// Independent groups are declared by the study author. A disjoint tag is
// necessary but cannot establish independence of two retellings. The caller
// must group them by source and keep the final challenge out of tuning.
export function studyReading(training, validation, { penalty = 2, threshold = -0.25 } = {}) {
  check(Array.isArray(validation) && validation.length > 0 && validation.length <= 50000);
  check(Number.isFinite(threshold) && threshold >= -4 && threshold <= 4);
  const weights = fitReading(training, penalty);
  const seen = new Set(training.map(r => r.group));
  const scores = new Set();
  const totals = () => ({ complete: 0, covered: 0, forbidden: 0, empty: 0, returned: 0 });
  const fixed = totals(), proposal = totals();
  let improved = 0, regressed = 0;
  for (const row of validation) {
    exercise(row);
    if (seen.has(row.group)) throw new RangeError('READING_STUDY_OVERLAP');
    scores.add(row.group);
    const run = (policy, out) => {
      const indices = pick(row.view, policy, threshold).map(x => x.index);
      const all = !row.missing && row.wanted.every(i => indices.includes(i));
      const bad = row.forbid.some(i => indices.includes(i));
      out.complete += Number(all && !bad);
      out.covered += Number(all);
      out.forbidden += Number(bad);
      out.empty += Number(!indices.length);
      out.returned += indices.length;
      return all && !bad;
    };
    const prior = run(null, fixed), next = run(weights, proposal);
    if (next && !prior) improved++;
    if (prior && !next) regressed++;
  }
  return { weights, penalty, threshold, trainGroups: seen.size, validationGroups: scores.size,
    questions: validation.length, fixed, proposal, improved, regressed };
}
