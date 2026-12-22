// Selection by wording for a brief second look. This does not establish
// currency or create revision links. No score changes the ledger.
// Only clean, already projected statements may enter this module.
import { revisit, scan as tokens, substantive } from './revisit.mjs';

const previously = /以前|当时|之前|最初|当初|原[先来]|一开始|那时|早先|过去|从前|历史|起初|曾经|上[回次]|那[回次]|当年|彼时|最早|那天|旧的|一度|\b(?:before|earlier|once|history|historical|original(?:ly)?|initial(?:ly)?|first|prior|previous(?:ly)?|used to|back then|at the time|at first|last time|in the past|formerly)\b/iu;
const comparison = /相比|分别|先后|怎样变|如何变|都有哪些|有[哪什]么?(?:变化|不同|差别|区别)|对比|前后|变迁|变动|演变|梳理|时间线|历次|一共|之间|并列|从.{1,12}到.{0,12}变化|\b(?:how (?:did|has|have).{1,70} chang\w*|both|compared?|versus|difference|timeline|sequence|over time|all the|evol\w*|separately|changed between)\b/iu;
const restricted = /不[要可许让准应能得必行]|不再|别再|勿|别[提问发给去]|禁止|严禁|仅限|拒绝|避免|只能|除非|需要先|必须先|先问|未经|无权|不希望|不想|\b(?:must|avoid|only if|unless|do not|shouldn['’]t|should not|don['’]t|never|cannot|can['’]t|not (?:allowed|ok|okay|to)|permission|without (?:asking|explicit))\b/iu;
const correction = /澄清|改[为成到口用回]|更[正改]|纠正|作废|废[止弃除]|撤[销回]|[停弃]用|取消|取代|替代|调整|延长|改动|不[能可要应许必用]再|不再|别再|不是.{1,48}而是|收[紧窄]|迁至|已经不|无效|不能沿用|换[成到为]|变更|定案|切换|\b(?:no longer|instead|anymore|cancel\w*|changed?|extended?|revoked?|expired?|not.{1,48}but|moved to|corrected|replace\w*)\b/iu;
const marker = /现在|当前|目前|最新|现行|后来|如今|仍在|[往今]后|之后|至今|不再|先[不别]|以后|新的|已经|截至|更新|升级|\b(?:currently|current|new|latest|now|later|since|instead|still|anymore|updated?)\b/iu;
const inferred = /误[会判解]|以为|一度认为|记错|理解为|原先觉得|按老[办样]|旧[看印想]|原定|本来|尚未更新|\b(?:assum\w*|thought|understood|misunder\w*|believed?|had been|had still|old (?:plan|idea|picture)|understanding|mistaken\w*)\b/iu;
const oneOff = /那[晚天次]|当时|仅[为限]|临时|当[天晚]|先放|暂(?:时|定)|只限|仅此|这一次|仅这|(?:在|到)\s*(?:19|20)\d\d[-年/]|(?:19|20)\d\d[-年/].{1,12}时|\b(?:for (?:a (?:bit|while)|this|that)|time being|just once|one[- ]time|only once|temporar\w*|for now|that night|used to)\b/iu;
const stop = /^(?:有些|什么|多少|如何|哪[个里些天]|可以|现在|后来|还有|之前|之后|目前|当前|是否|当时|已经|需要|应该|不能|还能|继续|怎么|时候|还是|this|can|then|still|later|now|about|say|said|just|not|other|there|should|would|actually|only|does|again|first|our|with|latest|current|want|before|any|okay|more|thing|really)$/u;
function words(text) {
  const terms = new Set();
  tokens(text, t => {
    if (substantive(t) && !stop.test(t.slice(1))) terms.add(t);
  });
  return terms;
}
const unit = t => t[0] === 'u' ? 0.1 : t[0] === 'c' ? 1 : /\d/u.test(t) ? 1.25 : Math.min(2, t.length / 3);
export function mass(set) {
  let s = 0;
  for (const t of set) s += unit(t);
  return s;
}
export function common(a, b, single = false) {
  return [...a].filter(t => (single || t[0] !== 'u') && b.has(t));
}

// Relative strength is computed only inside a bounded shortlist. Treat
// repeated words as one clue. Never train on names, IDs or user reactions.
function focusOn(text, query) {
  if (!text.includes('\n')) return text;
  // Use only one topical sentence for change/limit signals. A revision
  // concerning a different part of a long message must not promote it.
  let best = '', weight = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const hits = common(words(line), query);
    const score = mass(hits);
    if (score > weight) { best = line; weight = score; }
  }
  return best;
}
function features(question, candidates) {
  const query = words(question), df = new Map();
  const pool = candidates.map(({ r }, i) => {
    const original = r.text.normalize('NFKC'), text = original.toLowerCase();
    const body = words(text), hit = common(query, body, true);
    for (const t of hit) df.set(t, (df.get(t) || 0) + 1);
    const focus = focusOn(text, query);
    const links = focus === text ? hit.filter(t => t[0] !== 'u') : common(words(focus), query);
    return { r, i, text, original, body, focus, hit, span: new Set(links),
      newer: marker.test(focus), changed: correction.test(focus),
      old: previously.test(text), guess: inferred.test(text), single: oneOff.test(text), rule: restricted.test(focus) };
  });
  const score = ts => ts.reduce((s, t) => s + unit(t) * (1 + Math.log((pool.length + 1) / ((df.get(t) || 0) + 1))), 0);
  let max = 0;
  for (const r of pool) {
    r.strength = score(r.hit);
    max = Math.max(max, r.strength);
  }
  for (const a of pool) a.ratio = a.strength / (max || 1);
  return pool;
}

// Check for contrasting labels in parallel noun phrases. "Elm studio" and
// "Oak studio" are not competing versions. Never split an archive by a bare
// capital or by a substring such as "art" in "apart".
const leadIn = /^(?:[我你他她它咱们的]|请问|想知道|还记得|记得|能不能|可以|继续|在|现在|目前|当前|如今|当下|刚刚|刚才|最初|当初|当时|以前|之前|关于|最早|对|原来|当年|那时|那么|想问下|想问|谁(?:真的)?(?:答应)?(?:帮)?|帮|请|问|想|能|给)+/u;
const ignore = /^(?:the|for|what|why|how|when|where|which|whose|who|can|could|should|must|may|will|has|have|was|are|did|now|today|then|after|before|your|our|about|last|first|there|tell|both|remember|this|they|you)$/iu;
function labels(raw) {
  const pairs = [], seen = new Set();
  for (const m of raw.matchAll(/\b([A-Z][a-z]{2,32}(?: [A-Z][a-z]{2,32}){0,3}) ([a-z]{3,32})\b/gu)) {
    const tag = m[1].split(' ').filter(w => !ignore.test(w)).join(' ').toLowerCase();
    const pair = tag + ' ' + m[2];
    if (!tag || ignore.test(m[2]) || seen.has(pair)) continue;
    // Too many distinct headings for a reliable contrast. Disable
    // this heuristic for the whole pool rather than truncate labels.
    if (seen.size >= 32) return null;
    seen.add(pair);
    pairs.push([tag, m[2]]);
  }
  const m = /^[\p{Script=Han}]{5,12}/u.exec(raw.replace(leadIn, ''));
  if (m) {
    const chars = [...m[0]];
    for (let n = 2; n <= Math.min(chars.length - 3, 6); n++)
      pairs.push([chars.slice(0, n).join(''), chars.slice(n, n + 3).join('')]);
  }
  return pairs;
}
const named = (text, term) => {
  if (!term) return false;
  if (/\p{Script=Han}/u.test(term)) return text.includes(term);
  // Only bounded runs of ASCII letters with internal spaces, from labels().
  return new RegExp('\\b' + term + '\\b', 'u').test(text);
};
function distinguish(pool, question) {
  const observed = pool.map(a => labels(a.original));
  if (observed.includes(null)) return { tag: '', different: () => false, crowded: true };
  const all = observed.flat();
  for (const [tag, noun] of observed.slice(0, 3).flat()) {
    const han = /\p{Script=Han}/u.test(tag);
    if (!named(question, tag + (han ? '' : ' ') + noun)) continue;
    const others = all.filter(([a, b]) => a !== tag && b === noun && !named(question, a) &&
      (!han || [...a].length === [...tag].length)).map(([a]) => a);
    if (others.length)
      return { tag, different: a => !named(a.text, tag) && others.some(n => named(a.text, n)) };
  }
  return { tag: '', different: () => false };
}

// Preserve specific symbols in the question. Hyphenated natural words
// aren't identifiers. A name can be qualified, or expand to a constant.
const symbols = text => (text.match(/[A-Za-z0-9]+(?:[_.:-][A-Za-z0-9]+)*/gu) || [])
  .filter(t => /_|[a-z][A-Z][a-z]|(?:^|\.)[vV]?\d+\.\d+\.\d+|^v\d+\.\d+$|^[a-zA-Z]\w{0,48}-\w{0,48}\d\w{0,48}$|[a-zA-Z]\.[a-zA-Z]/u.test(t))
  .map(t => t.toLowerCase());
function aligned(a, wanted) {
  if (!wanted.length) return true;
  const seen = symbols(a.original);
  return wanted.every(t => seen.some(s => t === s || !/^\d/u.test(t) && s.endsWith('.' + t) ||
    !/\d/u.test(t) && t.length > 5 && s.includes('_') && s.replaceAll('_', '').endsWith(t)));
}
const uncertain = /[?？]|假[如设定]|或许|也许|想象|梦[见中里]|据说|听说|好像|如果|假使|转述|有人说|[他她]说|未决定|尚未决定|\b(?:imagined?|maybe|might|perhaps|suppose|supposing|would|what if|heard|reports?|reported|seems?)\b/iu;
const directive = /当前|现在|现行|最新|如今|目前|至今|还能|还可以|能不能|继续|仍然|\b(?:current(?:ly)?|still|anymore|latest|now|today)\b/iu;
const commitment = /答应|应允|允诺|承诺|说好|同意|许诺|保证|许可|约好|\b(?:promis\w*|agreed?|permission|committ\w*|consent\w*|pledge\w*)\b/iu;
const explicitLimit = /未经|只能|仅[限可]|不得|改主意|禁[止用]|不[能准应]|\b(?:must not|forbid\w*|never|may not|revok\w*|no more|do not|personal use only|keep .{1,64}private)\b/iu;
const restriction = /限制|规则|约束|\b(?:restriction\w*|rule\w*)\b/iu;
export function parallel(a, b) {
  return a !== b && a.r.speaker === b.r.speaker && a.r.kind === b.r.kind &&
    (a.r.speaker === 'self' || a.r.speaker === 'other') && !a.r.indirect && !b.r.indirect;
}
function connected(a, b) {
  if (!parallel(a, b)) return false;
  const ts = common(a.span, b.span);
  return ts.length >= 2 || ts.some(t => t[0] === 'w' && t.length >= 5);
}


// An explicit answer may supply the verb that the question omitted.
// A promise with its own object could have been about something else.
const shortAnswer = /^(?:(?:我|我们|他|她|对方)?(?:没(?:有)?|不|未|从未|已经|曾经|确实)?(?:答应|应允|允诺|承诺|同意|许诺|保证|许可)(?:过|了|过了)?|(?:i|we|he|she|they)\s+(?:(?:did(?: not|n't)?|never|already|have|had)\s+)?(?:promised?|agree[ds]?|consent(?:ed)?))[\s。.！!]*$/iu;

// With a short request for advice, a match on "what should I do?" alone
// supplies no evidence about the situation. Check each candidate on its own,
// including the words that led to a reply or an older version.
function situation(question) {
  const ask = /(?:该|应该|要|能)?(?:怎么办|怎么处理|如何处理|如何解决|怎么解决|怎么办才好|该咋办|要怎么做|怎么应对|如何应对)[呀啊呢吗]?[\s?!.]*$/u.exec(question) ||
    /(?:^|[,;: ]+)(?:what (?:can|should) (?:i|we) do|how (?:can|should|do) (?:i|we) (?:fix|handle|resolve) (?:it|this))[\s?!.]*$/iu.exec(question);
  if (!ask) return null;
  const rest = question.slice(0, ask.index).replace(/(?:[了的呢啊呀]|[\s,;:.])+$/u, '');
  if (rest.length > 48 || symbols(rest).length || /\d|[“「"『]|[?！!]|如果|假如|分别|之前|后来|时候|现在|\b(?:if|when|once)\b/iu.test(rest)) return null;
  const text = [...rest], phrases = [];
  for (let i = 3; i < text.length; i++) {
    const run = text.slice(i - 3, i + 1).join('');
    if (/^[\p{Script=Han}]{4}$/u.test(run)) phrases.push(run);
  }
  const topic = [...words(rest)].filter(t => t[0] !== 'u');
  // Matching only the long name of a thing can hide a different last
  // condition. For a short Han request, keep the last substantive pair
  // in view too, allowing a grammatical particle between its letters.
  const tail = rest.match(/([\p{Script=Han}])([\p{Script=Han}])$/u);
  const last = tail && topic.includes('c' + tail[0]) && text.length > 4
    ? new RegExp(tail[1] + '[了着过]?' + tail[2], 'u') : null;
  const end = rest.match(/\b[a-z]{3,}$/iu)?.[0];
  const lastWord = end && topic.length > 2 && [...words(end)].find(t => t[0] === 'w');
  const need = Math.ceil(0.65 * topic.length);
  return (line, body) => {
    if (last && !last.test(line)) return false;
    if (phrases.some(run => line.includes(run))) return true;
    if (topic.length < 2) return !!rest && line.includes(rest.toLowerCase());
    const found = body ?? words(line);
    return (!lastWord || found.has(lastWord)) && topic.filter(t => found.has(t)).length >= need;
  };
}

// Earlier formulations can contain the best lexical match. In a present-day
// question give a linked change a chance. If the query asks about the past
// or both sides, keep the comparison intact. Never manufacture a revision.
export function prepare(question, texts) {
  const initial = revisit(texts, question, undefined, undefined, 0, 8);
  const q = question.normalize('NFKC');
  const pool = features(q, initial.ranked);
  const { tag, different, crowded = false } = distinguish(pool, q.toLowerCase());
  const wanted = symbols(q);
  const choices = pool.filter(a => !different(a) && aligned(a, wanted));
  const current = directive.test(q), rule = restricted.test(q) || restriction.test(q);
  const both = comparison.test(q), history = both || previously.test(q) && !current;
  const asksForCommitment = /谁|哪位|\bwho\b/iu.test(q) && commitment.test(q);
  const noAct = asksForCommitment && !choices.some(a => commitment.test(a.focus));
  const matchesSituation = situation(q);
  const noTopic = !!matchesSituation && !choices.some(a => matchesSituation(a.text, a.body));
  // A lead in the same shortlist cannot lend a promise or condition to a
  // different candidate. A matching old statement can lead to a correction.
  const checkLine = asksForCommitment || matchesSituation
    ? (text, reply) => (!asksForCommitment || commitment.test(text) || !!reply && shortAnswer.test(reply.trim())) &&
      (!matchesSituation || matchesSituation(text))
    : null;
  for (const a of choices) {
    const first = choices[0];
    const matching = named(a.focus, tag);
    const associated = tag ? matching : a === first || connected(a, first);
    const other = choices.some(b => connected(a, b) ||
      matching && named(b.focus, tag) && parallel(a, b));
    const shifted = explicitLimit.test(a.focus) || a.changed;
    a.hypothesis = uncertain.test(a.text) || a.guess || !!a.r.indirect;
    const consider = (both || !history && current) && !a.hypothesis && associated && other;
    a.revisit = consider && (shifted || a.newer);
    a.special = a.revisit && shifted;
    const constraint = rule && a.rule;
    const priority = consider ? (shifted ? 1.47 : 0) + (a.newer ? 0.94 : 0) : 0;
    // Reserved for the separate offline calibration study only.
    a.protect = a.revisit && (a.changed || a.newer || matching) || constraint || wanted.length > 0;
    a.order = 3 / (a.i + 3) + a.ratio * 0.6 + priority + (constraint ? 1.65 : 0);
  }
  const plain = choices.filter(a => !a.hypothesis);
  for (const a of choices) {
    // Old, repeated wording can predate a revision even when its last
    // occurrence is recent. A genuinely later, distinct statement survives.
    const other = choices.find(b => b.special && !a.special && parallel(a, b) &&
      b.r.firstAt >= a.r.firstAt && named(b.focus, tag) && named(a.focus, tag));
    a.defer = !!(current && !history && other && !a.changed && !a.rule);
    if (a === choices[0] && named(a.text, tag) && !other) a.protect = true;
    if (!a.hypothesis && !plain.some(b => parallel(a, b))) a.protect = true;
    if (a === plain[0] && a.i < 2 && !a.single && plain.length < choices.length && !other) a.protect = true;
  }
  const eligible = choices.slice(0, 3);
  // Reserve one place for an explicit correction sharing a topic with
  // the leading match, even if a restatement of the premise was stronger.
  const rescue = choices.slice(3).find(a => a.special && a.changed && connected(a, choices[0]) &&
    [...a.span].filter(t => choices[0].span.has(t)).length >= 3);
  if (rescue && !eligible.some(a => a.special && a.changed)) eligible[2] = rescue;
  eligible.sort((a, b) => b.order - a.order || a.i - b.i);
  // A first pass focused on one sentence may miss a second, more
  // informative one. Keep the same name and symbol checks for that case.
  const checked = noAct || noTopic ? new Set(choices.map(a => a.r.id)) : undefined;
  return { pool, history, noAct, noTopic, checkLine, checked, total: initial.total, eligible, crowded, otherLabels: pool.length - choices.length };
}

export function pick(plan) {
  if (plan.noAct) return [];
  return plan.eligible.filter(row => plan.history || !row.defer);
}
