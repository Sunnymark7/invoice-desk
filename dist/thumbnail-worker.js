import * as pdfjs from './vendor/pdf.min.mjs';
import { WorkerMessageHandler } from './vendor/pdf.worker.min.mjs';
import { LocalPdfAssets } from './pdf-assets.js';

// Keep parsing and rasterization off the UI thread. Only the most recent
// document stays open, so adjacent pages reuse the same parser and fonts.
// WebView2 may not resolve nested Worker URLs for Tauri's local protocol.
// Connect PDF.js through two local ports inside this worker instead.
const {port1, port2} = new MessageChannel();
WorkerMessageHandler.initializeFromPort(port1);
const parser = new pdfjs.PDFWorker({port: port2});
port1.start();
port2.start();
const ownerDocument = {
  fonts: self.fonts,
  createElement(tag) {
    if (tag === 'canvas') return new OffscreenCanvas(1, 1);
    throw new Error('Unsupported thumbnail element');
  }
};
let documentTask;

self.onmessage = async ({data: {source, pageNumber, ratio}}) => {
  try {
    if (source) {
      await documentTask?.destroy();
      documentTask = pdfjs.getDocument({
        data: source instanceof Blob ? new Uint8Array(await source.arrayBuffer()) : source,
        worker: parser, ownerDocument, BinaryDataFactory: LocalPdfAssets, useWorkerFetch: false,
        cMapUrl: new URL('./vendor/cmaps/', import.meta.url).href, cMapPacked: true,
        standardFontDataUrl: new URL('./vendor/standard_fonts/', import.meta.url).href,
        wasmUrl: new URL('./vendor/wasm/', import.meta.url).href, useSystemFonts: true
      });
    }
    const pdf = await documentTask.promise;
    const page = await pdf.getPage(pageNumber);
    const {width, height} = page.getViewport({scale: 1});
    const viewport = page.getViewport({scale: Math.min(340 / width, 330 / height) * ratio});
    const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({canvasContext: canvas.getContext('2d', {alpha: false}), viewport}).promise;
    const bitmap = canvas.transferToImageBitmap();
    page.cleanup();
    self.postMessage({bitmap}, [bitmap]);
  } catch {
    self.postMessage({bitmap: null});
  }
};
