import test from 'node:test';
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { matchSnapshotDays as match } from './index.mjs';

const first = '2028-02-29', second = '2028-03-01';
const seal = (data, day = first) => ({
  day, bytes: Buffer.byteLength(data), sha256: hash('sha256', data),
});

test('只比已有读权的物理行。原样计入 BOM、空行、CRLF 和多字节，先后两份都对得上时取早标日', () => {
  const a = '\ufeff前言\r\n\r\n甲🌌\n', b = a + '乙\n', rest = '丙\n尚无换行';
  const raw = Buffer.from(b + rest);
  const days = [seal(a), seal(b, second), seal(b, '2028-03-02')];
  const lines = [5, 1, 3, 4, 2, 6, 3, 99];
  const want = [null, first, first, second, null, null, first, null];
  assert.deepEqual(match(raw, days, lines), want);
  assert.deepEqual(match(new Uint8Array(raw), days, lines), want);
  assert.deepEqual(match(raw, days, []), []);
  assert.deepEqual(match(raw, [], [1, 2]), [null, null]);
  assert.deepEqual(match(Buffer.from(a), days, [1, 4]), [first, null]);
  assert.deepEqual(match(Buffer.from(b.normalize('NFC').slice(1) + rest), days, [1, 4]), [null, null]);
  assert.deepEqual(match(Buffer.from(b.replaceAll('\r', '') + rest), days, [1, 4]), [null, null]);
  assert.deepEqual(match(Buffer.from(b.replace('甲','乙') + rest), days, [1, 4]), [null, null]);
  assert.deepEqual(match(Buffer.from(b.replace('乙','丙') + rest), days, [1, 4]), [first, null]);
});

test('不借半行或非法编码猜测。前一页不合，仍可重新核后一份完整字节', () => {
  const raw = Buffer.from('一\n二\n');
  for (let n = 1; n < raw.length; n++) {
    const d = seal(raw.subarray(0, n));
    if (n === 4) continue;
    assert.deepEqual(match(raw, [d], [1, 2]), [null, null]);
    assert.deepEqual(match(raw, [d, seal(raw, second)], [1, 2]), [second, second]);
  }
  assert.deepEqual(match(raw, [seal('三\n'), seal(raw, second)], [1, 2]), [second, second]);
  const bad = Buffer.concat([raw, Buffer.from([0xff, 10])]);
  assert.deepEqual(match(bad, [seal(bad)], [1, 2, 3]), [null, null, null]);
  assert.deepEqual(match(bad, [seal(raw), seal(bad, second)], [1, 3]), [first, null]);
  assert.deepEqual(match(Buffer.from(' \n\t\n\r\n'), [seal(' \n\t\n\r\n')], [1, 2, 3]), [null, null, null]);
});

test('无效日、矛盾清单、越界行和路径没有宽松解释', () => {
  const a = Buffer.from('一\n'), s = seal(a);
  const invalid = (b, x, n) => assert.throws(() => match(b, x, n), TypeError);
  for (const day of ['2028-02-30', '2027-02-29', '0000-01-01', '2028-3-1', first + '\n', {}, 2])
    invalid(a, [{ ...s, day }], [1]);
  for (const patch of [{ bytes: 0 }, { bytes: 3.5 }, { bytes: '4' }, { bytes: 2 ** 25 },
    { sha256: s.sha256.toUpperCase() }, { sha256: 'x' }, { sha256: 123 }])
    invalid(a, [{ ...s, ...patch }], [1]);
  for (const set of [[s, s], [s, seal('二\n', second)], [s, seal('\n', second)], [s, seal(a, '2027-01-01')],
    Array(65).fill(s), [undefined], [null], 'path', null]) invalid(a, set, [1]);
  for (const n of [[0], [NaN], ['1'], [1.1], [-1], new Array(3), Array(4097).fill(1)])
    invalid(a, [s], n);
  invalid('row', [s], [1]);
  invalid(Buffer.alloc(16 * 1024 * 1024 + 1), [s], [1]);
});
