// Rebuilds all short partitions by exhaustive search. The oracle doesn't call
// the reader's table, segmentation, link resolver or ranking primitives.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const program = process.argv[2] || '../src/autobiography/index.mjs';
const { locatePassages } = await import(pathToFileURL(resolve(program)));
const seed = 825043;
let state = seed;
const pick = n => (state = state * 48271 % 2147483647) % n;
const choose = a => a[pick(a.length)];
function randomOrder(a) {
  const items = a.slice();
  for (let i = items.length; i > 1; --i) {
    const j = pick(i);
    [items[i - 1], items[j]] = [items[j], items[i - 1]];
  }
  return items;
}

const count = { seed, ledgers: 0, originals: 0, passages: 0, queries: 0, decisions: 0,
  tied: 0, multi: 0, authorized: 0, ambiguous: 0, untrusted: 0, byPointer: 0, byContent: 0,
  reused: 0, extraUses: 0, hiddenLinks: 0, withdrawn: 0 };
const output = createHash('sha256');
function oracle(card, candidates) {
  const usable = candidates.filter(r => r.speaker === card.speaker &&
    r.recordedAt >= card.from && r.recordedAt <= card.to);
  const ways = [];
  // Consume characters, not a word graph, allowing embedded line breaks.
  function trial(parts, rest) {
    const explicit = card.ids;
    if (!rest) {
      if ((!explicit || parts.length === explicit.length) &&
          (!card.lastAt || parts.at(-1).recordedAt === card.lastAt)) ways.push(parts);
      return;
    }
    if (ways.length > 1 || (explicit && parts.length === explicit.length)) return;
    for (const r of usable) {
      if (explicit && explicit[parts.length] !== r.id) continue;
      if (!parts.length && card.firstAt && card.firstAt !== r.recordedAt) continue;
      if (rest === r.text) trial([...parts, r], '');
      else if (rest.startsWith(r.text + '\n') && rest.length > r.text.length + 1)
        trial([...parts, r], rest.slice(r.text.length + 1));
    }
  }
  trial([], card.text);
  if (ways.length > 1) count.ambiguous++;
  if (ways.length !== 1) return;
  count.authorized++;
  const parts = ways[0];
  const seen = [...new Set(parts)];
  seen.sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
  const between = candidates.some(x => !parts.includes(x) &&
    x.recordedAt > seen[0].recordedAt && x.recordedAt < seen.at(-1).recordedAt);
  const tied = new Set(seen.map(r => r.recordedAt)).size < seen.length;
  if (tied) count.tied++;
  const order = parts.map(p => 1 + seen.indexOf(p));
  const reversed = order.some((k, i) => i && seen[k - 1].recordedAt < seen[order[i - 1] - 1].recordedAt);
  return { status: 'unique', id: card.id, method: card.ids ? 'references' : 'content',
    ids: seen.map(x => x.id), order, reused: parts.length - seen.length,
    reversed, tied, intervening: between };
}
const words = ['晨雾', '好。', '好。\n我没答应。', '我没答应。', '渔灯', '北岸', '北岸\n渔灯', '🌒', '甲\n\n乙'];
const t = i => new Date(Date.UTC(2033, 9, 21, 0, 0, i)).toISOString();
for (let round = 0; round < 96; round++) {
  const scope = 's' + round, events = [], cards = [];
  const live = new Set();
  for (let i = 0; i < 32; i++) {
    const id = 'r' + i;
    const record = { scope, id, text: choose(words), kind: 'speech', speaker: pick(2) ? 'self' : 'other',
      recordedAt: t(Math.floor(i / 2)) };
    if (!pick(9)) record.state = pick(2) ? 'hidden' : 'withdrawn';
    if (i > 3 && !pick(4)) record.replyTo = events[pick(i - 2)].id;
    if (!record.state && (!record.replyTo || live.has(record.replyTo))) live.add(id);
    else if (!record.state) count.hiddenLinks++;
    events.push(record);
  }
  for (let j = 0; j < 52; j++) {
    const lead = choose(events);
    const candidates = events.filter(r => r.speaker === lead.speaker);
    const segments = [lead];
    const extra = pick(4);
    for (let k = 0; k < extra; k++) segments.push(pick(4) ? choose(candidates) : lead);
    const card = { id: 'p' + j, text: segments.map(r => r.text).join('\n'),
      from: t(0), to: t(15), speaker: lead.speaker };
    if (pick(2)) card.firstAt = lead.recordedAt;
    if (pick(2)) card.lastAt = segments.at(-1).recordedAt;
    if (!pick(5)) card.text = card.text + '\n残页';
    if (pick(2)) {
      card.ids = segments.map(r => r.id);
      if (!pick(6)) card.ids[0] = choose(events).id;
    }
    cards.push(card);
  }
  count.ledgers++; count.originals += events.length; count.passages += cards.length;
  const expected = cards.map(p => oracle(p, events.filter(e => live.has(e.id)))).filter(Boolean);
  for (const event of events) {
    const id = event.id, input = { scope, id, passages: cards };
    const actual = locatePassages(randomOrder(events), input);
    const matches = [];
    count.queries++;
    count.decisions += cards.length;
    if (!live.has(id)) count.untrusted++;
    else for (const r of expected) {
      const index = 1 + r.ids.indexOf(id);
      if (!index) continue;
      const at = [];
      for (let k = 0; k < r.order.length; k++) if (r.order[k] === index) at.push(k + 1);
      matches.push({ ...r, at });
      if (r.method === 'references') count.byPointer++;
      else count.byContent++;
      if (at.length > 1) { count.reused++; count.extraUses += at.length - 1; }
    }
    if (matches.length > 1) count.multi++;
    assert.deepEqual(actual, { status: live.has(id) ? 'checked' : 'unavailable', matches });
    if (matches.length) {
      const after = events.map(e => e === event ? { ...e, state: 'withdrawn' } : e);
      assert.deepEqual(locatePassages(after, input), { status: 'unavailable', matches: [] });
      count.withdrawn++;
    }
    output.update(JSON.stringify(matches));
  }
}
assert.ok(count.ambiguous && count.tied && count.hiddenLinks && count.byPointer && count.byContent &&
  count.withdrawn && count.multi && count.reused);
console.log(JSON.stringify({ ...count, output: output.digest('hex') }));
