/**
 * i18n.js — 介面語言（中文／英文）
 *
 * ═══ 做法 ═══
 *   中文原文就是 key：t("設定") 在中文版回傳原文，英文版查 EN 表。
 *   查不到的字串原樣回傳（API 的歌名、譜面的鼓名、瀏覽器的錯誤訊息都靠這點）。
 *
 * ═══ 即時切換 ═══
 *   DOM 文字一律用 setText／setAttr（或 HTML 直接寫 data-i18n*），它們把 key 記在元素上，
 *   切換語言時 applyI18n 掃一次整頁重填。直接寫 textContent = t(...) 的地方切換後不會更新。
 *   canvas 文字每幀呼叫 t()，不用另外處理。
 *
 * ⚠ 改了中文原文，EN 表的 key 要一起改，否則英文版會露出中文。
 * ⚠ perfLog／console 的診斷訊息不翻（log 是給開發者看的，固定中文），不要在那裡用 t()。
 * ⚠ 測試模式（testMode.js）是開發用畫面，刻意不翻。
 */

const STORAGE_KEY = "forgeRhythm.lang";

/** 中文原文 → 英文。值是函式時收 vars（單複數用）。 */
const EN = {
  // ── 頂列 ──
  "設定": "Settings",
  "歌曲": "Songs",
  "校準": "Calibrate",
  "校準中": "Calibrating",
  "選擇玩家": "Select Player",
  "點選玩家（取消）": "Click a player (Cancel)",
  "播放中無法選擇": "Unavailable during playback",
  "開啟鏡頭": "Turn Camera On",
  "關閉鏡頭": "Turn Camera Off",
  "場域模式・記錄中 {time}": "Venue Mode · Recording {time}",

  // ── YouTube／曲庫 ──
  "歌曲名稱": "Song title",
  "全部類別": "All categories",
  "請先輸入歌曲名稱或選擇類別": "Enter a title or choose a category",
  "YouTube 網址": "YouTube URL",
  "載入": "Load",
  "請選擇歌曲": "Select a song",
  "請選擇 API 歌曲": "Select a song from the library",
  "搜尋中...": "Searching…",
  "找不到符合條件的歌曲": "No matching songs",
  "API 讀取失敗": "Couldn't load the song library",
  "未命名歌曲": "Untitled",
  "YouTube 播放器仍在載入，請稍後再試。": "The YouTube player is still loading. Please try again shortly.",
  "請輸入有效的 YouTube 連結，例如 watch?v=... 或 youtu.be/...":
    "Please enter a valid YouTube link, e.g. watch?v=... or youtu.be/...",

  // ── 設定面板 ──
  "工具設定": "Settings",
  "點面板外關閉": "Click outside to close",
  "一般": "General",
  "音量": "Volume",
  "模型可見度閾值": "Visibility threshold",
  "膝蓋觸發": "Knee trigger",
  "關閉後抬膝不會發聲": "When off, knee lifts make no sound",
  "自由模式": "Free Play",
  "打法": "Play style",
  "節奏循環": "Groove Loop",
  "任何部位都推進節奏": "Any hit moves the groove forward",
  "位置對應": "Position Mapping",
  "打哪裡響哪個音": "Each spot plays its own sound",
  "畫面模塊（節奏循環時顯示）": "On-screen modules (Groove Loop only)",
  "鼓組": "Drum Kit",
  "挑戰軌道": "Challenge Track",
  "能量條": "Energy Bar",
  "音色（自由模式）": "Sounds (Free Play)",
  "左腿": "Left leg",
  "右腿": "Right leg",
  "大腿正面": "Front of thigh",
  "腳跟": "Heel",
  "除錯": "Debug",
  "顯示鏡頭畫面": "Show camera feed",
  "PF 值顯示": "Show PF values",
  "開始記錄 log": "Start log recording",
  "停止並匯出 log": "Stop and export log",
  "匯出全部 log": "Export all logs",
  "匯出打擊紀錄": "Export hit records",
  "清除打擊紀錄": "Clear hit records",
  "還沒有打擊紀錄": "No hit records yet",
  "清除這台電腦存的打擊紀錄（{n} 行，含截圖）？清除後無法復原，請先匯出。":
    "Clear the hit records stored on this computer ({n} lines, including snapshots)? This can't be undone, so export them first.",

  // ── 場域模式 ──
  "場域模式": "Venue Mode",
  "輸入密碼後 2 小時內，這台電腦的打擊紀錄與截圖會上傳；平常不記錄。":
    "For 2 hours after you enter the password, hit records and snapshots from this computer are uploaded. Otherwise nothing is recorded.",
  "密碼": "Password",
  "尚未設定密碼": "No password set",
  "啟用": "Enable",
  "結束": "End",
  "記錄中・剩 {time}": "Recording · {time} left",
  "請輸入密碼": "Enter the password",
  "驗證中…": "Verifying…",
  "密碼錯誤": "Incorrect password",
  "已結束，不再記錄": "Ended. No longer recording.",
  "這個網址不支援加密功能（需要 https 或 localhost）":
    "Encryption isn't available at this address (https or localhost required)",

  // ── 音色（audioEngine.js SOUND_LIBRARY 的 label）──
  "小鼓 Snare": "Snare",
  "大鼓 Kick": "Kick",
  "原聲大鼓 Acoustic Kick": "Acoustic Kick",
  "Hi-hat 開 Open": "Open Hi-hat",
  "踏鈸 Pedal Hi-hat": "Pedal Hi-hat",
  "邊擊 Cross Stick": "Cross Stick",
  "碎音鈸 Crash": "Crash",
  "碎音鈸 2 Crash 2": "Crash 2",
  "中國鈸 China": "China",
  "叮叮鈸 Ride": "Ride",
  "叮叮鈸鈴 Ride Bell": "Ride Bell",
  "水鈸 Splash": "Splash",
  "高音鼓 Tom 1": "Tom 1",
  "中高音鼓 Hi-Mid Tom": "Hi-Mid Tom",
  "中音鼓 Tom 2": "Tom 2",
  "低音鼓 Low Tom": "Low Tom",
  "小鼓 2 Snare 2": "Snare 2",
  "落地鼓 Floor Tom": "Floor Tom",
  "靜音": "Mute",

  // ── 鏡頭、節奏狀態、選人 ──
  "鏡頭啟動中…": "Starting camera…",
  "載入中，請稍候": "Loading, please wait",
  "一直沒有畫面的話，請確認瀏覽器允許使用鏡頭": "If no picture appears, check that your browser allows camera access",
  "鏡頭已關閉": "Camera is off",
  "按上方「開啟鏡頭」開始": 'Press "Turn Camera On" above to start',
  "節奏：等待打擊": "Tempo: Waiting for a hit",
  "節奏：量測中": "Tempo: Measuring",
  "節奏：平常": "Tempo: Normal",
  "節奏：加快": "Tempo: Faster",
  "節奏：放慢": "Tempo: Slower",
  "偵測不到人…（Esc 取消）": "No one detected… (Esc to cancel)",

  // ── 校準 ──
  "請將雙手自然放在大腿正面上": "Rest both hands on the front of your thighs",
  "請將雙手自然放在大腿側面上": "Rest both hands on the sides of your thighs",
  "打擊 右大腿正面": "Hit the front of your right thigh",
  "打擊 左大腿正面": "Hit the front of your left thigh",
  "打擊 右大腿外側": "Hit the outside of your right thigh",
  "打擊 左大腿外側": "Hit the outside of your left thigh",
  "校準完成": "Calibration complete",
  "系統已記住你的打擊習慣": "Your playing style has been saved",
  "取消校準": "Cancel calibration",
  "示範動作": "Demonstration",

  // ── 歌曲模式 ──
  "本機歌曲": "Local songs",
  "自由節奏": "Free Rhythm",
  "分部模式": "Part Mode",
  "{n} 顆": ({ n }) => `${n} ${n === 1 ? "note" : "notes"}`,
  "選歌後會等姿態就緒才開始播放，站進鏡頭即可。":
    "Pick a song and step into view. It starts once you're being tracked.",
  "請站進鏡頭": "Step into the camera view",
  "開始": "Go!",
  "休息": "Rest",
  "來賓請掌聲鼓勵": "Give it up for the performer!",
  "選一個分部來打": "Choose a part to play",
  "你選的分部會由你打擊發聲，其餘分部當背景伴奏": "You play the part you choose. The rest play as backing.",
  "無對應音色": "No matching sound",
  "你打：{name}": "You play: {name}",
  "{title}　你打：{name}": "{title} · You play: {name}",

  // ── 歌名（songMode/manifest.js）──
  "聽海": "Listen to the Sea",
  "望春風": "Longing for the Spring Breeze",
  "四季紅": "Red of Four Seasons",
  "月亮代表我的心": "The Moon Represents My Heart",
  "中南美": "Latin",

  // ── 影片卡 ──
  "還原位置與大小（也可以雙擊標題列）": "Reset position and size (or double-click the title bar)",
  "還原影片框位置與大小": "Reset video frame position and size",
  "退出歌曲模式": "Exit song mode",
  "滾輪縮放畫面・放大後拖曳移動・雙擊復原": "Scroll to zoom · Drag to pan · Double-click to reset",
  "復原畫面大小": "Reset zoom",
  "拖曳調整大小（雙擊這裡或標題列復原預設位置與大小）":
    "Drag to resize (double-click here or the title bar to reset)",

  // ── 節奏循環畫面（grooveHud.js，canvas）──
  "挑戰": "FILL",
  "挑戰來了！": "Fill coming!",
  "挑戰完成！": "Fill complete!",
  "好！": "Good!",
  "讚！": "Great!",
  "漂亮！": "Beautiful!",
  "連續 {n} 下！": "{n} in a row!",
  "跟上 {n} 下": "{n} on time",
  "打了 {n} 下": ({ n }) => `${n} ${n === 1 ? "hit" : "hits"}`,
  "能量 +{n}": "Energy +{n}",
  "能量": "ENERGY",
  "爆發": "BURST",
  "能量爆發！": "Energy Burst!",
};

/** 會翻譯的屬性；HTML 寫成 data-i18n-<屬性>="中文" */
const ATTRS = ["title", "placeholder", "aria-label", "alt"];

function readLang() {
  try {
    return localStorage.getItem(STORAGE_KEY) === "en" ? "en" : "zh";
  } catch {
    return "zh"; // localStorage 不能用（無痕、封鎖）→ 只在這個頁面有效
  }
}

let lang = readLang();
const listeners = new Set();

/** 翻譯一段文字。vars 的字串值也會查表（例：歌名），數字照填。 */
export function t(zh, vars) {
  const entry = lang === "en" && Object.hasOwn(EN, zh) ? EN[zh] : zh;
  if (typeof entry === "function") return entry(vars ?? {});
  if (!vars) return entry;
  return entry.replace(/\{(\w+)\}/g, (raw, k) => {
    if (!(k in vars)) return raw;
    return typeof vars[k] === "string" ? t(vars[k]) : String(vars[k]);
  });
}

/** 設定元素文字並記住 key，切換語言時自動更新。空字串 = 清空。 */
export function setText(el, zh, vars) {
  if (!el) return;
  if (zh) el.dataset.i18n = zh;
  else delete el.dataset.i18n;
  if (zh && vars) el.dataset.i18nVars = JSON.stringify(vars);
  else delete el.dataset.i18nVars;
  el.textContent = zh ? t(zh, vars) : "";
}

/** 同 setText，給 ATTRS 裡的屬性用 */
export function setAttr(el, name, zh) {
  if (!el) return;
  el.setAttribute(`data-i18n-${name}`, zh);
  el.setAttribute(name, t(zh));
}

function applyI18n() {
  document.documentElement.lang = lang === "en" ? "en" : "zh-Hant";
  for (const el of document.querySelectorAll("[data-i18n]")) {
    const vars = el.dataset.i18nVars;
    el.textContent = t(el.dataset.i18n, vars ? JSON.parse(vars) : undefined);
  }
  for (const name of ATTRS) {
    for (const el of document.querySelectorAll(`[data-i18n-${name}]`)) {
      el.setAttribute(name, t(el.getAttribute(`data-i18n-${name}`)));
    }
  }
  const btn = document.getElementById("langBtn");
  if (btn) {
    // 按鈕寫的是「按了會變成什麼語言」，用該語言寫
    btn.textContent = lang === "en" ? "中文" : "EN";
    btn.setAttribute("aria-label", lang === "en" ? "切換成中文" : "Switch to English");
    btn.lang = lang === "en" ? "zh-Hant" : "en";
  }
}

/** 切換後要自己重畫的地方才需要訂閱（多數用 setText 就夠） */
export function onLangChange(fn) {
  listeners.add(fn);
}

function setLang(next) {
  lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // 記不住就算了，這次照樣切換
  }
  applyI18n();
  for (const fn of listeners) fn(next);
}

// index.html 在 main.js 之前單獨載入這個模組：模型還在下載時按鈕就能用，也不會先閃一下中文
document.getElementById("langBtn")?.addEventListener("click", () => setLang(lang === "en" ? "zh" : "en"));
applyI18n();
