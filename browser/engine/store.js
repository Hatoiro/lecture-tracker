// このブラウザの中だけに保存する(IndexedDB):追加した資料(PDF)と、授業のノート
const DB = "lecture-tracker";
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("pdfs", { keyPath: "id" });
        r.result.createObjectStore("notes", { keyPath: "id" });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
  });
}
export const put = (store, v) => tx(store, "readwrite", (s) => s.put(v));
export const get = (store, id) => tx(store, "readonly", (s) => s.get(id));
export const del = (store, id) => tx(store, "readwrite", (s) => s.delete(id));
export const all = (store) => tx(store, "readonly", (s) => s.getAll());
