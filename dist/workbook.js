const xml = value => String(value ?? '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[<>&"]/g, character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[character]);
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const encoder = new TextEncoder();

function columnName(index) {
  let name = '';
  for (index++; index > 0; index = Math.floor((index - 1) / 26)) name = String.fromCharCode(65 + (index - 1) % 26) + name;
  return name;
}

function makeCell(value, index, row, style, dateColumn, moneyColumns) {
  const ref = columnName(index) + row;
  if (value === '' || value == null) return '<c r="' + ref + '" s="' + style + '"/>';
  if (typeof value === 'object' && value.formula) return '<c r="' + ref + '" s="3"><f>' + xml(value.formula) + '</f><v>' + value.amount + '</v></c>';
  if (dateColumn && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '1900-01-01') {
    const serial = Date.parse(value) / 86400000 + (value < '1900-03-01' ? 25568 : 25569);
    return '<c r="' + ref + '" s="2"><v>' + serial + '</v></c>';
  }
  if (moneyColumns.has(index) && typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  if (Number.isFinite(value)) return '<c r="' + ref + '" s="' + (moneyColumns.has(index) ? 3 : style) + '"><v>' + value + '</v></c>';
  return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>';
}

function makeSheet({ title, headers, rows, dateColumn, amountColumn, moneyColumns, widths, total, attachments }) {
  const money = new Set(moneyColumns);
  const plain = new Set();
  const last = columnName(headers.length - 1);
  const columns = headers.map((_, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + (widths[i] ?? 21) + '" customWidth="1"/>').join('');
  const invoiceEnd = rows.length + 4;
  const attachmentHeading = invoiceEnd + 2;
  const totalRow = [...total];
  if (rows.length) {
    const amount = columnName(amountColumn);
    totalRow[amountColumn] = { formula:'ROUND(SUM(' + amount + '5:' + amount + invoiceEnd + '),2)', amount:total[amountColumn] };
  }
  const body = [[title], [], ['单位：元'], headers, ...rows, totalRow, ...(attachments.length ? [['附件（不计报销）'], ...attachments] : [])].map((values, index) => {
    const row = index + 1;
    const style = row === 1 ? 4 : row === 3 ? 5 : row === 4 || row === invoiceEnd + 1 || row === attachmentHeading ? 1 : 0;
    const cellCount = row < 4 || row === attachmentHeading ? values.length : headers.length;
    const cells = Array.from({length:cellCount}, (_, col) => makeCell(values[col], col, row, style, row > 4 && col === dateColumn, row > 4 ? money : plain));
    return '<row r="' + row + '">' + cells.join('') + '</row>';
  }).join('');
  const mergedRows = [1, 2, 3, ...(attachments.length ? [attachmentHeading] : [])];
  return declaration + '<worksheet xmlns="' + spreadsheet + '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' + columns + '</cols><sheetData>' + body + '</sheetData>' +
    (rows.length ? '<autoFilter ref="A4:' + last + invoiceEnd + '"/>' : '') +
    '<mergeCells count="' + mergedRows.length + '">' + mergedRows.map(row => '<mergeCell ref="A' + row + ':' + last + row + '"/>').join('') + '</mergeCells></worksheet>';
}

const styles = declaration + '<styleSheet xmlns="' + spreadsheet + '"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="宋体"/></font><font><b/><sz val="12"/><name val="微软雅黑"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="2"><border/><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>' +
  '<cellXfs count="6"><xf xfId="0" borderId="1" applyBorder="1"/><xf xfId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf xfId="0" borderId="1" numFmtId="164" applyBorder="1" applyNumberFormat="1"/><xf xfId="0" borderId="1" numFmtId="4" applyBorder="1" applyNumberFormat="1"/><xf xfId="0" fontId="1" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf xfId="0" applyAlignment="1"><alignment horizontal="right"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

// XLSX is a ZIP package. These small XML parts use ZIP's uncompressed storage.
export function zip(parts, type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
  const chunks = [], directory = [];
  const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
    for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
    return i;
  });
  let offset = 0, directorySize = 0;
  for (const [path, content] of Object.entries(parts)) {
    const name = encoder.encode(path), data = typeof content === 'string' ? encoder.encode(content) : content;
    let crc = 0xffffffff;
    for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    crc ^= 0xffffffff;
    const local = new DataView(new ArrayBuffer(30)), central = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 0x04034b50, true);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    for (const [header, start] of [[local, 4], [central, 6]]) {
      header.setUint16(start, 20, true);
      header.setUint16(start + 2, 0x0800, true);
      header.setUint16(start + 8, 33, true); // 1980-01-01
      header.setUint32(start + 10, crc, true);
      header.setUint32(start + 14, data.length, true);
      header.setUint32(start + 18, data.length, true);
      header.setUint16(start + 22, name.length, true);
    }
    central.setUint32(42, offset, true);
    chunks.push(local.buffer, name, data);
    directory.push(central.buffer, name);
    offset += 30 + name.length + data.length;
    directorySize += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, directory.length / 2, true);
  end.setUint16(10, directory.length / 2, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...directory, end.buffer], { type });
}

export function makeWorkbook(sheet) {
  const override = (path, type) => '<Override PartName="/' + path + '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' + type + '+xml"/>';
  const relationship = (id, type, target) => '<Relationship Id="' + id + '" Type="' + relationships + '/' + type + '" Target="' + target + '"/>';
  const rels = contents => declaration + '<Relationships xmlns="' + packageRelationships + '">' + contents + '</Relationships>';
  const sheetPath = 'worksheets/sheet1.xml';
  const parts = {
    '[Content_Types].xml': declaration + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + override('xl/workbook.xml', 'sheet.main') + override('xl/styles.xml', 'styles') + override('xl/' + sheetPath, 'worksheet') + '</Types>',
    '_rels/.rels': rels(relationship('rId1', 'officeDocument', 'xl/workbook.xml')),
    'xl/workbook.xml': declaration + '<workbook xmlns="' + spreadsheet + '" xmlns:r="' + relationships + '"><bookViews><workbookView/></bookViews><sheets><sheet name="明细表" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': rels(relationship('rId1', 'worksheet', sheetPath) + relationship('rIdStyles', 'styles', 'styles.xml')),
    'xl/styles.xml': styles,
    ['xl/' + sheetPath]: makeSheet(sheet)
  };
  return zip(parts);
}
