// Controlled changes to one reply at a time. No dialogue files or model.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {recall} = await import(pathToFileURL(resolve(process.argv[2])));
const before = process.argv[3] ? (await import(pathToFileURL(resolve(process.argv[3])))).recall : undefined;
function same(next,old) {
 const copy=JSON.parse(JSON.stringify(next));
 for(const row of copy.matches)delete row.proximity;
 assert.deepEqual(copy, JSON.parse(JSON.stringify(old)));
}
const at = n => new Date(Date.UTC(2034,4,18,12,0,n)).toISOString();
const make = (id,n,speaker,text,extras) => ({scope:'w',kind:'speech',episode:'one',id,speaker,text,recordedAt:at(n),...extras});
const motifs = [
 ['山顶的天文台','河边的钢琴房'],['寄走紫陶杯','退回木画框'],['周二的速写课','周六的速写课'],['前门的松木架','前门的松木箱'],
 ['北馆换护照','南馆还借书卡'],['铜板甲十七号','铜板甲七十号'],['白色渡船','蓝色渡船'],['梨园夜场','枫叶午场'],
 ['灯塔的防雨布','栈道的防滑条'],['午休听贝斯','晚餐看花戏'],['轻舟比赛','山庄值日'],['港口的志愿班','港口的工作坊'],
];
const forms=[
 (x)=>['下次要不要去'+x+'？',x],
 (x)=>['有人问我「'+x+'」这件事。你会怎么决定？',x],
 (x)=>[x+'的事，有空再答我好吗？','前面聊到'+x+'，你那时说什么'],
 (x)=>['你愿意吗？我说的是'+x+'。',x],
];
const counts={};
function check(key,rows,q,side,opts={}) {
 const c=counts[key]??={};const add=(k,x=1)=>{if(x)c[k]=(c[k]??0)+1;};
 const p=recall(rows,{scope:'w',mode:'retell',cues:[q],limit:8,...opts});
 if(before)same(p,before(rows,{scope:'w',mode:'retell',cues:[q],limit:8,...opts}));
 const hits=p.matches, answer=hits.find(r=>r.id==='a'), asked=hits.find(r=>r.id==='q'), explicit=answer?.question;
 add('cases');add('q',!!asked);add('answer',!!answer);add('both5',hits.slice(0,5).filter(r=>['q','a'].includes(r.id)).length===2);
 add('both8',!!answer&&!!asked);add('solo',!!answer&&!asked);
 if(answer) {
   add('differentSide',answer.speaker===side);
   add('top',hits[0]===answer);
   add('known',explicit?.id==='q');add('otherRef',explicit?.id==='d');
   add('aloneByWords',answer.via==='clue');add('onlyVia',answer.via==='nearby');
   add('usedQ',answer.neighbors?.some(n=>n.id==='q'));add('usedOther',answer.neighbors?.some(n=>n.id==='d'));
   add('marked',!!answer.proximity);
   add('competing',answer.proximity?.earlierQuestions===2);
   add('markedOwn',answer.proximity?.same>0);
   add('markedElse',answer.proximity?.otherReference===true);
   const m=answer.proximity;
   if(m){
    add('markedAfterOnly',m.earlier===0);
    const links=answer.neighbors.filter(x=>x.distance);
    assert.equal(links.length,m.earlier+m.later);
    assert.equal(m.same+m.opposite,links.length);
    const prior=links.filter(x=>x.relation==='before');
    assert.equal(prior.length,m.earlier);
    assert.equal(m.same,links.filter(t=>rows.find(r=>r.id===t.id).speaker===answer.speaker).length);
    if(['two','twoNear','linked','other','favorOneSide'].includes(key))assert.equal(m.earlierQuestions,2);
    if(key==='same')assert.equal(m.same,1);
    if(key==='past')assert.equal(m.earlierQuestions,null);
    if(key==='other')assert.equal(m.otherReference,!answer.neighbors.some(n=>n.relation==='replyTo'));
   }
   if(['same','two','twoNear','other','ordinary','favorOneSide','past'].includes(key))assert.ok(m);
   assert.ok(!answer.question || rows.some(r=>r.id==='a'&&r.replyTo===answer.question.id));
 }
 if(opts.speaker)assert.ok(hits.every(r=>r.speaker===opts.speaker));
 if(['tied','broken','late','gone','noQ','cut'].includes(key)&&answer)
   assert.ok(!answer.neighbors.some(n=>n.id==='q'));
 if(key==='noA'||key==='cutLinked'||key==='goneLinked')assert.ok(!answer);
 if(key==='linked'&&answer)assert.equal(explicit.id,'q');
 if(key==='other'&&answer)assert.equal(explicit.id,'d');
 if(key==='cut'||key==='gone')assert.ok(!asked&&!explicit);
}
for(const speaker of ['other','self'])for (const [x,y] of motifs)for(const fn of forms)for(const body of ['可以。','不要。','我不记得。','「好啊」是谁说的？']){
 const side=speaker==='self'?'other':'self';
 const [txt,q]=fn(x); const [other]=fn(y);
 const a=make('a',4,side,body), ask=make('q',2,speaker,txt), d=make('d',3,speaker,other);
 const linked={...a,replyTo:'q'};
 const moved={...ask,recordedAt:at(3)}, first={...d,recordedAt:at(1)};
 const cut={...ask,state:'withdrawn'};
 check('ordinary',[ask,a],q,side);
 check('same',[ask,{...a,speaker}],q,side);
 check('two',[ask,d,a],q,side);
 check('twoNear',[first,moved,a],q,side);
 check('other',[first,moved,{...a,replyTo:'d'}],q,side);
 check('linked',[ask,d,linked],q,side);
 check('gone',[d,a],q,side);
 check('cut',[cut,d,a],q,side);
 check('cutLinked',[cut,d,linked],q,side);
 check('goneLinked',[d,linked],q,side);
 check('noA',[ask,d,{...a,state:'withdrawn'}],q,side);
 check('noQ',[a],q,side);
 check('tied',[ask,{...a,recordedAt:ask.recordedAt}],q,side);
 check('broken',[ask,{...a,episode:'later'}],q,side);
 check('late',[ask,{...a,recordedAt:at(303)}],q,side);
 check('repeat',[ask,{...a,id:'first',recordedAt:at(3)},a],q,side);
 check('onlyOneSide',[ask,d,a],q,side,{speaker:side});
 check('favorOneSide',[ask,d,a],q,side,{favor:side});
 check('past',[a,make('q',5,speaker,txt)],q,side);
}
console.log(JSON.stringify(counts));
