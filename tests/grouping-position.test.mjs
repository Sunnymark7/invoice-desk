import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importSynthetic,loadApp} from './app-harness.mjs';

async function setup(t) {
  const app=loadApp();
  t.after(()=>app.cleanup());
  for (let i=1;i<=5;i++) await importSynthetic(app, 'f'+i, String(i).padStart(20,'0'), i*10+'.00');
  return app;
}

test('manual position uses global final index and rejects fractions or phantom positions',async t=>{
  const {context,run,node}=await setup(t);
  node('reviewSearch').value='f1';
  run('openMoveDialog(state.records[0].id)');
  for(const value of ['','-1','0','1','4.7','12','1e0']){
    node('movePosition').value=value;
    assert.equal(context.previewMove(),null);
    assert(node('moveSubmit').disabled);
  }
  node('movePosition').value='５';
  assert.equal(context.previewMove(),5);
  node('moveForm').handlers.submit({preventDefault(){}});
  assert.equal(run("state.records.map(r=>r.fileId).join()"),'f2,f3,f4,f5,f1');
  assert.equal(run("state.units.map(u=>u.fileId).join()"),'f2,f3,f4,f5,f1');
  assert.equal(run("totalAmount(countedRecords())"),150);
});

test('bound invoice, extra page and attachment stay contiguous through sort, restore, drop and unbind',async t=>{
  const {run}=await setup(t);
  run("state.units.push({...state.units[1],id:'extra',page:2,importOrder:9999999}); state.records[3].included=false; state.records[3].category='附件'; selectedRecords.add(state.records[3].id);selectedRecords.add(state.records[1].id);bindSelection()");
  const check=()=>{
    assert.match(run("state.records.map(r=>r.fileId).join()"),/f2,f4/);
    assert.match(run("state.units.map(u=>u.fileId+u.page).join()"),/f21,f22,f41/);
    assert.equal(run('new Set(state.units.map(u=>u.id)).size'),6);
    assert.equal(run('totalAmount(countedRecords())'),110);
  };
  check();
  assert.equal(run('moveRecordToPosition(state.records[0].id,2)'),false);
  assert.equal(run('moveRecordToPosition(state.records[2].id,4)'),true);
  assert.equal(run("state.records.map(r=>r.fileId).join()"),'f1,f3,f5,f2,f4');
  check();
  for(const mode of ['amount','company','date','type']) {
    run("sortInvoiceGroups('"+mode+"',true,true)");
    check();
  }
  run('state.units.sort((a,b)=>a.importOrder-b.importOrder);syncRecordsToUnits()');
  check();
  assert(run("moveSelectedRecordsAtGap(state.records.find(r=>r.fileId==='f4').id,state.records[0].id,false)"));
  check();
  run('selectGroup(state.records[0].id);unbindSelection()');
  assert.equal(run('groupIndex().size'),0);
  assert(run('moveRecordToPosition(state.records[0].id,5)'));
});

test('PDF static resource cache shares in-flight requests, isolates buffers and allows recovery',async t=>{
  const app=loadApp();
  t.after(()=>app.cleanup());
  let calls=0;
  app.context.fetch=async()=>({ok:++calls>1,arrayBuffer:async()=>new Uint8Array([1,2]).buffer});
  const assets=app.run("new LocalPdfAssets({cMapUrl:'https://example.invalid/cmaps/'})");
  const entry={kind:'cMapUrl',filename:'UniGB-UCS2-H.bcmap'};
  await assert.rejects(assets.fetch(entry));
  const [a,b]=await Promise.all([assets.fetch(entry),assets.fetch(entry)]);
  a[0]=0;
  assert.equal(b[0],1);
  assert.equal(calls,2);
  await assert.rejects(assets.fetch({...entry,filename:'../outside'}));
  assert.equal(calls,2);
});