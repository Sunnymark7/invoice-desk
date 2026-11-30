import assert from 'node:assert/strict';
import test from 'node:test';
import { loadApp, importSynthetic } from './app-harness.mjs';

async function sample(t) {
  const app = loadApp();
  t.after(app.cleanup);
  await importSynthetic(app,'sample', '12345678901234567890','15.50');
  app.context.window.PDFLib = {};
  app.context.createMergedPdf = async plan => {
    assert.equal(plan.units.length,1);
    return new Uint8Array(Buffer.from('%PDF-test'));
  };
  return app;
}

test('both formats default on, neither disables confirmation, and one exports directly',async t=>{
  const app=await sample(t);
  app.context.openBatchExport();
  assert.equal(app.node('batchPdf').checked,true);
  assert.equal(app.node('batchExcel').checked,true);
  app.node('batchPdf').checked=false;
  app.node('batchExcel').checked=false;
  app.context.updateBatchExport();
  assert.equal(app.node('batchExportContinue').disabled,true);
  app.node('batchExcel').checked=true;
  app.context.updateBatchExport();
  assert.equal(app.node('batchExportContinue').disabled,false);
  app.node('batchExportContinue').handlers.click();
  assert.equal(app.run('buyerCheckState.formats.pdf'),false);
  assert.equal(app.node('buyerCheckDialog').open,true);
  await app.context.exportBatch({excel:true},null);
  assert.match(app.context.download.name,/\.xlsx$/);
  await app.context.exportBatch({pdf:true},null);
  assert.match(app.context.download.name,/1张-15\.50元-合并发票\.pdf$/);
});

test('browser ZIP stores two files with intact UTF-8 names and payloads',async t=>{
  const app=await sample(t);
  await app.context.exportBatch({pdf:true,excel:true},null);
  assert.match(app.context.download.name,/报销资料\.zip$/);
  const bytes=Buffer.from(await app.context.download.blob.arrayBuffer());
  const entries=new Map();
  let offset=0;
  while(bytes.readUInt32LE(offset)===0x04034b50){
    assert.equal(bytes.readUInt16LE(offset+6),0x0800);
    const size=bytes.readUInt32LE(offset+18), length=bytes.readUInt16LE(offset+26);
    const name=bytes.toString('utf8',offset+30,offset+30+length);
    offset+=30+length;
    entries.set(name,bytes.subarray(offset,offset+size));
    offset+=size;
  }
  assert.equal(entries.size,2);
  assert.equal([...entries].find(([name])=>name.endsWith('.pdf'))[1].toString(),'%PDF-test');
  assert.match([...entries].find(([name])=>name.endsWith('.xlsx'))[1].toString('utf8'),/明细表/);
});

test('desktop saves both files separately and reports a cancelled save',async t=>{
  const app=await sample(t);
  app.context.window.invoiceDesktop={};
  const names=[];
  app.context.downloadBlob=async (_,name)=>{names.push(name);return !name.endsWith('.pdf');};
  await app.context.exportBatch({pdf:true,excel:true},null);
  assert.deepEqual(names.map(name=>name.split('.').at(-1)),['pdf','xlsx']);
  assert.match(app.context.lastToast,/已导出 Excel · 未保存 PDF/);
  assert.equal(app.run('isLocked()'),false);
});
