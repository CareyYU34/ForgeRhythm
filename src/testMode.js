/**
 * testMode.js
 *
 * 測試模式（網址加 ?test=1）：不開鏡頭，用鍵盤或「自動打」代替打擊，測「打擊之後」的所有東西。
 *
 * ═══ 接點 ═══
 *
 * 打擊從 hitRouter.route(side, zoneId, zoneSound) 進去 —— 跟 poseLoop 用同一個接點，
 * 後面的程式分不出是不是真的打擊。本模組取代的是「姿態迴圈」，所以自己有一條 rAF
 * （鏡頭那條在測試模式不會啟動），只負責產生打擊與更新面板，不做 HUD 的事。
 *
 * 測得到：歌曲（自由節奏／照譜打／分部）、節奏循環、位置對應、倒數、補音、音量、挑戰軌道。
 * 測不到：骨架追蹤、打擊判定、校準、選擇玩家、跟著身體畫的鼓組與打擊特效。
 *
 * ⚠ main.js 只在 ?test=1 時動態載入本檔；測試模式不寫打擊紀錄（見 main.js 的 hitReporter）。
 * ⚠ 聲音要等第一次點擊／按鍵才能啟動（瀏覽器限制）。啟動完才設 calibrationProfile，
 *   歌曲的就緒閘門會等它 → 先點歌也不會無聲開始。
 * ⚠ 按鍵看 e.code 不看 e.key：中文輸入法開著時 e.key 是 "Process"。
 */

import { midiRequiresKnee } from "./audioEngine.js";
import { DEFAULT_CALIBRATION_PROFILE } from "./poseEngine/calibrationProfile.js";
import { perfLog } from "./poseEngine/perfLog.js";

const HIT_KEYS = {
  KeyF: ["left", "front"],
  KeyJ: ["right", "front"],
  KeyD: ["left", "heel"],
  KeyK: ["right", "heel"],
};

const AUTO_MODES = [
  { id: "off", label: "自己打" },
  { id: "perfect", label: "照譜完美" },
  { id: "slow", label: "慢慢打" },
  { id: "random", label: "亂打" },
];

/**
 * 自由節奏「照譜完美」提早多少（秒）：fill 到時間前就排好補音，
 * 準時才打會變成「打晚一點」，提早一兩幀才會由這一下大聲響。
 */
const PERFECT_LEAD_SEC = 0.025;
/** 自由模式沒有譜，「照譜完美」改成固定間隔（秒，100 BPM） */
const FREE_STEADY_SEC = 0.6;
/** 慢慢打：約 1.1 秒一下，前後浮動 */
const slowGap = () => 0.95 + Math.random() * 0.3;
/** 亂打：忽快忽慢 */
const randomGap = () => 0.08 + Math.random() * 0.42;
/** 跳段後先聽這麼久才到段落開頭（秒） */
const SEEK_LEAD_SEC = 1;
/** 沒有段落的玩法，左右鍵跳幾秒 */
const SEEK_STEP_SEC = 10;
/** 影片時間一次跳超過這麼多（跳段、分頁在背景）→ 中間的音不補打 */
const TIME_JUMP_SEC = 0.5;

const STYLE = `
.test-panel{position:fixed;left:12px;bottom:12px;z-index:9999;max-width:min(340px,calc(100vw - 24px));
  box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #f0b429;
  background:rgba(20,20,24,.92);color:#f2f2f2;font:13px/1.5 system-ui,"Microsoft JhengHei",sans-serif}
.test-panel strong{color:#f0b429}
.test-panel p{margin:4px 0 0}
.test-panel .test-modes{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.test-panel button{font:inherit;padding:3px 9px;border-radius:5px;border:1px solid #666;background:transparent;color:inherit;cursor:pointer}
.test-panel button[aria-pressed="true"]{background:#f0b429;border-color:#f0b429;color:#1a1a1a}
.test-panel .test-keys{color:#b8b8b8;font-size:12px}`;

/**
 * @param {Object}   deps
 * @param {Object}   deps.state
 * @param {Object}   deps.audio          audioEngine（整個物件）
 * @param {Function} deps.route          hitRouter.route
 * @param {Object}   deps.zoneSound
 * @param {Function} deps.getSession     目前 active 的歌曲類 session（沒有 = null）
 * @param {Function} deps.getTransport
 * @param {Function} deps.getLimbMode    部位配對的實際生效值
 */
export function startTestMode({ state, audio, route, zoneSound, getSession, getTransport, getLimbMode }) {
  let auto = "off";
  let hits = 0;
  let message = "";
  let messageUntil = 0;
  let nextLeft = true;
  /** 慢慢打／亂打／固定間隔：下一下的時間（performance.now 秒） */
  let nextAutoAt = 0;
  /** 照譜完美：已經打到影片的哪一秒 */
  let playedTo = null;
  let playedSession = null;

  // ── 面板 ──
  const style = document.createElement("style");
  style.textContent = STYLE;
  document.head.appendChild(style);
  const panel = document.createElement("div");
  panel.className = "test-panel";
  panel.innerHTML = `<strong>測試模式</strong>（不記錄打擊）
    <p class="test-status"></p>
    <div class="test-modes"></div>
    <p class="test-keys">F／J 左右手　D／K 左右膝<br>A 換自動打法　←／→ 跳段</p>`;
  document.body.appendChild(panel);
  const statusEl = panel.querySelector(".test-status");
  const modesEl = panel.querySelector(".test-modes");
  const modeButtons = AUTO_MODES.map(({ id, label }) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", () => {
      setAuto(id);
      b.blur(); // 焦點留在按鈕上，空白鍵會再按一次
    });
    modesEl.appendChild(b);
    return [id, b];
  });

  function setAuto(id) {
    auto = id;
    nextAutoAt = 0;
    playedTo = null;
    for (const [bid, b] of modeButtons) b.setAttribute("aria-pressed", String(bid === id));
  }
  setAuto("off");

  function say(text) {
    message = text;
    messageUntil = performance.now() + 2000;
  }

  // ── 聲音啟動 ──
  let starting = false;
  async function startAudio() {
    if (starting) return;
    starting = true;
    try {
      await audio.initAudio();
      state.calibrationProfile = DEFAULT_CALIBRATION_PROFILE;
      perfLog.log("info", "testMode", "測試模式啟動：不開鏡頭，打擊來自鍵盤／自動打");
    } catch (e) {
      starting = false; // 下一次點擊再試
      perfLog.log("error", "testMode", `聲音啟動失敗：${e?.message ?? e}`);
      say("聲音啟動失敗，再點一次重試");
    }
  }
  document.addEventListener("pointerdown", startAudio, true);
  document.addEventListener("keydown", startAudio, true);

  // ── 打擊 ──
  function hit(side, zoneId) {
    if (!state.calibrationProfile) return; // 聲音還沒好
    hits++;
    route(side, zoneId, zoneSound);
  }

  /** 自動打的一下：左右手輪流；照譜打／分部有部位配對時，該用膝蓋的就用膝蓋 */
  function autoHit(session) {
    const side = nextLeft ? "left" : "right";
    nextLeft = !nextLeft;
    const limb = getLimbMode();
    const next = session?.getSequencer?.()?.peek(1)[0];
    const knee = next && (limb === "allKnee" || (limb === "standard" && midiRequiresKnee(next.midi)));
    hit(side, knee ? "heel" : "front");
  }

  /** 譜面上每一下的時間（秒，遞增）；自由節奏照段落的步驟，其餘照 onsetList */
  function targetsOf(session) {
    const form = session.getForm?.();
    if (form) return form.sections.flatMap((s) => s.steps.map((st) => st.time - PERFECT_LEAD_SEC));
    return (session.getChart?.()?.onsetList ?? []).map((o) => o.time / 1000);
  }
  let targets = [];

  function autoFrame(session, transport, nowSec) {
    if (auto === "off" || !state.calibrationProfile) return;
    // 有歌曲時只在真的播放中打（等待、前導倒數、暫停都不打）
    if (session && !(session.isPlaying() && transport?.isPlaying())) {
      playedTo = null;
      nextAutoAt = 0;
      return;
    }

    if (auto === "perfect" && session) {
      const t = transport.getCurrentTime();
      if (session !== playedSession || playedTo === null || t < playedTo || t - playedTo > TIME_JUMP_SEC) {
        playedSession = session;
        targets = targetsOf(session);
        // 剛開始播（第一幀）把開頭的音也算進來；跳過去的不補打
        playedTo = t < TIME_JUMP_SEC ? -Infinity : t;
      }
      for (const x of targets) if (x > playedTo && x <= t) autoHit(session);
      playedTo = t;
      return;
    }

    if (nowSec < nextAutoAt) return;
    if (nextAutoAt) autoHit(session);
    const gap = auto === "slow" ? slowGap() : auto === "random" ? randomGap() : FREE_STEADY_SEC;
    // 固定間隔從上一個預定時間往後加，不累積每幀的誤差；落後太多（分頁在背景）就重新起算
    nextAutoAt = nextAutoAt && nowSec - nextAutoAt < gap ? nextAutoAt + gap : nowSec + gap;
  }

  // ── 跳段 ──
  function jump(dir) {
    const session = getSession();
    const transport = getTransport();
    if (!session?.isPlaying() || !transport) return say("播放歌曲時才能跳段");
    if (session.isCountingIn?.()) return say("倒數完才能跳段");
    const t = transport.getCurrentTime();
    const sections = session.getForm?.()?.sections;
    let to = t + dir * SEEK_STEP_SEC;
    if (sections) {
      const at = t + SEEK_LEAD_SEC; // 剛跳完的位置 = 段落開頭前 SEEK_LEAD_SEC
      const starts = sections.map((s) => s.startSec);
      const start = dir > 0 ? starts.find((s) => s > at + 0.1) : starts.findLast((s) => s < at - 1.5);
      if (start === undefined && dir > 0) return say("已經是最後一段");
      to = (start ?? 0) - SEEK_LEAD_SEC;
    }
    const max = transport.getDuration() - 0.5;
    to = Math.max(0, max > 0 ? Math.min(to, max) : to);
    transport.seekTo(to);
    playedTo = to; // 從落點接著打：設成 null 會漏掉剛落地那一幀的音
  }

  document.addEventListener("keydown", (e) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target?.closest?.("input, select, textarea, [contenteditable]")) return;
    const key = HIT_KEYS[e.code];
    if (key) {
      e.preventDefault();
      // 真實遊玩時膝蓋觸發關著就不會響，這裡照樣
      if (key[1] === "heel" && !state.kneeTriggerEnabled) return say("膝蓋觸發關閉中（設定面板可開）");
      hit(...key);
    } else if (e.code === "KeyA") {
      e.preventDefault();
      setAuto(AUTO_MODES[(AUTO_MODES.findIndex((m) => m.id === auto) + 1) % AUTO_MODES.length].id);
    } else if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
      e.preventDefault();
      jump(e.code === "ArrowRight" ? 1 : -1);
    }
  });

  // ── 狀態文字 ──
  function statusText(session, transport) {
    if (performance.now() < messageUntil) return message;
    if (!state.calibrationProfile) return starting ? "聲音載入中…" : "點一下畫面或按任意鍵啟動聲音";
    if (!session) return `自由模式・已打 ${hits} 下`;
    if (!session.isPlaying()) return "準備中…";
    if (session.isCountingIn?.()) return "倒數中";
    const t = transport?.getCurrentTime() ?? 0;
    const form = session.getForm?.();
    const bar = form?.bars.findLast((b) => t >= b.startSec);
    const sec = form?.sections[form.sectionIndexAt(t)];
    const where = sec
      ? `第 ${bar.bar} 小節・${sec.kind === "fill" ? "fill" : `groove ${sec.groove}`}（${sec.startBar}–${sec.endBar}）・`
      : "";
    return `${where}${t.toFixed(1)} 秒・已打 ${hits} 下`;
  }

  function frame() {
    requestAnimationFrame(frame);
    const session = getSession();
    const transport = getTransport();
    autoFrame(session, transport, performance.now() / 1000);
    const text = statusText(session, transport);
    if (statusEl.textContent !== text) statusEl.textContent = text;
  }
  requestAnimationFrame(frame);
}
