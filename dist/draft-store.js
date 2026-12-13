import {projectStats,projectDetails,addToProject} from './project-data.js?v=20261213-v0412';
const draftKey = id => id ? 'project:'+id : 'current';
const emptyCatalog = () => ({active:'', items:[], inbox:projectStats()});
const STORE = 'drafts';
export function createDraftStore(indexedDB = globalThis.indexedDB, name = 'invoice-desk-local') {
  let database, revision = null, catalog=emptyCatalog();
  function openDatabase() {
    if (!database) database = new Promise((resolve, reject) => {
      if (!indexedDB) return reject(new Error('此浏览器不支持本地草稿'));
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('本地草稿被其他页面占用'));
    }).catch(error => { database = null; throw error; });
    return database;
  }
  async function loadDraft() {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readonly'), store = transaction.objectStore(STORE);
      const index=store.get('projects'), version=store.get('revision');
      let current;
      index.onsuccess=()=>{ current=store.get(draftKey(index.result?.active)); };
      transaction.oncomplete=()=>{
        revision=version.result ?? 0;
        catalog=index.result || {...emptyCatalog(),inbox:projectStats(current.result)};
        resolve(current.result);
      };
      transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('读取草稿失败'));
    });
  }
  // One revision covers both the catalog and the invoice snapshots, including legacy drafts.
  async function write(change, readId) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      let failure, next, result;
      const updated=structuredClone(catalog);
      const transaction = db.transaction(STORE,'readwrite'), store=transaction.objectStore(STORE);
      const current=store.get('revision');
      function apply(target) {
        try {
          result=change(updated,store,target);
          store.put(updated,'projects');
          store.put(next,'revision');
        } catch(error) { failure=error;transaction.abort(); }
      }
      current.onsuccess=()=>{
        const actual=current.result ?? 0;
        if(revision===null || revision!==actual) {
          failure=Object.assign(Error('其他窗口已更新草稿，请先导出本页修改，再刷新页面'),{code:'DRAFT_CONFLICT'});
          transaction.abort();return;
        }
        next=actual+1;
        if(readId===undefined)return apply();
        const read=store.get(draftKey(readId));
        read.onsuccess=()=>apply(read.result);
      };
      transaction.oncomplete=()=>{revision=next;catalog=updated;resolve(result);};
      transaction.onerror=transaction.onabort=()=>reject(failure || transaction.error || Error('草稿保存失败'));
    });
  }
  function save(draft) {
    return write((index,store)=>{
      const key=draftKey(index.active);
      if (draft) store.put(draft,key);
      else store.delete(key);
      const stats=projectStats(draft);
      if (!index.active) index.inbox=stats;
      else {
        const item=index.items.find(p=>p.id===index.active);
        if(!item || item.archived)throw Error('当前项目不可编辑');
        Object.assign(item,{stats,updated:Date.now()});
      }
    });
  }
  function changeProject({type,id,values,source,selection}) {
    const closeCurrent=type==='archive' && id===catalog.active;
    const readId=closeCurrent ? '' : ['open','add'].includes(type) ? id : undefined;
    return write((index,store,target)=>{
      let project=index.items.find(p=>p.id===id), copied;
      if(type==='create') {
        project={...projectDetails(index.items,values),id:crypto.randomUUID(),archived:false,stats:projectStats()};
        index.items.unshift(project);
      } else if(type!=='open' || id!=='') {
        if(!project)throw Error('找不到项目');
        if(project.archived!==['restore','remove'].includes(type))throw Error('项目状态已变更');
      }
      if (type==='edit') Object.assign(project,projectDetails(index.items,values,id));
      else if(type==='archive' || type==='restore')Object.assign(project,{archived:type==='archive',updated:Date.now()});
      else if(type==='remove') {
        index.items=index.items.filter(p=>p.id!==id);
        store.delete(draftKey(id));
      } else if(type==='add' || type==='create') {
        if(type==='add' && id===index.active)throw Error('请选择其他项目');
        if(type==='add' || selection?.length) {
          copied=addToProject(target,source,selection);
          target=copied.draft;
          store.put(target,draftKey(project.id));
          Object.assign(project,{stats:projectStats(target),updated:Date.now()});
        }
      } else if(type!=='open')throw Error('不支持此操作');
      if(closeCurrent || ['create','open','add'].includes(type)) {
        index.active=closeCurrent ? '' : project?.id || '';
        if(target && (target.version!==1 || !Array.isArray(target.files)))throw Error('项目草稿不可用');
        return {switched:true,draft:target,added:copied?.added,skipped:copied?.skipped};
      }
      return {switched:false};
    },readId);
  }
  return {loadDraft,saveDraft:save,deleteDraft:()=>save(null),changeProject,getProjects:()=>structuredClone(catalog)};
}
const local = createDraftStore();
export const loadDraft = () => local.loadDraft();
export const saveDraft = draft => local.saveDraft(draft);
export const deleteDraft = () => local.deleteDraft();
export const getProjects = () => local.getProjects();
export const changeProject = action => local.changeProject(action);
