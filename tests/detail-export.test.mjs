import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadApp, importSynthetic } from './app-harness.mjs';

test('preview and workbooks share order, retained invoices and the billable total', async t => {
  const app = loadApp(); t.after(app.cleanup);
  await importSynthetic(app, 'a', '11111111111111111111', '21.16');
  await importSynthetic(app, 'b', '22222222222222222222', '144.29');
  await importSynthetic(app, 'c', '33333333333333333333', '50.00');
  app.run("state.records[0].pages=[1,2];state.units.splice(1,0,{...state.units[0],id:'continuation',page:2});state.records[2].category='附件';reviewFilter='review';");
  app.context.moveRecordToPosition(app.run('state.records[1].id'), 1);
  app.context.moveRecordToPosition(app.run("state.records.find(record => record.fileId === 'c').id"), 1);
  app.run(readFileSync(new URL('../dist/vendor/pdf-lib.min.js', import.meta.url), 'utf8'));
  app.run('window.PDFLib = globalThis.PDFLib');
  const { PDFDocument } = app.context.window.PDFLib;
  for (const [id, widths] of [['a', [201, 202]], ['b', [301]], ['c', [401]]]) {
    const pdf = await PDFDocument.create();
    for (const width of widths) pdf.addPage().setSize(width, 500);
    app.run("state.files.find(file => file.id === '" + id + "')").pdfBytes = await pdf.save();
  }
  const snapshot = app.context.buildDetailSnapshot();
  const rows = app.context.detailRows(snapshot);
  assert.equal(snapshot.entries.length, 3);
  const firstFour = row => Array.from(row.slice(0, 4));
  assert.deepEqual(firstFour(rows[0]), ['批次序号', '开票日期', '报销金额（元）', '合并 PDF 页码']);
  assert.deepEqual(firstFour(rows[1]), [2, '2026-01-01', '144.29', '第 2 页']);
  assert.deepEqual(firstFour(rows[2]), [3, '2026-01-01', '21.16', '第 3–4 页']);
  assert.equal(rows[3][0], '附件（不计报销）');
  assert.deepEqual(firstFour(rows[4]), [1, '2026-01-01', '', '第 1 页']);
  assert.equal(rows[4][snapshot.header.indexOf('是否计入合计')], '否');
  assert.equal(rows[4][snapshot.header.indexOf('票面金额（元）')], '50.00');
  assert.equal(rows.at(-1)[2], '165.45');
  const subset = app.context.detailRows(snapshot, new Set([0, 2]));
  assert.equal(subset.length, 5);
  assert.deepEqual(firstFour(subset[1]), firstFour(rows[2]));
  assert.equal(subset.at(-1)[2], '21.16');
  app.context.refreshDetails();
  assert.match(app.node('detailsTableBody').innerHTML, /第 3–4 页/);
  assert.match(app.node('detailsAttachments').innerHTML, /附件 · 不计报销.*第 1 页/);
  let copied;
  app.context.navigator = { clipboard: { async writeText(text) { copied = text; } } };
  app.run('detailSelection.add(0)');
  await app.context.copyDetails(true);
  assert.match(copied, /附件（不计报销）/);
  assert.match(copied, /第 1 页/);
  assert.doesNotMatch(copied, /144\.29/);
  assert.match(app.node('detailsCopyStatus').textContent, /已复制 1/);
  await app.context.exportFinanceWorkbook();
  const finance = await app.context.download.blob.text();
  assert.match(app.context.download.name, /\.xlsx$/);
  assert.match(finance, /<c r="B5" s="2"><v>46023<\/v><\/c>/);
  assert.match(finance, /第 3–4 页/);
  assert.match(finance, /附件（不计报销）/);
  assert.doesNotMatch(finance, /sheet2\.xml/);
  await app.context.mergePdfs();
  assert.match(app.context.download.name, /2张-165\.45元-合并发票\.pdf/);
  app.context.mergedBytes = await app.context.download.blob.arrayBuffer();
  const merged = await PDFDocument.load(app.run('new Uint8Array(mergedBytes)'));
  assert.deepEqual(Array.from(merged.getPages(), page => page.getWidth()), [401, 301, 201, 202]);
  app.context.deletePage(app.run('state.units[0].id'));
  assert.equal(app.context.buildDetailSnapshot().entries[1].row[3], '第 2–3 页');
  app.context.undoPageDelete();
  assert.equal(app.context.buildDetailSnapshot().entries[2].row[3], '第 3–4 页');
  app.run("state.files.find(file => file.id === 'c').pdfBytes = null");
  const incomplete = app.context.buildDetailSnapshot();
  assert.equal(incomplete.validPdf, false);
  assert.ok(incomplete.entries.every(entry => entry.row[3] === ''));
  app.run('state.records[0].amount=999');
  await app.context.exportDetailsWorkbook(snapshot);
  const workbook = await app.context.download.blob.text();
  assert.match(workbook, /^PK/);
  assert.match(workbook, /formatCode="yyyy-mm-dd"/);
  assert.match(workbook, /<c r="G5" s="2"><v>46023<\/v><\/c>/);
  assert.match(workbook, /<c r="H7" s="3"><f>ROUND\(SUM\(H5:H6\),2\)<\/f><v>165\.45<\/v>/);
  assert.match(workbook, /<c r="K5" s="0" t="inlineStr"><is><t xml:space="preserve">22222222222222222222<\/t>/);
  assert.match(workbook, /<mergeCell ref="A8:K8"\/>/);
  assert.match(workbook, /<c r="H9" s="0"\/>/);
  assert.doesNotMatch(workbook, /sheet2\.xml|汇总表/);
  assert.doesNotMatch(workbook, /<v>999/);
});

test('selected copying preserves invoice numbers, escapes line breaks and does not change the batch', async t => {
  const app = loadApp(); t.after(app.cleanup);
  await importSynthetic(app, 'a', '01111111111111111111', '21.16');
  await importSynthetic(app, 'b', '22222222222222222222', '144.29');
  app.run("state.records[0].seller='含制表\\t和换行\\n的商户';detailSnapshot=buildDetailSnapshot();detailSelection.add(0);");
  let copied;
  app.context.navigator = { clipboard: { async writeText(text) { copied = text; } } };
  await app.context.copyDetails(true);
  const rows = copied.split('\r\n');
  assert.equal(rows.length, 3);
  assert.equal(rows[1].split('\t').length, rows[0].split('\t').length);
  assert.match(rows[1], /01111111111111111111/);
  assert.match(rows[1], /2026-01-01/);
  assert.doesNotMatch(copied, /22222222222222222222/);
  assert.match(rows[2], /21\.16/);
  assert.match(app.node('detailsCopyStatus').textContent, /已复制 1/);
  assert.equal(app.run('state.records.length'), 2);
  assert.equal(app.run('totalAmount(countedRecords())'), 165.45);
});

test('issue dates preserve calendar values and leave missing or invalid dates blank in exports', async t => {
  const app = loadApp(); t.after(app.cleanup);
  await importSynthetic(app, 'a', '11111111111111111111');
  for (const [date, formatted] of [['2024-02-29', '2024-02-29'], ['2026-09-03', '2026-09-03'], ['2026-02-29', ''], ['', '']]) {
    app.run('state.records[0].date = ' + JSON.stringify(date));
    assert.equal(app.context.buildDetailSnapshot().entries[0].row[1], formatted);
  }
});

test('a blocked clipboard falls back inside the modal and reports an actual failure', async t => {
  const app = loadApp(); t.after(app.cleanup);
  await importSynthetic(app, 'a', '11111111111111111111');
  app.run('detailSnapshot=buildDetailSnapshot()');
  app.context.navigator = { clipboard: { async writeText() { throw new Error('denied'); } } };
  let appended = false, removed = false;
  app.context.document.createElement = () => ({ style: {}, setAttribute() {}, select() { assert.ok(appended); }, remove() { removed = true; } });
  app.node('detailsDialog').append = () => { appended = true; };
  app.context.document.execCommand = () => false;
  await app.context.copyDetails(false);
  assert.ok(removed);
  assert.match(app.node('detailsCopyStatus').textContent, /复制未成功/);
  app.context.document.execCommand = () => true;
  await app.context.copyDetails(false);
  assert.match(app.node('detailsCopyStatus').textContent, /已复制 1/);
});
