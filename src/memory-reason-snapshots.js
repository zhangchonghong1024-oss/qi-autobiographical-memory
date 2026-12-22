// Optional local metadata for an owner-initiated read of old judgments.
// No discovery of backups. No paths or text accepted from a request. Failure
// to match is never permission to open more data or to infer an earlier date.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, hash } from 'node:crypto';
import { contentVersion } from './memory-trace.js';
import { matchSnapshotDays } from './autobiography/snapshots.mjs';

const limit = 16 * 1024 * 1024;
const cardLimit = 16384;

function readExact(fd, buf, len) {
  let at = 0;
  while (at < len) {
    const n = fs.readSync(fd, buf, at, len - at, null);
    if (!n) throw new Error('截断');
    at += n;
  }
}

// Hash the very bytes held between the worker's before/after checks. The
// optional sheet shares the cursor boundary, never the source of authority.
export function snapshotSheet(dir) {
  const file = path.join(path.dirname(dir), '判断日志-快照旁证.json');
  try {
    const entry = fs.lstatSync(file);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 ||
        entry.size < 1 || entry.size > cardLimit || path.relative(fs.realpathSync.native(file), file)) return;
    const fd = fs.openSync(file, 'r');
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.dev !== entry.dev || st.ino !== entry.ino || st.size !== entry.size || st.nlink !== 1) return;
      const bytes = Buffer.allocUnsafe(st.size);
      readExact(fd, bytes, bytes.length);
      if (fs.fstatSync(fd).size !== st.size) return;
      return { stamp: hash('sha256', bytes), bytes };
    } finally { fs.closeSync(fd); }
  } catch { return; } // Optional. The ordinary reason remains available.
}

// Verify the bytes against the same revision used for authorization, even
// after years of appends. Hold only a bounded prefix and one transfer buffer.
function checkedHead(file, version, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    if (!Number.isSafeInteger(total) || total !== Number.parseInt(version, 10)) return;
    const head = Buffer.allocUnsafe(Math.min(size, total));
    readExact(fd, head, head.length);
    const digest = createHash('sha256').update(head);
    const buf = Buffer.allocUnsafe(128 * 1024);
    for (let left = total - head.length; left > 0; ) {
      const n = Math.min(left, buf.length);
      readExact(fd, buf, n);
      digest.update(buf.subarray(0, n));
      left -= n;
    }
    if (fs.fstatSync(fd).size === total && contentVersion(total, digest.digest('hex')) === version) return head;
  } finally { fs.closeSync(fd); }
}

// Select visible lines only after binding the sources and selecting this
// page. Never set recorded_at, decide visibility, order, or eligibility.
export function snapshotHints(sheet, scope, file, version, wanted, rows) {
  if (!sheet || scope.account !== scope.originalAccount || !rows.some(row => !row.recorded)) return;
  try {
    const role = path.basename(path.dirname(scope.memoryDir));
    const binding = hash('sha256', JSON.stringify(['reason-snapshots-v1', role, scope.key, scope.account]));
    const table = JSON.parse(sheet.bytes.toString('utf8'));
    if (table.v !== 1 || table.binding !== binding || !Array.isArray(table.days) ||
        !table.days.length || table.days.length > 64) return;
    const days = table.days.map(({ day, bytes, sha256 }) => ({ day, bytes, sha256 }));
    // Single canonical shape. No duplicate keys, redirects, instructions or
    // replacement data. The binding prevents accidental cross-use, not fraud.
    if (!sheet.bytes.equals(Buffer.from(JSON.stringify({ v: 1, binding, days }) + '\n'))) return;
    const size = days.at(-1).bytes;
    if (!Number.isSafeInteger(size) || size < 1 || size > limit) return;
    const head = checkedHead(file, version, size);
    if (!head) return;
    const selected = [];
    rows.forEach((row, i) => { if (!row.recorded) selected.push(i); });
    const found = matchSnapshotDays(head, days, selected.map(i => wanted[i].number));
    found.forEach((day, i) => { if (day) rows[selected[i]].matchedDay = day; });
  } catch { return; } // Unusable dates are never required for normal reading.
}
