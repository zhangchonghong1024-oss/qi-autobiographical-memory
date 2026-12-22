/**
 * 唤醒中的可选提示。只有同一次请求既被接受、又作为用户输入进入当前回合，才计入递送次数。
 * 不保存消息、日记、草案和交接正文。这里不授予整理豁免，也不改已读游标或唤醒定时器。
 */
import { createHash, randomUUID } from 'node:crypto';

// 最终派送的首个文本块应逐码元出现在同一请求的用户输入中。
// 只在进程内留摘要，不保留其中的任何材料、私聊文字或令牌。
const textKey = text => typeof text === 'string' && text.length
  ? createHash('sha256').update(text, 'utf16le').digest('hex') : '';

export const recallTextKey = textKey;
const header = '【脑海里闪过的】';
function blockKey(text) {
  if (typeof text !== 'string') return '';
  const start = text.indexOf(header);
  if (start < 0 || (start && text[start - 1] !== '\n') || start !== text.lastIndexOf(header)) return '';
  const end = text.indexOf('\n\n', start);
  return textKey(text.slice(start, end < 0 ? undefined : end));
}
function readerKey({ sessionId, key, token, dir, account, originalAccount }) {
  const values = [sessionId, key, token, dir, account, originalAccount];
  return account === originalAccount && values.every(s => typeof s === 'string' && s)
    ? textKey(JSON.stringify(values)) : '';
}

export function createWakeCueReceipts({ current, shown, now = Date.now, ttlMs = 30 * 60_000 }) {
  const waiting = new Map();
  // Only the active original owner can read this way. A new turn gets a
  // new object even if its turn number is reused. Late replies cannot bind it.
  let view;
  function clearView() {
    clearTimeout(view?.timer);
    view = undefined;
  }
  function flash(reader, line) {
    if (!view?.pages) return null;
    if (now() >= view.until) { clearView(); return null; }
    const page = view.pages.get(line);
    return page && readerKey(reader) === view.reader ? page : null;
  }
  // Freeze the choice before waiting for an HTTP body. A request already
  // in flight cannot follow a reused ordinal into the next turn.
  function captureFlash() {
    const pages = view?.pages;
    return (reader, line) => pages && pages === view?.pages ? flash(reader, line) : null;
  }
  const valid = (r) => {
    if (waiting.get(r.id) !== r) return false;
    if (now() < r.until && current(r)) return true;
    forget(r);
    return false;
  };
  function forget(r) {
    clearTimeout(r.timer);
    waiting.delete(r.id);
  }
  function settle(r) {
    if (!valid(r) || !r.accepted || !r.admitted) return;
    forget(r);
    const selected = [];
    shown(r, now(), item => { selected.push(item); });
    if (!r.view || r.view !== view || !r.reader || !r.block || !selected.length || selected.length > 5) return;
    const pages = new Map();
    for (const { id, version, line, block } of selected) {
      if (block !== r.block || !Number.isSafeInteger(line) || line < 1 || line > 5 || pages.has(line)) return;
      pages.set(line, Object.freeze({ id, version, line, epoch: r.id }));
    }
    view.reader = r.reader;
    view.until = r.until;
    view.pages = pages;
  }
  function held(kind, key) {
    let count = 0;
    for (const r of waiting.values()) {
      if (valid(r) && r.items.some((item) => item.kind === kind &&
        (item.key === key || (kind === 'recall' && item.reserved?.includes(key))))) count++;
    }
    return count;
  }
  function begin({ sessionId, key, token, dir, account, originalAccount, items, text }) {
    if (!items.length) return null;
    const r = { id: randomUUID(), sessionId, key, token, dir, items, until: now() + ttlMs };
    if (items.some(item => item.kind === 'recall')) r.recallText = textKey(text);
    if (items.filter(item => item.kind === 'recall' && !item.queryOnly).length === 1) {
      r.reader = readerKey({ sessionId, key, token, dir, account, originalAccount });
      if (r.reader) r.block = blockKey(text);
    }
    r.timer = setTimeout(() => forget(r), ttlMs);
    r.timer.unref?.();
    waiting.set(r.id, r);
    return r.id;
  }
  function response(id, accepted) {
    const r = waiting.get(id);
    if (!r) return;
    if (!accepted) return forget(r);
    r.accepted = true;
    settle(r);
  }
  function event(sessionId, frame) {
    if (frame.type === 'turn/start' || frame.type === 'turn/end') {
      if (view?.sessionId === sessionId) clearView();
      for (const r of waiting.values()) {
        if (r.sessionId !== sessionId) continue;
        r.turn = frame.type === 'turn/start' ? frame.data?.turn : undefined;
        if (!view && r.block && !r.admitted && Number.isSafeInteger(r.turn)) {
          view = { sessionId, turn: r.turn, timer: setTimeout(clearView, ttlMs) };
          view.timer.unref?.();
        }
      }
      return;
    }
    const source = frame.data?.source;
    if (frame.type !== 'user/message' || frame.surfaceOp !== 'append' || source?.kind !== 'user') return;
    // A second displayed heading (including one in a quotation) makes an
    // ordinal ambiguous. Close the shortcut even after the first receipt.
    if (view?.sessionId === sessionId && Array.isArray(frame.data?.content)) {
      const blocks = frame.data.content.filter(p => p?.type === 'text' && typeof p.text === 'string' && p.text.includes(header));
      if (blocks.length) {
        if (view.seen || blocks.length !== 1 || blocks[0] !== frame.data.content[0] || !source.rpcId) clearView();
        else { view.rpc = source.rpcId; view.seen = true; }
      }
    }
    const r = waiting.get(source.rpcId);
    if (!r || r.sessionId !== sessionId || !Number.isSafeInteger(r.turn)
      || (frame.data?.turn != null && frame.data.turn !== r.turn)) return;
    if (r.admitted) return;
    if (r.recallText !== undefined) {
      const body = frame.data?.content;
      const first = Array.isArray(body) && body[0];
      if (frame.data?.role !== 'user' || first?.type !== 'text' || !r.recallText || textKey(first.text) !== r.recallText) {
        // 本轮其他提醒有各自的核验规则。未确认的短回忆不消耗下一次机会。
        r.items = r.items.filter(item => item.kind !== 'recall');
        if (!r.items.length) return forget(r);
      } else if (view && view.sessionId === sessionId && view.turn === r.turn && view.rpc === r.id && r.block) {
        r.view = view;
      }
    }
    r.admitted = true;
    settle(r);
  }
  function reset() {
    clearView();
    for (const r of waiting.values()) forget(r);
  }
  return { held, begin, response, event, reset, flash, captureFlash };
}
