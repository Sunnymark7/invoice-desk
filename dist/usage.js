import { usageConfig } from './usage-config.js?v=20261128-visitors-on';

export function visitorCount(data) {
  const value = data?.busuanzi_today_uv;
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d+$/.test(String(value))) throw new Error('Invalid count');
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid count');
  return count;
}

export function canCount(config, location, desktop = false) {
  return config.enabled === true && !desktop && location.origin === config.origin && location.pathname === config.path;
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
  let busy = false, successful = false;
  function display(value, status) {
    buttons.forEach(button => {
      button.querySelector('[data-usage-count]').textContent = value;
      button.dataset.status = status;
      button.setAttribute('aria-label', `今日访客：${value}，查看统计说明`);
      button.setAttribute('aria-busy', String(status === 'loading'));
    });
  }
  async function load() {
    if (!active || busy || successful) return;
    busy = true; retry.disabled = true; display('加载中', 'loading');
    try {
      const count = await fetchVisitors(config);
      display(new Intl.NumberFormat('zh-CN').format(count) + ' 人', 'ready');
      message.textContent = '由不蒜子提供今日访客估算。按服务方的每日统计口径更新。';
      successful = true; retry.hidden = true;
    } catch {
      display('暂不可用', 'error');
      message.textContent = '统计服务暂时无法连接，不影响票据识别和导出。可稍后重试。';
    } finally { busy = false; retry.disabled = false; }
  }
  buttons.forEach(button => button.addEventListener('click', () => dialog.showModal()));
  doc.getElementById('usageClose').addEventListener('click', () => dialog.close());
  retry.addEventListener('click', load);
  retry.hidden = !active;
  if (active) void load();
  else {
    display(config.enabled ? '不参与统计' : '待开启', 'inactive');
    message.textContent = config.enabled ? '本机预览和桌面端不计入线上访客。' : '统计尚未启用，当前没有向统计服务发送请求。';
  }
}

if (typeof document !== 'undefined') mountVisitors(document, usageConfig, window.location, Boolean(window.invoiceDesktop));
