// Optional adapter, separate from the pure reader. No automatic installation.
// Run on demand in a disposable worker. It blocks until the child has exited.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputFor, wordpieces, within } from './bge-text.mjs';
import { check, dictionary, runtime } from './bge-pack.mjs';
export { rereadRevision } from './bge-pack.mjs';

const scripts = ['bge-run.mjs', 'bge-text.mjs', 'bge-pack.mjs'].map(name =>
  fileURLToPath(new URL(name, import.meta.url)));

function unavailable() { return new Error('REREAD_PACK_INVALID'); }

export function localRereading(modelDir, libDir, deadline = Infinity) {
  let tokenize;
  try {
    runtime(libDir, false);
    tokenize = wordpieces(dictionary(modelDir));
  } catch { throw unavailable(); }
  return ({ question, passages }) => {
    const groups = inputFor(tokenize, question, passages);
    const input = JSON.stringify(groups);
    within(input.length <= 200000);
    const timeout = Math.min(7200, Math.floor(deadline - performance.now()));
    within(timeout > 0);
    let child;
    try {
      const files = [modelDir, libDir, ...scripts];
      check(!files.some(s => /[\0*?,]/u.test(s)));
      child = spawnSync(process.execPath, [
        '--permission', '--allow-addons', '--no-warnings', '--disallow-code-generation-from-strings',
        ...files.map(f => '--allow-fs-read=' + f), scripts[0], modelDir, libDir,
      ], {
        input, stdio: ['pipe', 'pipe', 'ignore'], timeout, maxBuffer: 4096,
        cwd: path.dirname(process.execPath), env: { ORT_DISABLE_TELEMETRY: '1' }, windowsHide: true, shell: false,
      });
    } catch { throw unavailable(); }
    within(child.error?.code !== 'ETIMEDOUT');
    try {
      check(!child.error && child.status === 0 && child.signal === null);
      const result = JSON.parse(child.stdout.toString('utf8'));
      check(Array.isArray(result) && result.length === passages.length &&
        result.every(s => Number.isFinite(s) && Math.abs(s) <= 1.000001));
      return Float64Array.from(result);
    } catch { throw unavailable(); }
  };
}
