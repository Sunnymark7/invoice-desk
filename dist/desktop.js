// Desktop exports use a native save dialog; browser downloads keep working.
if (window.__TAURI__?.core?.invoke && new URLSearchParams(window.location.search).get('tour') !== 'demo') {
  window.invoiceDesktop = {
    nativeDrops: true,
    async version() { return window.__TAURI__.app.getVersion(); },
    async verificationConfigured(){return window.__TAURI__.core.invoke('verification_configured');},
    async configureVerification(key){return window.__TAURI__.core.invoke('configure_verification',{key});},
    async cachedVerifications(invoices){return window.__TAURI__.core.invoke('cached_verifications',{invoices});},
    async verifyInvoice(invoice){return window.__TAURI__.core.invoke('verify_invoice',{invoice});},
    async checkUpdate() { return window.__TAURI__.core.invoke('check_update'); },
    async installUpdate(version, onProgress) {
      const channel = new window.__TAURI__.core.Channel();
      channel.onmessage = onProgress;
      return window.__TAURI__.core.invoke('install_update', { version, onProgress: channel });
    },
    async openLemonPortal() { return window.__TAURI__.core.invoke('open_lemon_portal'); },
    async openOfficialVerification() {
      return window.__TAURI__.core.invoke('open_official_verification');
    },
    async onFilesDropped(onFiles, onHover, onError, canDrop = () => true) {
      return window.__TAURI__.webview.getCurrentWebview().onDragDropEvent(async event => {
        const { type, paths } = event.payload;
        onHover(type === 'enter' || type === 'over');
        if (type !== 'drop' || !canDrop()) return;
        try {
          const files = [];
          for (const path of paths) {
            const imported = await window.__TAURI__.core.invoke('read_import_file', { path });
            const bytes = Uint8Array.from(atob(imported.dataBase64), character => character.charCodeAt(0));
            files.push(new File([bytes], imported.name));
          }
          await onFiles(files);
        } catch (error) { onError(error); }
      });
    },
    async save(blob, name) {
      const dataBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      const result = await window.__TAURI__.core.invoke('save_export', { name, dataBase64 });
      return result !== null;
    }
  };
}
