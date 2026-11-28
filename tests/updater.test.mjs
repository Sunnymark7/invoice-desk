import test from 'node:test';
import assert from 'node:assert/strict';
import { mountUpdater } from '../dist/updater.js';
import {loadApp,importSynthetic} from './app-harness.mjs';

function updateDom(){
  const nodes=new Map();
  const doc={otherOpen:false,handlers:{},addEventListener(name,fn){this.handlers[name]=fn;},querySelector(){return this.otherOpen?{}:null;},getElementById(id){
    if(!nodes.has(id))nodes.set(id,{dataset:{},open:false,handlers:{},addEventListener(name,fn){this.handlers[name]=fn;},setAttribute(){},showModal(){this.open=true;},close(){this.open=false;doc.handlers.close?.();}});
    return nodes.get(id);
  }};return doc;
}
test('each launch checks once and no-update UI shows only the version without a popup',async()=>{
  let checks=0;const api={version:async()=> '0.3.2',checkUpdate:async()=>{checks++;return null;}};
  for(let run=0;run<2;run++){const doc=updateDom();await mountUpdater(doc,api);assert.equal(doc.getElementById('updateButton').textContent,'v0.3.2');assert.equal(doc.getElementById('updateDialog').open,false);}
  assert.equal(checks,2);
});
test('new version announces once after a review dialog closes',async()=>{
  const doc=updateDom();doc.otherOpen=true;
  await mountUpdater(doc,{version:async()=> '0.3.2',checkUpdate:async()=>({version:'0.3.3',notes:'Example'})});
  assert.equal(doc.getElementById('updateDialog').open,false);
  doc.otherOpen=false;doc.handlers.close();assert.equal(doc.getElementById('updateDialog').open,true);
  doc.getElementById('updateLater').handlers.click();assert.equal(doc.getElementById('updateDialog').open,false);
});
test('offline startup stays quiet and retains the version label',async()=>{
 const doc=updateDom();await mountUpdater(doc,{version:async()=> '0.3.2',checkUpdate:async()=>{throw 'Offline';}});
 assert.equal(doc.getElementById('updateButton').textContent,'v0.3.2');assert.equal(doc.getElementById('updateDialog').open,false);assert.equal(doc.getElementById('updateStatus').textContent,'Offline');
});
test('install preparation rejects pending edits, locks mutations and persists the complete batch',async t=>{
  const app=loadApp();t.after(app.cleanup);await importSynthetic(app,'a','11111111111111111111');
  app.run('financeDirty=true');await assert.rejects(app.context.prepareDesktopUpdate(),/保存/);
  app.run('financeDirty=false');let saved;
  app.context.saveDraft=async snapshot=>{assert.equal(app.run('isLocked()'),true);saved=snapshot;};
  const unlock=await app.context.prepareDesktopUpdate();
  assert.equal(saved.records.length,1);assert.equal(saved.units.length,1);assert.equal(saved.files.length,1);
  assert.equal(app.run('state.updating'),true);unlock();assert.equal(app.run('state.updating'),false);
});
test('storage failure cancels install preparation and unlocks the original batch',async t=>{
  const app=loadApp();t.after(app.cleanup);await importSynthetic(app,'a','11111111111111111111');
  app.context.saveDraft=async()=>{throw new Error('disk full');};
  await assert.rejects(app.context.prepareDesktopUpdate(),/草稿未能保存/);
  assert.equal(app.run('state.updating'),false);assert.equal(app.run('state.records.length'),1);
});
