// 账号是私聊上下文的外层边界。两份状态各自携带归属，单次原子替换中途断电也能按账号重组。
// 旧读者仍从文件顶层读当前 sessions / conversations，切换角色时仍随原有两份文件一起归档。
import { createHash } from 'node:crypto';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const valid = (key) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);
const parts = ['sessions', 'social'];
const copy = (value) => JSON.parse(JSON.stringify(value));

export function accountKey(id) {
  if (!['string', 'number'].includes(typeof id) || !/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id))) return '';
  return createHash('sha256').update('qq-login/v1/' + String(id)).digest('hex');
}

// 只认桥接生成的标签。没有可靠来源的旧证据按原有保守规则处理。
export function accountScopeOf(row) {
  const value = row?.qqScope ?? row?.qq_scope ?? row?.payload?.qq_scope;
  return valid(value) ? value : '';
}

function check(part, data) {
  if (!object(data) || Object.hasOwn(data, 'qqScope') ||
      !object(data[part === 'sessions' ? 'sessions' : 'conversations'])) throw new Error('账号快照结构无效');
}

export function createAccountStore() {
  // Map 里只放未挂载的副本。启动尚未验证身份时，带归属的顶层内容也先保留在这里。
  const parked = { sessions: new Map(), social: new Map() };
  const staged = new Set();
  let original = '', last = '', active = '';
  let blocked = false;

  function stage(part, raw) {
    if (!object(raw)) throw new Error('状态文件不是对象');
    if (!Object.hasOwn(raw, 'qqScope')) {
      const field = part === 'sessions' ? 'sessions' : 'conversations';
      if (Object.hasOwn(raw, field) && !object(raw[field])) throw new Error('旧版状态字段异常');
      return raw;
    }
    const { qqScope: scope, ...data } = raw;
    if (active || !object(scope) || scope.v !== 1 || !valid(scope.active) || !valid(scope.original) ||
        !object(scope.parked) || (original && scope.original !== original)) throw new Error('账号归属标记无效');
    const bank = new Map();
    for (const [id, value] of Object.entries(scope.parked)) {
      if (!valid(id) || id === scope.active) throw new Error('账号归属重复或无效');
      check(part, value);
      bank.set(id, value);
    }
    check(part, data);
    if (part === 'social') delete data.paused; // 暂停是整个桥接的开关。
    bank.set(scope.active, data);
    // 重用同一 DSH 会话或工具令牌会绕过窗口隔离。账号内部的历史重复沿用原有修复逻辑。
    const owners = new Map();
    for (const [id, snapshot] of bank) {
      const values = part === 'sessions' ? Object.values(snapshot.sessions)
        : Object.values(snapshot.conversations).map((st) => st?.agentToken);
      for (const value of values) {
        if (!value) continue;
        if (typeof value !== 'string' || (owners.has(value) && owners.get(value) !== id)) {
          throw new Error('多个账号共用会话或令牌');
        }
        owners.set(value, id);
      }
    }
    parked[part] = bank;
    staged.add(part);
    original = scope.original;
    last = scope.active;
    return null;
  }

  // 首次升级只有未标记的旧文件时原地接管。若只完成了一份文件的升级，另一份沿用已知归属。
  function select(id, snapshot) {
    const key = accountKey(id);
    if (!key || blocked) throw new Error('无法确认账号归属');
    if (key === active) return null;
    const previous = active || last;
    const changed = !!previous && (previous !== key || staged.size !== 0);
    if (changed) {
      const live = snapshot();
      for (const part of parts) {
        if (!staged.has(part)) parked[part].set(previous, copy(live[part]));
      }
    }
    original ||= key;
    active = key;
    staged.clear();
    if (!changed) return null;
    const result = {};
    for (const part of parts) {
      result[part] = parked[part].get(key);
      parked[part].delete(key);
    }
    return result;
  }

  function encode(part, data) {
    if (blocked || staged.size) throw new Error('账号归属尚未确认，保留原文件');
    if (!active) return data;
    return { ...data, qqScope: { v: 1, active, original, parked: Object.fromEntries(parked[part]) } };
  }

  // 无归属的旧撤回只适用于接管原文件的账号。新记录永远按记录本身的归属匹配。
  function owns(scope) {
    return scope ? valid(scope) && scope === active : active === original;
  }

  return {
    stage, select, encode, owns,
    hasParkedSession(sid) {
      for (const data of parked.sessions.values()) if (Object.values(data.sessions).includes(sid)) return true;
      return false;
    },
    redactParkedTokens(remember) {
      for (const [id, data] of parked.social) {
        for (const [key, st] of Object.entries(data.conversations)) {
          if (st?.agentToken) remember(key, st.agentToken, id);
        }
      }
    },
    get active() { return active; },
    get original() { return original; },
    get writable() { return !blocked && !staged.size; },
    block() { blocked = true; },
    clearParked() { for (const part of parts) parked[part].clear(); },
  };
}

export function confirmed(store, self, verified, health) {
  return !!store.active && store.writable && !!verified && verified === self &&
    health.connected === true && health.accountOnline !== false;
}
