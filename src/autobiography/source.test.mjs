import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cardSourceKey, compareCardSource } from './index.mjs';

const ticket = {
  id: 'mem_post', createdAt: '2033-02-17T03:00:00Z', speaker: 'A', source: 'private-letter',
  conversationKey: 'orchard', text: '只借给他。', private: true, isOwner: true,
  messageRefs: [{ id: 'm1', kind: 'line', original: ['river', false] }],
};
const hash = bytes => 'sha256:' + createHash('sha256').update(JSON.stringify(bytes)).digest('hex');

test('A frozen reference layout works for old cards too. Context and choices are separate.', () => {
  const key = cardSourceKey(ticket);
  assert.equal(key, hash(['card-review-v1', [
    'mem_post','2033-02-17T03:00:00Z','private-letter','','A','orchard',
    '','','','','','','','','','只借给他。','','','',
  ], [true,false,false,true,false,false], '', [], ticket.messageRefs]));
  for (const extra of [{ herKeep: true, herNote: '我又改主意了。' },
    { importance: 70, tags: ['常来'], pinned: true }, { lastSeenAt: '2035-02-18' },
    { clarity: 0, autoImportance: 98, herImportance: 0 }]) {
    assert.equal(cardSourceKey({ ...ticket, ...extra }), key);
  }
  assert.equal(compareCardSource({}, key), 'unknown');
  assert.equal(compareCardSource({ recorded_source: key }, key), 'recorded');
  assert.equal(compareCardSource({ reviewed_source: key }, key), 'reviewed');
  const plain = JSON.stringify({ recorded_source: key });
  assert.ok(!/只借给他|mem_post|orchard/.test(plain));
});

test('A new answer, party, timestamp, source id or original is never silently attached', () => {
  const key = cardSourceKey(ticket);
  for (const extra of [
    { botReply: '那就送给他吧。' }, { botReplyAt: '2033-02-17T03:05:00Z' }, { createdAt: '2033' },
    { text: '只借给他。 ' }, { id: 'mem_parcel' }, { speaker: 'B' }, { source: 'diary' },
    { replyInterrupted: true }, { messageId: 'm2' }, { message_id: 'm3' }, { sourceId: 'm4' }, { platform: 'book' }, { scope: 'other' },
    { kind: 'quote' }, { groupId: 'else' }, { groupName: 'else' }, { qqScope: 'x' }, { qq_scope: 'y' },
    { privacy_domain: 'private' }, { privacyDomain: 'private' }, { conversationKey: 'port' },
    { isOwner: false }, { isSelf: true }, { private: false }, { sensitive: true }, { manual: true },
    { firstMet: true }, { payload: { qq_scope: 'garden' } }, { original_text_hash: 'changed' },
    { mergedFrom: ['m1'] }, { messageRefs: [] },
    { messageRefs: [{ ...ticket.messageRefs[0], original: ['river', true] }] },
  ]) {
    const other = cardSourceKey({ ...ticket, ...extra });
    assert.notEqual(key, other);
    for (const field of ['recorded_source','reviewed_source']) {
      assert.equal(compareCardSource({ [field]: key }, other), 'changed');
    }
  }
  // A match today does not prove that intervening edits never happened.
  assert.equal(compareCardSource({ recorded_source: key }, cardSourceKey({ ...ticket })), 'recorded');
});

test('An unusable or contradictory mark cannot become an unmarked older note', () => {
  const key = cardSourceKey(ticket);
  for (const row of [null, 'x', [], { recorded_source: null }, { reviewed_source: '' },
    { reviewed_source: key, recorded_source: key }, { reviewed_source: key, recorded_source: null },
    { recorded_source: key + '\n' }, { recorded_source: { key } }, Object.create({ reviewed_source: key })]) {
    assert.equal(compareCardSource(row, key), 'invalid');
  }
  for (const value of [null, '', [], key.slice(0, -1), 'sha256:' + 'Z'.repeat(64)]) {
    assert.equal(compareCardSource({ recorded_source: key }, value), 'invalid');
  }
});

test('Use plain data only. No execution of input accessors, hooks or custom prototypes', () => {
  let calls = 0;
  const act = () => { calls++; return 'test'; };
  const getter = Object.defineProperty({ ...ticket }, 'text', { get: act });
  const ref = Object.defineProperty({}, 'id', { get: act });
  const cyclic = {}; cyclic.parent = cyclic;
  const wrong = [null, [], {}, getter, { ...ticket, id: '' }, { ...ticket, text: '\udc00' },
    { ...ticket, text: null }, { ...ticket, messageRefs: {} }, { ...ticket, mergedFrom: 'm2' },
    { ...ticket, mergedFrom: Array(65535).fill(false), messageRefs: [] },
    { ...ticket, messageRefs: [,] }, { ...ticket, messageRefs: [{ toJSON: act }] },
    { ...ticket, messageRefs: [ref] }, { ...ticket, messageRefs: [cyclic] },
    { ...ticket, messageRefs: [{ id: NaN }] }, { ...ticket, messageRefs: [new Date()] },
    Object.assign(Object.create({ text: 'borrowed' }), ticket)];
  for (const row of wrong) assert.equal(cardSourceKey(row), null);
  assert.equal(compareCardSource(Object.defineProperty({}, 'recorded_source',{ get: act }), cardSourceKey(ticket)), 'invalid');
  assert.equal(calls, 0);
});
