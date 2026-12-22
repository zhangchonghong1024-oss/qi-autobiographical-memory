// Optional offline CPU reader. Callers supply two trusted installation
// directories. Nothing from a conversation controls where code is loaded.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const rereadRevision = 'bge-small-zh-v1.5-75c43b0-q8-cpu1311-wp1-mean1';
const model = ['model_quantized.onnx', 24010842, '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc'];
const tokens = ['tokenizer.json', 439125, '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26'];
const cpu = ['onnxruntime.dll', 31736672, 'beb6e1edba0e74c132453fe4df113da2ea2b99ef8ea7dfc25696a872efd11c45'];
const binding = ['onnxruntime_binding.node', 358200, '8d9f996ff7dcc60c4899aa87aa7abe07d806f9c314882f44a001d0fd8a23d16f'];

export function check(ok) {
  if (!ok) throw new Error('REREAD_PACK_INVALID');
}

function plain(dir) {
  check(typeof dir === 'string' && path.resolve(dir) === dir && !/[\0*?,]/u.test(dir));
  check(fs.lstatSync(dir).isDirectory() && fs.realpathSync.native(dir) === dir);
}

function checkedFile(dir, [name, length, digest]) {
  const p = path.join(dir, name);
  const st = fs.lstatSync(p);
  check(st.isFile() && st.size === length && st.nlink === 1 && fs.realpathSync.native(p) === p);
  const data = fs.readFileSync(p);
  check(data.length === length && createHash('sha256').update(data).digest('hex') === digest);
  return data;
}

export function dictionary(dir) {
  plain(dir);
  return checkedFile(dir, tokens).toString('utf8');
}

export function parameters(dir) {
  plain(dir);
  return checkedFile(dir, model);
}

export function machine() {
  check(process.platform === 'win32' && process.arch === 'x64' && process.release.name === 'node' &&
    Number(process.versions.node.split('.')[0]) >= 26 && path.basename(process.execPath).toLowerCase() === 'node.exe');
}

export function runtime(dir, verify = true) {
  machine();
  plain(dir);
  const entries = fs.readdirSync(dir);
  check(entries.length === 2 && entries.includes(binding[0]) && entries.includes(cpu[0]));
  if (verify) {
    checkedFile(dir, cpu);
    checkedFile(dir, binding);
  }
  return path.join(dir, binding[0]);
}
