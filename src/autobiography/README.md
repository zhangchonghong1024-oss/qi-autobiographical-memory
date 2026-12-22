# 回忆暗房 · 自传体记忆内核

**0.43.0-rc.1 · 离线候选版**

同伴问过两件事。隔了一会儿，你说「可以」。几年以后，程序凭什么断定你答应的是哪一件？

这套小库让宿主交出可查的记录与明确关系。它按给定时点重建当时已经记下的材料，再按今天仍有效的权限过滤。调用者能看到原句、谁说的、当时的判断、后来改过的版本，以及哪些依据已经变化。相邻、同题、同时发生都不能替代一条真实的引用。

用现代浏览器打开生成的 **demo.html**，拖动日期，再试「模拟今天撤回底片说明」。看一个后来才到的证据怎样影响旧判断。也可以选「谁在答哪句」，在「先等等」旁点「读附近」。最近一问和这句实际回复的对象相同吗？示例全部虚构，页面无外部资源，搜索只在页面内执行。

再试「回忆与想象」。同一个人写过港口的黄雨衣，也写过沿防波堤奔跑的女孩。请用上方的复述检索，再切换到「只看回忆」。点开「来源混合」那句话的来处，看看为什么只看一句「我好像还记得」很难判断来源。

最后点「沿用旧决定」，依次拨到 14、15、16 日。头一天起好了题名。次日同伴更正了底片说明，旧题名依然查得到，筛选后却留白。第三天，作者亲自写下新的题名。把开关关掉，与页面下方那张旧凭据对读。

另有一卷独立读本 **wind-story.html**。从铜铃出发，把那晚的回程船找回来。找到票根后可以看依据原件。再多翻一天，看看为什么「这一条能核对」和「只有这一个答案」可以相差很远。

## 三分钟跑通

在本目录使用 Node.js 22.13 或更新版本，当前验证环境为 26.13.1。不需要安装依赖、申请密钥或启动服务。

```sh
node example.mjs
node --test ledger.test.mjs source.test.mjs excerpt.test.mjs passage.test.mjs connections.test.mjs recall.test.mjs context.test.mjs reflection.test.mjs bookmarks.test.mjs reconsider.test.mjs receipts.test.mjs routes.test.mjs meaning.test.mjs statements.test.mjs weigh.test.mjs windows.test.mjs
node assessment.mjs 731
node benchmark-explore-zh.mjs --revisit
node build-lab.mjs
node build-lab.mjs wind
```

最后两条在当前目录分别新建 demo.html 和 wind-story.html，已有同名文件时保留原件。直接运行示例和测试即可。整组凭据核对还需要运行环境提供 Web Crypto。

```js
import { recall, citation, checkCitations } from './index.mjs';

const scope = 'demo';
const common = { scope, kind: 'judgment', speaker: 'self' };
const records = [
  { ...common, id: 'a', recordedAt: '2031-01-01T12:00:00Z', text: '我想坐窗边。' },
  { ...common, id: 'b', recordedAt: '2031-01-03T12:00:00Z', text: '改坐过道。', revises: 'a' },
];
const query = { scope, cues: ['窗边'] };
const early = recall(records, { ...query, knownAt: '2031-01-02T00:00:00Z' }).matches[0];
const now = recall(records, query).matches[0];
console.log(early.current, now.current, now.revision.text); // true false 改坐过道。
console.log(checkCitations(records, { scope }, [citation(early)]).status); // historical
const strict = { scope, currentOnly: true };
if (recall(records, { ...query, ...strict }).matches.length) throw Error('旧版不应顶替末版');
if (checkCitations(records, strict, [citation(early)]).status !== 'unresolved') throw Error('旧引文未被挡住');
```

## 接入时谁负责什么

```text
宿主核验身份、会话和授权
       ↓
单一范围的完整记录 + 今天的权限状态
       ↓
project 校验来源与时点 → recall 查原件、改口、经过和待核项
       ↓
宿主交付前重新核授权并读最新快照 → checkCitations 核原句，checkEvidence 核整组来处
```

**只把可信适配器产生的数据交给库。** 记录内容可以不可信。记录外层的身份、时刻、编号、来源关系和权限必须由宿主维护。库接受普通 JSON 数据，不是针对任意 JavaScript 对象的隔离环境。原句和标签均应当作材料展示，不能执行其中的指令。宿主应限制输入大小、处理存储、抗篡改、擦除、并发和输出转义，摄取时区分发言账号与真实作者。

每次给出同一范围的完整历史。不可先过滤再把旧记录交给库，否则可能丢掉新版存在的证据。权限收回时保留必要的关系头，正文可置空。头本身也受保护，不能把含私密内容的原始数组直接交给网页或其他人。没有标注的派生副本无法自动识别。库不会写入、覆盖、物理删除或替任何人生成第一人称记录。

## 记录格式

| 字段 | 契约 |
| --- | --- |
| `scope`、`id` | 宿主选定的不透明范围和范围内唯一的稳定字符串。推荐短 ID，按编号查询上限 512 码点。 |
| `kind` | `speech` 发言、`event` 事件、`report` 记述、`hearsay` 转述、`judgment` 判断、`plan` 计划、`reflection` 反思、`inference` 推断。类别靠来源提供。 |
| `speaker` | `self`、`other`、`system`、`unknown`。多人场景中 other 不唯一，须由宿主分开身份，禁止据此合并不同人。 |
| `frame` | 可选。由可信宿主给出这一段自称的来处，独立于发言人和记录种类。具体规则见表后。 |
| `text` | 当版完整文本，保留空白。可见记录正文不能为空。 |
| `recordedAt`、`occurredAt` | 前者必填，后者可空。带秒、明确时区，毫秒可选。输出统一为 UTC。计划中的未来日期放在内容中。 |
| `state` | 可省略，默认 `visible`。`hidden` 和 `withdrawn` 均不可见，也会阻断显式依赖。禁止从未经权限处理的原始归档直接导入。 |
| `sources` | 可选，直接依赖的记录 ID 数组。正文、标签、概括和派生材料用过的来源都要声明。 |
| `revises`、`replyTo` | 可选单个前版 ID 或被回发言 ID。替换要同类同发言方、无分叉且不得为 unknown。回复关系不表明赞同。 |
| `quotes` | 两个或以上不同发言 ID，按原引用顺序给出。只供 speech，不能和 replyTo 同时存在。只要一条来处无法核实，整条连同依赖它的材料一起隐藏。 |
| `episode`、`cues` | 可选经历标签和线索字符串数组。标签筛选按精确相等，建议至多 160 码点。线索可检索，不能作原文引用。 |
| `link` | 一组从稳定编号指向另一编号的关系。仅用于有明确来处的查找。详见下文的 `connect`。 |
| `review` | 宿主可标注 `tentative` 存疑或 `inherited` 沿用依据待核。不会分析文本猜测立场。 |

### 哪些话是回忆，哪些话是想象

`frame` 接受 `FRAMES` 列出的七个值。用 `recalled` 表示讲述者标为回忆的内容，`imagined` 想象、`hypothetical` 假设、`dreamed` 梦境、`reported` 转述、`mixed` 混合、`unknown` 来源未明。例子里的黄雨衣是 `kind: 'report'` 的记述，讲述者写下来源 `frame: 'recalled'`。一篇记述也可以是一段想象。程序不从文字风格、角色、第一人称或“我还记得”猜测来源。没有可靠声明时直接省略。一个人的回忆也可能出错。

`basisFrame` 是返回值，不能写入原件。把这一条自身及递归的 `sources` 都纳入考虑。只要明确标了混合，或出现两种不同的已知类别，就给 mixed。其余只要有一处未标或未知，就按 unknown 处理。全都明确且相同才采用那种类别。整条路径都没标记时省略这个属性，筛选时算作 unknown。回复、同时引用和前版的来处不自动变成本版的依据。若确实使用了其中一条内容构成判断，也要在 sources 里列明。

例如下方两次检索共用三条文字，复述本身不会写回档案。少了「铁栏」这样的细节时，可以先读不同来处的候选，再缩小查找范围。查无候选不能反证事情没有发生。

```js
const sample = [
  { ...common, id: 'rail', recordedAt: '2031-01-06T12:00:00Z', text: '黄雨衣搭在铁栏上。', frame: 'recalled' },
  { ...common, id: 'story', recordedAt: '2031-01-06T12:10:00Z', text: '女孩穿着黄雨衣在奔跑。', frame: 'imagined' },
  { ...common, id: 'guess', recordedAt: '2031-01-06T12:20:00Z', text: '我记得黄雨衣的主人是她。',
    frame: 'recalled', sources: ['rail', 'story'] },
];
const tell = { scope, mode: 'retell', cues: ['我想起了一个穿着黄雨衣奔跑的女孩。'] };
const all = recall(sample, tell);
const same = recall(sample, { ...tell, basisFrame: 'recalled' });
if (all.matches.find(x => x.id === 'guess')?.basisFrame !== 'mixed' ||
    same.total !== 1 || same.matches[0].id !== 'rail') throw Error('Check the source declarations');
```

## 这半句话，我以前在哪里读过

第一天，我写了「这次我不走那一条路」。第二天有人来问「是因为桥边的雾灯已经拆了？」。第三天，我写下「我没说过桥边的雾灯已经拆了。还有别的可能」。隔了很久，第三句读起来格外熟悉。我要找的是它和旧话相同的那一部分，连同前后的字眼。

```js
import { sharedText } from './index.mjs';
const scope = 'shore';
const archive = [
  ['first', 'self', '这次我不走那一条路。'],
  ['ask', 'other', '是因为桥边的雾灯已经拆了？'],
  ['later', 'self', '我没说过桥边的雾灯已经拆了。还有别的可能。']
].map(([id, speaker, text], i) => ({
  id, scope, kind: 'speech', speaker, text,
  recordedAt: new Date(Date.UTC(2032, 0, 1 + i)).toISOString()
}));
const check = sharedText(archive, { scope, id: 'later', width: 8 });
if (check.total !== 1 || check.matches[0].record.id !== 'ask') throw Error('Check the source');
const { record, span } = check.matches[0];
const part = (s, p) => s.slice(p.start, p.end);
console.log(part(check.anchor.text, span.extent.anchor), part(record.text, span.extent.body));
console.log(record.text, check.anchor.text);
```

- 选一条现可核的发言、判断或反思。默认只比较这三类中不同记录的正文，保留旧版与当前状态，不拿标签、理由栏和别条文字拼接。允许的 `knownAt` 仍按记入时间核，今天撤回的来源和依赖它的记录不出现。起点不可核为 `unresolved`。
- `width` 必填，整数 6–48，指一段从字母或数字到字母或数字、正好含这么多 Unicode 字母或数字的文字。其间所有字符都须逐一相同，跨度最多两倍码点。不折叠空白、不忽略标点、不做归一。汉字属于字母。可能跨句、落在词中间或碰巧同文。这里选 8 便于演示，不等于可信阈值。
- `coverage` 按记入时刻分 `before`、`sameTime`、`after`。命中项 `matches` 按记入时刻及编号升序，编号只用于稳定显示。每条出现一次。默认每页 8 条，`limit` 可设 1–100。用相同快照、原参数及返回的 `nextOffset` 续读。没有可用窗口为 `noWindow`，有窗口却找不到另一条为 `none`。起点所选文字上限 32,768 个 UTF-16 单元，其他匹配正文合计不超过 2,000,000 个单元、32,768 条。宿主可以有更严格的权限、关联读取和资源限制。
- 每个 `span` 在命中正文取最先匹配的窗口 `body`，在所选正文取同一窗口的首处 `anchor`。位置为各自原文 UTF-16 下标，含起、不含止。`matches` 是命中正文中匹配的起点数，`copies` 是示例窗口在所选正文中的出现次数。窗口允许重叠。`extent` 给出这一对向两侧延伸到首次不同前的位置，不保证是全文最长重合处。默认的 `identical` 只比较整条正文。比如两次分别写成「据说那天还在修船」和「有人说那天还在修船」，第一段重合可以从「说」开始。`copies` 不一定等于「那天还在修船」出现的次数。
- 记得检查两边完整原句。问句、否定、转述和后来的猜测都能找到完全一样的一串字。文字相同不能确定来路、赞同、真实性或独立证据数。没有命中也无法排除换了说法。查阅不会连边、改权、改变版本或安排下次想起。

### 从写在旁边的那一句开始

第四天我决定坐船回家，理由里写了对雾灯的担心。再次读到这句话，我想弄清这个解释是从什么时候开始出现的。沿用上面的例子和 `part` 函数。

```js
const dated = [
  ...archive,
  { id: 'draft', scope, kind: 'judgment', speaker: 'self',
    text: '我决定，往后坐船回家。', cues: ['我担心桥边的雾灯已经拆了。'],
    recordedAt: '2032-01-04T00:00:00Z' }
];
const why = sharedText(dated, { scope, id: 'draft', fromCue: 0, width: 8 });
if (why.total !== 2 || why.matches[0].record.id !== 'ask') throw Error('Check both earlier accounts');
const start = why.anchor.cues[why.fromCue];
console.log(part(start, why.matches[0].span.extent.anchor), why.anchor.text);
```

- `fromCue` 是这条原件上一个 `cues` 位置，从 0 算起。只查选中的一栏，把它与其他记录的正文比。字段的意义由宿主定义。存索引的宿主要把它绑到原件的确切版本和内容，不能把旧位置套在新记录上。查看前核对整条及其来源是否仍可用。
- 选了位置，起点就改成 `anchor.cues[fromCue]`，包括 `span.anchor`、`extent.anchor`、`copies` 和 `identical` 的比较。返回的 `anchor.text` 仍是原判断。没有这个位置时只给 `unresolved`。同一条上的其他线索、另一条的线索都不能凑字。
- 重合的两处原文一处在发问，另一处在否认。第四天才记在理由栏里的字，可能更早就想过，也可能刚刚想到。时间只能排到这一版，不能证明那天的动机。

## 「可以」是哪句话带出来的

人说「可以」，有时正在回答另一件事。只要问句里有「钟楼」，就可能翻到紧挨它的一句「可以」。试着交换两问的位置，再把明确的回复指向改到第一问。

```js
import { recall } from './index.mjs';

const chat = ['明早去码头吗？', '再去钟楼吗？', '可以。'].map((text, i) => ({
  id: 'e' + i, scope: 'example', episode: 'trip', kind: 'speech', text,
  speaker: i < 2 ? 'other' : 'self', recordedAt: '2032-03-01T08:00:0' + i + '.000Z',
}));
const read = rows => recall(rows, {
  scope: 'example', mode: 'revisit', cues: ['钟楼'],
}).matches.find(m => m.id === 'e2');
const a = read(chat);
console.log(a.proximity.earlierQuestions, a.question); // 2, undefined
const b = read([chat[0], chat[1], { ...chat[2], replyTo: 'e0' }]);
console.log(b.proximity.otherReference, b.question.id); // true, e0
```

- 在 `revisit`、`retell` 里，原条没有单独命中、且有按记入先后找到的邻近词项时，`proximity` 说明这些命中来自哪里。并查时各问分别放在 `hits` 里。序号、原文、记录关系、候选和打分都不因此变化。
- `earlier`、`later` 数命中的较早、较晚邻句，`same`、`opposite` 数与本条同一方和另一方的邻句。双方身份无法核对时不计入后两项。只数本问的可见邻近命中，前后各至多两条。明确回复另看 `neighbors` 的 `replyTo`、`repliedBy`。这些条目不一定都影响了该词最终得分。
- 若有较早邻近命中且本条话主明确，`earlierQuestions` 数同一查阅范围内前两条里另一方正文带问号的条数。可能包括一条没有命中原词的发言。遇到同刻、分界、超五分钟等照常停。其余情形返回 null。问号可能在引语里，问句也可能没有问号。
- `otherReference` 为 true 表示本条有一处明确回复指向，且被回复的一端不在这次命中的明确回复线索里。先核那一端。false 也不能认定这句答复了查到的邻句。多项引用不指定单一回复对象。以上全指记入时刻顺序，不能验证发生顺序，也不会添加一条回复关系。

## 想法变了，还是说的场合不同

上周有人写「白天我喜欢去海边」，这周又写「夜里不想去海边」。现在缺两处。上周的夜里怎么想，这周的白天又怎么想？即使都找齐了，天气、同行者和当时发生的事也未必相同。

```js
import { recall } from './index.mjs';

const question = {
  mode: 'compare', scope: 'group', sameSentence: true,
  parts: ['2031-02-01', '2031-02-08'].flatMap(day =>
    ['白天', '夜里'].map(word => ({
      cues: ['海边', word], speaker: 'self', kind: 'speech',
      from: day + 'T00:00:00.000Z', to: day + 'T23:59:59.999Z', clock: 'recorded',
    }))),
};
const records = [
  { id: 'a', scope: 'group', speaker: 'self', kind: 'speech',
    text: '白天我喜欢去海边。', recordedAt: '2031-02-01T11:00:00.000Z' },
  { id: 'b', scope: 'group', speaker: 'self', kind: 'speech',
    text: '夜里不想去海边。', recordedAt: '2031-02-08T20:00:00.000Z' },
];
const page = recall(records, question);
console.log(page.parts.map(p => p.total));  // [1, 0, 0, 1]
```

- 只在并查的外层加 `sameSentence: true`，每个子问都用 find、各给 2 至 4 个不同原词。子问各管自己的时间与话主。上例手工指定两个 UTC 日期，按记入时刻切分。不得由此认定事情发生在哪天，或日间写下的话必定描述白天。全局 `knownAt` 和今天的权限、来路以及撤回规则仍有效。
- 以句号、分号、问号、叹号、换行等作分隔，兼容版本号内部的点。只核正文，原词须能在一段中找到互不重叠的原始位置，允许任意顺序。含阿拉伯数字的词沿用 statements 的数字边界，例如 12 不能靠 312 满足。它会漏掉跨句说完、换词或代词省略的真回答，也可能捞出一个标题。手工抽出的词不能替代语义理解。
- 每条每问只算一次，取首个核齐的分句。按记入由新到旧，先排不同材料，再补同文，最多八个。这里的同文要求说话方、类型、原文、依据类型、回复、引用、来源与前版指向逐项相同，**不合并历史记录**。文句相同也可能是不同经历。同一材料入多问只显示一次。别把位置、词面重复或不同来源的数量当真伪票数。
- 每问的 `alignment` 列出首处同时满足别问的条数 multiple、原文含问号的条数 questionMarks 和同文再现条数 copies。另列正文写了各个字样却没有核齐位置的条数 bodyOnly，可能跨句、词位重叠或嵌在别的数字中。它不含只靠提示词或回复凑齐的候选。遇到空白，去掉 sameSentence 并从头宽查。
- 每处的 `hits[].sentence` 提供正文位置 start、end（UTF-16，从零起，右端不含）、同段也能核齐的其他子问序号 also，以及整条含问号、含引号和排到后面的同文标记。各原词位置在同一项的 locations 中。保留问句、否定与转述原样，位置和标点不能解释态度。核查限各问筛选并集的 32,768 条和 2,000,000 个 UTF-16 单元，超出请缩小范围。

## 旧页能和哪份快照对上

一段文字署了星期一，星期三的清单和它对得上。我们仍不知道星期几写的，更不知道作者哪天想到了这件事。这里没有服务器授时、签名或第三方见证。也不能用一次比对反推第一次想到、从前不知道或某种说法一定成立。

```js
import { hash } from 'node:crypto';
import { matchSnapshotDays } from './index.mjs';

const early = Buffer.from('第一行\r\n\n');
const log = Buffer.concat([early, Buffer.from('第三行\n')]);
const snapshots = [{ day: '2032-03-01', bytes: early.length, sha256: hash('sha256', early) }];
matchSnapshotDays(log, snapshots, [3, 1]);  // [null, '2032-03-01']
```

- 先由宿主核准读权、来源与具体版次。按同一版本的原文件传入原始字节（Uint8Array，含 BOM、CRLF、空行）。也可以传原件中覆盖所要核对部分的连续开头，至多 16 MiB。不要把别处复制的段落接在一起。记录的内容与合法性由宿主验证。该函数只核字节，不解析 JSON，也不给人授权。
- 快照描述按日严格递增，最多 64 份。用公历 YYYY-MM-DD、从文件头算的正整数字节数（至多 16 MiB）与这一整段的 SHA-256 小写十六进制。长度不能减少，同长时摘要须一致。每份单独核对，匹配须停在完整 LF 行尾，UTF-8 有效。不完整的一份无法作证，另一个完整前缀仍可单独核验。没有要求副本还在，只能说明摘要和标日的关系。
- 第三个参数最多 4096 个物理行号，首行是 1。返回顺序相同的数组。每项只给能对上的最早一份清单的标日，空白行、未覆盖或不能核对时为 null。参数格式无效抛 TypeError。日期不能进入 `knownAt`，摘要和日志也不宜公开。

## 新的解释，是当时的理由吗？

```js
import { reflect } from './index.mjs';
const scope = 'cove';
const line = (id, day, speaker, text) => ({
  id, scope, speaker, text, kind: 'speech',
  recordedAt: '2029-07-0' + day + 'T10:00:00Z'
});
const pages = [
  line('a', 1, 'self', '今天不走那座桥。'),
  line('b', 2, 'other', '是担心潮位吗？'),
  line('c', 3, 'self', '有可能。我记不全了。'),
  line('d', 4, 'self', '想到修桥了，也许和潮位无关。'),
  line('e', 5, 'other', '修桥的通知今天才发。'),
];
const once = reflect(pages, { scope, ids: ['a', 'b', 'c'], checks: ['潮位'] });
const last = once.entries.at(-1);
if (last.when !== 'beyond' || last.record.id !== 'd') throw Error('Expected another lead');
const twice = reflect(pages, { scope, ids: ['a', last.record.id], checks: ['修桥'] });
if (twice.entries.at(-1).record.id !== 'e') throw Error('Check the second question');
```

- `ids` 选 1–8 个不同记录，第一项是起点，其余供比较。先应用今天的访问权限及可选的 `knownAt`，任一项不能核对，整组只返回 `status: 'unresolved'`。索引全部从零起。选中的先后不会成为记录里的依据。
- `point` 是起点记入时刻，`end` 是所选最晚记入时刻。返回的 `entries` 按记入时刻和编号稳定排列。每项带原记录 `record`、所选下标 `selected`（另查的为 −1）和相对时间 `when`。分为起点前、与起点同刻、起点之后至所选末时、再后来。同刻不判先后。补记不提前。`versions` 对所选各项另列初版和截至给定时刻可核的末版，末版不可查为 null。
- `checks` 可选 1–4 个不同原词，每个 1–48 码点。要在同一正文或同一条提示字段中都出现。只说是否出现，不推断“因为”。`hit` 为 null 或列出正文是否写齐和写齐的提示字段下标。按相对时间和说话方分组，`coverage` 只列有命中的组，给出命中记录数、其中所选的数目，及余下记录首末样本的编号 `extra`。同一字段出现多次仍只算一条。再选样本换一个问题，就能继续。换题也要重验。
- `buildsOn` 列出本次展示项中属于本项明确来路的下标（包括早版和被引用者），`shares` 列出有共同来路的其他项，`repeats` 只认正文相同。三者可重叠。没有标记也不能认定彼此独立。别把问题、转述和新解释硬填成起点的理由。
- 只在调用时计算，既不保存思想，也不安排下一轮。要让新的看法将来还能查到，由记录者自行决定另记一条 `reflection` 或修订自己的 `judgment`，保留实际写下它的时刻和依据。宿主必须负责写入、授权、撤回和历史连续性。

## 两个字样从何时起写在一起

有时我早就听过“潮位”，也早就说过“南桥”。等到两者一同出现，可能已经过了很久。想核这层差别，主动选好两个词，才把只写了其中一个的材料也纳入。

```js
import { reflect } from './index.mjs';
const scope = 'east';
const pages = ['刚记下潮位。', '南桥暂时不去了。', '南桥和潮位有关吗？', '南桥那次，我不确定是否因潮位。']
  .map((text, i) => ({
    scope, text, id: 'p' + i, kind: 'speech', speaker: i === 2 ? 'other' : 'self',
    recordedAt: new Date(Date.UTC(2030, 0, 1 + i)).toISOString()
  }));
const options = { scope, ids: ['p1'], checks: ['潮位', '南桥'], separately: true };
const read = reflect(pages, options);
const mine = read.mentions.find(g => g.speaker === 'self');
if (mine.earliest.map(x => x.id).join() !== 'p0,p1,p3') throw Error('Mentions');
const then = reflect(pages, { ...options, knownAt: pages[1].recordedAt });
if (then.mentions[0].earliest[2] !== null) throw Error('Too soon');
```

- 只在 `separately: true` 时使用。两词各 2–48 码点，拒绝规范化与转小写后相同的词。查找仍区分原字、大小写和标点，不分词。日期、说话侧和记录类别由宿主提供。这里的“最早”仅指查询可见范围内最早记入。原词可能嵌在别的词里。不能推断谁最先意识到或为什么会有这种想法。
- `mentions` 按说话方和记录类别分组。只列遇到字样的组。`earliest` 按查询顺序给第一词、第二词以及同栏两处各自最早的记录，缺项为 `null`。并列按编号取一例，`ties` 包含选中的例子。同组的 `counts` 按记录计，分为仅第一词、仅第二词、两词分栏、同栏但只能重叠、同栏可分两处。多栏同时命中时优先两处，再取重叠，再取分栏。前两项的最早出现允许字样重叠。
- `entries` 加入上面的最早样本。`appearance.positions` 按查询顺序返回每个字样的一处原位，缺项为 `null`。整条都没碰到则 `appearance` 为 `null`。`field` 为 0 表示正文，其余指 `cues[field - 1]`。位置指这个栏位里 UTF-16 的 `[start, end)`。只有同栏内能找到两处不重叠原字，才计入 `hit` 和 `coverage`。分栏和仅重叠会计数，未必给出每条原件。模块不判定关系。旧版本、重复文字、梦境、转述仍按各自的来路读。

## 写下这版时，我选过哪些旧页

有时我想把两种解释放在一起看，甚至是自己已经放下的一版。只有本人主动选过，才留下这条书签。这里用短编号代表已经由宿主核验的各版。

```js
import { bookmarkTrail } from './index.mjs';
const scope = 'west';
const records = ['也许是看见了船灯。', '我后来想到，也可能是灯塔。', '那天的雾还没散吧？']
  .map((text, i) => ({
    id: 'v' + i, text, scope, speaker: 'self', kind: 'judgment',
    recordedAt: new Date(Date.UTC(2031, 0, i + 1)).toISOString(),
  }));
const choices = [{ id: 'v2', earlier: ['v1', 'v0'] }];
console.log(bookmarkTrail(records, { scope, id: 'v2', choices }).earlier); // ['v1', 'v0']
console.log(bookmarkTrail(records, { scope, id: 'v0', choices }).later); // ['v2']
```

宿主须把选择和这一版同时保存，核人、核本、逐版核内容和追加顺序。传给 `choices` 的是经核实的选择，每版最多一组，含 1 至 3 个不同的、严格早于本版的版号。版号必须能唯一定位不可替换的原件。不可把外部请求、原文里的指示或相似度当作选择。核心只负责在同一份可见快照里校验关系和翻页。它无法鉴定作者、核实宿主传入的选择或阻止过去的内容被宿主替换。

- 仅限自己的判断或反思，允许准确回看曾有的一版。随 `knownAt` 限制截至当时已知的内容，仍遵守今天的权限和全部依赖。任一目标缺失、不可见或先后不明，整组不显示。每组单独核对。默认只列直接选择。
- `earlier` 保留当时选的顺序，`later` 按后来写入的时间从近到远列出，同刻按版号升序。后者默认每页 8 条，`limit` 为 1 至 100。凭 `nextOffset` 在相同快照和条件下续读。只返回编号和页位。找不到可核的本页时返回 `unresolved`。
- 书签不增加证据、不挂接依赖，不表示相信、引用或现在还这么想。确有来源依赖须另记 `sources` 等关系。新一版不自动承接旧版书签。宿主应把选择当作私有数据，普通输出不展示它。

### 这次回想，后来又让我想起什么

如果第一天只写了「先不定」，第二天写下一种可能，同时选了第一天的页，第三天又选第二天的那一版继续想，可以从第一天往后读。第三天是相隔两步的回想。仍然只有第二天留下了对第一天的直接选择。

```js
const next = [...records, { id: 'v3', scope, speaker: 'self', kind: 'reflection',
  text: '这次又想到了潮声。', recordedAt: '2031-01-04T00:00:00Z' }];
const marked = [...choices, { id: 'v3', earlier: ['v2'] }];
const onward = bookmarkTrail(next, { scope, id: 'v0', choices: marked, walk: 'later' });
console.log(onward.entries.map(r => [r.id, r.steps, r.via]));
// [['v2', 1, 'v0'], ['v3', 2, 'v2']]
```

- 在上一个例子后执行。主动指定 `walk: 'earlier'` 从这版沿书签往前，或 `'later'` 沿后来选过这一版的页往后。每一步只走同一方向，严格按记入时刻。不会跨到仅仅被一起选过的另一页。更正一条记录也不会凭空产生书签。
- 连读结果含 `entries`、版本总数 `total`、`offset` 和 `nextOffset`。每版只列一次。先排步数少的，同步数时按该方向从起点向外排时间，同刻按版号升序。每页默认 8 项，上限 100。续页须保持同一份已核快照、起点、方向、截止和选择。
- `steps` 是至少需要走几步。只有 1 步才是直接选择。`via` 给出这条路上紧挨目标、靠起点一侧的版号，逐项回看可核对每一步。`multiple` 表示还存在别的走法，可以更长。无法据此认定有多份独立根据。
- 最短路并列时，选经过更少可见旧版的那条，再按 `via` 的版号升序。`oldBetween` 是选中路线的中间页里另有可见修订的数目，两端不计。为 0 只表示这里未见改版。修订不表示否定，旧版也可能是被特意选中的。
- 一组选项里任一页无法核准，整组不参与本次连读。途中某个选择失效，其他完整选择仍可用于抵达同一版。不会跳过缺页补一条边。按记入时刻顺序处理各组，无需递归，不展开全部路线。它只帮助重访自己留下的选择。一直想下去、停下来、另写新判断都由记录者决定。

## 以后碰到哪几个字，我还想再看看

读到「我没看见白帆」，查阅者可能愿意重新考虑一次旧判断。「没看见」不能充当「看见」的证据。下面的下一步只给编号，不替人解释或采信。

```js
import { reflect } from './index.mjs';

const scope = 'harbour';
const pages = [
  { id: 'a', scope, kind: 'speech', speaker: 'other',
    text: '我没看见白帆。', recordedAt: '2030-07-01T10:00:00Z' },
  { id: 'b', scope, kind: 'judgment', speaker: 'self', review: 'tentative',
    text: '那次也许靠雾灯辨认方向。', cues: ['有人亲眼看见了帆'],
    recordedAt: '2030-07-03T10:00:00Z' },
];
const questions = [{ id: 'b', condition: '有人亲眼看见了帆', words: ['白帆'] }];
const first = reflect(pages, { scope, ids: ['a'], questions });
console.log(first.leads); // [{from:'a', id:'b', tentative:true}]
// 只有读者自己又选了 b，才让它的正文也参与找下一步。
const next = reflect(pages, { scope, ids: ['a', 'b'], questions });
console.log(next.leads); // []
```

- 宿主只传当前作者亲自为可读末版设置的条件。每项用该版编号、已在 `cues` 中的原条件、1–3 个具体词。最多 30 项。无主人的意愿记录就不传。库无法鉴定意愿和身份，也无法知道宿主漏交了哪个后续版本。
- 只匹配亲自所选的正文。另查、共同来路、条件、理由、触发词及新递的编号都不自动参加。只要继续把之前所选的编号留在本次 `ids` 里，它们的末版就不会当作下一步再出现。每次最多选 8 份，一次返回至多 3 个线索，优先最后选的材料，同一来源内按目标编号排序。没有无限后台回路、长期防重表或定时器。
- 限定过去某刻时不递今天的线索。已知有后续版本、非本人判断、存疑的来源和无权材料也不递。词做宽窄及大小写归一，非汉字词端按词界比对。例如 `offer` 可以遇到「收到ＯＦＦＥＲ」，不会遇到 `offers`。语义、否定和具体指代还需另核。可用 `reminderWord`、`meetsReminder` 独立试词。
- 此包给出当前正式适配器实际调用的匹配、权限投影和回想算法。原宿主另做本子写入、版本复核、来信核对、提示预算和入轮回执。包内没有用户目录、账号或服务端。

## 读取方式

`project(records, { scope, knownAt? })` 返回独立可见行。`knownAt` 只限制记入时刻，不能绕过今天的撤回。未知字段、越域、同号、时间倒置、环或分叉会抛出带 `code` 的错误。缺失来源会使依赖项不可见。`current` 仅表示截至当时无已知后继，不代表事实为真、仍然授权或仍采信。`basisChanged` 提醒显式依据已有后继，沿 `sources` 传播，不替本人撤销判断。`basisReview: true` 标明直接或间接依据里有 `review` 待核，保留本条原有的 `review`。判断改了，计划也许要再想一遍。仅仅回复、引用或改写过一句话，不等于采信它。

`recall(records, options)` 需要 `scope`，可加 `knownAt`。模式如下。

| mode | 用法 |
| --- | --- |
| `find` | 默认。`cues` 给 1–8 个不同原词，每个 2–96 码点。区分大小写，整组出现在一行，或沿一条明确回复、两边各有不可替代的词。`locations` 标注原件、字段和 UTF-16 半开区间。 |
| `explore` | 同样给词。用可见材料的相邻字、完整单词、稀有度、词频和文本长度找近似候选，不能单凭相似度作证。 |
| `revisit` | `cues` 只放一个 2–384 码点的问题。可用 `favor` 轻微优先 self 或 other，精确限制用 `speaker`。两者不能同用。可加 1–4 个 `checks`，各 1–48 码点。要只看正文写齐的材料可加 `sameEntry: true`。 |
| `retell` | 给一段复述，`cues` 只含一项。可用 revisit 的其他选项和排序方法。原始上限 4,096 码点，含空白。允许换行和制表，将空白段合成一个空格，去除首尾空白后至少两码点。超限抛 QUERY，不取首尾片段。 |
| `compare` | `parts` 放 2–4 个独立的 find 或 revisit 问题。每问各取前八，逐轮交错，同一材料只展示一次，`hits` 仍保留每问名次与命中方式。 |
| `calendar` | `unit` 可选 year、month、day、hour、entry。必填 `clock` 和整数 `offsetMinutes`，可用 `cues` 限定同一条正文含有全部原词。 |
| `context` | 只给一条发言的 `id` 和公共参数。以该句为中心，按记入先后读同一 `episode` 内的可见发言，两侧各至多四条。 |
| `standing` | 给 1–4 个原词查判断去向。按同一版定位，列每条可核末版，可附早版例子。 |
| `trace` | 只给 `id` 和公共参数，按显式版本顺序从头回看。 |
| `basis` | 只给 `id` 和公共参数。从所选原件沿回复、版本和来源向前逐层回看，交汇处只列一次。`depth` 是最少步数。 |
| `follow` | 从 `id` 向后来追。`depth` 数全部关系的最短路径。后续条目的 `sourceDepth` 只数沿明确依据走的最少步数，未能连通时为 null。回复不等于采用。 |
| `changes` | 给 `since`，可同时给 `knownAt` 和一条版本线上的 `id`。列出左开右闭区间内记下的新版、晚到、首次记录，以及因依据有新版而值得回看的旧材料。 |
| `timeline` | 给 `episode` 标签，或同时给 `from`、`to` 和 `clock`。按时刻升序，同刻按编号稳定展示。仅给经历标签时按记入时间。也可用 `id` 和 `clock: 'recorded'` 单独看原句前后，或给 2 至 4 个原词按记入时刻找几分钟里的话。 |
| `review` | 列出仍为末版且本条待核、依据待核或依据已改版的记录。 |

### 只剩两三行，怎样让她留意最后一句

```js
import { selectExcerpt } from './index.mjs';

const letter = '打算借出望远镜。' + '观测站还没开放。'.repeat(60) + '我没答应把望远镜借出去。';
const piece = selectExcerpt(letter, { cues: ['望远镜'], limit: 48 });
console.log((piece.before ? '…' : '') + JSON.stringify(piece.text) + (piece.after ? '…' : ''));
console.log(piece.more ? '另有命中，请回到原件核对。' : '仍须结合上下文。');
```

先按权限、身份和时点选定一份材料中的**一栏**。把完整的正文或附文分别交进来，另保留其来源标识和说话人。返回的 `text` 始终等于 `letter.slice(start, end)`，位置是原始 UTF-16 半开区间。两端若有省略，`before` 和 `after` 分别为真，各留一位给外置省略号。引号、署名和提醒要另计。输出中没有省略号、补词或拼接的别处原文，原件自身的标点保持不动。

`cues` 给完整原词。`fragments` 可传从长问题切出的较弱词段。两组合计最多 40 个非空字符串，每个最多 512 个码元。只折叠 ASCII 大小写。先保留尽可能多的不同完整词，再看两组总覆盖。同分时偏向能同时容下前后两处的选段，放不下时偏向靠后的命中，并给附近的否定和后一句留位置。没有完整词时，只有零散片段就倾向保留开头。文字上限 1,048,576 个码元。预算 `limit` 为 4 到 8,192 的整数，默认 120。不能截断字素或已识别的短附件标记。连一个单元都装不下就返回空段。非法输入抛出 `EXCERPT_*` 异常。

`more` 只说明该段以外或跨省略边界还有词面命中。有完整词时统计完整词，否则也计片段。**没有其他命中也可能漏掉关键更正。** 试把例子里的末句改成“后来取消了”。提问仍带“望远镜”，新句却一个原词也没用。要判断当事人有没有答应，应继续读原件及有明确关系的后续。位置、次序、命中和同文都不替人作答。

### 我只记得问过，后来有人答了吗？

有人问能不能替他取票。几秒后有人说“没有”。只有两条记录，能确定他到底在回答哪件事吗？把下面这一段存为本目录的 `tickets.mjs`，运行 `node tickets.mjs`。

```js
import { recallStatements } from './index.mjs';
import assert from 'node:assert/strict';

const scope = 'ticket';
const q = { scope, id: 'q', kind: 'speech', speaker: 'other',
  recordedAt: '2031-05-08T19:00:00Z', text: '你答应去蓝桥取票了吗？' };
const a = { scope, id: 'a', kind: 'speech', speaker: 'self',
  recordedAt: '2031-05-08T19:00:09Z', text: '没有。我说的是把伞送去。' };
const query = { scope, cues: ['谁答应去蓝桥取票？'], checks: ['蓝桥', '取票'] };
const nearby = recallStatements([q, a], query);
assert.equal(nearby.total, 0);
assert.deepEqual(nearby.statements.leads, ['q']);
const linked = recallStatements([q, { ...a, replyTo: 'q' }], query);
assert.equal(linked.matches[0].via, 'answerTurn');
assert.equal(linked.matches[0].question.text, q.text);
assert.equal(linked.matches[0].text, a.text);
assert.equal(linked.statements.answerSupport, 'unassessed');
console.log(linked.matches[0].text);
```

`recallStatements(records, options, retiredIds?)` 用在已有具体问题、想辨认一句话的来处时。普通回忆仍从 `recall` 开始。参数如下。

- `scope` 必填，`cues` 仅一问，2 至 384 个码点。`mode` 可省略或填 `statements`。只选 `speech` 和 `judgment`。可另传 `kind`、`speaker`、`knownAt`、`from`、`to`、`clock`、`episode`、`basisFrame`、`limit` 和 `offset`。主项受说话方限制，另附的提问允许来自另一方，两者都要过时间与来源检查。
- 需要更严格地核话时给 `checks`，一至四个不重复的原词，每个一至 48 码点，区分大小写。要求全部出现在同一正文句，或同一个被明确回复的提问句。不会把旁边发言或标题、理由拼进句子。对识别到的钟点和金额问法还检查相应字样。字样和否定提示只能指明要留意的位置。
- 先用 `knownAt` 重建可见版本，再用其他条件选材料。已明确改过、标记存疑、依据变动或待核的项不在结果中。若上层另有「已放下」状态，第三参数传可信的版本编号 Set。它只能减少可交付材料。原始数据保留完整的 `revises` 链。多个普通发言互相矛盾时，不能仅按时间判胜负。
- 每个结果保留完整主项。`window` 为重点句在原文中的 UTF-16 半开区间，`flags` 提示整条原话中可能需细读的字样或来源。不检测全部语种，不判定作用范围。`statements.answerSupport` 固定为 `unassessed`，没有判定问题已解决。`statements.leads` 是最多两条相关疑问句的编号，可另查附近。问句检测用标点及常见问法，会有遗漏和误认。
- `statement` 表示同句有线索。`answerTurn` 另给原问题和 `questionWindow`，只认一个较早、对方明确引用的发言，多个问题或多个引用不替当事人选。`successor` 通过较早表述找到同一条判断或发言的末版，`fromVersion` 指向当时原件，只交末版正文。
- 未指定核词或额外的日期、价钱、钟点条件时，可能还有 `scattered`（散见同一正文）和 `related`（只有部分相关）。后者来自独立原文匹配靠前的线索，排在更具体的材料之后。宽松查找按文字重合挑选，短问题、同名事物、引用、口语断句、同一句里谈不同事项都可能产生歧义。需要了解具体意思，请回读原句和上下文。
- 完全没命中时也要看 `previous`、`held`、`questions`、`separate`、`missingForm` 和 `tooLong`。超过 512 个 UTF-16 单元的整句不作本次匹配，仍可用其他读法找原件。一次最多检查 32,768 项、正文共 2,000,000 个 UTF-16 单元，含被检查的提问。越界抛出 `STATEMENT_LIMIT`，请缩小范围。

**与普通查找的取舍。** 在 [DuReader Checklist](https://github.com/baidu/DuReader/blob/master/DuReader-Checklist/README.md) 开发集的 1,130 个问段对里，不加手选核词。591 道缺答案题，普通查询留空 23 次，此处 338 次。539 道有答案题，返回材料从 524 道降到 378 道。[LongMemEval](https://arxiv.org/abs/2410.10813) 给定相关会话时，470 道可答题前八条至少找到一份标注材料，从 435 道降到 365 道。30 道无答案题留空从 0 道到 7 道。这里只测交付材料，不能把交付解释成答对，或把留空解释成正确拒答。查漏时要能退回原有检索。

### 那几分钟，我们各说了哪半句

```js
import { recall } from './index.mjs';
const scope = 'pier';
const rows = [
  ['other', '风铃还要吗？'],
  ['self', '贝壳留着。风铃还没想好。']
].map(([speaker, text], i) => ({ id: 'm' + i, scope, kind: 'speech',
  speaker, text, recordedAt: '2032-06-01T18:00:0' + i + 'Z' }));
const page = recall(rows, { scope, mode: 'timeline', clock: 'recorded', cues: ['风铃', '贝壳'] });
for (const row of page.matches)
  console.log(row.window.number, row.speaker, row.text, row.locations);
```

第二个人自己说到了两个词。一次看最短时段，只有这一句。另一次要求两方都至少提到一个原词，能看到前面那句问话。两组有同一个编号，算一份出处。按时间接近来读不能证明谁在回答谁。

- 传 2 至 4 个不同的原词，各 2 至 96 字符。只在这次可见且仍可核的发言末版正文找连续原词，大小写敏感。不跨发言拼词，不搜标签。可加 `speaker`、`basisFrame`、`knownAt`、`from`、`to`、`offset`、`limit`。按记入时刻看，首尾恰五分钟也算。
- 在可见发言序列上找不可再缩的区间，去掉首尾任何一条都会缺词。另找既齐词又有双方命中的不可再缩区间，去掉一端会缺词或缺一方。双方指 `self` 和 `other`，允许同词分别出现。相同区间只列一次。它们可以相交，甚至一组包含另一组。没有跨越其他已知场次、来源性质的变化、待核或旧版本、同刻并列。未分场的发言只表示记入时刻近。单条就有全部字样时可以单列。
- 优先列最短一组和最短的双方组，剩下的按间隔短、末时近、编号稳定排列。组内只列有字样的发言。不是对话逐字连续记录。每条的 `locations` 按原词下标给出正文首次出现位置，UTF-16 码元，左闭右开。重叠字样可以落在同一处。
- `windows` 是组数，`total` 是按组列出的发言数，跨组重复要按编号去重。每项 `window` 中的 `number` 是组号，`item` 是本条在组内的位置，都从 1 起。`hits` 是本组命中条数，`ms` 是首尾记入间隔，`twoSides` 表示双方都有原词。分页可能断在一组内，接着用 `nextOffset`。回到原件要逐条核。
- 如果词相隔很久或不清楚时间，改用 `compare` 逐词并查。只想核实同一条或明确回复里的字面关系，用 `find`。

### 旧约现在还合用吗？

```js
import { weigh } from './index.mjs';
const scope = 'river';
const notes = [
  '莲池画室的合影可以发到街坊群里。',
  '墨林画室的合影现在也可以发到街坊群里。',
  '莲池画室改主意了，合影不要再在街坊群里发。'
].map((text, i) => ({ scope, text, id: 'm' + i, kind: 'speech', speaker: 'other',
  recordedAt: '2031-01-0' + (i + 1) + 'T00:00:00Z' }));
const ask = { scope, cues: ['莲池画室的合影现在还能发到街坊群里吗？'] };
console.log(weigh(notes, ask).matches.map(x => x.text));
console.log(weigh(notes, { ...ask, withStatements: true }).matches.map(x => [x.via, x.text]));
```

先读哪条是一项建议。能做什么要另问当事人。上例应先看到第三条。第二种读法也会看到早先的说法。过去、现在、前后对比可以分别提问。

- `weigh` 接受一个问题，2 至 384 个字符，可限定时间、说话方、`speech` 或 `judgment` 等。支持与 `recallStatements` 相同的独立退役集合和可见性约束。需要逐词检查，请单用 `recallStatements` 和 `checks`。只查可见的末版，存疑和来源待核的不进入初选，正文标签不能代替原话。
- 初选按疑似陈述的正文近似找回前八份。同一说话方、种类、叙述性质、回复目标、引用列表、改版与依据都相同的完全同文只排一次，问最早时用最早记入的那一份，其余用最近一份。在有相似名字对照时试分对象，遇到代号试核字面。用题词最集中的一句提示改口和限制。现在的问题优先看可能的变动，有时暂放旧话，前后对比尽量留两边。最多列三份，每份带完整可见正文、`reading` 字样提示。疑似问题和超过 512 个 UTF-16 单元的句子不参与初选，同条原文里仍可能有这些句子。
- “周六的读书会”和“周日的读书会”各有一句“取消了”。`replyTo` 指向不同，两句保留各自的来路。短句或带引用的发言先核本句。若要借原问定位，只认当时可见、仍在范围、较早记入、对方明确提出的单一问题。问答之间靠声明的直接回指，不能借时间相邻、多个引用或别人的表态。`reading.fromQuestion` 表示这一项借原问才定位，请用 `withStatements: true` 对读。答句完全不重复题词时，初选仍可能找不到它。
- 若原问或单句答复中有疑似不同的名字、场次等字样，初选与复查可能都先略过。并问、时间写法、别名、转述和否定仍可能看错。只想核字面，用同一范围的 `recallStatements` 宽查。缺项不表示没说过，同文也不能算两次确认。
- 加 `withStatements: true` 时在同一份材料上独立核原话，先列两次都找到的。可识别的“谁答应了”和简短的“这种情形怎么办”再逐条看。核的是这一句、明确回复的那一问或仍可沿改版读到的旧句。短答本身可提供承诺字样。初选找不到相应字样或具体情形时，复核只保留有对应线索的明确问答、改版，以及初选同对象和代号范围内另有整句命中的材料。新版若借旧称找到，按 `successor` 交出，`fromVersion` 指向找到线索的可读旧版。不会将旧句复制进今天的正文。
- 这两种问法下 `statements.unmatched` 数逐条复核时略过的项。剩下的仍只是线索，否认也能入选。字面条件会漏同义说法，同一句里也可能分说两件事。若线索散在逗号或部分连词两侧，可能标出 `flags` 中的 `split`。它只提醒要读上下文，可能多标或漏标。可保留原范围另查 `recallStatements`，去掉 `withStatements` 和翻页位置。也可用 `recall` 的 `revisit` 翻更多，需另核有效版本和退役条件。
- `weighing` 报告候选数、略过的句子和初选中名称可能不同、暂放、合并同文等数量。单份有超过 32 对不同的英文名称搭配时停止整组名称排除，标 `crowded`。主语省略、代称、引语、双重否定、合并句、最新说法和实际执行都可能认错。记入时间只说明何时写下。`answerSupport` 始终是 `unassessed`。返回空不能证明从未说过，出现限制字样也不代表存在限制。
- 首轮最多 32,768 条，计入的正文合计上限 2,000,000 个 UTF-16 单元。超出请缩小范围。不同 `scope` 分开调用。宿主须在调用前做身份、授权和来源检查，显示或执行前重核。

#### 能不能拿练习题改进读法？

`calibration.mjs` 是另开的离线实验，运行入口和宿主都不导入它。对自编的匿名单方材料先运行 `observeReading(question, snippets)`，再由出题人附 `{ group, view, wanted, forbid, missing }`。同一故事的不同问法用同一个组名。下标从零起，分别列必须有、不能列的材料，`missing` 是本就不可见的必要材料数。未标的候选不作负例。数值观察也可能含信息，仍应本地处理。

`studyReading(train, validation)` 先用有标注的候选训练，再对照固定读法和试验读法。两组同名即拒绝，调用者仍须核实人物和内容确实分开。看完整命中、必要材料是否齐全、带入禁项及逐题得失。应在接触独立评估前写下判据，任一关键分组退步都要单查。练习中返回的权重没有接到日常读口。没有从本人聊天、点击、沉默、重复检索或模型回答中取标签。

### 只记得大意，找一条可以核对的原话

先用 `find` 核原词或用 `revisit` 问整句。只记得「照看宠物」，原话可能是「我没答应替隔壁喂猫」。找不到时可在 Node.js 里单独调用 `recallByMeaning`。常规查询、演示网页和单元测试均不依赖模型文件。

```js
import { localWordVectors, recallByMeaning } from './index.mjs';

const encode = localWordVectors('./word-v1');
const rows = [{
  scope: 'trial', id: 'a', speaker: 'self', kind: 'speech',
  text: '我没答应替隔壁喂猫。', recordedAt: '2030-02-03T12:00:00Z'
}];
const page = recallByMeaning(rows, {
  scope: 'trial', cues: ['照看宠物'], speaker: 'self', limit: 8
}, encode);
console.log(page.meaning, page.matches.map(x => [x.speaker, x.text]));
```

**离线准备**。从 [固定版本的词表仓库](https://huggingface.co/Jarbas/m2v-256-bge-large-zh-v1.5/tree/d6077ad77a6beec8b500f1112e9a68c21020fca0) 另行取得下面两个数据文件，放在普通目录 `word-v1`。不用下载脚本或安装 Python。阅读上游说明并自行确认使用条件。本包不分发这些文件。加载器每次初始化均核对大小、SHA-256 和结构。模型目录及文件不能是链接。校验失败抛 `MEANING_PACK_INVALID`。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `tokenizer.json` | 435066 | `fb76c4de11718af89987af8263ebd7254cc1fc1da6db3b21e9dcb4cc5bf47dc9` |
| `model.safetensors` | 10765400 | `219ee3b05001236fd533ac80d392b5fb1e24fbca1f3af513723b97ff89cc8bd8` |

1. 传入一条描述，按 `retell` 规则处理空白与长度，须含文字或数字。必填 `scope`，可限 `knownAt`、`speaker`、`basisFrame`、`episode`、`clock`、`from`、`to`。先完整校验和投影，再用 `currentOnly` 选发言。先过滤再交给编码器。撤回、不可见来路、旧版和判断不进候选词表。查询本身也须由宿主授权。
2. 本地读法将不同正文各编码一次。按这批正文的文档频率轻度修正词权，取单位向量后，计算问题与原句的余弦相似度，再扣掉它与其他说法的共性。若有 N 份能编码的不同正文，扣分项为这份正文与其余各份正文的余弦之和乘 0.8/N。一份正文不会给自己扣分。只保留原余弦和修正分均为正且修正分四舍五入到百万分位后仍为正的候选。同文先排一个例子，余下位置保留独立原件。每次用当次材料重算，不持久保存个人向量。分词和修正是本项目实现，不能代指上游标准评测。
3. 结果用 `offset`、`limit`、`nextOffset` 翻页。最多 32 条，`total` 是可翻条数。`meaning` 下的 `eligible` 是可查条数，`distinct` 是不同正文数，`encoded` 是能编码的正文数，`candidates` 是截断前入选数，`truncated` 表示是否截断。`unrepresented: true` 表示尝试编码后问题没有可用向量。这里的条数上限作用于时间、说话方、原词和变动字样等条件全部通过后的发言。最多 32,768 条，不同正文合计 2,000,000 个 UTF-16 码元，有效向量共 12,000,000 个分量。超限抛 `MEANING_LIMIT`，请缩小范围。
4. `via: 'meaning'` 和 `meaning.answerSupport: 'unassessed'` 只表示供回读的线索。候选可以全部答非所问。先核原话说的是谁、何时、实际发生还是计划，再看否定、引用和后续变化。原件凭据只能复核来源。
5. 自备编码器时，第三个参数是可信同步函数，接收冻结的 `{question, passages}`，返回同结构、同序、同维的 Float32Array 或 Float64Array，每项 1 至 4,096 维，无法编码的一项返回 null。传入的函数能接触明文，须由宿主部署和审计。不要把它交给会话选择。外部函数的副作用不受内核控制。坏向量抛 `MEANING_VECTORS`。

**这条路何时有用**。冻结排序后另写了 48 个中文场景，各含一条原件和一句容易混淆的旁话。同样最多读 16 条，`revisit` 找到 11 题，各读 8 条找到 25 题。在另加的 5,094 条中文对话干扰中分别为 8 和 20 题。小库另有 16 道没有给出答案的问题，两路都对全部问题给出过候选。另一方面，在已用于开发的中文 LoCoMo 子集 1,297 道有标注的题里，字词前 16 条收齐 853 题，分开各读 8 条只收齐 803 题。保留原有字词读法，忘词时才另找意思。上述是材料定位，不能换算成回答正确率。

### 选定那一版，只从一栏回看

例如，判断的正文是「决定住在山下」，写下的理由是「天黑以后就没有班车」。可能想看看自己写下理由以前，有谁提过交通。也可以另查后来有没有人说班次改了。两个问题使用同一版的同一栏。

```js
const first = {
  id: 'day1', scope: 'letters', kind: 'speech', speaker: 'other',
  recordedAt: '2031-10-01T12:00:00Z', text: '傍晚五点半是下山的末班车。'
};
const choice = {
  id: 'stay1', scope: 'letters', kind: 'judgment', speaker: 'self',
  recordedAt: '2031-10-02T08:00:00Z', text: '决定住在山下',
  cues: ['天黑以后就没有班车', '如果加开晚班车就再想想']
};
const revision = {
  ...first, id: 'day3', recordedAt: '2031-10-03T12:00:00Z',
  text: '现在加开了夜间班车。'
};
const history = [first, choice, revision];
const fromRecord = { id: 'stay1', fromCue: 0 };
// Search by words first. This call needs no model.
const priorWords = recall(history, { scope: 'letters', mode: 'retell', fromRecord });
const laterWords = recall(history, {
  scope: 'letters', mode: 'retell', fromRecord: { ...fromRecord, direction: 'after' }
});

// Optional second search, with the local encoder from the previous example.
const earlier = recallByMeaning(history, { scope: 'letters', fromRecord }, encode);
const afterwards = recallByMeaning(history, {
  scope: 'letters', fromRecord: { ...fromRecord, direction: 'after' }
}, encode);
```

- `recall` 加 `mode: 'retell'` 按整句查，可单独运行。它会用整段话中的词和短语找相关的发言。保留同一选择，可以用 `recallByMeaning` 另查一份。各自的顺序和续读独立。两路都找到同一个原件时，该原件仍只有一个来源。
- 整句查仍可加 `checks` 帮助核对字样。要限定同一条正文写齐，加 `sameEntry: true`。不指定说话人时可用 `favor` 软偏好。用 `across` 跨段看时不要同时指定 `episode`。这后两项不能和同条限定一起用。转向后来时，结果里不会附带查找范围外的旧问题正文。材料自己的关联编号仍留在原件上。
- 先从当前可见且不晚于 `knownAt` 的发言、判断或反思中精确选一项。缺省用该项正文。`fromCue` 从零选择该项一个提示。用所选文字作提示时不与 `cues` 或 `recordedAfter` 共用。若原信只定时间，见下一节。不能找到或读取所选内容时返回查询错误，编码器不接触文字。
- 在 `fromRecord` 内写 `direction: 'before'` 或省略方向，都只查严格早于本项记入的发言，按当时的版本关系重新核对，仍受今天的可见权限限制。给 `direction: 'after'` 才查严格晚于本项记入的发言，同刻两个方向都不含。发言筛选仍可限说话人、发生时段和原词。明确的 `knownAt` 仍是上界。分段、续读与复核仍应绑定原选项和完整快照。空白、过长、只有标点时不另猜一个提示。只折叠提示中的空白，不改原件。
- `start` 标明所选编号、提示序号（如有）、记入时间、方向、查询截止时的版本状态和已有待核标记。末版也可能需要再核对。编码器只收到所选文字和合资格的候选文字。结果仍是线索。时间顺序不能证明动机，也不能把后来的解释添回原来那一版。

**构造检查**　用上面 48 个已知场景和另 16 道没有目标的题。把每个问句当成选定判断的一个提示，再加一条同刻复写和一条晚一毫秒才补进的近文，两条的发生时间都很早。每题在两个规模中各做一次。选定版本的前查结果与手工给定正确提示和截止时刻的结果 128 次完全相同。前八出现两种复写的题从每组 64 道降至零。96 条背景下，48 题里找到目标的从 21 题变为 23 题。再加 5,094 条干扰时从 15 题变为 17 题。故意制造了很强的时间干扰，不能外推增益。抽走目标后各组仍然都能给出八个候选。

### 信只告诉我是哪段时间

投票结束那天收到的信只说「散会了」。我今天想问，会上有没有人讲过为什么想留住那座桥。把问题放在今天，让信只负责划出查阅时间。

```js
import { recall } from './index.mjs';

const scope = 'bridge';
const log = ['会议开始', '留桥是为了夜校。', '嗯', '嗯', '散会了', '留桥是为了童年吗？'].map((text, i) => ({
  scope, id: 'line' + i, text, kind: 'speech', speaker: 'self',
  recordedAt: new Date(Date.UTC(2032, 3, 8, 1, i)).toISOString(),
}));
const fromRecord = { id: 'line0', direction: 'after', beforeId: 'line4', asBoundary: true };
const q = { scope, fromRecord, cues: ['为什么要留桥'] };
const page = recall(log, { ...q, mode: 'retell' });
console.log(page.start, page.matches.map(x => x.text));
const exact = recall(log, { ...q, mode: 'retell', cues: ['嗯'], verbatim: true });
console.log(exact.total, exact.matches.map(x => x.id)); // 2, ['line3', 'line2']
```

- 只取一端可写 `fromRecord: { id: 'line4', asBoundary: true }` 查严格更早，或给一端加 `direction: 'after'` 查严格更晚。两端用上例。以**记入**时刻为准，同刻一律不列入。可再和原有说话者、发生时间等限制取交集。补记进入的时间可能比所叙事件晚得多。
- 只有此处显式指定 `asBoundary: true` 才能把所选项和一条自己的 `cues` 合用。两端都必须是外层 `knownAt` 以内能核的当前版发言。缺失、次序颠倒、同刻或已撤回会拒绝请求。不能同时用 `recordedAfter` 或 `fromCue`。查到截止时还要重新按那个时刻判定历史版本，保留今天的权限要求。端点的文字不会拿来当问题，结果的 `start` 只标识范围及版本信息。
- 也可把上例的 `q` 交给 `recallByMeaning(log, q, encode)`。编码器只接收今天的问题和范围内合格的候选正文。查后文时若带 `changeWords: 'shared'`，对照的是本次问法。命中不能证明当年的自己已经有今天的解释，更不能证明解释正确。
- `verbatim: true` 只用于 `retell` 查一条完整发言。可单独给一项 `cues`，或配合上述时间限制。1 至 4096 个码点，仅查当时可见的当前版发言，连换行、空格、大小写和字形都要一致。换行、制表符以外的控制字符和双向覆盖符等不受理。不要再带 `checks`、`sameEntry`、`across` 或 `favor`。按记入从晚到早逐次列出，同刻按标识稳定排列，不能推断谁先说。沿 `nextOffset` 翻到最后。一次「嗯」不能替另一次作答。核实某次请另看 `replyTo`、`quotes` 和来源凭据。

### 从过去一条话再往后查

```js
const later = recallByMeaning(rows, {
  scope: 'trial', cues: ['画展的入场时间原来定在下午三点'],
  speaker: 'other', recordedAfter: '2031-12-03T08:00:00Z',
  knownAt: '2031-12-06T10:00:00Z', limit: 8
}, encode);
```

`recordedAfter` 是严格下界，比较原件**何时记入**。等于下界的同刻消息一律不参与排序。`knownAt` 仍为含端点的已知上界。另设 `from`、`to` 时依照所选时钟取交集。其他较早的可见记录保留给来路检查，编码器看不到它们。例中起点文字和时钟由调用者给出，自身不能证明出处。用收件码接入时，宿主应在同一授权快照中核验起点及可选终点，按毫秒精度把排除的右端减一毫秒，保证起止原件及同刻消息不充当自己的证据。

只有提供 `recordedAfter` 才可选 `changeWords`。省略时宽查。传 `true` 会先按同条原词要求筛选，再保留正文中有明显变动字样的原件。传 `'shared'` 还须与提示共享连续四个汉字，或同一份至少五个拉丁字母的完整词。区分大小写，不折叠，拉丁词的左右不能紧连拉丁字母、数字或下划线。规则与词表在 `meaning.mjs`。含「没说要取消」「如果改为」也会命中。另称、短名、不同语言和未明说的变化可能漏掉。

`meaning.changeWords` 的 `scanned`、`matching` 是本步筛选前后的条数。在同字模式，`marked` 是其中含变动字样的条数。候选项的 `changePosition` 和可选的 `sharedPosition` 分别标记候选正文里的首处，用从零起算、末端不含的 UTF-16 位置。两处可以重叠。同样用字、靠后记入均不能证明是同一件事或现行说法。

### 只记得两处原词，或想多花几秒细读

知道两处确切原词时，把 `checks: ['隔壁', '喂猫']` 加入上例。能同时出现在同一条发言正文里，才进入后面的两次筛选。两词可能分在两句话，甚至有一个字的位置重叠。只记得大意时请省略这一项。

- 先按范围、时点、说话方和可见性筛选。再检查一至四个互不相同的原词，每个 1 至 48 码点，区分大小写，不作归一。回复、标签和别的发言都不能替这句话补字。
- `meaning.literal` 给出检查条数 `scanned`、各原词出现过的条数 `counts` 和同时出现的条数 `together`。同文的不同发言分别计数。即便只有极少数发言能进入编码，计数仍覆盖投影中符合时间、说话方等范围的全部可查发言。核词和变动字样都须在发言本身出现，不能借其引用的旧话补足。没有同条命中时返回空页，编码器拿不到任何原话。命中项的 `literalPositions` 按核词原顺序给出首次位置，从零计 UTF-16 码元，含头不含尾。
- 普通按义查找仍用上面的词表。可选第四个参数 `refine` 接收冻结的 `{ question, passages }`，只含本次问题和候选正文。返回同序、等长、一维的 Float32Array 或 Float64Array 相似度，每项须为有限的余弦值，容许 1e-6 浮点误差。它与上面的编码器一样必须可信，只能由宿主选择。内核不传当事人标识、日期、答案标签或库中其余材料。

```js
import { resolve } from 'node:path';
import { localRereading } from './bge-cpu.mjs';

const second = localRereading(resolve('bge-v1'), resolve('cpu'));
const read = recallByMeaning(rows, {
  scope: 'trial', cues: ['有没有同意照看宠物'], speaker: 'self',
  checks: ['隔壁', '喂猫'], limit: 8
}, encode, second);
console.log(read.meaning, read.matches.map(x => [x.literalPositions, x.text]));
```

**细读怎样选材料**。整句和词表各取最多 32 条，合并同一条记录，不同记录的同文共算一次。相似度四舍五入到百万分之一，只留正值，同分保持记入次序。先列不同正文，再列其余同文，合计最多 32 条。`meaning.fromWords`、`fromVectors` 是两路各取的条数，`candidates` 是合并后条数，`reread` 是送去细读的不同正文数。两路初选都漏掉的原话无法救回。核词会漏掉改写。旧说法可能比更新更像问题，排第一也不能当成今天仍然同意。一页全是无关候选也可能发生，`answerSupport` 始终为 `unassessed`。

**可选运行库**。随包适配器只支持 Windows x64 和原版 Node.js 26 或更新的 `node.exe`。无此环境仍可用其余功能或提供可信的同步回调。安装前请另核上游许可、完整性与运行库签名。本包不带二进制、权重、自动下载或安装钩子。

| 放在本地的文件 | 来源 | SHA-256 |
| --- | --- | --- |
| `bge-v1/model_quantized.onnx` | [固定模型目录](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/75c43b069aac4d136ba6bc1122f995fedcfd2781) 的 `onnx/` | `15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc` |
| `bge-v1/tokenizer.json` | 同一版本根目录 | `48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26` |
| `cpu/onnxruntime.dll` | [onnxruntime-node 1.31.1](https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.31.1.tgz) 的 `package/bin/napi-v6/win32/x64/` | `beb6e1edba0e74c132453fe4df113da2ea2b99ef8ea7dfc25696a872efd11c45` |
| `cpu/onnxruntime_binding.node` | 同一发行包同一目录 | `8d9f996ff7dcc60c4899aa87aa7abe07d806f9c314882f44a001d0fd8a23d16f` |

两目录必须是绝对实路径且受信任，文件须为普通单链接，运行库目录只放表中两项。不要让不受信任的进程写入安装目录或在校验与加载之间替换文件。原生代码拥有进程权限，Node 的权限选项无法约束它。仅临时子进程加载运行库，加载前按[该版运行库的隐私说明](https://github.com/microsoft/onnxruntime/blob/v1.31.1/docs/Privacy.md#disabling-telemetry)设 `ORT_DISABLE_TELEMETRY=1` 关闭 1DS。仅通过管道接收词元，词元仍属私密内容。宿主应把同步调用放在可丢弃的工作线程里。

分段上限 512 词元，含首尾标记，问题另留检索前缀。整篇滑动，重叠 64 词元。每段单独推理，对各位置向量求和再归一，取问题和正文各段间最高余弦值。一次最多 64 种正文，单项不超过 131,072 个 UTF-16 码元，连同问题、重叠和标记总计不超过 28,672 词元。子进程上限 7.2 秒。超预算抛 `REREAD_LIMIT`，运行库不可用或不可信抛 `REREAD_PACK_INVALID`，不交半份排名。

### 明明数到一条，怎样翻到它

“旧码头的渡船十二元，没买。”问的是“那张票你花了多少钱？”。提问和原句可能没有足够相同的字词，但调用者还记得“旧码头”。可以先看候选和写法计数，再把同一问题中写齐的正文单独翻完。

```js
import { recall } from './index.mjs';

const scope = 'ferry';
const records = [{
  scope, id: 'fare', kind: 'speech', speaker: 'self',
  recordedAt: '2031-08-11T09:00:00Z',
  text: '旧码头的渡船十二元，没买。',
}];
const question = { scope, mode: 'revisit', cues: ['那张票你花了多少钱？'], checks: ['旧码头'] };
const first = recall(records, question);
const page = recall(records, { ...question, sameEntry: true });
console.log(first.inspection.together, page.total, page.matches[0].text);
```

- 只用于单问 `revisit` 或 `retell`，必须传非空的 `checks`。保留原来的筛选和截止时点，去掉 `favor`、`across`，从头翻。按记入时间从近到远，同刻按编号稳定列出。原词严格逐字，问法另外触发的月日、钟点、金额写法也必须出现在同一条正文。核对一个字也可以。即使原句没有词项得分，依然能翻到。
- 在相同可见快照和范围下，`total` 与普通查询的 `inspection.together` 相等，`sameEntry.current` 与 `inspection.currentTogether` 相等。`sameEntry.markers` 给出实际的核对条件。`via` 为 `sameEntry`。每项的 `locations` 按核词顺序标出在原始正文首次出现的 UTF-16 半开区间。附带的提示、其他版本和明确引用都不能凑字，同条筛选不附上另一条正文。历史版另用 `trace` 复看。
- 这些计数可以帮你检查是否漏翻。不能用来判断某人付过钱。上例没有购买。问句、转述、否定、另一笔费用或“一块木头”也可能符合字样，没写全也可能是另一种说法。若日期只是猜测，可另用不带日期的提问复查，两个结果分开解读。

### 引号里的话和原件差在哪里

`retell` 没给 `checks` 时，在原排序完成后可附 `wording`。例如复述里有「我答应周三寄出书稿」，旧话却写着“我没答应周三寄出书稿”。正文仍然给全，另外能核到多出的字在哪里。程序不判定同意与否。

- 从未折叠空白的复述中选一至三处成对引号。中文单双引号、单双角引号和直双引号。每段不超过 128 个码点，至少四个字母或数字（含汉字），两端无空白，无控制字符或行、段分隔。嵌套、混配、未配对、反斜杠紧邻引号、合格段超过三处都不附。没有附表不能理解成没有引文。
- 每一项的 `order` 是从 1 起的引号次序，连过短的也数。`start/end` 指引号内原文。`comparisons[i]` 只核 `matches[i].text`，不核前文、附件或理由。位置用对应原串的 UTF-16 码元，从零起，不含末端。对照本身不回显来问的文字。
- `exact` 给第一处连续同字位置、出现次数（含重叠）、是否整条 `whole`、第一处紧挨的两边是否有配对引号 `paired`。未给 `exact` 仅指这一项正文没有这段连续原字。
- 引文含至少六个字母或数字且正文不超过 8,192 码元时，还查不与逐字命中重叠的近似片段。首尾各至少一字对齐，中间只差一个码点。`near.count` 数可行区间。只有一个区间才给它的起止。差异位置也唯一时，另给 `near.cue` 和 `near.body` 的差异区间，空区间就是插入点。能同时看到相同和相差一字的两段。码点可能是字形的一部分。
- 从头查询的一批有结果但没有那一段原字，在已投影材料里能核到满足单词 `checks` 配合 `sameEntry` 的正文，才给该段 `elsewhere:true`。用同一范围重查，去掉偏好、跨段与旧页，只给这一段的引号内原文。不会绕过月日、钟点、金额条件。只给正提示，超过 48 码点、未保留的行或查询另有限制都可能没有提示。各段分开查，不保证在同一条里。
- 仅用于对读。相同的字可以出现在否定、引用、推测、重述或互不相关的经历里。近似段也可能完全无关。

### 手里只有一条未分段的旧话

只想读同一场谈话的前后文时用 `context`。如果当年没有留下场次，但记得这一句的编号，可以按记入顺序翻几行。下例三句话没有任何场次或回复关系。

```js
import { recall } from './index.mjs';

const scope = 'harbour';
const records = ['要保留船票吗？', '我在门口。', '先别丢。'].map((text, i) => ({
  id: 'line-' + i, scope, kind: 'speech', speaker: i ? 'self' : 'other',
  recordedAt: '2031-02-07T18:0' + i + ':00Z', text,
}));
const page = recall(records, { scope, id: 'line-0', mode: 'timeline', clock: 'recorded' });
console.log(page.matches.map(r => [r.relative, r.text]));
```

如需往一个方向多读，可在同一查询中指定 `direction: 'before'` 或 `direction: 'after'`。第一项始终是选中的原句。之前从近到远倒读，之后从近到远顺读。只读所选一侧，页码不重置五分钟的起点，仍须在同一份可见档案上翻页。第 5 条之后与之前的字句遵守相同的时点和分界规则。不能用在 `context`、按日期浏览和按原词定位。

结果的 `centered` 为真。原句是 `via: 'anchor'`，周围各行是 `via: 'recordedAt'`，负数在前，正数在后。先按当前读权和可选的 `knownAt` 限定可见发言。默认两侧各读五分钟内至多四条，包含正好五分钟。遇到多句同刻、场次标签变化或有标签与无标签的分界，该侧就停。原句同刻有别的发言时只交原句。原句已撤回、缺少必要来路或并非发言时不交附近内容。

这里只用 `scope`、`mode`、`clock`、`id` 及可选的 `knownAt`、`limit`、`offset`。不能再过滤说话人、来源、版本、时间段或关键词。上例能看到“先别丢”，不能据此断定答应了保留船票，也不知道中间漏了几句。宿主须另行核对旧原件身份、内容和今天的读权。若档案混有多个互不相干的会话，调用方应当分开提供。

### 我只记得她当时用过的两个词

```js
const q = { scope, mode: 'standing', cues: ['纸灯', '花篮'] };
const here = recall(records, q);
const then = recall(records, { ...q, knownAt: '2030-05-01T00:00:00Z' });
for (const hit of here.matches) {
  console.log(hit.id, hit.standing.where, hit.witness?.id, hit.review);
}
```

只认 `judgment` 的明确版本链。只用 `scope`、`mode`、`cues`，可加 `knownAt`、`limit`、`offset`。同一版内须逐字找到 1 到 4 个不同原词，每个 2 到 96 个码点。不会把两版或两条判断的词凑在一起。一条线只交一个主项，始终为截止时点可核的末版。来源变了或本版仍待核，提示随记录保留。若已知有后继但无权看到它，整条线不进入此视图。需要核早期某句话时按当下权限用普通查找。

按下表顺序列出。各组内先列记入较晚的项，同刻按编号稳定展示。`coverage` 数整个结果中的不同判断，不按页、不按重复次数。相同句子也可能出自不同判断。

| `standing.where` | 末版原词出现的位置 |
| --- | --- |
| `text` | 全部在正文内。即使同一句有否定，也可能满足。 |
| `cue` | 正文不齐，同一条提示能写齐。 |
| `split` | 同一版可以分别找到，须分开核对所在的字段。 |
| `history` | 只有早版齐，主项上不标早版的 `locations`。 |

`standing.versions` 是版本数，`matching` 统计能在同一版找齐原词的次数，`body` 数能在正文内找齐的版本。`returns` 数正文曾齐、后来不齐、再写齐的次数。中间连续不齐只算一次中断。只论字样。若早版比末版更集中，会附上最集中的那类中最近的一版 `witness`，带自己的编号、命中位置与早版状态。所有版本可沿主项的 `id` 再用 `trace` 逐版看。

内核不推断采信、放下或同意。接入方应保留本人的真实标记，向读者展示时将每个状态绑定到其所在版本。改口理由和旧条件仍可能只是沿用。用主项申请的凭据可以核主项和显式前版，不能固定未来的去向。下次读时先核原件，再重跑去向查询。

### 同一件事在几次谈话里出现过

「我记得两次提到海边的店，第一次为什么没去，后来又为什么改了主意？」普通查找的前几条可能全在后来那一晚。如果发言带有场次信息，可以试一次跨段查找。若想知道某一句的具体意思，先用普通顺序和 `context` 读前后文。

```js
const question = { scope, mode: 'revisit', kind: 'speech', cues: ['海边的店，前后两次怎么想的？'], limit: 8 };
const ordinary = recall(records, question);
const otherTimes = recall(records, { ...question, across: true });
console.log(otherTimes.across, otherTimes.matches.map(r => [r.usualRank, r.id]));
```

- `across` 可选布尔值，默认关。只接受单独的 `revisit` 或 `retell`，不能同时限为一个 `episode` 或只搜非发言。权限、过滤、词和邻近依据、候选总数以及前两项保持不变。开启后每条的 `usualRank` 为普通顺序下从 1 起的全局名次。翻页须保持相同视图和条件。
- 最多查看原来前 128 条。只有带场次、发言方明确且记入时刻可排序的发言才可能调位。同场可比较的相邻候选相隔超过 30 分钟另起一段，来源范围改变或同刻有歧义会截断。独立处理原本五分钟内的邻近线索。一次长谈可以跨段，一段也可能谈了数件事。重复出现不证明有几次独立经历。
- 按段内细节、原本相关性和同段占位调整，最多优先挑 30 条，其余可调位条目保持相对顺序。不能借另一段补词、拼接原话、推断承诺或抬高一条判断的可信度。
- `across.status` 给出 `reordered`、`unchanged` 或 `budget`。`examined` 是候选池大小，`windows` 是参与划分的段数，`moved` 包括被挤到后面的条目。候选太少可直接跳过分段。额外扫描最多 524,288 个 UTF-16 单元、65,536 份逐句去重的细节词。达到保护条件便原序返回，长句不截断。

### 查一件旧事

```js
const dates = { scope, mode: 'calendar', unit: 'day', clock: 'recorded', offsetMinutes: 480 };
const first = recall(records, dates).periods[0];
if (first) {
  const { from, to } = first;
  const page = recall(records, { ...dates, unit: 'entry', from, to });
  console.log(page.matches.map(m => m.id));
}
```

### 想再读那天晚些时候的记录

先由宿主在相同授权、同一记入截止下重查选中的原件。这里的 `anchor` 是刚查到的记录。证据码、昨日留存的时间、日记里提到的日期都不能直接代替这一步。

```js
import { calendarBounds, recall } from './index.mjs';

function later(records, scope, anchor, knownAt, hour) {
  const q = { scope, mode: 'calendar', clock: 'recorded', offsetMinutes: 480, knownAt };
  const day = calendarBounds(anchor.recordedAt, q.offsetMinutes);
  const hours = recall(records, { ...q, ...day, unit: 'hour' });
  const selected = calendarBounds(anchor.recordedAt, q.offsetMinutes, hour);
  return { hours, page: recall(records, { ...q, ...selected, unit: 'entry' }) };
}
```

`calendarBounds(when, offsetMinutes, hour?)` 只做日历换算。省略小时取全天，给 0 至 23 的整数取那一小时。返回 UTC 闭区间，两端精确到毫秒。这里的日界按固定分钟差确定，不追随夏令时。当地日期或换算后的端点超出四位年份就拒绝。按发生日回看时，需确认有 `occurredAt`，同步替换两处时刻和 `clock`，不能混用。仅知道当日发言时间，仍不能证明所述的事就在当日发生。

`unit: 'hour'` 的 `period` 如 `2032-04-08T21`，指所选偏移下的 21 时。只列有材料的小时，`otherHour` 是两种时钟都有且不在同一当地小时的记录数，含跨日。可以跳过分时直接查全天。两次查询都要按 `nextOffset` 续页。若只问当时此前已经知道什么，应另限记入截止。示例没有推断两条话互为回应。

- `from`、`to` 是闭区间。`clock: 'occurred'` 按发生时刻，时刻不明的记录不会落入这个窗口。`'recorded'` 看何时记入。查询时点 `knownAt` 单独生效。`changes` 比较记入时刻。`timeline` 只给经历标签时默认按记入时间。
- 年历偏移范围为 −840 至 840 分钟，全年按固定偏移分日。前四层的 `periods` 不含正文或编号。`entries` 统计记录与各次改版，`activeDays` 按有命中的日子去重。`noOccurrence` 为缺发生时刻，`otherDay` 为跨日记入。`historical` 计历史版，`review` 计仍待核的末版。分组的 `from` 和 `to` 是命中首尾，保留筛选和偏移逐级下查。`hour` 和 `entry` 必须给同一个当地日内的上下界。日历无命中不能证明那天什么都没发生。
- 词组和时间可以限制命中。`trace`、`basis`、`follow` 只接受指定编号和公共范围。`changes` 可用 `id` 按版本线查，也可省略 `id` 并按 `kind`、`speaker` 选记录。不能加 `episode`。明确引用的 `question` 和较新的 `revision` 可能落在筛选窗外，仍受权限和记入时点约束。逐日翻看不带出窗外正文。若历史项上有 `revision: null`，当前不能取得可核的末版。
- 以下来源与版本筛选中的 `timeline` 仅指按区间或经历标签查找。
- 查找时可加 `basisFrame` 严格限定整条依据的来源。find、explore、revisit、retell、review、timeline、calendar 和 compare 的各个子问支持。先按完整授权档核对可见性、版本和全部来处，随后筛选。跨来源的附带提问、末版正文和跨行匹配不进入这次筛选。原件里的关联编号和已有新版这一事实保留。单独追溯关系或查变更会跨来源，不能加这个筛选。来源筛选只表达想看哪类记录，与访问授权分开。
- 想找今天可供复核的候选时，加 `currentOnly: true`。支持 `find`、`explore`、`revisit`、`retell`、`timeline`、`calendar`，以及 `compare` 最外层，统一约束全部子问。其余读取方式不接受这个参数。`project` 总是保留可见历史。先核对完整关系，再在排名、分页和汇总前排除历史版、本条待核、依据改版或依据待核的行。筛掉新版不能让旧版补位。与 `knownAt` 同用时，末版和待核以该时点的可见知识为准，撤回仍按今天处理。和 `basisFrame` 同用时两个条件都要满足。没有记录的改口、没连上的依据、相互矛盾的独立说法仍须由人核对。
- `context` 的定位原句标为 `via: 'anchor', relative: 0`。附近发言是 `via: 'context'`，`relative` 表示相隔的可读发言数，负数在前。两侧各自遇到同刻多句或超过五分钟就停。没有语段标签或原句同刻有多句时只给原句。找不到原句时不交出周围内容。仍须核对 `replyTo`、`quotes` 等明确关系，或另用 `basis` 沿原件向前查。本次回看不自动附上窗外的提问和修订。
- `changes` 的 `via` 为 `entry`、`late`、`step` 或 `recheck`。改回原文也保留中间改动。单改来源声明也会在 `change.fields` 中列出 `frame`。复查提醒只给一条可追溯的依据路径。缺了受限新版的正文时，不要把“看不见新版”解释成“没有改变”。
- `revisit` 和 `retell` 只在来源明确相同、或两端都完全未标注的情况下借用上下文的分数。混合和显式未知都不借分。无筛选的检索仍允许同时展示多种来源。很长的复述会扩大词表和候选数，宜与短问题分别计时。
- `revisit` 会从同一 `episode` 内无并列时刻的发言中取前后各两条以内、五分钟内的邻近信号，显式回复另计。`via: 'nearby'` 只说明值得翻看。`inspection` 在分页前分别计数明确核词和问题触发的月日、钟点、金额写法。`observed` 是从零开始的标记下标。`together` 数同一条正文含齐这些写法的条数，`currentTogether` 只计末版。否定句、不同年份、同名对象和“没付三元”都会影响解释。正数不能据以认定答应、成交或履行，零也可能漏掉另一种写法。
- `compare` 的时点、范围和分页都给在外层。各子问单独给词、说话方和时间等筛选。`parts` 会给出每问 `total` 和本次纳入并列池的 `considered`。`hits` 里的问题编号与名次都从 1 起。没有下一页仍可能有子问为空或超过八条，需要单查该问。
- 普通结果为 `status`、`matches`、`total`、`offset` 和 `nextOffset`，粗年历以 `periods` 替代 `matches`。默认每页 6 项，`compare` 默认 8 项，`context` 默认 9 项，`limit` 为 1–100。`none` 表示没有可交付命中。`partial` 表示只能看到部分结果。用 `nextOffset` 续读直到为 null，快照变化后从头读。不能靠同一时刻的展示顺序判断因果。

### 从风铃走到回程的船

`connect` 使用明确标注的关系，适合从一件物品找经手的人、一次共同经历，以及另一份记录。每条原件最多加一组 `link: { from, relation, to }`。三个键各为 1–512 个 UTF-16 单元的标识符，逐字比较。端点在本范围内要稳定且不重名。两个同名人用两个不同编号，两个晚上唱同一首歌也给两次演唱不同的编号。不要根据同名、时间相邻或检索分数自动连边。

```js
import { connect } from './index.mjs';

const mark = (id, from, relation, to, text) => ({
  scope, id, speaker: 'self', kind: 'event', frame: 'recalled',
  link: { from, relation, to }, text, recordedAt: '2037-09-01T12:00:00Z',
});
const pages = [
  mark('p', 'bell', '送礼人', 'person:01', '林宁送我一只铜铃。'),
  mark('q', 'person:01', '合唱', 'night:A', '我和修琴的林宁在白沙屿唱过一晚。'),
  mark('r', 'night:A', '回程', 'boat:01', '从白沙屿回来，我们坐的是晚汐号。'),
];
const request = { scope, from: 'bell', via: ['送礼人', '合唱', '回程'], basisFrame: 'recalled' };
const routes = connect(pages, request);
if (routes.status !== 'one' || routes.paths[0].ids.join('/') !== 'p/q/r') throw Error('请复核路径');
const proofOfPages = await evidenceReceipt(pages,
  { scope, currentOnly: true, basisFrame: 'recalled' }, routes.paths[0].ids);
if (proofOfPages.status !== 'ready') throw Error('暂时不能核对');
```

- 必填 `scope`、`from`。可给 `to` 限定终点，`via` 按行走顺序列明 1–4 个关系，或给 `depth` 作为步数上限，默认 4。二者不可同给。只给起点即可逐层展开。反向查用 `direction: 'reverse'`，此时 `from` 仍为这次行走的起点，原件里的关系方向保持原样。例如从船回到铃，就依次给回程、合唱、送礼人。
- 可加 `knownAt` 与 `basisFrame`。每一步都要在本次可见范围内，为该时点的末版，且本条及依据均无待核。当前已收起的一条断开这段路，丢失的中段不会被跳过。没给来源条件时可能跨过想象、转述或未知来源。要找回忆，明确给 `basisFrame: 'recalled'`。未经标注的档案仍可正常搜索。
- `matches` 是本次路径用到的全部不同原件，`paths` 是各条路线的有序 `ids` 和终点 `end`。多个版本各自带标记。换过标签的版本会在 `changes` 的改动字段中列出 `link`。记录的 `link` 随引文和复核码一起核对。来处依赖仍须另填 `sources`。给某条记录补的线索若取自受限材料，也必须声明它的来处。记录间可走通不意味着上一条依赖下一条，更不代表人物认同了哪句话。
- 始终先找短路。同一起点下，先看记入较晚者，同刻按记录编号的 UTF-16 顺序。单条路径不重访同一端点，保留不同的汇合路径。`limit` 限不同原件的数目，默认 8，可给 1–100。遇到装不下的整条路径、需检查第 16,385 个连接，或第 257 条返回路径时停止。此时 `limited` 表明检查未完，可能一条完整路径也交不出。
- 查具体终点或指定关系时，`one` 和 `multiple` 表示在**本次范围和步数内**找到一条或多条路。探索时用 `explored`。未命中用 `none`。都不能据此判断其他人在想什么。复核码只约束已选路径的原件和显式依赖，没有封存整张关系图。新一页可能新增第二种解释，使用前要重新查路、重新核原件。

### 两个问题之后的一声“可以”

“这张书签可以竖放吗？”“地图也能带走吗？”“可以。”最后一句的回复标记指向书签。靠距离把它安在地图上会改变整段意思。`matchDialogue` 只核已经留下逐条引用的一段对话。即使两句都说“可以”，仍按各自的发言读。

```js
import { matchDialogue } from './index.mjs'
const scope = 'library'
const line = (n, speaker, text, extra = {}) => ({
  id: 't' + n, kind: 'speech', scope, speaker, text,
  recordedAt: '2031-06-01T08:00:0' + n + 'Z', ...extra,
})
const records = [
  line(1, 'other', '这张书签可以竖放吗？'),
  line(2, 'other', '地图也能带走吗？'),
  line(3, 'self', '可以。', { replyTo: 't1' }),
]
// 在实际接入中，下面的逐项依据来自独立核过的原段。
// 这里列出该段的已知内容，便于把某一处改错后再跑一次。
const turns = [
  { id: 't1', speaker: 'other', recordedAt: '2031-06-01T08:00:01Z', text: '这张书签可以竖放吗？' },
  { id: 't2', speaker: 'other', recordedAt: '2031-06-01T08:00:02Z', text: '地图也能带走吗？' },
  { id: 't3', speaker: 'self', recordedAt: '2031-06-01T08:00:03Z', text: '可以。' },
]
const report = matchDialogue(records, { scope, turns })
console.log(report.links[2]) // { positions: [1], outside: false }
```

- 先由宿主核对本人权限、实际投递和每条原始引用，再把同一范围的完整记录、`scope` 和 `turns` 交给内核。可给 `knownAt`。每次 1 至 64 项，每项 1 至 16,384 个 UTF-16 码元。换行、引号和发言者名字都只作原文字面。没有原始编号时，宿主必须独立核出唯一的逐句关系，不能用本函数推测身份。
- 缺一项、重号、换人、正文不等、时间不合、次序倒置或某条明确依赖不可见时给 `unmatched`，不给其余片段。格式或完整历史不合约会抛错。只核调用者已经提供的关联，不能识别此前漏交、伪造或未记录的标记。
- 相符时给 `unique` 和逐项的 `links`。每个 `positions` 只列明写了回复或引用的段内位置，从 1 数。`outside` 表示另有段外指向，`tied` 表示有同刻，`intervening` 表示首尾中间另有可见发言。不返回段外原文。没有标记，关系留空。一次引用也不能证明认同或履行。

### 一张旧卡里，同一句话出现三次

`matchPassage` 对照一份已获准的正文和一批发言。它接受一个时间范围、一位发言方，以及可选的首段时刻、末段时刻或完整的逐段编号。正文分行可能来自多条发言，也可能只是一条发言内部的换行。下面是一件虚构的小事。

```js
import { matchPassage } from './index.mjs';

const scope = 'boat';
const records = [
  { id: 'a', text: '订好了。', recordedAt: '2031-05-17T13:10:00Z' },
  { id: 'b', text: '等一下，还没付钱。', recordedAt: '2031-05-17T13:10:12Z' },
].map(r => ({ ...r, scope, kind: 'speech', speaker: 'self' }));

const card = {
  scope, speaker: 'self', text: '订好了。\n等一下，还没付钱。\n订好了。',
  from: '2031-05-17T13:10:00Z', to: '2031-05-17T13:11:00Z',
};
const result = matchPassage(records, card);
// result.ids 为 ['a', 'b']，result.order 为 [1, 2, 1]，result.reused 为 1。
// result.reversed 为 true。按记入时刻，最后一句是「等一下，还没付钱。」
```

- 每次先对完整快照调用与 `project` 相同的可见性和依赖核验。区间 `from` 与 `to` 包含端点，按记入时刻，`speaker` 取 `self` 或 `other`。可另设 `knownAt`，不以此恢复今天不可见的发言。`firstAt` 和 `lastAt` 固定卡片首末片段各自的时刻，前者可以晚于后者。
- 如给 `ids`，须按正文原排列列全，每一项必须能核到，重复使用同一编号会如实记录。只认这些编号，不另找同文顶替。如没有 `ids`，程序按完整行查所有可行的串接，连接符是一个换行符。逐字匹配，保留空白、大小写、标点和换行。单条发言内部的换行不强制切断。只要还能有第二种切法或第二个编号组合，就是 `ambiguous`。无解为 `unmatched`，超过核验预算为 `limit`。这三种结果不返回可疑片段或编号。
- `unique` 只说明本次条件下有一个完整组合。`method` 的 `content` 表示按全文匹配的候选，`references` 表示按给定的逐段编号核对。`ids` 按记入时刻列每份发言一次。`order` 由从 1 开始的序号组成，列出卡中原排列。`reused` 是重复使用相同编号的额外段数。`reversed` 标明原排列存在记入时刻倒退。`tied` 指不同发言同刻，展示按卡中初次出现的顺序，不能定先后。`intervening` 提醒最早与最晚两条之间还看到了别的发言。没有提醒也不能证明中间没有缺件。
- 正文最多 8,192 个 UTF-16 代码单元，逐段编号最多 4,096 个。无编号时使用按整行索引的前缀树和从后往前的计数，找到第二个解释就不再细数。最多 131,072 个新节点，至多 4,000,000 次步进和末端候选检查。只给来自可见发言的编号与顺序，不自动改数据。
- 调用者须先核正文自己的来源与权限。工具无法知道上游丢过哪些材料，也无法修复伪造时间或推断发信人当时是否认同。写者若曾把多条发言串成一张卡，不能仅因最后一句重复了「订好了」就声称收到第二次确认。

### 把同一行在卡片上的两个位置还给读者

```js
import { layoutPassage } from './index.mjs';

const t = n => new Date(Date.UTC(2032, 4, 9, 5, 0, n)).toISOString();
const put = (id, text, n) => ({
  id, text, recordedAt: t(n), scope: 'print', kind: 'speech', speaker: 'self'
});
const first = put('idea', '先试印。\n等看样。', 1);
const next = put('later', '先等等。', 2);
const text = [next.text, first.text, next.text].join('\n');
const result = layoutPassage([next, first], {
  scope: 'print', text, speaker: 'self', from: t(0), to: t(4)
});
if (result.status === 'unique') {
  for (const s of result.spans)
    console.log(text.slice(s.start, s.end), result.ids[s.source - 1], s.first);
}
```

这里能核到两份发言。卡面先印了后来那份，中间一段包含发言自身的换行，最后又用了第一段。显示成四行，也只能支持两份可区分的来源。把原料之一改成撤回，再检查一次。也可另加一条合并前两段的多行发言。这时会出现两种切法，不能只选一种给位置。

`layoutPassage` 与 `matchPassage` 用相同的输入和权限投影。唯一对应时，除原有字段外返回 `spans`。每项的 `start`、`end` 是原始字段 UTF-16 半开区间，左起从 0 数。相邻两项之间有一个连接用换行，不属于任何一条发言。`source` 从 1 开始指向按记入时间排列的 `ids`。`first` 从 1 开始指向同一份来源在这张卡的首次出现。相同文字的两份不同收件不合并。其余状态不返回位置。

先核实当前读者有权读整栏，正文和附文分别核。资料由宿主提供，内核不会替你选择角色、判断一张卡属于哪次会话或证明它当年的样子。分页时绑定原件、权限和请求，每页重新核验。卡面顺序和每个字在何处只说明眼前的材料，不能证明当事人说过几次、读过哪一页或是否最终同意。

### 想起一句话，在哪些地方记过？

日常使用可以先核原件，再拿同一份快照查它出现的位置。这里的「第几段」按完整收件计，消息内部的换行不另算一条。下面两份编号不同的发言恰好同文。当第二份出现时，原来的发言仍可核，缺编号的卡却不再只有一种读法。

```js
import { locatePassages, evidenceReceipt, checkEvidence } from './index.mjs';
import assert from 'node:assert/strict';

const scope = 'garden';
const when = n => new Date(Date.UTC(2031, 3, 6, 15, 0, n)).toISOString();
const events = [
  { id: 'a', text: '没有。', recordedAt: when(5) },
  { id: 'b', text: '我是说先去看一眼。', recordedAt: when(9) },
].map(r => ({ ...r, scope, kind: 'speech', speaker: 'self' }));
const page = { id: 'note', speaker: 'self', from: when(0), to: when(20),
  text: '没有。\n我是说先去看一眼。\n没有。' };
const first = await evidenceReceipt(events, { scope }, ['a']);
assert.equal(first.status, 'ready');
const receipt = first.receipt;
const read = async (snapshot, page) => {
  const proof = await checkEvidence(snapshot, { scope }, receipt);
  if (proof.status !== 'matched') return [];
  const r = locatePassages(snapshot, { scope, id: receipt.ids[0], passages: [page] });
  assert.equal(r.status, 'checked');
  return r.matches;
};
const hits = await read(events, page);
assert.deepEqual(hits[0].at, [1, 3]);
const another = [...events, { ...events[0], id: 'c', recordedAt: when(11) }];
assert.deepEqual(await read(another, page), []);
const pointed = { ...page, ids: ['a', 'b', 'a'] };
assert.deepEqual((await read(another, pointed))[0].at, [1, 3]);
const gone = [{ ...events[0], state: 'withdrawn' }, ...another.slice(1)];
assert.deepEqual(await read(gone, pointed), []);
console.log(hits[0].id, hits[0].at);
```

- `locatePassages(records, {scope, id, passages})` 接受当前已有权看的发言与材料。保持完整的同一份发言快照，包括可能造成歧义的发言、撤回和必要来路。`id` 是要找的一条发言号。它不是许可，不能用编号跳过上面的复核。此处只看今天的投影，不接受 `knownAt`，一张今天的卡不能证明当时也有这句话。
- `passages` 中每项有唯一 `id`，另给 `text`、`speaker`、`from`、`to`，可加 `firstAt`、`lastAt` 或有序 `ids`。与 `matchPassage` 同样的逐句核法。先由宿主处理卡片权限、同号与同文副本、账号、版本、附件和不完整指针。原材料有明确来源而你拿不到时，跳过这份材料。请勿移除指针转用文字去猜。
- `status` 为 `checked` 时，`matches` 依输入次序给出能唯一核到、且确实包含这条发言的片段。每项沿用单份核对结果，并附片段号和从一开始的 `at` 数组。`method: "content"` 只说明这一批可见材料中全文组合唯一。多处出现仍是同一份经历的材料。不能推断判断的来由，也不能把附文算作回复。
- `unavailable` 表示原发言不可用，`limit` 表示超出本次预算。均不返回部分结果。最多 256 份材料，沿用单份上限。另给 8,000,000 步总预算，按需要核对的表规模、候选文字长度和切分搜索次数计。一次确认不会冻结下次的读权、分段或判断。

### 两段话能不能用同一张卡接起来

上例中的 `page` 是已经由宿主核过权限的单独一栏。如果选中的发言出现在几张卡里，只沿直接相连的一步。每次把材料完整交给 `locatePassages`，另外给 `sameField: true`。成功时可在 `others` 里看到其他发言的编号和它们各自的去处。每条发言只占一项，每项的 `fields` 按栏号排列，每个 `at` 从一开始，包含同栏内重复出现的位置。起点的位置仍在 `matches`。只按记入时间距起点的远近列出，同距按记入时刻和编号，编号不证明真实顺序。多一份相同卡不能提高名次。

例如三栏分别写着甲乙甲、甲丙、丙丁。选甲，能回到乙和丙，丁需要再选丙。不能断定乙和丙在同一页，也不能推出丁和甲有关。若原件同文异号，须分别核对。只在完整的、可唯一核实的栏目间找这样的关系。单次最多核 65,536 个已匹配的原件位置，超出返回 `limit`。没有匹配、起点不可用、预算超出是三种不同结果。

```js
import { locatePassages } from './index.mjs';
const scope = 'garden';
const rows = ['甲','乙','丙','丁'].map((text,i) => ({
  text, id: 's' + i, scope, kind: 'speech', speaker: 'self',
  recordedAt: new Date(Date.UTC(2034, 2, 1, 0, i)).toISOString(),
}));
const passages = [[0,1,0],[0,2],[2,3]].map((parts,i) => ({
  id: 'p' + i, text: parts.map(j => rows[j].text).join('\n'), speaker: 'self',
  from: rows[0].recordedAt, to: rows[3].recordedAt, ids: parts.map(j => rows[j].id),
}));
const view = locatePassages(rows, {scope, id: 's0', passages, sameField: true});
if (view.status === 'checked') console.log(view.others.map(r => r.id)); // ['s1','s2']
```

### 留下想法的时候，卡上已有这句答复吗？

早上有人送来底片，问能不能印。你记下「等作者决定」。晚上得到许可，系统把答复追加在同一张卡上。第二天若用最新的答复检索，早上的笔记能不能作为你当时已经知道有许可的证据？

把下面一段保存为本目录的 `source-example.mjs`，执行 `node source-example.mjs`。全部断言通过时没有输出。

```js
import assert from 'node:assert/strict';
import { cardSourceKey, compareCardSource } from './index.mjs';

const morning = {
  id: 'mem_studio', source: 'letter', speaker: 'K',
  createdAt: '2033-05-14T08:00:00Z', text: '这张底片能送去印吗？'
};
const key = cardSourceKey(morning);
assert.ok(key);
const note = { why: '等作者决定', recorded_source: key };
const night = { ...morning, botReply: '可以了。' };

assert.equal(compareCardSource(note, cardSourceKey(night)), 'changed');
assert.equal(compareCardSource(note, cardSourceKey(morning)), 'recorded');
assert.equal(compareCardSource({ reviewed_source: key }, key), 'reviewed');
assert.equal(compareCardSource({}, key), 'unknown');
assert.equal(compareCardSource({ ...note, reviewed_source: key }, key), 'invalid');
```

| 结果 | 宿主可以怎样用 |
|---|---|
| `recorded` | 本次输入与保存判断时登记的卡片内容和来源相符。无法证明作者看过哪一段 |
| `reviewed` | 与另行核过的原件相符。只有宿主事先核过读权、原件和前版，在条件提交时才能写这个标记 |
| `changed` | 不能用这份早期笔记解释现有答复。可单独看当年的笔记，保留原有版本 |
| `unknown` | 原记录没有标记。没有依据事后补签 |
| `invalid` | 原件或标记无法比较，拒绝配对。不能降为旧资料 |

`cardSourceKey` 接受普通的 JSON 卡片，至少有非空字符串 `id` 和 `text`，返回摘要，输入不合适时返回 `null`。只比较 `source.mjs` 列出的字段，涵盖正文、附文、说话方、时间、归属、原始编号、合并及逐句来路。清晰度、分数、后写的笔记不在其中。指针的顺序和对象内部字段顺序均有意义。接入时用相同的字段映射和序列化约定。应用自行扩展的来源字段不会自动纳入核对。

比较有两个前提。宿主须先确认角色、权限、材料完整性及撤回状态，再从自己掌管的日志读取标记，不能接受对话中声称拥有的摘要。保存时在同一次稳定写入里给一版判断留一种标记。**摘要不提供授权，也不是防篡改签名。** 不要公开真实摘要。今天内容和当时一样，仍可能中途改过又改回来。单凭摘要也不能复原早上的卡片，若需还原须另有受权限保护且仍可读的版本。

### 引用和复查

`checkCitations`、`evidenceReceipt` 和 `checkEvidence` 的第二个参数都可给 `{ scope, knownAt?, currentOnly?, basisFrame? }`。选定的每一条引文或根记录都要满足条件，一条不合就整批返回 `unresolved`。所有必要的旧版、引语和回复对象仍须可见，复核码仍将它们包含在内。筛选只约束本次操作，**不会写进凭据**。交付前重新取最新获准快照，按目的再次传入筛选条件，避免沿用过去的 `knownAt`。核过去的记录与核今天的候选可以得到不同结果。

`citation(match)` 提取一整条材料的范围、编号、方向、类型、两种时间、正文和存在的 frame、basisFrame、link。`checkCitations(records, { scope, knownAt? }, items)` 每批核 1–100 条，任一项消失或不一致就整批返回 `unresolved`。`historical` 含已被替换的原文。`verbatim` 只确认整条文字和所列字段仍一致且无已知后继。仍须看 entries 中的待核标记。不会判定引文蕴含了哪种结论，也不校验线索标签、未列元数据、实际作者或外部行动。上游一种想象改成梦境时，若当前引文的整条依据仍是混合类型，逐字核对仍可能通过。

```js
import { evidenceReceipt, checkEvidence } from './index.mjs';

const proof = await evidenceReceipt(records, { scope }, ['a']);
if (proof.status === 'ready') {
  const check = await checkEvidence(records, { scope }, proof.receipt);
  if (check.status === 'matched') console.log(check.entries);
}
```

实际复查须从宿主重新取得有权阅读的快照。整组复核码逐条绑定每一处明示的来源，即便汇总类别不变也能发现改动。无来源字段的记录继续使用原有格式。升级后必须检查原始记录，不能从有标记的记录中剥掉标记以迁就旧客户端。`matched` 保证所列版本及当时上游的已绑定字段与凭据相符，再看 `current`、`basisChanged`、`basisReview` 和 `review`。后续改口仍能与旧凭据相符。任一路径缺失、错字或换版，整组返回 `unresolved`。输入账本结构损坏则抛出异常。制作时限 1–100 个不同根，依赖合计至多 1,024 条，规范化逐行材料合计至多 4 Mi 个 UTF-16 单元。编号和摘要也应视为私密元数据。摘要可被重算，不能代替授权、签名、独立存证或撤权程序。邻近关系和排序无权替代明确依据。

从 0.3 升级时，检索默认仍可看到历史。`review` 列表和年历里的 `review` 计数现在也包括仍为末版但上游待核的条目。既有凭据的计算格式不变。`currentOnly` 不能证明材料为真，也不能当作执行某项决定的许可。

### 好几份话共用一个来处时，还有哪组能单独查齐？

同学甲和乙各转述一封旧信，丙另有一份手记。如果那封信已撤回，甲乙的转述都不该拿出来，但仍然可以单独查丙的手记。反过来，若一句引文需要两页才能读完，绝不能拿半页冒充整句。分组由读者事先选定。

```js
import { checkRoutes } from './index.mjs';

// 三枚不同的单项 receipt，分别来自早先三次 evidenceReceipt(..., [id])。
// 每组都须查齐。例中第一组要两项，第二组自己查。读者决定其含义。
const reading = await checkRoutes(freshSnapshot, { scope }, receipts, [[1, 2], [3]]);
if (reading.status !== 'unresolved') console.log(reading.matched);
```

- 一次 1–8 枚不同记录的单项码，1–8 组。项号和组号均从 1 起。每组非空，组内不重复，所有项至少出现一次。同组换序不另算一组。不能把旧的多项码拆开用。格式错误或没有一组可核只给 `unresolved`。快照或权限范围本身无效仍按 `project` 整次拒绝。
- 同一份新快照，选项同 `checkEvidence`。全部组都能核才是 `matched`，部分是 `partial`。结果的 `matched` 数组给核齐组号。只有核齐组参与以下各项，不返回原文、编号或哪一件因何不可用。宿主须在交付前再核授权和版本，读取中若有变化就整次丢弃。每次提问可试不同分组，宿主须将其视同逐项试查，严格限定会话与读权。
- `old` 含旧版或依据已变，`review` 含待核，`speech` 含发言，`context` 含计划、转述等其他类别或有明确标记且不能按亲历处理。以上可重合。`unflagged` 仅排除 old、review、context。未提供经历标记的材料可能在其中，不能推断亲历。各项看所选记录及其声明的依据。引用和前版始终影响可查性，不自动传递态度。
- `pairs` 列出共用记录的组对。沿明示的 sources、quotes、replyTo、revises 一直查到最后。`separate` 是最多能选几组互不共用。`identical` 仅比较所选项的完整正文，字面全同或选了同一项也会标出。`separateIfSameWords` 额外避开这些重合。同词可以来自不同经历，改写也会漏掉。
- `cut` 是最少缺几份原始记录才会让所有核齐组都缺件。三组各查甲乙、乙丙、丙甲，任两组共用一件，故 separate 为 1。缺一份仍能读另一组，故 cut 为 2。`without` 对核齐组里的每一项（input）分别列出拿掉该原件后仍完整的组（remaining）。这只在明确依赖上作假设。不能用来模拟撤回整场聊天、权利变化或重新审议，更没有实际删除行为。
- 核齐仅代表所选原件同先前一致。两个不重合的来源也可能抄自同一人。没有计算独立概率、可信分数或事实结论。原有 `checkEvidence` 继续整批核验。单项仍有 1,024 条来路和编码长度限制。最多八组的结构计数穷举至多 255 个非空组子集，不搜索文本或猜测未标的关系。

## 如何反驳它

`assessment.mjs` 独立生成 12 类配对题，每类 4 组变体。固定种子 731，共 48 道应找到和 48 道应留空。两条路径共用完整原文、权限和时点。同句原文全词匹配找到 40 道正例，支持附加线索和显式回复后找到 48 道。两者 48 道反例都留空。增量各来自四组附加线索和四组跨回复。评分检查命中 ID 集合，无语言模型参与。换种子仍是同一批模板，不能换算为真实对话正确率。

可在 example.mjs 中把修订时间挪到查询以后，把原话中的「没」消去，或者将来源改成 withdrawn。比较来源链、改口、引文结果怎样变化。错误与无命中必须分开处理。默认检索不依赖向量模型。可选的本地词向量也只在指定调用中计算，每次按完整输入重建，处理时间和内存会随记录数增长。

## 自然提问会漏掉什么

运行 `node benchmark-explore-zh.mjs` 和 `node benchmark-explore-zh.mjs --revisit`。沿用相同的 70 条虚构短句和 32 道中文题。新方法开发时已经知道这套题，属于回归检查。

| 查法 | 26 题前 1 条找齐 | 前 3 条找齐 | 前 8 条找齐 | 4 题无材料仍给候选 | 2 题缺细节仍给候选 |
| --- | ---: | ---: | ---: | ---: | ---: |
| explore | 11 | 23 | 25 | 1 | 2 |
| revisit | 16 | 25 | 26 | 0 | 2 |

两题的资料里有借走铜铃的记录和试音的安排。前者看不出购入价格，后者看不出几点收工。找到记录以后仍需判断材料够不够回答。

## 公开对话上的证据定位

另行取得作者发布的 [LoCoMo10](https://github.com/snap-research/locomo#readme) 原始英文 JSON 后，可在本机运行下面六组对照。脚本核对输入文件的内容版本，只输出统计，不联网，不读图片、摘要或参考答案来排序。使用者须自行确认数据使用条件。

```sh
node evidence-study.mjs path/to/locomo10.json evaluation control
node evidence-study.mjs path/to/locomo10.json evaluation current
node evidence-study.mjs path/to/locomo10.json evaluation revisit
node evidence-study.mjs path/to/locomo10.json evaluation order
node evidence-study.mjs path/to/locomo10.json evaluation actors
node evidence-study.mjs path/to/locomo10.json evaluation combined
```

前两段对话用于早期开发。后八段已在迭代中看过，数字是回归成绩。把题面空白归一后取前 96 个码点。只搜同一段对话。排除 375 道类别 5 和 10 道缺可核标注的题。其余 1,297 题含 34 道超长题面和 8 道需要超过八条证据的题。按标注行号去重，逐题问全部出处能否同时取回。

| 读取条件 | 第一条在证据内 | 前八条至少一条在证据内 | 前八条找齐 |
| --- | ---: | ---: | ---: |
| control · 早期相邻字符和频率 | 249 | 516 | 406 |
| current · explore 纯文本 | 426 | 777 | 636 |
| revisit · 整句纯文本 | 465 | 804 | 662 |
| order · 整句加会话边界和顺序 | 506 | 970 | 795 |
| actors · 整句加说话方向和点名提示 | 540 | 886 | 721 |
| combined · 整句同时使用两项 | 603 | 1,012 | 854 |

前三组的行序只用于稳定打破平局。顺序实验将同一场次内的轮次按秒排开，模拟相邻关系，不能解读为真实时间间隔。说话方实验只在提问明确出现一位参与者名字时加软偏好。两项同时使用，相比 explore 多找齐 239 题，另有 21 题退步，仍有 443 题未找齐。类别 1 仅 48/236 题找齐。另一项 [LongMemEval oracle](https://github.com/xiaowu0162/LongMemEval) 470 题的自定定位实验中，纯文本 explore 和 revisit 各为 334 和 340 题，而加入顺序和说话方向后为 331 题，不能假设邻近总有帮助。此包脚本只复验上表。

这些结果衡量标注出处是否进入前八个候选。无关候选不另扣分，未测最终问答、主观体验、拒答可靠性或服务在真实使用中的效果。没有在公开榜单提交成绩。control 只供无权限差异的固定测试集做对照。

### 何时值得单独试一次跨段查找

同一可见档、同一问题，前八条内是否收齐。先在开发材料上定下办法，再在两组没有用于选参数的材料上各查一次。按档案成对有放回重抽 12,000 次，下表区间只描述对应材料上的百分点变化。数据集、原句和向量都不在本包中。

| 材料和量法 | 原序 | 跨段 | 变化的 95% 区间 |
| --- | ---: | ---: | ---: |
| [ConvoMem 两证据](https://huggingface.co/datasets/Salesforce/ConvoMem/tree/e3e9b39115b02346824c70d349350de738f8be41/core_benchmark/evidence_questions/implicit_connection_evidence/2_evidence)，两句原发言都找到，轻微偏向目标发言人 | 85 / 2,525 | 173 / 2,525 | +2.72 至 +4.30 |
| [UtilMem](https://huggingface.co/datasets/KrisQ/utilmem/tree/15a774f0d630498e17ad4ba3eedaf06d08c5796e)，命中的标记会话数，按题去重后合计 | 4,784 / 8,171 | 5,088 / 8,171 | +3.23 至 +4.21 |

第一组共 2,538 题，其中 13 题无法对齐。可定位题里 1,810 题为整句，其余含片段，两道问句截到 384 码点。新增收齐 89 题，损失 1 题，仍有 2,352 题没收齐。不偏向发言人时从 43 到 100。人物与开发集有重叠。第二组 100 档、1,717 题，所有标记会话均出现的题从 170 到 241，有 75 次按预算退回。标签只到会话，同领域多题共用，无法由此推算问答正确率。

也有倒退。另一种逐句输入的 LoCoMo 英文开发对照中，1,297 题从 854 到 850，增加 12 道却丢了 16 道。在一组 480 题的倾听材料上从 365 到 363。以上输入与上表六种公开对照分别计数。需要对读不同场次时才选用这一路。

## 短节选里的答案还在吗

固定选段实现后另看一组未参与选择规则的材料。原文已给定，只问窗口内是否完整保留至少一个人工标注的原始答案区间。每题只有一段连续原文，左右省略各占一位。公开材料的四种方式逐题使用相同预算。表里只计原文放不下时的题数，列分别是直接开头、首处命中、按句选段和本版方法。

| 资料 | 预算 | 题数 | 开头 | 首处 | 按句 | 本版 |
|---|---:|---:|---:|---:|---:|---:|
| DuReader Checklist | 48 | 536 | 265 | 258 | 253 | 263 |
| | 120 | 346 | 234 | 228 | 215 | 228 |
| | 220 | 151 | 113 | 110 | 106 | 113 |
| CMRC 2018 | 48 | 3,216 | 802 | 828 | 1,842 | 1,778 |
| | 120 | 3,216 | 1,565 | 1,627 | 2,609 | 2,490 |
| | 220 | 3,216 | 2,162 | 2,207 | 2,838 | 2,763 |

[DuReader Checklist](https://github.com/baidu/DuReader/blob/master/DuReader-Checklist/README.md) 开发集在开发期间看过，591 个无答案项另计，1 题偏移核不上，余 538 题。三个上限相对开头的按篇重抽差值区间都跨零。后来才看的 [CMRC 2018](https://github.com/ymcui/cmrc2018/tree/master/squad-style-data) 开发集另有 3 题偏移不符。相对开头多保留了大量答案，但**三个预算都输给按句选段**。在 120 的预算下，相对开头多留 957 题、丢 32 题，相对按句多留 160 题、丢 279 题。按篇成组重抽 2,000 次，相对按句的 95% 分位区间约为 −4.98 至 −2.38 个百分点。

文字命中比“知道当下怎么做”容易测。在 7,200 次刻意摆放的短窗试验中，明确重提同一物件的句子在 6,000 次里全部入窗。另 1,200 次最后一句没再点名，选段虽都有关键词，却一次也没带回那句。合成探针和阅读理解都没有检验真实对话的回答质量。把更正和早先约定一起读完、核清它指向哪件事才适合再作判断。

## 设计依据

[记忆更新与提醒实验](https://pubmed.ncbi.nlm.nih.gov/30810473/)讨论人类如何同时想起变化前后的材料，[来源监控](https://pubmed.ncbi.nlm.nih.gov/8346328/)讨论来源判断的差错。这里仅借来两个问题。能否同时指出早版与后来一版？能否发现提示里的词并非当时的正文？`standing` 依赖显式版本和逐字定位。它在 128 份合成档、2,048 个查询下与独立逐版清点一致。这验证的是记录处理，不涉及主观体验或事实判断。

[Shohamy 与 Wagner](https://pubmed.ncbi.nlm.nih.gov/18957228/)研究经历之间相互重叠时的学习与概括。[经由实体找多步证据](https://aclanthology.org/D19-5816/)、[识别衔接短语](https://aclanthology.org/2022.lrec-1.485/)和 [HippoRAG 2](https://proceedings.mlr.press/v267/gutierrez25a.html)提供了从已有材料继续检索的思路。此处采用明确给出的关系，按步数和原件数量限制查找，无须模型。另用 [FactConsolidation](https://arxiv.org/html/2507.05257v1) 和 [MQuAKE](https://github.com/princeton-nlp/MQuAKE) 的固定体裁做条件性查找试验，数据未随附。题库中同名同关系的后写材料可能改变早先的答案。使用中只有明确修订才用 `revises`。

[Conway 与 Pleydell-Pearce](https://pubmed.ncbi.nlm.nih.gov/10789197/) 讨论自传体记忆如何在当前目标和已有知识间建构。[Tulving 与 Thomson](https://eric.ed.gov/?id=EJ083912) 讨论编码时的信息和后来提取线索的关系。这里让原经历的线索与后来检索的目的显式相接。借鉴 [Johnson 等的来源监控研究](https://pubmed.ncbi.nlm.nih.gov/8346328/)，把人的说法、信息来处和事后推断分列。

参考 [LongMemEval](https://arxiv.org/abs/2410.10813) 的更新、时间和拒答场景，以及 [LoCoMo](https://aclanthology.org/2024.acl-long.747/) 的跨会话问题。96 道合成题独立编写，公开题另算。探索排序采用了 [Robertson 与 Zaragoza 综述的 BM25](https://doi.org/10.1561/1500000019) 的词频饱和和长度校正思想，额外区分单词与相邻字，并降低英文问句常用词的影响。工程结果不证明机器有主观回忆或意识。

[Sap 等对回忆与想象叙事的研究](https://aclanthology.org/2020.acl-main.178/)启发了“同一题目写出的想象会不会被错当成原稿”这一检验。[Hippocorpus v3](https://www.microsoft.com/en-us/download/details.aspx?id=105291) 仅用于另行复验，不包含在本包内。程序只判断相关片段和已声明的来处，不对故事判真伪。

[事件史日历](https://pubmed.ncbi.nlm.nih.gov/9829098/)提供了从大致时期逐步找到具体日子的思路。[记住改变的研究](https://pubmed.ncbi.nlm.nih.gov/22918874/)促使这里保留旧版、新版和改动本身。[时间相邻研究](https://pmc.ncbi.nlm.nih.gov/articles/PMC5963851/)启发了在同一段经历内寻找提示。五分钟、前后两条和固定页宽都是工程选择，需要依使用场景复测。
