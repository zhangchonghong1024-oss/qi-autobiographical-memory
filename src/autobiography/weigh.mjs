// Optional, read-only. An omitted lead is not a deletion. A selected lead
// does not imply that the statement is true or still applies.
import { pending } from './ledger.mjs';
import { statementScope } from './recall.mjs';
import { asking, briefContext, sentences, statementPage } from './statements.mjs';
import { prepare, pick } from './shortlist.mjs';

function visibleTexts(scope, withheld, early) {
  const { rows } = scope;
  const { qualify, otherQuestion } = briefContext(scope, withheld);
  if (rows.length > 32768) throw new RangeError('STATEMENT_LIMIT');
  const info = { considered: 0, long: 0, questions: 0, repeats: 0 };
  const unique = new Map(), excluded = new Set();
  let units = 0;
  for (const r of rows) {
    if (!r.current || pending(r) || withheld?.has(r.id)) continue;
    if ((units += r.text.length) > 2_000_000) throw new RangeError('STATEMENT_LIMIT');
    info.considered++;
    const parts = [];
    for (const { raw } of sentences(r.text)) {
      if (raw.length > 512) { info.long++; continue; }
      if (!/[\p{L}\p{N}]/u.test(raw)) continue;
      if (asking(raw)) { info.questions++; continue; }
      parts.push(raw);
    }
    if (!parts.length) continue;
    const body = parts.join('\n');
    const context = qualify(r, body);
    if (context === 'silent') continue;
    if (context === 'unplaced' || context === 'different') {
      info[context] = (info[context] || 0) + 1;
      excluded.add(r.id);
      continue;
    }
    // Do not infer independent corroboration from a repeated statement.
    // Keep separate speakers, kinds and source frames distinct. No
    // normalization of the original material for this equality test.
    const key = JSON.stringify([r.speaker, r.kind, r.basisFrame, r.replyTo,
      r.quotes, r.revises, r.sources, r.text]);
    const old = unique.get(key);
    const firstAt = old && old.firstAt < r.recordedAt ? old.firstAt : r.recordedAt;
    if (old) {
      info.repeats++;
      old.firstAt = firstAt;
      if (r.recordedAt === old.recordedAt ? r.id > old.id :
        early ? r.recordedAt > old.recordedAt : r.recordedAt < old.recordedAt) continue;
    }
    unique.set(key, { id: r.id, firstAt, kind: r.kind, recordedAt: r.recordedAt, speaker: r.speaker, text: body,
      ...(context === 'question' && { fromQuestion: true }),
      indirect: !!(r.quotes || r.basisFrame && r.basisFrame !== 'recalled'), cues: [] });
  }
  return { texts: [...unique.values()], info, excluded, otherQuestion };
}

// Also exercised by the separate offline study. It has no role in writing.
export function planReading(records, options, withheld) {
  const scope = statementScope(records, options, 'weigh');
  const early = /最早|最初|当初|起初|一开始|第一次|\b(?:originally|initially|earliest|first)\b/iu.test(scope.question);
  const { texts, info, excluded, otherQuestion } = visibleTexts(scope, withheld, early);
  const plan = prepare(scope.question, texts);
  return { scope, plan, info, excluded, otherQuestion };
}

export function readWeigh(records, options, withheld) {
  const { scope, plan, info, excluded, otherQuestion } = planReading(records, options, withheld);
  const { byId, offset, limit } = scope;
  const selected = pick(plan);
  const weighing = { ...info, candidates: plan.total, inspected: plan.pool.length, different: plan.otherLabels + (info.different || 0), crowded: plan.crowded,
    setAside: plan.eligible.length - selected.length, history: plan.history, missingAct: plan.noAct,
    missingSituation: plan.noTopic, answerSupport: 'unassessed' };
  if (scope.withStatements) {
    const order = new Map(selected.map((a, i) => [a.r.id, i]));
    const page = statementPage(scope, withheld, { order, excluded, otherQuestion, checked: plan.checked, checkLine: plan.checkLine });
    return { byId, result: { ...page.result, mode: 'weigh', weighing } };
  }
  const total = selected.length;
  if (offset && offset >= total) throw new RangeError('WEIGH_OFFSET');
  const matches = selected.slice(offset, offset + limit).map(row => ({
    ...byId.get(row.r.id), via: 'weigh', reading: {
      ...(row.r.fromQuestion && { fromQuestion: true }),
      changeWords: row.revisit || row.changed, restrictionWords: row.rule,
      possible: row.hypothesis, olderWords: row.old || row.single,
    },
  }));
  const nextOffset = offset + matches.length < total ? offset + matches.length : null;
  return { byId, result: { mode: 'weigh', status: !total ? 'none' : nextOffset !== null || offset ? 'partial' : 'ok',
    total, offset, nextOffset, matches, weighing } };
}

export function weigh(records, options, retiredIds) {
  const excluded = retiredIds === undefined ? undefined : new Set(Set.prototype.values.call(retiredIds));
  return readWeigh(records, options, excluded).result;
}
