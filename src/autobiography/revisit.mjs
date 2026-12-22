// A way back into a conversation. No matches here create new evidence links.
// The caller has projected visibility at the requested time AND applied filters.
// Only the vocabulary of this question survives the pass over the records.
const framing = new Set(('a an the am is are be been did doing does do done had has have how it its she he him her his hers we i me you they them there ' +
  'in on for to at was were what when where which who whom whose why can could would will may might from about that this and by of with as into if so during').split(' '));
const characters = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Hangul}]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Hangul}])[\p{L}\p{M}])+|[\p{N}]+/gu;
const continuous = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Hangul}]/u;

// A relative pointer or a grammatical particle can help rank a close match,
// but does not suffice on its own to retrieve a conversation.
const weakChar = /^[的了呢呀吗吧么在何时谁那这你他她它们我有什么是个啊怎为到也都和于会与又过几些很得着次想还就最上一下后前天]$/u;
const weakPair = /^(?:当时|时候|后来|之前|之后|现在|哪天|上次|下次|当初|怎么|什么|就是|事情|那个|这次|一直|记得|一起|已经|可以|没有|还有|知道|最后|开始|那次|有人|还是|当年)$/u;
export function substantive(token) {
  // Possessives can agree in wording. They neither identify the writer
  // nor justify a result in the absence of a content clue.
  if (/^w(?:our|my|your|their)$/.test(token)) return false;
  if (token[0] === 'w' || token[0] === 'd') return true;
  const content = token.slice(1);
  return !(token[0] === 'c' && weakPair.test(content)) && [...content].some(ch => !weakChar.test(ch));
}

// A month and day mentioned in the words is a lexical cue. It does not set
// occurredAt or imply a year. Do not guess a locale for e.g. 03/04.
const monthDay = /(?<![0-9〇零一二三四五六七八九十])([0-9]{1,2}|[一二三四五六七八九]|十[一二]?)月([0-9]{1,2}|[一二三四五六七八九]|[二三]?十[一二三四五六七八九]?)[日号]/gu;
function number(s) {
  if (/^\d+$/.test(s)) return Number(s);
  const digit = c => '零一二三四五六七八九'.indexOf(c);
  if (!s.includes('十')) return digit(s);
  const [tens, rest] = s.split('十');
  return (tens ? digit(tens) : 1) * 10 + (rest ? digit(rest) : 0);
}
function dates(text, add) {
  for (const [phrase, m, d] of text.matchAll(monthDay)) {
    const month = number(m), day = number(d);
    if (month >= 1 && month <= 12 && day >= 1 && day <= [0,31,29,31,30,31,30,31,31,30,31,30,31][month])
      add('d' + month + '/' + day, phrase);
  }
}

// The statement reader uses the same spelling normalization as the
// month/day checks on a whole entry. These are not event timestamps.
export function writtenDays(text) {
  const values = new Set();
  dates(text.normalize('NFKC'), t => values.add(t));
  return values;
}

// A rough English spelling key (e.g. 'rowing' and 'row'), never a quotation.
function key(word) {
  if (word.length < 4 || !/^[a-z]+$/.test(word)) return word;
  let w = word;
  if (/ies$/.test(w) && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (/(?:ch|x|ss|sh|z)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  const v = w.replace(/(?:ing|ed|ly)$/, '');
  if (v !== w && v.length >= 3) w = v.replace(/([^aeiou])\1$/, '$1');
  return w.length >= 4 && /[^aeiou]e$/.test(w) ? w.slice(0, -1) : w;
}

export function scan(text, add, calendar = false, alphabet) {
  let size = 0;
  let normalized = text.normalize('NFKC').toLowerCase();
  if (calendar) {
    dates(normalized, add);
    // Do not count the spelling of a date a second time. E.g. 号 vs 日
    // should not change which appointment comes first.
    normalized = normalized.replace(monthDay, ' ');
  }
  for (const [segment] of normalized.matchAll(characters)) {
    if (continuous.test(segment)) {
      if (alphabet) { size += alphabet(segment); continue; }
      let last = '';
      for (const ch of segment) {
        add('u' + ch, ch, size);
        if (last) add('c' + last + ch, last + ch, size);
        last = ch;
        size++;
      }
    } else if (!framing.has(segment) && (segment.length >= 2 || /^\p{N}$/u.test(segment))) {
      add('w' + key(segment), segment, size);
      size++;
    }
  }
  return size;
}

const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function chronology(a, b) {
  return cmp(a.r.recordedAt, b.r.recordedAt) || cmp(a.r.id, b.r.id);
}

// Keep the order, not a copy of every overlapping window. Equal
// timestamps form barriers. A direct reply has precedence over proximity.
function sameFrame(a, b) {
  // Two uncertain trees can conceal opposite declarations. Only a common
  // specific frame (or two wholly unannotated legacy rows) can lend weight.
  const frame = a.r.basisFrame;
  return frame === b.r.basisFrame && frame !== 'unknown' && frame !== 'mixed';
}
function neighborhoods(groups, items, needReplies) {
  if (needReplies) {
    const byId = new Map();
    for (const item of items) byId.set(item.r.id, item);
    for (const item of items) {
      if (item.r.kind !== 'speech' || !item.r.replyTo) continue;
      const prior = byId.get(item.r.replyTo);
      if (!prior || !sameFrame(item, prior)) continue;
      item.parent = prior;
      if (item.raw) (prior.replies ??= []).push(item);
    }
    // Fix summation order even when the caller reorders input files.
    for (const item of items) if (item.replies?.length > 1) item.replies.sort(chronology);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort(chronology);
    for (let i = 0; i < group.length; i++) {
      const item = group[i], t = item.r.recordedAt;
      if (group[i - 1]?.r.recordedAt === t || group[i + 1]?.r.recordedAt === t) continue;
      item.index = i;
      item.at = Date.parse(t);
    }
  }
}

// Host preselection and rank equivalence use this same window.
export const neighborWindowMs = 300_000;
function around(item, groups, material, visit) {
  if (item.index !== undefined) {
    const group = groups.get(item.r.episode);
    for (const step of [-1, 1]) {
      for (let distance = 1; distance <= 2; distance++) {
        const ref = group[item.index + step * distance];
        if (ref?.index === undefined || Math.abs(ref.at - item.at) > neighborWindowMs) break;
        if (!sameFrame(item, ref)) break;
        if (ref === item.parent || ref.parent === item) continue;
        const match = material(ref);
        if (!match) continue;
        const weight = (step < 0 ? 1 : 0.75) * (distance === 1 ? 1 : 0.55);
        visit(ref, match, step < 0 ? 'before' : 'after', weight, distance);
      }
    }
  }
  if (item.parent) {
    const match = material(item.parent);
    if (match) visit(item.parent, match, 'replyTo', 1);
  }
  if (item.replies) for (const reply of item.replies) {
    const match = material(reply);
    if (match) visit(reply, match, 'repliedBy', 0.75);
  }
}

// Only explain a line which has no term of its own. A matching neighbor is
// not a reply and need not have won a term's maximum weight. Describe the
// eligible view used for this question, never other speakers filtered out.
function proximityOf(item, groups, near, neighbors) {
  if (!near.length) return;
  const speaker = item.r.speaker;
  const known = speaker === 'self' || speaker === 'other';
  let earlier = 0, same = 0, opposite = 0;
  for (const ref of near) {
    if (ref.index < item.index) earlier++;
    const side = ref.r.speaker;
    if (!known || (side !== 'self' && side !== 'other')) continue;
    if (side === speaker) same++;
    else opposite++;
  }
  // An earlier hit is one or two places back. Its retained neighborhood
  // includes both preceding places even in a compact host scan. With no
  // such hit, don't inspect a potentially incomplete window.
  let earlierQuestions = null;
  if (known && earlier) {
    earlierQuestions = 0;
    const group = groups.get(item.r.episode);
    for (let d = 1; d <= 2; d++) {
      const ref = group[item.index - d];
      if (ref?.index === undefined || item.at - ref.at > neighborWindowMs || !sameFrame(item, ref)) break;
      if (ref.r.speaker === (speaker === 'self' ? 'other' : 'self') && /[?？]/u.test(ref.r.text)) earlierQuestions++;
    }
  }
  return { earlier, later: near.length - earlier, same, opposite, earlierQuestions,
    otherReference: !!item.r.replyTo && !neighbors.some(n => n.relation === 'replyTo') };
}

// Presence checks look at bodies only, before pagination. No words from
// cues, adjacent rows or a different version can complete a check. These
// are shapes in the writing, not answers, dates of events or amounts owed.
const asksClock = /几点|几点钟|几时|what time|at what hour/iu;
const asksCost = /多少钱|价格|价钱|费用|花了多少|多贵|\b(?:cost|price|how much (?:money|did))\b/iu;
const clockShape = /(?:^|[^\d])(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)|(?:\d{1,2}|[零一二两三四五六七八九十]{1,3})[点时]|(?:\d{1,2})\s?[ap]\.?m\b/iu;
const costShape = /[$€¥£]\s*\d|(?:\d|[零一二两三四五六七八九十百千万])\s?(?:元|块|角钱|分钱|美金|美元|英镑|欧元|人民币|dollars?\b|euros?\b|yuan\b)/iu;

function inspect(cue, checks) {
  const markers = [];
  for (const text of checks || []) markers.push({ kind: 'literal', text });
  const normalized = cue.normalize('NFKC');
  const calendar = new Set();
  dates(normalized, t => calendar.add(t));
  for (const token of calendar) {
    const [month, day] = token.slice(1).split('/').map(Number);
    markers.push({ kind: 'monthDay', month, day });
  }
  if (asksClock.test(normalized)) markers.push({ kind: 'clock' });
  if (asksCost.test(normalized)) markers.push({ kind: 'cost' });
  if (!markers.length) return null;
  for (const marker of markers) marker.count = 0;
  const summary = { markers, together: 0, currentTogether: 0 };
  const extra = markers.some(m => m.kind !== 'literal');
  return { summary, calendar: calendar.size > 0, observe(r, count = true) {
    const hits = [];
    const value = extra && r.text.normalize('NFKC');
    let mentions;
    if (calendar.size) {
      mentions = new Set();
      dates(value, t => mentions.add(t));
    }
    for (const [i, marker] of markers.entries()) {
      let found;
      switch (marker.kind) {
        case 'literal': found = r.text.includes(marker.text); break;
        case 'monthDay': found = mentions.has('d' + marker.month + '/' + marker.day); break;
        case 'clock': found = clockShape.test(value); break;
        case 'cost': found = costShape.test(value); break;
      }
      if (!found) continue;
      hits.push(i);
      if (count) marker.count++;
    }
    if (count && hits.length === markers.length) {
      summary.together++;
      if (r.current) summary.currentTogether++;
    }
    return hits;
  } };
}

// A separate body-only lookup must use exactly the same tests as the
// per-question counts. Never build a result from two sides of a reply.
export function entryChecks(cue, checks) {
  const look = inspect(cue, checks);
  const markers = look.summary.markers.map(({ count, ...test }) => test);
  return {
    markers,
    matches(row) {
      if (!checks.every(word => row.text.includes(word))) return false;
      return markers.length === checks.length || look.observe(row, false).length === markers.length;
    },
  };
}

// Credit a compact passage once. A long letter can contain a precise match,
// while the same words may also occur hundreds of words apart in a digest.
// The window counts indexed words or script characters, never UTF-16 units.
// Only the latest position of each query term is needed. No text is sliced.
const question = text => /[?？]\s*$/u.test(text) && !/[。！!]|\.\s/u.test(text);
const width = 36;
function passage(item, terms, query, calendar) {
  let total = 0;
  for (const t of terms.keys()) total += query.get(t).weight;
  if (terms.size === 1 || (item.size <= width && !item.r.cues.length)) return total;
  const latest = new Map();
  let best = 0, live = 0;
  const collect = (token, _, at) => {
    if (!terms.has(token)) return;
    const w = query.get(token).weight;
    if (!latest.delete(token)) live += w;
    latest.set(token, at);
    for (const [old, pos] of latest) {
      if (at - pos < width) break;
      latest.delete(old);
      live -= query.get(old).weight;
    }
    best = Math.max(best, live);
  };
  scan(item.r.text, collect, calendar);
  // A title, a reason and a condition are separate from one another
  // and from the body, however short their combined wording.
  for (const cue of item.r.cues) {
    latest.clear();
    live = 0;
    scan(cue, collect, calendar);
  }
  return Math.min(total, best);
}

// Budgets count terms, not bytes or documents. They only choose a
// representation. Frequencies, term order and the candidate pool stay fixed.
const firstPassTerms = 131_072;
const activeTerms = 65_536;

// A batch of questions sees one authorized projection. Scan each eligible
// record once per tokenization (with or without date matching). Save only
// numeric query-term ids, capped counts, lengths and membership for this
// call. Filtering, document frequency and neighborhood rules remain separate.
function sharedScan(rows, tasks, calendar, cap) {
  const words = [], vocabulary = new Map();
  for (const task of tasks) scan(task.cues[0], token => {
    if (!vocabulary.has(token)) {
      vocabulary.set(token, words.length);
      words.push(token);
    }
  }, true);
  if (!words.length || words.length > 16384) return null;
  const last = new Uint32Array(words.length);
  const size = new Uint32Array(rows.length);
  const start = new Uint32Array(rows.length + 1);
  const membership = new Uint8Array(rows.length);
  const pages = [];
  let count = 0, begin = 0, full = false;
  // 14 bits of vocabulary, 2 bits for a frequency of 1, 2 or 3.
  function add(token) {
    const id = vocabulary.get(token);
    if (id === undefined || full) return;
    if (last[id] > begin) {
      const pos = last[id] - 1, chunk = pages[pos >>> 12];
      if ((chunk[pos & 4095] & 3) < 3) chunk[pos & 4095]++;
      return;
    }
    if (count >= cap) { full = true; return; }
    if (!(count & 4095)) pages.push(new Uint16Array(4096));
    pages[count >>> 12][count & 4095] = (id << 2) | 1;
    last[id] = ++count;
  }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    for (let j = 0; j < tasks.length; j++) if (tasks[j].eligible(r)) membership[i] |= 1 << j;
    if (membership[i]) {
      begin = count;
      let length = scan(r.text, add, calendar);
      for (const cue of r.cues) length += scan(cue, add, calendar);
      if (full || length > 0xffffffff) return null;
      size[i] = length;
    }
    start[i + 1] = count;
  }
  function load(i, receive) {
    for (let k = start[i]; k < start[i + 1]; k++) {
      const value = pages[k >>> 12][k & 4095];
      receive(words[value >>> 2], undefined, undefined, value & 3);
    }
    return size[i];
  }
  return tasks.map((t, j) => [t, { load, large: count > firstPassTerms, includes: i => (membership[i] & (1 << j)) !== 0 }]);
}

// Internal to the adapter, never a source of evidence. For a speech-only
// body record (1) its length, (2) whether it could possibly score or
// satisfy a presence check and (3) which query tokens it contains. Keep
// distinct tokens once per row; repeated words do not increase df.
// No aggregate includes an unverified or discarded row.
export function speechScanner(parts, features) {
  const explore = parts[0].mode === 'explore';
  const groups = [new Map(), new Map()], checks = [], terms = [];
  let plain = 0, calendar = 0, required = 0;
  function add(group, token, bit) {
    let t = group.get(token);
    if (!t) {
      t = { index: terms.length, token, bits: 0, last: 0, core: !explore && substantive(token) };
      terms.push(t);
      group.set(token, t);
    }
    t.bits |= bit;
  }
  if (explore) {
    required = (1 << parts[0].cues.length) - 1;
    parts[0].cues.forEach((cue, i) => features(cue, token => add(groups[0], token, 1 << i)));
  } else parts.forEach((part, i) => {
    if (part.mode !== 'revisit') return;
    const look = inspect(part.cues[0], part.checks);
    const bit = 1 << i, group = groups[look?.calendar ? 1 : 0];
    if (look?.calendar) calendar |= bit;
    else plain |= bit;
    if (look) checks.push({ bit, look });
    scan(part.cues[0], token => add(group, token, bit), true);
  });

  // Like sharedScan, bound temporary postings independent of archive
  // length. Once full, keep possibly needed originals instead of guessing.
  const seen = [], pages = [];
  let count = 0, index = 0, first, strong;
  function accept(t) {
    if (!t) return;
    if (t.last === index) { t.tf++; return; }
    t.tf = 1;
    t.last = index;
    seen.push(t);
    if (explore) first |= t.bits;
    else if (t.core) {
      // A word, date, or substantive bigram, or at least two distinct
      // substantive characters. Later df weighting can only remove terms.
      if (t.token[0] === 'u') {
        strong |= first & t.bits;
        first |= t.bits;
      } else strong |= t.bits;
    }
  }
  // Look up continuous-script characters directly. Keep adjacency
  // within a single segment. Exploration uses adjacent pairs only;
  // in revisit mode every wanted pair has both component unigrams.
  function alphabet(group) {
    const chars = new Map();
    for (const [token, term] of group) {
      if (!explore && token[0] === 'u') chars.set(token.codePointAt(1), term);
      if (explore ? token[0] !== ':' : token[0] === 'c') {
        const [a, b] = explore ? token : token.slice(1);
        const start = a.codePointAt(0);
        if (!chars.has(start)) chars.set(start, explore ? {} : group.get('u' + a));
        (chars.get(start).next ??= new Map()).set(b.codePointAt(0), term);
      }
    }
    return text => {
      let last, length = 0;
      for (let i = 0; i < text.length; i++, length++) {
        const point = text.codePointAt(i);
        if (point > 65535) i++;
        const current = chars.get(point);
        if (!explore && current) accept(current);
        if (last?.next) accept(last.next.get(point));
        last = current;
      }
      return explore ? length - 1 : length;
    };
  }
  const ordinaryChars = alphabet(groups[0]), datedChars = alphabet(groups[1]);
  const needWords = explore && terms.some(t => t.token[0] === ':');
  const match = token => accept(groups[0].get(token));
  const day = token => accept(groups[1].get(token));
  // A sufficient scoring signature for repeated short speech. Equal
  // signatures have identical local contributions for EVERY authorized
  // population. Require a definite result regardless of df, and keep
  // term insertion order for the exact floating-point accumulation order.
  const shapes = new Map();
  let shaped = 0;
  const single = parts.length === 1 && !checks.length;
  function signature(row, item) {
    if (!single || item.size > 65535 || seen.length > 32 || terms.length > 65536) return;
    if (explore) {
      if (!parts[0].cues.every(word => row.text.includes(word))) return;
    } else if (item.size > width || !seen.some(t => t.core && t.token[0] !== 'u')) return;
    const flags = explore ? 0 : (row.isSelf ? 1 : 0) + (question(row.text) ? 2 : 0);
    let key = String.fromCharCode(item.size, flags);
    for (const t of seen) {
      if (t.tf > 65535) return;
      key += String.fromCharCode(t.index, explore ? t.tf : Math.min(3, t.tf));
    }
    let shape = shapes.get(key);
    if (!shape && shapes.size < 8192) {
      shape = { id: shapes.size + 1, tokens: seen.map(t => t.token) };
      shapes.set(key, shape);
    }
    if (shape) { item.shape = shape; shaped++; }
  }

  function measure(row, item) {
    index++;
    seen.length = 0;
    first = strong = 0;
    const eligible = item.mask;
    if (explore) {
      item.size = features(row.text, match, ordinaryChars, needWords);
      if (first === required) strong = 1;
    } else {
      item.size = (eligible & plain) ? scan(row.text, match, false, ordinaryChars) : 0;
      item.daySize = (eligible & calendar) ? scan(row.text, day, true, datedChars) : 0;
      for (const { bit, look } of checks) {
        if ((eligible & bit) && !(strong & bit) && look.observe(row, false).length) strong |= bit;
      }
    }
    item.hits = strong & eligible;
    if (item.hits) signature(row, item);
    if (item.selected || item.hits || !seen.length) return;
    if (count + seen.length > 8_388_608 || terms.length > 65536) { item.selected = true; return; }
    item.begin = count;
    for (const t of seen) {
      if (!(count & 4095)) pages.push(new Uint16Array(4096));
      pages[count >>> 12][count & 4095] = t.index;
      count++;
    }
    item.end = count;
  }
  function summarize(rows) {
    const totals = parts.map(() => ({ size: 0, count: 0, df: new Map() }));
    for (const node of rows) if (!node.selected && node.mask) {
      if (node.hits && !node.shape) throw new Error('Missing search material');
      for (let i = 0; i < parts.length; i++) {
        const bit = 1 << i;
        if (!(node.mask & bit)) continue;
        const stats = totals[i];
        stats.count++;
        stats.size += (calendar & bit) ? node.daySize : node.size;
        if (node.shape) {
          for (const token of node.shape.tokens) stats.df.set(token, (stats.df.get(token) || 0) + 1);
          continue;
        }
        if (node.begin === undefined) continue;
        for (let k = node.begin; k < node.end; k++) {
          const t = terms[pages[k >>> 12][k & 4095]];
          if (explore || (t.bits & bit)) stats.df.set(t.token, (stats.df.get(t.token) || 0) + 1);
        }
      }
    }
    return totals;
  }
  return { measure, summarize, canRepeat: take => shaped > take };
}

export function prepareQuestions(rows, parts) {
  const results = new Map();
  if (!parts || rows.length > 1_000_000) return results;
  const groups = [[], []];
  for (const part of parts) if (part.mode === 'revisit') {
    const day = inspect(part.cues[0], part.opts.checks)?.calendar;
    groups[day ? 1 : 0].push(part);
  }
  // At most 16 MiB for postings across representations. Falling back to
  // individual scans is safe even when a single record exhausted the limit.
  const cap = groups.every(g => g.length > 0) ? 4_194_304 : 8_388_608;
  for (const [i, group] of groups.entries()) {
    if (!group.length) continue;
    if (group.length === 1 && rows.length <= 8192 &&
        (group[0].opts.mode !== 'retell' || group[0].cues[0].length * rows.length < activeTerms)) continue;
    const table = sharedScan(rows, group, !!i, cap);
    if (table) for (const [task, entry] of table) results.set(task, entry);
  }
  return results;
}

// Alternate reading for a question that may need more than one conversation.
// The ordinary matches, their direct evidence and their first two positions
// are fixed. A window affects the order only. It never supplies a quote.
export const acrossPool = 128;
// The single-stream host can supply ordered tie times for witnesses
// outside its compact read. Other callers already have the full timeline.
function lastTie(ties, stamp) {
  let lo = 0, hi = ties.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (ties[m] <= stamp) lo = m + 1;
    else hi = m;
  }
  return ties[lo - 1];
}

function acrossOrder(leads, groups, ties) {
  const pool = leads.slice(0, acrossPool);
  const label = (status, windows = 0, moved = 0) => ({ status, examined: pool.length, windows, moved });
  if (pool.length < 3) return label('unchanged');
  const chosen = new Map(pool.map((item, index) => [item, { item, index }]));
  const windows = [];
  for (const group of groups.values()) {
    let last = null, section = null;
    for (const item of group) {
      const r = item.r;
      // Witnesses outside the pool can still block an ordering inference.
      if ((group.length > 1 && item.index === undefined) ||
          r.basisFrame === 'unknown' || r.basisFrame === 'mixed') {
        last = null;
        section = null;
        continue;
      }
      if (last && !sameFrame(item, last)) section = null;
      last = item;
      const row = chosen.get(item);
      if (!row || (r.speaker !== 'self' && r.speaker !== 'other')) continue;
      const stamp = Date.parse(r.recordedAt);
      if (ties) {
        const tie = lastTie(ties, stamp);
        if (tie === stamp) { section = null; continue; }
        if (section && tie > section.at) section = null;
      }
      if (!section || stamp - section.at > 1_800_000) {
        section = { rows: [], at: stamp };
        windows.push(section);
      }
      section.at = stamp;
      row.section = section;
      section.rows.push(row);
    }
  }
  if (windows.length < 2) return label('unchanged', windows.length);
  const eligible = [...chosen.values()].filter(x => x.section);
  // No clipping a long quotation. If the additional pass is too large
  // preserve the original search verbatim and disclose the fallback.
  if (eligible.reduce((n, x) => n + x.item.r.text.length, 0) > 524288)
    return label('budget', windows.length);
  let budget = 65536;
  for (const section of windows) {
    const rows = section.rows;
    const df = new Map(), people = new Map();
    for (const row of rows) {
      const { r } = row.item;
      row.keys = new Set();
      scan(r.text, token => {
        if (budget < 0 || token[0] === 'u' || !substantive(token) || row.keys.has(token)) return;
        budget--;
        row.keys.add(token);
        df.set(token, (df.get(token) || 0) + 1);
      }, true);
      if (budget < 0) return label('budget', windows.length);
      if (!people.has(r.speaker)) people.set(r.speaker, { total: 0, count: 0 });
      row.voice = people.get(r.speaker);
    }
    for (const row of rows) {
      let shared = 0;
      for (const word of row.keys) if (df.get(word) > 1) shared++;
      // Count a shared detail once however many times it was echoed.
      // This bounded quantity is relative to this speaker in this window.
      row.details = Math.min(20, (2 * row.keys.size + 3 * shared) / 5);
      row.voice.total += row.details;
      row.voice.count++;
    }
    const top = rows.map(row => row.item.score).sort((a, b) => b - a).slice(0, 4);
    const local = (top[0] + top.reduce((x, v, i) => x + v / (i + 1), 0)) / 2;
    for (const row of rows) {
      const ratio = (5 + row.details) / (5 + row.voice.total / row.voice.count);
      row.value = (0.75 * row.item.score + 0.25 * local) * ratio;
    }
  }
  // A second voice in the same window may still be vital, so a quota
  // reduces repetition pressure without excluding the next item.
  const alternate = eligible.slice().sort((a, b) => b.value - a.value);
  const seen = new Map();
  for (const row of alternate) {
    const n = seen.get(row.section) || 0;
    row.value /= 1 + n / 4;
    seen.set(row.section, n + 1);
  }
  alternate.sort((a, b) => b.value - a.value);
  for (let j = 0; j < Math.min(64, alternate.length); j++) alternate[j].bonus = 0.5 / (j + 1);
  const flexible = eligible.filter(row => row.index >= 2);
  for (const row of flexible) {
    row.fused = (row.index < 64 ? 1 / (row.index + 1) : 0) + (row.bonus || 0);
  }
  const top = flexible.filter(row => row.fused > 0).sort((a, b) => b.fused - a.fused).slice(0, 30);
  const picked = new Set(top);
  const order = top.concat(flexible.filter(row => !picked.has(row)));
  let moved = 0;
  for (let j = 0; j < flexible.length; j++) {
    const slot = flexible[j].index;
    const next = order[j];
    if (next.index === slot) continue;
    moved++;
    next.item.usualRank = next.index + 1;
    leads[slot] = next.item;
  }
  return label(moved ? 'reordered' : 'unchanged', windows.length, moved);
}

export function revisit(candidates, cue, favor, checks, offset, limit, shared, omitted, across = false) {
  const look = inspect(cue, checks);
  const query = new Map();
  scan(cue, (token, spelling) => query.set(token, { token, spelling, df: omitted?.df.get(token) || 0 }), true);
  const calendar = look?.calendar === true;
  if (!look && !query.size) return { ranked: [], total: 0,
    ...(across && { across: acrossOrder([], new Map()) }) };

  const docs = [], groups = new Map();
  // Row count alone cannot bound memory: a retelling may match thousands
  // of distinct terms in each short-list item. Keep a limited first pass.
  // If it fills, keep the true document frequencies and matched-row flags,
  // then replay the same rows on demand. Never drop or truncate a term.
  let deferred = candidates.length > 8192 || shared?.large === true;
  let kept = 0;
  const load = (i, add) => {
    if (shared) return shared.load(i, add);
    const r = candidates[i];
    let size = scan(r.text, add, calendar);
    for (const word of r.cues) size += scan(word, add, calendar);
    return size;
  };
  let total = 0, needReplies = false;
  for (let i = 0; i < candidates.length; i++) {
    if (shared && !shared.includes(i)) continue;
    const r = candidates[i];
    let raw;
    const size = load(i, (token, _spelling, _at, count = 1) => {
      const feature = query.get(token);
      if (!feature) return;
      if (feature.last !== i) {
        feature.df++;
        feature.last = i;
        if (!deferred && ++kept > firstPassTerms) {
          deferred = true;
          for (const item of docs) item.raw = !!item.raw;
        }
      }
      if (deferred) raw = true;
      else {
        raw ??= new Map();
        raw.set(feature.token, Math.min(3, (raw.get(feature.token) || 0) + count));
      }
    });
    total += size;
    // "I did X. What do you think?" can be the original account of X.
    // Apply the question hint only in the absence of a preceding sentence.
    const asks = question(r.text);
    const item = { r, size, raw, asks, pos: i, index: undefined, at: 0, score: 0, ready: undefined, direct: false };
    if (look) look.observe(r);
    if (r.replyTo) needReplies = true;
    docs.push(item);
    if (r.kind === 'speech' && r.episode) {
      if (!groups.has(r.episode)) groups.set(r.episode, []);
      groups.get(r.episode).push(item);
    }
  }

  const n = docs.length + (omitted?.count || 0);
  const mean = Math.max(1, (total + (omitted?.size || 0)) / n);
  for (const [token, feature] of query) {
    const idf = Math.log((n + 1) / (feature.df + 0.5));
    feature.weight = token[0] === 'd' ? 4 * Math.max(1, idf) :
      token[0] !== 'u' ? idf : feature.df > Math.max(1, n / 8) ? 0 : 0.75 * idf;
    feature.core = substantive(token);
    if (!feature.core && token[0] !== 'w') feature.weight *= 0.25;
  }
  function weightTerms(item, terms) {
    const penalty = 1.2 * (0.5 + 0.5 * item.size / mean);
    let strong = false, pieces = 0, dates;
    for (const [token, tf] of terms) {
      const { weight, core } = query.get(token);
      if (!weight) { terms.delete(token); continue; }
      if (token[0] === 'd') (dates ??= []).push(token);
      if (core && token[0] !== 'u') strong = true;
      if (core) pieces++;
      // A floor keeps presence in a long record meaningful. A named day
      // always counts exactly once and does not enter the passage window.
      const tfWeight = 0.35 + 0.65 * 2.2 * tf / (tf + penalty);
      terms.set(token, token[0] === 'd' ? weight : weight * tfWeight);
    }
    if (!strong && pieces < 2) return null;
    if (!dates) {
      let local = 0;
      for (const v of terms.values()) local += v;
      // Blend evidence of a passage with evidence of the entire record.
      const fold = 0.35 + 0.65 * passage(item, terms, query, calendar) / local;
      for (const [token, value] of terms) terms.set(token, value * fold);
    }
    return { terms, dates };
  }

  // A bounded ring, local to this question. Lookup order, evictions, and
  // physical file order have no effect on the score or on authorization.
  const ring = [];
  const slots = Math.max(4, Math.min(1024, Math.floor(activeTerms / Math.max(1, query.size))));
  let cursor = 0;
  function material(item) {
    if (!item.raw) return null;
    if (item.ready !== undefined) return item.ready;
    let terms = item.raw;
    if (deferred) {
      terms = new Map();
      load(item.pos, (token, _spelling, _at, count = 1) => {
        const feature = query.get(token);
        if (feature?.weight)
          terms.set(feature.token, Math.min(3, (terms.get(feature.token) || 0) + count));
      });
    }
    const match = weightTerms(item, terms);
    if (!match) item.raw = undefined;
    else if (deferred) {
      if (ring[cursor]) ring[cursor].ready = undefined;
      ring[cursor] = item;
      cursor = (cursor + 1) % slots;
    }
    item.ready = match;
    return match;
  }

  neighborhoods(groups, docs, needReplies);
  const leads = [];
  const combined = new Map();
  for (const item of docs) {
    const { r } = item;
    const body = material(item);
    const terms = body?.terms;
    item.direct = !!terms;
    combined.clear();
    let local = 0;
    if (terms) for (const [t, value] of terms) {
      local += value;
      combined.set(t, value);
    }
    around(item, groups, material, (ref, match, relation, weight, distance) => {
      const before = relation === 'before' || relation === 'replyTo';
      const close = distance === undefined || distance === 1;
      // A follow-up to a question deserves a look. Long records otherwise
      // borrow slightly less from their surroundings. Neither creates a link.
      if (before && close && ref.asks && !item.asks) weight *= 1.25;
      else if (item.size > 48) weight *= (48 / item.size) ** 0.15;
      // Two essays may cover many topics between them. Preserve a short
      // response to a long message, and keep explicit replies independent.
      if (distance && item.size > width * 2 && ref.size > width * 2)
        weight *= (width * 2) / Math.min(ref.size, item.size);
      // Downweight proximity across unmatched or different day mentions
      // in either direction. A day named nearby is not local to this line.
      const crossesDay = body?.dates?.some(d => !match.terms.has(d)) || match.dates?.some(d => !terms?.has(d));
      const proximity = crossesDay ? weight * 0.25 : weight;
      for (const [t, value] of match.terms) {
        let nearby = value * proximity;
        // Retain the earlier mention if someone echoes it immediately.
        if (!before && close && !item.asks && !crossesDay && terms?.has(t))
          nearby = Math.max(nearby, terms.get(t) * 1.2);
        combined.set(t, Math.max(combined.get(t) || 0, nearby));
      }
    });
    if (!combined.size) continue;
    // Count each term at most once across the local context. A direct match
    // also has its own weight. Repetition nearby is not corroboration.
    let score = 0.5 * local;
    for (const value of combined.values()) score += value;
    if (favor && favor === r.speaker) score *= 2;
    if (item.asks) score *= 0.75;
    // Rounding is for a deterministic tie-break, never a confidence scale.
    item.score = Math.round(score * 1e8);
    leads.push(item);
  }
  leads.sort((a, b) => b.score - a.score || Number(b.direct) - Number(a.direct) ||
    cmp(b.r.recordedAt, a.r.recordedAt) || cmp(a.r.id, b.r.id));
  const alternate = across && acrossOrder(leads, groups, omitted?.ties);
  const ranked = leads.slice(offset, offset + limit).map((item, index) => {
    const { r } = item, neighbors = [], near = [];
    const terms = material(item)?.terms;
    around(item, groups, material, (ref, _match, relation, weight, distance) => {
      neighbors.push({ id: ref.r.id, relation, ...(distance && { distance }) });
      if (!terms && distance) near.push(ref);
    });
    const proximity = proximityOf(item, groups, near, neighbors);
    return { r, ...(proximity && { proximity }), ...(across && { usualRank: item.usualRank ?? offset + index + 1 }), ...(look && { observed: look.observe(r, false) }), via: terms ? 'clue' : 'nearby',
      terms: terms ? [...terms.keys()].map(t => query.get(t).spelling).sort() : [],
      neighbors: neighbors.sort((a, b) => cmp(a.id, b.id)) };
  });
  return { ranked, inspection: look?.summary, total: leads.length, ...(across && { across: alternate }) };
}
