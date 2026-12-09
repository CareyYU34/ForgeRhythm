/**
 * grooveMode/fieldMode.js
 *
 * 職責：場域模式 —— 只有在特定場合（現場人員輸入密碼後）才收打擊紀錄與截圖。
 *
 *   平常：完全不記錄（hitReporter 不送、不存，也不拍）。
 *   設定 → 場域模式 → 輸入密碼 → 通過：這台電腦的瀏覽器記下到期時間，
 *     接下來 FIELD_MODE_TUNING.DURATION_MS（2 小時）內打的 log 都會上傳（含截圖）。
 *     關頁、重新整理都還算數（到期時間存在 localStorage）。
 *   到期：正在打的那一筆照常收尾送完，之後的 log 不再記錄。
 *
 * ═══ 密碼 ═══
 *
 * repo 是公開的，程式裡只放 PBKDF2-SHA256 的雜湊值與鹽（SALT、HASH），不放明碼。
 * 產生方式：在終端機執行 `node tools/field-mode-hash.mjs`，輸入密碼後把印出的兩行貼進來。
 * HASH 是空字串時場域模式無法啟用（設定面板顯示「尚未設定密碼」）。
 *
 * ⚠ 這只是前端檢查：擋得住「一般使用者不小心被收資料」，擋不住會改程式的人
 *   （他可以直接繞過、或對 /forge-api/data 直接送資料）。真正的權限控管要在學校後端驗證。
 *   密碼請用長一點的句子：雜湊公開在 repo，短密碼可以被離線暴力猜出來。
 */

export const FIELD_MODE_TUNING = {
  /** 通過密碼後維持多久（ms） */
  DURATION_MS: 2 * 60 * 60 * 1000,
  /** PBKDF2 迭代次數（越大越難暴力猜，但輸入密碼時也越慢；20 萬次約 0.1～0.3 秒） */
  ITERATIONS: 200000,
  /** PBKDF2 的鹽（hex），由 tools/field-mode-hash.mjs 產生 */
  SALT: "cf580a9f3d7cf484e0574f859d42156d",
  /** PBKDF2-SHA256 結果（hex，32 bytes），由 tools/field-mode-hash.mjs 產生；空字串 = 尚未設定 */
  HASH: "c85c841aaa41d8bde0ae490f47ac82ebfa55c1e31b05ae123a08bd47cde00c5c",
  /** localStorage 的鍵：存到期時間（epoch ms） */
  STORAGE_KEY: "forgeRhythm.fieldModeUntil",
};

const hexToBytes = (hex) => new Uint8Array(hex.match(/../g)?.map((h) => parseInt(h, 16)) ?? []);
const bytesToHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function pbkdf2Hex(password, saltHex, iterations) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("這個網址不支援加密功能（需要 https 或 localhost）");
  const key = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: hexToBytes(saltHex), iterations }, key, 256);
  return bytesToHex(bits);
}

/** 讀／寫到期時間；localStorage 不能用（無痕、封鎖）時退回只記在這個頁面 */
let memoryUntil = 0;
function readUntil() {
  try {
    const v = Number(localStorage.getItem(FIELD_MODE_TUNING.STORAGE_KEY));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return memoryUntil;
  }
}
function writeUntil(until) {
  memoryUntil = until;
  try {
    if (until > 0) localStorage.setItem(FIELD_MODE_TUNING.STORAGE_KEY, String(until));
    else localStorage.removeItem(FIELD_MODE_TUNING.STORAGE_KEY);
  } catch {
    // localStorage 不能用：只在這個頁面有效
  }
}

const listeners = new Set();
let wasActive = null;
function notify() {
  const active = fieldMode.isActive();
  wasActive = active;
  for (const fn of listeners) fn(active, fieldMode.remainingMs());
}

// 到期自動通知（每秒檢查一次；也順便更新倒數顯示）
setInterval(() => {
  const active = fieldMode.isActive();
  if (active || active !== wasActive) notify();
}, 1000);

// 其他分頁啟用／結束時同步
globalThis.addEventListener?.("storage", (e) => {
  if (e.key === FIELD_MODE_TUNING.STORAGE_KEY) notify();
});

export const fieldMode = {
  /** 密碼雜湊有沒有設定（沒設定就無法啟用） */
  isConfigured: () => !!FIELD_MODE_TUNING.HASH && !!FIELD_MODE_TUNING.SALT,

  /** 現在是不是場域模式 */
  isActive: () => readUntil() > Date.now(),

  /** 剩多久（ms），不是場域模式時 0 */
  remainingMs: () => Math.max(0, readUntil() - Date.now()),

  /**
   * 輸入密碼：通過就啟用 DURATION_MS（已啟用時重新從現在起算）。
   * @returns {Promise<boolean>} 密碼是否正確
   */
  async unlock(password) {
    if (!this.isConfigured() || !password) return false;
    const hash = await pbkdf2Hex(password, FIELD_MODE_TUNING.SALT, FIELD_MODE_TUNING.ITERATIONS);
    if (hash !== FIELD_MODE_TUNING.HASH) return false;
    writeUntil(Date.now() + FIELD_MODE_TUNING.DURATION_MS);
    notify();
    return true;
  },

  /** 手動提早結束 */
  end() {
    writeUntil(0);
    notify();
  },

  /**
   * 狀態變化時呼叫（啟用、結束、到期，以及啟用中每秒一次以更新倒數）。
   * @param {(active: boolean, remainingMs: number) => void} fn
   * @returns {() => void} 取消訂閱
   */
  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/** 剩餘時間的顯示文字：1:59:30 */
export function formatRemaining(ms) {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
