const pages = @DATA@;
const $ = id => document.getElementById(id);
const scope = 'radio';
const names = '一二三四五六七';
const slots = [[85,169],[103,52],[334,65],[273,249],[475,249],[633,145]];
const ymd = i => new Date(Date.UTC(2031, 0, i + 1)).toISOString();
const choices = pages.filter(p => p[3].length).map(([id,,,earlier]) => ({id, earlier}));
const pageNo = id => pages.findIndex(p => p[0] === id);
const title = id => pages[pageNo(id)][1];
const dayName = i => '第' + names[i] + '天';
const allPoints = new Map();
let reverse = false;

function section(id, tag, text) {
  const cell = document.createElement(tag);
  if (text !== undefined) cell.textContent = text;
  if (id) $(id).append(cell);
  return cell;
}
function press(button, yes) {
  button.setAttribute('aria-pressed', String(yes));
}
function buttonAt(i, id) {
  const button = section('nodes', 'button');
  button.type = 'button';
  button.style.left = (slots[i][0] / 720 * 100) + '%';
  button.style.top = (slots[i][1] / 316 * 100) + '%';
  button.dataset.key = id;
  allPoints.set(id, button);
}
function trace(id, target, index) {
  const path = [];
  for (let at = target; at !== id; at = index.get(at).via) {
    if (!index.has(at)) return [];
    path.unshift(at);
  }
  path.unshift(id);
  return path;
}
function wire(from, to, mark) {
  const [a, b] = slots[pageNo(from)], [x, y] = slots[pageNo(to)];
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('class', 'path' + mark);
  line.setAttribute('d', 'M' + a + ' ' + b + 'L' + x + ' ' + y);
  line.dataset.edge = from + '-' + to;
  $('edges').append(line);
}
function redraw() {
  const day = Number($('date').value), i = day - 1;
  const closed = $('closed').checked;
  if (day < 6) reverse = false;
  const records = pages.map(([id,,text,,revision], n) => ({
    scope, id, recordedAt: ymd(n), kind: 'judgment', speaker: 'self', text,
    ...(revision ? {revises: revision} : {}),
    ...(id === 'P' && closed ? {state: 'hidden'} : {})
  }));
  const query = {scope, knownAt: ymd(i)};
  const visible = new Map(engine.project(records, query).map(x => [x.id, x]));
  const id = reverse ? 'E' : 'A';
  const goal = reverse ? 'A' : day >= 6 ? 'E' : pages[i][0];
  const walk = reverse ? 'earlier' : 'later';
  const result = engine.bookmarkTrail(records, {...query, choices, id, walk});
  const index = new Map(result.entries.map(e => [e.id, e]));
  const entry = index.get(goal);
  const path = trace(id, goal, index);
  const direct = [];
  for (const k of visible.keys()) {
    const check = engine.bookmarkTrail(records, {...query, choices, id: k});
    for (const earlier of check.earlier) direct.push(reverse ? [k,earlier] : [earlier,k]);
  }
  const inbound = new Set([goal]);
  if (entry?.multiple) {
    const reversed = engine.bookmarkTrail(records, {...query, choices, id: goal,
      walk: reverse ? 'later' : 'earlier'});
    for (const e of reversed.entries) inbound.add(e.id);
  }
  const others = new Set();
  $('edges').replaceChildren();
  for (const [a,b] of direct) {
    const next = path.indexOf(a) + 1;
    const used = next > 0 && path[next] === b;
    const also = !used && entry?.multiple && (a === id || index.has(a)) && inbound.has(b);
    if (also) { others.add(a); others.add(b); }
    wire(a, b, used ? ' used' : also ? ' other' : '');
  }
  $('counter').textContent = dayName(i);
  $('date').setAttribute('aria-valuetext', dayName(i));
  Array.from($('ticks').children).forEach((b,j) => press(b,i === j));
  press($('forth'), !reverse);
  press($('back'), reverse);
  $('reading').textContent = reverse ? '向左读' : '向右读';
  const today = pages[i][0], current = visible.get(today);
  $('thisDay').textContent = dayName(i) + '　' + (current ? title(today) : '收起');
  $('line').textContent = current?.text || '这一天的记录已经收起。';
  function inspect(k) {
    const row = visible.get(k);
    if (!row) return;
    for (const [key,button] of allPoints) press(button,key === k);
    $('which').textContent = dayName(pageNo(k)) + ' · ' + title(k) + (row.current ? '' : '　后来已改口');
    $('quote').textContent = row.text;
  }
  for (const [k,button] of allPoints) {
    const j = pageNo(k), row = visible.get(k);
    button.disabled = !row;
    button.className = 'point' + (k === id ? ' root' : path.includes(k) ? ' used' : others.has(k) ? ' other' : '');
    button.replaceChildren(section(null,'small', dayName(j)), section(null, 'b',
      row ? title(k) : j > i ? '未写' : '收起'));
    if (row && !row.current) button.append(section(null, 'small','旧想法'));
    button.onclick = row ? () => inspect(k) : null;
  }
  inspect(entry ? goal : id);
  let heading, route, reason;
  if (entry) {
    heading = '从“' + title(id) + '”到“' + title(goal) + '”，最短 ' + entry.steps + ' 步';
    route = path.map(title).join('　→　') + (entry.multiple ? '。还有别的走法。' : '。');
    if (day < 6) {
      reason = '截至' + dayName(i) + '，从第一天出发，沿书签能找到 ' + result.total + ' 页后来的想法。被读过的那一页，未必就能解释第一晚。';
    } else if (entry.oldBetween) {
      reason = '路上有一页后来改过。去读第四天的字，再对照第七天。她确实这样想过，那位听众究竟是哪天来的，却需要重新核对。';
    } else if (day === 7) {
      reason = '走这条近路，经过的中间页没有修订。另一条路经过第四天，那里有一份后来改过的想法。收起第二页，再走一次。';
    } else if (closed) {
      reason = '第三页的一组书签少了一页，整组停用。沿着第四、第五页，依然可以翻到' + dayName(pageNo(goal)) + '。';
      if (reverse) reason = '第三页本身仍能翻到。它选的两页只剩一页可见，整组书签停用。回到第一天要经过第五、第四页。';
    } else {
      reason = reverse ? '从第六天还能沿书签找到第二天的封套。若从第一天出发，书签就带不到那里。' :
        '两条路读到同一页，只有一份第六天的推测。书签能带你找到它，第一晚的原因还不知道。';
    }
  } else {
    heading = day === 1 ? '只记下一件事' : closed && day === 2 ? '这页暂时收起了' : '两页之间没有可走的书签';
    route = day === 1 ? '我把唱片放了回去。' : '从第一天出发，暂时到不了' + dayName(i) + '。';
    reason = day === 1 ? '那晚为什么没有播完？在这页上找不到答案。' :
      day === 2 ? '记录的时间相邻，彼此会不会有关还不知道。' : '第三天同时选过两页。第二页收起时，这一组书签就不再使用。';
  }
  $('finding').textContent = heading;
  $('route').textContent = route;
  $('caution').textContent = reason;
  $('key').textContent = Array.from(visible.keys(), k => k + ' · ' + title(k)).join('　');
  $('raw').textContent = JSON.stringify({knownAt: query.knownAt, result}, null, 2);
}
pages.forEach(([id], i) => {
  const tick = section('ticks', 'button', i + 1);
  tick.setAttribute('aria-label', dayName(i));
  tick.type = 'button';
  tick.onclick = () => { $('date').value = i + 1; redraw(); };
  if (i < slots.length) buttonAt(i,id);
});
$('date').oninput = $('closed').onchange = redraw;
$('forth').onclick = () => { reverse = false; redraw(); };
$('back').onclick = () => { reverse = true; if (Number($('date').value) < 6) $('date').value = 6; redraw(); };
$('reset').onclick = () => { $('date').value = 1; $('closed').checked = false; reverse = false; redraw(); };
redraw();