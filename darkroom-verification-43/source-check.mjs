// The oracle spells the wire layout as ordinary JSON. No host, credentials,
// saved examples, training data or model are needed. Source labels indicate
// a match at two instants, never what happened in between.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const modulePath = pathToFileURL(resolve(process.argv[2] || '../src/autobiography/index.mjs'));
const { cardSourceKey: inspect, compareCardSource: check } = await import(modulePath);
const { parsedCardSourceKey: stored } = await import(new URL('source.mjs', modulePath));
const digest = createHash('sha256');
const hash = a => 'sha256:' + createHash('sha256').update(JSON.stringify(a)).digest('hex');
const layout = r => {
  const facts = [r.id,r.createdAt,r.source,r.sourceId,r.speaker,r.conversationKey,r.platform,
    r.scope,r.kind,r.groupId,r.groupName,r.qqScope,r.qq_scope,r.privacyDomain,r.privacy_domain,
    r.text,r.botReply,r.botReplyAt,r.original_text_hash].map(v => v ?? '');
  const facts2 = [r.private,r.manual,r.isSelf,r.isOwner,r.sensitive,r.firstMet].map(v => v ?? false);
  const a = ['card-review-v1',facts,facts2,r.payload?.qq_scope ?? '',r.mergedFrom ?? [],r.messageRefs ?? []];
  if (r.messageId || r.message_id) a.push([r.messageId ?? '',r.message_id ?? '']);
  if (r.replyInterrupted) a.push('interrupted');
  return hash(a);
};
const counts = { records:0,layouts:0,same:0,changed:0,restored:0,invalid:0,unknown:0,comparisons:0 };
const phrases = ['我没有答应。','I said I might.','よく覚えていない。','我答应了另一件事。','行\n不行？','另一封信🌊','a\u0301','á'];
const time = i => new Date(Date.UTC(2030,0,1,0,0,i)).toISOString();
function evaluate(entry,key,status){
  counts.comparisons++;
  const result = check(entry,key);
  assert.equal(result,status);
  digest.update(result+'\n');
}
function stamp(row) {
  const data = JSON.parse(JSON.stringify(row));
  const a = inspect(data), b = stored(data), c = layout(data);
  assert.ok(a && b && c);
  assert.equal(a,c); assert.equal(b,c);
  counts.layouts++;
  digest.update(a+'\n');
  return a;
}
for (let i=0;i<1024;i++) {
  const r = {id:'mem_sail_'+i,speaker:'speaker-'+(i%5),source:'letter',
    conversationKey:'book-'+Math.floor(i/32),createdAt:time(i),text:phrases[i%phrases.length],
    ...(i%2 ? {private:true,botReply:phrases[(i+2)%8],botReplyAt:time(i+1)} : {}),
    ...(i%3 ? {messageRefs:[{number:i+1, excerpt:[true, 'line '+(i%6), { value:null }]}]} : {}),
    ...(i%7 ? {messageId:'N'+i} : {}),
    ...(i%11 ? {message_id:'M'+i,payload:{qq_scope:'q'+(i%16)}} : {}),
    ...(i%17 ? {} : {replyInterrupted:true, mergedFrom:['piece-a','piece-b']}),
  };
  counts.records++;
  const first = stamp(r);
  const automatic = {recorded_source:first}, reviewed = {reviewed_source:first};
  evaluate({},first,'unknown'); counts.unknown++;
  for(const entry of [{...automatic,...reviewed},{recorded_source:null},{reviewed_source:first.slice(0,64)}]) {
    evaluate(entry,first,'invalid'); counts.invalid++;
  }
  for (const fields of [{}, {herNote:'新看法',herKeep:false,herImportance:0}, {clarity:'cooling',pinned:true}, {lastSeenAt:time(i+8),tags:['label']}]) {
    const latest=stamp({...r,...fields});
    assert.equal(latest,first);counts.same++;
    evaluate(automatic,latest,'recorded');
    evaluate(reviewed,latest,'reviewed');
  }
  for(const fields of [
    {text:r.text+'。'}, {id:'other-'+i}, {speaker:'different'}, {createdAt:time(i+3)}, {conversationKey:'book-next'},
    {private:!r.private}, {source:'overheard'}, {botReply:r.botReply?'':'yes'}, {botReplyAt:time(i+4)},
    {original_text_hash:'moved'}, {messageId:'gone'}, {message_id:'moved'}, {messageRefs:[{id:'somewhere-else'}]},
    {replyInterrupted:!r.replyInterrupted}, {payload:{qq_scope:'changed'}}, {mergedFrom:['part-three']},
  ]) {
    const next=stamp({...r,...fields});
    assert.notEqual(next,first); counts.changed++;
    evaluate(automatic,next,'changed'); evaluate(reviewed,next,'changed');
  }
  const again=stamp(r);
  evaluate(automatic,again,'recorded'); counts.restored++;
}
console.log(JSON.stringify({...counts,output:digest.digest('hex')}));
