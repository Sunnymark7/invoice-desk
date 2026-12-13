import { usageConfig } from './usage-config.js?v=20261213-v0411';

const dayMs = 86400000;
const format = new Intl.NumberFormat('zh-CN');
const people = value => format.format(value) + ' 人';

export function visitorCount(data) {
  const count = data?.data?.page_uv;
  if (data?.success !== true || !Number.isSafeInteger(count) || count < 0) throw new Error('Invalid count');
  return count;
}

export function canCount(config, location, desktop = false) {
  const paths = [config.path, config.path + 'index.html', config.path.replace(/\/$/, '')];
  return config.enabled === true && (desktop || (location.origin === config.origin && paths.includes(location.pathname)));
}

export function usageDay(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}

export function trendDays(end, length) {
  const last = Date.parse(end);
  return Array.from({length}, (_, i) => new Date(last - (length - 1 - i) * dayMs).toISOString().slice(0, 10));
}

export async function fetchVisitors(config, fetcher = fetch, day = usageDay(), record = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || (record && day !== usageDay())) throw new Error('Invalid day');
  // Never use location.href: a draft, search or finance route is not a visitor dimension.
  const response = await fetcher(config.endpoint + '?day=' + day, {
    method: record ? 'POST' : 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    headers: { 'x-bsz-referer': config.origin + config.path + 'visitors/' + day },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('Unavailable');
  return visitorCount(await response.json());
}

export function trendLine(values, x, y) {
  return values.map((v,i) => v == null ? '' : (values[i-1] == null ? 'M' : 'L') + x(i) + ',' + y(v)).join(' ');
}

export function trendArea(values,x,y) {
  let path = '';
  for (let i=0; i<values.length; i++) {
    if (values[i] == null) continue;
    if (values[i-1] == null) path += 'M'+x(i)+',100 ';
    path += 'L'+x(i)+','+y(values[i])+' ';
    if (values[i+1] == null) path += 'L'+x(i)+',100 Z ';
  }
  return path;
}

function drawChart(doc, days, entries, loading) {
  const plot = doc.getElementById('usagePlot');
  const readout = doc.getElementById('usageReadout');
  const values = days.map(day => entries.get(day)?.count);
  const max = Math.max(2, ...values.filter(Number.isFinite));
  const unit = Math.max(1,Math.pow(10, Math.floor(Math.log10(max)) - 1));
  const ceiling = Math.ceil(max / (unit * 2)) * unit * 2;
  const x = i => 100 * i / (days.length - 1);
  const y = v => 100 - v * 100 / ceiling;
  const describe = i => days[i].slice(5).replace('-', ' 月 ') + ' 日  ·  ' + (values[i] == null ? '暂无数据' : people(values[i]));
  const cursor = doc.getElementById('usageCursor');
  const last = values.at(-1), prior = values.at(-2);
  const change = doc.getElementById('usageChange');
  change.hidden = last == null || prior == null;
  if (!change.hidden) {
    const diff = last-prior;
    change.textContent = diff ? '较昨日 ' + (diff>0 ? '+' : '−') + people(Math.abs(diff)) : '与昨日持平';
  }
  const reset = () => {
    cursor.hidden=true;
    const known = values.filter(Number.isFinite);
    doc.getElementById('usageNew').hidden = loading || known.length!==1 || last == null || days.at(-1)!==usageConfig.firstDay;
    readout.textContent = loading ? '正在读取趋势…' : known.length < 2
      ? '暂无更多记录'
      : '单日最高 ' + people(Math.max(...known));
  };
  reset();
  doc.getElementById('usageAxis').replaceChildren(...[ceiling, ceiling/2, 0].map(v => {
    const label = doc.createElement('span'); label.textContent = format.format(v); return label;
  }));
  doc.getElementById('usageFill').setAttribute('d',trendArea(values,x,y));
  doc.getElementById('usageLine').setAttribute('d', trendLine(values, x, y));
  if (!loading && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    doc.getElementById('usageFill').animate([{opacity:0},{opacity:1}],{duration:400});
  }
  const points = [], ticks = [];
  days.forEach((day, i) => {
    if (values[i] != null) {
      const point = doc.createElement('button');
      point.type = 'button'; point.className = 'usage-point';
      point.style.left = x(i) + '%'; point.style.top = y(values[i]) + '%';
      const label = describe(i);
      point.setAttribute('aria-label', label);
      if (i===days.length-1) point.classList.add('usage-today');
      point.onfocus = point.onpointerenter = point.onclick = () => {
        readout.textContent = label;
        cursor.style.left=x(i)+'%';
        const tooltip=cursor.querySelector('output');
        tooltip.textContent=day.slice(5).replace('-','/')+'  ·  '+people(values[i]);
        tooltip.style.top=y(values[i])+'%';
        tooltip.style.transform='translate('+(x(i)<16?'0':x(i)>84?'-100%':'-50%')+','+(y(values[i])<30?'16px':'calc(-100% - 16px)')+')';
        cursor.hidden=false;
      };
      point.onblur = point.onpointerleave = reset;
      point.onkeydown = event => {
        const dir = event.key==='ArrowRight' ? 1 : event.key==='ArrowLeft' ? -1 : 0;
        if (dir) { event.preventDefault(); points[points.indexOf(point)+dir]?.focus(); }
      };
      points.push(point);
    }
    if (days.length === 7 || i % 6 === 0 || i === days.length - 1) {
      const tick = doc.createElement('span');
      tick.style.left = x(i) + '%';
      tick.textContent = i === days.length - 1 ? '今天' : day.slice(5).replace('-', '/');
      ticks.push(tick);
    }
  });
  plot.replaceChildren(...points);
  doc.getElementById('usageDates').replaceChildren(...ticks);
}

export function mountVisitors(doc, config, location, desktop = false) {
  const buttons = [...doc.querySelectorAll('[data-usage-button]')];
  const dialog = doc.getElementById('usageDialog');
  if (!buttons.length || !dialog) return;
  const el = id => doc.getElementById(id);
  const retry = el('usageRetry'), message = el('usageMessage');
  const active = canCount(config, location, desktop);
  const cacheKey = 'invoice-desk.visitors.v2';
  const entries = new Map();
  const ranges = [...dialog.querySelectorAll('[data-days]')];
  let day = usageDay(), length = 7, generation = 0, busy = false, timer, failures = 0, recorded = '';
  if (active) {
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey));
      for (const date of trendDays(day,30)) {
        const entry = cached?.[date];
        if (Number.isSafeInteger(entry?.count) && entry.count >= 0 && Number.isFinite(entry.time) &&
            usageDay(entry.time) >= date && entry.time <= Date.now()) entries.set(date, entry);
      }
    } catch { /* Optional local history. */ }
  }
  function remember(date, count) {
    entries.set(date, { count, time:Date.now() });
    const oldest = trendDays(day,30)[0];
    for (const d of entries.keys()) if (d < oldest) entries.delete(d);
    try { localStorage.setItem(cacheKey, JSON.stringify(Object.fromEntries(entries))); } catch { /* Storage disabled. */ }
  }
  function display(status) {
    const entry = entries.get(day);
    const value = entry ? people(entry.count) : status === 'loading' ? '加载中' : status === 'inactive' ? '未统计' : '暂不可用';
    const time = entry && new Date(entry.time + 8 * 3600000).toISOString().slice(11,16);
    buttons.forEach(button => {
      button.querySelector('[data-usage-count]').textContent = value;
      button.dataset.status = status;
      button.setAttribute('aria-label', '今日访客 ' + value + (entry && status === 'error' ? '，缓存数据' : '') + '，查看访客趋势');
      button.setAttribute('aria-busy', String(status === 'loading'));
    });
    el('usageValue').textContent = entry ? format.format(entry.count) : '—';
    message.textContent = status === 'inactive' ? '本地预览不计入线上统计' : status === 'error'
      ? (entry ? '连接失败，显示 ' + time + ' 的记录' : '暂时无法连接，请稍后重试')
      : status === 'loading' ? '更新中…' : time + ' 更新';
    retry.textContent = status === 'error' ? '重新获取' : '刷新';
  }
  async function showHistory(force = false) {
    const id = ++generation;
    if (!active || !dialog.open) return;
    const dates = trendDays(day,length);
    const pending = dates.slice(0,-1).reverse().filter(date => date >= config.firstDay &&
      (force || !entries.has(date) || usageDay(entries.get(date).time) === date));
    drawChart(doc, dates, entries, pending.length > 0);
    async function worker() {
      while (pending.length && id === generation) {
        const date = pending.shift();
        try { remember(date, await fetchVisitors(config, fetch, date)); }
        catch { /* Unknown is a gap, never a fabricated zero. */ }
      }
    }
    await Promise.all([worker(),worker()]);
    if (id === generation) drawChart(doc, dates, entries, false);
  }
  async function load(manual = false) {
    if (!active || busy) return;
    clearTimeout(timer);
    const today = usageDay();
    if (day !== today) { day = today; failures = 0; }
    busy = true; retry.disabled = true; display('loading');
    if (dialog.open) void showHistory(manual);
    try {
      const count = await fetchVisitors(config, fetch, day, recorded !== day);
      if (day !== usageDay()) return;
      recorded = day; failures = 0;
      remember(day, count); display('ready');
    } catch {
      // A failed visit submission can still leave the read-only daily tally available.
      if (recorded !== day && !entries.has(day) && failures === 0 && day === usageDay()) {
        try {
          const count = await fetchVisitors(config, fetch, day, false);
          if (day === usageDay()) remember(day,count);
        } catch { /* Preserve a missing reading instead of reporting zero. */ }
      }
      display('error');
      const delay = [5000,30000,120000][failures++];
      if (delay) timer = setTimeout(() => { if (!doc.hidden) void load(); }, delay);
    } finally {
      busy = false; retry.disabled = false;
      if (day !== usageDay()) void load();
      else if (dialog.open) drawChart(doc,trendDays(day,length),entries,false);
    }
  }
  buttons.forEach(button => button.addEventListener('click', () => {
    dialog.showModal();
    if (!active) return;
    if (!busy && (usageDay() !== day || failures || Date.now() - entries.get(day)?.time > 60000)) void load();
    else void showHistory();
  }));
  el('usageClose').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { generation++; });
  for (const button of ranges) button.addEventListener('click', () => {
    length = Number(button.dataset.days);
    ranges.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    void showHistory();
  });
  retry.addEventListener('click', () => { failures = 0; void load(true); });
  retry.hidden = el('usageTrend').hidden = !active;
  if (!active) { display('inactive'); return; }
  void load();
  function resume() {
    if (!doc.hidden && (usageDay() !== day || failures || Date.now() - entries.get(day)?.time > 300000)) void load();
  }
  setInterval(() => { if (!failures || usageDay() !== day) resume(); }, 60000);
  window.addEventListener('online', resume);
  doc.addEventListener('visibilitychange', resume);
}

if (typeof document !== 'undefined' && new URLSearchParams(window.location.search).get('tour') !== 'demo') {
  mountVisitors(document, usageConfig, window.location, Boolean(window.invoiceDesktop));
}
