import {hasMileageLabel, parseMileageText} from './mileage.js?v=20261201-v048';
import {createScanReader} from './ocr-client.js?v=20261201-v048';

export function createMileageScanner() {
  const {recognizeScan, releaseScanWorker} = createScanReader();

  async function read(bitmap, bounds) {
    const [left, top, width, height] = bounds;
    const sourceWidth = bitmap.width * width, sourceHeight = bitmap.height * height;
    const zoom = Math.min(2, 1500 / Math.max(sourceWidth, sourceHeight));
    const canvas = new OffscreenCanvas(Math.round(sourceWidth * zoom), Math.round(sourceHeight * zoom));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, bitmap.width * left, bitmap.height * top, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
    // White mileage text on dark screenshots reads better as dark text on light.
    const pixel = ctx.getImageData(3, Math.floor(canvas.height / 2), 1, 1).data;
    if (pixel[0] + pixel[1] + pixel[2] < 300) {
      ctx.filter = 'invert(1)';
      ctx.drawImage(bitmap, bitmap.width * left, bitmap.height * top, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
    }
    const timer = setTimeout(releaseScanWorker, 22000);
    try { return await recognizeScan(canvas, {invoiceTitle: false}); }
    finally { clearTimeout(timer); }
  }

  async function scan(file) {
    const bitmap = await createImageBitmap(file, {imageOrientation: 'from-image'});
    try {
      if (bitmap.height >= bitmap.width * 1.55) {
        // On the completed trip card, mileage is the first column. Exclude the map and speed columns.
        const column = await read(bitmap, [.075, .775, .23, .075]);
        if (hasMileageLabel(column)) {
          // A separate crop excludes the label and prevents OCR from duplicating the last digit.
          const value = parseMileageText(await read(bitmap, [.10, .779, .18, .047]), true);
          if (value.kind === 'actual') return value;
        }
        const result = parseMileageText(column);
        if (result.kind === 'actual') return result;
        const lower = await read(bitmap, [.035, .64, .93, .33]);
        const lowerResult = parseMileageText(lower);
        if (lowerResult.kind !== 'review') return lowerResult;
      }
      return parseMileageText(await read(bitmap, [0, 0, 1, 1]));
    } finally { bitmap.close(); }
  }

  return {scan, release: releaseScanWorker};
}
