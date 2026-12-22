// All sample statements are fictional. Search and every linked excerpt use the same cutoff.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const days = [...document.querySelectorAll('[data-day]')];
  const buttons = [...document.querySelectorAll('[data-task]')];
  const scope = 'night-sky';
  const time = (day, clock) => '2032-08-' + day + 'T' + clock + '+08:00';
  const at = (day, minute) => time(day, minute + ':00');
  const exposure = at(12, '21:42');
  const statements = [
    { id: 'a', kind: 'judgment', speaker: 'self', recordedAt: at(12, '21:49'),
      occurredAt: exposure, text: '那道白线从塔尖上方划过去。我猜是一颗人造卫星。' },
    { id: 'b', kind: 'judgment', speaker: 'other', recordedAt: at(12, '21:56'),
      occurredAt: exposure, text: '我看见的白线中间像是断开的，会不会是飞机？' },
    { id: 'c', kind: 'speech', speaker: 'other', recordedAt: at(13, '09:12'),
      text: '把拍到塔尖的那一张做成明信片吗？' },
    { id: 'd', kind: 'speech', speaker: 'other', recordedAt: at(13, '09:13'),
      text: '还有，渔船那张要加个银框吗？' },
    { id: 'e', kind: 'speech', speaker: 'self', recordedAt: at(13, '09:14'),
      replyTo: 'c', text: '先等等，放大看过以后再决定。' },
    { id: 'f', kind: 'report', speaker: 'other', occurredAt: exposure, recordedAt: at(14, '10:18'),
      text: '第七格底片里，白线一侧有三枚等距的红点。', cues: ['海岬底片'] },
    { id: 'g', kind: 'judgment', speaker: 'self', recordedAt: at(14, '10:27'),
      revises: 'a', sources: ['f'], text: '我收回卫星那个猜测。只凭这三枚红点，仍然认不出它。' },
    { id: 'h', kind: 'plan', speaker: 'self', recordedAt: at(14, '10:40'),
      sources: ['g'], text: '明信片就叫《三点红》吧。我想先印一张试样。' },
    { id: 'j', kind: 'speech', speaker: 'self', recordedAt: at(13, '09:16'),
      quotes: ['c', 'd'], text: '两件事我都记下了，先别下单。' },
    { id: 'k', kind: 'speech', speaker: 'other', recordedAt: at(13, '16:50'),
      text: '回程的船票是十八元，我买好了。' },
    { id: 'n1', kind: 'report', speaker: 'self', recordedAt: at(13, '20:01'), episode: 'pier', frame: 'recalled',
      text: '港口的钟响了两下。铁栏上搭着件黄雨衣，袖口还在往外滴水。' },
    { id: 'n2', kind: 'report', speaker: 'self', recordedAt: at(13, '20:06'), episode: 'pier', frame: 'imagined',
      text: '钟响第二下，一个穿着黄雨衣的小女孩沿着防波堤往灯塔跑。' },
    { id: 'n3', kind: 'reflection', speaker: 'self', recordedAt: at(13, '20:40'), episode: 'pier', frame: 'recalled',
      sources: ['n1', 'n2'], text: '我好像还记得那件黄雨衣的主人，是个小姑娘。' },
    { id: 'n4', kind: 'report', speaker: 'self', recordedAt: at(13, '20:44'), episode: 'pier',
      text: '画着黄雨衣的那一页，夹在航海图里。' },
    { id: 'f2', kind: 'report', speaker: 'other', occurredAt: exposure, recordedAt: at(15, '14:38'),
      revises: 'f', text: '我换了玻璃重扫，三枚红点只在旧扫描件上，底片上没有。' },
    { id: 'g2', kind: 'judgment', speaker: 'self', recordedAt: at(16, '08:52'),
      revises: 'g', sources: ['f2'], text: '看过新的扫描件，知道红点是怎么回事了。那道白线我还是认不出。' },
    { id: 'h2', kind: 'plan', speaker: 'self', recordedAt: at(16, '08:59'),
      revises: 'h', sources: ['g2'], text: '我想给明信片换个题名，叫《待认领的光》。' },
  ].map(r => ({ scope, episode: 'headland', occurredAt: r.recordedAt, ...r }));
  const end = day => time(day, '23:59:59.999');
  const questions = {
    today: {
      title: '这一天，什么变了？',
      guide: '拨到 14 日，再往后走两天。先看谁更正了哪句话，再看我什么时候才换了题名。',
      query: { mode: 'changes' },
    },
    impact: {
      title: '这张底片后来牵动了什么？',
      guide: '沿第一份说明往后走。每一步都有明确连线，可以是一次引用，也可以是一次修订。连线不能证明真实的心理因果。',
      query: { mode: 'follow', id: 'f' },
    },
    print: {
      title: '同伴如何描述那张底片？',
      guide: '注意两个时间。照片是 12 日拍的，说明是几天后写下的。如果把日历拨回拍摄当晚，还能读到说明吗？',
      query: { mode: 'trace', id: 'f' },
    },
    plan: {
      title: '明信片的题名定下来了吗？',
      guide: '翻看我自己写下的计划。即使同伴更正了说明，也要等我亲自改口，才能知道我想怎么做。',
      query: { mode: 'trace', id: 'h' },
    },
    change: {
      title: '我后来改主意了吗？',
      guide: '从最初的猜测沿着修订往后读。试着撤回底片说明，看看依赖它的那次改口还能不能作为依据。',
      query: { mode: 'trace', id: 'a' },
    },
    frames: {
      title: '我见过那个女孩吗？',
      guide: '翻回 13 日的四段手记。哪一段最像上方的复述？切到「只看回忆」，女孩还在吗？再看「来源混合」，查查那句「我好像还记得」从哪里来。',
      query: { mode: 'retell', episode: 'pier', cues: ['我记得港口的钟响了两下，一个穿着黄雨衣的小女孩沿着防波堤往灯塔跑。'] },
    },
    use: {
      title: '现在该给明信片用哪个题名？',
      guide: '拨到 14、15、16 日。切换「只看末版，排除待核」，对照所有原话。更正出现后，旧计划还在，新的题名要等我自己决定。筛选只核记录，不能替我同意付印。',
      query: { mode: 'find', kind: 'plan', cues: ['明信片'] },
    },
    voices: {
      title: '我们怎样描述同一道白线？',
      guide: '查写有「白线」的判断，附上可核的末版。两个人可以有不同的猜测，谁的记录更晚也不能决定谁说得对。',
      query: { mode: 'find', cues: ['白线'], kind: 'judgment' },
    },
    reply: {
      title: '「先等等」答的是哪一句？',
      guide: '点「读附近」，看看紧挨着这句回答的上一问。再看明确的回复标记，指的是同一句吗？',
      query: { mode: 'find', cues: ['明信片', '等等'], kind: 'speech', speaker: 'self' },
    },
    both: {
      title: '明信片和银框各说过什么？',
      guide: '两条线索分开找，各自保留出处。再试「一起核」，看看能否在同一段原话里把两件事连起来。',
      query: { mode: 'compare', parts: [{ cues: ['明信片'] }, { cues: ['银框'] }] },
    },
    mix: {
      title: '有人提议给明信片加银框吗？',
      guide: '一起查「明信片」和「银框」，再把它们分开查。两个词即使都出现过，也要看有没有记录把它们连起来。',
      query: { mode: 'find', cues: ['明信片', '银框'] },
    },
  };
  const frames = { recalled: '回忆', imagined: '想象', mixed: '来源混合', unknown: '来源未明' };
  const labels = { reflection: '反思', judgment: '判断', report: '说明', speech: '发言', plan: '计划' };
  const by = { self: '我', other: '同伴' };
  const via = {
    text: '原句命中', cue: '含线索命中', reply: '沿明确回复命中', revision: '按修订回看',
    anchor: '从这条记录出发', basis: '上游记录', follow: '后续记录', nearby: '相关上下文，未直接命中',
    entry: '新记入', late: '后来补记', step: '写下新版本', recheck: '依据有变，暂未改口', clue: '含有相近字词',
  };
  const methods = {
    context: '原句附近', trace: '修订经过', basis: '往前看', follow: '往后看', changes: '当日回顾',
    find: '核对原词', revisit: '循线索回想', retell: '按复述寻找', compare: '两问分别找',
  };
  let selected, custom, epoch = 0;
  const trail = [];

  function element(tag, name, text) {
    const part = document.createElement(tag);
    if (name) part.className = name;
    if (text !== undefined) part.textContent = text;
    return part;
  }

  function clock(iso) {
    const fixed = new Date(Date.parse(iso) + 8 * 3600 * 1000).toISOString();
    return '8 月 ' + fixed.slice(8, 10) + ' 日 ' + fixed.slice(11, 16);
  }

  function markText(part, record, locations = []) {
    const spans = locations.filter(l => l.field === 'text' && l.id === record.id).sort((a, b) => a.start - b.start);
    let end = 0;
    for (const hit of spans) {
      if (hit.end <= end) continue;
      if (hit.start > end) part.append(record.text.slice(end, hit.start));
      part.append(element('mark', '', record.text.slice(Math.max(end, hit.start), hit.end)));
      end = hit.end;
    }
    part.append(record.text.slice(end));
  }

  function heading(r, caption) {
    const line = element('div', 'entry-top');
    line.append(element('span', '', by[r.speaker] + ' · ' + caption));
    if (r.episode === 'pier') {
      const frame = r.basisFrame ?? 'unknown';
      line.append(element('span', 'frame' + (frame === 'recalled' ? '' : ' caution'), frames[frame]));
    }
    const stamp = element('small', '', clock(r.recordedAt) + ' 记入');
    line.append(stamp);
    return line;
  }

  function linked(r, caption, locations) {
    const box = element('div', 'aside');
    box.append(heading(r, caption));
    const line = element('p');
    markText(line, r, locations);
    box.append(line);
    if (r.occurredAt && r.occurredAt !== r.recordedAt) {
      box.append(element('p', 'small', '所指时刻为 ' + clock(r.occurredAt)));
    }
    return box;
  }

  function drill(mode, row) {
    trail.push({
      title: mode === 'context' ? '这句话前后还说了什么？' :
        mode === 'basis' ? '这条记录从哪里来？' : '从这条记录往后呢？',
      guide: mode === 'context' ?
        '以 ' + clock(row.recordedAt) + ' 为中心，前后五分钟内各读至多四句。看谁在答谁，要认明确的回复标记。' :
        '从 ' + clock(row.recordedAt) + ' 写下的记录出发。只走原件里标明的引用、答复和修订。' +
          (row.episode === 'pier' ? '追溯时会显示其他来源。' : ''),
      query: { mode, id: row.id },
    });
    render();
    $('topic').focus();
  }

  function detail(row) {
    if (row.relative === 0) return '正在回看的原句';
    if (row.relative) return (row.relative < 0 ? '在它之前 ' : '在它之后 ') + Math.abs(row.relative) + ' 条';
    if (row.hits) return row.hits.map(h =>
      '第 ' + h.part + ' 问 · 第 ' + h.rank + ' 条 · ' + via[h.via]).join('　');
    let note = via[row.via];
    if (row.depth) note += ' · 相隔 ' + row.depth + ' 步';
    if (row.sourceDepth) note += ' · 有连续的依据记录';
    if (row.via === 'cue') note += ' · 线索标签「' + row.cues.join('、') + '」';
    if (row.via === 'recheck') note += ' · 变动于 ' + clock(row.change.at);
    return note;
  }

  function entry(row, matches, view, filter) {
    const box = element('article', row.current ? 'entry' : 'entry old');
    if (row.relative === 0) {
      box.classList.add('center-line');
      box.setAttribute('aria-current', 'true');
    }
    let label = labels[row.kind];
    if (!row.current) label += ' · 早版';
    else if (row.revises) label += ' · 截至所选日的末版';
    box.append(heading(row, label));
    const line = element('blockquote');
    const locations = row.locations ?? row.hits?.flatMap(h => h.locations ?? []);
    markText(line, row, locations);
    box.append(line);
    if (row.frame && row.frame !== row.basisFrame)
      box.append(element('p', 'warning', '我把这一句记作「' + frames[row.frame] + '」。它的依据里也有想象。'));
    let note = detail(row);
    if (row.occurredAt && row.occurredAt !== row.recordedAt) note += ' · 所指时刻为 ' + clock(row.occurredAt);
    const nearby = row.relative !== undefined;
    if (nearby) {
      const times = ids => ids.map(id => {
        const r = matches.find(m => m.id === id);
        return r ? clock(r.recordedAt).slice(-5) : '本页以外的原句';
      }).join('、');
      if (row.replyTo) note += ' · 明确回复 ' + times([row.replyTo]);
      if (row.quotes) note += ' · 同时引用 ' + times(row.quotes);
    }
    box.append(element('p', 'small', note));
    if (row.previous) box.append(linked(row.previous, '这次改动之前'));
    const question = row.question ?? (!filter && !nearby && row.replyTo && view({ mode: 'trace', id: row.replyTo })
      .matches.find(r => r.id === row.replyTo));
    if (question && !nearby) box.append(linked(question, '这句话所答的问题', locations));
    if (!row.current && !row.revision) {
      box.append(element('p', 'warning', '只能核对早版。不能把早版当成仍在采信的说法。'));
    } else if (row.current && row.basisChanged && row.via !== 'recheck') {
      box.append(element('p', 'warning', '依据有变。需要重新核对这条记录，不能代写新的判断。'));
    }
    const present = id => matches.some(r => r.id === id);
    if (row.revision && !present(row.revision.id)) box.append(linked(row.revision, '同一记录的可见末版'));
    for (const id of [...row.sources, ...(row.quotes ?? [])]) {
      if (present(id) || nearby || filter) continue;
      const ref = view({ mode: 'trace', id }).matches.find(r => r.id === id);
      const role = row.sources.includes(id) ? '当时的依据' : '同时引用的原话';
      if (ref) box.append(linked(ref, role + (ref.current ? '' : ' · 早版')));
    }
    const bar = element('div', 'controls');
    const actions = [['basis', '查来处'], ['follow', '查后来']];
    if (row.kind === 'speech' && row.relative !== 0) actions.push(['context', '读附近']);
    for (const [mode, text] of actions) {
      const button = element('button', '', text);
      button.type = 'button';
      button.setAttribute('aria-label', text + ' · ' + clock(row.recordedAt) + ' 的' + labels[row.kind]);
      button.addEventListener('click', () => drill(mode, row));
      bar.append(button);
    }
    box.append(bar);
    return box;
  }

  function updateSlots(view) {
    for (const [name, id] of [['sourceState', 'f'], ['ideaState', 'a'], ['planState', 'h']]) {
      const { matches } = view({ mode: 'trace', id });
      const latest = matches.find(r => r.current);
      const slot = $(name);
      slot.parentNode.dataset.state = latest?.basisChanged || (!latest && matches.length) ? 'check' : '';
      if (!latest) slot.textContent = matches.length ? '早版尚在 · 末版不可核' : '暂无可见记录';
      else {
        const caption = latest.basisChanged ? '依据有变' :
          latest.revises ? '第 ' + matches.length + ' 版' : '初版';
        const date = clock(latest.recordedAt).slice(4, 8).trim();
        slot.replaceChildren(element('time', '', date), element('em', '', caption));
      }
    }
  }

  function inspect({ inspection, parts }) {
    const list = $('checks');
    const add = text => list.append(element('li', '', text));
    function explain(summary, prefix) {
      if (!summary) return;
      const counts = summary.markers.map(m => {
        const label = m.text || (m.month ? m.month + ' 月 ' + m.day + ' 日' : m.kind === 'cost' ? '价钱写法' : '钟点写法');
        return label + ' × ' + m.count;
      });
      add(prefix + counts.join('，'));
      if (summary.markers.length > 1 && !summary.together) {
        add('没有一条正文同时写下这些信息。请勿把分散的细节拼成答案。');
      } else {
        add('符合以上标记的正文共 ' + summary.together + ' 条，其中末版 ' + summary.currentTogether + ' 条。');
      }
      add('核对范围为可见正文，即使标记同时出现也要再读原话。');
    }
    explain(inspection, '');
    for (const p of parts ?? []) {
      add('第 ' + p.part + ' 问 · 找到 ' + p.total + ' 条，取 ' + p.considered + ' 条对读。');
      explain(p.inspection, '第 ' + p.part + ' 问 · ');
    }
    list.hidden = !list.childElementCount;
  }

  const saved = evidenceReceipt(statements, { scope, knownAt: end(14) }, ['h']).catch(() => null);
  function seal(title, line, check = false) {
    $('ticket').dataset.state = check ? 'check' : '';
    $('sealTitle').textContent = title;
    $('sealText').textContent = line;
  }

  async function verify(records, day, turn, audit) {
    try {
      const original = await saved;
      if (epoch !== turn) return;
      if (day < 14) {
        seal('那份决定还没有写下。', '拨到 14 日，看看当天的决定。');
        return;
      }
      if (!original?.receipt) throw new Error();
      const [result, active] = await Promise.all([
        checkEvidence(records, { scope, knownAt: end(day) }, original.receipt),
        checkEvidence(records, { scope, knownAt: end(day), currentOnly: true }, original.receipt),
      ]);
      if (epoch !== turn) return;
      const row = result.entries?.[0];
      if (!row) seal('这份旧决定无法核实。', '原件、来路或当前可见范围可能有变。复核码无法补出缺失的内容。', true);
      else if (!row.current) seal('旧版对得上，后来又有新决定。', '14 日的决定和当时引用的原件仍然相符。点击「我的决定」读后来的版本。');
      else if (row.basisChanged) seal('原话对得上，依据有变化。', '当时确实这样写过。说明已更正，我还没有重新作决定。', true);
      else seal('这份决定和来路都对得上。', '截至当天，没有更晚的决定。试着拨到 15 日，或模拟改掉初版中的一个字。');
      $('audit').textContent = JSON.stringify({ ...audit, verification: result, currentVerification: active }, null, 2);
    } catch {
      if (epoch === turn) seal('此处未能计算复核码。', '请在支持本地 Web Crypto 的浏览器中重新打开。其他检索仍可单独使用。', true);
    }
  }

  function render() {
    const turn = ++epoch;
    const i = Number($('cutoff').value);
    const day = 12 + i, redact = $('redact').checked;
    if (redact) $('tamper').checked = false;
    $('tamper').disabled = redact;
    const tamper = $('tamper').checked;
    const knownAt = end(day);
    const question = trail.at(-1) ?? (selected === 'custom' ? custom : questions[selected]);
    const query = { scope, knownAt, limit: 24, ...question.query };
    if (query.mode === 'changes') query.since = end(day - 1);
    $('framePicker').hidden = query.mode !== 'retell';
    if (query.mode === 'retell' && $('frameFilter').value) query.basisFrame = $('frameFilter').value;
    $('currentPicker').hidden = !['find', 'revisit', 'retell', 'compare'].includes(query.mode);
    if (!$('currentPicker').hidden && $('currentOnly').checked) query.currentOnly = true;
    $('back').hidden = !trail.length;
    $('tryFee').hidden = trail.length > 0 || selected !== 'today';
    const until = '8 月 ' + day + ' 日结束';
    $('cutoff').setAttribute('aria-valuetext', until);
    $('date').textContent = until;
    for (const button of days) button.setAttribute('aria-pressed', String(Number(button.dataset.day) === i));
    for (const button of buttons) button.setAttribute('aria-pressed', String(!trail.length && button.dataset.task === selected));
    if (!trail.length && selected === 'custom') $('search').setAttribute('aria-current', 'true');
    else $('search').removeAttribute('aria-current');
    $('topic').textContent = question.title;
    $('guide').textContent = question.guide + (trail.length && $('currentOnly').checked ? ' 追溯页包含历史原件。' : '');
    $('method').textContent = methods[query.mode] + '  /  ' + (redact ? '模拟撤回' : tamper ? '模拟改字' : '原始记录');
    $('error').textContent = '';
    $('error').hidden = true;
    $('entries').replaceChildren();
    $('audit').textContent = '';
    $('checks').replaceChildren();
    $('checks').hidden = true;
    $('notice').hidden = !redact && !tamper;
    $('notice').textContent = redact ? '已模拟撤回。连同依据这份说明写下的后续记录也不可见。' :
      tamper ? '已模拟直接改字。下方按被改过的记录检索。请看页末，核对 14 日保存的决定。' : '';
    seal('正在核对…', '');
    const records = statements.map(r => {
      if (r.id !== 'f') return r;
      if (redact) return { ...r, state: 'withdrawn', text: '', cues: [] };
      return tamper ? { ...r, text: r.text.replace('三枚', '两枚') } : r;
    });
    const view = options => recall(records, { scope, knownAt, limit: 24, ...options });
    try {
      updateSlots(view);
      const result = view(query);
      const { matches, mode, total, parts, inspection } = result;
      const summary = mode === 'trace' ? total + ' 个可见版本' : mode === 'changes' ? total + ' 项变动或待核' :
        mode === 'find' ? total + ' 条直接命中' : total + ' 条材料';
      const missing = matches.some(r => !r.current && !r.revision);
      $('count').textContent = '截至 8 月 ' + day + ' 日 · ' + summary + (missing ? ' · 末版不可核' : '');
      inspect(result);
      const contents = matches.map(r => entry(r, matches, view, query.basisFrame || query.currentOnly));
      if (!matches.length) {
        const empty = element('div', 'blank');
        if (selected === 'use' && !trail.length && query.currentOnly && !redact && !tamper && day === 15 &&
            view({ ...query, currentOnly: false }).matches.some(r => r.current && r.basisChanged)) {
          empty.append(element('b', '', '这一天，先让题名空着。'));
          empty.append('昨天，我照着底片说明起了题名。今天同伴更正了说明，我还没写下新的计划。取消勾选，可以看见旧题名。');
        } else {
          empty.append(element('b', '', '这一页暂时留白。'));
          empty.append('在所选日期和当前权限下，找不到符合条件的材料。仅凭这一点，无法断定事情没有发生。');
        }
        contents.push(empty);
      }
      $('entries').replaceChildren(...contents);
      const audit = {
        query, parts, inspection, total,
        matches: matches.map(r => ({ id: r.id, via: r.via, current: r.current, basisChanged: r.basisChanged,
          basisReview: r.basisReview, review: r.review, frame: r.frame, basisFrame: r.basisFrame, relative: r.relative, question: r.question?.id ?? r.replyTo, quotes: r.quotes, sources: r.sources, revision: r.revision?.id,
          links: r.links, change: r.change, hits: r.hits, neighbors: r.neighbors, observed: r.observed })),
      };
      $('audit').textContent = JSON.stringify(audit, null, 2);
      verify(records, day, turn, audit);
    } catch {
      $('count').textContent = '此次检索未完成';
      $('error').textContent = '读取失败，不能把它当成查无记录。请重置页面后重试。';
      $('error').hidden = false;
      seal('未能完成本次复核。', '请先查看页面上方的提示。', true);
    }
  }

  function baseView() {
    trail.length = 0;
    render();
  }

  function fields() {
    const mode = $('mode').value;
    $('story').hidden = mode !== 'retell';
    $('story').required = mode === 'retell';
    $('words').hidden = mode === 'retell';
    $('words').required = mode !== 'retell';
    $('second').required = mode === 'compare';
    $('second').hidden = mode !== 'compare';
    $('words').placeholder = mode === 'find' ? '用空格分开原词' :
      mode === 'compare' ? '第一问' : '印明信片多少钱？';
    $('error').hidden = true;
  }

  function choose(task) {
    selected = task;
    if (task !== 'custom') $('currentOnly').checked = task === 'use';
    if (task !== 'custom') {
      $('words').value = $('second').value = $('story').value = $('frameFilter').value = '';
      if (task === 'frames') {
        $('mode').value = 'retell';
        $('story').value = questions.frames.query.cues[0];
        fields();
      } else if ($('mode').value === 'retell') {
        $('mode').value = 'revisit';
        fields();
      }
      custom = undefined;
    }
    baseView();
  }

  function reset() {
    $('cutoff').value = '3';
    $('redact').checked = $('tamper').checked = false;
    $('mode').value = 'revisit';
    fields();
    document.querySelector('details').open = false;
    choose('today');
  }

  for (const button of buttons) button.addEventListener('click', () => choose(button.dataset.task));
  for (const button of days) button.addEventListener('click', () => {
    $('cutoff').value = button.dataset.day;
    baseView();
  });
  $('reset').addEventListener('click', reset);
  $('tryFee').addEventListener('click', () => {
    $('mode').value = 'revisit';
    $('frameFilter').value = '';
    fields();
    $('words').value = '印明信片多少钱？';
    $('search').requestSubmit();
    $('topic').focus();
  });
  $('back').addEventListener('click', () => { trail.pop(); render(); $('topic').focus(); });
  $('cutoff').addEventListener('input', baseView);
  $('redact').addEventListener('change', baseView);
  $('tamper').addEventListener('change', baseView);
  $('mode').addEventListener('change', fields);
  $('frameFilter').addEventListener('change', baseView);
  $('currentOnly').addEventListener('change', baseView);
  $('search').addEventListener('submit', event => {
    event.preventDefault();
    const mode = $('mode').value;
    if (mode === 'retell') {
      const text = $('story').value;
      const query = { mode, cues: [text] };
      try {
        recall([], { scope, ...query });
      } catch {
        $('error').textContent = '复述请用 2 至 4096 字，可换行。请检查字数和特殊控制字符。下方保留上一次的结果。';
        $('error').hidden = false;
        $('story').focus();
        return;
      }
      custom = {
        title: '这段复述让我想起什么？',
        guide: '用输入框的整段文字在这卷故事里查找。来源筛选只认已写下的标记。写明是回忆，也可能记错。',
        query,
      };
      choose('custom');
      return;
    }
    const q = $('words').value.trim();
    const items = mode === 'find' ? [...new Set(q.split(/\s+/u))] :
      mode === 'compare' ? [q, $('second').value.trim()] : [q];
    const invalid = items.findIndex(t => !t.isWellFormed() || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(t));
    if (invalid >= 0) {
      $('error').textContent = '请先移除特殊控制字符。下方保留上一次的结果。';
      $('error').hidden = false;
      $(mode === 'compare' && invalid === 1 ? 'second' : 'words').focus();
      return;
    }
    const bad = items.findIndex(t => [...t].length < 2 || [...t].length > (mode === 'find' ? 96 : 384));
    if (items.length > 8 || bad >= 0) {
      $('error').textContent = (mode === 'find' ? '请用空格分开 1 至 8 个不同原词，每个词 2 至 96 字。' :
        '请为每一问写下 2 至 384 字。') + '下方保留上一次的结果。';
      $('error').hidden = false;
      $(mode === 'compare' && bad === 1 ? 'second' : 'words').focus();
      return;
    }
    const full = text => ({ mode: 'revisit', cues: [text], ...(text.includes('明信片') && { checks: ['明信片'] }) });
    custom = mode === 'find' ? {
      title: '原词一起出现在哪里？',
      guide: '同查「' + items.join('」「') + '」。高亮处是原句里能定位的字，记录里的标签另列。',
      query: { mode, cues: items },
    } : {
      title: mode === 'compare' ? '把两组材料放在一起看' : '哪些记录值得再读？',
      guide: items.join('　／　') + '　线索会带出相关上下文，请读原话后再判断。' +
        (items.some(t => t.includes('明信片')) ? '本例同时核对「明信片」三个字。' : ''),
      query: mode === 'compare' ? { mode, parts: items.map(full) } : full(q),
    };
    choose('custom');
  });
  reset();
})();
