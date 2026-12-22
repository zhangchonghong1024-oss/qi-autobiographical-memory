// Independent slow check. Enumerate every window, then try each internal
// deletion in the longer string. Compare with the public, ranked API only.
import { strict as assert } from 'node:assert';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const { recall } = await import(pathToFileURL(resolve(process.argv[2])).href);
const scope = 'local', stamp = '2032-01-01T00:00:00.000Z';
let seed = 319061;
function sample(n) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; }
const letters = [...'门别南桥再雨还东圃白🌧𠮷𠮷'];
const pick = () => letters[sample(letters.length)];
const tally = { calls: 0, rows: 0, exact: 0, paired: 0, multiple: 0, shifted: 0,
  both: 0, unique: 0, ambiguousWindow: 0, ambiguousPosition: 0, add: 0, remove: 0, replace: 0 };
function inspect(cue, text, word, start) {
  const part = [...word], chars = [...text], exact = [], changed = [];
  const ranges = (xs, pos) => xs.slice(0, pos).join('').length;
  const position = k => ranges(chars, k);
  const n = part.length;
  for (let i = 0; i + n <= chars.length; i++) if (chars.slice(i, i + n).join('') === word) exact.push(i);
  for (let size of [n - 1, n, n + 1]) for (let i = 0; i + size <= chars.length; i++) {
    if (exact.some(x => x < i + size && i < x + n)) continue;
    const b = chars.slice(i, i + size);
    const choices = [];
    for (let j = 1; j < Math.max(size, n) - 1; j++) {
      const u = part.slice(), v = b.slice();
      if (n >= size) u.splice(j, 1);
      if (n <= size) v.splice(j, 1);
      if (u.join('') === v.join('')) choices.push(j);
    }
    if (choices.length) changed.push({ i, size, choices });
  }
  const answer = {};
  if (exact.length) {
    tally.exact++;
    if (exact.length > 1) tally.multiple++;
    const i = exact[0];
    const paired = chars[i - 1] === '“' && chars[i + n] === '”';
    if (paired) tally.paired++;
    answer.exact = { start: position(i), end: position(i + n), count: exact.length,
      whole: chars.length === n, paired };
  }
  if (!changed.length) return answer;
  tally.shifted++;
  if (exact.length) tally.both++;
  const near = answer.near = { count: changed.length };
  if (changed.length > 1) { tally.ambiguousWindow++; return answer; }
  const { i, size, choices } = changed[0];
  near.start = position(i);
  near.end = position(i + size);
  if (choices.length > 1) { tally.ambiguousPosition++; return answer; }
  const j = choices[0];
  near.cue = { start: start + ranges(part, j), end: start + ranges(part, j + Number(n >= size)) };
  near.body = { start: position(i + j), end: position(i + j + Number(n <= size)) };
  tally.unique++;
  tally[n > size ? 'remove' : n < size ? 'add' : 'replace']++;
  assert.equal(text.slice(near.start, near.body.start) + cue.slice(near.cue.start, near.cue.end) +
    text.slice(near.body.end, near.end), word);
  return answer;
}
function check(word, versions) {
  const pre = '  🌂路灯下的红砖\t\t『', cue = pre + word + '』？';
  const rows = versions.map((t, i) => ({ id: 'n' + i, scope, kind: 'speech', text: '路灯下的红砖。' + t,
    speaker: i % 2 ? 'self' : 'other', recordedAt: stamp }));
  const r = recall(rows, { scope, mode: 'retell', cues: [cue], limit: 100 });
  assert.equal(r.matches.length, rows.length);
  const [{ start, end, comparisons }] = r.wording;
  assert.equal(start, pre.length);
  assert.equal(cue.slice(start, end), word);
  assert.equal(comparisons.length, r.matches.length);
  for (const [i, hit] of r.matches.entries()) {
    const expected = inspect(cue, hit.text, word, start);
    assert.deepEqual(comparisons[i], expected, JSON.stringify([word, hit.text, expected, comparisons[i]]));
    tally.rows++;
  }
  tally.calls++;
}
for (let a = 0; a < 64; a++) {
  const binary = (n, i) => n.toString(2).padStart(i, '0').replaceAll('0', '南').replaceAll('1', '𠮷');
  const word = binary(a, 6);
  const bodies = [];
  for (const n of [5, 6, 7]) for (let b = 0; b < 2 ** n; b++) bodies.push(binary(b, n));
  for (let i = 0; i < bodies.length; i += 80) check(word, bodies.slice(i, i + 80));
}
for (let k = 0; k < 128; k++) {
  const s = ['南', '桥', '冬', ...Array.from({ length: 2 + sample(12) }, pick), '不', '问', '雨'];
  if (!(k % 13)) s.fill('门');
  const word = s.join(''), variants = [];
  for (let i = 0; i < 32; i++) {
    const t = s.slice();
    t.splice(sample(s.length), Number(i % 3 !== 1), ...(i % 3 !== 2 ? [pick()] : []));
    const version = t.join('');
    variants.push('“' + word + '”，' + version, version, version + '，' + version);
  }
  check(word, variants);
}

// Separate exercise: when the top rows do not contain a phrase, a hint
// must be redeemable through the normal same-entry reader, under unchanged
// scope and dates. The fixtures below also supply the expected answer.
const routes = { cases: 0, valid: 0, offPage: 0, shown: 0, skipped: 0, pointers: 0, redeemed: 0 };
const at = n => new Date(Date.UTC(2032, 3, 1, 0, 0, n)).toISOString();
for (let trial = 0; trial < 64; trial++) {
  const w = '垂柳' + pick() + '信箱';
  const topic = '记得山顶有座白色的砖塔，旁边开满了金黄的野菊。';
  const speaker = trial % 2 ? 'self' : 'other';
  const other = speaker === 'self' ? 'other' : 'self';
  const marker = ['','五月三日','要多少钱','几点开门'][trial % 4];
  const extra = ['', '5月3日', '十一元', '上午十点'][trial % 4];
  const keep = w + extra;
  const request = { scope, mode: 'retell', knownAt: at(99), speaker, currentOnly: true,
    clock: trial % 2 ? 'recorded' : 'occurred', from: at(10), to: at(75), limit: trial % 3 + 1,
    cues: [topic + marker + '「' + w + '」'] };
  const row = (id, text, t, more = {}) => ({ id, scope, speaker, kind: 'speech', text,
    recordedAt: at(t), occurredAt: at(t), ...more });
  const controls = Array.from({ length: 6 }, (_, i) => row('c' + i, topic + extra, i + 30));
  for (let j = 0; j < 30; j++) controls.push(row('spare' + j, '晴天收拾书包。', j + 12));
  for (const scenario of ['valid', 'valid2', 'obvious', 'hidden', 'withdrawn', 'other', 'before', 'after',
    'future', 'replaced', 'missingParent', 'split', 'otherField', 'otherTest']) {
    const row1 = row('original', keep, 20);
    if (scenario === 'valid') row1.text = '那一天的记录另收在蓝册子。'.repeat(30) + keep;
    const data = [...controls, row1];
    let yes = ['valid', 'valid2', 'obvious'].includes(scenario);
    switch (scenario) {
      case 'valid2': data.push(row('repeat', keep, 17)); break;
      case 'obvious': row1.text = topic + keep; break;
      case 'hidden': case 'withdrawn': row1.state = scenario; break;
      case 'other': row1.speaker = other; break;
      case 'before': row1.occurredAt = at(2); if (request.clock === 'recorded') row1.recordedAt = at(2); break;
      case 'after': row1.recordedAt = row1.occurredAt = at(80); break;
      case 'future': row1.recordedAt = at(122); break;
      case 'replaced': data.push(row('v2', '改口', 67, { revises: row1.id })); break;
      case 'missingParent': row1.replyTo = 'notSeen'; break;
      case 'split': row1.text = w.slice(0, 2); data.push(row('part', w.slice(2) + extra, 21)); break;
      case 'otherField': row1.cues = [keep]; row1.text = topic; break;
      case 'otherTest': row1.text = marker ? w : topic; data.push(row('info', extra || topic, 22)); break;
    }
    for (let j = data.length - 1; j > 0; j--) {
      const k = sample(j+1); [data[j], data[k]] = [data[k], data[j]];
    }
    const back = recall(data, { ...request, checks: [w], sameEntry: true });
    assert.equal(back.total > 0, yes, JSON.stringify([trial, scenario, marker, extra]));
    const r = recall(data, request);
    const shown = r.matches.some(v => v.text.includes(w));
    const pointed = !!r.wording?.[0].elsewhere;
    assert.equal(pointed, yes && !shown);
    routes.cases++;
    if (yes) {
      routes.valid++;
      if (shown) routes.shown++; else routes.offPage++;
    } else routes.skipped++;
    if (pointed) {
      routes.pointers++;
      if (back.matches[0].text.includes(w)) routes.redeemed++;
    }
  }
}
assert.ok(routes.pointers && routes.redeemed === routes.pointers, JSON.stringify(routes));
console.log(JSON.stringify({ ...tally, routes }));
