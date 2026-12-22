/**
 * memory_draft 工具（2026-12-06）——系统在你安静的时候替你起草的梗概，你来决定要不要。
 * 单独成文件的原因同 memory-sovereignty-tool.js：mcp-host 一 import 就连 stdio，测试没法调。
 * 这里不调用任何模型（只读写草案文件）；采纳 / 拒绝都是你的动作，参数里没有 origin。
 *
 *   list     看现在有哪些草案（30 天没采纳会自动消失）
 *   adopt    采纳一份：变成正式梗概（可以顺手改写 summary），并记一条你的看法（L3）
 *   dismiss  不要这份：立刻删掉
 */
import { adoptDraft, dismissDraft, listDrafts } from './memory-gist-draft.js';

export const MEMORY_DRAFT_ACTIONS = Object.freeze(['list', 'adopt', 'dismiss']);

/**
 * @param {{memoryDir:string, action:string, draft_id?:string, summary?:string, why?:string, now?:number}} input
 * @returns {{ok:boolean, text:string}}
 */
export function runMemoryDraft({ memoryDir, action, draft_id = '', summary = '', why = '', now = Date.now() } = {}) {
  if (!memoryDir) return { ok: false, text: '找不到记忆目录。' };
  const act = String(action ?? '').trim();
  if (!MEMORY_DRAFT_ACTIONS.includes(act)) return { ok: false, text: `不认识的动作：${act || '(空)'}。可以用：${MEMORY_DRAFT_ACTIONS.join(' / ')}` };
  if (act === 'list') {
    const drafts = listDrafts(memoryDir, { now });
    if (!drafts.length) return { ok: true, text: '现在没有整理草案。' };
    const lines = [`有 ${drafts.length} 份整理草案（系统起草的，不是你的记忆；不采纳就当没有，30 天后自动消失）：`];
    for (const d of drafts.slice(0, 20)) {
      const days = Math.max(0, Math.ceil((Date.parse(d.expires_at) - now) / 86_400_000));
      lines.push(`- ${d.draft_id}：${d.summary}（还剩 ${days} 天）`);
    }
    lines.push('想要就 adopt（可以带上你改写过的 summary），不要就 dismiss，或者不理它。');
    return { ok: true, text: lines.join('\n') };
  }
  if (!String(draft_id ?? '').trim()) return { ok: false, text: '要给草案 id（gd_…，list 里有）。' };
  if (act === 'adopt') return adoptDraft(memoryDir, draft_id, { summary, why, now });
  return dismissDraft(memoryDir, draft_id);
}

/**
 * 独处 / 主动机会时的轻提醒（2026-12-12）：只报「还有几份草案等着」，绝不把草案正文注入提示词（守住规则 3 / G10）。
 * 现场调用 listDrafts 过可见性闸门与过期过滤；0 份返回 null。
 * @returns {{count:number, key:string, text:string} | null}
 */
export function pendingDraftsCue(memoryDir, { now = Date.now() } = {}) {
  if (!memoryDir) return null;
  const drafts = listDrafts(memoryDir, { now });
  if (!drafts.length) return null;
  const key = drafts.map((d) => d.draft_id).sort().join(',');
  return {
    count: drafts.length,
    key,
    text: `【整理草案】安静下来时替你起草了 ${drafts.length} 份第三人称整理草稿（不是你的记忆，采不采纳全由你，30 天后会自动消失；想看用 memory_draft list）。`,
  };
}
