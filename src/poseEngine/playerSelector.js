// ─────────────────────────────────────────────────────────────────────────────
// 玩家鎖定：兩個 MediaPipe —— 「選人」偶爾跑、「追蹤」每幀只算一人
//
// 問題：單人模式（numPoses = 1）的 MediaPipe 只追偵測信心最高的人。最靠近鏡頭的
//   玩家常常只入鏡半身（信心低），會被背景裡全身入鏡的路人搶走 —— 打大腿沒反應。
//   改成多人模式又會讓「每一幀」都多算畫面上的每個人，鎖定後也省不下來。
//
// 關鍵事實：MediaPipe Pose 的人體偵測器是「以臉為基準」找人的（BlazeFace 衍生，
//   用臉當作人的代理）。所以「把某人的臉塗黑」就能讓偵測器找不到他。
//
// 作法（兩個 landmarker）：
//   ① 選人（selector，full、單人、IMAGE 模式）：只在需要時跑。一次找一個人，
//      找到就把他的臉塗黑再找下一個（最多 SELECTOR_MAX_PEOPLE 人）。
//      ⚠ 不用多人模式（numPoses > 1）：兩人並排、肢體重疊時，多人模式會把第二人
//        當重複丟掉，或兩組節點落在同一人身上、手腳接到旁邊的人（2026-11-27 實測）。
//   ② 追蹤（tracker，full、單人、VIDEO 模式）：每幀跑。送進去的畫面把「其他人的臉」
//      塗黑，單人追蹤重新偵測時只會找到玩家。
//      ⚠ 只遮臉、不遮整個框：並排坐時框會重疊，遮框會把玩家的手腳一起塗掉；
//        反過來只保留玩家的框，又會把旁人的臉包進來，tracker 一直找回旁人。
//      ⚠ 不用裁切：裁切要換算座標、框跟著人移動還會讓節點抖動；遮罩讓輸出座標
//        直接就是整張畫面，poseLoop 後面的 PF／速度／門檻完全不用動。
//      MediaPipe Pose 也不支援「只看某個區域」的參數，只能自己處理輸入畫面。
//
// 什麼時候跑 ①（每跑一次，那一幀會多花一次多人推論的時間 → 畫面頓一下）：
//   - 還沒鎖定（開鏡頭後第一幀）
//   - 鎖定的人追丟超過 LOST_MS（之後每 LOST_RESCAN_MS 再試一次）
//   ⚠ 不做定期選人：選完就只跑單人追蹤（使用者的設計：選人成本只在選人當下付）。
//     要換人按「選擇玩家」。旁人臉的位置也不用一直更新 —— tracker 只在追丟時才重新
//     偵測，而追丟時本來就會重新選人、順便更新臉的位置。
//   - 辨認模式（按「選擇玩家」）：每 PICK_SCAN_MS 跑一次，給使用者點選
//
// 兩種鎖定：
//   自動：選最大的人（肩寬、軀幹長取大者）。斜拍時最大的不一定是玩家 → 有手動。
//   手動：辨認模式中點選的人。被「釘住」：不做「有人比較大就換人」的檢查；
//     追丟時只等原位置附近的人回來，超過 MANUAL_GIVEUP_MS 才退回自動。
//   「辨認模式」就是第一階段多了「讓人指定」：期間不跑追蹤、不判斷打擊；
//   點選後回到第二階段，流程和自動鎖定完全相同。
//
// 「近」怎麼量：肩寬、軀幹長（肩中點↔髖中點）取大者。
//   ⚠ 不要用「所有節點連線長度加總」：半身的人看得到的連線少，加總反而短。
//   ⚠ 不要用 z / worldLandmarks：兩者都以該人自己的髖為原點，不能比誰離鏡頭近。
//   x、y 正規化的分母不同（640×360），量長度前把 x 乘上寬高比換成同一尺度。
//
// 追蹤結果的驗證：tracker 輸出的人必須和鎖定者位置、大小都接近才採用，否則當作
//   這幀沒追到（寧可漏一幀，也不拿別人的節點來判斷）。
// 重新抓人：tracker 在 VIDEO 模式下會一直跟著上一幀的人，不會自己改追別人。
//   換人之後、或輸出對不上鎖定者時，改送「只留玩家框、其餘全黑、框內旁人的臉也塗黑」
//   的畫面，逼它丟掉舊目標，在玩家框內重新偵測。
// ─────────────────────────────────────────────────────────────────────────────

import { perfLog } from "./perfLog.js";

export const PLAYER_TUNING = {
  /** 選人最多找幾人（每多一人多跑一次單人推論） */
  SELECTOR_MAX_PEOPLE: 3,
  /** 辨認模式中多久更新一次候選人（ms）。沒在播歌，頓一下沒關係 */
  PICK_SCAN_MS: 300,
  /** 鎖定者連續追丟多久才重新選人（ms） */
  LOST_MS: 1000,
  /** 追丟後重新選人仍沒找到時，多久再試一次（ms） */
  LOST_RESCAN_MS: 1000,
  /** 手動鎖定的人追丟多久後放棄、退回自動選最大的人（ms） */
  MANUAL_GIVEUP_MS: 10000,
  /** 手動鎖定追丟時，「回來的是同一人」的中心距離上限 ÷ 身體尺寸（比單幀配對寬：人可能起身再坐回） */
  MANUAL_REACQUIRE_DIST_RATIO: 1.5,
  /** 同一人判定：中心距離上限 ÷ 鎖定者身體尺寸。
   *  打鼓時上身單幀幾乎不動；放太寬會在玩家離開那一幀直接接到別人 */
  MATCH_MAX_DIST_RATIO: 0.6,
  /** 同一人判定：尺寸比上限（大÷小）；位置接近但大小差很多（前後重疊）不算同一人 */
  MATCH_MAX_SIZE_RATIO: 1.5,
  /** 部位可見度低於此值不拿來量（比 visibilityThreshold 寬鬆：這裡只是比大小、畫框） */
  MIN_VIS: 0.3,
  /** 玩家保留框：節點外框往外擴的比例（每邊，相對框寬高）。要涵蓋揮手、提膝的位移 */
  PLAYER_BOX_MARGIN: 0.3,
  /** 其他人的框（只用於辨認模式畫面）：往外擴的比例（每邊） */
  OTHER_BOX_MARGIN: 0.15,
  /** 臉遮罩半徑：兩耳距離的倍數；看不到雙耳時改用身體尺寸 × FACE_R_SIZE（取大者） */
  FACE_R_EAR: 1.0,
  FACE_R_SIZE: 0.4,
};

const L_SHOULDER = 11;
const R_SHOULDER = 12;
const L_HIP = 23;
const R_HIP = 24;

const visible = (p) => p && (p.visibility ?? 1) >= PLAYER_TUNING.MIN_VIS;
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * 量一個人的尺寸與中心（正規化座標）。
 * @returns {{ size: number, center: {x,y} } | null}  肩、髖都看不到回 null
 */
export function measurePerson(landmarks, aspect) {
  const ls = landmarks[L_SHOULDER];
  const rs = landmarks[R_SHOULDER];
  const lh = landmarks[L_HIP];
  const rh = landmarks[R_HIP];
  const dist = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);

  const shouldersOk = visible(ls) && visible(rs);
  const hipsOk = visible(lh) && visible(rh);
  if (!shouldersOk && !hipsOk) return null;

  let size = 0;
  if (shouldersOk) size = Math.max(size, dist(ls, rs));
  if (shouldersOk && hipsOk) size = Math.max(size, dist(mid(ls, rs), mid(lh, rh)));
  // 只有髖：髖寬約為肩寬的 0.7，放大回同一尺度
  if (!shouldersOk) size = dist(lh, rh) / 0.7;

  return { size, center: shouldersOk ? mid(ls, rs) : mid(lh, rh) };
}

/** 可見節點外框（正規化座標，含外擴），全部看不到回 null */
function boxOf(landmarks, margin) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of landmarks) {
    if (!visible(p)) continue;
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  if (x0 === Infinity) return null;
  const mx = (x1 - x0) * margin;
  const my = (y1 - y0) * margin;
  return { x0: x0 - mx, y0: y0 - my, x1: x1 + mx, y1: y1 + my };
}

/**
 * 臉的遮罩（中心為正規化座標；r 以「影像高」為單位，畫的時候 × 高）。
 * 臉部點（0–10）都看不到回 null（遮不了）。
 */
function faceOf(landmarks, size, aspect) {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let i = 0; i <= 10; i++) {
    const p = landmarks[i];
    if (!visible(p)) continue;
    sx += p.x;
    sy += p.y;
    n += 1;
  }
  if (n === 0) return null;
  const le = landmarks[7];
  const re = landmarks[8];
  const earDist =
    visible(le) && visible(re) ? Math.hypot((le.x - re.x) * aspect, le.y - re.y) : 0;
  const r = Math.max(earDist * PLAYER_TUNING.FACE_R_EAR, size * PLAYER_TUNING.FACE_R_SIZE);
  // 中心稍微上移：臉部點集中在眼鼻，頭頂還有一段
  return { x: sx / n, y: sy / n - r * 0.15, r };
}

/** 在 ctx 上把臉塗黑（w、h 為影像像素尺寸）；打擊紀錄的截圖也用它遮旁人的臉 */
export function paintFace(ctx, f, w, h) {
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.ellipse(f.x * w, f.y * h, f.r * h, f.r * h * 1.2, 0, 0, Math.PI * 2);
  ctx.fill();
}

function isSamePerson(a, b, aspect, distRatio = PLAYER_TUNING.MATCH_MAX_DIST_RATIO) {
  const d = Math.hypot((a.center.x - b.center.x) * aspect, a.center.y - b.center.y);
  const ratio = Math.max(a.size, b.size) / Math.max(1e-6, Math.min(a.size, b.size));
  return d <= distRatio * b.size && ratio <= PLAYER_TUNING.MATCH_MAX_SIZE_RATIO;
}

const largest = (cands) =>
  cands.reduce((best, c) => (!best || c.size > best.size ? c : best), null);

function aspectOf(video) {
  return video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
}

/**
 * @param {Object} deps
 * @param {() => any} deps.getSelectorLandmarker  多人、IMAGE 模式的 landmarker（未載入回 null）
 * @param {(picking: boolean) => void} [deps.onPickingChange]  辨認模式進出（UI 用）
 * @param {(reason: "initial"|"lost"|"pick") => void} [deps.onSelectStage]
 *   進入第一階段（選人）的那一刻，每次進入只通知一次（之後重複掃描不再通知）：
 *   開鏡頭後第一次選人／追丟超過 LOST_MS／按「選擇玩家」。打擊紀錄（hitReporter）用來切 log。
 */
export function createPlayerTracker({ getSelectorLandmarker, onPickingChange, onSelectStage }) {
  let locked = null; // { center, size, box }
  let manual = false; // 目前的鎖定是使用者手動點選的
  let others = []; // 最近一次選人看到的其他人的臉 [{ x, y, r }]
  let otherCenters = []; // 最近一次選人看到的其他人的中心 [{ x, y }]（重新抓人時判斷離誰近）
  let lastInputStrict = false; // 上一次 beginFrame 送的是嚴格模式畫面（endFrame 用）
  let lastInputBlank = false; // 上一次 beginFrame 送的是全黑畫面
  // 下一幀先送全黑畫面，逼 tracker 放掉舊目標。
  // ⚠ 只靠嚴格模式不夠：並排坐時舊目標的身體大半在新玩家的框裡，tracker 沿用上一幀
  //   的區域繼續追不需要看到臉（臉塗黑也沒用）→ 一直追著舊目標、每幀被驗證丟掉 →
  //   永遠沒有骨架（2026-11-28 log：先鎖男生再點女生，之後完全沒有任何一幀）。
  //   全黑那幀它看不到任何人 → 追丟；下一幀嚴格模式只能重新偵測（以臉為準）→ 只找得到玩家。
  let blankNext = false;
  let mismatchLogged = false; // 這次追丟已經記過「追蹤結果對不上」
  let lostSinceMs = null;
  let lastScanMs = -Infinity;
  let pendingSwitch = null; // { reason, people, size } —— 換了對象，等 endFrame 回報
  let pendingResetTracking = false; // 不換人但要清跨幀狀態（辨認模式取消）
  let reacquire = false; // tracker 需要丟掉舊目標、在玩家框內重新偵測

  // 辨認模式
  let picking = false;
  let pickCands = []; // 最近一次辨認掃描的候選人 [{ landmarks, center, size, playerBox, otherBox }]
  let pickAspect = 16 / 9;

  let maskCanvas = null;
  let maskCtx = null;
  let scanCanvas = null; // 選人逐一遮臉用
  let scanCtx = null;

  // 目前在第一階段（選人）中：onSelectStage 已通知過，鎖定或取消辨認時清掉
  let inSelectStage = false;
  function enterSelectStage(reason) {
    if (inSelectStage) return;
    inSelectStage = true;
    onSelectStage?.(reason);
  }

  // 辨認模式上一次記錄的結果（只在改變時寫 log）
  let lastPickPeople = null;
  let lastPickStop = null;

  function setPicking(on) {
    if (picking === on) return;
    picking = on;
    if (!on) pickCands = [];
    lastPickPeople = null;
    lastPickStop = null;
    onPickingChange?.(on);
  }

  function reset() {
    locked = null;
    manual = false;
    others = [];
    otherCenters = [];
    lostSinceMs = null;
    lastScanMs = -Infinity;
    pendingSwitch = null;
    pendingResetTracking = false;
    reacquire = false;
    lastInputStrict = false;
    lastInputBlank = false;
    blankNext = false;
    mismatchLogged = false;
    inSelectStage = false;
    setPicking(false);
  }

  function lockOnto(c, reason, people, { isManual = false } = {}) {
    const wasLocked = locked !== null;
    inSelectStage = false;
    locked = { center: c.center, size: c.size, box: c.playerBox };
    manual = isManual;
    lostSinceMs = null;
    // 手動點選一定回報（就算點的是原本那位，也從乾淨狀態開始）
    if (wasLocked || isManual) {
      pendingSwitch = { reason, people, size: c.size };
      reacquire = true;
      blankNext = true; // tracker 可能還黏在舊目標上
    } else {
      perfLog.log("log", "playerSelector", "鎖定玩家", { people, size: +c.size.toFixed(3) });
    }
  }

  /**
   * 選人：一次找一個人，找到就把他的臉塗黑再找下一個。
   * 回傳候選人（偵測失敗回 null）
   */
  function detectPeople(video, nowMs, aspect, why) {
    const selector = getSelectorLandmarker();
    if (!selector) return null;
    lastScanMs = nowMs;
    const t0 = performance.now();
    const w = video.videoWidth;
    const h = video.videoHeight;

    const cands = [];
    let source = video;
    // 為什麼停止找下一人（診斷用）：none 模型沒找到人／unmeasurable 找到但肩髖都看不到／
    // duplicate 遮臉後找回同一人／noFace 看不到臉遮不掉／max 已達上限
    let stop = "max";
    for (let pass = 0; pass < PLAYER_TUNING.SELECTOR_MAX_PEOPLE; pass++) {
      let result;
      try {
        result = selector.detect(source);
      } catch (err) {
        perfLog.log("warn", "playerSelector", "選人偵測失敗", { error: String(err) });
        if (pass === 0) return null;
        stop = "error";
        break;
      }
      const lm = result.landmarks?.[0];
      if (!lm) {
        stop = "none";
        break;
      }
      const m = measurePerson(lm, aspect);
      if (!m) {
        stop = "unmeasurable";
        break;
      }
      // 遮了臉還找到同一人（臉沒遮乾淨）→ 不再找下去
      if (cands.some((c) => isSamePerson(m, c, aspect))) {
        stop = "duplicate";
        break;
      }
      const face = faceOf(lm, m.size, aspect);
      cands.push({
        landmarks: lm,
        ...m,
        face,
        playerBox: boxOf(lm, PLAYER_TUNING.PLAYER_BOX_MARGIN),
        otherBox: boxOf(lm, PLAYER_TUNING.OTHER_BOX_MARGIN),
      });
      if (!face) {
        stop = "noFace"; // 看不到臉就遮不掉，再找只會找回他
        break;
      }
      if (pass === 0) {
        if (!scanCanvas) {
          scanCanvas = document.createElement("canvas");
          scanCtx = scanCanvas.getContext("2d");
        }
        if (scanCanvas.width !== w) scanCanvas.width = w;
        if (scanCanvas.height !== h) scanCanvas.height = h;
        scanCtx.drawImage(video, 0, 0, w, h);
        source = scanCanvas;
      }
      paintFace(scanCtx, face, w, h);
    }
    const scanMs = performance.now() - t0;

    const info = { people: cands.length, stop, scanMs: +scanMs.toFixed(1) };
    if (why !== "pick") {
      perfLog.log("debug", "playerSelector", `選人（${why}）`, info);
    } else if (cands.length !== lastPickPeople || stop !== lastPickStop) {
      // 辨認模式每 0.3 秒掃一次：只在人數或停止原因改變時記（避免洗掉其他 log）
      lastPickPeople = cands.length;
      lastPickStop = stop;
      perfLog.log("log", "playerSelector", `辨認模式：找到 ${cands.length} 人`, {
        ...info,
        size: cands.map((c) => +c.size.toFixed(3)),
        video: `${w}x${h}`,
      });
    }
    return cands;
  }

  /** 自動流程的選人：initial / lost */
  function scan(video, nowMs, aspect, why) {
    const cands = detectPeople(video, nowMs, aspect, why);
    if (!cands || cands.length === 0) {
      giveUpManualIfExpired(nowMs, cands?.length ?? 0, null);
      return;
    }

    let player = null;
    if (!locked) {
      player = largest(cands);
      lockOnto(player, "initial", cands.length);
    } else if (manual) {
      // 手動鎖定：只等原位置附近的人回來（例如起身再坐回），不改抓最大的
      player =
        cands.find((c) =>
          isSamePerson(c, locked, aspect, PLAYER_TUNING.MANUAL_REACQUIRE_DIST_RATIO),
        ) ?? null;
      if (player) {
        locked = { center: player.center, size: player.size, box: player.playerBox };
        reacquire = true; // 同一人，不清狀態，但要讓 tracker 在新位置重新抓
        blankNext = true; // 追丟期間 tracker 可能黏在別人身上
      } else {
        player = giveUpManualIfExpired(nowMs, cands.length, cands);
      }
    } else {
      player = largest(cands);
      lockOnto(player, "lost", cands.length);
    }
    setOthers(cands, player);
  }

  /** 記下玩家以外的人：臉（遮罩用）、中心（重新抓人時判斷離誰近） */
  function setOthers(cands, player) {
    const rest = cands.filter((c) => c !== player);
    others = rest.filter((c) => c.face).map((c) => c.face);
    otherCenters = rest.map((c) => c.center);
  }

  /** 手動鎖定追丟太久 → 退回自動選最大的人。回傳新鎖定的候選人（沒換回 null） */
  function giveUpManualIfExpired(nowMs, people, cands) {
    if (!manual || lostSinceMs === null) return null;
    if (nowMs - lostSinceMs < PLAYER_TUNING.MANUAL_GIVEUP_MS) return null;
    if (!cands || cands.length === 0) return null;
    const player = largest(cands);
    lockOnto(player, "manual-timeout", people); // manual 隨之變 false
    return player;
  }

  /**
   * 畫出 tracker 的輸入：其他人的臉塗黑。
   * strict = 另外只留玩家框、其餘全黑（逼 tracker 丟掉舊目標，在玩家框內重新偵測）。
   * ⚠ 臉一定最後塗：玩家框常把旁人的臉包進來（並排坐），先畫框再遮臉才遮得到。
   */
  function buildMaskedInput(video, strict) {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!maskCanvas) {
      maskCanvas = document.createElement("canvas");
      maskCtx = maskCanvas.getContext("2d");
    }
    if (maskCanvas.width !== w) maskCanvas.width = w;
    if (maskCanvas.height !== h) maskCanvas.height = h;

    const pb = locked?.box;
    if (strict && pb) {
      maskCtx.fillStyle = "#000";
      maskCtx.fillRect(0, 0, w, h);
      const sx = Math.max(0, pb.x0 * w);
      const sy = Math.max(0, pb.y0 * h);
      const sw = Math.min(w, pb.x1 * w) - sx;
      const sh = Math.min(h, pb.y1 * h) - sy;
      if (sw > 0 && sh > 0) maskCtx.drawImage(video, sx, sy, sw, sh, sx, sy, sw, sh);
    } else {
      maskCtx.drawImage(video, 0, 0, w, h);
    }
    for (const f of others) paintFace(maskCtx, f, w, h);
    return maskCanvas;
  }

  /** 全黑畫面（同尺寸）：讓 tracker 看不到任何人 → 放掉舊目標 */
  function buildBlankInput(video) {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!maskCanvas) {
      maskCanvas = document.createElement("canvas");
      maskCtx = maskCanvas.getContext("2d");
    }
    if (maskCanvas.width !== w) maskCanvas.width = w;
    if (maskCanvas.height !== h) maskCanvas.height = h;
    maskCtx.fillStyle = "#000";
    maskCtx.fillRect(0, 0, w, h);
    return maskCanvas;
  }

  /**
   * 每幀推論前呼叫：必要時先選人，回傳要送進 tracker 的畫面。
   * @param {{ songPlaying: boolean }} opts  播歌中不能停在辨認模式（不換人）
   * @returns {HTMLVideoElement|HTMLCanvasElement|null}  null = 辨認模式，這幀不跑追蹤
   */
  function beginFrame(video, nowMs, { songPlaying }) {
    const aspect = aspectOf(video);

    if (picking && songPlaying) cancelPicking(); // 播歌中不換人
    if (picking) {
      if (nowMs - lastScanMs >= PLAYER_TUNING.PICK_SCAN_MS) {
        const cands = detectPeople(video, nowMs, aspect, "pick");
        if (cands) {
          pickCands = cands;
          pickAspect = aspect;
        }
      }
      return null;
    }

    if (!locked) {
      enterSelectStage("initial");
      scan(video, nowMs, aspect, "initial");
    } else if (
      lostSinceMs !== null &&
      nowMs - lostSinceMs >= PLAYER_TUNING.LOST_MS &&
      nowMs - lastScanMs >= PLAYER_TUNING.LOST_RESCAN_MS
    ) {
      enterSelectStage("lost");
      scan(video, nowMs, aspect, "lost");
    }

    lastInputBlank = false;
    lastInputStrict = false;
    if (reacquire && locked?.box) {
      if (blankNext) {
        blankNext = false;
        lastInputBlank = true;
        return buildBlankInput(video);
      }
      lastInputStrict = true;
      return buildMaskedInput(video, true);
    }
    // 畫面上沒有其他人 → 直接送原影片，省掉每幀畫 canvas
    return others.length > 0 ? buildMaskedInput(video, false) : video;
  }

  /**
   * 每幀推論後呼叫：驗證 tracker 輸出的是不是鎖定的玩家。
   * @returns {{ landmarks: Array|null, switched: object|null, resetTracking: boolean }}
   *   switched 非 null = 換了對象（reason / people / size）；
   *   resetTracking = poseLoop 要清跨幀狀態（換人時也為 true）
   */
  function endFrame(landmarksList, nowMs, video) {
    const switched = pendingSwitch;
    const resetTracking = pendingResetTracking || switched !== null;
    pendingSwitch = null;
    pendingResetTracking = false;

    const aspect = aspectOf(video);
    // 全黑那幀的輸出不採用（本來就該是空的）
    const lm = lastInputBlank ? null : landmarksList?.[0];
    const m = lm && locked ? measurePerson(lm, aspect) : null;
    const same = m && isSamePerson(m, locked, aspect);
    // 嚴格模式（重新抓人）放寬：locked 是「選人模型」量的，同一人在「追蹤模型」下
    // 量出的肩寬／軀幹長可能差超過 MATCH_MAX_SIZE_RATIO（側坐、雙手交叉、低頭）。
    // 用絕對門檻比會每幀都判成別人 → 追丟 → 重新選人又把 locked 改回選人的量法 →
    // 永遠對不上，畫面卡住沒有骨架（2026-11-28 實測）。
    // 嚴格模式畫面只剩玩家框，框內又比離其他人都近 → 就是玩家，改用追蹤的量測當基準。
    const rebase = !same && m && lastInputStrict && isPlayerInStrictFrame(m, aspect);
    if (same || rebase) {
      if (rebase) {
        perfLog.log("debug", "playerSelector", "重新抓回玩家（改用追蹤量測）", {
          ...mismatchInfo(m, aspect),
        });
      }
      locked = {
        center: m.center,
        size: m.size,
        box: boxOf(lm, PLAYER_TUNING.PLAYER_BOX_MARGIN) ?? locked.box,
      };
      lostSinceMs = null;
      reacquire = false;
      mismatchLogged = false;
      if (!picking) inSelectStage = false; // 追丟後自己追回來 = 回到第二階段
      return { landmarks: lm, switched, resetTracking };
    }
    // 沒追到，或追到別人（tracker 黏在舊目標上）→ 下一幀逼它在玩家框內重新偵測
    if (m) {
      reacquire = true;
      blankNext = true; // 追到別人 = tracker 黏在別人身上，先讓它放手
      if (!mismatchLogged) {
        mismatchLogged = true;
        perfLog.log("debug", "playerSelector", "追蹤結果不是鎖定者", {
          strict: lastInputStrict,
          ...mismatchInfo(m, aspect),
        });
      }
    }
    lostSinceMs ??= nowMs;
    return { landmarks: null, switched, resetTracking };
  }

  /** 嚴格模式下 tracker 輸出的人：中心在玩家框內，且離玩家比離其他任何人都近 */
  function isPlayerInStrictFrame(m, aspect) {
    const b = locked.box;
    if (!b) return false;
    const { x, y } = m.center;
    if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) return false;
    const d = (p) => Math.hypot((x - p.x) * aspect, y - p.y);
    const dPlayer = d(locked.center);
    return otherCenters.every((c) => dPlayer < d(c));
  }

  /** log 用：tracker 輸出和鎖定者差多少 */
  function mismatchInfo(m, aspect) {
    const dist = Math.hypot(
      (m.center.x - locked.center.x) * aspect,
      m.center.y - locked.center.y,
    );
    return {
      distRatio: +(dist / locked.size).toFixed(2),
      sizeRatio: +(m.size / locked.size).toFixed(2),
    };
  }

  // ── 辨認模式 ──

  function startPicking() {
    lastScanMs = -Infinity; // 進入後第一幀就掃
    enterSelectStage("pick");
    setPicking(true);
  }

  /** 取消：回到原本鎖定的人。期間沒追蹤，跨幀狀態已過時 → 要清 */
  function cancelPicking() {
    if (!picking) return;
    if (locked) inSelectStage = false; // 回到第二階段（沒鎖定過的話仍在第一階段）
    pendingResetTracking = true;
    if (locked) {
      reacquire = true;
      blankNext = true;
    }
    setPicking(false);
  }

  /**
   * 點選畫面上的位置（正規化座標，已處理鏡像）。選「離點擊處最近的節點」屬於誰 ——
   *   斜拍時兩人的框常重疊，用框判斷會點不到被擋住的那位；點在誰身上就是誰。
   *   距離上限為該人身體尺寸，點在空白處不會選到人。
   * @returns {boolean} 是否選到人（選到就離開辨認模式）
   */
  function pickAt(nx, ny) {
    if (!picking || pickCands.length === 0) return false;
    let chosen = null;
    let best = Infinity;
    for (const c of pickCands) {
      for (const p of c.landmarks) {
        if (!visible(p)) continue;
        const d = Math.hypot((p.x - nx) * pickAspect, p.y - ny);
        if (d < best && d <= c.size) {
          best = d;
          chosen = c;
        }
      }
    }
    perfLog.log("log", "playerSelector", chosen ? "點選玩家" : "點選位置沒有人", {
      x: +nx.toFixed(3),
      y: +ny.toFixed(3),
      people: pickCands.length,
      index: chosen ? pickCands.indexOf(chosen) + 1 : null,
    });
    if (!chosen) return false;

    lockOnto(chosen, "manual", pickCands.length, { isManual: true });
    setOthers(pickCands, chosen);
    setPicking(false);
    return true;
  }

  /** 辨認模式的候選人（畫面用）。current = 是否為目前鎖定的人 */
  function getPickCandidates() {
    // 只標「最接近」鎖定者的那一位（並排的兩人大小相近，用門檻會兩個都標）
    let current = null;
    let best = Infinity;
    if (locked) {
      for (const c of pickCands) {
        const d = Math.hypot(
          (c.center.x - locked.center.x) * pickAspect,
          c.center.y - locked.center.y,
        );
        if (d < best && d <= locked.size) {
          best = d;
          current = c;
        }
      }
    }
    return pickCands.map((c) => ({
      landmarks: c.landmarks,
      box: c.otherBox,
      current: c === current,
    }));
  }

  return {
    beginFrame,
    endFrame,
    reset,
    startPicking,
    cancelPicking,
    pickAt,
    isPicking: () => picking,
    getPickCandidates,
    /** 最近一次選人看到的其他人的臉 [{ x, y, r }]（正規化座標；打擊紀錄截圖遮臉用） */
    getOtherFaces: () => others.slice(),
    /** 目前鎖定的玩家框 { x0, y0, x1, y1 }（正規化座標），沒鎖定回 null */
    getPlayerBox: () => (locked?.box ? { ...locked.box } : null),
  };
}
