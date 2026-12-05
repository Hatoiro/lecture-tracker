// 留学生向け拡張の保存先。既存のデータベース(lecture-tracker)の形は変えず、別のデータベースにする
//  glossary  自分の用語集(手で直した訳)     キー:ja(この資料だけの訳は ja@deckId)
//  deckTerms 資料ごとの自動訳                キー:deckId
//  bilingual 対訳ノート(既存ノートに紐づく) キー:noteId(既存ノートの id と同じ)
export const DB_NAME = "lecture-tracker-intl";
const STORES = ["glossary", "deckTerms", "bilingual"];
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("glossary", { keyPath: "key" });
        r.result.createObjectStore("deckTerms", { keyPath: "deckId" });
        r.result.createObjectStore("bilingual", { keyPath: "noteId" });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
async function tx(store, mode, fn) {
  if (!STORES.includes(store)) throw new Error(`知らない入れ物です:${store}`);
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

export async function deleteAll() {
  if (dbp) { try { (await dbp).close(); } catch (e) { /* すでに閉じている */ } dbp = null; }
  await new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

// 設定(このブラウザに覚える)。名前を lt- で始めると、既存の「すべて削除」で一緒に消える
export const prefs = {
  get(k, d = null) { try { const v = localStorage.getItem("lt-intl-" + k); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { v == null ? localStorage.removeItem("lt-intl-" + k) : localStorage.setItem("lt-intl-" + k, String(v)); } catch (e) { /* 保存できなくても動く */ } },
};
