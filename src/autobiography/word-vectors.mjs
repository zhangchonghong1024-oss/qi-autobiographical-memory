// Optional offline reader for one pinned data-only Model2Vec vocabulary.
// Reads no model code and accepts no paths from a conversation.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const wordVectorRevision = 'd6077ad77a6beec8b500f1112e9a68c21020fca0';
const files = Object.freeze({
  'tokenizer.json': [435066, 'fb76c4de11718af89987af8263ebd7254cc1fc1da6db3b21e9dcb4cc5bf47dc9'],
  'model.safetensors': [10765400, '219ee3b05001236fd533ac80d392b5fb1e24fbca1f3af513723b97ff89cc8bd8'],
});
const dim = 256;
const height = 21026;
function requireData(ok) { if (!ok) throw new Error('MEANING_PACK_INVALID'); }

function readData(dir, name) {
  const [size, digest] = files[name];
  const file = path.join(dir, name);
  const st = fs.lstatSync(file);
  requireData(st.isFile() && st.size === size);
  const bytes = fs.readFileSync(file);
  requireData(bytes.length === size && createHash('sha256').update(bytes).digest('hex') === digest);
  return bytes;
}

function weights(buf) {
  // Exactly this little-endian, row-major binary16 table. No generic loader.
  requireData(buf.readBigUInt64LE(0) === 80n);
  const item = JSON.parse(buf.toString('utf8', 8, 88)).embeddings;
  requireData(item.dtype === 'F16' && item.shape[0] === height && item.shape[1] === dim &&
    item.data_offsets[0] === 0 && item.data_offsets[1] === height * dim * 2);
  const lookup = new Float32Array(65536);
  for (let i = 0; i < lookup.length; i++) {
    const e = (i >>> 10) & 31, frac = i & 1023;
    lookup[i] = (i & 32768 ? -1 : 1) * (e === 0 ? frac * 2 ** -24 :
      e === 31 ? NaN : (1024 + frac) * 2 ** (e - 25));
  }
  const table = new Float32Array(height * dim);
  for (let i = 0; i < table.length; i++) table[i] = lookup[buf.readUInt16LE(88 + 2 * i)];
  return table;
}

const chinese = /([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2a6df}\u{2a700}-\u{2b73f}\u{2b740}-\u{2b81f}\u{2b820}-\u{2ceaf}\u{2f800}-\u{2fa1f}])/gu;
const punctuation = /([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e\p{P}])/gu;
function pieces(text, vocab, accept) {
  const normalized = text.replace(/\[(?:PAD|UNK)\]/g, ' ').replace(/[\t\r\n\p{Zs}]/gu, ' ')
    .replace(/[\0\ufffd\p{C}]/gu, '').replace(chinese, ' $1 ')
    .normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase().replace(punctuation, ' $1 ');
  for (const token of normalized.split(/\s+/u)) {
    if (!token || token.length > 200) continue;
    const whole = vocab.get(token);
    if (whole !== undefined) { accept(whole); continue; }
    const word = [...token];
    if (word.length > 100 || word.length < 2) continue;
    // Greedy WordPiece. A failed suffix invalidates the whole word.
    const ids = [];
    let start = 0;
    while (start < word.length) {
      let end = Math.min(word.length, start + 30), id;
      for (; end > start; end--) {
        id = vocab.get((start ? '##' : '') + word.slice(start, end).join(''));
        if (id !== undefined) break;
      }
      if (id === undefined) break;
      ids.push(id);
      start = end;
    }
    if (start === word.length) for (const id of ids) accept(id);
  }
}

export function localWordVectors(directory) {
  let table, vocab;
  try {
    const dir = path.resolve(directory);
    requireData(fs.lstatSync(dir).isDirectory() && fs.realpathSync.native(dir) === dir);
    const tok = JSON.parse(readData(dir, 'tokenizer.json').toString('utf8'));
    vocab = new Map(Object.entries(tok.model.vocab));
    requireData(vocab.size === height);
    table = weights(readData(dir, 'model.safetensors'));
  } catch {
    throw new Error('MEANING_PACK_INVALID');
  }

  const hasWord = new Uint8Array(height);
  for (const [token, id] of vocab) if (id > 1 && /[\p{L}\p{N}]/u.test(token)) hasWord[id] = 1;
  function ids(text) {
    const accepted = [];
    pieces(text, vocab, id => { if (id > 1) accepted.push(id); });
    return accepted.some(id => hasWord[id]) ? Uint16Array.from(accepted) : null;
  }

  // The caller has already removed exact copies. Count each token at
  // most once per visible text. No document frequencies survive this call.
  return ({ question, passages }) => {
    const documents = passages.map(ids);
    const df = new Uint32Array(height), last = new Uint32Array(height);
    let n = 0;
    for (const doc of documents) if (doc) {
      n++;
      for (const id of doc) if (last[id] !== n) {
        last[id] = n;
        df[id]++;
      }
    }
    const weight = new Float32Array(height);
    function vector(tokens) {
      if (!tokens) return null;
      const v = new Float32Array(dim);
      for (const id of tokens) {
        // A mild inverse-frequency correction. A rare literal alone
        // should not decide whether two events are about the same thing.
        const factor = weight[id] ||= Math.cbrt(Math.log((n + 1) / (df[id] + 0.5)) + 0.1);
        for (let j = 0; j < dim; j++) v[j] += table[id * dim + j] * factor;
      }
      return v.some(x => x !== 0) ? v : null;
    }
    return { question: vector(ids(question)), passages: documents.map(vector) };
  };
}
