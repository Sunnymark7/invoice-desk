const DAY = 24 * 60 * 60 * 1000;
export function automaticCheckDue(next, now = Date.now()) {
  return !Number.isFinite(next) || next <= now || next > now + DAY;
}

export async function mountUpdater(doc, desktop, storage = null) {
  if (!desktop) return;
  doc.getElementById('desktopDownload').hidden = true;
  if (!storage) { try { storage = window.localStorage; } catch {} }
  const button = doc.getElementById('updateButton'), dialog = doc.getElementById('updateDialog');
  const status = doc.getElementById('updateStatus'), notes = doc.getElementById('updateNotes');
  const install = doc.getElementById('updateInstall'), check = doc.getElementById('updateCheck');
  const later = doc.getElementById('updateLater'), progress = doc.getElementById('updateProgress');
  let busy = false, installing = false, pending = null;
  let current = '未知';
  try { current = await desktop.version(); } catch { /* Checking can still work. */ }
  button.hidden = false; button.textContent = `v${current} · 检查更新`;
  status.textContent = `当前版本 v${current}`;
  function remember(success) {
    try { storage.setItem('invoice-update-next', String(Date.now() + (success ? DAY : 60 * 60 * 1000))); } catch {}
  }
  async function scan() {
    if (busy) return;
    busy = true; check.disabled = true; install.disabled = true;
    status.textContent = '正在检查更新…'; check.setAttribute('aria-busy', 'true');
    try {
      pending = await desktop.checkUpdate();
      status.textContent = pending ? `发现新版本 v${pending.version}，当前 v${current}` : `当前已是最新版本 v${current}`;
      notes.textContent = pending?.notes || '';
      install.hidden = !pending;
      button.textContent = pending ? `新版 v${pending.version} 可更新` : `v${current} · 检查更新`;
      button.dataset.available = String(Boolean(pending));
      remember(true);
    } catch (error) {
      pending = null; install.hidden = true; notes.textContent = '';
      status.textContent = typeof error === 'string' ? error : error?.message || '暂时无法检查更新，请稍后重试';
      button.textContent = `v${current} · 检查更新`; button.dataset.available = 'false';
      remember(false);
    } finally { busy = false; check.disabled = false; install.disabled = false; check.setAttribute('aria-busy', 'false'); }
  }
  button.addEventListener('click', () => dialog.showModal());
  check.addEventListener('click', scan);
  later.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (installing) event.preventDefault(); });
  install.addEventListener('click', async () => {
    if (busy || !pending) return;
    busy = true; installing = true; install.disabled = true; check.disabled = true; later.disabled = true;
    let unlock;
    try {
      if (!window.invoicePrepareUpdate) throw new Error('票据工作区尚未准备好，请稍后重试');
      unlock = await window.invoicePrepareUpdate();
      progress.hidden = false; progress.removeAttribute('value');
      status.textContent = '正在下载并验证更新包…';
      await desktop.installUpdate(pending.version, event => {
        if (event.phase === 'installing') { progress.value = 100; status.textContent = '校验完成，正在启动安装程序…'; }
        else {
          if (event.total > 0) progress.value = Math.min(99, Math.floor(event.downloaded / event.total * 100));
          status.textContent = `正在下载更新 · ${(event.downloaded / 1024 / 1024).toFixed(1)} MB`;
        }
      });
      status.textContent = '更新安装程序已启动';
    } catch (error) { status.textContent = typeof error === 'string' ? error : error?.message || '更新未完成，可重试'; }
    finally { unlock?.(); busy = false; installing = false; install.disabled = false; check.disabled = false; later.disabled = false; progress.hidden = true; }
  });
  function autoScan() {
    let next = 0;
    try { next = Number(storage.getItem('invoice-update-next')); } catch {}
    // Absurd future values should not permanently suppress checking.
    if (automaticCheckDue(next)) void scan();
  }
  autoScan();
  window.addEventListener('focus', autoScan);
  setInterval(autoScan, DAY);
}

if (typeof document !== 'undefined') void mountUpdater(document, window.invoiceDesktop);
