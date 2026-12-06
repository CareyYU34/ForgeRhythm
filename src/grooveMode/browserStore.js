/**
 * grooveMode/browserStore.js
 *
 * 職責：App 開在 GitHub Pages（careyyu34.github.io/ForgeRhythm/）時，打擊紀錄沒有伺服器可送，
 * 就存在玩家這台電腦的瀏覽器（IndexedDB），跟 cookie 一樣只留在本機。
 * 設定面板「匯出打擊紀錄」下載成 data.jsonl，報表頁用「載入檔案」讀。
 *
 * 一筆 = 一行事件（跟報表伺服器、學校 data.jsonl 同格式），存的時候補上 time（伺服器也是這樣做）。
 * ⚠ 報表頁在別的網址：讀不到這裡的資料（瀏覽器儲存空間依網站分開），只能匯出檔案。
 */

const DB_NAME = "forgeRhythmReport";
const STORE = "lines";

let dbPromise = null;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

/** 等交易寫完 */
const done = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });

/**
 * 存幾行事件（已序列化的 JSON），每行補上 time。
 * ⚠ 關頁時也呼叫：交易在 pagehide 當下就開好，瀏覽器通常會寫完（沒有 sendBeacon 那種保證）。
 */
export async function appendLines(lines) {
  if (!lines.length) return;
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  const time = new Date().toISOString();
  for (const line of lines) store.add(JSON.stringify({ ...JSON.parse(line), time }));
  return done(tx);
}

/** 全部事件，一行一個（data.jsonl 格式） */
export async function readJsonl() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const req = tx.objectStore(STORE).getAll();
  await done(tx);
  return req.result.map((line) => line + "\n").join("");
}

/** 存了幾行 */
export async function countLines() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const req = tx.objectStore(STORE).count();
  await done(tx);
  return req.result;
}

/** 全部清掉 */
export async function clearLines() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).clear();
  return done(tx);
}
