// QQ 消息号可以是负数。get_msg 需要 Number，转换前先排除精度损失和类型强转。
export function privateMessageId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const id = String(value);
  return /^-?[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}

const matches = (value, id) => (typeof value === 'number' || typeof value === 'string') && String(value) === id;
const present = (value) => value != null;

// get_msg 必须同时给出消息号、类型、发送人与私聊对象。附加响应可省略字段，但不得相互矛盾。
export function checkPrivateContext(data, { messageId, self, peer }, { supplemental = false } = {}) {
  const expected = privateMessageId(messageId);
  const ids = [data?.message_id, data?.messageId].filter(present);
  if (!expected || (!supplemental && data?.message_id == null) ||
      ids.some((id) => privateMessageId(id) !== expected)) return 'id_mismatch';
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'identity_missing';
  if ([data.message_type, data.messageType].some((type) => type != null && type !== 'private') ||
      data.group_id != null || data.groupId != null) return 'session_mismatch';
  if (!self || !peer || (!supplemental && !(data.message_type || data.messageType))) return 'identity_missing';
  const sender = [data.sender?.user_id, data.sender?.userId].filter(present);
  const user = [data.user_id, data.userId].filter(present);
  const target = [data.target_id, data.targetId, data.peer_id, data.peerId].filter(present);
  if (sender.some((id) => !matches(id, self)) || [data.self_id, data.selfId].filter(present).some((id) => !matches(id, self)) ||
      user.some((id) => !matches(id, self) && !matches(id, peer)) ||
      target.some((id) => !matches(id, peer))) return 'session_mismatch';
  if (new Set(user.map(String)).size > 1) return 'session_mismatch';
  if (supplemental) return 'matched';
  // 有些网关用 user_id 表示发送人，有些用它表示会话对象。不能把一项当作两份证据。
  if (!sender.length || (!target.length && !user.some((id) => matches(id, peer)))) return 'identity_missing';
  return 'matched';
}
