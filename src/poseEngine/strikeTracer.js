/**
 * poseEngine/strikeTracer.js
 *
 * 職責：把「每一下打擊的過程」整理成一筆紀錄 —— 有響的、沒響的都要（打擊報表用，見
 * grooveMode/hitReporter.js 的 strikes 事件）。用來回頭核對動態門檻：
 *   沒響的下擊差在哪（沒打到線／太慢／冷卻中／沒重新武裝），有響的離線多遠、手速多少，
 *   以及當時的門檻（adaptiveMonitor 漂移後的 PF_HIT、膝蓋 windowDropHit…）是多少。
 *
 * ═══ 與 pose engine 的關係 ═══
 *
 * 同 adaptiveMonitor：完全在 poseLoop 之外，只讀 state。poseLoop 每幀在判斷區塊末端寫
 * state.detectFrame（本幀實測量＋實際比對的門檻＋判斷結果），這裡在下一幀的 onFrame 讀
 * （t 沒變就跳過），所以紀錄比畫面晚一幀，判斷完全不受影響。
 * 不用 perfLog：perfLog 只在本地端運作，報表要的是場域（線上）的資料。
 *
 * ═══ 手：一下打擊 = 一次下擊循環 ═══
 *
 * 切法與 adaptiveMonitor 的 near-miss 偵測一致（HAND_NM_MIN_DEPTH / HAND_NM_REVERSAL_DELTA）：
 *   PF 創新高 → 視為手還在往上抬，過程從這裡重新起算；
 *   PF 從谷底回升超過 REVERSAL_DELTA → 這一下結束。
 *   深度（起點 PF − 谷底）不到 MIN_DEPTH 且沒觸發 → 懸停抖動，不記。
 *   手看不到（pf = null）→ 進行中的那一下以 lost: true 收尾。
 * 沒響的原因（依 conditions.js monitoringTriggerConditions 的觸發條件，取最接近觸發的那一幀）：
 *   shallow  PF 沒有低到判定線（line = PF_HIT + 寬容量 + 提膝補償）
 *   slow     到線了，但下擊段峰值手速 < spHit
 *   cooldown 到線、夠快，但在冷卻中
 *   unarmed  到線、夠快、不在冷卻，但沒有重新武裝（上一擊後 PF 沒回到線之上）
 *
 * ═══ 膝：一下 = 一段明顯下落 ═══
 *
 * windowDy ≥ NEAR_RATIO × windowDropHit（同 adaptiveMonitor 的近失比例）開始，
 * 回到 windowDropRelease 以下（或膝蓋看不到）結束；記下落最大那一幀的特徵。
 * 膝蓋觸發關閉時也記（App 0.7.3 起）：poseLoop 不判斷，kneeView 照同樣的條件模擬武裝與冷卻，
 * 記下「開著的話會不會響」：off: true、hit 一定 false；會響的 would: true、reason "off"，
 * 不會響的照樣給卡在哪的 reason。手擊遮罩照 poseLoop 算的（detectFrame 關著時也有 mask）。
 * 沒響的原因（依 monitoringKneeKickConditions）：masked（同側手擊遮罩）、cooldown、unarmed、
 *   drop（下落不夠）、speed（下落沒到 strong 且峰值速度不夠）、xy（水平移動太多）、dfr（下降幀比例不夠）。
 *
 * ═══ 逐幀紀錄（onFrame）═══
 *
 * 上面的「一下一下」是切過段的：深度不到 HAND_MIN_DEPTH 的晃動不記、回升不到 HAND_REVERSAL 的會併在一起。
 * 為了記下使用者真實的動作（包括小幅度晃動），每一幀另外輸出一列原始量（欄位見 FRAME_COLS），
 * 不做任何切段或過濾；之後可以用任何規則重新切段分析。
 */

import { getZoneParams, TUNING } from "./calibrationProfile.js";
import { getKneeThresholds } from "./poseLoop.js";

export const TRACE_TUNING = {
  /** 手：下擊深度（起點 PF − 谷底）至少這樣才算一下（同 adaptiveMonitor HAND_NM_MIN_DEPTH） */
  HAND_MIN_DEPTH: 0.15,
  /** 手：谷底回升超過這個量才算這一下結束（同 HAND_NM_REVERSAL_DELTA） */
  HAND_REVERSAL: 0.03,
  /** 膝：下落達 windowDropHit 的幾成才算一下（同 adaptiveMonitor NEAR_MISS_RATIO） */
  KNEE_NEAR_RATIO: 0.7,
  /** 過程最多保留幾幀（超過留最後這些；30fps ≈ 1.5 秒） */
  MAX_FRAMES: 45,
};

/**
 * 逐幀紀錄的欄位（onFrame 的一列 = 這個順序的陣列）。手、膝看不到時為 null。
 *   t        幀時間（performance.now() ms；hitReporter 換成相對 log）
 *   pfL/R    手的 PF（離大腿線的距離 / 大腿長）
 *   spL/R    本幀手速（肩寬 / 秒，App 0.4.30 起；之前是畫面座標 / 秒）
 *   pkL/R    conditions.js 比對用的下擊段峰值手速（strokeSpeedMax）
 *   lnL/R    判定線（PF_HIT ＋ 寬容量 ＋ 提膝補償，也是重新武裝線）
 *   aL/R     已武裝（canHit）1／0
 *   hL/R     本幀觸發 1／0
 *   dyL/R    膝蓋時間窗下落量（單位 = 肩寬）
 *   khL/R    膝蓋本幀觸發 1／0
 *   sc       肩寬（state.bodyScale，畫面座標）：手速、膝蓋下落量的換算分母
 *   shL/R    手的速度門檻（SPEED_HIT × SPEED_HIT_SCALE，pk 要 ≥ 它）（App 0.7.2 起）
 *   okL/R    手的觸發條件逐項達標（位元，見 HAND_OK）（App 0.7.2 起）
 *   kokL/R   膝的觸發條件逐項達標（位元，見 KNEE_OK；看不到為 null）（App 0.7.2 起；0.7.3 起膝蓋觸發關閉時也有，
 *            是模擬的「開著的話」，127 = 會觸發；khL/R 照實記 0）
 * PF_HIT 本身等不逐幀變的門檻看 adapt 事件的 thr。
 */
export const FRAME_COLS = ["t", "pfL", "pfR", "spL", "spR", "pkL", "pkR", "lnL", "lnR", "aL", "aR", "hL", "hR", "dyL", "dyR", "khL", "khR", "sc", "shL", "shR", "okL", "okR", "kokL", "kokR"];

/**
 * 手的觸發條件（conditions.js monitoringTriggerConditions）逐項有沒有達標，一幀一個整數（位元相加）。
 * 全部達標 = 15（觸發那一幀一定是 15：判斷當下的狀態，不是觸發後被清掉的 canHit／lastHitMs）。
 *   1 line   PF ≤ 判定線（PF_HIT ＋ 寬容量 ＋ 提膝補償）
 *   2 speed  下擊段峰值手速 ≥ 速度門檻
 *   4 ready  不在冷卻（距上一擊 ≥ COOLDOWN_MS）
 *   8 arm    已武裝（上一擊後 PF 回到線之上過）
 */
export const HAND_OK = Object.freeze({ line: 1, speed: 2, ready: 4, arm: 8 });
/**
 * 膝的觸發條件（monitoringKneeKickConditions ＋ poseLoop 的手擊遮罩）逐項達標，全部 = 127。
 *   1 drop    時間窗下落量 ≥ windowDropHit
 *   2 speed   下落 ≥ windowDropStrongHit，或峰值下降速度 ≥ peakSpeedHit
 *   4 xy      水平／垂直移動比 ≤ maxXyRatio
 *   8 dfr     下降幀比例 ≥ downFrameRatioHit
 *   16 ready  不在冷卻
 *   32 arm    已武裝（下落回到 windowDropRelease 以下過）
 *   64 free   沒被同側手擊遮罩
 */
export const KNEE_OK = Object.freeze({ drop: 1, speed: 2, xy: 4, dfr: 8, ready: 16, arm: 32, free: 64 });

const r3 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1000) / 1000);
const b01 = (v) => (v == null ? null : v ? 1 : 0);

/** 手一幀（detectFrame.hand[side]，pf 不為 null）的 HAND_OK 位元 */
function handOkBits(h, t) {
  if (h.hit) return 15;
  return (
    (h.pf <= h.line ? HAND_OK.line : 0) |
    (h.spPk >= h.spHit ? HAND_OK.speed : 0) |
    (t - h.lastHitMs >= h.cool ? HAND_OK.ready : 0) |
    (h.arm ? HAND_OK.arm : 0)
  );
}

/** 膝一幀（detectFrame.knee[side]，膝蓋觸發開著）的 KNEE_OK 位元 */
function kneeOkBits(k, t) {
  if (k.hit) return 127;
  const thr = k.thr;
  return (
    (k.dy >= thr.windowDropHit ? KNEE_OK.drop : 0) |
    (k.dy >= thr.windowDropStrongHit || k.pk >= thr.peakSpeedHit ? KNEE_OK.speed : 0) |
    (k.xy <= thr.maxXyRatio ? KNEE_OK.xy : 0) |
    (k.dfr >= thr.downFrameRatioHit ? KNEE_OK.dfr : 0) |
    (t - k.lastHitMs >= thr.cooldownMs ? KNEE_OK.ready : 0) |
    (k.arm ? KNEE_OK.arm : 0) |
    (!k.mask ? KNEE_OK.free : 0)
  );
}
const SIDES = /** @type {const} */ (["left", "right"]);
const SIDE_TAG = { left: "L", right: "R" };

/**
 * @param {Object} deps
 * @param {Object} deps.state              poseLoop 的共享 state（讀 detectFrame、calibrationProfile）
 * @param {(rec: Object) => void} deps.onStrike  每結束一下呼叫一次（rec 見下方 emitHand / emitKnee）
 * @param {(row: Array) => void} [deps.onFrame]  每一幀呼叫一次（row 依 FRAME_COLS 的順序）
 */
export function createStrikeTracer({ state, onStrike, onFrame = null }) {
  let lastT = null;
  /** 每側手：{ start, frames: [{ t, pf, sp, spPk, line, arm, hit, cool, lastHitMs }], minPF, active } */
  const hand = { left: null, right: null };
  /** 每側膝：{ off, frames: [{ t, dy, pk, xy, dfr, arm, mask, hit, would, thr, ok }] } */
  const knee = { left: null, right: null };
  /** 膝蓋觸發關閉時模擬的武裝／上一次「會觸發」的時間（見 kneeView） */
  const kneeSim = { left: { arm: false, last: -Infinity }, right: { arm: false, last: -Infinity } };

  const profileKind = () => (state.calibrationProfile?.calibratedAt ? "calib" : "default");

  // ─── 手 ─────────────────────────────────────────────────────────────

  function newHand(f) {
    return { frames: [f], peak: f.pf, minPF: f.pf, minAt: 0, hitAt: -1 };
  }

  /** 這一幀若沒觸發，最接近觸發時是卡在哪一個條件 */
  function handBlock(f) {
    if (f.pf > f.line) return "shallow";
    if (f.spPk < f.spHit) return "slow";
    if (f.t - f.lastHitMs < f.cool) return "cooldown";
    if (!f.arm) return "unarmed";
    return null;
  }
  const BLOCK_RANK = { unarmed: 0, cooldown: 1, slow: 2, shallow: 3 };

  /** cut：過程太長（超過 MAX_FRAMES），在關鍵幀被切掉之前先收尾（後面停手的部分算下一段） */
  function emitHand(side, s, lost, cut = false) {
    const fs = s.frames;
    const depth = s.peak - s.minPF;
    const hit = s.hitAt >= 0;
    if (!hit && depth < TRACE_TUNING.HAND_MIN_DEPTH) return;
    const key = hit ? fs[s.hitAt] : fs[s.minAt];
    // 沒響：取「最接近觸發」的那一幀的卡點（到線的幀優先，其中再看卡在哪一關）
    let reason = null;
    if (!hit) {
      let best = null;
      for (const f of fs) {
        const b = handBlock(f);
        if (b && (best === null || BLOCK_RANK[b] < BLOCK_RANK[best])) best = b;
      }
      reason = best ?? "shallow";
    }
    const t0 = fs[0].t;
    const trough = fs[s.minAt];
    const spPk = Math.max(...fs.map((f) => f.spPk));
    onStrike({
      type: "hand",
      side: SIDE_TAG[side],
      t: Math.round(key.t),
      hit,
      ...(reason ? { reason } : {}),
      ...(lost ? { lost: true } : {}),
      ...(cut ? { cut: true } : {}),
      prof: profileKind(),
      // 過程摘要
      peak: r3(s.peak),
      trough: r3(s.minPF),
      depth: r3(depth),
      gap: r3(s.minPF - trough.line), // 谷底 − 判定線（≤ 0 = 有打到線）
      spPk: r3(spPk),
      dur: Math.round(fs[fs.length - 1].t - t0),
      // 觸發那一幀（沒響則谷底那一幀）的門檻
      line: r3(key.line),
      base: r3(key.base),
      adj: r3(key.adj),
      spHit: r3(key.spHit),
      restY: r3(key.restY),
      vis: r3(key.vis),
      // 完整過程：相對起點的毫秒、PF、單幀手速、判定線（提膝補償會讓線在過程中移動）、
      // 下擊段峰值手速 pk 與速度門檻 sh（比對的是 pk ≥ sh）、各條件逐項達標 ok（HAND_OK 位元）（後三項 App 0.7.2 起）
      tr: {
        dt: fs.map((f) => Math.round(f.t - t0)),
        pf: fs.map((f) => r3(f.pf)),
        sp: fs.map((f) => r3(f.sp)),
        line: fs.map((f) => r3(f.line)),
        pk: fs.map((f) => r3(f.spPk)),
        sh: fs.map((f) => r3(f.spHit)),
        ok: fs.map((f) => f.ok),
      },
    });
  }

  function feedHand(side, h, t, vis) {
    const s = hand[side];
    if (!h || h.pf == null) {
      if (s) emitHand(side, s, true);
      hand[side] = null;
      return;
    }
    const f = { t, pf: h.pf, sp: h.sp, spPk: h.spPk, line: h.line, base: h.base, adj: h.adj, spHit: h.spHit, cool: h.cool, arm: h.arm, hit: h.hit, lastHitMs: h.lastHitMs, restY: h.restY, vis, ok: handOkBits(h, t) };
    if (!s) {
      hand[side] = { ...newHand(f), hitAt: f.hit ? 0 : -1 };
      return;
    }
    // 同一段裡又觸發一次（手沒抬起超過 REVERSAL 就再打）：前一下先收尾，這一幀起算新的一下
    if (f.hit && s.hitAt >= 0) {
      emitHand(side, s, false);
      hand[side] = { ...newHand(f), hitAt: 0 };
      return;
    }
    const descended = s.hitAt >= 0 || s.peak - s.minPF >= TRACE_TUNING.HAND_MIN_DEPTH;
    // 這一下結束：已經下擊過，且從谷底回升超過 REVERSAL
    if (descended && f.pf > s.minPF + TRACE_TUNING.HAND_REVERSAL && !f.hit) {
      s.frames.push(f); // 回升那一幀也畫進過程（看得到手從谷底彈起）；谷底、觸發幀不受影響
      emitHand(side, s, false);
      hand[side] = newHand(f);
      return;
    }
    // 還沒真的下擊、PF 又創新高 → 手還在往上抬，從這裡重新起算
    // ⚠ 這一幀本身可能就觸發了（例如門檻剛被調高、手正往上抬就到線）：觸發要帶著，
    //   App 0.7.3 以前這裡把它丟掉，報表上那一擊就沒有對應的過程（forgeAnalysis 2026-12-22，右手 1.23 秒）。
    if (!descended && f.pf > s.peak) {
      hand[side] = { ...newHand(f), hitAt: f.hit ? 0 : -1 };
      return;
    }
    // 關鍵幀（觸發那一幀；沒響則谷底）會被切掉 → 這一下到上一幀為止先收尾（標 cut），這一幀起算新的一下。
    // 加這一幀之前判斷：這一幀本身成為新的關鍵幀（第一次觸發、或沒響時的新谷底）就不必收尾。
    // App 0.7.3 以前直接切掉並把位置夾成 0：「有響」還在，時間、谷底、手速卻換成後面停手那段的值
    // （forgeAnalysis 2026-12-22，左手 2.91 秒響的一擊被記成 3.38 秒、手速 2.31 < 門檻 3.53 卻有響）。
    if (s.frames.length >= TRACE_TUNING.MAX_FRAMES) {
      const fIsKey = s.hitAt < 0 && (f.hit || f.pf < s.minPF);
      const keyAt = s.hitAt >= 0 ? s.hitAt : s.minAt;
      if (!fIsKey && keyAt < s.frames.length + 1 - TRACE_TUNING.MAX_FRAMES) {
        emitHand(side, s, false, true);
        hand[side] = { ...newHand(f), hitAt: f.hit ? 0 : -1 };
        return;
      }
    }
    s.frames.push(f);
    const i = s.frames.length - 1;
    if (f.pf < s.minPF) {
      s.minPF = f.pf;
      s.minAt = i;
    }
    if (f.hit && s.hitAt < 0) s.hitAt = i;
    if (s.frames.length > TRACE_TUNING.MAX_FRAMES) {
      const drop = s.frames.length - TRACE_TUNING.MAX_FRAMES;
      // 留最後這些幀（關鍵幀還在，見上）；起點 PF（peak）已記在 s.peak，不受影響
      s.frames.splice(0, drop);
      s.minAt -= drop;
      if (s.hitAt >= 0) s.hitAt -= drop;
      if (s.minAt < 0) {
        // 有響、谷底在觸發之前被切掉 → 在留下的幀裡重新找
        let m = 0;
        s.frames.forEach((x, j) => x.pf < s.frames[m].pf && (m = j));
        s.minAt = m;
        s.minPF = s.frames[m].pf;
      }
    }
  }

  // ─── 膝 ─────────────────────────────────────────────────────────────

  function kneeBlock(f) {
    if (f.mask) return "masked";
    if (f.t - f.lastHitMs < f.thr.cooldownMs) return "cooldown";
    if (f.dy < f.thr.windowDropHit) return "drop";
    if (f.dy < f.thr.windowDropStrongHit && f.pk < f.thr.peakSpeedHit) return "speed";
    if (f.xy > f.thr.maxXyRatio) return "xy";
    if (f.dfr < f.thr.downFrameRatioHit) return "dfr";
    if (!f.arm) return "unarmed";
    return null;
  }

  /**
   * 這一幀膝蓋給紀錄用的樣子（null = 看不到）。膝蓋觸發開著：照 poseLoop 的判斷結果。
   * 關著：poseLoop 不判斷，這裡照 monitoringKneeKickConditions 的順序模擬一份武裝／冷卻
   * （手擊遮罩照 poseLoop 算的），would = 「開著的話這一幀會觸發」。模擬只給紀錄看，不發聲。
   */
  function kneeView(side, k, t, kOn) {
    if (!k || !k.thr) return null;
    const sim = kneeSim[side];
    if (kOn) {
      sim.arm = false; // 重新關掉時從頭模擬
      sim.last = -Infinity;
      return { ...k, off: false, would: false, ok: kneeOkBits(k, t) };
    }
    const thr = k.thr;
    if (k.mask) sim.arm = false;
    let would = false;
    if (t - sim.last >= thr.cooldownMs) {
      if (k.dy <= thr.windowDropRelease) sim.arm = true;
      would =
        sim.arm &&
        k.dy >= thr.windowDropHit &&
        (k.dy >= thr.windowDropStrongHit || k.pk >= thr.peakSpeedHit) &&
        k.xy <= thr.maxXyRatio &&
        k.dfr >= thr.downFrameRatioHit;
      if (would) {
        sim.last = t;
        sim.arm = false;
      }
    }
    const v = { ...k, hit: false, arm: sim.arm, lastHitMs: sim.last, off: true, would };
    v.ok = would ? 127 : kneeOkBits(v, t);
    return v;
  }

  function emitKnee(side, s, lost, cut = false) {
    const fs = s.frames;
    const hitAt = fs.findIndex((f) => f.hit);
    const wouldAt = fs.findIndex((f) => f.would);
    const trigAt = hitAt >= 0 ? hitAt : wouldAt;
    let maxAt = 0;
    fs.forEach((f, j) => f.dy > fs[maxAt].dy && (maxAt = j));
    const key = fs[trigAt >= 0 ? trigAt : maxAt];
    const t0 = fs[0].t;
    const thr = key.thr;
    // 膝蓋觸發關閉：hit 一定 false；會響的 reason = "off"、would: true，不會響的照樣記卡在哪
    const reason = hitAt >= 0 ? null : wouldAt >= 0 ? "off" : (kneeBlock(fs[maxAt]) ?? "drop");
    onStrike({
      type: "knee",
      side: SIDE_TAG[side],
      t: Math.round(key.t),
      hit: hitAt >= 0,
      ...(reason ? { reason } : {}),
      ...(s.off ? { off: true, would: wouldAt >= 0 } : {}),
      ...(cut ? { cut: true } : {}),
      ...(lost ? { lost: true } : {}),
      prof: profileKind(),
      dy: r3(fs[maxAt].dy),
      pk: r3(Math.max(...fs.map((f) => f.pk))),
      xy: r3(key.xy),
      dfr: r3(key.dfr),
      masked: fs.some((f) => f.mask),
      dur: Math.round(fs[fs.length - 1].t - t0),
      dropHit: r3(thr.windowDropHit),
      dropRel: r3(thr.windowDropRelease),
      dropStr: r3(thr.windowDropStrongHit),
      pkHit: r3(thr.peakSpeedHit),
      xyMax: r3(thr.maxXyRatio),
      dfrHit: r3(thr.downFrameRatioHit),
      scale: r3(key.scale),
      vis: r3(key.vis),
      // 完整過程：下落量 dy、峰值下降速度 pk、水平比 xy、下降幀比例 dfr、各條件逐項達標 ok（KNEE_OK 位元）（後三項 App 0.7.2 起）
      tr: {
        dt: fs.map((f) => Math.round(f.t - t0)),
        dy: fs.map((f) => r3(f.dy)),
        pk: fs.map((f) => r3(f.pk)),
        xy: fs.map((f) => r3(f.xy)),
        dfr: fs.map((f) => r3(f.dfr)),
        ok: fs.map((f) => f.ok),
      },
    });
  }

  function feedKnee(side, k, t, frame) {
    let s = knee[side];
    if (!k) {
      if (s) emitKnee(side, s, true);
      knee[side] = null;
      return;
    }
    // 中途開關膝蓋觸發：前一段先收尾
    if (s && s.off !== k.off) {
      emitKnee(side, s, false);
      knee[side] = s = null;
    }
    const f = { t, dy: k.dy, pk: k.pk, xy: k.xy, dfr: k.dfr, arm: k.arm, mask: k.mask, hit: k.hit, would: k.would, thr: k.thr, lastHitMs: k.lastHitMs, scale: frame.scale, vis: frame.vis, ok: k.ok };
    const on = f.hit || f.would || f.dy >= TRACE_TUNING.KNEE_NEAR_RATIO * k.thr.windowDropHit;
    if (!s) {
      if (on) knee[side] = { off: k.off, frames: [f] };
      return;
    }
    if (!on && f.dy <= k.thr.windowDropRelease) {
      emitKnee(side, s, false);
      knee[side] = null;
      return;
    }
    s.frames.push(f);
    if (s.frames.length > TRACE_TUNING.MAX_FRAMES) {
      // 觸發（或「開著會觸發」）那一幀會被切掉 → 先收尾，這一幀起算新的一段（同手的 cut）
      if (s.frames[0].hit || s.frames[0].would) {
        s.frames.pop();
        emitKnee(side, s, false, true);
        knee[side] = { off: k.off, frames: [f] };
        return;
      }
      s.frames.shift();
    }
  }

  // ─── 逐幀紀錄 ───────────────────────────────────────────────────────

  /** detectFrame → 一列（FRAME_COLS 的順序）。手看不到（pf = null）時該手整組 null */
  function frameRow(d, kv) {
    const h = (side) => {
      const x = d.hand[side];
      return x && x.pf != null ? x : null;
    };
    const L = h("left");
    const R = h("right");
    const kL = d.knee.left;
    const kR = d.knee.right;
    return [
      Math.round(d.t),
      r3(L?.pf), r3(R?.pf),
      r3(L?.sp), r3(R?.sp),
      r3(L?.spPk), r3(R?.spPk),
      r3(L?.line), r3(R?.line),
      b01(L?.arm), b01(R?.arm),
      b01(L?.hit), b01(R?.hit),
      r3(kL?.dy), r3(kR?.dy),
      b01(kL?.hit), b01(kR?.hit),
      r3(d.scale),
      r3(L?.spHit), r3(R?.spHit),
      L ? handOkBits(L, d.t) : null, R ? handOkBits(R, d.t) : null,
      kv.left?.ok ?? null, kv.right?.ok ?? null,
    ];
  }

  return {
    /** 每幀呼叫（main.js onFrame）；讀上一幀 poseLoop 寫的 state.detectFrame */
    feed() {
      const d = state.detectFrame;
      if (!d || d.t === lastT) return;
      lastT = d.t;
      const kv = { left: null, right: null };
      for (const side of SIDES) {
        feedHand(side, d.hand[side], d.t, d.vis);
        kv[side] = kneeView(side, d.knee[side], d.t, d.kOn);
        feedKnee(side, kv[side], d.t, d);
      }
      if (onFrame) onFrame(frameRow(d, kv));
    },

    /** 收掉進行中的過程（關鏡頭、換玩家）：有下擊深度或已觸發的照記，標 lost */
    flush() {
      for (const side of SIDES) {
        if (hand[side]) emitHand(side, hand[side], true);
        if (knee[side]) emitKnee(side, knee[side], true);
        hand[side] = null;
        knee[side] = null;
      }
      lastT = null;
    },

    /**
     * 目前的動態門檻（門檻調整事件附上；未校準為 null）。
     * 直接讀 state 的 profile 與 visibilityThreshold（不是 detectFrame：那是上一幀的，門檻剛改時還沒更新）。
     * line = PF_HIT + 寬容量 + 最近一幀的提膝補償（補償每幀變，這只是參考值）。
     */
    thresholds() {
      const profile = state.calibrationProfile;
      if (!profile) return null;
      const h = (side) => {
        const p = getZoneParams(profile, side, "front");
        if (!p) return null;
        const adj = state.detectFrame?.hand?.[side]?.adj ?? 0;
        return { base: r3(p.PF_HIT), line: r3(p.PF_HIT + TUNING.PF_HIT_SLACK + adj), spHit: r3(p.SPEED_HIT * TUNING.SPEED_HIT_SCALE) };
      };
      const k = (side) => {
        const t = getKneeThresholds(profile, side);
        return { dropHit: r3(t.windowDropHit), dropRel: r3(t.windowDropRelease), dropStr: r3(t.windowDropStrongHit) };
      };
      return {
        prof: profileKind(),
        vis: r3(state.visibilityThreshold),
        hand: { L: h("left"), R: h("right") },
        knee: { L: k("left"), R: k("right") },
      };
    },
  };
}
