import { usageConfig } from './usage-config.js?v=20261128-visitors-on';

export function visitorCount(data) {
  const value = data?.busuanzi_today_uv;
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d+$/.test(String(value))) throw new Error('Invalid count');
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid count');
  return count;
}

export function canCount(config, location, desktop = false) {
  return config.enabled === true && (desktop || (location.origin === config.origin && location.pathname === config.path));
}

export function usageDay(now = Date.now()) {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export async function fetchVisitors(config, fetcher = fetch) {
  const response = await fetcher(config.endpoint, {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    // Canonical public URL only: never send query strings, hash, document titles or invoice fields.
    body: JSON.stringify({ url: config.origin + config.path, referrer: '' }),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('Unavailable');
  return visitorCount(await response.json());
}

export function mountVisitors(doc, config, location, desktop = false) {
  const buttons = [...doc.querySelectorAll('[data-usage-button]')];
  const dialog = doc.getElementById('usageDialog');
  if (!buttons.length || !dialog) return;
  const message = doc.getElementById('usageMessage');
  const retry = doc.getElementById('usageRetry');
  const active = canCount(config, location, desktop);
  let busy = false, successfulDay = '', attemptDay = '';
  function display(value, status) {
    buttons.forEach(button => {
      button.querySelector('[data-usage-count]').textContent = value;
      button.dataset.status = status;
      button.setAttribute('aria-label', `今日访客：${value}，查看统计说明`);
      button.setAttribute('aria-busy', String(status === 'loading'));
    });
  }
  async function load() {
    const day = usageDay();
    if (!active || busy || successfulDay === day) return;
    attemptDay = day;
    busy = true; retry.disabled = true; display('加载中', 'loading');
    try {
      const count = await fetchVisitors(config);
      if (day !== usageDay()) return;
      display(new Intl.NumberFormat('zh-CN').format(count) + ' 人', 'ready');
      message.textContent = '按日更新，人数仅供参考。';
      successfulDay = day; retry.hidden = true;
    } catch {
      display('暂不可用', 'error');
      message.textContent = '统计服务暂时无法连接，不影响票据识别和导出。可稍后重试。';
    } finally { busy = false; retry.disabled = false; if (day !== usageDay()) void load(); }
  }
  buttons.forEach(button => button.addEventListener('click', () => dialog.showModal()));
  doc.getElementById('usageClose').addEventListener('click', () => dialog.close());
  retry.addEventListener('click', load);
  retry.hidden = !active;
  if (active) {
    void load();
    const refreshDay = () => { if (!doc.hidden && usageDay() !== attemptDay) { retry.hidden = false; void load(); } };
    setInterval(refreshDay, 60000);
    doc.addEventListener('visibilitychange', refreshDay);
  }
  else {
    display(config.enabled ? '不参与统计' : '待开启', 'inactive');
    message.textContent = config.enabled ? '本机网页预览不计入线上访客。' : '统计尚未启用，当前没有向统计服务发送请求。';
  }
}

if (typeof document !== 'undefined' && new URLSearchParams(window.location.search).get('tour') !== 'demo') {
  mountVisitors(document, usageConfig, window.location, Boolean(window.invoiceDesktop));
}
