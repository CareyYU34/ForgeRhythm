/**
 * songMode/hitRouter.js
 *
 * 職責：把姿態偵測產生的打擊，依當前模式分流。
 *
 * ═══ 這是整個整合的接點 ═══
 *
 * main.js 原本傳給 createPredictWebcam 的是 audioEngine 的 playZone，
 * 改為傳本模組的 route。簽章完全一致：
 *
 *     route(side, zoneId, zoneSound)
 *
 * ⚠ 因此 poseEngine/ 整個資料夾一行都不用改。
 *   如果實作到一半發現非改 poseLoop 不可，代表接點選錯了 —— 回頭看這裡。
 *
 * ═══ 時間紀律 ═══
 *
 * 發聲路徑上有兩個與時間有關的判斷，兩個都在本模組：
 *
 *   1. 前奏閘門       —— 第一顆 onset 之前不推進游標
 *   2. 區塊對齊的觸發 —— 呼叫 session.syncBlock（判斷邏輯在 songSession）
 *
 * 兩者都刻意不下沉到 sequencer，sequencer 才能保持「完全不知道時間存在」。
 *
 * ═══ 部位配對閘門 ═══
 *
 * 除了上面兩個時間判斷，還有一個「部位」判斷也留在本層。依 limbMode：
 *   "off"      不配對，任何部位都推進；
 *   "standard" 大鼓（kick）限膝蓋、其餘限手部；
 *   "allKnee"  全部音符都限膝蓋。
 * 部位不符不推進游標。同樣不下沉到 sequencer —— sequencer 連「打擊來自哪個
 * 部位」都不該知道。
 *
 * ═══ 已知瑕疵（本版接受）═══
 *
 * poseLoop 在觸發 hitEffects 前會檢查 zoneSound[key] !== "none"。
 * 歌曲模式繞過 zoneSound，所以使用者若把某區設成靜音，該區在歌曲模式下
 * 仍會發聲但不會有打擊特效。不影響發聲正確性，本版不處理。
 */

import { TUNING } from "./tuning.js";
import { midiRequiresKnee, isCrashMidi } from "../audioEngine.js";

/**
 * @param {Object}   deps
 * @param {Function} deps.getSession      回傳當前正在播放的 session
 *   （songSession 或 partSession；兩者鴨子介面一致）。無人在播回傳 null。
 * @param {Object}   deps.audio          擴充後的 audioEngine（整個物件）
 * @param {Function} deps.freePlayZone   原本的 playZone，自由模式用
 * @param {Object}   deps.songUI         歌曲模式的 UI 更新介面
 * @param {Function} deps.getTransport   取得當前 active transport
 * @param {Function} [deps.getLimbMode] 取得部位配對模式："off"｜"standard"｜"allKnee"（預設 "off"）
 * @param {Function} [deps.freePlayAccent] 自由模式的重音預覽 (n, zoneSound) → { left, right }
 * @param {Function} [deps.onSessionHit] 歌曲中每一擊派發後通知 (res, side, zoneId)，res.report = 打擊紀錄：
 *   自由節奏見 grooveSongSession reportOf；照譜打／分部見 reportChartHit（前奏、部位不符不推進的也算）。
 *   main.js 接到 hitReporter，只讀，不影響發聲
 */
export function createHitRouter({
  getSession,
  audio,
  freePlayZone,
  songUI,
  getTransport,
  getLimbMode,
  freePlayAccent,
  onSessionHit,
}) {
  /**
   * 照譜打／分部模式一擊的打擊紀錄（欄位同自由節奏，見 grooveSongSession reportOf）。
   * res：pre 第一顆音符前（不推進）／limb 部位不符（不推進）／hit 打到第 idx 顆／exhausted 譜面已打完。
   * 只讀、只在 onSessionHit 有人收時才算。
   */
  function reportChartHit(session, side, zoneId, nowMs, res, idx = null) {
    if (!onSessionHit) return;
    const chart = session.getChart?.();
    const L = chart?.onsetList ?? [];
    const onset = idx != null ? L[idx] : null;
    const next = idx != null ? L[idx + 1] : null;
    const bpm = chart?.baseBpm;
    const report = {
      song: session.getSong?.()?.id ?? null,
      vt: +(nowMs / 1000).toFixed(3),
      res,
      g: null,
      kind: "chart",
      step: idx,
      beats: onset && next && bpm ? +((((next.time - onset.time) / 1000) * bpm) / 60).toFixed(4) : null,
      seg: false,
      reset: false,
      notes: onset ? [onset.midi] : [],
    };
    if (onset) report.dt = +((nowMs - onset.time) / 1000).toFixed(3);
    onSessionHit({ report }, side, zoneId);
  }

  return {
    /**
     * 簽章必須與 audioEngine.playZone 完全一致 ——
     * poseLoop 以三個參數呼叫，且不知道自己呼叫的是誰。
     */
    route(side, zoneId, zoneSound) {
      // ── 取當前在播的 session（歌曲模式或分部模式）──
      const session = getSession?.();

      // ── 非歌曲模式：原路發聲 ──
      if (!session || !session.isPlaying()) {
        freePlayZone(side, zoneId, zoneSound);
        return;
      }

      // ── 自由節奏玩法（grooveSongSession）：打一下走一步，段落照影片時間 ──
      //   沒有 sequencer；派發規則在 grooveSongPlayer。不套部位配對 —— 自由打，不被卡住。
      //   時間一樣在這裡只讀一次。
      if (typeof session.hit === "function") {
        const res = session.hit(getTransport?.()?.getCurrentTime() ?? 0);
        if (res) onSessionHit?.(res, side, zoneId);
        return;
      }

      const sequencer = session.getSequencer();
      if (!sequencer) {
        freePlayZone(side, zoneId, zoneSound);
        return;
      }

      // ⚠ 本次呼叫只讀一次時鐘。
      //   兩次讀取可能落在不同區塊，會讓閘門與對齊各自用不同的時間，
      //   在小節線附近造成間歇性錯音。
      const transport = getTransport?.();
      const nowMs = (transport?.getCurrentTime() ?? 0) * 1000;

      // ── 前奏閘門 ───────────────────────────────────────────────────────
      //
      // 純序列不看時間，因此「譜面範圍外」的保護不會自動存在。
      // 若不擋，使用者在 12 秒前奏隨手打三下就會吃掉譜面開頭三顆。
      //
      // 發輕的節拍器音而非靜音：使用者能確認系統有反應，
      // 同時聽得出「這一下不算數」。
      //
      // ⚠ 必須在 syncBlock 之前。syncBlock 內雖然也擋了前奏期，
      //   但依賴那一層會讓「前奏期不推進游標」橫跨兩個模組。
      if (nowMs < session.getFirstOnsetMs()) {
        audio.scheduleCue(audio.now() + 0.001, {
          id: TUNING.CUE_SAMPLE_ID_NORMAL,
          gain: TUNING.PREROLL_CUE_GAIN,
        });
        reportChartHit(session, side, zoneId, nowMs, "pre");
        return; // ⚠ 不推進游標
      }

      // ── 區塊對齊 ───────────────────────────────────────────────────────
      //
      // ⚠ 為什麼打擊路徑上也要呼叫一次：
      //   換頁由 hudLoop（rAF，約 16 ms 一次）驅動，打擊是事件驅動的。
      //   落在那個空窗內的打擊會從「尚未對齊的舊游標」取音，
      //   症狀是偶爾響錯一顆，且極難重現。
      //
      //   syncBlock 是冪等的，同一區塊內重複呼叫會在第一個判斷就返回，
      //   成本是一次整數比較。
      if (session.syncBlock(nowMs)) {
        // 這一下打擊剛好跨過區塊邊界，格線需要重畫
        songUI.invalidateBlock();
      }

      // ── 部位配對閘門 ───────────────────────────────────────────────────
      //
      // 讓身體打擊與鼓組物理對應。依 limbMode 決定「下一顆該用膝蓋還是手」：
      //   standard → 大鼓（kick）限膝蓋（heel），其餘限手部（front）
      //   allKnee  → 全部音符都限膝蓋（heel）
      // 部位不符就不推進游標，只發輕的節拍器提示音 —— 語意與前奏閘門一致：
      // 「有反應，但不算數」。
      //
      // ⚠ 必須在 syncBlock 之後 peek —— 對齊前的游標可能指向錯的一顆，
      //   會依「不該偵測的音」去比對部位。
      // ⚠ 判斷用 peek 不推進；真正推進交給下方的 sequencer.hit()，
      //   sequencer 依舊完全不看部位、不看時間。
      const limbMode = getLimbMode ? getLimbMode() : "off";
      if (limbMode !== "off") {
        const next = sequencer.peek(1)[0];
        // next 不存在代表譜面已打完，交給 hit() 回報 exhausted，不在此攔。
        if (next) {
          const isKneeHit = zoneId === "heel";
          const requireKnee =
            limbMode === "allKnee" ? true : midiRequiresKnee(next.midi);
          if (requireKnee !== isKneeHit) {
            audio.scheduleCue(audio.now() + 0.001, {
              id: TUNING.CUE_SAMPLE_ID_NORMAL,
              gain: TUNING.PREROLL_CUE_GAIN,
            });
            reportChartHit(session, side, zoneId, nowMs, "limb", sequencer.getCursor?.() ?? null);
            return; // ⚠ 部位不符，不推進游標
          }
        }
      }

      // ── 派發：打一下走一顆 ──────────────────────────────────────────────
      const res = sequencer.hit();
      if (res.midi !== null) audio.playMidi(res.midi, 1);

      songUI.onHitResult(res, sequencer);
      reportChartHit(session, side, zoneId, nowMs, res.exhausted ? "exhausted" : "hit", res.exhausted ? null : res.cursorIndex - 1);
    },

    /**
     * 接下來 n 擊內是否有 crash（畫面重音抬手用，見 poseEngine/accentPose.js）。
     * 分流與 route 相同：歌曲／分部模式看譜面游標，其餘交給自由模式。
     *
     * ⚠ 只 peek，不推進游標、不呼叫 syncBlock（對齊由 hudLoop 與打擊路徑負責）。
     *   不知道下一擊是哪隻手（膝蓋），左右相同。依部位配對：
     *   off → 手、膝都可能；standard → crash 限手部；allKnee → 限膝蓋。
     */
    getUpcomingAccent(n, zoneSound) {
      const playing = getSession?.()?.isPlaying() ? getSession() : null;
      // 自由節奏玩法：不預告重音（下一擊響什麼取決於打的時間）
      if (playing && typeof playing.hit === "function") {
        return { left: false, right: false, leftKnee: false, rightKnee: false };
      }
      const sequencer = playing ? playing.getSequencer() : null;
      if (!sequencer) {
        return (
          freePlayAccent?.(n, zoneSound) ?? {
            left: false,
            right: false,
            leftKnee: false,
            rightKnee: false,
          }
        );
      }
      const on = sequencer.peek(n).some((o) => isCrashMidi(o.midi));
      const limbMode = getLimbMode ? getLimbMode() : "off";
      const hand = on && limbMode !== "allKnee";
      const knee = on && limbMode !== "standard";
      return { left: hand, right: hand, leftKnee: knee, rightKnee: knee };
    },
  };
}
