import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createDraftStore} from '../dist/draft-store.js';
import {projectStats,addToProject,exportPrefix} from '../dist/project-data.js';

function example() {
  return {version:1,files:[{id:'f',file:new Blob(['pdf']),contentHash:'same'}],
    records:[
      {fileId:'f',id:'one',number:'12345678901234567890',included:true,amount:12.34,status:'ready',pages:[1,2]},
      {fileId:'f',id:'two',included:true,amount:5.67,status:'review',pages:[3]},
      {fileId:'f',id:'three',included:false,amount:800,status:'attachment',pages:[4]}
    ],
    units:['one','one','two','three'].map((recordId,i)=>({id:String(i),recordId,fileId:'f',page:i+1,importOrder:i})),
    deletedPages:[{unit:{id:'old'}}]};
}
const values={name:'出差',note:'11 月',status:'整理中'};

test('a previous temporary draft survives switching, reload, archive, restore, clear and removal',async()=>{
  const db=new IDBFactory(), s=createDraftStore(db);
  await s.loadDraft();
  const source=example();
  await s.saveDraft(source);
  const {draft}=await s.changeProject({type:'create',values,source,selection:['one','three']});
  const id=s.getProjects().active;
  assert.equal(draft.records.length,2);
  assert.deepEqual(draft.units.map(x=>x.page),[1,2,4]);
  assert.deepEqual(draft.deletedPages,[]);
  assert.equal(await draft.files[0].file.text(),'pdf');
  assert.deepEqual(s.getProjects().items[0].stats,{count:2,invoices:1,attachments:1,pending:0,cents:1234});
  draft.records[0].amount=42;
  await s.saveDraft(draft);
  const second=createDraftStore(db);
  assert.equal((await second.loadDraft()).records[0].amount,42);
  assert.equal(second.getProjects().active,id);
  await second.changeProject({type:'edit',id,values:{...values,status:'已报销'}});
  await assert.rejects(s.changeProject({type:'archive',id}),{code:'DRAFT_CONFLICT'});
  const original=await second.changeProject({type:'archive',id});
  assert.equal(second.getProjects().active,'');
  assert.equal(original.draft.records[0].amount,12.34);
  assert.equal(original.draft.deletedPages.length,1);
  await assert.rejects(second.changeProject({type:'open',id}));
  await second.changeProject({type:'restore',id});
  assert.equal((await second.changeProject({type:'open',id})).draft.records.length,2);
  await assert.rejects(second.changeProject({type:'remove',id}));
  await second.deleteDraft();
  assert.equal(second.getProjects().items[0].stats.count,0);
  await second.changeProject({type:'archive',id});
  await second.changeProject({type:'remove',id});
  assert.equal(second.getProjects().items.length,0);
  assert.deepEqual(projectStats(await second.loadDraft()),{count:3,invoices:2,attachments:1,pending:1,cents:1801});
});

test('adding a selection includes all pages of each record in export order and skips duplicates',()=>{
  const source=example();
  const {draft}=addToProject(null,source,['one']);
  const {draft:merged,added,skipped}=addToProject(draft,source,['three','two','one']);
  assert.equal(added,2);
  assert.equal(skipped,1);
  assert.equal(new Set(merged.units.map(u=>u.id)).size,4);
  assert.deepEqual(merged.units.map(u=>u.page),[1,2,3,4]);
  assert.deepEqual(merged.records.map(x=>x.projectSourceId),['one','two','three']);
  assert.equal(merged.records.filter(r=>merged.units.some(u=>u.fileId===r.fileId && u.recordId===r.id)).length,3);
  assert.equal(projectStats(merged).cents,1801);
  const duplicate=example();
  duplicate.files[0].contentHash='different';
  duplicate.records[0].id='new';
  duplicate.units[0].recordId='new';
  assert.throws(()=>addToProject(merged,duplicate,['new']),/已在/);
  assert.throws(()=>addToProject(merged,{...source,units:[]},['one']),/缺少原件/);
  assert.equal(exportPrefix('差旅/11月'),'差旅_11月-');
});

test('a failed change cannot replace the active draft or the catalog',async()=>{
  const s=createDraftStore(new IDBFactory());
  await s.loadDraft();
  await s.changeProject({type:'create',values});
  const id=s.getProjects().active;
  await assert.rejects(s.changeProject({type:'create',values}),/已使用/);
  await assert.rejects(s.changeProject({type:'edit',values:{...values,name:'   '},id}));
  await assert.rejects(s.changeProject({type:'open',id:'missing'}));
  assert.equal(s.getProjects().active,id);
  assert.equal(s.getProjects().items.length,1);
  await s.saveDraft(example());
  assert.equal((await s.loadDraft()).records.length,3);
});
