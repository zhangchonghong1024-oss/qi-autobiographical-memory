/**
 * 梗概草案的模型调用（2026-12-06）——整个记忆系统里**唯一**会为记忆发模型请求的地方。
 *
 * 边界（G10 静态检查会核对）：
 *   · 只允许被插件的静息期维护（plugins/soul-vessel/lib/memory-card.js）引用；
 *     桥接、检索、召回注入、mcp-host 都不许 import 它——在线路径 0 次模型调用这条不能破；
 *   · 只发往固定的 https://api.deepseek.com（不接受自定义地址，账号凭据不会被带去别处）；
 *   · 凭据走和联网搜索同一条已有路径（环境变量 / DSH 的 .credentials.yaml），这里不保存任何 key；
 *   · 出错只回显 HTTP 状态，绝不拼接请求头。
 */
import https from 'node:https';

import { resolveSearchApiKey } from './web-search.js';

// 2026-12-12（DeepSeek 独立复核）：DSH 当前目录主模型 id 为 deepseek-flash，旧名 deepseek-v4-flash 可能 400；
// 默认优先 deepseek-flash，遇 HTTP 400/404 自动平滑回退其余候选并记住可用模型。
export const GIST_DRAFT_MODEL = 'deepseek-flash';
export const GIST_DRAFT_FALLBACK_MODELS = Object.freeze(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-chat']);
const HOST = 'api.deepseek.com';
const PATH = '/anthropic/v1/messages';
const MAX_BYTES = 256 * 1024;

function postJson(body, headers, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: HOST, path: PATH, method: 'POST', signal, headers: { ...headers, 'content-length': Buffer.byteLength(body) }, timeout: timeoutMs }, (res) => {
      const chunks = [];
      const interrupted = () => reject(Object.assign(new Error('草案连接中断'), { code: 'DRAFT_INTERRUPTED' }));
      res.on('aborted', interrupted);
      res.on('error', interrupted);
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(Object.assign(new Error('响应太大'), { code: 'TOO_LARGE' })); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('请求超时'), { code: 'TIMEOUT' })));
    req.on('error', reject);
    req.end(body);
  });
}

/** 构造本次尝试的模型顺序（去重；显式指定时放最前，其余兜底）。 */
export function draftModelCandidates(preferred = '') {
  const custom = String(preferred ?? '').trim();
  return [...new Set([custom, GIST_DRAFT_MODEL, ...GIST_DRAFT_FALLBACK_MODELS].filter(Boolean))];
}

/**
 * 造一个 generate 函数给 runGistDrafting 用。没有可用凭据时返回 null（调用方据此跳过，不报错）。
 * @param {{model?:string, timeoutMs?:number, post?:Function}} [opts]
 */
export function createGistDraftGenerator({ model = '', timeoutMs = 30000, post = postJson } = {}) {
  const { key, source } = resolveSearchApiKey({ apiKey: '', apiKeyEnv: 'DEEPSEEK_API_KEY' });
  if (!key) return null;
  const headers = {
    ...(source === 'dsh-account-credential' ? { 'x-dsh-auth-token': key } : { 'x-api-key': key, authorization: `Bearer ${key}` }),
    'anthropic-version': '2023-06-01',
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'soul-vessel-gist-draft/1',
  };
  let candidates = draftModelCandidates(model);
  let activeModel = candidates[0];
  const generate = async ({ system, user, maxTokens = 320, beforeRetry, signal }) => {
    let lastErr = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const tryModel = candidates[i];
      const body = JSON.stringify({
        model: tryModel,
        // 短 JSON 草案只取正文，避免思考占满 320 token 的输出预算。
        thinking: { type: 'disabled' },
        max_tokens: Math.max(64, Math.min(1024, Number(maxTokens) || 320)),
        system: String(system ?? ''),
        messages: [{ role: 'user', content: [{ type: 'text', text: String(user ?? '') }] }],
      });
      // 400/404 也已发送整份原迹。换模型之前重过静默、可见性与每日额度。
      signal?.throwIfAborted();
      if (i > 0) beforeRetry?.(tryModel);
      const res = await post(body, headers, timeoutMs, signal);
      signal?.throwIfAborted();
      if (res.status >= 200 && res.status < 300) {
        activeModel = tryModel;
        if (i > 0) candidates = [tryModel, ...candidates.filter((m) => m !== tryModel)];
        let parsed;
        try { parsed = JSON.parse(res.text); } catch {
          throw Object.assign(new Error('草案服务响应格式异常'), { code: 'DRAFT_BAD_RESPONSE' });
        }
        if (parsed?.stop_reason === 'max_tokens') {
          throw Object.assign(new Error('草案输出达到长度上限'), { code: 'DRAFT_TRUNCATED' });
        }
        if (parsed?.stop_reason != null && parsed.stop_reason !== 'end_turn') {
          throw Object.assign(new Error('草案未正常完成'), { code: 'DRAFT_INCOMPLETE' });
        }
        if (!Array.isArray(parsed?.content) || parsed.content.some((b) =>
          !['thinking', 'redacted_thinking', 'text'].includes(b?.type) || (b.type === 'text' && typeof b.text !== 'string'))) {
          throw Object.assign(new Error('草案服务缺少内容块'), { code: 'DRAFT_BAD_RESPONSE' });
        }
        const text = parsed.content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
        if (!text.trim()) throw Object.assign(new Error('草案服务未返回正文'), { code: 'DRAFT_EMPTY_TEXT' });
        return text;
      }
      lastErr = Object.assign(new Error(`草案模型(${tryModel}) HTTP ${res.status}`), { code: 'HTTP_ERROR', status: res.status, model: tryModel });
      // 仅在 400 / 404（模型名不被接受）时回退下一个候选；401/429/5xx 直接停止
      if (res.status !== 400 && res.status !== 404) throw lastErr;
    }
    throw lastErr ?? new Error('草案模型无可用候选');
  };
  Object.defineProperty(generate, 'model', { get: () => activeModel });
  return { generate, get model() { return activeModel; } };
}
