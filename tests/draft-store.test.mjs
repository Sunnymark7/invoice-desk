import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createDraftStore} from '../dist/draft-store.js';

test('concurrent tabs cannot overwrite or clear a newer batch',async()=>{
  const db=new IDBFactory(),a=createDraftStore(db),b=createDraftStore(db);
  await a.loadDraft();await b.loadDraft();
  const results=await Promise.allSettled([a.saveDraft({records:['A']}),b.saveDraft({records:['B']})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const loser=results[0].status==='rejected'?a:b;
  await assert.rejects(loser.deleteDraft(),{code:'DRAFT_CONFLICT'});
  const observer=createDraftStore(db);assert.deepEqual((await observer.loadDraft()).records,results[0].status==='fulfilled'?['A']:['B']);
});
test('refresh establishes a new baseline; deletions retain a conflict tombstone',async()=>{
  const db=new IDBFactory(),a=createDraftStore(db),b=createDraftStore(db);
  await a.loadDraft();await b.loadDraft();await a.saveDraft({amount:113});
  assert.deepEqual(await b.loadDraft(),{amount:113});await b.deleteDraft();
  await assert.rejects(a.saveDraft({amount:999}),{code:'DRAFT_CONFLICT'});
  assert.equal(await a.loadDraft(),undefined);await a.saveDraft({amount:20});assert.deepEqual(await b.loadDraft(),{amount:20});
});
test('legacy drafts without revisions migrate without losing invoice content',async()=>{
 const db=new IDBFactory();
 const opened=await new Promise((resolve,reject)=>{const r=db.open('invoice-desk-local',1);r.onupgradeneeded=()=>r.result.createObjectStore('drafts');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 await new Promise((resolve,reject)=>{const tx=opened.transaction('drafts','readwrite');tx.objectStore('drafts').put({version:1,records:[{amount:113}],units:[{page:1}]},'current');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
 const app=createDraftStore(db),draft=await app.loadDraft();await app.saveDraft(draft);
 assert.deepEqual(await app.loadDraft(),draft);
});
