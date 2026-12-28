// Only queue pages near the viewport. A single in-flight job bounds memory
// and lets a change in scroll direction take priority before the next page.
export class ThumbnailQueue {
  pending = new Set();
  cache = new Map();
  generation = 0;
  busy = false;

  disconnect() {
    this.observer?.disconnect();
    this.observer = null;
    this.pending.clear();
    this.units = this.files = null;
  }

  clear() {
    this.disconnect();
    this.generation++;
    this.stopWorker();
    for (const image of this.cache.values()) image.close?.();
    this.cache.clear();
  }

  observe(root, canvases, units, files) {
    if (!canvases.length) return;
    this.root = root;
    this.units = new Map(units.map(unit => [unit.id, unit]));
    this.files = new Map(files.map(file => [file.id, file]));
    if (typeof IntersectionObserver === 'undefined') {
      for (const canvas of canvases) this.pending.add(canvas);
      this.pump();
      return;
    }
    this.observer = new IntersectionObserver((entries, observer) => {
      if (observer !== this.observer) return;
      for (const {target, isIntersecting} of entries) {
        if (isIntersecting) this.pending.add(target);
        else this.pending.delete(target);
      }
      this.pump();
    }, {root, rootMargin: '900px 0px'});
    for (const canvas of canvases) this.observer.observe(canvas);
  }

  next() {
    const viewport = this.root.getBoundingClientRect();
    const center = (viewport.top + viewport.bottom) / 2;
    let best, distance = Infinity;
    for (const canvas of this.pending) {
      if (!canvas.isConnected || canvas.dataset.painted) {
        this.pending.delete(canvas);
        continue;
      }
      const rect = canvas.getBoundingClientRect();
      const offset = Math.abs((rect.top + rect.bottom) / 2 - center);
      if (offset < distance) {
        best = canvas;
        distance = offset;
      }
    }
    return best;
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.pending.size) {
        const canvas = this.next();
        if (!canvas) break;
        this.pending.delete(canvas);
        this.observer?.unobserve(canvas);
        const unit = this.units.get(canvas.dataset.thumb);
        const file = this.files.get(unit?.fileId);
        if (!unit || !file?.pdfDoc) continue;
        try {
          await this.paint(canvas, unit, file);
        } catch {
          console.warn('缩略图生成失败');
        }
      }
    } finally {
      this.busy = false;
    }
  }

  async paint(canvas, unit, file) {
    const generation = this.generation;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const key = JSON.stringify([file.id, unit.page, ratio]);
    let image = this.cache.get(key);
    if (!image) {
      image = await this.rasterize(file, unit.page, ratio);
      if (generation !== this.generation) {
        image?.close?.();
        return;
      }
      if (!image) {
        if (!canvas.isConnected) return;
        // Older WebViews and PDFs requiring DOM-only filters use PDF.js directly.
        const page = await file.pdfDoc.getPage(unit.page);
        const {width, height} = page.getViewport({scale: 1});
        const viewport = page.getViewport({scale: Math.min(340 / width, 330 / height) * ratio});
        image = document.createElement('canvas');
        image.width = Math.ceil(viewport.width);
        image.height = Math.ceil(viewport.height);
        await page.render({canvasContext: image.getContext('2d'), viewport}).promise;
        if (generation !== this.generation) return;
      }
    }
    // Painted cards retain their own pixels. Bound extra copies used by filtering.
    this.cache.delete(key);
    this.cache.set(key, image);
    if (this.cache.size > 24) {
      const oldest = this.cache.keys().next().value;
      this.cache.get(oldest).close?.();
      this.cache.delete(oldest);
    }
    if (!canvas.isConnected || canvas.dataset.thumb !== unit.id) return;
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d', {alpha: false}).drawImage(image, 0, 0);
    canvas.dataset.painted = '1';
  }

  stopWorker() {
    if (this.worker) {
      this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
      this.worker.terminate();
    }
    this.worker = this.workerFile = null;
    this.finish?.(null);
  }

  rasterize(file, pageNumber, ratio) {
    if (this.unsupported || !file.pdfBytes || typeof Worker === 'undefined' ||
        typeof OffscreenCanvas === 'undefined') return null;
    try {
      this.worker ??= new Worker(new URL('./thumbnail-worker.js?v=0418', import.meta.url), {type: 'module'});
    } catch {
      this.unsupported = true;
      return null;
    }
    // Never transfer the buffer kept for export. A File can be read directly
    // by the worker. Converted image/OFD documents use a private copy.
    const source = this.workerFile === file ? null :
      file.kind === 'pdf' && file.file instanceof Blob && file.file.size === file.pdfBytes.byteLength
        ? file.file : file.pdfBytes.slice();
    return new Promise(resolve => {
      const fail = () => {
        this.unsupported = true;
        this.stopWorker();
      };
      const timer = setTimeout(fail, 10000);
      this.finish = bitmap => {
        clearTimeout(timer);
        this.finish = null;
        this.workerFile = bitmap ? file : null;
        resolve(bitmap);
      };
      this.worker.onerror = this.worker.onmessageerror = fail;
      // The PDF.js worker module also sends its own initialization message.
      this.worker.onmessage = ({data}) => {
        if (data && 'bitmap' in data) this.finish?.(data.bitmap);
      };
      try {
        this.worker.postMessage({source, pageNumber, ratio}, source instanceof Uint8Array ? [source.buffer] : []);
      } catch {
        fail();
      }
    });
  }
}
