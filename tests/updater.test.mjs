import test from 'node:test';
import assert from 'node:assert/strict';
import { automaticCheckDue } from '../dist/updater.js';
import {loadApp,importSynthetic} from './app-harness.mjs';

test('automatic checks respect cooldown and recover from invalid clock values',()=>{
  const now=100000000;
  assert.equal(automaticCheckDue(now+60000,now),false);
  for(const next of [0,now-1,NaN,Infinity,now+86400001]) assert.equal(automaticCheckDue(next,now),true);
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
