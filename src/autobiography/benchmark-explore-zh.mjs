// 冻结的中文检索题，只问候选行。全部情境、角色、地名和问句均为虚构。
// node benchmark-explore-zh.mjs
// node benchmark-explore-zh.mjs --revisit  保留相同题面和必要行，换成整句回查
// node benchmark-explore-zh.mjs --validate   仅校验题面，不加载检索器
import assert from 'node:assert/strict';

const scope = 'festival';
const lines = [
  '01 栗舟说，枝枣昨天替他看了会儿摊。',
  '02 眠杉发来一条消息，问我周末能不能帮忙值夜班。',
  '03 流动图书车每周三歇一天，别白跑。',
  '04 栗灯和眠栎收摊以后一起去了纸偶馆。',
  '05 栗灯出去补票那阵儿，摊位是眠杉在照看。',
  '06 周三照常出摊的是卖画的那辆小车。',
  '07 6月21日的试音在盐花厅，不用带话筒。',
  '08 6月12日去旧钟楼试音，守门人会开侧门。',
  '09 栗舟从我这儿借走了十二颗铜铃。',
  '10 眠杉给她的木船取名叫“捉月”。',
  '11 漆羽说他的小船以后就叫“空碗”了。',
  '12 有人喊我去码头看月亮，我说一定到。',
  '13 栗灯捡到一只小猫，漆羽给它起名叫“煤球”。',
  '14 那次约我上天台看流星，我回的是“先看天气”。',
  '15 九个人的晚饭，我订了两桌，一大一小。',
  '16 天台能看见码头的灯，我带了望远镜。',
  '17 春潮场的领唱最终定了眠栎，名单已交。',
  '18 帮忙替夜班那事，我回过了，只能送钥匙，没法替班。',
  '19 秋汐场让栗灯领唱，眠栎敲鼓。',
  '20 春潮场的领舞由眠杉担任。',
  '21 退露天戏票的最后期限是七月八号。',
  '22 摆渡票可以退到七月六号当天，过了就不收了。',
  '23 那家店蓝线一卷六块，红布一米八块。',
  '24 红线每卷卖四块五，买两卷也不打折。',
  '25 我答应了周末帮栗灯搬两只箱子。',
  '26 到今天为止，栗舟还给我七颗铜铃。',
  '27 大家投票否决了把终场提前半小时的提议。',
  '28 开场提前十分钟的事大家都同意了。',
  '29 九个人排练到中午，我只订了一桌午饭。',
  '30 东栈桥那家叫贝壳屋，专门补鞋。',
  '31 我的折叠伞落在旧钟楼的门房里了。',
  '32 直柄伞忘在西栈桥的长凳上，回去就不见了。',
  '33 折叠扇在布景箱旁边，没丢。',
  '34 旧靴开胶，我去西栈桥旁的鲸尾铺找师傅粘好了。',
  '35 西栈桥的贝壳摊还有人帮忙修伞。',
  '36 围巾塞在下层柜子里，别去上层翻。',
  '37 上层柜子收的是手套和护腕。',
  '38 直走到碎石坡尽头就是纸偶馆。',
  '39 碎石坡一沾雨就打滑，咱们下雨时才得绕道。',
  '40 入夜后绕路是因为正门会落锁。',
  '41 枝枣的面千万别撒香菜，她一口都不吃。',
  '42 栗舟不吃香菇，见了就挑出来。',
  '43 眠栎说多给他放一点儿香菜。',
  '44 那叠湿照片，我用木夹子一张张晾干了。',
  '45 泡湿的票根摊开拿吹风机吹过。',
  '46 做戏服的师傅量错了长颈鸟的脖子。',
  '47 我们管旧灯塔叫“长脖子”，从小就这么喊。',
  '48 鸟笼的小钥匙最后是在米罐底下翻出来的。',
  '49 衣柜钥匙在鸟笼旁的竹筐里。',
  '50 白鲸号最早一直停在南埠头。',
  '51 白鲸号现在改靠风筝湾了，别走错。',
  '52 黑鲸号下一趟回北埠头靠岸。',
  '53 头一回站上舞台，我唱的是《捡星星的人》。',
  '54 去年返场我唱了《灯下赶路》。',
  '55 眠杉第一次登台表演的是独舞。',
  '56 风筝摊的押金每只二十块，归还时退。',
  '57 风筝摊按小时收租金，一小时三块钱。',
  '58 竹筏摊免押金，租金每小时十块。',
  '59 花车巡游最初安排栗舟领队。',
  '60 花车巡游换了领队，这回由漆羽带头。',
  '61 花船巡游今年也由眠栎领队。',
  '62 寄给眠栎的第一张卡片上画着一棵倒着长的树。',
  '63 给眠栎寄的第二张卡片，我画了一头打盹的鲸。',
  '64 我寄给眠杉的两张卡片上都是风车。',
  '65 木偶戏早场进门只检一次票。',
  '66 木偶戏夜场要检两次票，入场一次，落座前一次。',
  '67 舞蹈夜场进门检一次票就行了。',
  '68 6月12日还得去盐花厅领印好的节目单。',
  '69 眠杉借的铜铃比栗舟多两颗。',
  '70 六月最后一次试音是晚上八点散的。',
];

// 右栏是回答问题最少需要的全部原句。无资料与只缺问题所问的细节分开统计。
const cases = [
  ['人物', '上次是谁替栗灯看摊来着？', [5]],
  ['人物', '春潮场的领唱定了谁呀？', [17]],
  ['人物', '漆羽给小船起的什么名？', [11]],
  ['日期', '说好六月十二号去哪儿试音的？', [8]],
  ['日期', '最迟哪天能退摆渡票？', [22]],
  ['日期', '图书车星期几不出摊呀？', [3]],
  ['数量', '栗舟一开始借了多少颗铜铃？', [9]],
  ['数量', '红线一卷要几块钱？', [24]],
  ['数量', '那回9个人吃晚饭，我订了几桌来着？', [15]],
  ['答复', '上天台看流星那事我怎么回的？', [14]],
  ['答复', '上次找我替夜班，我答应没？', [18]],
  ['答复', '我们是不是同意把终场提前了？', [27]],
  ['相近物品', '那把折叠伞落哪儿了？', [31]],
  ['相近地点', '西栈桥附近哪家能补鞋？', [34]],
  ['相近物品', '围巾收在上层还是下层的柜子里？', [36]],
  ['原因', '你还记得雨天为什么得绕路吗？', [39]],
  ['偏好', '谁不吃香菜来着？', [41]],
  ['做法', '那些照片是怎么弄干的？', [44]],
  ['别名', '我们说的长脖子到底指什么？', [47]],
  ['相近物品', '帮我想想，鸟笼钥匙在哪儿找到的？', [48]],
  ['变更', '后来白鲸号改在哪靠岸了？', [51]],
  ['经历', '我第一次登台唱的是什么？', [53]],
  ['多句', '风筝摊的押金和租金分别多少？', [56, 57]],
  ['多句', '花车巡游最初谁领队，后来换成谁了？', [59, 60]],
  ['多句', '寄给眠栎的两张卡片画的啥？', [62, 63]],
  ['多句', '木偶戏早场和夜场各检几次票？', [65, 66]],
  ['缺细节', '栗舟借走的那批铜铃花多少钱买的？', []],
  ['缺细节', '六月十二号的试音几点收工的？', []],
  ['无资料', '谁吃掉了最后一块栗子糕？', []],
  ['无资料', '漂流瓶里装了什么？', []],
  ['无资料', '冬至那天谁堆的雪人？', []],
  ['无资料', '我把螺丝刀借给谁了？', []],
];

const rowId = n => 'L' + String(n).padStart(2, '0');
const rows = lines.map((line, i) => {
  const id = rowId(i + 1);
  assert.equal('L' + line.slice(0, 2), id);
  assert.equal(line[2], ' ');
  return { id, scope, kind: 'speech', speaker: 'unknown', recordedAt: '2030-01-01T00:00:00Z', text: line.slice(3) };
});
const ids = new Set(rows.map(r => r.id));
assert.equal(ids.size, rows.length);
assert.equal(new Set(rows.map(r => r.text)).size, rows.length);
assert.equal(new Set(cases.map(c => c[1])).size, cases.length);
for (const [category, q, required] of cases) {
  assert.ok(q.endsWith('？') && q.trim() === q);
  assert.equal(new Set(required).size, required.length);
  assert.ok(required.every(n => ids.has(rowId(n))));
  assert.equal(required.length === 0, category === '无资料' || category === '缺细节');
  assert.equal(required.length > 1, category === '多句');
}

const target = process.argv[2];
if (process.argv.length > 3 || (target && !['--validate', '--revisit'].includes(target)))
  throw Error('可选 --validate 或 --revisit。');
const mode = target === '--revisit' ? 'revisit' : 'explore';
if (target === '--validate') {
  console.log(JSON.stringify({ rows: rows.length, questions: cases.length,
    byRequiredLines: [0, 1, 2].map(n => cases.filter(c => c[2].length === n).length) }));
} else {
  const { recall } = await import('./index.mjs');
  assert.equal(typeof recall, 'function');
  const ks = [1, 3, 8];
  const results = [];
  for (const [category, question, needed] of cases) {
    const result = await recall(structuredClone(rows), { scope, mode, cues: [question], limit: 8 });
    assert.ok(Array.isArray(result?.matches), '预期 result.matches 数组');
    const ranked = result.matches.map(m => m.id);
    assert.ok(ranked.length <= 8 && ranked.every(id => ids.has(id)), '候选越界或行号无法核对');
    assert.equal(ranked.length, new Set(ranked).size, '同一原句重复占位');
    const required = needed.map(rowId);
    const covered = required.length ? Object.fromEntries(ks.map(k => [k,
      required.every(id => ranked.slice(0, k).includes(id))])) : null;
    results.push({ number: results.length + 1, category, question, required, ranked, covered });
  }

  // 命中只表示前 k 名包含全部必需行。两句题的前一名不可能覆盖两句，另列可达上限。
  function coverage(set) {
    return { questions: set.length, top: Object.fromEntries(ks.map(k => [k, {
      allRequired: set.filter(r => r.covered[k]).length,
      possible: set.filter(r => r.required.length <= k).length,
    }])) };
  }
  // 缺资料时没有“命中率”。记录是否仍给了候选，候选本身不是事实陈述。
  function noAnswer(category) {
    const set = results.filter(r => r.category === category);
    return { questions: set.length, withCandidates: set.filter(r => r.ranked.length > 0).length,
      withoutCandidates: set.filter(r => !r.ranked.length).length };
  }
  console.log(JSON.stringify({
    mode, rows: rows.length, questions: cases.length,
    single: coverage(results.filter(r => r.required.length === 1)),
    multiple: coverage(results.filter(r => r.required.length > 1)),
    answerable: coverage(results.filter(r => r.required.length > 0)),
    noMaterial: noAnswer('无资料'), missingDetail: noAnswer('缺细节'), results,
  }, null, 2));
}
