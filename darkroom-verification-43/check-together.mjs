// Synthetic transfer cases. The only model input is question + rows, without labels below.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const {weigh,recallStatements,recall}=await import(pathToFileURL(resolve(process.argv[2])).href);
const scope='set';
const at=n=>new Date(Date.UTC(2028,2,n)).toISOString();
function line(id,text,traits={}){
 return {id,text,scope,kind:'speech',speaker:'other',recordedAt:at(id.charCodeAt(0)-96),...traits};
}
const shift=(a,b)=>[line('a',a),line('b',b,{revises:'a'})];
const respond=(a,b)=>[line('a',a),line('b',b,{speaker:'self',replyTo:'a'})];
const note=(...texts)=>texts.map((s,i)=>line(String.fromCharCode(97+i),s));
const sets=[];
let group='hand';
function scene(g,q,items,want,avoid=[],opts={},retire=[]){
 sets.push({group,g,q,items,want,avoid,opts,retire});
}
scene('advice','旧车站的储物柜打不开了怎么办？',
 shift('旧车站的储物柜打不开时，要找值班室开门。','我记岔了，可以按铃求助。'),['b']);
scene('advice','旧车站的储物柜打不开了怎么办？',
 shift('旧车站的储物柜吞币时，处理方法是用电话报修。','我记错了，可以找旁边的小店。'),[],['b']);
scene('advice','捐书登记本弄湿了怎么应对？',respond('捐书登记本弄湿了该怎么办？','先把粘在一起的页分开。'),['b']);
scene('advice','捐书登记本弄湿了怎么应对？',respond('在捐书登记本的扉页写错名字怎么应对？','划去它。'),[],['b']);
scene('advice','小号的活塞卡住了如何处理？',
 note('小号的活塞卡住了要先弄清原因。','记得在小号的活塞生锈时找师傅处理。'),['a'],['b']);
scene('advice','奶奶的镜框歪了怎么办？',note('奶奶的镜框歪了可以送到王师傅那儿。','奶奶的镜框很轻。'),['a'],['b']);
scene('advice','礼堂门口的纸鹤沾水了怎么处理？',
 shift('礼堂门口的纸鹤沾了水，要处理得仔细些。','之前说错了，先问布展的人。'),['b']);
scene('advice','衣兜里那张车票丢了怎么办？',shift('衣兜里那张车票丢了，去小屋问问。','改成联系车站。'),['b']);
scene('promise','谁答应替影社保管雨伞？',
 [line('a','谁替影社保管雨伞？'),line('b','我来。',{replyTo:'a',speaker:'self'}),
  line('c','我没答应替影社保管雨伞。'),line('d','替影社保管雨伞的纸箱还在楼下。')],['c'],['b','d']);
scene('promise','谁同意收下长廊的画？',respond('你愿意收下长廊的画吗？','我同意。'),['b']);
scene('promise','谁许诺了每周给木槿浇水？',respond('你许诺每周给木槿浇水吗？','没有，我只是偶尔帮忙。'),['b']);
scene('promise','谁答应带草图去早市？',respond('带草图去早市的人是你吗？','我答应帮姐姐把那封信拿回去。'),[],['b']);
scene('promise','谁同意把雕塑放到门外？',shift('我们同意把雕塑放到门外。','大家又决定把它留在原地。'),['b']);
scene('promise','谁答应换下北屋的窗帘？',
 [line('a','我答应换下北屋的窗帘。'),line('b','换下北屋的窗帘要两个人。',{revises:'a'}),line('c','我想再考虑一下。',{revises:'b'})],['c']);
scene('promise','谁答应换下北屋的窗帘？',note('我答应昨天给房东拿盆花。换下北屋的窗帘要两个人。'),[],['a']);
scene('promise','谁保证把蓝棉衣送回来？',respond('谁把蓝棉衣送回来？','我会送。'),[],['b']);
scene('english','The balcony door is stuck, what should I do?',shift('The balcony door is stuck. Lift the handle.','Please ignore that and call first.'),['b']);
scene('english','The balcony door is stuck, what should I do?',shift('The balcony door is dirty. Here is what you should do.','Please ignore that and use soap.'),[],['b']);
scene('english','My parcel vanished, how can I resolve this?',respond('My parcel vanished. How can I resolve this?','I suggest you check with the courier.'),['b']);
scene('english','Our tickets disappeared, what can we do?',respond('Our tickets disappeared, what can we do?','Go to the blue desk.'),['b']);
scene('english','Who agreed to return the notebooks?',respond('Did you agree to return the notebooks?','I did not.'),['b']);
scene('english','Who promised to repair the wooden staircase?',respond('Who will repair the wooden staircase?','I promised.'),['b']);
scene('english','Who agreed to bring the new lamps?',respond('Who will bring the new lamps?','The neighbor agreed to take a basket of figs.'),[],['b']);
scene('english','Who promised to stay for choir practice?',shift('They let me stay for choir practice.','I no longer do this.'),[],['b']);
scene('paraphrase','谁答应把那套唱片还给阿祁？',note('小满说好，会把那套唱片还给阿祁。'),['a']);
scene('paraphrase','谁答应接送阿初？',note('我会负责接送阿初，这是我的承诺。'),['a']);
scene('paraphrase','小巷的路灯坏了怎么办？',note('小巷的路灯不亮了，先找管理员。'),['a']);
scene('paraphrase','机票丢了怎么办？',note('机票遗失时应问航空公司。'),['a']);
scene('paraphrase','Who promised to look after the shelter dogs?',note('Mira agreed to look after the shelter dogs on weekdays.'),['a']);
scene('paraphrase','The workshop light is broken, what should I do?',note('If the workshop light is not working, ask the host.'),['a']);
scene('paraphrase','Who agreed to help dye the blue wool?',note('I said yes to a request to help dye the blue wool.'),['a']);
scene('paraphrase','谁答应打开借阅室？',respond('能请你打开借阅室吗？','我答应了。'),['b']);
const middle=()=>[line('a','我答应保管剧社的黑胶压片。'),line('b','保管剧社的黑胶压片这件事要登记。',{revises:'a'}),line('c','我决定撤回。',{revises:'b'})];
for(const keep of ['yes','early','hidden','lost','pending','retired','out-of-range']){
 let items=middle(),opts={},retire=[];
 if(keep==='hidden')items[0].state='hidden';
 if(keep==='lost')items=items.slice(1);
 if(keep==='pending')items[1].review='tentative';
 if(keep==='retired')retire=['b'];
 if(keep==='early')opts.knownAt=items[0].recordedAt;
 if(keep==='out-of-range'){opts.from=items[1].recordedAt;opts.clock='recorded'}
 const want=keep==='yes'?['c']:keep==='early'?['a']:[];
 const avoid=['a','b','c'].filter(x=>!want.includes(x));
 scene('scope','谁答应保管剧社的黑胶压片？',items,want,avoid,opts,retire);
}
group='pairs';
// This second batch informed the risk marker. The next batch did not.
const situations=[
 ['院子里的枇杷树落叶了怎么办？','院子里的枇杷树落叶了，先记下月份。','院子里的枇杷树歪了，先支起来。','更正，先请园主来看。'],
 ['画板背面的纸开裂了怎么处理？','画板背面的纸开裂时要小心。','画板背面的纸起泡时要当心。','原来的处理方案要取消。'],
 ['合唱排练室停电了怎么解决？','合唱排练室停电后在门卫登记。','合唱排练室漏水后在门卫登记。','改成由领唱联系管理员。'],
 ['河口的候船牌褪色了该怎么办？','河口的候船牌褪了色，请打给渡口。','河口的候船牌换了位置，请打给渡口。','不用打电话了，改成现场说明。'],
 ['The kitchen ceiling is leaking, how can we fix it?', 'The kitchen ceiling is leaking again. Let the owner know.', 'The kitchen ceiling is cracking. Please call the owner.', 'Sorry, we need to tell the agent instead.'],
 ['Our field recording sounds hollow, what should we do?', 'Our field recording sounds hollow. Try another take.', 'Our field recording sounds harsh. Try another take.', 'First move the microphone.'],
 ['The little compass is broken, how do I handle this?', 'Keep the little compass if it is broken.', 'Replace the little compass if it is missing.', 'I should have said to contact the office.'],
 ['The stage curtain is jammed, what can I do?', 'If the stage curtain is jammed, tell Pat.', 'If the stage curtain is dirty, tell Pat.', 'Correction, tell Jin.'],
];
for(const [q,yes,no,change] of situations){
 scene('revision',q,shift(yes,change),['b'],['a']);
 scene('revision',q,shift(no,change),[],['a','b']);
 scene('neighbors',q,note(no,yes),['b'],['a']);
 scene('neighbors',q,note(yes,no),['a'],['b']);
 scene('confined',q,[...shift(yes,change),line('c',no)],[],['a','b','c'],{},['a']);
 scene('confined',q,[...shift(yes,change),line('c',no)],['a'],['b','c'],{knownAt:at(1)});
}
const people=[
 ['谁答应抄写灯会名单？','抄写灯会名单的事能拜托你吗？','我没答应。','我答应明天去换一辆自行车。','我没有答应抄写灯会名单。','抄写灯会名单要用毛笔。'],
 ['谁同意周末看管陈列柜？','你周末看管陈列柜吗？','同意。','我同意为邻居浇花。','小梁同意周末看管陈列柜。','周末看管陈列柜需要两人。'],
 ['谁承诺把口琴带到山顶？','能把口琴带到山顶吗？','我承诺。','我承诺帮姐姐取西瓜。','我没承诺把口琴带到山顶。','把口琴带到山顶并不难。'],
 ['谁许诺送一包桂花糖？','你要送一包桂花糖吗？','我没许诺过。','我许诺带大家去买图钉。','没人许诺送一包桂花糖。','送一包桂花糖也行。'],
 ['Who agreed to copy the puppet script?', 'Can you copy the puppet script?', 'I agreed.', 'I agreed to call the vet.', 'Cory agreed to copy the puppet script.', 'We need to copy the puppet script.'],
 ['Who promised to bring the tray of seedlings?', 'Will you bring the tray of seedlings?', 'I never promised.', 'I promised to visit our cousins.', 'Nobody promised to bring the tray of seedlings.', 'Someone should bring the tray of seedlings.'],
 ['Who agreed to take the first shift?', 'Can you take the first shift?', 'I did not agree.', 'I agreed to order more tags.', 'I never agreed to take the first shift.', 'I might take the first shift.'],
 ['Who promised to finish the mural?', 'Will you finish the mural?', 'We promised.', 'We promised to sell our lamps.', 'They promised to finish the mural.', 'They want to finish the mural.'],
];
for(const [q,request,answer,wrong,strong,weak] of people){
 scene('reply',q,respond(request,answer),['b'],['a']);
 scene('reply',q,respond(request,wrong),[],['a','b']);
 scene('competing',q,[...respond(request,wrong),line('c',strong),line('d',weak)],['c'],['a','b','d']);
 scene('competing',q,[...respond(request,answer),line('c',strong),line('d',weak)],['b','c'],['a','d']);
 scene('version',q,[...shift(strong,weak),line('c','更正之前记下的话。Correction to my prior note.',{revises:'b'})],['c'],['a','b']);
 scene('version',q,[...shift(strong,weak),line('c','更正之前记下的话。Correction to my prior note.',{revises:'b'})],[],['a','b','c'],{},['b']);
}
for(const [q,s] of [
 ['谁答应把讲义印出来？','印讲义的事，小何说交给她。'],
 ['石磨坊屋顶漏水了怎么办？','石磨坊屋顶开始滴雨，赶紧把麦子搬出去。'],
 ['谁同意晚上开门迎客？','大娘点头了，晚上开门迎客。'],
 ['木窗的玻璃碎了怎么办？','木窗玻璃破裂，先别靠近。'],
 ['Who agreed to paint the boat?', 'Cass said yes to painting the boat.'],
 ['The cellar is flooded, what should I do?', 'When water fills the cellar, ask Hilde for help.'],
 ['Who promised to babysit the twins?', 'I gave my word that I would babysit the twins.'],
 ['The lace broke, how do I fix it?', 'When the lace snaps, make a knot.']
]) scene('paraphrase',q,note(s),['a']);
for(const [q,s] of [
 ['谁答应归还那把木尺？','我答应归还雨伞，木尺是谁拿的还不知道。'],
 ['谁同意领走那只黄猫？','我同意先去领两箱书，黄猫的事下午再谈。'],
 ['礼堂靠门的瓷砖脱落了怎么办？','礼堂靠门的瓷砖需要清理，墙纸脱落的事明天处理。'],
 ['谁答应明晚点蜡烛？','明晚点蜡烛的时候我去喊你，你得答应一声。'],
 ['Who agreed to lend the canoe?', 'I agreed to fix the tent but I have no canoe.'],
 ['Who promised to bring the tickets?', 'They promised to bring the fruit and asked about the tickets.'],
 ['The corner shop is closed, what should I do?', 'We painted the corner shop while the theatre was closed.'],
 ['The star chart is missing, what can I do?', 'We used the star chart because a compass was missing.']
]) scene('clause',q,note(s),[],['a']);
group='clauses';
// Written after freezing the cross-clause and missed second-sentence changes.
for(const [q,plain,dual,denial,away,paraphrase,aside] of [
 ['谁答应把照片送到西桥？','阿桑答应把照片送到西桥。','我答应去了西桥，照片的事还没说。','把照片送到西桥的事以后再说。我没答应送到西桥。','把照片送到西桥要打伞。','送照片到西桥这件事，我已经点头。','我很累，但我答应把照片送到西桥。'],
 ['谁同意照料屋檐下的雏鸟？','阿初同意照料屋檐下的雏鸟。','我同意帮忙喂狗，雏鸟由谁照料还没定。','照料屋檐下的雏鸟很辛苦。没人同意照料雏鸟。','照料屋檐下的雏鸟要学会观察。','我愿意照顾那窝小鸟。','下周回去以后，阿瑛同意照料屋檐下的雏鸟。'],
 ['谁保证提前订好船舱？','雾婆婆保证提前订好船舱。','他保证替我提前去看看，船舱倒是宽敞。','提前订好船舱有点难。没人保证能订好船舱。','提前订好船舱有点难。','我拍着胸口说船舱会事先订好的。','天已经黑了，阿风仍保证提前订好船舱。'],
 ['谁许诺帮忙收集雨水？','阿奇许诺帮忙收集雨水。','我许诺帮忙收花，雨水都倒掉了。','帮忙收集雨水这件事是后来再提的。我没许诺收集雨水。','帮忙收集雨水这件事是后来再提的。','装雨水那件事他一口应下了。','雨下得很大，小鱼许诺帮忙收集雨水。'],
 ['Who agreed to pack the costumes?', 'Lei agreed to pack the costumes.', 'Lei agreed to pack the hats while Niko tried on the costumes.', 'We need to pack the costumes. I never agreed to pack them.', 'We need to pack the costumes.', 'Jia said yes to packing the costumes.', 'As I recall, Liu agreed to pack the costumes.'],
 ['Who promised to translate the poem?', 'Jo promised to translate the poem.', 'Jo promised to translate a note but I wanted to hear the poem.', 'Can we really translate the poem in a day. I never promised to translate it.', 'I will translate the poem.', 'I gave my word that I would translate it.', 'A week ago, Ma promised to translate the poem.'],
 ['Who agreed to walk the puppy?', 'Nobody agreed to walk the puppy.', 'Bo agreed to walk with me and Lee fed the puppy.', 'We have to walk the puppy. Nobody agreed to walk it.', 'I might walk the puppy.', 'Lee said yes to taking the puppy out.', 'While still at home, Lou agreed to walk the puppy.'],
 ['Who promised to replace the mirror?', 'I promised to replace the mirror.', 'I promised to replace my pencil because I lost it near the mirror.', 'We have to replace the mirror. I never promised to replace it.', 'We can replace the mirror.', 'Bo gave me his word to replace the mirror.', 'Although it was late, Li promised to replace the mirror.']
]){
 scene('same',q,note(plain,away),['a'],['b']);
 scene('cross',q,note(dual),[],['a']);
 scene('second',q,note(denial),['a']);
 scene('meaning',q,note(paraphrase),['a']);
 scene('comma',q,note(aside),['a']);
 scene('earlier',q,shift(dual,'前面说错了。I had that wrong.'),[],['a','b']);
}

function test({group,g,q,items,want,avoid,opts,retire}){
 const query={scope,cues:[q],limit:16,withStatements:true,...opts};
 const full=weigh(items,query,new Set(retire));
 const got=full.matches.map(r=>r.id);
 assert.equal(full.total,got.length);
 for(const r of full.matches){
  assert(items.some(s=>r.id===s.id&&s.text===r.text));
  assert(!retire.includes(r.id)&&!retire.includes(r.fromVersion));
 }
 const more=[];
 for(let offset=0;offset!==null;){
  const page=weigh(items.slice().reverse(),{...query,limit:1,offset},new Set(retire));
  more.push(...page.matches);offset=page.nextOffset;
 }
 assert.deepEqual(full.matches,more);
 // These controls are available only in examples without a host retirement
 // or historical cutoff. Revisit alone is not a retirement-aware lookup.
 const missing=want.filter(x=>!got.includes(x));
 const opts0={scope,cues:[q],limit:8};
 const statement=missing.length&&!retire.length&&!Object.keys(opts).length?recallStatements(items,opts0).matches.map(x=>x.id):[];
 const wider=missing.length&&!retire.length&&!Object.keys(opts).length?recall(items,{...opts0,mode:'revisit'}).matches.map(x=>x.id):[];
 return {group,g,want,avoid,got,statement,wider,missing,split:full.matches.filter(r=>r.flags.includes('split')).map(r=>r.id)};
}
assert.equal(sets.length,199);
const result={};
for (const input of sets) {
 const r=test(input);
 for (const k of [r.group,r.group+'-'+r.g,'total']) {
  const x=result[k]??={cases:0,wanted:0,found:0,extra:0,discouraged:0,returned:0,flagged:0,requiredFlagged:0,additionalInStatements:0,additionalInRevisit:0};
  x.cases++;
  x.wanted+=r.want.length;
  x.found+=r.want.length-r.missing.length;
  x.extra+=r.got.filter(id=>!r.want.includes(id)&&!r.avoid.includes(id)).length;
  x.discouraged+=r.avoid.length;
  x.returned+=r.got.filter(id=>r.avoid.includes(id)).length;
  x.flagged+=r.split.filter(id=>r.avoid.includes(id)).length;
  x.requiredFlagged+=r.split.filter(id=>r.want.includes(id)).length;
  x.additionalInStatements+=r.missing.filter(id=>r.statement.includes(id)).length;
  x.additionalInRevisit+=r.missing.filter(id=>r.wider.includes(id)).length;
 }
}
console.log(JSON.stringify(result));
