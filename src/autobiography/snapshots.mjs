// A local manifest can match a prefix. It cannot prove when a thought
// occurred or when anyone knew it. This module has no clocks, paths, record
// identifiers, viewer policy or way to turn a day into an admission time.
import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';

const limit = 16 * 1024 * 1024;
const hex = /^[0-9a-f]{64}$/;
function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || day.startsWith('0000')) return false;
  const time = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}
function requireShape(ok) {
  if (!ok) throw new TypeError('Expected raw bytes, ordered snapshot descriptors and physical line numbers');
}

// Only annotated by position in an already authorized list. Physical lines
// are 1-based, LF-delimited, including blanks. Cover requires a terminal LF.
// All bytes count, even a BOM and a CR before LF. No Unicode normalization.
// A mismatch on a later day cannot erase an independent earlier match.
export function matchSnapshotDays(bytes, snapshots, lines) {
  requireShape(bytes instanceof Uint8Array && bytes.byteLength <= limit &&
    Array.isArray(snapshots) && snapshots.length <= 64 && Array.isArray(lines) && lines.length <= 4096);
  const picks = new Map(), result = new Array(lines.length).fill(null);
  for (let i = 0; i < lines.length; i++) {
    const n = lines[i];
    requireShape(Number.isSafeInteger(n) && n > 0);
    if (!picks.has(n)) picks.set(n, []);
    picks.get(n).push(i);
  }

  // Keep the manifest as data. Never interpolate arbitrary labels or use
  // platform paths. Duplicate dates or contradictory sizes are ambiguous.
  let last;
  const days = [];
  for (const item of snapshots) {
    requireShape(item && typeof item === 'object' && !Array.isArray(item));
    const { day, bytes: size, sha256 } = item;
    requireShape(validDay(day) && Number.isSafeInteger(size) && size > 0 && size <= limit &&
      typeof sha256 === 'string' && hex.test(sha256) &&
      (!last || (day > last.day && (size > last.size || (size === last.size && sha256 === last.sha256)))));
    days.push(last = { day, size, sha256 });
  }
  if (!picks.size || !days.length) return result;

  const raw = Buffer.from(bytes);
  const digest = createHash('sha256');
  let start = 0, line = 0, hashed = 0;
  for (const { day, size, sha256 } of days) {
    if (size > raw.length) break;
    if (size === hashed) continue;
    const part = raw.subarray(hashed, size);
    digest.update(part);
    hashed = size;
    if (raw[size - 1] !== 10 || digest.copy().digest('hex') !== sha256) continue;
    if (!isUtf8(raw.subarray(start, size))) break;
    while (start < size && picks.size) {
      const end = raw.indexOf(10, start);
      const indices = picks.get(++line);
      if (indices) {
        if (raw.toString('utf8', start, end).trim())
          for (const i of indices) result[i] = day;
        picks.delete(line);
      }
      start = end + 1;
    }
    if (!picks.size) break;
  }
  return result;
}
