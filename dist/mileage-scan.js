import {hasMileageLabel, parseMileageText} from './mileage.js?v=20261213-v0410';
import {createScanReader} from './ocr-client.js?v=20261213-v0410';

export function createMileageScanner(reader = createScanReader()) {
  const columnBounds = [.075, .775, .23, .075];
  const valueBounds = [.10, .779, .18, .047];

  async function read(bitmap, bounds) {
    const [left, top, width, height] = bounds;
    const sourceWidth = bitmap.width * width, sourceHeight = bitmap.height * height;
    const zoom = Math.min(2, 1500 / Math.max(sourceWidth, sourceHeight));
    const canvas = new OffscreenCanvas(Math.round(sourceWidth * zoom), Math.round(sourceHeight * zoom));
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, bitmap.width * left, bitmap.height * top, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
    // White mileage text on dark screenshots reads better as dark text on light.
    const pixel = ctx.getImageData(3, Math.floor(canvas.height / 2), 1, 1).data;
    if (pixel[0] + pixel[1] + pixel[2] < 300) {
      ctx.filter = 'invert(1)';
      ctx.drawImage(bitmap, bitmap.width * left, bitmap.height * top, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
    }
    const timer = setTimeout(reader.releaseScanWorker, 22000);
    try { return await reader.recognizeScan(canvas, {invoiceTitle: false, opaqueCrop:true}); }
    finally { clearTimeout(timer); }
  }

  async function scan(bitmap) {
    if (bitmap.height < bitmap.width * 1.55) return null;
    // On the completed trip card, mileage is the first column. Exclude the map and speed columns.
    const column = await read(bitmap, columnBounds);
    if (hasMileageLabel(column)) {
      // A separate crop prevents OCR from duplicating the last digit beside the unit.
      const value = parseMileageText(await read(bitmap, valueBounds), true);
      if (value.kind === 'actual') return value;
    }
    const result = parseMileageText(column);
    if (result.kind === 'actual') return result;
    const lower = await read(bitmap, [.035, .64, .93, .33]);
    const lowerResult = parseMileageText(lower);
    if (lowerResult.kind === 'planned') {
      // Read the route cards without the map scale or controls.
      const routes = await read(bitmap, [.048, .685, .72, .095]).catch(() => '');
      return parseMileageText('路线规划\n' + routes);
    }
    if (lowerResult.kind === 'actual') return lowerResult;
    return hasMileageLabel(column) || hasMileageLabel(lower) ? {kind:'actual', metres:null} : null;
  }

  return {scan, release:reader.releaseScanWorker};
}
