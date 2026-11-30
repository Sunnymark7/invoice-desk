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
  if (value === '' || value == null) return '';
  const ref = columnName(index) + row;
  if (typeof value === 'object' && value.formula) return '<c r="' + ref + '" s="3"><f>' + xml(value.formula) + '</f><v>' + value.amount + '</v></c>';
  const date = dateColumn ? /^(\d{4})年(\d{2})月(\d{2})日$/.exec(value) : null;
  if (date && date[1] >= '1900') {
    const iso = date.slice(1).join('-');
    const serial = Date.parse(iso) / 86400000 + (iso < '1900-03-01' ? 25568 : 25569);
    return '<c r="' + ref + '" s="2"><v>' + serial + '</v></c>';
  }
  if (moneyColumns.has(index) && typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  if (Number.isFinite(value)) return '<c r="' + ref + '" s="' + (moneyColumns.has(index) ? 3 : style) + '"><v>' + value + '</v></c>';
  return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>';
}

function makeSheet({ title, headers, rows, dateColumn, moneyColumns = [], widths = [], total, summary = false }) {
  const money = new Set(moneyColumns);
  const plain = new Set();
  const last = columnName(headers.length - 1);
  const columns = headers.map((_, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + (widths[i] ?? 21) + '" customWidth="1"/>').join('');
  const body = [[title], ['单位：元'], headers, ...rows, ...(total ? [total] : [])].map((values, index) => {
    const row = index + 1;
    const style = row === 1 ? 4 : row === 3 || (total && index === rows.length + 3) ? 1 : 0;
    return '<row r="' + row + '">' + values.map((value, col) => makeCell(value, col, row, style, row > 3 && col === dateColumn, row > 3 ? money : plain)).join('') + '</row>';
  }).join('');
  return declaration + '<worksheet xmlns="' + spreadsheet + '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' + columns + '</cols><sheetData>' + body + '</sheetData>' +
    (rows.length && !summary ? '<autoFilter ref="A3:' + last + (rows.length + 3) + '"/>' : '') + '<mergeCells count="2"><mergeCell ref="A1:' + last + '1"/><mergeCell ref="A2:' + last + '2"/></mergeCells></worksheet>';
}

const styles = declaration + '<styleSheet xmlns="' + spreadsheet + '"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy&quot;年&quot;mm&quot;月&quot;dd&quot;日&quot;"/></numFmts>' +
  '<fonts count="3"><font><sz val="11"/><name val="微软雅黑"/></font><font><b/><sz val="11"/><name val="微软雅黑"/></font><font><b/><sz val="15"/><name val="微软雅黑"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE5F3EE"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf xfId="0" numFmtId="164" applyNumberFormat="1"/><xf xfId="0" numFmtId="4" applyNumberFormat="1"/><xf xfId="0" fontId="2" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

// XLSX is a ZIP package. These small XML parts use ZIP's uncompressed storage.
function zip(parts) {
  const chunks = [], directory = [];
  const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
    for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
    return i;
  });
  let offset = 0, directorySize = 0;
  for (const [path, content] of Object.entries(parts)) {
    const name = encoder.encode(path), data = encoder.encode(content);
    let crc = 0xffffffff;
    for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    crc ^= 0xffffffff;
    const local = new DataView(new ArrayBuffer(30)), central = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 0x04034b50, true);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    for (const [header, start] of [[local, 4], [central, 6]]) {
      header.setUint16(start, 20, true);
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
  return new Blob([...chunks, ...directory, end.buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export function makeWorkbook(sheets) {
  const override = (path, type) => '<Override PartName="/' + path + '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' + type + '+xml"/>';
  const relationship = (id, type, target) => '<Relationship Id="' + id + '" Type="' + relationships + '/' + type + '" Target="' + target + '"/>';
  const rels = contents => declaration + '<Relationships xmlns="' + packageRelationships + '">' + contents + '</Relationships>';
  const sheetPath = index => 'worksheets/sheet' + (index + 1) + '.xml';
  const parts = {
    '[Content_Types].xml': declaration + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + override('xl/workbook.xml', 'sheet.main') + override('xl/styles.xml', 'styles') + sheets.map((_, i) => override('xl/' + sheetPath(i), 'worksheet')).join('') + '</Types>',
    '_rels/.rels': rels(relationship('rId1', 'officeDocument', 'xl/workbook.xml')),
    'xl/workbook.xml': declaration + '<workbook xmlns="' + spreadsheet + '" xmlns:r="' + relationships + '"><bookViews><workbookView/></bookViews><sheets>' + sheets.map((sheet, i) => '<sheet name="' + xml(sheet.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': rels(sheets.map((_, i) => relationship('rId' + (i + 1), 'worksheet', sheetPath(i))).join('') + relationship('rIdStyles', 'styles', 'styles.xml')),
    'xl/styles.xml': styles
  };
  sheets.forEach((sheet, i) => { parts['xl/' + sheetPath(i)] = makeSheet(sheet); });
  return zip(parts);
}
