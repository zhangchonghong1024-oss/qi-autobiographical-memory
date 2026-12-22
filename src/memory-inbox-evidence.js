/**
 * 主人私聊的主动查证。调用方先核角色、会话与权限，交付前再核同一批材料。
 * 原迹切句最多保留 600 个 UTF-16 单元。这里从收件读回已存的完整文字，
 * 不从摘要补尾，不带出账号和平台编号，不证明执笔、认同、已读或实际履行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { hash } from 'node:crypto';
import { accountKey, accountScopeOf } from './qq-account-scope.js';
import { dialogueReceipts, readInboxJournal, receiptAttribution, receiptRefs, recordedReceipt } from './memory-inbox.js';
import { inboxAuthor, rawOnlyMessage, registeredFieldsForLayer, tapePrivacyDomainOf,
  validStoredReplies } from './memory-tape-fields.js';
import { createVisibilityGate, DEFAULT_VISIBILITY_CONTEXT, loadSovereigntyForMemoryDir,
  receiptVersion, referencedBubbles, visibilityStateCurrent } from './memory-sovereignty.js';
import { computeTextHash, readVersionedFile, OWNER_REPLY_MS, traceTurnLayout } from './memory-trace.js';
import { dialogueProof, visitHiddenSources } from './memory-source-cache.js';
import { neighborWindowMs, acrossPool, entryChecks } from './autobiography/revisit.mjs';
import { speechPlan, contextRadius } from './autobiography/recall.mjs';
import { meaningFilter } from './autobiography/meaning.mjs';
import { windowReader } from './autobiography/shared.mjs';
import { sliceHead } from './safe-text.js';
import { SECRET_TOKEN_RE, SENSITIVE_RE } from './sensitive.js';

const fields = registeredFieldsForLayer('inbox');
const secret = new RegExp(SECRET_TOKEN_RE.source);
const validAccount = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const messageNumber = value => (typeof value === 'string' || Number.isSafeInteger(value)) &&
  /^-?[1-9]\d{0,15}$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? String(value) : '';
const failure = (code, error, hint) => ({ ok: false, code, error, hint });
const changed = () => failure('INBOX_CHANGED', '收件或权限已变，未交出原句。', '请重新核对会话并从头查。');

function complete(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4000 || !text.isWellFormed() ||
      text.includes('\ufffd') || SENSITIVE_RE.test(text) || secret.test(text)) return false;
  // 旧写者有时只留下省略号。保守放弃长尾不明、含脱敏占位或媒体代称的收件。
  if (/[【\[]\s*(?:引用|回复|节选|CQ:reply)|^\s*>/imu.test(text)) return false;
  return !/^\s*\/|\*{3}|\[[^\]\n]{0,20}已隐藏\]|（链接已省略）|\[(?:图片|表情|转发消息|拍一拍|媒体|语音|动画表情|商城表情|视频|文件)[^\]\n]{0,40}\]/u.test(text) &&
    !(text.length >= 100 && text.trimEnd().endsWith('…'));
}

function eligible(row, peer, account, originalAccount, senderOf) {
  if (row.platform !== 'qq' || (row.kind !== undefined && row.kind !== 'private') ||
      (row.private !== undefined && row.private !== true) || row.groupName || row.media !== undefined ||
      (row.eventKind !== undefined && row.eventKind !== 'message') || row.original_text_hash !== undefined ||
      Object.keys(row).some(k => !fields.has(k)) || rawOnlyMessage(row) ||
      tapePrivacyDomainOf(row) !== 'shared_with_owner' || !complete(row.text)) return false;
  if (row.qqScope === undefined ? account !== originalAccount : row.qqScope !== account) return false;
  const sender = senderOf(row.senderId);
  if (!sender || typeof row.isSelf !== 'boolean' || row.isOwner !== !row.isSelf) return false;
  return inboxAuthor(row) === 'self' ? sender === account : String(row.senderId) === peer;
}

// 主权门已保护消息号和核实过的旧指针。仅记下整段编号的历史决定还须往回核对
// 该段的收件指针和无号气泡。不能因相邻一句被撤回就将余下每句也宣布撤回。
function protectedSources(dir, gate, key, account) {
  const { state } = gate;
  const ids = new Set(state.purgedIds);
  for (const [id, rule] of state.targets) if (rule.shielded) ids.add(id);
  if (!ids.size) return () => false;
  const messages = new Set(), hashes = new Set(), pointers = new Set();
  const byLine = new Map();
  const held = text => {
    const body = text.normalize('NFC').trim();
    if (hashes.has(computeTextHash(body))) return true;
    if (!body.includes('\n')) return false;
    // 旧卡拼接若干气泡。按完整行边界核连续多行，避免枚举所有子串。
    return byLine.get(body.split('\n', 1)[0])?.some(source => source.includes('\n' + body + '\n'));
  };
  const collect = r => {
    if (![r.id, r.trace_id, r.sourceId].some(id => ids.has(id))) return;
    const scope = accountScopeOf(r), conversation = r.conversationKey || r.payload?.conversation_key;
    if ((scope && scope !== account) || (conversation && conversation !== key)) return;
    for (const ref of r.evidence_refs ?? []) pointers.add(ref);
    for (const ref of r.messageRefs ?? r.payload?.turns ?? []) {
      const id = messageNumber(ref.message_id);
      if (id) messages.add(id);
      else if (ref.ref) pointers.add(ref.ref);
      else if (ref.text_hash) hashes.add(ref.text_hash);
    }
    const id = messageNumber(r.messageId ?? r.message_id);
    if (id) messages.add(id);
    if (!r.payload) {
      // 早期整卡有时只标了问题编号，回话没有对应指针。
      const hold = text => {
        if (!text) return;
        hashes.add(computeTextHash(text));
        const body = text.normalize('NFC').trim();
        const padded = '\n' + body + '\n';
        for (const part of new Set(body.split('\n'))) {
          hashes.add(computeTextHash(part));
          if (!byLine.has(part)) byLine.set(part, []);
          byLine.get(part).push(padded);
        }
      };
      // A new numbered bubble may have been appended to an unnumbered old
      // fragment. Trust the individual references only if they cover the body.
      const covered = text => text && referencedBubbles(r, text.split('\n'));
      if (r.source === 'qq-self' || r.isSelf) {
        if (!covered(r.text)) hold(r.text);
      } else if (!id && !(messageNumber(r.messageRefs?.[0]?.message_id) &&
          r.messageRefs[0].text_hash === computeTextHash(r.text))) hold(r.text);
      if (!covered(r.botReply)) hold(r.botReply);
    }
  };
  const card = path.join(dir, 'memory-card.json');
  if (fs.existsSync(card)) {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readVersionedFile(card)));
    for (const row of data.records ?? []) collect(row);
  }
  for (const [file, kind] of [['memory-card-full.jsonl', 'archive'], ['traces.jsonl', 'trace']]) {
    if (!visitHiddenSources(path.join(dir, file), kind, gate, DEFAULT_VISIBILITY_CONTEXT, collect)) {
      throw new Error('未核清收件来源');
    }
  }
  return (row, id) => messages.has(id) || (pointers.size && receiptRefs(row).some(ref => pointers.has(ref))) ||
    (hashes.size && (held(row.text) || (row.text.length > 600 && (
      held(row.text.slice(0, 600)) || held(sliceHead(row.text, 600)) || held(sliceHead(row.text, 600) + '…')
    ))));
}

function evidenceId(row, key, account) {
  return 'in_' + hash('sha256', JSON.stringify([
    'inbox-evidence-v1', account, key, receiptRefs(row)[0],
  ])).slice(0, 32);
}

// Retain the full ranking population or prove an omitted row cannot
// match or contribute as a neighbor. Always keep every potential parent.
// All filters are applied again by the core except literal matches for
// date counts, where retaining any text after this scan is unnecessary.
function selectRows(q, key, account, pageEnd) {
  if (!q) return null;
  // Same words, filters, chronology and ranking as a short question.
  if (q.mode === 'retell') q = { ...q, mode: 'revisit' };
  if (q.mode === 'timeline' && q.id && q.direction)
    return { direction: q.direction, bounded: true, test: row => evidenceId(row, key, account) === q.id };
  if (q.mode === 'context' || (q.mode === 'timeline' && q.id))
    return { context: true, test: row => evidenceId(row, key, account) === q.id };
  if (q.mode === 'timeline' && q.cues) {
    // The whole authorized dated interval is needed. A speaker filter or a
    // row without a cue must not make two distant entries look adjacent.
    const start = q.from ? Date.parse(q.from) : -Infinity;
    const end = q.to ? Date.parse(q.to) : Infinity;
    return { bounded: true, test: (_, at) => at >= start && at <= end };
  }
  if (q.mode === 'reflect') {
    if (q.sharedText) {
      // Only an already verified body reaches here. This is a prefilter,
      // never a substitute for readSharedText on the authorized projection.
      const test = windowReader(q.selectedBody, q.sharedText);
      const chosen = q.refs[0].split('.')[1];
      return { bounded: true, test: row => test.accepts(row.text) ||
        (test.empty && evidenceId(row, key, account) === chosen) };
    }
    // Fetch the whole selected set and every potential literal witness, not a
    // relevance-ranked page. collectRows includes their explicit reply chains.
    const wanted = new Set(q.refs.map(ref => ref.split('.')[1]));
    return { bounded: true, test: row => {
      if (q.separately ? q.checks.some(w => row.text.includes(w)) : q.checks?.every(w => row.text.includes(w)))
        return true;
      return wanted.has(evidenceId(row, key, account));
    } };
  }
  if (q.mode === 'basis' || q.mode === 'verify') {
    const wanted = new Set(q.mode === 'basis' ? [q.id] : q.refs.map(ref => ref.split('.')[1]));
    // A long scan can check millions of references to locate one original.
    // Only reuse facts checked by collectRows. Keep legacy records on the
    // general path and rebuild every candidate from the journal before use.
    const prefix = JSON.stringify(['inbox-evidence-v1', account, key]).slice(0, -1) + ',';
    return { test(row, at) {
      if (row.qqScope !== account || typeof row.at !== 'string' || !Number.isSafeInteger(at))
        return wanted.has(evidenceId(row, key, account));
      const ref = recordedReceipt(row, at, account);
      return wanted.has('in_' + hash('sha256', prefix + JSON.stringify(ref) + ']').slice(0, 32));
    } };
  }
  const parts = q.parts ?? [q];
  if (!parts.every(p => ['find', 'calendar', 'timeline', 'revisit', 'explore', 'meaning', 'statements', 'weigh'].includes(p.mode))) return null;
  const lexical = p => p.mode === 'revisit' || p.mode === 'explore';
  const wide = parts.some(p => lexical(p) && !p.from && !p.to && !p.speaker && p.kind !== 'judgment');
  if (wide && (!Number.isSafeInteger(pageEnd) || pageEnd < 1)) return null;
  const counts = q.mode === 'calendar' && q.unit !== 'entry';
  const literal = q.mode === 'find' && Number.isSafeInteger(pageEnd) && pageEnd > 0
    ? { take: pageEnd, all: (1 << q.cues.length) - 1,
        mask: text => q.cues.reduce((bits, w, i) => text.includes(w) ? bits | (1 << i) : bits, 0) } : null;
  const queries = parts.map(p => {
    // Retell plans are normalized to revisit above. Apply the recording
    // boundary before computing any lexical background or page counts.
    const after = (p.mode === 'meaning' || p.mode === 'revisit') && p.recordedAfter !== undefined ?
      Date.parse(p.recordedAfter) : -Infinity;
    if (Number.isNaN(after)) throw new Error('Invalid lower bound');
    const low = p.from ? Date.parse(p.from) : -Infinity;
    const high = p.to ? Date.parse(p.to) : Infinity;
    const words = p.cues ? [...p.cues] : [];
    return (row, t, event) => {
      if (t <= after) return false;
      if (p.kind === 'judgment' || (p.speaker && p.speaker !== (row.isSelf ? 'self' : 'other'))) return false;
      if (p.clock || p.from || p.to) {
        const time = p.clock === 'recorded' ? t : event;
        if (time === null || time < low || time > high) return false;
      }
      // A find hit may share words with its explicit parent. At least
      // one literal must still be present on the matched speech itself.
      // A paraphrase need not share a single word with the query.
      if (p.mode === 'meaning' || p.mode === 'statements' || p.mode === 'weigh' || lexical(p) || literal) return true;
      if (p.mode === 'find') return words.some(w => row.text.includes(w));
      return words.every(w => row.text.includes(w));
    };
  });
  // A meaning query may specify exact words or a later change marker.
  // Screen one body at a time. Never combine a reply with its parent.
  // Closure can retain extra ancestors, but cannot give them another vote.
  if (q.mode === 'meaning' && (q.checks || q.changeWords)) {
    const gate = meaningFilter(q.checks, q.changeWords, q.cues?.[0]);
    return {
      bounded: true, meaningScan: true,
      check(row, item, knownMask) {
        item.mask = queries[0](row, item.recordedAt, item.occurredAt) ?
          knownMask ?? gate.measure(row.text) : undefined;
        item.selected = gate.accepts(item.mask);
      },
      summarize(rows) {
        const counter = gate.counter();
        for (const item of rows) counter.add(item.mask);
        return { meaning: counter.report() };
      },
    };
  }
  // A referenced parent can supply all of the topic in an explicit answer.
  // Preserve the candidate, and leave closure and exact wording to the reader.
  if (q.mode === 'statements' && q.checks) {
    return { bounded: true, check(row, node) {
      node.selected = queries[0](row, node.recordedAt, node.occurredAt) &&
        (node.replies.length > 0 || q.checks.every(word => row.text.includes(word)));
    } };
  }
  // Body checks have one tier. They can be evaluated before hydration,
  // but selection and counts are final only after the whole ancestry is
  // authorized. Use check() so a letter can resolve its own cue first.
  if ((q.sameEntry || q.verbatim) && Number.isSafeInteger(pageEnd) && pageEnd > 0) {
    const test = q.verbatim ? { matches: row => row.text === q.cues[0] } : entryChecks(q.cues[0], q.checks);
    return { checked: { take: pageEnd, all: 1 }, check(row, node) {
      node.selected = queries[0](row, node.recordedAt, node.occurredAt) && test.matches(row);
      node.mask = node.selected ? 1 : 0;
    } };
  }
  // A complete ranking still needs its full population. For wide searches
  // retain the lengths and term incidence of unranked speech too. Only
  // the final authorized population can be added to a term count.
  if (wide) {
    const measured = speechPlan(parts);
    const neighbors = [];
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].mode === 'revisit') neighbors.push(1 << i);
    }
    return { neighbors, repeat: () => measured.canRepeat(pageEnd) && { take: pageEnd, explore: q.mode === 'explore' },
      check(row, item) {
        item.mask = item.hits = 0;
        for (let i = 0; i < parts.length; i++) {
          if (!queries[i](row, item.recordedAt, item.occurredAt)) continue;
          if (lexical(parts[i])) item.mask |= 1 << i;
          else item.selected = true;
        }
        if (item.mask) {
          measured.measure(row, item);
          if (item.hits) item.selected = true;
        }
      },
      summarize(rows) {
        const stats = measured.summarize(rows);
        if (q.across) {
          // An omitted row without a matching word can still witness a
          // tie between two distant hits. Keep only those times, within
          // the single eligible population. Never change ordinary episodes.
          const ties = [];
          let previous;
          for (const row of rows) if (row.mask & 1) {
            const t = row.recordedAt;
            if (previous === t && ties.at(-1) !== t) ties.push(t);
            previous = t;
          }
          if (ties.length) stats[0].ties = ties;
        }
        return stats;
      } };
  }
  return { counts, literal, bounded: ['meaning', 'statements', 'weigh'].includes(q.mode),
    test: (row, t, event) => queries.some(f => f(row, t, event)) };
}

function entryAt(values, i) {
  return typeof values[i] === 'string' ? JSON.parse(values[i]) : values[i];
}

// Single-query exact search. A row can contain all terms, or contribute
// some along a single explicit reply. A parent that already contains them
// all cannot produce an extra two-line hit. Original inbox rows have no
// judgment cues or revisions. Retain the first K per tier and ALL ties at
// its boundary. Later merging notes can only push a speech result down.
function limitLiteral(rows, claims, plan) {
  const { all, take } = plan.literal ?? plan.checked;
  const counts = [0, 0], last = [undefined, undefined];
  for (let i = rows.length - 1; i >= 0; i--) {
    const node = rows[i];
    if (!node.selected) { node.mask = 0; continue; }
    const tier = node.mask === all ? 0 : 1;
    if (tier) {
      const prior = node.replies.length === 1 && claims.get(node.replies[0]);
      if (!prior || prior.mask === all || (prior.mask | node.mask) !== all) {
        node.selected = false;
        node.mask = 0;
        continue;
      }
    }
    // Parents strictly precede the child. Their masks are untouched at
    // this point, including parents outside the requested time or speaker.
    if (++counts[tier] <= take) last[tier] = node.recordedAt;
    else if (last[tier] !== node.recordedAt) node.selected = false;
  }
}

// Every result needs local words or a one-hop neighbor with local
// words. Keep the adjacent two eligible rows on each side plus one
// tie witness, separately per question. Extra rows across a break are
// harmless: segment ids are assigned on the unpruned time line below.
function includeNeighbors(rows, claims, bit) {
  let a, b, c, lead;
  for (const node of rows) {
    if (!(node.mask & bit)) continue;
    const t = node.recordedAt;
    if (node.hits & bit) {
      if (a && t - a.recordedAt <= neighborWindowMs) a.selected = true;
      if (b && t - b.recordedAt <= neighborWindowMs) b.selected = true;
      if (c && c.recordedAt === b.recordedAt && b.selected) c.selected = true;
      lead = node;
    } else if (lead && t - lead.recordedAt <= neighborWindowMs) {
      if (lead !== c || t === a.recordedAt) node.selected = true;
      if (lead === c) lead = undefined;
    }
    // An explicit child can be very far away. The inverse direction
    // is covered by the complete ancestor pass, including multi-quotes.
    if (node.replies.length === 1 && (claims.get(node.replies[0]).hits & bit)) node.selected = true;
    c = b;
    b = a;
    a = node;
  }
}

// Certify that K newer matches have the exact same score before
// omitting a hit from this page. All lines, including unselected ones,
// have already passed the current rights, duplicate and ancestry checks.
function limitRepeated(rows, claims, { take, explore }) {
  if (explore) {
    const seen = new Map();
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (!row.shape) continue;
      if (!seen.has(row.shape)) seen.set(row.shape, { n: 0 });
      const recent = seen.get(row.shape);
      if (++recent.n <= take) recent.time = row.recordedAt;
      else if (row.recordedAt !== recent.time) row.selected = false;
    }
    return;
  }
  // For neighborhood ranking compare closed blocks only. A temporal
  // boundary is a gap larger than the full window. Short explicit
  // links join blocks, longer and multiple links disqualify BOTH ends.
  const max = 16;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    row.order = i;
    for (const id of row.replies) {
      const parent = claims.get(id);
      if (row.replies.length > 1 || i - parent.order >= max) row.shape = parent.shape = undefined;
    }
  }
  const seen = new Map();
  for (let end = rows.length, i; end; end = i) {
    let low = end - 1, key = '', eligible = true;
    i = end;
    do {
      const row = rows[--i], t = row.recordedAt;
      const prev = i && t - rows[i - 1].recordedAt <= neighborWindowMs;
      const prevTwo = i >= 2 && t - rows[i - 2].recordedAt <= neighborWindowMs;
      if (prev) low = Math.min(low, i - 1);
      const distance = row.replies.length === 1 ? i - claims.get(row.replies[0]).order : 0;
      if (distance && distance < max) low = Math.min(low, i - distance);
      if (!row.shape || end - i > max || (prev && t === rows[i - 1].recordedAt)) eligible = false;
      if (eligible) key += String.fromCharCode(row.shape.id, distance, (prev ? 1 : 0) + (prevTwo ? 2 : 0));
    } while (i > low);
    if (!eligible) continue;
    // Equal blocks agree on every participant, order, reply edge, and
    // which first and second neighbors are in range. No tie straddles
    // two blocks. Dropping a whole block cannot create new neighbors.
    const n = seen.get(key) || 0;
    if (n >= take) {
      for (let j = i; j < end; j++) rows[j].selected = false;
    } else if (n || seen.size < 16384) seen.set(key, n + 1);
  }
}

// Compact nodes are in strictly increasing parent order. A reverse pass
// marks ALL ancestors of the selected entries. Hydrate just these nodes,
// once per month, from the original lines or the byte-verified stream.
// Nothing from this second pass is returned until the final rights check.
function materialize(rows, claims, key, account, plan) {
  // One extra row on either side witnesses an ambiguous time at the
  // boundary. A gap in the full chronology cannot bring a more distant
  // row back into this segment. Ancestors are still loaded for validation.
  if (plan.sourceWindow) {
    // The anchor could be anywhere on an attached reply. The owner card
    // can lie up to one reply radius from it, the far end a second radius.
    // Keep all rivals, including same-time bubbles. These are candidates
    // only. The receipt and each complete card are checked separately.
    const at = rows.find(r => r.selected)?.recordedAt;
    if (at !== undefined) for (const r of rows) {
      if (Math.abs(r.recordedAt - at) <= plan.sourceWindow) r.selected = true;
    }
  }
  if (plan.direction) {
    // Include every tie at BOTH boundaries. The core checks continuity
    // on the same projection. A reply's ancestors are still needed below.
    const at = rows.find(r => r.selected)?.recordedAt;
    if (at !== undefined) for (const r of rows) {
      const distance = plan.direction === 'before' ? at - r.recordedAt : r.recordedAt - at;
      if (distance >= 0 && distance <= neighborWindowMs) r.selected = true;
    }
  }
  if (plan.context) {
    const i = rows.findIndex(r => r.selected);
    if (i >= 0) {
      const end = Math.min(rows.length - 1, i + contextRadius + 1);
      for (let j = Math.max(0, i - contextRadius - 1); j <= end; j++) rows[j].selected = true;
    }
  }
  if (plan.literal || plan.checked) limitLiteral(rows, claims, plan);
  if (plan.neighbors) for (const bit of plan.neighbors) includeNeighbors(rows, claims, bit);
  const repeated = plan.repeat?.();
  if (repeated) limitRepeated(rows, claims, repeated);
  for (let i = rows.length - 1; i >= 0; i--) {
    const node = rows[i];
    if (node.selected) for (const ref of node.replies) claims.get(ref).selected = true;
  }
  // Check only fully authorized evidence, including necessary ancestors,
  // before rereading the text. Over budget never means a partial recall.
  if (plan.bounded) {
    let total = 0, chars = 0;
    for (const node of rows) if (node.selected) {
      if (++total > 32768 || (chars += node.units) > 2_000_000) {
        plan.overBudget = true;
        return [];
      }
    }
  }
  const groups = new Map();
  for (const node of rows) if (node.selected) {
    const stream = node.stream;
    if (!groups.has(stream)) groups.set(stream, []);
    groups.get(stream).push(node);
  }
  // Some later-ranked hits have been pulled back in as necessary ancestors.
  // Count only omitted hits after closing the set under explicit references.
  if (plan.literal || plan.checked) plan.omitted = rows.reduce((n, item) => n + (!item.selected && item.mask ? 1 : 0), 0);
  if (repeated) plan.omitted = rows.reduce((n, item) => n + (!item.selected && item.hits ? 1 : 0), 0);
  if (plan.summarize) plan.background = plan.summarize(rows);
  for (const [stream, batch] of groups) {
    const values = stream.values ?? stream.loadEvents();
    for (const node of batch) {
      const row = entryAt(values, node.pos);
      node.full = evidence(row, key, account);
      if (plan.link) plan.link(row, node.full);
    }
  }
  const result = [];
  for (const node of rows) if (node.selected) {
    const { replies, full } = node;
    if (replies.length === 1) full.replyTo = claims.get(replies[0]).full.id;
    else if (replies.length) full.quotes = replies.map(n => claims.get(n).full.id);
    result.push(full);
  }
  return result;
}

function platformTime(row, t) {
  // 平台秒数不作入库时间，晚于入库也不采信。
  const sec = row.platformTimeSec;
  return !row.isSelf && Number.isSafeInteger(sec) && sec > 0 && sec < 1e10 && sec * 1000 <= t
    ? sec * 1000 : null;
}

function evidence(row, key, account) {
  const recordedAt = new Date(row.at).toISOString();
  const event = platformTime(row, Date.parse(recordedAt));
  const occurredAt = event === null ? null : new Date(event).toISOString();
  const id = evidenceId(row, key, account);
  return { id, text: row.text, speaker: row.isSelf ? 'self' : 'other', recordedAt, occurredAt, source: 'inbox',
    ...(row.qqScope === undefined && { legacyScope: true }),
    ...(row.platformTimeSec !== undefined && !occurredAt && { timeUnverified: true }),
    // rawOnlyMessage checked the exact enum and replay boolean. Copy no raw metadata.
    ...(row.qqSend && { dispatch: { via: row.qqSend.via, replayed: row.qqSend.replayed } }) };
}

// The group boundaries belong to the entire authorized chronology. An
// excluded speaker or date must not erase the break caused by a relay. A
// late delivery or replay disables proximity for its whole tied instant.
function markEpisodes(rows, breaks, compact) {
  let segment = 's0';
  for (let i = 0; i < rows.length;) {
    const t = rows[i].recordedAt, start = i;
    let timed = true;
    do {
      if (breaks.has(rows[i])) timed = false;
      i++;
    } while (i < rows.length && rows[i].recordedAt === t);
    if (!timed) { segment = 's' + i; continue; }
    for (let j = start; j < i; j++) {
      const r = compact ? rows[j].full : rows[j];
      if (r) r.episode = segment;
    }
  }
}

// The question in a receipt-backed retelling is unavailable until the
// record and its entire ancestry have been checked. Reuse this call's
// authorized timeline, NOT a second journal or an index from a prior query.
// Only the resolved cue may select a time window. Do not reuse the first
// selection: ancestors of the letters have no automatic ranking privilege.
function selectLetterWindow(rows, claims, key, account, breaks, plan) {
  const origins = materialize(rows, claims, key, account, plan);
  if (plan.overBudget) return;
  const request = plan.letter.resolve(origins);
  if (!request) throw new Error('Unresolved origin');
  const { through, query } = request;
  if (through === null) { rows.length = 0; return; }
  const openEnd = ['meaning', 'retell'].includes(query.mode) && query.recordedAfter !== undefined && through === Infinity;
  if ((!openEnd && !Number.isSafeInteger(through)) ||
      !['retell', 'meaning', 'statements', 'weigh'].includes(query.mode)) throw new Error('Missing time bound');
  while (rows.length && rows.at(-1).recordedAt > through) rows.pop();
  const next = selectRows(query, key, account, plan.pageEnd);
  // This call only. The first scan can test exact words and the presence
  // of a change marker before the letter is known. Re-evaluate all dates
  // and speakers here. Only a possible shared-phrase hit needs text again.
  const early = plan.early;
  if (early && (query.mode !== 'meaning' ||
      early.key !== JSON.stringify([query.checks, query.changeWords]))) throw new Error('Changed filter');
  const pending = new Map();
  function measure(node, text, knownMask) {
    const row = { text, isSelf: node.speaker === 'self' };
    if (next.check) {
      next.check(row, node, knownMask);
      if (breaks?.has(node)) node.shape = undefined;
    } else node.selected = next.test(row, node.recordedAt, node.occurredAt);
  }
  for (const node of rows) {
    const cached = early && !early.needsBody(node.mask) ? node.mask : undefined;
    const text = node.full?.text ?? node.pending;
    if (node.pending !== undefined) node.pending = undefined;
    node.selected = false;
    node.full = null;
    if (cached !== undefined || text !== undefined || !next.check) measure(node, text, cached);
    else {
      if (!pending.has(node.stream)) pending.set(node.stream, []);
      pending.get(node.stream).push(node);
    }
  }
  for (const [stream, batch] of pending) {
    const values = stream.values ?? stream.loadEvents();
    for (const node of batch) measure(node, entryAt(values, node.pos).text);
  }
  Object.assign(plan, next);
}

function collectRows(dir, key, account, originalAccount, gate, through, plan, nearby) {
  const peer = key.slice(8);
  const protectedRow = protectedSources(dir, gate, key, account);
  const { streams } = readInboxJournal({ dir, inbox: path.join(dir, 'memory-inbox.jsonl') }, { heads: false, portable: true, evidenceOnly: true });
  // A judgment-only lookup still validates every monthly file, including its
  // calendar and content stamp. No message can be an ancestor of a note here.
  if (through === null) {
    for (const stream of streams) if (!stream.values) stream.load();
    return [];
  }
  // Reuse only the exact, typed sender key for this one authorized read.
  // Every line still passes the role, account, visibility and reply checks.
  const senders = new Map();
  const senderOf = id => {
    if (senders.has(id)) return senders.get(id);
    const key = accountKey(id);
    if (key && senders.size < 4) senders.set(id, key);
    return key;
  };
  const claims = new Map(), candidates = [], unnamed = new Map();
  // Most meaning scans retain only a tiny fraction of the archive. Put
  // claim information on the same short-lived node as its word mask so
  // there is no second object to allocate and sort for every utterance.
  const compact = !!(plan?.early || plan?.meaningScan);
  const breaks = nearby ? new WeakSet() : null;
  // A bounded working set of short lines avoids a second full decode.
  // Larger lines are revisited by byte-checked stream and position.
  let pending = plan?.letter ? 16 * 1024 * 1024 : 0;
  const none = [];
  for (const stream of streams) {
    // Closed months are already parsed to check dates and tape fields.
    // Overlapping active files keep exact original lines for rotation dedup.
    const values = stream.values ?? stream.loadEvents();
    for (let pos = 0; pos < values.length; pos++) {
      const row = entryAt(values, pos);
      if (row.conversationKey !== key || (validAccount(row.qqScope) && row.qqScope !== account)) continue;
      const reserved = plan?.dependencies?.reserve(row, stream, pos);
      const id = messageNumber(row.messageId);
      // 另一行带同号但字段损坏、撤回、截断或被屏蔽，也不准将本行当作唯一来源。
      const primary = id || messageNumber(typeof row.messageId === 'string' ? row.messageId.trim() : '');
      const alias = messageNumber(typeof row.message_id === 'string' ? row.message_id.trim() : row.message_id);
      if (primary) claims.set(primary, (claims.get(primary) || 0) + 1);
      if (alias && alias !== primary) claims.set(alias, (claims.get(alias) || 0) + 1);
      // Count aliases even after the cutoff. An ambiguous or withdrawn source
      // cannot become unique by asking about an earlier time. The timestamp was
      // validated by the journal. Replies may refer only to earlier messages.
      if (through !== Infinity && Date.parse(row.at) > through) continue;
      // Rotation overlap has already been accounted for by the journal. Two
      // remaining unnumbered copies cannot be told apart by a stable receipt.
      // Count them before filtering metadata, including a damaged second copy.
      let occurrence;
      if (!id && (row.qqScope !== undefined || account === originalAccount) && typeof row.text === 'string' &&
          (typeof row.senderId === 'string' || Number.isSafeInteger(row.senderId))) {
        occurrence = hash('sha256', JSON.stringify([Date.parse(row.at), String(row.senderId), row.text.trim()]));
        unnamed.set(occurrence, (unnamed.get(occurrence) ?? 0) + 1);
      }
      if ((!id && row.messageId !== undefined) || !eligible(row, peer, account, originalAccount, senderOf) ||
          !gate.isVisible(row, DEFAULT_VISIBILITY_CONTEXT) || protectedRow(row, id)) continue;
      if (!validStoredReplies(row) || row.replyIncomplete) continue;
      const replies = row.replyToMessageIds ?? (row.replyToMessageId === undefined ? none : [row.replyToMessageId]);
      if ((row.quoteSelf !== undefined && typeof row.quoteSelf !== 'boolean') || (row.quoteSelf && !replies.length)) continue;
      let item;
      if (!plan) item = evidence(row, key, account);
      else {
        const recordedAt = Date.parse(row.at), occurredAt = platformTime(row, recordedAt);
        const mask = plan.literal ? plan.literal.mask(row.text) : plan.early?.measure(row.text);
        // A receipt origin can have zero of the terms it asks about.
        const selected = !plan.check && (!plan.literal || mask !== 0) && plan.test(row, recordedAt, occurredAt);
        const speaker = row.isSelf ? 'self' : 'other', legacyScope = row.qqScope === undefined;
        item = compact ?
          { recordedAt, occurredAt, speaker, legacyScope, selected, stream, pos, replies, full: null, mask,
            units: row.text.length, id, quoteSelf: row.quoteSelf, occurrence } :
          plan.counts ? { recordedAt, occurredAt, speaker, legacyScope, selected } :
            { recordedAt, occurredAt, speaker, legacyScope, selected, stream, pos, replies, full: null, mask };
        if (plan.bounded && !compact) item.units = row.text.length;
        if (pending && (!plan.early || plan.early.needsBody(mask)) && !stream.values &&
            row.text.length <= 512 && row.text.length <= pending) {
          item.pending = row.text;
          pending -= row.text.length;
        }
        if (reserved) item.reserved = reserved;
        if (plan.check) plan.check(row, item);
      }
      if (breaks) {
        const stamp = plan ? item.recordedAt : Date.parse(item.recordedAt);
        if (item.legacyScope || row.qqSend?.replayed ||
            (row.platformTimeSec !== undefined && (!platformTime(row, stamp) || stamp - row.platformTimeSec * 1000 > neighborWindowMs))) {
          breaks.add(item);
          if (item.shape) item.shape = undefined;
        }
      }
      candidates.push(compact ? item : { item, id, replies, quoteSelf: row.quoteSelf, occurrence, month: stream.month });
    }
  }
  // 现版桥接只存发言正文，引用编号单列。旧件可能混入节选。若任何一环缺失、撤回、
  // 无法核定先后或越域，连引用它的这份材料也不交出。多引不能缩成某一条。
  // One map can serve both phases. A unique earlier line becomes its own
  // lookup target only after it and all its dependencies have passed.
  const rows = [];
  // A live row has the reader's local month. At an exact tie a portable
  // archive can belong to either adjacent month. Keep the old journal order.
  // Extra live copies of an archived line never survive the uniqueness check.
  const tied = (a, b, at) => {
    if (a.month === b.month) return 0;
    const d = new Date(at);
    const local = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    return (a.month ?? local).localeCompare(b.month ?? local);
  };
  candidates.sort((a, b) => {
    if (compact) return a.recordedAt - b.recordedAt || tied(a.stream, b.stream, a.recordedAt);
    const x = a.item.recordedAt, y = b.item.recordedAt;
    return (plan ? x - y : x.localeCompare(y)) || tied(a, b, x);
  });
  for (const candidate of candidates) {
    const { id, replies, quoteSelf, occurrence } = candidate;
    const item = compact ? candidate : candidate.item;
    if ((id ? claims.get(id) : unnamed.get(occurrence)) !== 1) continue;
    if (replies.length) {
      if (item.legacyScope || !id || replies.some(n => {
        const target = claims.get(n);
        return !target || typeof target !== 'object' || target.recordedAt >= item.recordedAt ||
          (target.occurredAt && item.occurredAt && target.occurredAt > item.occurredAt);
      })) continue;
      if (quoteSelf && !replies.some(n => claims.get(n).speaker === 'self')) continue;
      if (!plan) {
        if (replies.length === 1) item.replyTo = claims.get(replies[0]).id;
        else item.quotes = replies.map(n => claims.get(n).id);
      }
    }
    if (item.reserved) plan.dependencies.release(item.reserved, id);
    if (id && !item.legacyScope) claims.set(id, item);
    if (!plan?.counts || item.selected) rows.push(item);
  }
  if (plan?.letter) {
    candidates.length = 0;
    selectLetterWindow(rows, claims, key, account, breaks, plan);
    if (plan.overBudget) return [];
  }
  if (plan?.counts) return rows.map(item => ({
    speaker: item.speaker, recordedAt: new Date(item.recordedAt).toISOString(),
    occurredAt: item.occurredAt === null ? null : new Date(item.occurredAt).toISOString(),
  }));
  const result = plan ? materialize(rows, claims, key, account, plan) : rows;
  if (breaks) markEpisodes(rows, breaks, !!plan);
  return result;
}

// This is a veto, never a way to authorize or identify a card. Keep no
// transcript. Start with each scoped line withheld, then release it only
// at the same point where all of its reply ancestors have passed. Older
// cards may lack numbered references; a withheld bubble is still a reason
// to decline, even if the author or timestamp on the card has drifted.
export function cardSourceVeto(scope, gate, lazy = false) {
  return scanCardSources(scope, gate, undefined, lazy).veto;
}

// Internal to the same owner-only judgment reader. Resolve the full receipt
// before matching any cards. The veto must cover the ENTIRE journal, even
// when only a narrow window around one source is materialized.
export function cardSourceWindow(scope, gate, anchor) {
  if (!/^in_[a-f0-9]{32}$/.test(anchor)) throw new Error('需要发言编号');
  return scanCardSources(scope, gate, anchor);
}

function scanCardSources({ memoryDir: dir, key, account, originalAccount }, gate, anchor, lazy = false) {
  const pending = new Set(), approved = new Map();
  const span = body => body.includes('\n') ? body.split('\n').length : 1;
  function signature(row) {
    const body = typeof row.text === 'string' ? row.text.trim() : '';
    const item = { at: Date.parse(row.at), full: computeTextHash(body), span: span(body), self: row.isSelf };
    if (body.length > 600) item.extra = [...new Set([body.slice(0, 600), sliceHead(body, 600),
      sliceHead(body, 600) + '…'])].map(s => [computeTextHash(s), span(s.trim())]);
    return item;
  }
  // In a small page or an inverse lookup most approvals go unused. Keep
  // coordinates into this call's immutable journal blocks, not a digest
  // or a second text copy of every approved message. Every withheld entry
  // and every actual card pointer still requires the same signature.
  let loaded, lines;
  const resolve = item => {
    if (!item.stream) return item;
    const { stream, pos } = item;
    if (stream !== loaded) {
      lines = stream.values ?? stream.loadEvents();
      loaded = stream;
    }
    return signature(entryAt(lines, pos));
  };
  const dependencies = {
    reserve(row, stream, pos) {
      const item = anchor || lazy ? { stream, pos } : signature(row);
      pending.add(item);
      return item;
    },
    release(item, id) {
      if (!pending.delete(item)) throw new Error('收件核查失配');
      if (id) approved.set(id, item);
    },
  };
  const numbers = anchor ? new Map() : null;
  const plan = anchor ? {
    dependencies, bounded: true, sourceWindow: 2 * OWNER_REPLY_MS,
    test: row => evidenceId(row, key, account) === anchor,
    link(row, full) {
      const n = messageNumber(row.messageId);
      if (n) numbers.set(n, full.id);
    },
  } : { counts: true, dependencies, test: () => false };
  const rows = collectRows(dir, key, account, originalAccount, gate, Infinity, plan, false);
  if (plan.overBudget) return { limited: true };
  const withheld = new Set(), stamps = new Set(), spans = new Set();
  for (const saved of pending) {
    const { at, full, span, extra } = resolve(saved);
    stamps.add(at);
    if (full) {
      withheld.add(full);
      spans.add(span);
    }
    if (extra) for (const [hash, count] of extra) {
      withheld.add(hash);
      spans.add(count);
    }
  }
  pending.clear();
  // A match can start and end only at complete line boundaries. Consider
  // every possible span of a withheld bubble, including internal empty
  // lines. A long letter by itself is never grounds for exclusion.
  function held(body) {
    if (!body || !withheld.size) return false;
    if (typeof body !== 'string') return true;
    if (withheld.has(computeTextHash(body))) return true;
    if (!body.includes('\n')) return false;
    const lines = body.split('\n');
    let checked = 0;
    for (const size of spans) {
      for (let i = 0; i <= lines.length - size; i++) {
        if (!lines[i].trim() || !lines[i + size - 1].trim()) continue;
        if (++checked > 8192 || withheld.has(computeTextHash(lines.slice(i, i + size).join('\n')))) return true;
      }
    }
    return false;
  }
  const veto = row => {
    // The card writer puts the child's own number in messageRefs and stores
    // its quote links only in the journal. Unknown cross-layer fields cannot
    // be treated as an independent unlinked occurrence.
    if (['replyToMessageId', 'replyToMessageIds', 'replyIncomplete', 'quoteSelf', 'message_id', 'messageId']
      .some(k => Object.hasOwn(row, k))) return true;
    const refs = row.messageRefs === undefined ? [] : row.messageRefs;
    if (!Array.isArray(refs)) return true;
    let first;
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object' || !/^sha256:[0-9a-f]{64}$/.test(ref.text_hash) ||
        (ref.qq_scope !== undefined && ref.qq_scope !== account) ||
        (ref.qqScope !== undefined && ref.qqScope !== account)) return true;
      if (ref.message_id !== '' && ref.message_id !== undefined) {
        const n = messageNumber(ref.message_id);
        const saved = approved.get(n);
        if (!n || !saved) return true;
        const hit = resolve(saved);
        if (saved !== hit) approved.set(n, hit);
        if (hit.full !== ref.text_hash) return true;
        if (ref === refs[0]) first = hit;
      } else if (withheld.has(ref.text_hash)) return true;
    }
    // A separately numbered copy at a different time can carry exactly
    // the same words. Only excuse the body whose complete identity is
    // certified here, not an appended answer or a merged historical card.
    const time = Date.parse(row.createdAt);
    const identified = first && first.at === time && first.self === (row.source === 'qq-self') &&
      first.full === computeTextHash(row.text);
    return stamps.has(time) || stamps.has(Date.parse(row.botReplyAt)) ||
      (!identified && held(row.text)) || held(row.botReply);
  };
  return { veto, rows, numbers };
}

// Only called by the judgment reader with cards it has already verified.
// A legacy timestamp is a locator, not a record of what caused a judgment.
// Match exact text without normalization and only after full reply checks.
// Never resolve an ambiguous occurrence by file order or a similar phrase.
function matchCards(cards) {
  const times = new Set([...cards.values()].map(r => r.at));
  const matches = new Map();
  return {
    test: (_, at) => times.has(at),
    link(row, full) {
      const at = Date.parse(full.recordedAt);
      if (!times.has(at)) return;
      for (const [id, card] of cards) {
        if (card.at !== at || card.self !== row.isSelf || card.text !== full.text) continue;
        if (card.number && String(card.number) !== messageNumber(row.messageId)) continue;
        if (matches.has(id)) matches.set(id, null);
        else matches.set(id, { id: full.id, numbered: !!card.number, legacy: full.legacyScope === true });
      }
    },
    matches,
  };
}

// The optional third argument is a validated internal episode request.
// Only the coarse calendar yields dates instead of complete evidence.
// Only this module may attach a listener to already approved, materialized
// rows. The caller never supplies a path, a lookup predicate or a raw row
// through the tool query.
const traceLookup = Symbol('traceLookup');

export function readDialogueEvidence(source, record) {
  const { memoryDir, key, account, originalAccount, sovereigntyState } = source;
  const p = record?.payload, refs = record?.evidence_refs;
  if (!sovereigntyState || !account || account !== originalAccount || !p || record.epistemic_degraded ||
      record.privacy_domain !== 'shared_with_owner' || record.provenance?.source_type !== 'first_hand_dialogue' ||
      p.conversation_key !== key || record.provenance.channel !== key || p.private_dialogue !== undefined ||
      (p.qq_scope !== undefined && p.qq_scope !== account) || p.qqScope !== undefined ||
      record.qq_scope !== undefined || record.qqScope !== undefined || p.conversationKey !== undefined ||
      !Array.isArray(refs) || !refs.length || refs.length > 64 || new Set(refs).size !== refs.length ||
      refs.some(r => typeof r !== 'string' || !/^msg:[a-f0-9]{20}$/.test(r)) ||
      record.trace_id !== 'tr_ev_' + hash('sha256', refs.join('|')).slice(0, 16)) return;
  const prior = p.turns === undefined;
  const turns = prior ? receiptAttribution(record, dialogueReceipts(memoryDir, [record]).get(record)) : p.turns;
  if (!Array.isArray(turns) || !turns.length || turns.length !== refs.length) return;
  const view = prior ? { ...record, payload: { ...p, turns } } : record;
  const layout = traceTurnLayout(view).turnLayout;
  if (layout?.length !== turns.length) return;
  if (!prior && !dialogueProof(record, layout).canonical) return;
  const wanted = new Set(refs), hits = new Map();
  const capture = (row, full) => {
    for (const ref of receiptRefs(row)) {
      if (wanted.has(ref)) hits.set(ref, hits.has(ref) ? null : { row, full });
    }
  };
  const from = turns[0].at, to = turns.at(-1).at;
  const inbox = readInboxEvidence({ ...source, [traceLookup]: capture }, Infinity,
    { mode: 'timeline', clock: 'recorded', from, to });
  if (!inbox.ok || !visibilityStateCurrent(sovereigntyState, memoryDir)) return;
  const entries = [];
  for (const [i, turn] of turns.entries()) {
    const hit = hits.get(refs[i]);
    if (!hit || turn.ref !== refs[i] || turn.reply_incomplete || typeof turn.is_self !== 'boolean') return;
    const { row, full } = hit;
    const body = row.text.trim();
    if (row.qqScope !== p.qq_scope || row.conversationKey !== key || turn.at !== full.recordedAt ||
        turn.is_self !== row.isSelf || (turn.is_self ? 'self' : 'other') !== full.speaker ||
        turn.message_id !== (messageNumber(row.messageId) || undefined) ||
        turn.text !== sliceHead(body, 600) || turn.text_hash !== (body.length > 600 ? computeTextHash(body) : undefined) ||
        turn.original_text_hash !== row.original_text_hash || turn.reply_to_message_id !== row.replyToMessageId ||
        JSON.stringify(turn.reply_to_message_ids) !== JSON.stringify(row.replyToMessageIds)) return;
    entries.push({ id: full.id, recordedAt: turn.at, speaker: turn.is_self ? 'self' : 'other', text: full.text });
  }
  return { rows: inbox.rows, turns: entries, prior, unscoped: p.qq_scope === undefined };
}

export function readInboxEvidence({ memoryDir: dir, key, account, originalAccount, sovereigntyState, letter, cards, wantedNumbers,
  [traceLookup]: capture } = {},
  through = Infinity, query, pageEnd) {
  if (through !== null && through !== Infinity && !Number.isSafeInteger(through)) return changed();
  const peer = typeof key === 'string' && /^private:[1-9]\d{0,15}$/.test(key) && accountKey(key.slice(8));
  if (!peer || !validAccount(account) || account === peer || typeof dir !== 'string' || !path.isAbsolute(dir)) {
    return failure('INBOX_SCOPE', '缺少可核的账号或私聊范围。', '请先核实当前角色和主人私聊凭据。');
  }
  try {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('收件目录不可用');
    const state = sovereigntyState ?? loadSovereigntyForMemoryDir(dir);
    if (state.warnings?.length) throw new Error('记忆权限无法核验');
    if (!receiptVersion(state, dir) || !visibilityStateCurrent(state, dir)) return changed();
    // Repeated-block elision must retain witnesses for the entire first
    // pool, even while the caller is still reading page one.
    const across = query?.across === true;
    if (across && Number.isSafeInteger(pageEnd) && pageEnd > 0) pageEnd = Math.max(pageEnd, acrossPool);
    const plan = cards ? matchCards(cards) : letter ?
      { ...selectRows({ mode: 'verify', refs: letter.end ? [letter.ref, letter.end] : [letter.ref] }, key, account),
        letter, pageEnd,
        bounded: ['meaning', 'statements', 'weigh'].includes(query?.mode) } :
      selectRows(query, key, account, pageEnd);
    if (letter && query?.mode === 'meaning' && (query.checks || query.changeWords)) {
      const gate = meaningFilter(query.checks, !!query.changeWords);
      plan.early = { key: JSON.stringify([query.checks, query.changeWords]), measure: gate.measure,
        needsBody: query.changeWords === 'shared' ? gate.accepts : () => false };
    }
    if (capture) {
      if (!plan || query?.mode !== 'timeline' || plan.link || wantedNumbers) throw new Error('无法核原段');
      plan.link = capture;
      plan.bounded = true;
    }
    if (wantedNumbers) {
      if (!plan || query?.mode !== 'timeline' || plan.link || !(wantedNumbers instanceof Set)) throw new Error('无法核原号');
      plan.numbers = new Map();
      plan.link = (row, full) => {
        const id = messageNumber(row.messageId);
        if (id && wantedNumbers.has(id)) plan.numbers.set(id, full.id);
      };
    }
    const centered = query?.mode === 'timeline' && query.id !== undefined;
    const wordRange = query?.mode === 'timeline' && !!query.cues;
    const nearby = centered || wordRange || ['context', 'revisit', 'retell'].includes(query?.mode) ||
      query?.parts?.some(p => p.mode === 'revisit');
    const rows = collectRows(dir, key, account, originalAccount, createVisibilityGate(state), through, plan, nearby);
    if (!visibilityStateCurrent(state, dir)) return changed();
    if (plan?.overBudget && plan.direction)
      return failure('INBOX_LIMIT', '所选方向的五分钟收件与来路超出上限，未交出片段。',
        '可保留原码和截止，去掉 direction 和 cursor 回到双侧短读。');
    if (plan?.overBudget && wordRange)
      return failure('INBOX_LIMIT', '按原词查记入时间超出本次读取范围，没有用残缺的时间线匹配。',
        '请用 from/to 缩短日期范围。只限一方不会缩小完整时间线。');
    if (plan?.overBudget && query?.mode === 'reflect')
      return failure('INBOX_LIMIT', '本次回看和关联来路太多，没有按部分材料统计。',
        '请用更具体的同栏原词，或只给复核码看选中的几项。');
    if (plan?.overBudget) return failure('INBOX_LIMIT', ['statements', 'weigh'].includes(query?.mode) ?
      '所选收件和来路超出本次核原话上限。' : '所选收件和来路超出本次语义检索上限。',
      '请限说话方或日期，或用 revisit 查字词。');
    // A legacy record may sit on a dated page, never in an inferred
    // episode. Untagged modern times are already barriers (including
    // replays and ambiguous deliveries). Do not link the two populations.
    let timeStops;
    if (centered || wordRange) {
      timeStops = new Set();
      for (const r of rows) {
        if ((!r.episode && !r.legacyScope) || r.timeUnverified || r.dispatch?.replayed ||
            (r.occurredAt && Date.parse(r.recordedAt) - Date.parse(r.occurredAt) > neighborWindowMs))
          timeStops.add(r.id);
      }
    }
    return plan?.counts ? { ok: true, dates: rows } : { ok: true, rows, ...(timeStops && { timeStops }),
      ...(plan?.matches && { matches: plan.matches }), ...(plan?.numbers && { numbers: plan.numbers }),
      ...(plan?.background && { background: plan.background }), ...(plan?.omitted && { omitted: plan.omitted }) };
  } catch {
    return failure('INBOX_UNVERIFIED', '无法完整核验收件或权限，未交出原句。', '请检查原始收件、月档和主权记录后再查。');
  }
}
