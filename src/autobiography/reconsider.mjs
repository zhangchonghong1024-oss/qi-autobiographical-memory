// One word is an invitation to check a condition, never proof it holds.
// No persistence, no callback, no recursive search. The adapter must establish
// ownership and visibility before passing any text or supplying a condition.
const fold = s => s.normalize('NFKC').toLowerCase().normalize('NFC');
const lexical = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]*$/u;
const alnum = /[\p{L}\p{N}]/gu;
export const commonCues = Object.freeze([
  '今天', '明天', '昨天', '现在', '刚才', '什么', '怎么', '为什么', '哪里', '这个', '那个', '我们', '你们', '他们',
  '她们', '自己', '一下', '一个', '知道', '觉得', '可以', '没有', '就是', '还是', '已经', '然后', '因为', '所以', '但是',
  '真的', '好的', '嗯嗯', '哈哈', '谢谢', '早安', '晚安', '时候', '东西', '事情', '感觉', '喜欢', '开心', '说话', '聊天',
]);
const stop = new Set([...commonCues,
  'the', 'an', 'to', 'of', 'in', 'on', 'is', 'and', 'or', 'you', 'me', 'it', 'we', 'was', 'are', 'that', 'this',
]);

export function reminderWord(word) {
  if (typeof word !== 'string' || word.length < 2 || word.length > 12 || !word.isWellFormed()) return false;
  const s = fold(word);
  return s.length <= 12 && !stop.has(s) && lexical.test(s) && (s.match(alnum)?.length ?? 0) >= 2 &&
    !/[\p{Default_Ignorable_Code_Point}]|[-_]$/u.test(s);
}

// Chinese does not generally separate words with spaces. For non-Han
// endpoints do not match a substring of a longer word. Check code points,
// not half of a surrogate pair, on both sides.
const part = c => c && !/\p{Script=Han}/u.test(c) && /[\p{L}\p{M}\p{N}_]/u.test(c);
function contains(text, key) {
  const first = part(String.fromCodePoint(key.codePointAt(0)));
  const last = part([...key].at(-1));
  for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + 1)) {
    if (first && at && part([...text.slice(Math.max(0, at - 2), at)].at(-1))) continue;
    if (last && at + key.length < text.length && part(String.fromCodePoint(text.codePointAt(at + key.length)))) continue;
    return true;
  }
  return false;
}

export function meetsReminder(word, text) {
  return reminderWord(word) && typeof text === 'string' && text.isWellFormed() && contains(fold(text), fold(word));
}

// Internal. Rows come from a fresh projection and hints have already been
// validated. Never include a picked family's latest edition as a new lead.
export function nextQuestions(byId, ids, versions, hints) {
  const skip = new Set(versions.map(v => v.current));
  const eligible = [];
  for (const hint of hints) {
    const r = byId.get(hint.id);
    if (!r?.current || r.kind !== 'judgment' || r.speaker !== 'self' || r.review === 'inherited' ||
        r.basisChanged || r.basisReview || skip.has(r.id) || !r.cues.includes(hint.condition)) continue;
    eligible.push({ row: r, terms: hint.words.map(fold) });
  }
  // Put the newest selection first. Previously seen branches remain available
  // if the person keeps the initial choices and follows a different path.
  eligible.sort((a, b) => a.row.id < b.row.id ? -1 : Number(a.row.id !== b.row.id));
  const leads = [];
  for (let i = ids.length - 1; i >= 0 && eligible.length; i--) {
    const text = fold(byId.get(ids[i]).text);
    for (const { row, terms } of eligible) {
      if (skip.has(row.id) || !terms.some(t => contains(text, t))) continue;
      leads.push({ from: ids[i], id: row.id, tentative: row.review === 'tentative' });
      skip.add(row.id);
      if (leads.length === 3) return leads;
    }
  }
  return leads;
}
