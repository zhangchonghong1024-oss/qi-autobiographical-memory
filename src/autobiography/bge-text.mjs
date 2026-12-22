// Preserve case. Only the fixed BERT WordPiece
// vocabulary is accepted by the host. Do not use for arbitrary tokenizers.
// Match the pinned tokenizer 1.0.0 at both sides of U+2B820..U+2B91F.
const chinese = /([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2a6df}\u{2a700}-\u{2b73f}\u{2b740}-\u{2b81f}\u{2b920}-\u{2ceaf}\u{2f800}-\u{2fa1f}])/gu;
const punct = /([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e\p{P}])/gu;
const literal = /\[(?:PAD|UNK|CLS|SEP|MASK)\]/gu;
const valid = ok => { if (!ok) throw new Error('REREAD_PACK_INVALID'); };
export const within = ok => { if (!ok) throw new RangeError('REREAD_LIMIT'); };

function wordpiece(vocab, word, output) {
  const text = [...word];
  if (text.length > 100) { output.push(100); return; }
  const whole = vocab.get(word);
  if (whole !== undefined) { output.push(whole); return; }
  const start = output.length;
  for (let i = 0; i < text.length;) {
    let end = text.length;
    while (end > i) {
      const id = vocab.get((i ? '##' : '') + text.slice(i, end).join(''));
      if (id !== undefined) { output.push(id); break; }
      end--;
    }
    if (end === i) {
      output.length = start;
      output.push(100);
      return;
    }
    i = end;
  }
}

export function wordpieces(json) {
  const vocab = new Map(Object.entries(JSON.parse(json).model.vocab));
  valid(vocab.size === 21128 && vocab.get('[UNK]') === 100 && vocab.get('[CLS]') === 101 &&
    vocab.get('[SEP]') === 102 && vocab.get('[PAD]') === 0 && vocab.get('[MASK]') === 103);
  return text => {
    const ids = [];
    function part(s) {
      const spaced = s.replace(/[\t\r\n\p{Z}]/gu, ' ').replace(/[\ufffd\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '')
        .replace(chinese, ' $1 ').replace(punct, ' $1 ');
      for (const w of spaced.split(/\s+/u)) if (w) wordpiece(vocab, w, ids);
    }
    let index = 0;
    for (const hit of text.matchAll(literal)) {
      part(text.slice(index, hit.index));
      ids.push(vocab.get(hit[0]));
      index = hit.index + hit[0].length;
    }
    part(text.slice(index));
    return ids;
  };
}

// Use all tokens. A long letter cannot quietly turn into just its head.
export function segments(tokens, prefix = []) {
  const width = 510 - prefix.length;
  within(width > 64 && tokens.length <= 28672);
  const result = [];
  for (let begin = 0;; begin += width - 64) {
    result.push([101, ...prefix, ...tokens.slice(begin, begin + width), 102]);
    if (begin + width >= tokens.length) break;
  }
  return result;
}

export function inputFor(encode, question, passages) {
  const lead = '为这个句子生成表示以用于检索相关文章：';
  const prefix = encode(lead);
  let size = 0;
  function split(text, query) {
    within(typeof text === 'string' && text.length <= 131072);
    const spans = segments(encode(text), query ? prefix : []);
    for (const a of spans) within((size += a.length) <= 28672);
    return spans;
  }
  within(passages.length > 0 && passages.length <= 64);
  return [split(question, true), ...passages.map(x => split(x, false))];
}

// Recheck the bounded token-only wire format in the short-lived process.
export function checkWire(groups) {
  valid(Array.isArray(groups) && groups.length > 1 && groups.length <= 65);
  let total = 0;
  for (const group of groups) {
    valid(Array.isArray(group) && group.length > 0 && group.length <= 72);
    for (const ids of group) {
      valid(Array.isArray(ids) && ids.length >= 2 && ids.length <= 512 &&
        ids[0] === 101 && ids.at(-1) === 102 &&
        ids.every(n => Number.isSafeInteger(n) && n >= 0 && n < 21128));
      within((total += ids.length) <= 28672);
    }
  }
}
