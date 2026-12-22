// Resolve from the repository root. Refuse links and unexpected entries.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const expected = new Map();
for (const line of readFileSync(join(root, 'SOURCE-SHA256.txt'), 'utf8').trimEnd().split('\n')) {
  const match = /^([a-f0-9]{64})  (src\/(?:autobiography\/)?[a-zA-Z0-9_.-]+)$/.exec(line);
  assert(match && !expected.has(match[2]), 'unrecognized or duplicate path');
  expected.set(match[2], match[1]);
}
assert.equal(expected.size, 118);
const seen = new Set();
function walk(dir) {
  assert(lstatSync(join(root, dir)).isDirectory(), dir);
  for (const name of readdirSync(join(root, dir))) {
    const path = dir + '/' + name;
    const file = join(root, path);
    const meta = lstatSync(file);
    if (meta.isDirectory()) {
      assert.equal(path, 'src/autobiography');
      walk(path);
      continue;
    }
    assert(meta.isFile() && expected.has(path), 'unexpected entry ' + path);
    const checksum = createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.equal(checksum, expected.get(path), 'content differs at ' + path);
    seen.add(path);
  }
}
walk('src');
assert.deepEqual(seen, new Set(expected.keys()));
console.log('Verified ' + seen.size + ' source files including 57 in src/autobiography.');
