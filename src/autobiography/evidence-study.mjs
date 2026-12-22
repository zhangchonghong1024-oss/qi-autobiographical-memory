// Local retrieval diagnostic on the separately obtained LoCoMo10 JSON.
// No network, no model, no answer generation. Only aggregate counts leave this script.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { recall, project } from './index.mjs';

// Frozen comparison on this dataset only. The input has no hidden rows, time
// filtering, cues or revisions. The original reader used adjacent pairs only.
const order = (a, b) => Number(a.id) - Number(b.id);
function locate(row, word) { return row.text.includes(word); }
function grams(text) {
  const units = [...text.normalize('NFKC').toLowerCase()];
  const out = new Set();
  for (let i = 1; i < units.length; i++) {
    if (/[\p{L}\p{N}]/u.test(units[i - 1]) && /[\p{L}\p{N}]/u.test(units[i]))
      out.add(units[i - 1] + units[i]);
  }
  return out;
}

function suggestions(candidates, cues) {
  const sets = cues.map(grams);
  if (sets.some(s => !s.size)) return [];
  const vocabulary = new Set(sets.flatMap(s => [...s]));
  const freq = new Map(), matches = [];
  for (const r of candidates) {
    const terms = new Set();
    for (const part of [r.text, ...r.cues]) {
      for (const term of grams(part)) if (vocabulary.has(term)) terms.add(term);
    }
    if (!terms.size) continue;
    for (const term of terms) freq.set(term, (freq.get(term) || 0) + 1);
    if (sets.every(set => [...set].some(g => terms.has(g)))) matches.push({ r, terms });
  }
  const weight = g => Math.log(1 + (candidates.length + 1) / (1 + (freq.get(g) || 0)));
  const min = Math.min(2, vocabulary.size);
  return matches.flatMap(({ r, terms }) => {
    const full = cues.every(c => locate(r, c));
    if (!full && (terms.size < min || terms.size < vocabulary.size * 0.25)) return [];
    const overlap = [...terms].reduce((n, g) => n + weight(g), 0);
    return [{ r, via: 'suggestion', terms: [...terms].sort(), rank: Number(full), overlap }];
  }).sort((a, b) => b.rank - a.rank || b.overlap - a.overlap || order(a.r, b.r));
}

const [file, split, method = 'current'] = process.argv.slice(2);
const methods = ['control', 'current', 'revisit', 'order', 'actors', 'combined'];
if (process.argv.length > 5 || !file || !methods.includes(method) || !['development', 'evaluation'].includes(split)) {
  throw Error('Usage: node evidence-study.mjs <path to locomo10.json> development|evaluation [control|current|revisit|order|actors|combined]');
}
const raw = readFileSync(file);
const sha256 = createHash('sha256').update(raw).digest('hex');
if (sha256 !== '79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4')
  throw Error('Different input. Check dataset version before comparing.');
const conversations = JSON.parse(raw);
const report = { sha256, split, method, sessions: [], byCategory: {}, skipped: {}, total: {} };
const inc = (o, key) => { o[key] = (o[key] || 0) + 1; };
const selected = split === 'development' ? conversations.slice(0, 2) : conversations.slice(2);
for (const { conversation, qa } of selected) {
  const counts = {};
  report.sessions.push(counts);
  // No answer, evidence label, question category or caption enters retrieval.
  // In the order condition, synthetic seconds encode array order only.
  const ordered = method === 'order' || method === 'combined';
  const named = method === 'actors' || method === 'combined';
  const actors = { self: conversation.speaker_a, other: conversation.speaker_b };
  const scope = 'dialogue';
  const originals = [], rows = [];
  for (const [episode, turns] of Object.entries(conversation)) if (/^session_\d+$/.test(episode)) {
    for (const turn of turns) {
      const side = turn.speaker === actors.self ? 'self' : turn.speaker === actors.other ? 'other' : 'unknown';
      const i = rows.length;
      originals.push(turn);
      rows.push({ text: turn.text, scope, speaker: named ? side : 'unknown', kind: 'speech',
        id: String(i).padStart(5, '0'),
        recordedAt: ordered ? new Date(Date.UTC(2000, 0, 1, 1, 0, i)).toISOString() : '2000-01-01T00:00:00Z',
        ...(ordered && { episode }) });
    }
  }
  function favor(cue) {
    if (!named) return;
    const words = ' ' + cue.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
    const sides = Object.entries(actors).filter(([, name]) => name.trim() &&
      words.includes(' ' + name.normalize('NFKC').toLowerCase() + ' '));
    if (sides.length === 1) return sides[0][0];
  }
  const valid = new Set(originals.map(m => m.dia_id));
  if (valid.size !== originals.length) throw Error('Duplicate dialogue ids.');
  for (const q of qa) {
    if (q.category === 5) { inc(report.skipped, 'adversarial'); continue; }
    if (!q.evidence?.length || q.evidence.some(id => !valid.has(id))) {
      inc(report.skipped, 'unresolvedEvidence');
      continue;
    }
    const clean = q.question.trim().replace(/\s+/g, ' ');
    const cue = [...clean].slice(0, 96).join('').trimEnd();
    const matches = method === 'control' ? suggestions(project(rows, { scope }), [cue]).slice(0, 8).map(hit => hit.r) :
      recall(rows, { scope, mode: method === 'current' ? 'explore' : 'revisit',
        cues: [cue], favor: favor(cue), limit: 8 }).matches;
    const ids = matches.map(m => originals[Number(m.id)].dia_id);
    const labels = [...new Set(q.evidence)];
    const top = labels.filter(id => ids.includes(id)).length;
    const groups = [counts, report.total, report.byCategory[q.category] ??= {}];
    for (const group of groups) {
      inc(group, 'queries');
      if (clean !== cue) inc(group, 'shortened');
      if (!ids.length) inc(group, 'empty');
      if (labels.includes(ids[0])) inc(group, 'top1');
      if (top) inc(group, 'any8');
      if (top === labels.length) inc(group, 'all8');
      if (labels.length > 8) inc(group, 'over8');
    }
  }
}
console.log(JSON.stringify(report, null, 2));
