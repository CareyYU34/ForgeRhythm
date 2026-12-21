/**
 * songMode/grooveSongPlayer.js
 *
 * 職責：「自由節奏」玩法的派發規則 —— 歌曲照影片時間走，玩家照自己的速度打。
 *
 * ═══ 規則（使用者 2026-12-20 定案）═══
 *
 *   1. groove 段：打一下走一步，什麼時候打都響。步驟照鼓譜實際每一小節（點綴、段落開頭都照譜），
 *      不加 swing、不自動加 crash（crash 只在譜上有的地方出現）。
 *      玩家打得比音樂快、提早走完這段 → 重複這個 groove 的代表小節，直到音樂換段。
 *   2. 換段照影片時間：音樂進到下一段（提前 ALIGN_TOLERANCE_MS 判定），下一擊就從新段第一步開始。
 *      玩家落後沒打完的部分直接捨棄 —— 段落永遠跟音樂對齊。
 *   3. fill 段：照歌曲時間開始，不能提早（fill 小節開始前都還在打 groove）。
 *      · 打一下 → 立刻響「下一顆還沒響的 fill 音」，但它最多只能比譜面早 GROOVE_SONG_CLAIM_BEATS 拍；
 *        再早就不出聲、不搶音（fill 不會超前音樂太多）。
 *      · 玩家沒打到、時間到了 → 系統在譜面時間小聲補上（GROOVE_SONG_AUTO_GAIN）。
 *        fill 不縮減：每顆都還是要玩家打，只有時間到了還沒打到的才補。
 *      · 打晚了一點（GROOVE_SONG_LATE_GRACE_SEC 內）→ 算打到剛剛補的那顆：補音還沒響就取消、
 *        改成玩家這一下大聲響；已經響了就只記成打到（不重複響）。不然晚一點點的打擊會去搶下一顆，
 *        之後每一下都提早、一路錯下去。
 *   4. 第一段之前（前導倒數期間）：不出聲。
 *   ⚠ 這個玩法不響節拍器提示音（照譜打的「有反應但不算數」那一下）：
 *     蓋在伴奏上很影響聽感（使用者實測 2026-12-20）。前導倒數的節拍器在 session，不受影響。
 *
 * ═══ 時間紀律 ═══
 *
 *   本模組不讀時鐘。nowSec（影片時間）與 audioNow（AudioContext 時間）一律由呼叫端傳入：
 *     · hit(nowSec)            打擊路徑（hitRouter），每次打擊讀一次時鐘
 *     · tick(nowSec, audioNow) main.js 的 hudLoop 每幀呼叫，負責 fill 的補音排程
 *   兩者讀同一個 transport，所以「哪一段」的判斷一致。
 *   ⚠ 影片可以變速（videoAdapter supportsRate = true）：補音時間 = 影片秒差 ÷ 播放速度，
 *     由呼叫端把目前速度傳進 tick。排出去之後才變速，只差 LOOKAHEAD 內的那一兩顆，可忽略。
 *
 * ═══ 補音只排「快到的」═══
 *
 *   補音在 tick 裡只排 LOOKAHEAD 秒內的那幾顆。排了就交給音訊時鐘，不能再被玩家搶 ——
 *   所以 LOOKAHEAD 要短（玩家仍搶得到快到的那顆），又要長過一幀（不會漏排）。
 *   暫停／seek 時呼叫 stop() 停掉已排的補音，再 resync(nowSec)。
 */

import { TUNING } from "./tuning.js";

/**
 * @param {Object} deps
 * @param {Object} deps.form   songForm.buildSongForm 的輸出
 * @param {Object} deps.audio  audioEngine（用 playMidi、playMidiAt、now）
 */
export function createGrooveSongPlayer({ form, audio }) {
  const { sections, grooves, bars } = form;
  const TOL = TUNING.ALIGN_TOLERANCE_MS / 1000;

  /** 目前打擊所在的段落（-1 = 還沒開始） */
  let secIdx = -1;
  /** 這一段走到第幾步 */
  let stepIdx = 0;
  /** 提早走完 groove 段後，重複代表小節走到第幾步 */
  let loopIdx = 0;
  /** fill 段：已經響過（打到或已排補音）的步 → Set，key = 段落 index */
  const fillDone = new Map();
  /** 已排程、還沒播完的補音節點（暫停／seek 要停掉） */
  let autoNodes = [];
  /** 最近排的補音（給「打晚一點」認領）：{ si, k, time, when, nodes, claimed } */
  let recentAutos = [];
  /** 確定沒被玩家認領的補音（同 recentAutos 的元素），等 takeSettledAutos 取走 */
  let settled = [];

  const stats = { hits: 0, preroll: 0, groove: 0, loop: 0, fillHit: 0, fillEarly: 0, fillAuto: 0, fillStale: 0 };

  const doneOf = (i) => {
    if (!fillDone.has(i)) fillDone.set(i, new Set());
    return fillDone.get(i);
  };

  /** 影片時間 → 段落（提前 TOL 判定：踩在小節線前一點的重拍算新段） */
  const sectionAt = (nowSec) => form.sectionIndexAt(nowSec + TOL);

  /** 影片時間所在小節的一拍幾秒（對拍後每小節速度不同） */
  function beatSecAt(sec) {
    const b = bars.find((x) => sec >= x.startSec && sec < x.endSec) ?? bars[bars.length - 1];
    return (b.endSec - b.startSec) / b.beats;
  }

  /**
   * 照譜面力度響（這首 0.5–0.76：hi-hat 輕、重拍重）；補音再乘 AUTO_GAIN。
   * 有伴奏時的整體壓低在 audioEngine 的伴奏避讓（TUNING.SONG_HIT_DUCK），不在這裡。
   */
  const gainOf = (n, k = 1) => (n.velocity ?? 1) * k;

  function play(notes) {
    for (const n of notes) audio.playMidi(n.midi, gainOf(n));
  }

  /**
   * 一次打擊。
   * @param {number} nowSec 影片時間（秒），呼叫端讀好
   * @returns {{kind: "pre"|"groove"|"loop"|"fill"|"fillEarly", sectionIndex: number,
   *            stepIndex: number|null, loopStep?: number, late?: boolean, notes: Array, sectionChanged: boolean}}
   *   loopStep：kind "loop" 時，這一擊是代表小節的第幾步（打擊紀錄用）
   */
  function hit(nowSec) {
    stats.hits++;
    const si = sectionAt(nowSec);
    if (si < 0) {
      stats.preroll++;
      return { kind: "pre", sectionIndex: -1, stepIndex: null, notes: [], sectionChanged: false };
    }

    const sectionChanged = si !== secIdx;
    if (sectionChanged) {
      secIdx = si;
      stepIdx = 0;
      loopIdx = 0;
    }
    const sec = sections[si];

    if (sec.kind === "groove") {
      if (stepIdx < sec.steps.length) {
        const st = sec.steps[stepIdx];
        play(st.notes);
        stats.groove++;
        return { kind: "groove", sectionIndex: si, stepIndex: stepIdx++, notes: st.notes, sectionChanged };
      }
      // 提早走完：重複代表小節
      const core = grooves[sec.groove].steps;
      const loopStep = loopIdx++ % core.length;
      const st = core[loopStep];
      play(st.notes);
      stats.loop++;
      return { kind: "loop", sectionIndex: si, stepIndex: null, loopStep, notes: st.notes, sectionChanged };
    }

    // ── fill：先看是不是晚一點點打到剛補的那顆 ──
    const late = recentAutos.find(
      (a) => a.si === si && !a.claimed && Math.abs(a.time - nowSec) <= TUNING.GROOVE_SONG_LATE_GRACE_SEC,
    );
    if (late) {
      late.claimed = true;
      stats.fillAuto--;
      stats.fillHit++;
      const notes = sec.steps[late.k].notes;
      const audioNow = audio.now();
      if (late.when > audioNow + 0.005) {
        // 補音還沒響：取消，改由玩家這一下大聲響
        for (const node of late.nodes) {
          try {
            node.stop();
          } catch {
            /* 已停止 */
          }
        }
        play(notes);
        return { kind: "fill", sectionIndex: si, stepIndex: late.k, notes, sectionChanged, late: false };
      }
      // 已經響了：記成打到，不重複響
      return { kind: "fill", sectionIndex: si, stepIndex: late.k, notes: [], sectionChanged, late: true };
    }

    // ── fill：搶下一顆還沒響的，最多早 CLAIM_BEATS 拍 ──
    const done = doneOf(si);
    const j = sec.steps.findIndex((_, k) => !done.has(k));
    if (j >= 0 && sec.steps[j].time <= nowSec + TUNING.GROOVE_SONG_CLAIM_BEATS * beatSecAt(nowSec)) {
      done.add(j);
      play(sec.steps[j].notes);
      stats.fillHit++;
      return { kind: "fill", sectionIndex: si, stepIndex: j, notes: sec.steps[j].notes, sectionChanged };
    }
    // 太早（或這段 fill 已經全部響完）：不出聲、不搶音
    stats.fillEarly++;
    return { kind: "fillEarly", sectionIndex: si, stepIndex: null, notes: [], sectionChanged };
  }

  /**
   * 每幀呼叫：fill 裡快到時間、還沒被打到的音，排程小聲補上。
   * @param {number} nowSec   影片時間（秒）
   * @param {number} audioNow AudioContext 目前時間（秒）
   * @param {number} [rate=1] 影片播放速度
   * @returns {Array<{sectionIndex: number, stepIndex: number, time: number}>} 這一幀排了哪些補音（畫面用）
   */
  function tick(nowSec, audioNow, rate = 1) {
    const r = rate > 0 ? rate : 1;
    const out = [];
    const horizon = nowSec + TUNING.GROOVE_SONG_LOOKAHEAD_SEC;
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      if (sec.kind !== "fill") continue;
      if (sec.startSec > horizon || sec.endSec < nowSec - 1) continue;
      const done = doneOf(i);
      sec.steps.forEach((st, k) => {
        if (done.has(k) || st.time > horizon) return;
        done.add(k);
        if (st.time < nowSec - TUNING.GROOVE_SONG_STALE_SEC) {
          stats.fillStale++; // 過期太久（分頁在背景）：不補，免得一次全響
          return;
        }
        const when = audioNow + Math.max(0, st.time - nowSec) / r;
        const nodes = [];
        for (const n of st.notes) {
          const node = audio.playMidiAt(n.midi, when, gainOf(n, TUNING.GROOVE_SONG_AUTO_GAIN));
          if (node) nodes.push(node);
        }
        autoNodes.push(...nodes);
        recentAutos.push({ si: i, k, time: st.time, when, nodes, claimed: false });
        stats.fillAuto++;
        out.push({ sectionIndex: i, stepIndex: k, time: st.time });
      });
    }
    // 播完的節點不用留（只保留最近的，夠暫停時停掉還沒響的）
    if (autoNodes.length > 64) autoNodes = autoNodes.slice(-32);
    // 過了「打晚一點」的認領期還沒被認領 → 確定是系統補的（打擊紀錄用，見 takeSettledAutos）
    recentAutos = recentAutos.filter((a) => {
      if (a.time >= nowSec - TUNING.GROOVE_SONG_LATE_GRACE_SEC) return true;
      if (!a.claimed) settled.push(a);
      return false;
    });
    return out;
  }

  /** 停掉已排程、還沒響的補音（暫停、seek、退出時） */
  function stop() {
    for (const node of autoNodes) {
      try {
        node.stop();
      } catch {
        /* 已停止 */
      }
    }
    autoNodes = [];
    recentAutos = [];
  }

  /**
   * 暫停：停掉還沒響的補音，並把它們退回「待補」—— 繼續播放時照樣會補。
   * 不動段落與步數（暫停前後打的是同一段）。
   */
  function pause(nowSec) {
    for (const a of recentAutos) {
      if (!a.claimed && a.time >= nowSec) {
        fillDone.get(a.si)?.delete(a.k);
        stats.fillAuto--;
      } else if (!a.claimed) {
        settled.push(a); // 暫停前已經響了：算系統補的
      }
    }
    stop();
  }

  /**
   * seek 之後重新對齊：已經過去的 fill 音當作響過（不補），之後的重新等待；
   * 下一擊從當下所在段落的第一步開始。
   */
  function resync(nowSec) {
    stop();
    fillDone.clear();
    sections.forEach((sec, i) => {
      if (sec.kind !== "fill") return;
      sec.steps.forEach((st, k) => {
        if (st.time < nowSec) doneOf(i).add(k);
      });
    });
    secIdx = -1;
    stepIdx = 0;
    loopIdx = 0;
  }

  return {
    hit,
    tick,
    stop,
    pause,
    resync,
    getStats: () => ({ ...stats }),
    /**
     * 取走「確定是系統補的」補音（過了認領期、或暫停前已經響了）：
     * [{ sectionIndex, stepIndex, time（譜面秒數）, when（AudioContext 時間）}]。打擊紀錄用。
     * ⚠ seek／退出時（stop）認領期內的那一兩顆不會出現在這裡。
     */
    takeSettledAutos() {
      const out = settled.map((a) => ({ sectionIndex: a.si, stepIndex: a.k, time: a.time, when: a.when }));
      settled = [];
      return out;
    },
    /** 目前打擊所在段落與步數（畫面用） */
    getPosition: () => ({ sectionIndex: secIdx, stepIndex: stepIdx }),
    /** fill 段第 k 步是否已經響過（打到或已補） */
    isFillStepDone: (i, k) => !!fillDone.get(i)?.has(k),
  };
}
