// 无文件 I/O。按相邻两个 UTF-16 码元筛候选，含英文、数字和混排。
// 每个词只需一个必有的相邻对。哈希碰撞只能增加候选，调用方仍逐个核对原文。
// 位置按输入顺序返回；null 表示必须全扫，空数组才是确定无候选。
const SIZE = 1 << 16;
const OMIT = 0xffffffff;
// 仅折叠 ASCII 大小写，字符位置不变。只用于普通词面匹配，不用于编号、原文、去重或哈希。
export function foldQuery(text) {
  return /[A-Z]/.test(text) ? text.replace(/[A-Z]+/g, (s) => s.toLowerCase()) : text;
}

function lowerCode(n) {
  return n >= 65 && n <= 90 ? n + 32 : n;
}

function pair(text, i) {
  return Math.imul((lowerCode(text.charCodeAt(i - 1)) << 16) | lowerCode(text.charCodeAt(i)), 0x9e3779b1) >>> 16;
}

/** 严格约束位置表的大小：预算不足就放弃最高频的桶，不允许截断任意一个桶。 */
function frequencyLimit(counts, size, max) {
  let lo = 0;
  let hi = size;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    let total = 0;
    for (const n of counts) if (n <= mid) total += n;
    if (total <= max) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function buildPairIndex(size, textAt, { maxEntries = 12 * 1024 * 1024 } = {}) {
  // 两遍建表。第一遍只计数，第二遍填充同一块定长内存。一个位置对同一个桶只记一次。
  const last = new Uint32Array(SIZE);
  const counts = new Uint32Array(SIZE);
  const starts = new Uint32Array(SIZE);
  let total = 0;
  for (let i = 0; i < size; i++) {
    const text = textAt(i);
    for (let j = 1; j < text.length; j++) {
      const b = pair(text, j);
      if (last[b] === i + 1) continue;
      last[b] = i + 1;
      counts[b]++;
      total++;
    }
  }
  const limit = total <= maxEntries ? size : frequencyLimit(counts, size, maxEntries);
  let n = 0;
  for (let b = 0; b < SIZE; b++) {
    starts[b] = n;
    if (counts[b] > limit) counts[b] = OMIT;
    else n += counts[b];
  }
  const positions = new Uint32Array(n);
  const next = starts.slice();
  last.fill(0);
  for (let i = 0; i < size; i++) {
    const text = textAt(i);
    for (let j = 1; j < text.length; j++) {
      const b = pair(text, j);
      if (last[b] === i + 1 || counts[b] === OMIT) continue;
      last[b] = i + 1;
      positions[next[b]++] = i;
    }
  }
  return { size, starts, counts, positions };
}

export function candidatePositions(index, terms) {
  if (!index) return null;
  const { size, starts, counts, positions } = index;
  const buckets = new Set();
  let upperBound = 0;
  for (const term of terms) {
    let best = -1;
    for (let i = 1; i < term.length; i++) {
      const b = pair(term, i);
      if (counts[b] !== OMIT && (best < 0 || counts[b] < counts[best])) best = b;
      if (counts[b] === 0) break;
    }
    if (best < 0) return null;
    if (!counts[best] || buckets.has(best)) continue;
    buckets.add(best);
    upperBound += counts[best];
  }
  if (buckets.size === 0) return [];
  if (buckets.size === 1) {
    const [b] = buckets;
    return positions.subarray(starts[b], starts[b] + counts[b]);
  }
  if (upperBound < size / 32) {
    const small = new Set();
    for (const b of buckets) {
      for (let i = starts[b], end = i + counts[b]; i < end; i++) small.add(positions[i]);
    }
    return [...small].sort((x, y) => x - y);
  }
  const found = new Uint8Array(size);
  for (const b of buckets) {
    for (let i = starts[b], end = i + counts[b]; i < end; i++) found[positions[i]] = 1;
  }
  const out = [];
  for (let i = 0; i < size; i++) if (found[i]) out.push(i);
  return out;
}
