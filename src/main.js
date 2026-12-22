import {
  bindCameraToggle,
  bindSoundUI,
  initSettingsPanel,
} from "./ui.js";
import {
  createAudioEngine,
  createDefaultZoneSound,
  SOUND_LIBRARY,
  ZONES,
} from "./audioEngine.js";
import {
  getVideoDrawRect,
  startWebcam,
  stopWebcam,
  syncCanvasToCameraFrame,
} from "./camera.js";
import {
  createInitialPoseState,
  createPredictWebcam,
  resetPoseState,
} from "./poseEngine/poseLoop.js";
import {
  initMidiLibraryPicker,
  initYouTube,
  getActiveTransport,
  setActiveTransport,
} from "./mediaPanel.js";
import {
  createPoseLandmarker,
  createSelectorLandmarker,
} from "./poseEngine/Mediapipe/poseLandmarker.js";
import { createPlayerTracker } from "./poseEngine/playerSelector.js";
import { createCalibrationEngine } from "./poseEngine/calibration.js";
import { buildCalibrationProfile } from "./poseEngine/calibrationProfile.js";
import { createAdaptiveMonitor } from "./poseEngine/adaptiveMonitor.js";
import { createStrikeTracer } from "./poseEngine/strikeTracer.js";
import { perfLog } from "./poseEngine/perfLog.js";
import { ACCENT_LOOKAHEAD_HITS } from "./poseEngine/accentPose.js";
import { createHitEffectManager } from "./poseEngine/hitEffects.js";

// ── 歌曲模式 ──
import { SONG_LIBRARY } from "./songMode/manifest.js";
import { TUNING } from "./songMode/tuning.js";
import { createSongUI } from "./songMode/songUI.js";
import { createSongSession } from "./songMode/songSession.js";
import { createPartSession } from "./songMode/partSession.js";
import { createGrooveSongSession } from "./songMode/grooveSongSession.js";
import { initPlayerFrame } from "./playerFrame.js";
import { createHitRouter } from "./songMode/hitRouter.js";
import { createFreePlayRouter } from "./grooveMode/freePlayRouter.js";
import { TEMPO_STATE_LABEL } from "./grooveMode/tempoTracker.js";
import { createHitReporter, resolveTarget } from "./grooveMode/hitReporter.js";
import { readJsonl, countLines, clearLines } from "./grooveMode/browserStore.js";
import { createSnapshotter } from "./grooveMode/snapshot.js";
import { fieldMode, formatRemaining } from "./grooveMode/fieldMode.js";
import { createGrooveHud } from "./grooveMode/grooveHud.js";
import { createSkeletonCenter } from "./skeletonCenter.js";

const video = document.getElementById("webcam");
const canvas = document.getElementById("output");
const canvasCtx = canvas.getContext("2d");
const button = document.getElementById("toggle");
const frameEl = document.querySelector(".camera-frame");
const rackEl = document.getElementById("soundRack");
const rackTitleEl = document.getElementById("soundRackTitle");

/** 音色區只在「位置對應」打法時顯示（節奏循環不看部位音色） */
function syncFreeStyleVisibility() {
  const hidden = state.freeStyle !== "mapping";
  rackEl.classList.toggle("is-hidden", hidden);
  rackTitleEl?.classList.toggle("is-hidden", hidden);
}

const tempoBadgeEl = document.getElementById("grooveTempoBadge");
const TEMPO_BADGE_TEXT = { idle: "等待打擊", ...TEMPO_STATE_LABEL };

/**
 * 節奏循環的速度狀態標籤：只在自由模式「節奏循環」、沒有歌曲／分部 session 時顯示。
 * 每幀由 hudLoop 呼叫，狀態沒變就不碰 DOM。
 */
function updateTempoBadge() {
  const tempoState = getActiveSession() ? null : freePlayRouter.getTempoState(performance.now());
  tempoBadgeEl.classList.toggle("is-hidden", tempoState === null);
  if (tempoState === null || tempoBadgeEl.dataset.state === tempoState) return;
  tempoBadgeEl.dataset.state = tempoState;
  tempoBadgeEl.textContent = `節奏：${TEMPO_BADGE_TEXT[tempoState]}`;
}

const cameraOffNoticeEl = document.getElementById("cameraOffNotice");
const cameraOffTitleEl = document.getElementById("cameraOffTitle");
const cameraOffHintEl = document.getElementById("cameraOffHint");
const CAMERA_NOTICE_TEXT = {
  off: ["鏡頭已關閉", "按上方「開啟鏡頭」開始"],
  starting: ["鏡頭啟動中…", "一直沒有畫面的話，請確認瀏覽器允許使用鏡頭"],
};

/**
 * 鏡頭狀態提醒：按鈕上的燈（綠 = 開著、黃 = 啟動中、紅閃 = 關閉）＋鏡頭沒開時畫面中央的提示。
 * 看實際的鏡頭串流（track 是否 live），不是只看按鈕按了什麼 —— 權限被拒、鏡頭被拔掉也會顯示。
 * 每幀由 hudLoop 呼叫，狀態沒變就不碰 DOM。
 */
function updateCameraIndicator() {
  const live = state.stream?.getVideoTracks?.().some((t) => t.readyState === "live");
  const cam = live ? "on" : state.running ? "starting" : "off";
  if (button.dataset.cam === cam) return;
  button.dataset.cam = cam;
  cameraOffNoticeEl.classList.toggle("is-hidden", cam === "on");
  if (cam === "on") return;
  cameraOffNoticeEl.dataset.state = cam;
  [cameraOffTitleEl.textContent, cameraOffHintEl.textContent] = CAMERA_NOTICE_TEXT[cam];
}

const settingsToggle = document.getElementById("settingsToggle");
const settingsPanel = document.getElementById("settingsPanel");
const calibrateBtn = document.getElementById("calibrateBtn");
const pickPlayerBtn = document.getElementById("pickPlayerBtn");

// 辨認模式（選擇玩家）期間一律顯示鏡頭畫面：黑底只畫節點時認不出誰是誰
let playerPicking = false;

function applyCameraFeedVisibility() {
  frameEl?.classList.toggle("is-feed-hidden", !state.showCameraFeed && !playerPicking);
}

// ── 校準 Overlay 元素 ──
const calibOverlay = document.getElementById("calibOverlay");
const calibCancelBtn = document.getElementById("calibCancelBtn");
const calibScreenReady = document.getElementById("calibScreenReady");
const calibScreenZone = document.getElementById("calibScreenZone");
const calibScreenDone = document.getElementById("calibScreenDone");
const calibCountdownNum = document.getElementById("calibCountdownNum");
const calibReadyText = document.getElementById("calibReadyText");
const calibZoneLabel = document.getElementById("calibZoneLabel");
const calibStrikeProgress = document.getElementById("calibStrikeProgress");
const calibProgressFill = document.getElementById("calibProgressFill");
const calibStrikeCounter = document.getElementById("calibStrikeCounter");
const calibVisualImg = document.getElementById("calibVisualImg");

// ── 各階段示範圖片（檔案放在 public/ 資料夾） ──
const CALIB_VISUALS = {
  front_snapshot: "src/public/靜正面.png",
  outer_snapshot: "src/public/靜側面.png",
  right_front: "src/public/右正面.gif",
  left_front: "src/public/左正面.gif",
  right_outer: "src/public/右側面.gif",
  left_outer: "src/public/左側面.gif",
};

/** GIF 需要先清空 src 再賦值，才能從頭播放 */
function setCalibVisual(key) {
  const src = CALIB_VISUALS[key] ?? "";
  calibVisualImg.src = "";
  calibVisualImg.src = src;
}

const ZONE_LABEL_MAP = {
  right_front: "右大腿正面",
  left_front: "左大腿正面",
  right_outer: "右大腿外側",
  left_outer: "左大腿外側",
};

// ── 校準 Overlay 控制 ────────────────────────────────────────────────────────

function showCalibScreen(id) {
  [calibScreenReady, calibScreenZone, calibScreenDone].forEach((el) => {
    el.classList.toggle("is-hidden", el.id !== id);
  });
  // DONE 畫面時隱藏圖片區
  calibOverlay.classList.toggle("is-done", id === "calibScreenDone");
}

function updateCalibProgress(strikeCount, strikesPerZone) {
  const pct = strikesPerZone > 0 ? (strikeCount / strikesPerZone) * 100 : 0;
  calibProgressFill.style.width = `${pct}%`;
  calibStrikeCounter.textContent = `${strikeCount} / ${strikesPerZone}`;
}

function onCalibStatus({
  phase,
  zone,
  strikeCount,
  strikesPerZone,
  countdown,
}) {
  const PHASES = calibration.PHASES;

  if (phase === PHASES.IDLE) {
    calibOverlay.classList.add("is-hidden");
    calibrateBtn.classList.remove("is-active");
    calibrateBtn.innerHTML = '<i class="fas fa-crosshairs"></i> 校準';
    return;
  }

  calibOverlay.classList.remove("is-hidden");

  if (phase === PHASES.FRONT_SNAPSHOT) {
    setCalibVisual("front_snapshot");
    showCalibScreen("calibScreenReady");
    calibCountdownNum.textContent = countdown ?? "";
    calibReadyText.textContent = "請將雙手自然放在大腿正面上";
    return;
  }

  if (phase === PHASES.OUTER_SNAPSHOT) {
    setCalibVisual("outer_snapshot");
    showCalibScreen("calibScreenReady");
    calibCountdownNum.textContent = countdown ?? "";
    calibReadyText.textContent = "請將雙手自然放在大腿側面上";
    return;
  }

  if (phase === PHASES.STRIKING) {
    if (strikeCount === 0) setCalibVisual(zone); // zone 切換時重播 GIF
    showCalibScreen("calibScreenZone");
    calibZoneLabel.textContent = `打擊 ${ZONE_LABEL_MAP[zone] ?? zone}`;
    updateCalibProgress(strikeCount, strikesPerZone);
    return;
  }

  if (phase === PHASES.DONE) {
    showCalibScreen("calibScreenDone");
    setTimeout(() => {
      calibOverlay.classList.add("is-hidden");
      calibrateBtn.classList.remove("is-active");
      calibrateBtn.innerHTML = '<i class="fas fa-crosshairs"></i> 校準';
    }, 1500);
    return;
  }
}

const state = {
  running: true,
  stream: null,
  poseLandmarker: null,
  // 選人用 landmarker（多人、偶爾跑；見 poseEngine/playerSelector.js）
  poseSelectorLandmarker: null,
  outputGain: 7, // 預設輸出音量，範圍 0-10，對應 audio engine 中 0-1 的增益值
  // 歌曲模式「部位配對」模式（僅影響歌曲模式）：
  //   "off"      預設 —— 任何部位都推進下一顆（不要求手/腳對應）
  //   "standard" 大鼓限膝蓋、其餘限手部
  //   "allKnee"  全部音符都限膝蓋
  limbMode: "off",
  // 歌曲模式難度：「basic」預設（四分，只吃四分位置音符）／
  // 「advanced」進階（八分，吃全部音符）。於載入譜面時套用，
  // 播放中切換需重新選歌才生效。
  songDifficulty: "basic",
  // 自由模式打法：「groove」節奏循環（預設，任何部位都推進 groove／fill，
  // 見 grooveMode/）／「mapping」位置對應（打哪裡響哪個音）。
  freeStyle: "groove",
  ...createInitialPoseState(), // 包含 poseLoop 需要的初始狀態
};

// 鏡頭畫面顯示／隱藏（隱藏 = 黑底 + 只畫節點）。只切 CSS class，推論照常。
applyCameraFeedVisibility();

const zoneSound = createDefaultZoneSound();

// ⚠ 必須保留整個 audioEngine 物件 ——
//   歌曲模式需要 playMidi / scheduleCue / cancelScheduled / now / isReady。
//   原本的解構寫法會讓這些方法拿不到。
const audioEngine = createAudioEngine(SOUND_LIBRARY);
const { initAudio, playZone, setOutputVolume } = audioEngine;

setOutputVolume(state.outputGain);

// ⚠ 引導音走獨立匯流排，與 outputGain 完全脫鉤。
//   使用者把打擊音量調小時，節拍器必須維持原音量。
audioEngine.setCueVolume(TUNING.CUE_BUS_GAIN);

// ⚠ 分部模式的背景伴奏走獨立 backingGain 匯流排（與打擊音量脫鉤）。
//   使用者可再用控制列音量滑桿調整背景大小。
audioEngine.setBackingVolume(TUNING.BACKING_BUS_GAIN);

const getRect = () => getVideoDrawRect({ video, canvas });
const syncCanvas = () => syncCanvasToCameraFrame({ frameEl, canvas });
const getPoseLandmarker = () => state.poseLandmarker;

// ── 校準引擎 ──
const calibration = createCalibrationEngine({ onStatusChange: onCalibStatus });

// ── 自適應監控引擎 ──
const monitor = createAdaptiveMonitor({ state });

// ── 歌曲模式 ────────────────────────────────────────────────────────────────
//
// ⚠ 建立順序：songUI → session → router，且必須在 createPredictWebcam 之前，
//   因為 router.route 要當作 playZone 參數注入。

// 部位配對的實際生效值：膝蓋觸發關閉時一律「不配對」，
// 否則限膝蓋的音符（大鼓／全膝蓋）會永遠打不到。
const getEffectiveLimbMode = () =>
  state.kneeTriggerEnabled ? state.limbMode : "off";

const songUI = createSongUI({
  // 音符圖示需知道當前部位配對模式：allKnee 時全顯示腳
  getLimbMode: getEffectiveLimbMode,
});

const songSession = createSongSession({
  state,
  audio: audioEngine,
  getTransport: getActiveTransport,
  setTransport: setActiveTransport,
  songUI,
  onNotice: (msg) => perfLog.log("warn", "songMode", msg),
});

// 分部模式（無影片，背景由 MIDI 即時合成）。與 songSession 互斥：
// 一次只有一個 active，共用 songUI 與下方的 hitRouter / hudLoop。
const partSession = createPartSession({
  state,
  audio: audioEngine,
  getTransport: getActiveTransport,
  setTransport: setActiveTransport,
  songUI,
  onNotice: (msg) => perfLog.log("warn", "partMode", msg),
});

// 歌曲「自由節奏」玩法（mode: "grooveSong"）：打一下走一步、段落照影片時間、fill 照歌曲時間。
// ⚠ 需要 grooveHud（挑戰軌道），在 grooveHud 建立之後才建立 —— 見下方 grooveSongSession。
let grooveSongSession = null;
const SESSIONS = () => [songSession, partSession, grooveSongSession].filter(Boolean);

/** 當前 active 的歌曲/分部/自由節奏 session（hudLoop 用）。三者互斥。 */
const getActiveSession = () => SESSIONS().find((s) => s.isActive()) ?? null;

/** 當前「正在播放」的 session（hitRouter 用）。 */
const getPlayingSession = () => SESSIONS().find((s) => s.isPlaying()) ?? null;

/** 退出所有歌曲類 session */
const exitAllSessions = (reason) => SESSIONS().forEach((s) => s.exit(reason));

// 打擊紀錄：節奏循環的每一擊上傳報表網站（ForgeRhythmReport）。一筆 log = 一次選人。
// 只在場域模式（設定面板輸入密碼後 2 小時，見 grooveMode/fieldMode.js）記錄，平常完全不記。
// 截圖：鏡頭畫面＋玩家骨架與框，旁人的臉塗黑（報表上按按鈕才顯示）；只拍有記錄的 log。
// ⚠ snapshotter、playerTracker 在下面才建立；這裡只傳 getter，第一擊時才會呼叫。
let lastPoseLandmarks = null; // 最近一幀追蹤到的玩家（onFrame 更新）
let lastPoseMs = -Infinity; // lastPoseLandmarks 的時間（畫面模塊判斷玩家是否還在）
const hitReporter = createHitReporter({
  snapshot: (opts) => snapshotter.capture(opts),
  isEnabled: () => fieldMode.isActive(),
});
window.addEventListener("pagehide", () => hitReporter.pageUnload());

// 打擊報表的「打擊過程」：每一下有響、沒響的下擊（poseEngine/strikeTracer.js，只讀 state）。
// 每個功能都記（App 0.7.0 起）：節奏循環、對應打法、歌曲；每一段是什麼功能由 hudLoop 的 reportMode 標出。
const strikeTracer = createStrikeTracer({
  state,
  onStrike: (rec) => hitReporter.recordStrike(rec),
  // 逐幀原始量（不切段、不過濾，小幅度晃動也看得到）
  onFrame: (row) => hitReporter.recordFrame(row),
});

// 打擊報表的「門檻調整」：adaptiveMonitor 與校準改門檻時的訊息＋改完的門檻快照。
// debug（每個下擊週期的樣本產出）太多，不收；main 只收校準相關的三行（data 是整份 session，不送）。
const ADAPT_MAIN_TEXTS = new Set(["校準完成", "動態參數 profile", "校準品質警告"]);
perfLog.onLog(({ level, source, text }) => {
  if (level === "debug") return;
  const ok = source === "adaptiveMonitor" || source === "校準" || (source === "main" && ADAPT_MAIN_TEXTS.has(text));
  if (!ok) return;
  // adaptiveMonitor 有些地方先 log 再改門檻 → 等這段同步程式跑完（microtask）再讀快照
  queueMicrotask(() => hitReporter.recordAdapt({ source, level, text, thr: strikeTracer.thresholds() }));
});

/** 畫面模塊的鼓組跟著玩家：玩家消失這麼久就不畫鼓組（ms） */
const HUD_BODY_STALE_MS = 400;

/**
 * 玩家的肩、髖 → 畫面模塊 canvas 的 CSS px。
 * ⚠ 骨架 canvas 有 CSS scaleX(-1) 鏡像、畫面模塊 canvas 沒有，所以 x 要翻過來。
 * 肩看不到 → null（不畫鼓組）；髖看不到 → 只用肩寬估大小。
 */
function getScreenBody() {
  if (!lastPoseLandmarks || performance.now() - lastPoseMs > HUD_BODY_STALE_MS) return null;
  const r = canvas.getBoundingClientRect();
  if (!canvas.width || !canvas.height || !r.width) return null;
  const rect = getRect(), sx = r.width / canvas.width, sy = r.height / canvas.height;
  const vis = state.visibilityThreshold ?? 0.5;
  const pt = (i) => {
    const l = lastPoseLandmarks[i];
    if (!l || (l.visibility ?? 1) < vis) return null;
    return { x: (canvas.width - (rect.x + l.x * rect.width)) * sx, y: (rect.y + l.y * rect.height) * sy };
  };
  const ls = pt(11), rs = pt(12);
  if (!ls || !rs) return null;
  return {
    ls, rs, lh: pt(23), rh: pt(24),
    // 置中用：頭（鼻、兩耳）與下半身（膝、腳踝）
    head: [0, 7, 8].map(pt).filter(Boolean),
    lower: [25, 26, 27, 28].map(pt).filter(Boolean),
  };
}

/**
 * 黑底置中的基準點（見 skeletonCenter.js）：
 *   x = 軀幹中線（肩、髖中點的平均；髖看不到只用肩）
 *   y = 看得到的身體上下範圍的中點：頭頂（頭的最高點再往上約 0.35 肩寬）→ 最低的肩／髖／膝／腳踝
 */
function getBodyCenter() {
  const b = getScreenBody();
  if (!b) return null;
  const shoulderX = (b.ls.x + b.rs.x) / 2;
  const x = b.lh && b.rh ? (shoulderX + (b.lh.x + b.rh.x) / 2) / 2 : shoulderX;
  const shoulderW = Math.hypot(b.ls.x - b.rs.x, b.ls.y - b.rs.y);
  const ys = [b.ls, b.rs, b.lh, b.rh, ...b.lower].filter(Boolean).map((p) => p.y);
  const headTop = b.head.length ? Math.min(...b.head.map((p) => p.y)) - shoulderW * 0.35 : Math.min(...ys) - shoulderW * 0.9;
  return { x, y: (headTop + Math.max(...ys)) / 2 };
}

// 黑底模式時骨架置中；鏡頭畫面打開時回到人像上（見 skeletonCenter.js）
const skeletonCenter = createSkeletonCenter({
  canvas,
  getBodyCenter,
  isCentered: () => !state.showCameraFeed && !playerPicking,
});

/** 畫面模塊的鼓組跟著骨架畫：加上置中的位移 */
function getHudBody() {
  const b = getScreenBody();
  if (!b) return null;
  const { x: dx, y: dy } = skeletonCenter.getOffset();
  const move = (p) => p && { x: p.x + dx, y: p.y + dy };
  return { ls: move(b.ls), rs: move(b.rs), lh: move(b.lh), rh: move(b.rh) };
}

// 節奏循環的畫面模塊（鼓組／挑戰軌道／能量條），設定面板可即時開關
const grooveHud = createGrooveHud({
  canvas: document.getElementById("grooveHud"),
  shakeEl: frameEl,
  getBody: getHudBody,
});

grooveSongSession = createGrooveSongSession({
  state,
  audio: audioEngine,
  getTransport: getActiveTransport,
  setTransport: setActiveTransport,
  songUI,
  hud: grooveHud,
  onNotice: (msg) => perfLog.log("warn", "grooveSong", msg),
});

// 自由模式分流：位置對應（原 zoneSound 查表）或節奏循環。
const freePlayRouter = createFreePlayRouter({
  audio: audioEngine,
  playZone,
  getFreeStyle: () => state.freeStyle,
  onGrooveHit: (hit, confirmed, nowMs) => hitReporter.recordHit(hit, confirmed, nowMs),
  onGrooveStep: (step) => grooveHud.onStep(step),
  // 對應打法沒有手速量測，一律算已確認
  onZoneHit: (hit, nowMs) => hitReporter.recordHit(hit, true, nowMs),
});

const hitRouter = createHitRouter({
  getSession: getPlayingSession,
  audio: audioEngine,
  freePlayZone: freePlayRouter.route, // 自由模式：依 freeStyle 分流
  songUI,
  getTransport: getActiveTransport,
  // 讀取當下設定（可在遊玩中切換，故用 getter 而非快照）
  getLimbMode: getEffectiveLimbMode,
  freePlayAccent: freePlayRouter.getUpcomingAccent,
  // 歌曲中的每一擊進打擊紀錄（自由節奏見 grooveSongSession reportOf，照譜打／分部見 hitRouter reportChartHit）。
  // 歌曲沒有「手速量測」，一律算已確認。
  onSessionHit: (res, side, zoneId) => {
    if (!res.report) return;
    hitReporter.recordHit({ ...res.report, src: (side === "left" ? "L" : "R") + (zoneId === "heel" ? "K" : "") }, true);
  },
});

// 打擊特效：發出 crash 的那一擊改畫衝擊波。
// ⚠ 只在打擊派發期（playZone → pushHandHit / pushKneeHit 之間）同步通知，見 hitEffects.js。
const hitEffects = createHitEffectManager();
audioEngine.setHitSoundListener((soundId) => {
  if (soundId === "crash") hitEffects.markCrash();
});

// ── 玩家鎖定（多人入鏡時決定追誰；見 poseEngine/playerSelector.js）──
// 在這裡建立而不是 poseLoop 內部：「選擇玩家」按鈕與點選畫面要操作同一個實例。
const PICK_BTN_IDLE_HTML = '<i class="fas fa-user-check"></i> 選擇玩家';
const playerTracker = createPlayerTracker({
  getSelectorLandmarker: () => state.poseSelectorLandmarker,
  onSelectStage: (reason) => {
    strikeTracer.flush(); // 進行中的那一下算在上一筆 log
    hitReporter.startLog(reason);
  },
  onPickingChange: (picking) => {
    playerPicking = picking;
    applyCameraFeedVisibility();
    frameEl?.classList.toggle("is-picking-player", picking);
    pickPlayerBtn?.classList.toggle("is-active", picking);
    if (pickPlayerBtn) {
      pickPlayerBtn.innerHTML = picking
        ? '<i class="fas fa-user-check"></i> 點選玩家（取消）'
        : PICK_BTN_IDLE_HTML;
    }
  },
});

// 打擊紀錄截圖：骨架用最近一幀追蹤結果，旁人的臉／玩家框來自 playerTracker（與 tracker 輸入同一份）
const snapshotter = createSnapshotter({
  video,
  getLandmarks: () => lastPoseLandmarks,
  getOtherFaces: () => playerTracker.getOtherFaces(),
  getPlayerBox: () => playerTracker.getPlayerBox(),
});

/** 點擊位置 → 影像正規化座標（canvas 有 CSS scaleX(-1) 鏡像，要翻回來） */
function clientToVideoNorm(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const cx = canvas.width - ((clientX - r.left) * canvas.width) / r.width;
  const cy = ((clientY - r.top) * canvas.height) / r.height;
  const rect = getRect();
  return { x: (cx - rect.x) / rect.width, y: (cy - rect.y) / rect.height };
}

const predictWebcam = createPredictWebcam({
  video,
  canvas,
  canvasCtx,
  state,
  getVideoDrawRect: getRect,
  getPoseLandmarker,
  // ⚠ 這是整個整合的唯一接點。
  //   簽章與 playZone 完全一致，因此 poseEngine/ 一行都不用改。
  playZone: hitRouter.route,
  zoneSound,
  hitEffectManager: hitEffects,
  // 重音抬手／提膝：接下來幾擊有 crash → 畫面上的手臂、膝蓋節點抬更高（只影響畫面）
  // 膝蓋觸發關閉時膝蓋打不出重音 → 不提膝
  // 選人：播歌中不做定期檢查、不能停在辨認模式（不換人，也不讓節奏中頓一下）
  playerTracker,
  isSongPlaying: () => getPlayingSession() !== null,
  getAccentTarget: () => {
    const t = hitRouter.getUpcomingAccent(ACCENT_LOOKAHEAD_HITS, zoneSound);
    return state.kneeTriggerEnabled ? t : { ...t, leftKnee: false, rightKnee: false };
  },
  // 每幀 pose callback 裡會呼叫這個，把 landmarks 餵給校準引擎與監控引擎
  onFrame: (poseLandmarks, nowMs) => {
    lastPoseLandmarks = poseLandmarks;
    lastPoseMs = performance.now();
    calibration.feedFrame(poseLandmarks, nowMs);

    // ── 監控引擎每幀更新 ──
    monitor.feedFrame(poseLandmarks, nowMs);

    // ── 打擊過程（讀上一幀 poseLoop 寫的 state.detectFrame）──
    strikeTracer.feed();

    // 校準完成時：建立正式 profile 並重置監控狀態
    if (calibration.getPhase() === calibration.PHASES.DONE) {
      const session = calibration.getSession();
      if (session && !state._calibrationLogged) {
        state._calibrationLogged = true;
        perfLog.log("log", "main", "校準完成", { session });

        // ── 建立動態參數 profile 並注入 state ──
        const profile = buildCalibrationProfile(session);
        state.calibrationProfile = profile;
        perfLog.log("log", "main", "動態參數 profile", { profile });

        if (profile && profile.warnings.length > 0) {
          perfLog.log("warn", "main", "校準品質警告", { warnings: profile.warnings });
        }

        // ── 通知監控引擎重置（以正式 profile 重新初始化低谷追蹤器）──
        monitor.reset();

        // 還原校準按鈕
        calibrateBtn.classList.remove("is-active");
        calibrateBtn.innerHTML = '<i class="fas fa-crosshairs"></i> 校準';
      }
    }
  },
});

const startCam = () => {
  // ⚠ 每次開鏡頭都重啟監控引擎，語意等同「重新開網頁」：
  //   start() 內部會 initTrackers() 重置追蹤器並重建冷啟動 / 可見度定時器。
  //   與 stopCam 的 monitor.stop() 對稱，避免關鏡頭後兩個定時器停擺。
  monitor.start();
  return startWebcam({
    video,
    state,
    startPredictLoop: predictWebcam,
    syncCanvas,
    initAudio,
  });
};

const stopCam = () => {
  // ⚠ 關鏡頭 = 沒有觸發源，歌曲模式 / 分部模式必須一併退出，
  //   否則會留下「有背景/影片在播但打什麼都沒反應」的狀態。
  exitAllSessions("camera-off");
  strikeTracer.flush(); // 進行中的那一下算在這一筆 log
  hitReporter.endLog("camera_off");
  monitor.stop();
  // 重開鏡頭 = 重新整理網頁：校準流程（含已完成的結果）、節點狀態、
  // 可見度閾值、自適應漂移過的門檻全部歸零，開鏡頭後重新冷啟動。
  calibration.abort();
  predictWebcam.reset();
  stopWebcam({
    video,
    canvasCtx,
    state,
    resetPoseState: () => resetPoseState(state),
  });
};

// ─── HUD 迴圈 ───────────────────────────────────────────────────────────────
//
// ⚠ 刻意獨立於 poseLoop 的 rAF 迴圈。
//   那條迴圈綁在鏡頭上、職責是姿態偵測，不應該塞入 HUD 更新。
//
// 本迴圈做三件事：
//   1. 區塊對齊（唯一的每幀時間錨點）
//   2. 前導倒數
//   3. 節拍格線的換頁與指針
//
// 發聲路徑完全在事件驅動的 hitRouter.route 裡，不經過這裡 ——
// 但 route 也會呼叫一次 syncBlock，用來消除本迴圈 16 ms 空窗造成的競態。

/**
 * 設定歌曲難度並讓設定面板的「進階難度」按鈕跟著切換。
 *
 * 用於「某些歌寫死難度」（如中南美寫死進階/八分）：選到帶 difficulty 的歌時
 * 呼叫，state 與按鈕視覺一次到位，使用者不會看到按鈕顯示的和實際載入的不一致。
 * 難度在載入譜面時套用（buildPartChart / loadChart 讀 state.songDifficulty）。
 */
function setSongDifficulty(value) {
  const v = value === "advanced" ? "advanced" : "basic";
  state.songDifficulty = v;
  const btn = document.getElementById("settingsDifficultyToggle");
  if (btn) {
    const on = v === "advanced";
    btn.dataset.enabled = String(on);
    btn.setAttribute("aria-checked", String(on));
  }
}

/**
 * 匯出診斷 log 成 JSON 檔（本地端限定，按鈕由設定面板渲染）。
 * 直接觸發下載，不經外部服務。
 * @param {Object} [log]  預設匯出全部 run；手動記錄結束時只傳那一個 run（同樣包成 { runs }）
 */
function exportPoseLog(log = perfLog.getLog()) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const blob = new Blob([JSON.stringify(log, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `poseLog-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 釋放 blob URL（延後一點，確保下載已啟動）
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 匯出存在瀏覽器的打擊紀錄（data.jsonl 格式，報表頁「載入檔案」讀）。
 * 只匯出已存進去的：正在打的這一筆要關鏡頭（結束 log）後才完整。
 */
async function exportHitRecords() {
  const text = await readJsonl();
  if (!text) return alert("還沒有打擊紀錄");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const url = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `forgeRhythm-data-${stamp}.jsonl`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 清除存在瀏覽器的打擊紀錄（先確認；建議先匯出） */
async function clearHitRecords() {
  const n = await countLines();
  if (!n) return alert("還沒有打擊紀錄");
  if (!confirm(`清除這台電腦存的打擊紀錄（${n} 行，含截圖）？清除後無法復原，請先匯出。`)) return;
  await clearLines();
}

// ── 診斷紀錄的開關（本地端限定，見 poseEngine/perfLog.js）──
//
// 自動：hudLoop 每幀偵測「是否正在演奏」的邊緣，進入時 begin、離開時 end。
//   離開涵蓋歌曲結束 / 退出 / 關鏡頭 —— 全都算一次「中斷」。
// 手動：設定面板按鈕切換（toggleManualPerfLog）。手動記錄中自動記錄暫停，
//   歌曲播放／停止改記成 run.events，整段收在同一個 run。

/** 共用的情境快照：自動與手動 run 的 meta、以及設定變化 event 都用這份 */
function perfLogSettings() {
  return {
    kneeTriggerEnabled: state.kneeTriggerEnabled,
    limbMode: state.limbMode, // 使用者選的值
    limbModeEffective: getEffectiveLimbMode(), // 實際生效（膝蓋關閉時一律 off）
    freeStyle: state.freeStyle,
    difficulty: state.songDifficulty,
  };
}

let _perfLogPlaying = false;
let _perfLogManual = false;
function syncPerfLog(session, playing) {
  if (!perfLog.isLocal()) return;
  if (_perfLogManual) {
    // 手動記錄中：不開新 run，只記播放邊緣
    if (playing !== _perfLogPlaying) {
      const song = session?.getSong?.();
      perfLog.event(playing ? "play" : "stop", {
        song: song?.title ?? null,
        mode: song?.mode ?? null,
      });
      _perfLogPlaying = playing;
    }
    return;
  }
  if (playing && !_perfLogPlaying) {
    const song = session?.getSong?.();
    const chart = session?.getChart?.();
    perfLog.begin({
      song: song?.title ?? null,
      mode: song?.mode ?? "song",
      selectedMidi: chart?.selectedMidi ?? null,
      ...perfLogSettings(),
    });
    _perfLogPlaying = true;
  } else if (!playing && _perfLogPlaying) {
    perfLog.end("stopped");
    _perfLogPlaying = false;
  }
}

/** 設定面板「開始記錄 log」：開始 → 再按一次停止並匯出這個 run。回傳是否正在記錄。 */
function toggleManualPerfLog() {
  if (!_perfLogManual) {
    // 自動 run 進行中會被 begin() 以 superseded 收尾；之後播放狀態改由手動 run 以 event 追蹤
    const session = getActiveSession();
    const playing = !!(session && session.isPlaying());
    perfLog.begin({ mode: "manual", playingAtStart: playing, ...perfLogSettings() });
    _perfLogManual = true;
    _perfLogPlaying = playing;
    return true;
  }
  const run = perfLog.end("manual");
  _perfLogManual = false;
  // 若還在播放，下一幀 hudLoop 會照常開一個新的自動 run
  _perfLogPlaying = false;
  if (run) exportPoseLog({ runs: [run] });
  return false;
}

/** 設定在記錄中途改變時記一筆（沒在記錄則 no-op） */
function logSettingChange(key, value) {
  perfLog.event("setting", { key, value, settings: perfLogSettings() });
}

/**
 * 打擊紀錄：告訴 hitReporter 現在是什麼功能（沒變就不送），歌曲播放中整首都記；
 * 並把自由節奏「確定是系統補的」fill 音記下來（標 auto）。
 * 只讀，不影響發聲與任何模式的判斷。
 */
function reportMode(session, playing) {
  const now = performance.now();
  if (!session) {
    hitReporter.setMode({ mode: state.freeStyle === "groove" ? "groove" : "mapping" }, {}, now);
  } else {
    const song = session.getSong?.();
    const transport = getActiveTransport();
    const play = session === grooveSongSession ? "grooveSong" : session === partSession ? "part" : "chart";
    const st = !playing ? "waiting" : session.isCountingIn?.() ? "countIn" : transport?.isPlaying() ? "playing" : "paused";
    const vt = transport?.getCurrentTime?.();
    hitReporter.setMode(
      { mode: "song", song: song?.id ?? null, title: song?.title ?? null, play, state: st },
      { track: playing, vt: Number.isFinite(vt) ? vt : null },
      now,
    );
  }
  // 系統補音（退出歌曲後也要取完最後幾顆，所以不看 session）
  const autos = grooveSongSession?.takeAutoReports() ?? [];
  if (autos.length) {
    const audioNow = audioEngine.now();
    for (const a of autos) hitReporter.recordHit(a.report, true, now - (audioNow - a.when) * 1000);
  }
}

function hudLoop() {
  requestAnimationFrame(hudLoop);

  // 歌曲模式與分部模式共用同一條 HUD 迴圈（兩者互斥）。
  const session = getActiveSession();
  const playing = !!(session && session.isPlaying());
  // 伴奏避讓：有歌曲（有背景音樂）時打擊聲自動壓低，離開歌曲恢復
  audioEngine.setHitDuck(session ? TUNING.SONG_HIT_DUCK : 1);
  syncPerfLog(session, playing);
  reportMode(session, playing);
  updateTempoBadge();
  updateCameraIndicator();
  // ⚠ 先置中再畫畫面模塊：鼓組要用這一幀的位移
  skeletonCenter.frame(performance.now());
  // 畫面模塊：自由模式「節奏循環」（沒有任何 session）或歌曲「自由節奏」玩法，鏡頭開著時顯示
  const isGrooveSong = !!session && session === grooveSongSession;
  // 自由節奏：這一幀只讀一次影片時間，補音排程與挑戰軌道用同一個值
  const grooveSongSec = isGrooveSong && playing ? getActiveTransport()?.getCurrentTime() : undefined;
  if (Number.isFinite(grooveSongSec)) {
    grooveSongSession.frame(grooveSongSec);
    songUI.updateOutro(grooveSongSec * 1000, grooveSongSession.getChartEndMs());
  }
  grooveHud.frame(
    performance.now(),
    !!state.stream && (isGrooveSong || (!session && state.freeStyle === "groove")),
    grooveSongSec,
  );
  if (!playing || isGrooveSong) return;

  const transport = getActiveTransport();
  if (!transport) return;

  const tMs = transport.getCurrentTime() * 1000;

  // ⚠ 對齊必須在讀取 sequencer 狀態之前，
  //   否則這一幀畫出來的格線會是對齊前的舊游標。
  if (session.syncBlock(tMs)) {
    songUI.invalidateBlock();
  }

  // 倒數自行依時間決定顯示 / 隱藏 / 「開始」，不受階段切換控制
  songUI.updateCountdown(tMs);
  songUI.updateOutro(tMs, session.getChartEndMs());

  const barGrid = session.getBarGrid();
  const chart = session.getChart();
  const sequencer = session.getSequencer();
  if (!barGrid || !chart || !sequencer) return;

  // ── 鼓面在播放一開始就出現 ──────────────────────────────────────────────
  //
  // 前奏 count-in 期間也顯示格線（先擺出第一小節），但「不跑」：
  //   - syncBlock 在第一顆 onset 前一律返回 false → 游標不推進、不對齊
  //   - 打擊被 hitRouter 的前奏閘門擋住 → 不吃掉譜面
  //   - updateBlockHead 的指針百分比夾限在 [0,100] → 停在最左，
  //     直到播放時間真正進入該小節才開始移動
  // 這樣「鼓面先出現、等對的時間才正常跑」兩件事同時成立。
  songUI.showRibbonPhase();

  const firstOnsetMs = session.getFirstOnsetMs();
  const blockIdx =
    tMs < firstOnsetMs
      ? barGrid.blockIndexAt(firstOnsetMs) // 前奏期固定先顯示第一小節
      : barGrid.blockIndexAt(tMs + TUNING.BLOCK_FLIP_LEAD_MS);

  songUI.ensureBlock({ chart, barGrid, blockIdx, sequencer });
  songUI.updateBlockHead(tMs, barGrid, blockIdx);
}

async function bootstrap() {
  // 影片卡：拖動、調大小、畫面縮放（純顯示）
  initPlayerFrame();

  // ⚠ beforeLoad：按下 YT「載入」時先退出歌曲模式。
  //   兩者共用 player-card，不退出會讓 transport 被覆寫而留下孤兒排程。
  initYouTube({
    beforeLoad: () => exitAllSessions("switch"),
  });
  initMidiLibraryPicker();

  // ── 歌曲清單 ── 依 song.mode 分派：part → 分部模式，grooveSong → 自由節奏，其餘 → 影片歌曲模式
  //   hidden 的歌（還在調整）不放進歌單
  songUI.renderLibrary(SONG_LIBRARY.filter((s) => !s.hidden), (song) => {
    exitAllSessions("switch");
    // 某些歌寫死難度（中南美 = 進階/八分）：切歌時同步 state 與按鈕視覺。
    if (song.difficulty) setSongDifficulty(song.difficulty);
    if (song.mode === "part") partSession.enter(song);
    else if (song.mode === "grooveSong") grooveSongSession.enter(song);
    else songSession.enter(song);
  });
  songUI.bindExit(() => exitAllSessions("manual"));

  [state.poseLandmarker, state.poseSelectorLandmarker] = await Promise.all([
    createPoseLandmarker(state.runningMode),
    createSelectorLandmarker(),
  ]);

  bindSoundUI({
    rackEl,
    soundLibrary: SOUND_LIBRARY,
    zones: ZONES,
    zoneSound,
  });
  syncFreeStyleVisibility();

  // 設定工具面板
  initSettingsPanel({
    toggleBtn: settingsToggle,
    panelEl: settingsPanel,
    outputGain: state.outputGain,
    visibilityThreshold: state.visibilityThreshold,
    limbMode: state.limbMode,
    freeStyle: state.freeStyle,
    advancedDifficulty: state.songDifficulty === "advanced",
    playbackSpeed: document.getElementById("playbackSpeed")?.value ?? "1",
    drawPoseDebugEnabled: state.drawPoseDebugEnabled,
    showCameraFeed: state.showCameraFeed,
    showPFOverlay: state.showPFOverlay,
    kneeTriggerEnabled: state.kneeTriggerEnabled,
    onOutputGainChange: (value) => {
      state.outputGain = value;
      setOutputVolume(value);
    },
    onLimbModeChange: (value) => {
      state.limbMode = value;
      logSettingChange("limbMode", value);
    },
    onFreeStyleChange: (value) => {
      state.freeStyle = value;
      syncFreeStyleVisibility();
      logSettingChange("freeStyle", value);
    },
    // 難度切換於「下次載入譜面」時生效（重新選歌）。
    onAdvancedDifficultyChange: (value) => {
      state.songDifficulty = value ? "advanced" : "basic";
    },
    // 播放速度：轉發到影片控制列的 #playbackSpeed，重用其既有 change 處理
    //（handlePlaybackSpeed → activeTransport.setPlaybackRate），兩邊自動同步。
    onPlaybackSpeedChange: (value) => {
      const videoSpeed = document.getElementById("playbackSpeed");
      if (videoSpeed) {
        videoSpeed.value = value;
        videoSpeed.dispatchEvent(new Event("change"));
      }
    },
    onVisibilityThresholdChange: (value) => {
      state.visibilityThreshold = value;
    },
    // 讓設定面板即時反映 adaptiveMonitor 在背景漂移後的可見度閾值。
    // 上界由 adaptiveMonitor 的 VIS_MAX（0.75）保證，此處直接讀真實值。
    getLiveVisibilityThreshold: () => state.visibilityThreshold,
    onDrawPoseDebugChange: (value) => {
      state.drawPoseDebugEnabled = value;
    },
    onShowCameraFeedChange: (value) => {
      state.showCameraFeed = value;
      applyCameraFeedVisibility();
    },
    onShowPFOverlayChange: (value) => {
      state.showPFOverlay = value;
    },
    onKneeTriggerChange: (value) => {
      state.kneeTriggerEnabled = value;
      logSettingChange("kneeTriggerEnabled", value);
    },
    hudModules: grooveHud.getModules(),
    onHudModuleChange: (key, value) => {
      grooveHud.setModule(key, value);
      logSettingChange(`hudModule.${key}`, value);
    },
    // 匯出 log 按鈕只在本地端出現（線上 perfLog.isLocal() 為 false）。
    showExportLog: perfLog.isLocal(),
    onExportLog: () => exportPoseLog(),
    onToggleRecordLog: toggleManualPerfLog,
    // 打擊紀錄存在瀏覽器（GitHub Pages）時才有：匯出給報表頁「載入檔案」
    showHitExport: resolveTarget().kind === "browser",
    onExportHits: exportHitRecords,
    onClearHits: clearHitRecords,
    fieldMode: {
      isConfigured: fieldMode.isConfigured(),
      isActive: () => fieldMode.isActive(),
      remainingMs: () => fieldMode.remainingMs(),
      formatRemaining,
      unlock: (pw) => fieldMode.unlock(pw),
      end: () => fieldMode.end(),
      onChange: (fn) => fieldMode.onChange(fn),
    },
  });

  // 場域模式：頂列標示（看得出這台正在收資料）＋ pose log 記一筆
  const fieldBadge = document.getElementById("fieldModeBadge");
  let fieldWasActive = fieldMode.isActive();
  const syncFieldBadge = (active, ms) => {
    if (fieldBadge) {
      fieldBadge.hidden = !active;
      fieldBadge.textContent = active ? `場域模式・記錄中 ${formatRemaining(ms)}` : ""; // 紅燈由 CSS ::before 畫
    }
    if (active !== fieldWasActive) {
      fieldWasActive = active;
      perfLog.log("log", "fieldMode", active ? "場域模式啟用：開始記錄打擊與截圖" : "場域模式結束：不再記錄");
    }
  };
  syncFieldBadge(fieldMode.isActive(), fieldMode.remainingMs());
  fieldMode.onChange(syncFieldBadge);

  // 影片控制列速度變更時，反向同步到設定面板的速度選單，維持兩邊一致。
  document.getElementById("playbackSpeed")?.addEventListener("change", () => {
    const s = document.getElementById("settingsPlaybackSpeed");
    const v = document.getElementById("playbackSpeed");
    if (s && v && s.value !== v.value) s.value = v.value;
  });

  bindCameraToggle({
    button,
    state,
    getPoseLandmarker,
    startWebcam: startCam,
    stopWebcam: stopCam,
  });

  button.textContent = "關閉鏡頭";

  // ── 啟動鏡頭（startCam 內部會啟動監控引擎）──
  // ⚠ 失敗（權限被拒、沒有鏡頭）不能中斷 bootstrap：下面的 hudLoop 要照常啟動，
  //   畫面才會顯示「鏡頭啟動中…請確認權限」的提醒，校準等按鈕也才綁得上。
  try {
    await startCam();
  } catch (e) {
    perfLog.log("error", "camera", `鏡頭啟動失敗：${e?.name ?? ""} ${e?.message ?? e}`);
  }

  // ── HUD 迴圈 ──
  requestAnimationFrame(hudLoop);

  // 校準按鈕（topbar）
  calibrateBtn.addEventListener("click", () => {
    const phase = calibration.getPhase();

    if (
      phase === calibration.PHASES.IDLE ||
      phase === calibration.PHASES.DONE
    ) {
      state._calibrationLogged = false;
      state.calibrationProfile = null;
      calibration.start();
      calibrateBtn.classList.add("is-active");
      calibrateBtn.innerHTML = '<i class="fas fa-crosshairs"></i> 校準中';
    } else {
      calibration.abort();
    }
  });

  // Overlay 內的取消按鈕
  calibCancelBtn.addEventListener("click", () => {
    calibration.abort();
  });

  // ── 選擇玩家（topbar）──
  // 按下 = 回到「選人」階段並多一個辨認模式：畫出所有人，點誰就鎖誰；
  // 選完回到單人追蹤，流程與自動鎖定相同。播歌中不換人 → 按了無效。
  pickPlayerBtn?.addEventListener("click", () => {
    if (playerTracker.isPicking()) {
      playerTracker.cancelPicking();
      return;
    }
    if (getPlayingSession()) {
      pickPlayerBtn.innerHTML = '<i class="fas fa-user-check"></i> 播放中無法選擇';
      setTimeout(() => {
        if (!playerTracker.isPicking()) pickPlayerBtn.innerHTML = PICK_BTN_IDLE_HTML;
      }, 1500);
      return;
    }
    if (!state.stream) return; // 鏡頭沒開
    playerTracker.startPicking();
  });

  frameEl?.addEventListener("click", (e) => {
    if (!playerTracker.isPicking()) return;
    const p = clientToVideoNorm(e.clientX, e.clientY);
    if (p) playerTracker.pickAt(p.x, p.y);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && playerTracker.isPicking()) playerTracker.cancelPicking();
  });
}

bootstrap();
