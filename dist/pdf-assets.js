// PDF.js creates a new document cache per invoice. Share only the bundled
// CMaps, fonts and decoders. Transfer a copy so the cached buffer stays usable.
const pdfAssetCache = new Map();
export class LocalPdfAssets {
  constructor(paths) { this.paths = paths; }
  async fetch({kind,filename}) {
    if (!['cMapUrl','standardFontDataUrl','wasmUrl'].includes(kind) || !/^[\w.-]+$/.test(filename) || filename.includes('..'))
      throw new Error('不支持的 PDF 资源');
    const url = this.paths[kind] + filename;
    let pending = pdfAssetCache.get(url);
    if (!pending) {
      pending = fetch(url).then(async response => {
        if (!response.ok) throw new Error('PDF 资源读取失败');
        return new Uint8Array(await response.arrayBuffer());
      });
      if (pdfAssetCache.size >= 32) pdfAssetCache.delete(pdfAssetCache.keys().next().value);
      pdfAssetCache.set(url, pending);
      pending.catch(() => { if (pdfAssetCache.get(url) === pending) pdfAssetCache.delete(url); });
    }
    return (await pending).slice();
  }
}
