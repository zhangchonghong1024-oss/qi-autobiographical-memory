/**
 * memory_extended 工具（记忆 v2.1 收尾，2026-12-05）——登记「记在外面、但算我记忆的一部分」的东西。
 * 单独成文件的原因同 memory-sovereignty-tool.js：mcp-host 一 import 就连 stdio，测试没法调。
 * 所有写入硬编码 origin: 'her'（参数里没有 origin）。
 *
 *   add      登记一份：本机文件（path）或链接（url），起个名字、写句备注、可连上几段经历
 *   link     把一份外部记忆和一段经历连起来
 *   verify   核对外面那份还在不在、变没变（只比大小和哈希）；accept: true 表示「变化我认了」
 *   retire   不再算进记忆（不删，只是不再出现）
 *   list     看现在登记了哪些
 */
import path from 'node:path';

import {
  EXTENDED_FILE, EXTENDED_KINDS, linkExtendedRef, readExtendedRefs, registerExtendedRef, retireExtendedRef, verifyExtendedRef, visibleExtendedRefs,
} from './memory-extended.js';
import { loadSovereigntyForMemoryDir } from './memory-sovereignty.js';

export const EXTENDED_ACTIONS = Object.freeze(['add', 'link', 'verify', 'retire', 'list']);
const OWN_CONTEXT = Object.freeze({ channel: 'internal', origin: 'system' });
const STATE_LABEL = Object.freeze({ same: '没变', changed: '变了（和登记时不一样）', missing: '找不到了', accepted: '变化已记下', link: '是链接，不核对' });

function clean(message) {
  return String(message ?? '').replace(/^(registerExtendedRef|linkExtendedRef)：/, '');
}

/**
 * @param {{memoryDir:string, action:string, ref_id?:string, title?:string, path?:string, url?:string, kind?:string, note?:string,
 *          linked_trace_ids?:string[], trace_id?:string, private?:boolean, tags?:string[], accept?:boolean}} input
 */
export function runMemoryExtended(input = {}) {
  const dir = String(input.memoryDir ?? '');
  const action = String(input.action ?? '').trim();
  if (!dir) return { ok: false, text: '找不到记忆目录。' };
  if (!EXTENDED_ACTIONS.includes(action)) return { ok: false, text: `不认识的动作：${action || '(空)'}。可以用：${EXTENDED_ACTIONS.join(' / ')}` };
  const file = path.join(dir, EXTENDED_FILE);
  try {
    if (action === 'add') {
      const ref = registerExtendedRef(file, {
        origin: 'her', title: input.title ?? '', path: input.path ?? '', url: input.url ?? '', kind: input.kind || 'note', note: input.note ?? '',
        linked_trace_ids: input.linked_trace_ids ?? [], privacy_domain: input.private === true ? 'private_self' : '', tags: input.tags ?? [],
      });
      return {
        ok: true, ref,
        text: `记下了：「${ref.title}」（${ref.locator.type === 'url' ? '链接' : '文件'}）${ref.privacy_domain === 'private_self' ? ' · 只在你自己的时间出现' : ''}`
          + `${ref.linked_trace_ids.length ? ` · 连着 ${ref.linked_trace_ids.length} 段经历` : ''}\n（id：${ref.ref_id}）`,
      };
    }
    if (action === 'link') {
      const ref = linkExtendedRef(file, { origin: 'her', ref_id: input.ref_id, trace_id: input.trace_id });
      return { ok: true, ref, text: `连上了：「${ref.title}」现在连着 ${ref.linked_trace_ids.length} 段经历。` };
    }
    if (action === 'verify') {
      const ids = input.ref_id ? [String(input.ref_id)] : [...readExtendedRefs(file).latest.values()].filter((r) => r.status === 'active').map((r) => r.ref_id);
      if (!ids.length) return { ok: true, text: '还没登记过外部记忆。' };
      const lines = [];
      for (const id of ids.slice(0, 30)) {
        const out = verifyExtendedRef(file, { ref_id: id, origin: 'her', accept: input.accept === true && Boolean(input.ref_id) });
        lines.push(`- 「${out.ref.title}」：${STATE_LABEL[out.state] ?? out.state}`);
      }
      return { ok: true, text: lines.join('\n') };
    }
    if (action === 'retire') {
      const ref = retireExtendedRef(file, { origin: 'her', ref_id: input.ref_id });
      return { ok: true, ref, text: `「${ref.title}」不再算进记忆了（登记还在，想恢复就重新 add）。` };
    }
  } catch (error) {
    return { ok: false, text: `没做成：${clean(error?.message ?? error)}` };
  }
  const refs = visibleExtendedRefs(file, { sovereigntyState: loadSovereigntyForMemoryDir(dir), context: OWN_CONTEXT });
  if (!refs.length) return { ok: true, text: '还没登记过外部记忆。你常用、信得过的笔记 / 清单 / 文件，可以 add 进来，以后翻记忆时会一起想起。' };
  return {
    ok: true,
    refs,
    text: [`登记了 ${refs.length} 份：`, ...refs.slice(0, 40).map((r) => `- 「${r.title}」${r.kind !== 'note' ? `（${r.kind}）` : ''}：${r.locator.value}${r.note ? ` · ${r.note}` : ''}`
      + `${r.privacy_domain === 'private_self' ? ' · 私密' : ''}${r.linked_trace_ids.length ? ` · 连着 ${r.linked_trace_ids.length} 段经历` : ''}  · id:${r.ref_id}`)].join('\n'),
  };
}

export { EXTENDED_KINDS };
