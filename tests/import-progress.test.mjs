import assert from 'node:assert/strict';
import test from 'node:test';
import { loadApp } from './app-harness.mjs';

test('the first file is listed and previewable while the second is still being recognized',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const app=loadApp();t.after(app.cleanup);
  let resume,started;
  const secondStarted=new Promise(resolve=>{started=resolve;});
  const next=new Promise(resolve=>{resume=resolve;});
  app.context.processFile=async (item,index,total)=>{
    assert.equal(total,2);
    if(index===1){started();await next;}
    const number=String(index+1).repeat(20);
    const text='电子发票 发票号码：'+number+'\n开票日期：2026年01月01日\n名称：测试单位 名称：测试商户\n（小写）¥10.00';
    await app.context.processPdfBytes(item,new Uint8Array([1]),index,total,[text]);
  };
  const files=['first.pdf','second.pdf'].map(name=>({name,type:'application/pdf'}));
  const importing=app.context.addFiles(files);
  try{
    await secondStarted;
    assert.equal(app.node('recognitionMeter').value,1);
    assert.equal(app.node('recognitionMeter').max,2);
    assert.match(app.node('recognitionStage').textContent,/second\.pdf/);
    assert.match(app.node('recognitionSummary').textContent,/已识别 1 条/);
    assert.match(app.node('invoiceBody').innerHTML,/data-unit-preview=.*first\.pdf/);
    assert.equal(app.node('recognitionLatest').hidden,false);
    assert.equal(app.node('mergeButton').disabled,true);
    t.mock.timers.tick(16000);
    assert.equal(app.node('recognitionActivity').hidden,false);
  }finally{resume();await importing;}
  assert.equal(app.node('recognitionMeter').value,2);
  assert.equal(app.node('recognitionActivity').hidden,false);
  assert.equal(app.node('mergeButton').disabled,false);
  assert.equal(app.run('state.records.map(r=>r.source).join()'),'first.pdf,second.pdf');
  t.mock.timers.tick(7999);
  assert.equal(app.node('recognitionActivity').hidden,false);
  assert.equal(app.node('financeImportActivity').hidden,false);
  t.mock.timers.tick(1);
  assert.equal(app.node('recognitionActivity').hidden,true);
  assert.equal(app.node('financeImportActivity').hidden,true);
});

test('each deletion gets 8 seconds and hiding its notice preserves undo history', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const app = loadApp(); t.after(app.cleanup);
  app.context.processFile = (item, index, total) => app.context.processPdfBytes(item, new Uint8Array([1]), index, total,
    ['电子发票 发票号码：' + String(index + 1).repeat(20) + '\n开票日期：2026年01月01日\n名称：测试单位 名称：测试商户\n（小写）¥10.00']);
  await app.context.addFiles(['a.pdf','b.pdf'].map(name => ({name,type:'application/pdf'})));
  app.run('deletePage(state.units[0].id)');
  assert.equal(app.node('pageDeleteNotice').hidden,false);
  t.mock.timers.tick(1000);
  app.run('deletePage(state.units[0].id)');
  assert.equal(app.node('undoEmptyDeleteToast').hidden,false);
  t.mock.timers.tick(7000);
  assert.equal(app.node('recognitionActivity').hidden,true);
  t.mock.timers.tick(999);
  assert.equal(app.node('undoEmptyDeleteToast').hidden,false);
  t.mock.timers.tick(1);
  assert.equal(app.node('undoEmptyDeleteToast').hidden,true);
  app.run('undoPageDelete(); undoPageDelete()');
  assert.equal(app.run('state.units.length'),2);
  assert.equal(app.node('pageDeleteNotice').hidden,true);
});
