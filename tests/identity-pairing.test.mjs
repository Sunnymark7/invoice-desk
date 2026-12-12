import test from 'node:test';
import assert from 'node:assert/strict';
import {loadApp, importSynthetic, validValues} from './app-harness.mjs';
import {auditInvoices} from '../dist/audit-plugin.js';

const paper = (code, number, note = '试剂甲') =>
  `电子发票（普通发票） 发票代码：${code} 发票号码：${number}
开票日期：2026年01月01日
名称：测试购买方 名称：合成测试商户
${note}
（小写）¥10.00`;

async function importPages(app, id, ...texts) {
  const item = {id, file: {name: id + '.pdf'}, kind: 'pdf'};
  app.context.pdfjsLib.getDocument = () => ({promise: Promise.resolve({
    numPages: texts.length, getPage: async () => ({})
  })});
  app.run('state.files').push(item);
  await app.context.processPdfBytes(item, new Uint8Array([1]), 0, 1, texts);
  return app.run('state.records').find(record => record.fileId === id);
}

test('different short numbers without a code survive identical merchant, day and price', async t => {
  const app = loadApp(); t.after(app.cleanup);
  await importSynthetic(app, 'first', '12345678');
  await importSynthetic(app, 'second', '12345679');
  assert.equal(app.run('state.duplicatePages'), 0);
  assert.equal(app.run('totalAmount(countedRecords())'), 20);
});

test('local audit compares the paper invoice code as well as its short number', () => {
  const invoices = ['0123456789', '012345678901', '0123456789'].map((code,id) =>
    ({id, number:'12345678', finance:{code}}));
  const checks = auditInvoices(invoices);
  assert.deepEqual(checks.map(c => c.issues.includes('本批票号重复')), [true, false, true]);
});

test('eight-digit invoices use code and number across imports, edits and undo', async t => {
  const app = loadApp(); t.after(app.cleanup);
  const code = '0123456789', otherCode = '012345678901', number = '00123456';
  const first = await importPages(app, 'original', paper(code, number));
  const copy = await importPages(app, 'altered-text', paper(code, number, '试剂乙'));
  const second = await importPages(app, 'other-code', paper(otherCode, number));
  const third = await importPages(app, 'other-number', paper(code, '00123457'));
  assert.equal(copy, undefined);
  assert.equal(app.run('state.duplicatePages'), 1);
  assert.equal(app.run('totalAmount(countedRecords())'), 30);
  assert.equal(app.context.commitRecordChanges(third, validValues(number)).field, 'Number');
  assert.equal(app.context.commitRecordChanges(second, validValues(number)).ok, true);
  app.run('financeRecordId=state.records[1].id');
  app.context.loadFinanceForm();
  app.node('financeCode').value = code;
  app.context.saveFinance();
  assert.match(app.node('financeMessage').textContent, /相同发票/);
  assert.equal(second.finance.code, otherCode);
  app.node('financeCode').value = '012345678902';
  app.context.saveFinance();
  assert.equal(second.finance.code, '012345678902');
  assert.equal(app.run("state.invoiceKeys.has('paper:012345678901:00123456')"), false);
  assert.equal(app.run("state.invoiceKeys.has('paper:012345678902:00123456')"), true);

  app.context.deletePage(app.run('state.units[0].id'));
  await importPages(app, 'reimport', paper(code, number, '识别文字有变化'));
  app.context.undoPageDelete();
  assert.match(app.context.lastToast, /已有相同发票/);
  assert.equal(app.run('state.records').includes(first), false);
  assert.equal(app.run('totalAmount(countedRecords())'), 30);
});

test('a multipage paper invoice keeps all its pages and one amount', async t => {
  const app = loadApp(); t.after(app.cleanup);
  const text = paper('1234567890', '12345678');
  await importPages(app, 'pages', text + '\n共2页第1页', text + '\n共2页第2页');
  assert.equal(app.run('state.records.length'), 1);
  assert.equal(app.run('totalAmount(countedRecords())'), 10);
  assert.equal(app.run('buildExportIndex().entries[0].pdfPages'), '第 1–2 页');
});

test('repeated pairing keeps each flight page once, even for an unfamiliar airline prefix', async t => {
  const app = loadApp(); t.after(app.cleanup);
  await importPages(app, 'trip', '行程校验单\n航班号：9H1234\n机票总金额 ¥10.00\n2026年01月01日');
  await importPages(app, 'invoice', paper('1234567890', '12345678', '航班号：9H1234'));
  const ids = Array.from(app.run('state.units'), unit => unit.id).sort();
  assert.equal(ids.length, 2);
  for (let round = 0; round < 3; round++) {
    app.context.autoArrangeFiles(true);
    assert.deepEqual(Array.from(app.context.buildPdfExportPlan().units, unit => unit.id).sort(), ids);
    assert.equal(app.run('state.units.map(u=>u.fileId).join()'), 'invoice,trip');
    assert.equal(app.run('buildExportIndex().entries.map(e=>e.pdfPages).join()'), '第 1 页,第 2 页');
  }
  // A draft saved by an earlier version can already contain the duplicate.
  app.run('state.units.unshift({...state.units[0]})');
  app.context.autoArrangeFiles(true);
  assert.deepEqual(Array.from(app.context.buildPdfExportPlan().units, unit => unit.id).sort(), ids);
});
