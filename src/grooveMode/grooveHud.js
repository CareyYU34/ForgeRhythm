/**
 * grooveMode/grooveHud.js
 *
 * 職責：節奏循環的「畫面模塊」—— 疊在鏡頭畫面上的一張 canvas（#grooveHud，在影片之上、
 * 骨架 canvas 之下，所以骨架永遠畫在最上面）。三個模塊各自可在設定面板即時開關：
 *
 *   ① kit     鼓組：骨架兩側各兩片鈸、兩顆鼓（只是氣氛，不是一個聲音一個鼓件）。
 *             鈸類的音 → 隨機一片鈸亮起、晃動；鼓類 → 隨機一顆鼓亮起；大鼓 → 腳下地面一圈光波。
 *             每次閒置歸零後重新隨機一組（左右對稱，大小些微變化）。
 *   ② track   挑戰軌道：過門（畫面上叫「挑戰」）前一小節從底部出現，畫「過門所在那一小節
 *             （過門從小節頭開始 → 前一小節）＋過門＋下一小節第一擊（落點）」，落點打完就收起來。
 *             中央是打擊線，光柱往左移，碰到打擊線就是該打的時候；間距跟著手速（拍數 × 每拍幾毫秒）。
 *             附帶：軌道上方倒數「挑戰 N」、跟上時跳字（只誇不罵）、打完一段「挑戰完成！」。
 *   ③ energy  能量條：畫面右側。打擊集能量（只加不扣），集滿「能量爆發」BURST_MS：
 *             背景金色光暈、鼓組變金色、能量條變倒數計時。
 *
 * 關掉某個模塊 = 那個模塊的畫面與效果完全取消（已經在畫面上的也立刻清掉）：
 *   軌道關掉 → 打擊線上的粒子／光圈／震動、倒數、跳字、挑戰的能量加成都不出（能量照一般打擊算）；
 *   能量關掉 → 不累積、不爆發，進行中的爆發立刻收掉；鼓組關掉 → 鼓組動畫不排隊。
 *
 * ═══ 與 App 其他部分的關係（有衝突時以 App 為準）═══
 *
 *   · 只讀：每一擊由 freePlayRouter 的 onGrooveStep 告訴我們「這一擊發了什麼音、這一段剩下的譜」
 *     （grooveEngine.getSegmentPlan）。發聲、換段、選 groove 完全不受影響；不發任何聲音。
 *   · 骨架、打擊特效（hitEffects.js）、速度狀態標籤都是 App 原本的，這裡不畫、不改顏色。
 *   · 落點：下一段的 groove 要到換段那一擊才由 pickNext 決定，事先只知道它有沒有 crash（規則 6），
 *     沒 crash 時先畫成大鼓（每個 groove 第一擊幾乎都有大鼓），換段那一擊之後換成實際的音。
 *   · 軌道速度用自己量的「每拍幾毫秒」（groove 中的間隔 ÷ 拍數，取最近 TEMPO_SAMPLES 個中位數）。
 *     ⚠ 不用 tempoTracker 的手速：它不看譜，過門的 16 分會把手速拉高，軌道在過門中會跑錯。
 *   · 只在自由模式「節奏循環」、沒有歌曲／分部 session、鏡頭開著時顯示（main.js hudLoop 傳 active）。
 *
 * 每幀由 main.js 的 hudLoop 呼叫 frame()（不在 poseLoop 裡畫，兩條 rAF 迴圈分開）。
 */

import { MIDI_TO_SOUND_ID } from "../audioEngine.js";
import { GROOVE_RESET_MS } from "./freePlayRouter.js";
import { PALETTE } from "../poseEngine/palette.js";
import { perfLog } from "../poseEngine/perfLog.js";
import { t as tr } from "../i18n.js"; // 這個檔案裡 t 常當時間用，改名避免遮蔽

/** 畫面上對過門的稱呼 */
const TERM = "挑戰";
/** 軌道提早幾拍出現（過門所在小節開始前） */
const WARN_BEATS = 4;
const BAR_BEATS = 4;
/** 跟上的判定：實際間隔 ÷ 預期間隔 在 1 ± 這個值 */
const TOLERANCE = 0.2;
/** 每拍幾毫秒：取最近幾個 groove 間隔的中位數；少於 TEMPO_MIN 個不畫軌道 */
const TEMPO_SAMPLES = 8;
const TEMPO_MIN = 3;
/** 一個典型打擊間隔在軌道上的寬度（軌道寬的比例） */
const GAP_RATIO = 0.09;
/** 能量（只加不扣）：groove 跟上、挑戰中跟上、挑戰中沒跟上、打完一段挑戰 */
const ENERGY = { groove: 1.5, challenge: 6, challengeMiss: 1, clear: 8 };
const BURST_MS = 12000;
const HISTORY_MAX = 64;
/** 骨架位置的平滑（每幀往目標移動的比例） */
const BODY_EMA = 0.3;
/** 骨架暫時看不到時鼓組留在原位的時間（ms），後半段淡出 */
const KIT_HOLD_MS = 1500;

const FONT = '"Segoe UI","Microsoft JhengHei",system-ui,sans-serif';
const GOLD = PALETTE.crash;
const GOLD_HEX = "#ffd257";
const OK_HEX = "#3ddc97";
const KIT_LINE = [150, 168, 196];

// 鼓色：沿用歌曲模式（大鼓銅、小鼓青、Hi-Hat 霜藍），其餘鼓補上同一系的色
const DRUM_COLOR = {
  kick: "#c99a4d",
  kick_acoustic: "#c99a4d",
  snare: "#63ab8e",
  cross_stick: "#8fb5a6",
  hihat: "#7ea9c9",
  hihat_open: "#9cc2de",
  pedal: "#7ea9c9",
  ride: "#8f9fd0",
  ride_bell: "#b3bde6",
  crash: GOLD_HEX,
  crash2: GOLD_HEX,
  china: "#ffb347",
  splash: "#ffe08a",
  tom1: "#d98a6a",
  tom_hi_mid: "#cc7d62",
  tom2: "#c0705a",
  tom_low: "#b46651",
  floor: "#a85c48",
  snare2: "#63ab8e",
};
/** 一擊有多個音時用哪個音的顏色 */
const PRIORITY = ["crash", "crash2", "china", "splash", "snare", "snare2", "tom1", "tom_hi_mid", "tom2", "tom_low", "floor", "cross_stick", "kick", "kick_acoustic", "ride_bell", "ride", "hihat_open", "hihat", "pedal"];
const CYM_NOTES = new Set(["hihat", "hihat_open", "ride", "ride_bell", "crash", "crash2", "china", "splash"]);
const DRUM_NOTES = new Set(["snare", "snare2", "cross_stick", "tom1", "tom_hi_mid", "tom2", "tom_low", "floor"]);
const KICK_NOTES = new Set(["kick", "kick_acoustic"]);
const PRAISE = ["好！", "讚！", "漂亮！"];

const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const rand = (a, b) => a + Math.random() * (b - a);
const easeOutBack = (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2;
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const mainOf = (notes) => PRIORITY.find((p) => notes.some((n) => n.name === p)) ?? notes[0]?.name;
const colOf = (notes) => DRUM_COLOR[mainOf(notes)] ?? "#ccc";
/** 引擎的音（MIDI）→ 音名；不認得的丟掉 */
const toNames = (notes) =>
  notes.map((n) => ({ name: MIDI_TO_SOUND_ID[n.midi], ghost: !!n.ghost, flam: !!n.flam })).filter((n) => n.name);

/**
 * @param {Object}   deps
 * @param {HTMLCanvasElement} deps.canvas  疊在鏡頭畫面上、不鏡像的 canvas
 * @param {HTMLElement} [deps.shakeEl]     震動時位移的元素（camera-frame）
 * @param {Function} deps.getBody          () → { ls, rs, lh, rh }（畫面 CSS px，hip 可為 null）或 null
 */
export function createGrooveHud({ canvas, shakeEl, getBody }) {
  const ctx = canvas.getContext("2d");
  let W = 0, H = 0;
  /** 介面縮放：以約 1130×640 的畫面為 1（原本的設計尺寸），大螢幕依短邊比例放大（最多 3 倍），小畫面不縮。
   *  鼓組跟著骨架大小走，不用這個；軌道、能量條、字、特效的固定像素都乘上 u。 */
  let u = 1;
  new ResizeObserver(() => {
    const r = canvas.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    W = r.width;
    H = r.height;
    u = Math.max(1, Math.min(3, W / 1130, H / 640));
    canvas.width = Math.round(W * d);
    canvas.height = Math.round(H * d);
  }).observe(canvas);

  // 鼓組預設關（使用者 2026-12-22），要看再從設定面板打開
  const modules = { kit: false, track: true, energy: true };

  // ═══ 譜的時間軸：打過的（hist）＋這一段剩下的（引擎的 plan）＋落點 ═══
  // pos 是從閒置歸零後第一擊起算的拍位置；seg = 第幾段（每段最多一個過門，過門用 seg 當 id）
  let hist = [], seq = [], cur = 0;
  let runningPos = 0, segBase = 0, segIdx = 0;
  let lastHitMs = -Infinity, hitRate = null;
  /** 每拍幾毫秒（自己量，見檔頭）與量到的樣本 */
  let mpb = null, samples = [];
  /** 軌道上每拍幾 px 的密度（這一擊所屬 groove 每拍幾擊） */
  let gapDensity = 1;
  let marks = [], fillTally = null, streak = 0;
  const wins = new Map();

  // ═══ 遊戲感 ═══
  let trackAlpha = 0, lastWin = null, introId = null, introT = -1e9, lineFlash = -1e9;
  let shakeUntil = 0, shakeAmp = 0, shakeOn = false;
  const parts = [], rings = [], pops = [];
  let countText = "", countT = -1e9;

  // ═══ 能量 ═══
  let energy = 0, energyShown = 0, burstT = -1e9, gainT = -1e9, burstFlash = -1e9, goldK = 0;
  const bursting = (now) => modules.energy && now - burstT < BURST_MS;

  // ═══ 鼓組 ═══
  let kit = [], kickHit = null, kitQueue = [], body = null, bodySeenT = -1e9;

  /** 左右對稱擺：每個位置都放（右側座標，單位 = 骨架高 S），兩邊各一件；隨機的只有大小與傾斜。
   *  （原本隨機只放其中一兩件，畫面上看起來像缺了鼓） */
  function buildKit() {
    const cymSlots = [{ x: 0.46, y: 0.12 }, { x: 0.58, y: 0.34 }];
    const drumSlots = [{ x: 0.45, y: 0.6 }, { x: 0.52, y: 0.86 }];
    const cr = rand(0.08, 0.1), dr = rand(0.065, 0.08), tilt = rand(0.04, 0.12);
    kit = [];
    for (const sgn of [-1, 1]) {
      for (const p of cymSlots) kit.push({ type: "cym", x: sgn * p.x, y: p.y, r: cr * rand(0.92, 1.08), tilt: -sgn * tilt, hit: null });
      for (const p of drumSlots) kit.push({ type: "drum", x: sgn * p.x, y: p.y, r: dr * rand(0.92, 1.08), hit: null });
    }
    kickHit = null;
  }
  buildKit();

  function kitStrike(notes, at, v = 1) {
    if (!modules.kit) return;
    for (const n of notes) {
      const kind = KICK_NOTES.has(n.name) ? "kick" : CYM_NOTES.has(n.name) ? "cym" : DRUM_NOTES.has(n.name) ? "drum" : null;
      if (kind) kitQueue.push({ kind, at, v: n.ghost ? 0.4 * v : v });
    }
  }
  function fireKit(q) {
    if (q.kind === "kick") {
      kickHit = { t: q.at, v: q.v };
      return;
    }
    // 隨機挑一件；同一時間打到多個音時盡量挑不同件
    const pool = kit.filter((d) => d.type === q.kind);
    const fresh = pool.filter((d) => !d.hit || q.at - d.hit.t > 30);
    const list = fresh.length ? fresh : pool;
    const pick = list[Math.floor(Math.random() * list.length)];
    if (pick) pick.hit = { t: q.at, v: q.v };
  }

  // ═══ 時間軸 ═══

  function clearTimeline() {
    hist = [];
    seq = [];
    cur = 0;
    runningPos = 0;
    segBase = 0;
    lastHitMs = -Infinity;
    samples = [];
    mpb = null;
    marks = [];
    fillTally = null;
    streak = 0;
    wins.clear();
    lastWin = null;
    trackAlpha = 0;
    introId = null;
  }

  /** 打過的＋引擎給的這一段剩下的＋落點，接成一條 */
  function rebuild(plan) {
    const fresh = plan.fresh;
    const base = fresh ? runningPos : segBase;
    const seg = fresh ? segIdx + 1 : segIdx;
    const future = plan.hits.map((h) => ({
      pos: base + h.pos,
      seg,
      segBase: base,
      notes: toNames(h.notes),
      beats: h.beats,
      inFill: h.inFill,
      autos: h.autos.map((a) => ({ off: a.offsetBeats, notes: toNames(a.notes) })),
    }));
    const landPos = base + plan.landing.pos;
    future.push({
      placeholder: true,
      pos: landPos,
      seg: seg + 1,
      segBase: landPos,
      notes: [{ name: plan.landing.crash ? "crash" : "kick", ghost: false, flam: false }],
      beats: 1,
      inFill: false,
      autos: [],
    });
    seq = hist.concat(future);
    cur = hist.length;
    wins.clear();
  }

  /** 軌道範圍：過門所在那一小節（過門從小節頭開始 → 前一小節）＋過門＋下一段第一擊（落點） */
  function windowFor(id) {
    if (wins.has(id)) return wins.get(id);
    const fillFrom = seq.findIndex((h) => h.inFill && h.seg === id);
    let fillTo = fillFrom;
    while (seq[fillTo + 1]?.inFill && seq[fillTo + 1].seg === id) fillTo++;
    let w = null;
    if (fillFrom >= 0 && seq[fillTo + 1]) {
      const fp = seq[fillFrom].pos, b0 = seq[fillFrom].segBase;
      const bar = b0 + Math.floor((fp - b0) / BAR_BEATS + 1e-6) * BAR_BEATS;
      const startPos = Math.abs(fp - bar) < 1e-6 ? bar - BAR_BEATS : bar;
      let from = fillFrom;
      while (from > 0 && seq[from - 1].pos >= startPos - 1e-6) from--;
      w = { id, from, fillFrom, fillTo, landing: fillTo + 1, startPos, fillPos: fp };
    }
    wins.set(id, w);
    return w;
  }

  const tNext = (now) => Math.max(now, lastHitMs + seq[cur - 1].beats * mpb);
  const posNow = (now) => seq[cur].pos - (tNext(now) - now) / mpb;

  /** 目前要畫的軌道（剛打完的過門或下一個過門），沒有 → null */
  function activeWin(now) {
    if (!mpb || cur === 0 || !seq[cur] || now - lastHitMs > GROOVE_RESET_MS) return null;
    const pn = posNow(now);
    let prevId = null, nextId = null;
    for (let i = cur - 1; i >= 0; i--) {
      if (seq[i].inFill) {
        prevId = seq[i].seg;
        break;
      }
    }
    for (let i = cur; i < seq.length; i++) {
      if (seq[i].inFill) {
        nextId = seq[i].seg;
        break;
      }
    }
    for (const id of [prevId, nextId]) {
      if (id === null) continue;
      const w = windowFor(id);
      if (w && cur <= w.landing && w.startPos - pn <= WARN_BEATS + 1e-6) return w;
    }
    return null;
  }

  // ═══ 每一擊（freePlayRouter.onGrooveStep）═══

  function onStep(ev) {
    const now = ev.nowMs;
    if (ev.reset) {
      clearTimeline();
      buildKit();
    }
    if (ev.segStart) {
      segIdx++;
      segBase = runningPos;
    }
    // 這一擊在軌道範圍內嗎（用上一擊時排好的時間軸：seq[cur] 就是這一擊）
    const w = activeWin(now), idx = cur;
    const inWin = !!w && idx >= w.from && idx <= w.landing;

    // 判定上一個間隔（只用來誇獎與集能量，不顯示早晚）
    const prev = hist[hist.length - 1];
    const act = now - lastHitMs;
    let j = null;
    if (prev && mpb) {
      const exp = prev.beats * mpb;
      if (act <= Math.max(2000, exp * 3)) {
        const r = act / exp;
        j = { kind: Math.abs(r - 1) <= TOLERANCE ? "ok" : r < 1 ? "early" : "late", inFill: prev.inFill, seg: prev.seg };
      }
    }
    // 速度：只量 groove 的間隔（過門的 16 分不拿來量）
    if (prev && !prev.inFill && act <= GROOVE_RESET_MS) {
      samples.push(act / prev.beats);
      if (samples.length > TEMPO_SAMPLES) samples.shift();
    }
    mpb = samples.length >= TEMPO_MIN ? median(samples) : null;

    const entry = {
      pos: runningPos,
      seg: segIdx,
      segBase,
      notes: toNames(ev.notes),
      beats: ev.beats,
      inFill: ev.inFill,
      autos: ev.autos.map((a) => ({ off: a.offsetBeats, notes: toNames(a.notes) })),
    };
    hist.push(entry);
    if (hist.length > HISTORY_MAX) hist.shift();
    runningPos += ev.beats;
    if (j) {
      marks.push({ time: now, kind: j.kind, pos: entry.pos });
      if (marks.length > 40) marks.shift();
    }
    lastHitMs = now;
    hitRate = ev.rate;
    gapDensity = ev.hitDensity || 1;
    rebuild(ev.plan);

    // 鼓組：這一擊的音＋自動音（照 freePlayRouter 的排法：拍數比例 ÷ 手速）
    kitStrike(entry.notes, now);
    if (hitRate) {
      for (const a of ev.autos) kitStrike(toNames(a.notes), now + (a.offsetBeats / ev.beats / hitRate) * 1000);
    }

    if (j && j.inFill) {
      if (!fillTally || fillTally.seg !== j.seg) fillTally = { seg: j.seg, ok: 0 };
      if (j.kind === "ok") fillTally.ok++;
    }
    const isBurst = bursting(now);
    if (isBurst) burstFlash = now;
    // 軌道關掉時玩家看不到挑戰，能量照一般打擊算
    const chal = modules.track && j && (j.inFill || inWin);
    if (j && !isBurst) {
      addEnergy(now, chal ? (j.kind === "ok" ? ENERGY.challenge : ENERGY.challengeMiss) : j.kind === "ok" ? ENERGY.groove : 0);
    }
    if (inWin && modules.track) hitFx(entry, !j || j.kind === "ok", idx === w.landing);
    if (j) praise(j, inWin);
    if (j && j.inFill && !entry.inFill) summary(j.seg);
  }

  // ═══ 回饋（只誇不罵：跟上了才跳字，沒跟上什麼都不說）═══

  function praise(j, inWin) {
    if (j.kind !== "ok") {
      streak = 0;
      return;
    }
    streak++;
    if (!inWin || !modules.track) return;
    const T = trackBox();
    pops.length = 0;
    pops.push({
      text: streak >= 3 ? tr("連續 {n} 下！", { n: streak }) : tr(PRAISE[Math.floor(Math.random() * PRAISE.length)]),
      x: T.x + T.w - 110 * u,
      y: T.y0 - 26 * u,
      t: performance.now(),
      dur: 700,
      size: Math.max(22, Math.min(30 * u, W * 0.03)),
      color: OK_HEX,
    });
  }

  /** 打完一段挑戰（過門最後一擊之後的那一擊）：獎勵＋大字 */
  function summary(seg) {
    if (!fillTally || fillTally.seg !== seg) return;
    // 軌道關掉：挑戰對玩家不存在，不給完成獎勵、不跳字
    if (!modules.track) return;
    addEnergy(performance.now(), ENERGY.clear);
    const T = trackBox();
    const sub = [fillTally.ok ? tr("跟上 {n} 下", { n: fillTally.ok }) : "", modules.energy ? tr("能量 +{n}", { n: ENERGY.clear }) : ""].filter(Boolean).join("・");
    pops.length = 0;
    pops.push({
      text: tr(`${TERM}完成！`),
      sub,
      x: T.lineX,
      y: T.y0 + T.h * 0.5,
      t: performance.now(),
      dur: 1400,
      size: Math.max(28, Math.min(46 * u, W * 0.044)),
      color: GOLD_HEX,
    });
  }

  function addEnergy(now, x) {
    if (!modules.energy || x <= 0 || bursting(now)) return;
    energy = Math.min(100, energy + x);
    gainT = now;
    if (energy >= 100) {
      burstT = now;
      shake(500, 16);
      rings.push({ x: W / 2, y: H * 0.42, r0: 20 * u, r1: Math.max(W, H) * 0.8, w: 18 * u, col: GOLD_HEX, t: now, dur: 900 });
    }
  }

  function shake(ms, amp) {
    shakeUntil = performance.now() + ms;
    shakeAmp = amp * u;
  }

  // ═══ 歌曲時間軌道（歌曲模式「自由節奏」玩法，songMode/grooveSongPlayer.js）═══
  //
  // 與上面的自由模式時間軸是兩套：自由模式照玩家的手速排（拍位置 + 自己量的每拍毫秒），
  // 這裡照影片時間排 —— 每顆音在歌曲裡的秒數是固定的，光柱照音樂的拍子走。
  // 玩家照自己的速度打，不會被卡住；只有 fill 會判定跟上沒（只誇不罵，系統補的不扣分）。
  //
  // 範圍（一個挑戰）：fill 前一小節 ＋ fill ＋ 下一段第一擊（落點）。
  // 資料全部來自 songForm（buildSongForm 的輸出）；打擊結果由 grooveSongPlayer 的 hit/tick 回報。

  /** 目前的歌曲（null = 自由模式） */
  let song = null;

  /** 影片時間 → 歌曲的拍位置（第 1 小節第 1 拍 = 0；對拍後每小節長度不同，逐小節換算） */
  function songBeatAt(sec) {
    const bars = song.form.bars;
    if (sec <= bars[0].startSec) return (sec - bars[0].startSec) / ((bars[0].endSec - bars[0].startSec) / bars[0].beats);
    let beats = 0;
    for (const b of bars) {
      const bs = (b.endSec - b.startSec) / b.beats;
      if (sec < b.endSec) return beats + (sec - b.startSec) / bs;
      beats += b.beats;
    }
    const last = bars[bars.length - 1];
    return beats + (sec - last.endSec) / ((last.endSec - last.startSec) / last.beats);
  }
  function songBeatSec(sec) {
    const bars = song.form.bars;
    const b = bars.find((x) => sec >= x.startSec && sec < x.endSec) ?? bars[sec < bars[0].startSec ? 0 : bars.length - 1];
    return (b.endSec - b.startSec) / b.beats;
  }

  function setSong(form) {
    const sections = form.sections;
    const items = new Map(); // "si:k" → 項目
    const all = [];
    sections.forEach((sec, si) =>
      sec.steps.forEach((st, k) => {
        const it = { si, k, time: st.time, notes: toNames(st.notes), fill: sec.kind === "fill", status: null };
        items.set(`${si}:${k}`, it);
        all.push(it);
      }),
    );
    const challenges = [];
    sections.forEach((sec, si) => {
      if (sec.kind !== "fill") return;
      const prevBar = form.bars[sec.startBar - 2];
      const from = prevBar ? prevBar.startSec : sec.startSec;
      const next = sections[si + 1];
      const landing = next ? items.get(`${si + 1}:0`) : null;
      const end = landing ? landing.time : sec.endSec;
      challenges.push({
        si,
        from,
        fillStart: sec.startSec,
        fillEnd: sec.endSec,
        end,
        landing,
        items: all.filter((it) => it.time >= from - 1e-6 && it.time <= end + 1e-6),
        tally: { ok: 0, hit: 0 },
        done: false,
      });
    });
    song = { form, items, all, challenges, active: null };
    introId = null;
    trackAlpha = 0;
    countText = "";
    pops.length = 0;
  }

  function clearSong() {
    song = null;
    trackAlpha = 0;
    introId = null;
    countText = "";
    pops.length = 0;
  }

  /** 影片時間落在哪個挑戰的範圍（前一小節開始 ～ 落點之後一點點）；沒有 → null */
  function songWin(sec) {
    return song.challenges.find((c) => sec >= c.from - 0.05 && sec <= c.end + 0.4) ?? null;
  }

  /** 這一擊跟某顆譜上的音對得上嗎（±TOLERANCE 拍） */
  function nearStep(sec, steps) {
    const tol = TOLERANCE * songBeatSec(sec);
    return steps.some((st) => Math.abs(st.time - sec) <= tol);
  }

  /**
   * grooveSongPlayer.hit 的結果（每次打擊）。
   * groove 段：跟得上音樂（打在譜上某顆附近）才集一般能量，不判定、不跳字。
   * fill 段：打到的那顆 → 準（±TOLERANCE 拍）= 綠色＋誇獎＋挑戰能量；不準 = 白點、少量能量。
   */
  function onSongHit(res, sec) {
    if (!song || !res) return;
    const now = performance.now();
    const notes = toNames(res.notes ?? []);
    kitStrike(notes, now);
    const isBurst = bursting(now);
    if (isBurst) burstFlash = now;
    const w = songWin(sec);
    if (res.kind === "fill") {
      const it = song.items.get(`${res.sectionIndex}:${res.stepIndex}`);
      if (!it) return;
      const ok = Math.abs(it.time - sec) <= TOLERANCE * songBeatSec(sec);
      it.status = ok ? "ok" : "hit";
      const c = song.challenges.find((x) => x.si === res.sectionIndex);
      if (c) c.tally[ok ? "ok" : "hit"]++;
      if (!isBurst) addEnergy(now, modules.track ? (ok ? ENERGY.challenge : ENERGY.challengeMiss) : ok ? ENERGY.groove : 0);
      if (modules.track && w) {
        hitFx({ notes: it.notes }, ok, false);
        praise({ kind: ok ? "ok" : "late" }, true);
      }
      return;
    }
    if (res.kind === "groove" || res.kind === "loop") {
      const sec0 = song.form.sections[res.sectionIndex];
      const ok = sec0 ? nearStep(sec, sec0.steps) : false;
      if (ok && !isBurst) addEnergy(now, ENERGY.groove);
      // 落點（挑戰後下一段第一擊）：打到就算完成這次挑戰的收尾，照舊炸一下
      if (modules.track && w && w.landing && res.sectionIndex === w.landing.si && res.stepIndex === 0) {
        hitFx({ notes: w.landing.notes }, true, true);
      } else if (modules.track && w) {
        hitFx({ notes }, ok, false);
      }
    }
  }

  /** grooveSongPlayer.tick 回報的系統補音（畫面上記成「補」，不扣分、不集能量） */
  function onSongAuto(list) {
    if (!song) return;
    for (const a of list ?? []) {
      const it = song.items.get(`${a.sectionIndex}:${a.stepIndex}`);
      if (!it || it.status) continue;
      it.status = "auto";
      kitStrike(it.notes, performance.now() + Math.max(0, (a.time - (song.lastSec ?? a.time)) * 1000), 0.4);
    }
  }

  /** fill 結束（時間過了 fill 最後）→ 挑戰完成：獎勵＋大字。只報跟上幾下，不提系統補了幾下。 */
  function songSummary(c) {
    c.done = true;
    if (!modules.track) return;
    addEnergy(performance.now(), ENERGY.clear);
    const T = trackBox();
    const sub = [c.tally.ok ? tr("跟上 {n} 下", { n: c.tally.ok }) : c.tally.hit ? tr("打了 {n} 下", { n: c.tally.hit }) : "", modules.energy ? tr("能量 +{n}", { n: ENERGY.clear }) : ""]
      .filter(Boolean)
      .join("・");
    pops.length = 0;
    pops.push({
      text: tr(`${TERM}完成！`),
      sub,
      x: T.lineX,
      y: T.y0 + T.h * 0.5,
      t: performance.now(),
      dur: 1400,
      size: Math.max(28, Math.min(46 * u, W * 0.044)),
      color: GOLD_HEX,
    });
  }

  // ═══ 畫面 ═══

  /** 底部軌道（同歌曲模式 .song-block：寬 min(92%,1040px)、離底 4%） */
  function trackBox() {
    const w = Math.min(W * 0.92, 1040 * u), h = Math.min(132 * u, H * 0.26), x = (W - w) / 2, y0 = H - H * 0.04 - h;
    return { x, w, h, y0, y: y0 + h / 2, lineX: x + w / 2 };
  }

  function rrect(x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, Math.max(0, r));
    else ctx.rect(x, y, w, h);
  }

  function burst(x, y, col, n, speed, size, up = false) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = speed * (0.4 + Math.random() * 0.8);
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * 0.3, life: 1, decay: 1.4 + Math.random(), col, size: size * (0.6 + Math.random() * 0.7), up });
    }
  }

  /** 打到軌道上的音符：在打擊線上炸開（跟上 = 大、彩色；沒跟上 = 小小一團，不扣分感） */
  function hitFx(h, ok, land) {
    const T = trackBox(), col = colOf(h.notes), big = land || h.notes.some((n) => n.name === "crash");
    const now = performance.now();
    lineFlash = now;
    burst(T.lineX, T.y, col, ok ? 22 : 8, (ok ? 420 : 220) * u, (ok ? 5 : 3.5) * u);
    if (ok) burst(T.lineX, T.y, "#ffffff", 6, 300 * u, 3 * u);
    rings.push({ x: T.lineX, y: T.y, r0: 18 * u, r1: (ok ? 70 : 40) * u, w: (ok ? 6 : 3) * u, col, t: now, dur: 380 });
    if (big) {
      burst(T.lineX, T.y, GOLD_HEX, 46, 620 * u, 6 * u);
      rings.push({ x: T.lineX, y: T.y, r0: 30 * u, r1: T.h * 0.75, w: 6 * u, col: GOLD_HEX, t: now, dur: 650 });
      shake(260, 9);
    }
  }

  function drawParticles(now, dt) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = parts.length - 1; i >= 0; i--) {
      const q = parts[i];
      q.life -= q.decay * dt;
      if (q.life <= 0) {
        parts.splice(i, 1);
        continue;
      }
      if (!q.up) q.vy += 900 * u * dt;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      ctx.fillStyle = q.col;
      ctx.globalAlpha = q.life;
      ctx.beginPath();
      ctx.arc(q.x, q.y, q.size * q.life, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i], age = (now - r.t) / r.dur;
      if (age >= 1) {
        rings.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = 1 - age;
      ctx.strokeStyle = r.col;
      ctx.lineWidth = r.w * (1 - age);
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * (1 - (1 - age) ** 3), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 骨架位置（畫面 px）：中心 x、骨架頂端 y、骨架高 S（比例同示範：肩在 0.3S、髖在 0.62S、肩寬 0.26S） */
  function updateBody(now) {
    const b = getBody?.();
    if (!b) {
      // 肩膀偶爾一兩幀看不到（低頭、手擋住）不要整組消失：沿用上次位置 KIT_HOLD_MS，最後一段淡出
      if (body && now - bodySeenT > KIT_HOLD_MS) body = null;
      return;
    }
    bodySeenT = now;
    const sx = (b.ls.x + b.rs.x) / 2, sy = (b.ls.y + b.rs.y) / 2;
    let S = Math.hypot(b.ls.x - b.rs.x, b.ls.y - b.rs.y) / 0.26;
    if (b.lh && b.rh) {
      const hx = (b.lh.x + b.rh.x) / 2, hy = (b.lh.y + b.rh.y) / 2;
      S = Math.max(S, Math.hypot(sx - hx, sy - hy) / 0.32);
    }
    const target = { cx: sx, top: sy - 0.3 * S, S };
    body = body ? { cx: body.cx + (target.cx - body.cx) * BODY_EMA, top: body.top + (target.top - body.top) * BODY_EMA, S: body.S + (target.S - body.S) * BODY_EMA } : target;
  }

  /**
   * 鼓組實際畫的位置（畫面 px）。理想位置跟著骨架（cx ± x·S、top + y·S），但玩家離鏡頭近（半身、S 很大）
   * 或站在畫面邊時理想位置會跑出畫面（看起來像少了幾件），所以收進可畫範圍：
   *   · 尺寸：鼓件大小用 k = min(S, 畫面放得下整組的大小)，不跟著過大的 S 一起變大
   *   · 垂直：整組一起平移進範圍；放不下才整組等比壓扁（鼓件跟著縮），上下順序不變
   *   · 水平：每件各自夾在左右邊界內（貼邊時可能蓋到身體，但不會不見）
   * 範圍避開右側能量條與底部挑戰軌道的位置（模塊開著時；軌道沒出現時也讓出來，免得軌道一出現就蓋掉鼓）。
   */
  function kitLayout() {
    const { cx, top, S } = body;
    const m = 12 * u;
    const xMin = m, xMax = W - m - (modules.energy ? 64 * u : 0);
    const yMin = m, yMax = (modules.track ? trackBox().y0 : H) - m;
    const k = Math.max(1, Math.min(S, (xMax - xMin) / 1.4, (yMax - yMin) / 0.9));
    // 鈸：橢圓會傾斜晃動，上下各約 0.6r；鼓：鼓面在上 0.3r、鼓身往下到 r
    const ext = (d, r) => (d.type === "cym" ? [0.6 * r, 0.6 * r] : [0.3 * r + 3, r]);
    const pieces = kit.map((d) => ({ d, x: cx + d.x * S, y: top + d.y * S, r: d.r * k }));
    if (pieces.length) {
      let lo = Infinity, hi = -Infinity;
      for (const p of pieces) {
        const [a, b] = ext(p.d, p.r);
        lo = Math.min(lo, p.y - a);
        hi = Math.max(hi, p.y + b);
      }
      if (hi - lo <= yMax - yMin) {
        const dy = lo < yMin ? yMin - lo : hi > yMax ? yMax - hi : 0;
        for (const p of pieces) p.y += dy;
      } else {
        // 放不下：只壓縮各件之間的間距（鼓件大小不變）；連最大一件的上下都放不下才把鼓件縮小
        let a = 0, b = 0, cLo = Infinity, cHi = -Infinity;
        const measure = () => {
          a = b = 0;
          for (const p of pieces) {
            const [t, d] = ext(p.d, p.r);
            a = Math.max(a, t);
            b = Math.max(b, d);
          }
        };
        measure();
        if (a + b > yMax - yMin) {
          const g = (yMax - yMin) / (a + b);
          for (const p of pieces) p.r *= g;
          measure();
        }
        for (const p of pieces) {
          cLo = Math.min(cLo, p.y);
          cHi = Math.max(cHi, p.y);
        }
        const room = Math.max(0, yMax - b - (yMin + a));
        for (const p of pieces) p.y = yMin + a + (cHi > cLo ? ((p.y - cLo) / (cHi - cLo)) * room : room / 2);
      }
      for (const p of pieces) p.x = Math.max(xMin + p.r, Math.min(xMax - p.r, p.x));
    }
    const rx = Math.min(0.3 * k, (xMax - xMin) / 2), ry = 0.035 * k;
    const kick = {
      x: Math.max(xMin + rx, Math.min(xMax - rx, cx)),
      y: Math.max(yMin + ry, Math.min(top + 1.03 * S, yMax - ry)),
      rx,
      ry,
    };
    return { k, pieces, kick };
  }

  function drawKit(now) {
    for (let i = kitQueue.length - 1; i >= 0; i--) {
      if (kitQueue[i].at <= now) {
        fireKit(kitQueue[i]);
        kitQueue.splice(i, 1);
      }
    }
    if (!body || body.S < 20) return;
    const L = kitLayout();
    const lw = Math.max(1.2, L.k * 0.0045);
    ctx.save();
    const gone = now - bodySeenT - KIT_HOLD_MS / 2;
    if (gone > 0) ctx.globalAlpha = Math.max(0, 1 - gone / (KIT_HOLD_MS / 2));
    ctx.lineJoin = ctx.lineCap = "round";
    // 大鼓：腳下地面一圈光波（腳在畫面外時貼著畫面下緣）
    {
      const { x, y, rx, ry } = L.kick;
      const age = kickHit ? (now - kickHit.t) / 1000 : 9, fl = Math.max(0, 1 - age / 0.35) * (kickHit ? kickHit.v : 0);
      ctx.lineWidth = lw;
      ctx.strokeStyle = rgba(KIT_LINE, 0.18);
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      if (fl > 0) {
        const k = 1 + 0.6 * (1 - fl);
        ctx.shadowColor = rgba(GOLD, 1);
        ctx.shadowBlur = 18;
        ctx.strokeStyle = rgba(GOLD, 0.8 * fl);
        ctx.lineWidth = lw * 2;
        ctx.beginPath();
        ctx.ellipse(x, y, rx * k, ry * k, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
    }
    for (const { d, x, y, r } of L.pieces) {
      const age = d.hit ? (now - d.hit.t) / 1000 : 9, fl = Math.max(0, 1 - age / 0.22) * (d.hit ? d.hit.v : 0);
      const hot = d.type === "cym" ? GOLD : [255, 255, 255];
      const base = goldK > 0 ? KIT_LINE.map((v, i) => Math.round(v + (GOLD[i] - v) * goldK)) : KIT_LINE;
      const c = base.map((v, i) => Math.round(v + (hot[i] - v) * fl));
      ctx.lineWidth = lw * (1 + fl);
      ctx.strokeStyle = rgba(c, 0.32 + 0.6 * fl);
      ctx.shadowColor = rgba(c, 1);
      ctx.shadowBlur = 20 * fl;
      if (d.type === "cym") {
        const wob = d.hit ? Math.sin(age * 26) * Math.exp(-age * 5) * 0.3 * d.hit.v : 0;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(d.tilt + wob);
        ctx.beginPath();
        ctx.ellipse(0, 0, r, r * 0.16, 0, 0, Math.PI * 2);
        ctx.stroke();
        if (fl > 0) {
          ctx.fillStyle = rgba(c, 0.25 * fl);
          ctx.fill();
        }
        ctx.restore();
      } else {
        const ry = r * 0.3, h = r * 0.7, b = 2.5 * fl;
        ctx.beginPath();
        ctx.ellipse(x, y - b, r, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        if (fl > 0) {
          ctx.fillStyle = rgba(c, 0.25 * fl);
          ctx.fill();
        }
        const a0 = ctx.globalAlpha;
        ctx.globalAlpha = a0 * 0.6;
        ctx.beginPath();
        ctx.moveTo(x - r, y);
        ctx.lineTo(x - r, y + h);
        ctx.ellipse(x, y + h, r, ry, 0, Math.PI, 0, true);
        ctx.lineTo(x + r, y);
        ctx.stroke();
        ctx.globalAlpha = a0;
      }
    }
    ctx.restore();
  }

  function drawTrack(now, w, alpha) {
    const T0 = trackBox(), p = T0.w * GAP_RATIO * gapDensity, anchor = seq[cur].pos, tn = tNext(now);
    // 進場：從下面彈上來＋一下白光
    const it = Math.min(1, (now - introT) / 380), slide = (1 - easeOutBack(it)) * 70 * u;
    const T = { ...T0, y0: T0.y0 + slide, y: T0.y + slide };
    const xOf = (pos) => T.lineX + ((tn - now) / mpb + (pos - anchor)) * p;
    const last = seq[w.fillTo];
    const pn = posNow(now), beatPulse = Math.max(0, 1 - (pn - Math.floor(pn + 1e-6)) / 0.4);
    const small = Math.max(13, Math.min(16 * u, H * 0.022));
    ctx.save();
    ctx.globalAlpha = alpha;
    // 外框：跟著拍子發光
    rrect(T.x, T.y0, T.w, T.h, 10 * u);
    ctx.fillStyle = "rgba(0,0,0,.6)";
    ctx.fill();
    ctx.shadowColor = GOLD_HEX;
    ctx.shadowBlur = 10 + 16 * beatPulse;
    ctx.strokeStyle = `rgba(255,210,87,${0.35 + 0.45 * beatPulse})`;
    ctx.lineWidth = 2 * u;
    ctx.stroke();
    ctx.shadowBlur = 0;
    rrect(T.x, T.y0, T.w, T.h, 10 * u);
    ctx.clip();
    // 過門那一段底色
    const x0 = xOf(w.fillPos), x1 = xOf(last.pos + last.beats);
    const lg = ctx.createLinearGradient(0, T.y0, 0, T.y0 + T.h);
    lg.addColorStop(0, "rgba(255,210,87,.20)");
    lg.addColorStop(1, "rgba(255,138,31,.08)");
    ctx.fillStyle = lg;
    ctx.fillRect(x0, T.y0, x1 - x0, T.h);
    // 拍線（小節線粗一點；小節從段頭算）
    const b0 = seq[w.fillFrom].segBase;
    for (let q = Math.ceil(w.startPos - 1e-6); q <= Math.ceil(last.pos + last.beats - 1e-6); q++) {
      const x = xOf(q);
      if (x < T.x || x > T.x + T.w) continue;
      const bar = Math.abs(((q - b0) % BAR_BEATS + BAR_BEATS) % BAR_BEATS) < 1e-6;
      ctx.fillStyle = bar ? "rgba(255,255,255,.3)" : "rgba(255,255,255,.1)";
      ctx.fillRect(x - (bar ? 1 : 0.5) * u, T.y0, (bar ? 2 : 1) * u, T.h);
    }
    ctx.font = `800 ${small}px ${FONT}`;
    ctx.fillStyle = GOLD_HEX;
    ctx.fillText(tr(TERM), Math.max(x0 + 8 * u, T.x + 8 * u), T.y0 + small + 6 * u);
    // 已打的：跟上的留綠點，沒跟上的留淡白點
    const fromPos = seq[w.from].pos, landPos = seq[w.landing].pos;
    for (const m of marks) {
      if (m.pos < fromPos - 1e-6 || m.pos > landPos + 1e-6) continue;
      const x = T.lineX + ((m.time - now) / mpb) * p;
      if (x < T.x - 20 * u) continue;
      ctx.fillStyle = m.kind === "ok" ? OK_HEX : "rgba(255,255,255,.3)";
      ctx.beginPath();
      ctx.arc(x, T.y, (m.kind === "ok" ? 6 : 4) * u, 0, Math.PI * 2);
      ctx.fill();
    }
    // 打擊線：每拍輕輕一跳，打下去閃一下；下一擊快到時染上它的顏色
    const nx = cur >= w.from && cur <= w.landing ? xOf(seq[cur].pos) : Infinity;
    const near = Math.max(0, 1 - Math.max(0, nx - T.lineX) / p);
    const fl = Math.max(0, 1 - (now - lineFlash) / 180);
    const lc = near > 0 ? colOf(seq[cur].notes) : "#e9e6dc";
    ctx.shadowColor = lc;
    ctx.shadowBlur = 12 + 20 * Math.max(near, fl);
    ctx.fillStyle = fl > 0 ? "#ffffff" : lc;
    const lw = (3 + 3 * beatPulse + 8 * fl) * u;
    ctx.fillRect(T.lineX - lw / 2, T.y0, lw, T.h);
    ctx.shadowBlur = 0;
    // 打擊點：不放字，用直立的光柱 —— 光柱和打擊線疊在一起的那一刻就是打的時候。
    //   顏色 = 鼓；過門的光柱高、groove 的矮而淡；落點是貫穿整條軌道的最高光柱＋黃框。越接近越亮。
    const laneH = T.h - 16 * u;
    for (let i = w.landing; i >= Math.max(cur, w.from); i--) {
      const h = seq[i], x = xOf(h.pos);
      if (x > T.x + T.w + 40) continue;
      const land = i === w.landing, isNext = i === cur, col = colOf(h.notes), ghost = h.notes.every((n) => n.ghost);
      const c = Math.max(0, Math.min(1, 1 - (x - T.lineX) / (1.5 * p)));
      const pop = Math.min(1, Math.max(0, (now - introT - (i - w.from) * 40) / 220));
      const e = easeOutBack(pop);
      if (e <= 0) continue;
      const hh = laneH * (land ? 1 : h.inFill ? (ghost ? 0.42 : 0.72) : 0.34) * e;
      const bw = (land ? 16 : h.inFill ? 12 : 7) * u;
      ctx.globalAlpha = alpha * (h.inFill || land ? 0.75 + 0.25 * c : 0.55);
      if (!land) {
        for (const a of h.autos) {
          ctx.fillStyle = colOf(a.notes);
          ctx.beginPath();
          ctx.arc(xOf(h.pos + a.off), T.y, 3.5 * u, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.shadowColor = col;
      ctx.shadowBlur = h.inFill || land ? 8 + 22 * c + (isNext ? 10 : 0) : 0;
      ctx.fillStyle = col;
      rrect(x - bw / 2, T.y - hh / 2, bw, hh, bw / 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      // 光柱中心一條白芯：對準打擊線用
      ctx.fillStyle = `rgba(255,255,255,${0.5 + 0.5 * c})`;
      ctx.fillRect(x - u, T.y - hh / 2 + bw / 2, 2 * u, Math.max(0, hh - bw));
      if (h.notes.some((n) => n.flam)) {
        ctx.fillStyle = col;
        rrect(x - bw - 7 * u, T.y - hh * 0.25, 5 * u, hh * 0.5, 2.5 * u);
        ctx.fill();
      }
      if (land) {
        ctx.strokeStyle = GOLD_HEX;
        ctx.lineWidth = 2 * u;
        ctx.shadowColor = GOLD_HEX;
        ctx.shadowBlur = 10 + 8 * beatPulse;
        rrect(x - bw / 2 - 6 * u, T.y - hh / 2 - 2 * u, bw + 12 * u, hh + 4 * u, (bw + 12 * u) / 2);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
    }
    ctx.globalAlpha = alpha;
    // 落下的打擊記號：下一擊的間隔裡從軌道上緣加速落下，碰到光柱 = 該打的時候；打晚了停在光柱上輕輕閃
    if (cur >= w.from && cur <= w.landing && cur > 0) {
      const iv = seq[cur - 1].beats * mpb, left = lastHitMs + iv - now;
      const prog = Math.max(0, Math.min(1, 1 - left / iv)), drop = prog * prog;
      const col = colOf(seq[cur].notes), nh = laneH * (cur === w.landing ? 1 : seq[cur].inFill ? 0.72 : 0.34);
      const yTop = T.y0 + 4 * u, yHit = T.y - nh / 2 - 4 * u, yy = yTop + (yHit - yTop) * drop;
      const wait = prog >= 1 ? 0.6 + 0.4 * Math.sin(now / 70) : 1;
      ctx.globalAlpha = alpha * (0.35 + 0.65 * prog) * wait;
      ctx.fillStyle = col;
      ctx.shadowColor = col;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(T.lineX - 11 * u, yy - 12 * u);
      ctx.lineTo(T.lineX + 11 * u, yy - 12 * u);
      ctx.lineTo(T.lineX, yy);
      ctx.closePath();
      ctx.fill();
      if (prog > 0.2 && prog < 1) {
        ctx.globalAlpha *= 0.35;
        ctx.fillRect(T.lineX - 2 * u, Math.max(yTop, yy - (12 + 26 * prog) * u), 4 * u, 26 * prog * u);
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = alpha;
    }
    // 進場白光＋橫掃的「挑戰來了！」
    const fa = Math.max(0, 0.55 * (1 - (now - introT) / 420));
    if (fa > 0) {
      ctx.globalAlpha = fa;
      ctx.fillStyle = "#fff";
      ctx.fillRect(T.x, T.y0, T.w, T.h);
    }
    const bt = (now - introT) / 1100;
    if (bt < 1) {
      const e = bt < 0.25 ? easeOutBack(bt / 0.25) : 1, fade = bt > 0.7 ? 1 - (bt - 0.7) / 0.3 : 1;
      const bx = T.x + T.w * (0.15 + 0.35 * Math.min(1, bt / 0.25)) + bt * 60 * u;
      ctx.globalAlpha = alpha * fade;
      ctx.font = `900 ${Math.max(1, Math.round(T.h * 0.34 * e))}px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.shadowColor = "#ff8a1f";
      ctx.shadowBlur = 24;
      ctx.fillStyle = GOLD_HEX;
      ctx.fillText(tr(`${TERM}來了！`), bx, T.y);
    }
    ctx.restore();
  }

  /** 軌道正上方的倒數「挑戰 N」（以拍為單位，跟著節奏跳），開始打過門就收掉 */
  function drawCount(now, w, songText) {
    const beatsTo = w ? w.fillPos - posNow(now) : 0;
    const n = songText !== undefined ? songText : w && beatsTo > 0.01 ? String(Math.ceil(beatsTo - 1e-6)) : "";
    if (n !== countText) {
      countText = n;
      countT = now;
    }
    if (!n) return;
    const T = trackBox(), tick = Math.min(1, (now - countT) / 250), k = 1 + 0.35 * (1 - easeOutBack(tick));
    const word = Math.max(18, Math.min(26 * u, H * 0.034)), num = Math.round(word * 1.7 * k);
    ctx.save();
    ctx.textBaseline = "alphabetic";
    ctx.shadowColor = "rgba(0,0,0,.85)";
    ctx.shadowBlur = 12;
    ctx.font = `800 ${word}px ${FONT}`;
    const ww = ctx.measureText(tr(TERM)).width;
    ctx.font = `900 ${num}px ${FONT}`;
    const nw = ctx.measureText(n).width;
    const x = T.x + 110 * u - (ww + 10 * u + nw) / 2, y = T.y0 - 8 * u;
    ctx.font = `800 ${word}px ${FONT}`;
    ctx.fillStyle = GOLD_HEX;
    ctx.fillText(tr(TERM), x, y);
    ctx.font = `900 ${num}px ${FONT}`;
    ctx.fillStyle = "#fff";
    ctx.fillText(n, x + ww + 10 * u, y);
    ctx.restore();
  }

  /**
   * 歌曲時間的挑戰軌道：外觀同自由模式（drawTrack），位置改照影片時間。
   * 打擊線 = 現在；右邊是還沒到的音，照音樂的拍子往左移，每拍固定寬（軌道寬的 1/8 → 左右各看到 4 拍）。
   * 光柱：fill 高、groove 矮而淡、落點最高＋金框。響過的 fill 音留點：準 = 綠、不準 = 白、系統補 = 空心淡圈。
   */
  function drawSongTrack(now, sec, c, alpha) {
    const T0 = trackBox();
    const it0 = Math.min(1, (now - introT) / 380), slide = (1 - easeOutBack(it0)) * 70 * u;
    const T = { ...T0, y0: T0.y0 + slide, y: T0.y + slide };
    const pxBeat = T.w / 8, bNow = songBeatAt(sec);
    const xOf = (t) => T.lineX + (songBeatAt(t) - bNow) * pxBeat;
    const beatPulse = Math.max(0, 1 - (bNow - Math.floor(bNow + 1e-6)) / 0.4);
    const small = Math.max(13, Math.min(16 * u, H * 0.022));
    ctx.save();
    ctx.globalAlpha = alpha;
    rrect(T.x, T.y0, T.w, T.h, 10 * u);
    ctx.fillStyle = "rgba(0,0,0,.6)";
    ctx.fill();
    ctx.shadowColor = GOLD_HEX;
    ctx.shadowBlur = 10 + 16 * beatPulse;
    ctx.strokeStyle = `rgba(255,210,87,${0.35 + 0.45 * beatPulse})`;
    ctx.lineWidth = 2 * u;
    ctx.stroke();
    ctx.shadowBlur = 0;
    rrect(T.x, T.y0, T.w, T.h, 10 * u);
    ctx.clip();
    // fill 那一段底色
    const x0 = xOf(c.fillStart), x1 = xOf(c.fillEnd);
    const lg = ctx.createLinearGradient(0, T.y0, 0, T.y0 + T.h);
    lg.addColorStop(0, "rgba(255,210,87,.20)");
    lg.addColorStop(1, "rgba(255,138,31,.08)");
    ctx.fillStyle = lg;
    ctx.fillRect(x0, T.y0, x1 - x0, T.h);
    // 拍線（小節線粗一點）
    const bFrom = Math.ceil(songBeatAt(c.from) - 1e-6), bTo = Math.ceil(songBeatAt(c.end) + 1e-6);
    const beatsPerBar = song.form.bars[0].beats;
    for (let q = bFrom; q <= bTo; q++) {
      const x = T.lineX + (q - bNow) * pxBeat;
      if (x < T.x || x > T.x + T.w) continue;
      const bar = q % beatsPerBar === 0;
      ctx.fillStyle = bar ? "rgba(255,255,255,.3)" : "rgba(255,255,255,.1)";
      ctx.fillRect(x - (bar ? 1 : 0.5) * u, T.y0, (bar ? 2 : 1) * u, T.h);
    }
    ctx.font = `800 ${small}px ${FONT}`;
    ctx.fillStyle = GOLD_HEX;
    ctx.fillText(tr(TERM), Math.max(x0 + 8 * u, T.x + 8 * u), T.y0 + small + 6 * u);
    // 響過的 fill 音：準 = 綠點、不準 = 白點、系統補 = 空心淡圈
    for (const it of c.items) {
      if (!it.fill || !it.status) continue;
      const x = xOf(it.time);
      if (x < T.x - 20 * u || x > T.x + T.w + 20 * u) continue;
      ctx.beginPath();
      if (it.status === "auto") {
        ctx.strokeStyle = "rgba(255,255,255,.28)";
        ctx.lineWidth = 1.5 * u;
        ctx.arc(x, T.y, 4 * u, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.fillStyle = it.status === "ok" ? OK_HEX : "rgba(255,255,255,.45)";
        ctx.arc(x, T.y, (it.status === "ok" ? 6 : 4.5) * u, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // 下一顆（還沒到、還沒響）
    const upcoming = c.items.filter((it) => it.time >= sec - 0.02 && !(it.fill && it.status));
    const next = upcoming[0] ?? null;
    // 打擊線：每拍輕輕一跳、打下去閃一下；下一顆快到時染上它的顏色
    const nx = next ? xOf(next.time) : Infinity;
    const near = Math.max(0, 1 - Math.max(0, nx - T.lineX) / pxBeat);
    const fl = Math.max(0, 1 - (now - lineFlash) / 180);
    const lc = near > 0 && next ? colOf(next.notes) : "#e9e6dc";
    ctx.shadowColor = lc;
    ctx.shadowBlur = 12 + 20 * Math.max(near, fl);
    ctx.fillStyle = fl > 0 ? "#ffffff" : lc;
    const lw = (3 + 3 * beatPulse + 8 * fl) * u;
    ctx.fillRect(T.lineX - lw / 2, T.y0, lw, T.h);
    ctx.shadowBlur = 0;
    // 光柱
    const laneH = T.h - 16 * u;
    for (let i = upcoming.length - 1; i >= 0; i--) {
      const it = upcoming[i], x = xOf(it.time);
      if (x > T.x + T.w + 40) continue;
      const land = it === c.landing, col = colOf(it.notes);
      const cc = Math.max(0, Math.min(1, 1 - (x - T.lineX) / (1.5 * pxBeat)));
      const pop = Math.min(1, Math.max(0, (now - introT - c.items.indexOf(it) * 40) / 220));
      const e = easeOutBack(pop);
      if (e <= 0) continue;
      const hh = laneH * (land ? 1 : it.fill ? 0.72 : 0.34) * e;
      const bw = (land ? 16 : it.fill ? 12 : 7) * u;
      ctx.globalAlpha = alpha * (it.fill || land ? 0.75 + 0.25 * cc : 0.55);
      ctx.shadowColor = col;
      ctx.shadowBlur = it.fill || land ? 8 + 22 * cc + (it === next ? 10 : 0) : 0;
      ctx.fillStyle = col;
      rrect(x - bw / 2, T.y - hh / 2, bw, hh, bw / 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = `rgba(255,255,255,${0.5 + 0.5 * cc})`;
      ctx.fillRect(x - u, T.y - hh / 2 + bw / 2, 2 * u, Math.max(0, hh - bw));
      if (land) {
        ctx.strokeStyle = GOLD_HEX;
        ctx.lineWidth = 2 * u;
        ctx.shadowColor = GOLD_HEX;
        ctx.shadowBlur = 10 + 8 * beatPulse;
        rrect(x - bw / 2 - 6 * u, T.y - hh / 2 - 2 * u, bw + 12 * u, hh + 4 * u, (bw + 12 * u) / 2);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
    }
    ctx.globalAlpha = alpha;
    // 落下的打擊記號：從上一顆到下一顆之間加速落下，碰到光柱 = 音樂上的那一刻
    if (next && (next.fill || next === c.landing)) {
      const prevT = c.items.filter((it) => it.time < next.time).map((it) => it.time).pop() ?? next.time - songBeatSec(sec);
      const iv = Math.max(0.05, next.time - prevT), prog = Math.max(0, Math.min(1, 1 - (next.time - sec) / iv)), drop = prog * prog;
      const col = colOf(next.notes), nh = laneH * (next === c.landing ? 1 : 0.72);
      const yTop = T.y0 + 4 * u, yHit = T.y - nh / 2 - 4 * u, yy = yTop + (yHit - yTop) * drop;
      ctx.globalAlpha = alpha * (0.35 + 0.65 * prog);
      ctx.fillStyle = col;
      ctx.shadowColor = col;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(T.lineX - 11 * u, yy - 12 * u);
      ctx.lineTo(T.lineX + 11 * u, yy - 12 * u);
      ctx.lineTo(T.lineX, yy);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = alpha;
    }
    // 進場白光＋「挑戰來了！」
    const fa = Math.max(0, 0.55 * (1 - (now - introT) / 420));
    if (fa > 0) {
      ctx.globalAlpha = fa;
      ctx.fillStyle = "#fff";
      ctx.fillRect(T.x, T.y0, T.w, T.h);
    }
    const bt = (now - introT) / 1100;
    if (bt < 1) {
      const e = bt < 0.25 ? easeOutBack(bt / 0.25) : 1, fade = bt > 0.7 ? 1 - (bt - 0.7) / 0.3 : 1;
      const bx = T.x + T.w * (0.15 + 0.35 * Math.min(1, bt / 0.25)) + bt * 60 * u;
      ctx.globalAlpha = alpha * fade;
      ctx.font = `900 ${Math.max(1, Math.round(T.h * 0.34 * e))}px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.shadowColor = "#ff8a1f";
      ctx.shadowBlur = 24;
      ctx.fillStyle = GOLD_HEX;
      ctx.fillText(tr(`${TERM}來了！`), bx, T.y);
    }
    ctx.restore();
  }

  /** 歌曲時間的倒數「挑戰 N」：到 fill 開始還有幾拍（照音樂的拍子跳），fill 一開始就收掉 */
  function songCountText(sec, c) {
    if (!c) return "";
    const beatsTo = songBeatAt(c.fillStart) - songBeatAt(sec);
    return beatsTo > 0.01 ? String(Math.min(WARN_BEATS, Math.ceil(beatsTo - 1e-6))) : "";
  }

  function drawPops(now) {
    for (let i = pops.length - 1; i >= 0; i--) {
      const p = pops[i], a = (now - p.t) / p.dur;
      if (a >= 1) {
        pops.splice(i, 1);
        continue;
      }
      const k = 1.3 - 0.3 * Math.min(1, a * 4), rise = a * p.size * 1.2;
      ctx.save();
      ctx.globalAlpha = 1 - a;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.shadowColor = "rgba(0,0,0,.8)";
      ctx.shadowBlur = 10;
      ctx.font = `800 ${Math.round(p.size * k)}px ${FONT}`;
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, p.x, p.y - rise);
      if (p.sub) {
        ctx.font = `700 ${Math.round(p.size * 0.5)}px ${FONT}`;
        ctx.fillStyle = "#fff";
        ctx.fillText(p.sub, p.x, p.y - rise + p.size * 0.85);
      }
      ctx.restore();
    }
  }

  /** 爆發中的背景：金色光暈從中間往外，每一擊亮一下；兩側往上飄的金色光點 */
  function burstBg(now) {
    const f = Math.max(0, 1 - (now - burstFlash) / 260);
    const g = ctx.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H * 0.45, Math.max(W, H) * 0.7);
    g.addColorStop(0, rgba(GOLD, (0.1 + 0.22 * f) * goldK));
    g.addColorStop(0.6, rgba([255, 138, 31], 0.06 * goldK));
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    if (Math.random() < 0.5 * goldK) {
      parts.push({ x: Math.random() < 0.5 ? Math.random() * W * 0.15 : W - Math.random() * W * 0.15, y: H, vx: 0, vy: -200 - Math.random() * 200, life: 1, decay: 0.5, col: GOLD_HEX, size: 2 + Math.random() * 3, up: true });
    }
  }

  /** 「能量爆發！」大字：畫在骨架後面（這張 canvas 在骨架 canvas 之下），不蓋住身體 */
  function burstTitle(now) {
    const t = (now - burstT) / 1300, e = Math.min(1, t / 0.18), k = t < 0.18 ? easeOutBack(e) : 1, fade = t > 0.7 ? 1 - (t - 0.7) / 0.3 : 1;
    ctx.save();
    ctx.globalAlpha = 0.75 * fade;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `900 ${Math.max(1, Math.round(Math.min(W * 0.09, 96 * u) * k))}px ${FONT}`;
    ctx.shadowColor = "#ff8a1f";
    ctx.shadowBlur = 40;
    ctx.fillStyle = GOLD_HEX;
    ctx.fillText(tr("能量爆發！"), W / 2, H * 0.4);
    ctx.restore();
  }

  /** 能量條：畫面右側直立，由下往上填；集能量時亮一下，爆發中變計時器 */
  function drawEnergy(now, dt, isBurst) {
    const bw = 28 * u, x = W - bw - 22 * u, y0 = Math.max(70 * u, H * 0.16), bh = Math.max(120, H * 0.5), y1 = y0 + bh;
    const target = isBurst ? 100 * (1 - (now - burstT) / BURST_MS) : energy;
    energyShown += (target - energyShown) * Math.min(1, dt * (isBurst ? 30 : 8));
    const fl = Math.max(0, 1 - (now - gainT) / 300);
    ctx.save();
    rrect(x, y0, bw, bh, bw / 2);
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.18)";
    ctx.lineWidth = u;
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.18)";
    for (let k = 1; k < 4; k++) ctx.fillRect(x - 4 * u, y0 + (bh * k) / 4, 4 * u, u);
    const fh = Math.max(0, Math.min(1, energyShown / 100)) * bh;
    if (fh > 1) {
      const g = ctx.createLinearGradient(0, y1, 0, y0);
      if (isBurst) {
        const o = (now / 400) % 1;
        g.addColorStop(0, "#ff8a1f");
        g.addColorStop(o, "#fff4c2");
        g.addColorStop(1, GOLD_HEX);
      } else {
        g.addColorStop(0, OK_HEX);
        g.addColorStop(1, energyShown > 80 ? GOLD_HEX : "#7ee8c0");
      }
      ctx.shadowColor = isBurst ? GOLD_HEX : OK_HEX;
      ctx.shadowBlur = 8 + 14 * fl + (isBurst || energyShown > 80 ? 8 + 6 * Math.sin(now / 120) : 0);
      rrect(x, y1 - fh, bw, fh, Math.min(bw, fh) / 2);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.font = `800 ${Math.round(14 * u)}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = isBurst ? GOLD_HEX : "rgba(255,255,255,.8)";
    ctx.fillText(tr(isBurst ? "爆發" : "能量"), x + bw / 2, y0 - 12 * u);
    ctx.fillStyle = "rgba(255,255,255,.65)";
    ctx.font = `700 ${Math.round(13 * u)}px ui-monospace,Consolas,monospace`;
    ctx.fillText(isBurst ? `${Math.ceil((BURST_MS - (now - burstT)) / 1000)}s` : `${Math.floor(energy)}%`, x + bw / 2, y1 + 20 * u);
    ctx.restore();
  }

  function setShake(now) {
    const on = now < shakeUntil;
    if (!shakeEl || (!on && !shakeOn)) return;
    shakeOn = on;
    if (!on) {
      shakeEl.style.transform = "";
      return;
    }
    const k = ((shakeUntil - now) / 260) * shakeAmp;
    shakeEl.style.transform = `translate(${((Math.random() - 0.5) * k).toFixed(1)}px,${((Math.random() - 0.5) * k).toFixed(1)}px)`;
  }

  let lastFrame = 0, wasActive = false, errorLogged = false;

  /** 歌曲模式的一幀：軌道照影片時間；fill 結束就結算挑戰 */
  function drawSongFrame(now, dt, isBurst) {
    const sec = song.lastSec;
    const c = modules.track && sec !== null ? songWin(sec) : null;
    for (const ch of song.challenges) {
      if (!ch.done && sec !== null && sec >= ch.fillEnd) {
        // seek 跳過的挑戰（一下都沒打）不結算
        if (ch.tally.ok + ch.tally.hit > 0) songSummary(ch);
        else ch.done = true;
      }
    }
    trackAlpha = Math.max(0, Math.min(1, trackAlpha + (c ? dt * 5 : -dt * 3)));
    if (c) {
      song.active = c;
      if (c.si !== introId) {
        introId = c.si;
        introT = now;
        pops.length = 0;
      }
    }
    if (modules.track && trackAlpha > 0 && song.active && sec !== null) drawSongTrack(now, sec, song.active, trackAlpha);
    drawParticles(now, dt);
    if (modules.energy) drawEnergy(now, dt, isBurst);
    if (modules.track) drawCount(now, null, sec !== null ? songCountText(sec, c) : "");
    drawPops(now);
    setShake(now);
  }

  function draw(now) {
    const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000);
    lastFrame = now;
    const d = window.devicePixelRatio || 1;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (W < 200 || H < 200) return;

    // 爆發結束 → 能量歸零重新累積
    if (burstT > 0 && now - burstT >= BURST_MS && energy >= 100) {
      energy = 0;
      energyShown = 0;
    }
    const isBurst = bursting(now);
    goldK = Math.max(0, Math.min(1, goldK + (isBurst ? dt * 3 : -dt * 1.5)));
    if (goldK > 0) burstBg(now);
    if (modules.energy && now - burstT < 1300) burstTitle(now);

    if (modules.kit) {
      updateBody(now);
      drawKit(now);
    }

    if (song) {
      drawSongFrame(now, dt, isBurst);
      return;
    }

    const w = modules.track ? activeWin(now) : null;
    trackAlpha = Math.max(0, Math.min(1, trackAlpha + (w ? dt * 5 : -dt * 3)));
    if (w) {
      lastWin = w;
      if (w.id !== introId) {
        introId = w.id;
        introT = now;
        pops.length = 0;
      }
    }
    if (modules.track && trackAlpha > 0 && lastWin && seq[lastWin.landing] && seq[cur] && mpb && cur > 0) {
      drawTrack(now, lastWin, trackAlpha);
    }
    drawParticles(now, dt);
    if (modules.energy) drawEnergy(now, dt, isBurst);
    if (modules.track) drawCount(now, w);
    drawPops(now);
    setShake(now);
  }

  return {
    onStep(ev) {
      try {
        onStep(ev);
      } catch (e) {
        if (!errorLogged) perfLog.log("error", "grooveHud", `onStep 失敗：${e?.message}`);
        errorLogged = true;
      }
    },

    /**
     * 每幀（main.js hudLoop）。active = 現在該不該顯示（節奏循環或自由節奏歌曲、鏡頭開著）。
     * songSec = 歌曲模式的影片時間（秒）；自由模式不傳。
     */
    frame(now, active, songSec) {
      if (song) song.lastSec = Number.isFinite(songSec) ? songSec : null;
      if (!active) {
        if (wasActive) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          shakeUntil = 0;
          setShake(now);
          wasActive = false;
        }
        return;
      }
      wasActive = true;
      try {
        draw(now);
      } catch (e) {
        if (!errorLogged) perfLog.log("error", "grooveHud", `畫面失敗：${e?.message}`);
        errorLogged = true;
      }
    },

    getModules: () => ({ ...modules }),

    /** 進入歌曲「自由節奏」玩法：軌道改照影片時間（form = songForm.buildSongForm 的輸出） */
    setSong(form) {
      try {
        setSong(form);
      } catch (e) {
        perfLog.log("error", "grooveHud", `setSong 失敗：${e?.message}`);
        song = null;
      }
    },
    /** 離開歌曲：回到自由模式的時間軸 */
    clearSong,
    /** grooveSongPlayer.hit 的結果；sec = 打擊時的影片時間 */
    onSongHit(res, sec) {
      try {
        onSongHit(res, sec);
      } catch (e) {
        if (!errorLogged) perfLog.log("error", "grooveHud", `onSongHit 失敗：${e?.message}`);
        errorLogged = true;
      }
    },
    /** grooveSongPlayer.tick 回報的補音 */
    onSongAuto(list) {
      try {
        onSongAuto(list);
      } catch (e) {
        if (!errorLogged) perfLog.log("error", "grooveHud", `onSongAuto 失敗：${e?.message}`);
        errorLogged = true;
      }
    },
    /** seek 之後：已經過去的挑戰不再結算，之後的重新開始 */
    songResync(sec) {
      if (!song) return;
      for (const it of song.all) if (it.time >= sec) it.status = null;
      for (const c of song.challenges) {
        c.done = c.fillEnd <= sec;
        if (c.fillStart >= sec) c.tally = { ok: 0, hit: 0 };
      }
      song.active = null;
      introId = null;
      trackAlpha = 0;
      pops.length = 0;
    },

    /** 開關模塊。關掉時把那個模塊已經在畫面上的東西一次收乾淨 */
    setModule(key, on) {
      if (!(key in modules)) return;
      modules[key] = !!on;
      if (on) return;
      if (key === "kit") {
        kitQueue = [];
        kickHit = null;
        for (const d of kit) d.hit = null;
      }
      if (key === "track") {
        trackAlpha = 0;
        lastWin = null;
        introId = null;
        lineFlash = -1e9;
        countText = "";
        pops.length = 0;
        parts.length = 0;
        rings.length = 0;
        shakeUntil = 0;
      }
      // 能量：收掉累積、進行中的爆發（金色背景、大字、震動、光圈）
      if (key === "energy") {
        energy = 0;
        energyShown = 0;
        burstT = -1e9;
        burstFlash = -1e9;
        goldK = 0;
        parts.length = 0;
        rings.length = 0;
        shakeUntil = 0;
      }
    },
  };
}
