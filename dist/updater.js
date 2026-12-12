export async function mountUpdater(doc, desktop) {
  if (!desktop) return;
  doc.getElementById('desktopDownload').hidden = true;
  const button = doc.getElementById('updateButton'), dialog = doc.getElementById('updateDialog');
  const status = doc.getElementById('updateStatus'), notes = doc.getElementById('updateNotes');
  const install = doc.getElementById('updateInstall'), check = doc.getElementById('updateCheck');
  const later = doc.getElementById('updateLater'), progress = doc.getElementById('updateProgress');
  let busy = false, installing = false, pending = null;
  let current = '未知';
  try { current = await desktop.version(); } catch { /* Checking can still work. */ }
  button.hidden = false; button.textContent = `v${current}`;
  button.setAttribute('aria-label', `当前版本 v${current}，点击检查更新`);
  status.textContent = `当前版本 v${current}`;
  let pendingAnnouncement = false;
  function announce() {
    if (dialog.open) { pendingAnnouncement = false; return; }
    if (!pendingAnnouncement || !pending || doc.querySelector('dialog[open]')) return;
    pendingAnnouncement = false; dialog.showModal();
  }
  async function scan(notify = false) {
    if (busy) return;
    busy = true; check.disabled = true; install.disabled = true;
    status.textContent = '正在检查更新…'; check.setAttribute('aria-busy', 'true');
    try {
      pending = await desktop.checkUpdate();
      status.textContent = pending ? `发现新版本 v${pending.version}，当前 v${current}` : `当前已是最新版本 v${current}`;
      notes.textContent = pending?.notes || '';
      install.hidden = !pending;
      button.textContent = pending ? `新版 v${pending.version} 可更新` : `v${current}`;
      button.dataset.available = String(Boolean(pending));
      button.title = status.textContent;
      pendingAnnouncement = Boolean(pending && notify);
      announce();
    } catch (error) {
      pending = null; install.hidden = true; notes.textContent = '';
      status.textContent = typeof error === 'string' ? error : error?.message || '暂时无法检查更新，请稍后重试';
      button.textContent = `v${current}`; button.dataset.available = 'false';
      button.title = status.textContent; pendingAnnouncement = false;
    } finally { busy = false; check.disabled = false; install.disabled = false; check.setAttribute('aria-busy', 'false'); }
  }
  button.addEventListener('click', () => dialog.showModal());
  check.addEventListener('click', () => scan());
  doc.addEventListener('close', announce, true);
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
        else if (event.phase === 'rebuilding') status.textContent = '正在还原并验证安装包…';
        else if (event.phase === 'full') {
          progress.removeAttribute('value');
          status.textContent = '正在获取完整安装包…';
        } else {
          if (event.total > 0) progress.value = Math.min(99, Math.floor(event.downloaded / event.total * 100));
          status.textContent = `正在下载${event.phase === 'delta' ? '差分更新' : '完整安装包'} · ${(event.downloaded / 1024 / 1024).toFixed(1)} MB`;
        }
      });
      status.textContent = '更新安装程序已启动';
    } catch (error) { status.textContent = typeof error === 'string' ? error : error?.message || '更新未完成，可重试'; }
    finally { unlock?.(); busy = false; installing = false; install.disabled = false; check.disabled = false; later.disabled = false; progress.hidden = true; }
  });
  // Every process launch checks once. No previous-session cooldown suppresses it.
  await scan(true);
}

if (typeof document !== 'undefined') void mountUpdater(document, window.invoiceDesktop);
