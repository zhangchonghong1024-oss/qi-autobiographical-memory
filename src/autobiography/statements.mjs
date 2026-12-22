// This stricter reading is opt-in. It locates things a person can check.
// A statement may be false, a quotation, a guess, or about another event.
// In particular a mention of "promised" is no test of whether someone did.
import { pending } from './ledger.mjs';
import { sentences, termOffset } from './sentences.mjs';
export { sentences };
import { statementScope } from './recall.mjs';
import { revisit, writtenDays } from './revisit.mjs';

const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const order = (a, b) => a.rank - b.rank || b.score - a.score || cmp(b.r.recordedAt, a.r.recordedAt) || cmp(a.r.id, b.r.id);
const norm = text => text.normalize('NFKC').toLowerCase();
const soft = new Set(('a an the am is are be been did doing does do done had has have how it its she he him her his hers we i me my you your they them their there ' +
  'in on for to at was were what when where which who whom whose why can could would will may might from about that this and by of with as into if so during ' +
  '当时 时候 后来 之前 之后 现在 哪天 上次 下次 当初 怎么 什么 就是 事情 那个 这次 一直 记得 一起 已经 可以 没有 还有 知道 最后 开始 那次 有人 还是 当年 以前 哪些 情况 自己 多少 如何 如果 因为 是否 我们 需要 一共 那些 说过 这个 对于').split(' '));
const light = /^[的了呢呀吗吧么在何时谁那这你他她它们我有什么是个啊怎为到也都和于会与又过几些很得着次想还就最上一下后前天哪而被要对中把将从能或该有请]+$/u;
const chunks = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]+|[\p{Script=Latin}\p{N}\p{Script=Cyrillic}\p{Script=Greek}]+(?:[._:/-][\p{Script=Latin}\p{N}\p{Script=Cyrillic}\p{Script=Greek}]+)*/gu;
const script = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

// Two adjacent CJK letters share a position with the following pair.
// Latin words and whole identifiers have two positions. Only the question
// needs positions. Document lengths do not contribute any "votes".
function scan(value, take) {
  let p = 0;
  for (const [word] of value.matchAll(chunks)) {
    if (script.test(word)) {
      let prev = '';
      for (const ch of word) {
        if (prev) {
          const pair = prev + ch;
          if (!light.test(pair) && !soft.has(pair)) take(pair, p - 1, false);
        }
        prev = ch;
        p++;
      }
    } else {
      if (!soft.has(word)) take(word, p, /[\p{N}]/u.test(word));
      p += 2;
    }
    p++;
  }
}

export const asking = s => /[?？]|(?:吗|么|呢|几时|几点|哪位|哪里|多少|为何|何时|什么|哪天|怎么|谁|是否|能不能|可不可以|有没有|是不是)[\s。！!]*$/u.test(s) ||
  /^(?:谁(?:会|能|要|来|去|在|是|帮|把|的|让|拿|答应|同意|负责)|哪(?:一|位|个|天|里|儿)|什么(?:时候|时间|是)|怎么(?:办|会|才|能|样)|是否|能不能|有没有|请问|请告诉我|想问一下|我想问|谁能告诉|how (?:do|did|can|much|many)|(?:what|who|when|where|why) (?:is|was|are|were|did|does|do)\b)/iu.test(s.trim());
const uncertainty = /不清楚|不记得|记不清|不知道|忘了|说不准|没说过|未提及|未说明|无法确定|不确定|不晓得|不太记得|\b(?:unknown|uncertain|not sure|don['’]t know|can['’]t remember)\b/iu;
const negative = /不|没|否|勿|别|从未|禁止|严禁|并非|拒绝|无须|未曾|\b(?:not|never|no|without|cannot)\b|n['’]t\b/iu;
const revision = /改成|更改|改为|改口|改主意|改到|变成|换成|换到|变更|更新|不再|废止|纠正|更正|作废|取消|取代|说错|弄错|现行|如今|从此|最新|现在|后来|目前|调整|改动|迁至|迁移|切换|替代|升级|重定|收紧|\b(?:changed|replaced|instead|correction|updated|currently|now|cancelled|canceled)\b/iu;
const restriction = /不得|不可|不准|不应|不让|不允许|不能|不要|别再|避免|禁止|严禁|拒绝|限制|禁用|\b(?:must not|never|not allowed|disallow\w*|forbid\w*|prohibit\w*)\b/iu;
const indirect = /听说|据说|转述|他说|她说|你说|问我|告诉我|如果|假如|假设|梦见|想象|也许|可能|或许|大概|[“”「」『』"]|\b(?:heard|told|said|if|maybe|probably|imagine|suppose)\b/iu;

function signals(r) {
  const flags = [];
  if (negative.test(r.text)) flags.push('negative');
  if (revision.test(r.text) || r.revises) flags.push('revision');
  if (uncertainty.test(r.text)) flags.push('uncertain');
  if (indirect.test(r.text)) flags.push('indirect');
  if (r.replyTo || r.quotes) flags.push('reference');
  if (r.basisFrame && r.basisFrame !== 'recalled') flags.push('frame');
  return flags;
}
function forms(q) {
  const tests = [];
  if (/几点|几时|\b(?:what time|at what hour)\b/iu.test(q))
    tests.push(['clock', /(?:^|\D)(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)|(?:\d{1,2}|[零一二两三四五六七八九十]{1,3})[点时]|(?:\d{1,2})\s?[ap]\.?m\b/iu]);
  if (/多少钱|(?:价格|价钱|费用|花了|要价|票价|售价|定价|总价|总共|付了|买成).{0,3}多少|多贵|\b(?:how much (?:money|did it cost)|what (?:price|did .{1,32} cost))\b/iu.test(q))
    tests.push(['amount', /[$€¥£]\s?\d|(?:\d|[零一二两三四五六七八九十百千万])\s?(?:元|块|角钱|分钱|美金|美元|英镑|欧元|人民币|dollars?\b|euros?\b|yuan\b)|免费|免票|没花钱|不用钱|分文未|不要钱|不收费|\bfree of charge\b/iu]);
  return tests;
}

// Explicit checks are literal and local. A full code in the question
// cannot be satisfied by a prefix of a different version in the body.
const codeWord = /[\p{N}._:/-]/u;
const includesTerm = (raw, term) => termOffset(raw, term) >= 0;

function topic(question, checks) {
  const days = writtenDays(question);
  const spelled = raw => {
    if (!checks.every(term => includesTerm(raw, term))) return false;
    if (!days.size) return true;
    const present = writtenDays(raw);
    for (const day of days) if (!present.has(day)) return false;
    return true;
  };
  const parts = new Map(), all = new Set(), codes = new Set(), names = new Set();
  scan(norm(question), (word, at, numeric) => {
    if (parts.has(word)) return;
    parts.set(word, at);
    all.add(at);
    all.add(at + 1);
    if (numeric && (/[^\p{N}]/u.test(word) || word.length >= 3)) codes.add(word);
    if (word.length >= 4 && !script.test(word) && (codeWord.test(word) || word.length >= 10)) names.add(word);
  });
  const required = forms(norm(question));
  const tests = required.map(([name]) => name);
  const shape = value => required.every(([, pattern]) => pattern.test(value));
  function read(value) {
    const found = new Set();
    scan(value, word => { if (parts.has(word)) found.add(word); });
    return found;
  }
  function assess(found) {
    for (const word of codes) if (!found.has(word)) return 0;
    const places = new Set();
    let named = false;
    for (const word of found) {
      const at = parts.get(word);
      places.add(at);
      places.add(at + 1);
      if (names.has(word)) named = true;
    }
    const count = places.size;
    // Breadth of the matching wording. Never interpret it as a probability.
    if (!checks.length && !named && !(count >= 5 || count >= 4 && tests.length || count >= 3 && count * 2 >= all.size ||
        count && count === all.size)) return 0;
    return 1 + count + found.size;
  }
  return { tests, shape, read, assess, codes, spelled, days };
}

function inspector(lens, strict, checkLine) {
  const seen = new Map();
  let units = 0;
  function inspect(r) {
    const old = seen.get(r.id);
    if (old) return old;
    if (seen.size >= 32768 || (units += r.text.length) > 2_000_000) throw new RangeError('STATEMENT_LIMIT');
    const x = { statement: null, ask: null, questionCount: 0, reply: null, form: false, long: false, nearby: null };
    seen.set(r.id, x);
    const parts = [], union = new Set();
    for (const { raw, start, end } of sentences(r.text)) {
      if (!/[\p{L}\p{N}]/u.test(raw)) continue;
      // Never use the prefix of a long unit as if it were a full sentence.
      if (raw.length > 512) { x.long = true; continue; }
      const asks = asking(raw);
      const value = norm(raw), window = { start, end };
      const form = !asks && lens.shape(value);
      if (form && !x.reply) x.reply = window;
      if (asks) x.questionCount++;
      if (!lens.spelled(raw)) continue;
      const found = lens.read(value);
      const score = lens.assess(found);
      if (!asks && !strict) {
        parts.push(raw);
        for (const word of found) union.add(word);
        if (found.size && (!x.nearby || found.size > x.nearby.score)) x.nearby = { window, score: found.size };
      }
      if (!score) continue;
      if (asks) {
        if (!x.ask || x.ask.score < score) x.ask = { window, score };
      } else {
        const together = form && (!lens.tests.length || !/[,，]/u.test(raw) ||
          raw.split(/[,，]/u).some(part => lens.spelled(part) && lens.shape(norm(part)) && lens.assess(lens.read(norm(part)))));
        if (!together) x.form = true;
        else {
          if (!x.statement || x.statement.score < score) x.statement = { window, score };
          if (checkLine?.(value) && (!x.witness || x.witness.score < score)) x.witness = { window, score };
        }
      }
    }
    if (!strict) {
      x.text = parts.join('\n');
      if ([...lens.codes].some(word => !union.has(word))) x.nearby = null;
      if (!x.statement && x.nearby && lens.assess(union)) x.statement = { ...x.nearby, scattered: true };
    }
    return x;
  }
  return { inspect, seen };
}

// A reply can be just "No". Use the same limited parent test in both
// readings. A quote list, a time neighbour or a second hop cannot qualify.
function matchReply(scope, held, inspect, r, x) {
  if (r.kind !== 'speech' || !r.replyTo || !x.reply) return;
  const parent = scope.byId.get(r.replyTo);
  if (parent?.current && !held(parent) && scope.acceptsQuestion(parent) &&
      r.speaker !== parent.speaker && ['self', 'other'].includes(r.speaker) &&
      ['self', 'other'].includes(parent.speaker) && parent.recordedAt < r.recordedAt) {
    const before = inspect(parent);
    if (before.ask && before.questionCount === 1 && !before.long)
      return { r, score: before.ask.score, window: x.reply, parent, before: before.ask.window };
  }
}

// Compare one visible question with the request, never with the rest of
// the archive. A parallel phrase can be off by one letter even when almost
// every pair matches. This only narrows weigh. It cannot establish identity.
const opener = /^(?:(?:请问|还记得|想问一下|关于|那个|这个|当时|之前|现在|那次|那场|那天|当初|想知道|记得|听说)|(?:the|is|are|were|was|has|have|will|did|does|would|can|that|this|what|about|on|for|at|in|please)\s+)+/u;
function letters(value) {
  const text = norm(value).trim().replace(opener, '').replace(/[的这那]/gu, '');
  return text.match(/[\p{Script=Han}]|[\p{Script=Latin}\p{N}]+(?:[._:/-][\p{Script=Latin}\p{N}]+)*/gu) || [];
}
function contains(words, phrase) {
  return words.some((word, i) => word === phrase[0] && phrase.every((v, j) => words[i + j] === v));
}
function contrast(query, source) {
  let at = 0;
  while (at < query.length && query[at] === source[at]) at++;
  // A different way to ask who did something is not a different name.
  const role = word => /^(?:你|我|他|她|谁|we|you|who|i|they)$/u.test(word);
  if (!at && role(query[0]) && role(source[0])) return;
  if (query.some(word => /^(?:和|与|及|跟|或|and|or|versus)$/u.test(word))) return;
  if (!query.length || !source.length || contains(query, source) || contains(source, query)) return;
  // Short substitutions beside a shared phrase. Keep both if one
  // expression contains the other or the query names both alternatives.
  for (let i = at + 1; i <= at + 6 && i < query.length; i++) {
    for (let j = at + 1; j <= at + 6 && j < source.length; j++) {
      if (source[j] !== query[i]) continue;
      let span = 1;
      while (i + span < query.length && query[i + span] === source[j + span]) span++;
      const tail = query.slice(i, i + span).join('');
      if (tail.length < (at >= 4 ? 1 : at >= 2 ? 2 : 3) || light.test(tail) || soft.has(tail)) continue;
      const a = query.slice(at, i), b = source.slice(at, j);
      if (contains(a, b) || contains(b, a) || source[j] === query[at] || query[i] === source[at]) return;
      if ([a, b].some(v => /^(?:[你我他她谁它们]+|we|you|who|i|they)$/u.test(v.join('')))) return;
      const name = (a, end) => {
        if (end !== at + 1 || !script.test(a[at])) return a.slice(at, end);
        return at && script.test(a[at - 1]) ? a.slice(at - 1, end) : a.slice(at, end + 1);
      };
      const wanted = name(query, i), other = name(source, j);
      if (contains(query, other) || contains(source, wanted)) return;
      for (const t of [wanted.join(''), other.join('')])
        if (light.test(t) || soft.has(t) || negative.test(t) || revision.test(t)) return;
      return wanted;
    }
  }
}

// A few generic words do not locate their own topic. Guard short fragments
// and explicitly referenced speech before identical text can be grouped.
// A question can retain a lead, never contribute words to its own answer.
export function briefContext(scope, withheld) {
  const held = r => !!pending(r) || !!withheld?.has(r.id);
  const lens = topic(scope.question, []);
  const { inspect } = inspector(lens, !!(lens.tests.length || lens.days.size));
  const query = letters(scope.question), compared = new Map();
  function otherQuestion(parent, window) {
    if (!compared.has(parent.id))
      compared.set(parent.id, contrast(query, letters(parent.text.slice(window.start, window.end))));
    return compared.get(parent.id);
  }
  function qualify(r, body) {
    if (r.kind !== 'speech') return 'free';
    if (!r.replyTo && !r.quotes) {
      const words = new Set();
      scan(norm(body), word => words.add(word));
      if (words.size > 4) return 'free';
    }
    const x = inspect(r);
    const reply = matchReply(scope, held, inspect, r, x);
    const direct = x.statement && !x.statement.scattered;
    if (reply) {
      const { parent, before } = reply;
      const wanted = otherQuestion(parent, before);
      if (wanted && !(direct && contains(letters(r.text.slice(x.statement.window.start, x.statement.window.end)), wanted)))
        return 'different';
    }
    if (direct) {
      if (r.replyTo && !body.includes('\n') && body.length <= 512 && contrast(query, letters(body))) return 'different';
      return 'direct';
    }
    if (reply) return 'question';
    return x.nearby || lens.read(norm(body)).size ? 'unplaced' : 'silent';
  }
  return { qualify, otherQuestion };
}

// A host can withhold e.g. a retired judgment. This restriction can never
// unhide another record or turn the previous version back on.
function choose(scope, withheld, brief) {
  const checkLine = brief?.checkLine;
  const { rows, question, checks, byId } = scope;
  const lens = topic(question, checks);
  if (rows.length > 32768) throw new RangeError('STATEMENT_LIMIT');
  const strict = !!(checks.length || lens.tests.length || lens.days.size);
  const info = { eligible: rows.length, direct: 0, replies: 0, questions: 0,
    previous: 0, successors: 0, held: 0, separate: 0, missingForm: 0, tooLong: 0, uncertain: 0,
    scattered: 0, related: 0, forms: lens.tests, answerSupport: 'unassessed', leads: [] };
  const best = [], possible = [], leads = [], rankable = [];
  const { inspect, seen } = inspector(lens, strict, checkLine);
  const held = r => !!pending(r) || !!withheld?.has(r.id);
  for (const r of rows) {
    const x = inspect(r);
    if (x.long) info.tooLong++;
    if (!r.current || held(r)) {
      if (x.statement || x.ask || x.form) info[r.current ? 'held' : 'previous']++;
      continue;
    }
    if (x.text) rankable.push({ id: r.id, recordedAt: r.recordedAt, speaker: r.speaker, text: x.text, cues: [] });
    let item;
    if (x.statement) {
      item = { r, ...x.statement };
      info[x.statement.scattered ? 'scattered' : 'direct']++;
    } else {
      item = matchReply(scope, held, inspect, r, x);
      if (item) info.replies++;
      else if (x.ask) {
        info.questions++;
        if (r.kind === 'speech' && !(brief && x.questionCount === 1 && !x.long && brief.otherQuestion(r, x.ask.window)))
          leads.push({ r, score: x.ask.score, rank: 0 });
      } else if (x.form) info.missingForm++;
      else if (checks.length && checks.every(t => r.text.includes(t))) info.separate++;
      else if (x.nearby) possible.push({ r, ...x.nearby });
    }
    if (item) {
      item.flags = signals(r);
      if (item.flags.includes('uncertain')) info.uncertain++;
      best.push(item);
    }
  }
  const heads = new Set();
  let previous;
  if (!strict && info.previous) {
    // Match an *earlier* formulation only through a supplied revision link.
    // Edges cannot be inferred from dates or vocabulary. Both ends and all
    // intermediate versions must be available inside this query's scope.
    const visible = new Map();
    previous = visible;
    for (const r of rows) if (!held(r)) {
      visible.set(r.id, r);
    }
    const taken = new Set(best.map(row => row.r.id));
    for (const start of visible.values()) {
      if (!start.current || !start.revises || taken.has(start.id)) continue;
      let old = visible.get(start.revises);
      while (old) {
        const match = seen.get(old.id).statement;
        if (match) {
          heads.add(start.id);
          const flags = signals(start);
          if (flags.includes('uncertain')) info.uncertain++;
          best.push({ r: start, flags, score: match.score, fromVersion: old.id });
          info.successors++;
          break;
        }
        old = old.revises ? visible.get(old.revises) : undefined;
      }
    }
  }
  const answered = new Set(best.map(x => x.parent?.id));
  info.leads = leads.filter(x => !answered.has(x.r.id)).sort(order).slice(0, 2).map(x => x.r.id);
  const ranked = new Map();
  if (best.length && !strict) {
    // Rank only non-question material. No cues, titles, nearby text or
    // hidden versions. Additional fragments stay below all full matches.
    const top = revisit(rankable, question, undefined, undefined, 0, 32).ranked;
    for (const [i, { r }] of top.entries()) ranked.set(r.id, i + 1);
  }
  for (const row of best) row.rank = row.parent || row.fromVersion ? 0 : ranked.get(row.r.id) ?? 33;
  best.sort(order);
  // When explicitly asked about a restriction or change, prefer a
  // matching expression in the shortlist. Never filter out the alternative.
  const current = /\b(?:current|now|latest|updated)\b|现在|最新|目前|如今|现行|当前|最近/u.test(norm(question));
  const rule = restriction.test(question);
  if (current || rule) {
    const focus = best.slice(0, 5).filter(x => {
      const local = x.window ? x.r.text.slice(x.window.start, x.window.end) : x.r.text;
      return rule ? restriction.test(local) : x.r.revises || revision.test(local);
    }).sort((a, b) => b.score - a.score);
    if (focus.length) best.unshift(...best.splice(best.indexOf(focus[0]), 1));
  }
  const other = info.direct || info.scattered
    ? possible.filter(x => !heads.has(x.r.id) && ranked.get(x.r.id) <= 8)
    : [];
  for (const row of other) {
    row.rank = ranked.get(row.r.id);
    row.related = true;
    row.flags = signals(row.r);
  }
  other.sort(order);
  info.related = other.length;
  // Reuse the very same time and visibility projection. The present
  // wording or a nearer version can be a better lexical match and still
  // be missing the relevant condition. Never cross an unavailable link.
  // A single sentence can report two incidents. Mark a span if the
  // wording and the condition were only found across possible clauses.
  // Punctuation and conjunctions are clues, never grounds for exclusion.
  function mark(row, text, reply) {
    const parts = text.split(/[,、]|但是|可是|然而|至于|\b(?:but|and|or|yet|while|whereas|because|although)\b/u);
    if (parts.length < 2) return row;
    const hits = [...lens.read(text)];
    for (const part of parts) {
      if (!checkLine(part, reply)) continue;
      const here = lens.read(part);
      if (hits.every(t => here.has(t))) return row;
    }
    return { ...row, flags: [...row.flags, 'split'] };
  }
  function align(row) {
    if (row.parent) {
      const ask = norm(row.parent.text.slice(row.before.start, row.before.end));
      const answer = norm(row.r.text.slice(row.window.start, row.window.end));
      if (checkLine(ask, answer)) return mark(row, ask, answer);
    } else if (!row.fromVersion) {
      const own = norm(row.r.text.slice(row.window.start, row.window.end));
      if (checkLine(own)) return mark(row, own);
      const better = seen.get(row.r.id).witness;
      if (better) {
        const { window } = better;
        return mark({ ...row, window }, norm(row.r.text.slice(window.start, window.end)));
      }
    }
    let old = previous?.get(row.r.revises);
    while (old) {
      const candidate = seen.get(old.id);
      const hit = candidate.witness;
      if (hit) {
        const text = norm(old.text.slice(hit.window.start, hit.window.end));
        return mark({ r: row.r, flags: row.flags, score: hit.score, rank: 0, fromVersion: old.id }, text);
      }
      old = previous.get(old.revises);
    }
  }
  return { best: best.concat(other), info, align };
}

export function readStatements(records, options, withheld) {
  return statementPage(statementScope(records, options), withheld);
}

// Use only already validated scope and the same projection for both passes.
// A second reading can prioritize a row but cannot supply a new statement,
// add an assertion, upgrade a partial match or infer an answer from silence.
export function statementPage(scope, withheld, brief) {
  const { byId, offset, limit } = scope;
  let { best, info, align } = choose(scope, withheld, brief);
  if (brief) {
    if (brief.checkLine || brief.excluded.size) {
      const before = best.length;
      if (brief.checkLine) best = best.map(align).filter(Boolean);
      if (brief.checked) best = best.filter(row => row.parent || row.fromVersion ||
        !row.related && !row.scattered && brief.checked.has(row.r.id));
      if (brief.checkLine) info.unmatched = before - best.length;
      best = best.filter(row => row.fromVersion || row.scattered || !brief.excluded.has(row.r.id));
      // Describe only the leads that really survived, including a change
      // found through an earlier, better-aligned wording.
      for (const k of ['direct', 'replies', 'successors', 'scattered', 'related', 'uncertain']) info[k] = 0;
      for (const row of best) {
        info[row.parent ? 'replies' : row.fromVersion ? 'successors' :
          row.scattered ? 'scattered' : row.related ? 'related' : 'direct']++;
        if (row.flags.includes('uncertain')) info.uncertain++;
      }
    }
    if (!brief.checked) {
      const order = row => brief.order.get(row.r.id) ?? brief.order.size;
      best.sort((a, b) => order(a) - order(b));
    }
  }
  const total = best.length;
  if (offset && offset >= total) throw new RangeError('STATEMENT_OFFSET');
  const matches = best.slice(offset, offset + limit).map(({ r, window, flags, parent, before, scattered, related, fromVersion }) => ({
    ...r, via: parent ? 'answerTurn' : fromVersion ? 'successor' : scattered ? 'scattered' : related ? 'related' : 'statement',
    ...(fromVersion ? { fromVersion } : { window }), flags,
    ...(parent && { question: parent, questionWindow: before }),
  }));
  const nextOffset = offset + matches.length < total ? offset + matches.length : null;
  return { byId, result: { mode: 'statements', status: !total ? 'none' : nextOffset !== null || offset ? 'partial' : 'ok',
    total, offset, nextOffset, matches, statements: info } };
}

// Only a trusted host knows which versions it has explicitly retired.
// Accept a restrictive set separately from the user's search parameters.
export function recallStatements(records, options, retiredIds) {
  const excluded = retiredIds === undefined ? undefined : new Set(Set.prototype.values.call(retiredIds));
  return readStatements(records, options, excluded).result;
}
