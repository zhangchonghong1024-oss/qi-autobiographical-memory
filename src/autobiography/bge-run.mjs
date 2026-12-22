// The only process that loads the pinned native backend. stdin is a
// token-only request and must still be treated as private. No file output.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { check, parameters, runtime } from './bge-pack.mjs';
import { checkWire } from './bge-text.mjs';

class Tensor {
  constructor(type, data, dims) { Object.assign(this, { type, data, dims, location: 'cpu' }); }
}

function embedding(session, tokens) {
  const n = tokens.length;
  const tensor = data => new Tensor('int64', data, [1, n]);
  const inputs = {
    input_ids: tensor(BigInt64Array.from(tokens, BigInt)),
    attention_mask: tensor(new BigInt64Array(n).fill(1n)),
    token_type_ids: tensor(new BigInt64Array(n)),
  };
  // Quantization scales can change with batch neighbors. One segment per
  // forward pass, with no padding and no other query or passage present.
  const out = session.run(inputs, { last_hidden_state: null }, {}).last_hidden_state;
  const values = out.data;
  check(out.type === 'float32' && values instanceof Float32Array && values.length === n * 512 &&
    out.dims.length === 3 && out.dims[0] === 1 && out.dims[1] === n && out.dims[2] === 512);
  const mean = new Float64Array(512);
  for (let i = 0; i < values.length; i++) mean[i % 512] += values[i];
  const norm = Math.hypot(...mean);
  check(Number.isFinite(norm) && norm > 0);
  for (let i = 0; i < mean.length; i++) mean[i] /= norm;
  return mean;
}

function similarity(a, b) {
  let result = 0;
  for (let i = 0; i < 512; i++) result += a[i] * b[i];
  check(Number.isFinite(result) && Math.abs(result) <= 1.000001);
  return result;
}

export async function startCPU(modelDir, libDir) {
  check(process.permission && !['fs.write', 'net', 'child', 'worker', 'inspector'].some(s => process.permission.has(s)));
  // Disable the 1DS provider before loading the native library. The caller sets
  // this at child creation as well. This entry also serves isolated lab runs.
  process.env.ORT_DISABLE_TELEMETRY = '1';
  check(process.env.ORT_DISABLE_TELEMETRY === '1');
  const weights = parameters(modelDir);
  const binding = createRequire(import.meta.url)(runtime(libDir));
  binding.initOrtOnce(3, Tensor, true);
  const session = new binding.InferenceSession();
  await session.loadModel(weights.buffer, weights.byteOffset, weights.length, {
    executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1, logSeverityLevel: 3,
    extra: { session: { intra_op: { allow_spinning: '0' } } },
  });
  return {
    score(groups) {
      checkWire(groups);
      const query = groups[0].map(ids => embedding(session, ids));
      return groups.slice(1).map(parts => {
        let best = -1;
        for (const ids of parts) {
          const v = embedding(session, ids);
          for (const q of query) best = Math.max(best, similarity(q, v));
        }
        return best;
      });
    },
    close() { session.dispose(); },
  };
}

if (import.meta.main) {
  try {
    const wire = fs.readFileSync(0);
    check(wire.length <= 200000);
    const groups = JSON.parse(wire.toString('ascii'));
    checkWire(groups);
    const cpu = await startCPU(process.argv[2], process.argv[3]);
    let scores;
    try { scores = cpu.score(groups); } finally { cpu.close(); }
    process.stdout.write(JSON.stringify(scores));
  } catch {
    // Do not expose paths, partial input or a backend error.
    process.exitCode = 1;
  }
}
