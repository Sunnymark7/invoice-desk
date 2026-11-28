const STORE = 'drafts';
export function createDraftStore(indexedDB = globalThis.indexedDB, name = 'invoice-desk-local') {
  let database, revision = null;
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
      const current = store.get('current'), version = store.get('revision');
      transaction.oncomplete = () => { revision = version.result ?? 0; resolve(current.result); };
      transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('读取草稿失败'));
    });
  }
  async function write(draft, remove) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      let failure, next;
      const transaction = db.transaction(STORE, 'readwrite'), store = transaction.objectStore(STORE);
      const current = store.get('revision');
      current.onsuccess = () => {
        const actual = current.result ?? 0;
        if (revision === null || actual !== revision) {
          failure = new Error('其他窗口已更新草稿，请先导出本页修改，再刷新页面');
          failure.code = 'DRAFT_CONFLICT'; transaction.abort(); return;
        }
        next = actual + 1;
        if (remove) store.delete('current'); else store.put(draft, 'current');
        store.put(next, 'revision');
      };
      transaction.oncomplete = () => { revision = next; resolve(); };
      transaction.onerror = transaction.onabort = () => reject(failure || transaction.error || new Error('草稿保存失败'));
    });
  }
  return {loadDraft, saveDraft: draft => write(draft, false), deleteDraft: () => write(null, true)};
}
const local = createDraftStore();
export const loadDraft = () => local.loadDraft();
export const saveDraft = draft => local.saveDraft(draft);
export const deleteDraft = () => local.deleteDraft();
