// A fictional notebook. No implicit identity matching, no I/O.
const scope = 'estuary';
const $ = id => document.getElementById(id);
const dayButtons = [...$('days').querySelectorAll('button')];
const byDate = (day,hour=23) => '2037-09-0'+day+'T'+String(hour).padStart(2,'0')+':00:00+08:00';
const record = (id, day, hour, from, relation, to, text, more={}) => ({
  scope,id,kind:'event',speaker:'self',frame:'recalled',recordedAt:byDate(day,hour),text,
  ...(from && {link:{from,relation,to}}), ...more,
});
const ledger = [
  record('chime',1,8,'bell','送铃人','lin-music','初见时，修琴的林宁送了我一只沉甸甸的铜铃。她拿红线把它系在窗上。'),
  record('rain',1,9,'lin-music','一起唱过','song-rain','我和修琴的林宁唱《檐下雨》。她哼高声部，唱到第二段，我就忘词了。'),
  record('shore',1,10,'song-rain','那次合唱的地点','bay-night','唱《檐下雨》的那个傍晚，白沙屿连着下了三场雨。我们站在钟楼底下。'),
  record('memory',1,11,'bay-night','那晚的回程船','summer','离开白沙屿时我在舷窗边睡着了。我记得那艘船叫「小满」，也记得玻璃很凉。'),
  record('other',1,12,'lin-post','一起唱过','song-mail','与我同路的邮递员也叫林宁。我们在山路上一起哼过《远山》。'),
  record('whistle',1,13,'lin-music','一起唱过','song-dream','假如修琴的林宁也会吹口哨，我想，我们可以在海上唱一支《鲸背》。',{ frame:'imagined' }),
  record('mist',1,14,'song-dream','那次合唱的地点','mist-night','故事里的《鲸背》从雾岛唱到天黑。',{ frame:'imagined' }),
  record('fiction',1,15,'mist-night','那晚的回程船','paper','我给故事里的雾岛画了一艘纸船，取名「纸月」。',{ frame:'imagined' }),
  record('ticket',2,8,null,null,null,'我从旧歌本里翻出那晚的回程票。白沙屿开出，船名「晚汐」。'),
  record('corrected',2,9,'bay-night','那晚的回程船','tide','票根上印的是「晚汐」。我把白沙屿那晚的船名记岔了。',{revises:'memory',sources:['ticket']}),
  record('light',3,8,'lin-music','一起唱过','song-light','旧录音的另一面，我和修琴的林宁在唱《候灯》。她说这回我一句也没忘。'),
  record('jetty',3,9,'song-light','那次合唱的地点','pine-night','唱《候灯》那晚，我们坐在松屿北边的码头，一条腿垂在水面上。'),
  record('second',3,10,'pine-night','那晚的回程船','snow','从松屿回来，船尾漆着「初雪」两个字。衣服口袋里还塞着一把松针。'),
];
const names = {
  bell:'窗边的铜铃','lin-music':'林宁 · 修琴师','lin-post':'林宁 · 邮递员',
  'song-rain':'《檐下雨》','song-light':'《候灯》','song-dream':'《鲸背》',
  'bay-night':'白沙屿的雨夜','pine-night':'松屿的灯下','mist-night':'雾岛的黄昏',
  summer:'小满号',tide:'晚汐号',paper:'纸月号',snow:'初雪号',
};
const reverseLabel = ['那晚从哪里出发','在这里唱的歌','和谁一起唱','她送的礼物'];
const via = ['送铃人','一起唱过','那次合唱的地点','那晚的回程船'];
const display = (id, text) => { $(id).textContent = text; };
const create = (tag,text,style) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent=text;
  if (style) node.className=style;
  return node;
};
function query(day,only,budget,end) {
  return {
    scope,knownAt:byDate(day),limit:budget,
    ...(only && {basisFrame:'recalled'}),
    ...(end ? {from:end,via:[...via].reverse(),direction:'reverse'} : {from:'bell',via}),
  };
}
function snapshot(hide) {
  return ledger.map(r=>hide && r.id==='ticket' ? {...r,text:'',state:'withdrawn'} : r);
}
const controls=()=>({only:$('only').checked,hide:$('hide').checked,small:$('small').checked});
let day=1, chosen='', back=false, epoch=0;

function paintPath(route,byId,back,sourceMap) {
  $('way').replaceChildren();
  $('start').hidden=!route;
  display('start',route ? (back?'倒查起点　':'起点　')+names[back?chosen:'bell'] : '');
  if (!route) return;
  for (const [i,id] of route.ids.entries()) {
    const r=byId.get(id);
    const li=create('li');
    if (r.basisFrame!=='recalled') li.dataset.imagined='true';
    const number=create('span','0'+(i+1),'spot');
    number.setAttribute('aria-hidden','true');
    const row=create('div',undefined,'row');
    const key=back?r.link.from:r.link.to;
    row.append(create('h3',names[key]),create('span',back?reverseLabel[i]:r.link.relation,'attribution'));
    const content=create('div');
    const date=new Date(Date.parse(r.recordedAt)+8*3600000).toISOString().slice(8,10);
    const origin=r.basisFrame==='recalled'?'回忆':'想象';
    const change=r.revises?'　·　改过船名':'';
    content.append(create('p',r.text),create('p',origin+'　·　9 月 '+Number(date)+' 日记下'+change,'note'));
    for (const id of r.sources) {
      const basis=sourceMap.get(id);
      if (!basis) continue;
      const detail=create('details');
      detail.className='slip';
      detail.append(create('summary','翻开依据原件'),create('p',basis.text));
      content.append(detail);
    }
    li.append(number,row,content);
    $('way').append(li);
  }
}

async function keepProof(sequence,rows,day,current,pathCount,limited) {
  const node=$('proof');
  delete node.dataset.result;
  delete node.dataset.state;
  const prior=day===3 ? 2 : 1;
  display('proofHead','在核对 9 月 '+prior+' 日留下的四页…');
  display('verdict','');
  display('verifyHint','');
  try {
    // Retained in this fictional exercise only. A real host would obtain
    // an old receipt and a fresh authorized snapshot separately.
    const where={scope,knownAt:byDate(prior),basisFrame:'recalled',currentOnly:true};
    const first=connect(ledger,query(prior,true,8));
    const evidence=await evidenceReceipt(ledger,where,first.paths[0].ids);
    if (sequence!==epoch) return;
    const common={scope,knownAt:byDate(day)};
    const [old,present]=await Promise.all([
      checkEvidence(rows,common,evidence.receipt),
      checkEvidence(rows,{...common,basisFrame:'recalled',currentOnly:true},evidence.receipt),
    ]);
    if (sequence!==epoch) return;
    const exact=old.status==='matched', fresh=present.status==='matched';
    const result=!exact?'unavailable':!fresh?'superseded':'matched';
    if (!fresh) node.dataset.state='changed';
    const title=!exact?'有一页现在核不全':!fresh?'旧日记还在，船名改过了':
      limited?'旧凭据核得上，这一次却没查完':current>1?'四页都对，另有一次合唱':
      pathCount>1?'旧凭据核得上，另有一条想象里的路':'这四页还能对得上';
    const message=!exact?'9 月 '+prior+' 日留下的那条路用过今天已收起的材料。不能拿更早的船名顶替。':
      !fresh?'9 月 1 日确实是那样记的。后来出现了更正，旧船名不再用于带路。':
      limited?'核对已有凭据和重新查找用了不同的限制。这次留给查找的位置太少。':
      current>1?'9 月 '+prior+' 日的四页仍然相符。仅凭风铃和合唱这两条线索，还不能确定说的是哪一晚。':
      '9 月 '+prior+' 日留下的四页仍然相符。它能核对这组记录，无法证明每个细节都没记错。';
    display('proofHead',title);
    display('verdict',message);
    display('verifyHint','复核只查先前已选的材料。后来多出一条路，得重新找才知道。');
    node.dataset.result=result;
  } catch {
    if (sequence!==epoch) return;
    display('proofHead','本次没有完成复核');
    display('verdict','浏览器未能计算复核码，仍可逐页查看原文。');
    node.dataset.result='unsupported';
  }
}

function render(focusChoice=false) {
  const sequence=++epoch;
  const {only,hide,small}=controls();
  const rows=snapshot(hide);
  const opts=query(day,only,small?3:10);
  const forward=connect(rows,opts);
  const index=new Map(forward.matches.map(row=>[row.id,row]));
  const fiction=path=>path.ids.some(id=>index.get(id).basisFrame!=='recalled');
  const paths=[...forward.paths].sort((a,b)=>Number(fiction(a))-Number(fiction(b)));
  const real=paths.filter(path=>!fiction(path)).length;
  const limited=forward.status==='limited';
  const pick=paths.find(p=>p.end===chosen) ?? paths[0];
  chosen=pick?.end??'';
  if (!pick) back=false;
  const imagined=!!pick && fiction(pick);
  const request=back ? query(day,only,small?3:10,chosen) : opts;
  const actual=back ? connect(rows,request) : forward;
  const selection=back ? actual.paths[0] : pick;
  $('reverse').disabled=!pick;
  display('reverse',back?'从风铃正着找':'从船名倒着找');
  display('caption','9 月 '+day+' 日　／　'+(back?'从船名倒查':'从铜铃出发'));
  for (const btn of dayButtons) btn.setAttribute('aria-pressed',String(Number(btn.dataset.day)===day));
  const list=$('choice');
  list.hidden=paths.length<2;
  list.replaceChildren();
  if (!list.hidden) for (const p of paths) {
    const button=create('button');
    button.type='button';
    button.append(create('b',fiction(p)?'想象':'回忆'),document.createTextNode(names[p.end]));
    button.setAttribute('aria-pressed',String(p===pick));
    button.addEventListener('click',()=>{chosen=p.end;render(true);});
    list.append(button);
    if (focusChoice && p===pick) button.focus({preventScroll:true});
  }
  let title,explain;
  if (limited) {
    title='四步的路，三个位置装不下';
    explain='这次没查完。只交出前三条，很容易把最后一个空缺当成没有记录。';
  } else if (!pick) {
    title='这条路暂时走不通';
    explain='缺了能核对的回程记录。即使还能翻到最早的说法，也不能拿它补上已改过的船名。';
  } else if (imagined) {
    title=names[chosen]+'，写在想象里';
    explain='那只铃铛把我带进了一则虚构的故事。这一页里有船，却不能用它回答那晚我怎样回家。';
  } else if (real>1) {
    title='记起了两个晚上';
    explain='只说风铃和合唱，两趟船都可能。切换下面的船名，看看你还记得那场雨，还是码头上的灯。';
  } else if (day===3) {
    title='眼下能查到'+names[chosen];
    explain='有些材料今天收起来了。暂时能走通的这条路，未必就是想找的那一晚。';
  } else if (day===2) {
    title='票根上写着「晚汐」';
    explain='先前记得的船名被更正了。我还记得那晚舷窗很凉，那句话没有被从旧日记里擦掉。';
  } else {
    title='我记得是「小满」';
    explain='这是 9 月 1 日能找到的那条路。沿着四条原件读一遍，再翻到「找到票根」。';
  }
  display('headline',title);
  display('explain',explain);
  $('empty').hidden=!!selection;
  display('emptyTitle',selection?'':limited?'需要再多一个位置':'先把船名留空');
  display('emptyText',selection?'':limited?'取消「只给三条原件的位置」，再看完整的四步。':'试着翻到下一天，或者在这卷虚构故事里重新出示票根。');
  const approved=new Map(project(rows,{scope,knownAt:opts.knownAt}).map(r=>[r.id,r]));
  paintPath(selection,new Map(actual.matches.map(r=>[r.id,r])),back,approved);
  display('audit',JSON.stringify({request,status:actual.status,paths:actual.paths},null,2));
  void keepProof(sequence,rows,day,real,paths.length,limited);
}
function openDay(n) {
  day=n; chosen=''; back=false; render();
}
for (const btn of dayButtons) btn.addEventListener('click',()=>openDay(Number(btn.dataset.day)));
for (const id of ['only','hide','small']) $(id).addEventListener('change',()=>openDay(day));
$('reverse').addEventListener('click',()=>{back=!back;render();});
$('reset').addEventListener('click',()=>{
  $('only').checked=true;
  for (const id of ['hide','small']) $(id).checked=false;
  for (const section of document.querySelectorAll('details')) section.open=false;
  openDay(1);
});
openDay(1);
