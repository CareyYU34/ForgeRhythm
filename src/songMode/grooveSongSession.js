/**
 * songMode/grooveSongSession.js
 *
 * 職責：歌曲模式「自由節奏」玩法的生命週期（manifest 的 mode: "grooveSong"）。
 *
 *   IDLE ──選歌──> LOADING ──資產就緒──> ARMED ──姿態就緒──> PLAYING ──> 退出
 *
 * 與 songSession（照譜打）互斥，共用 songUI 的影片版面與 hitRouter / hudLoop。
 * 不同的地方：
 *   · 沒有 sequencer / barGrid / 格線 —— 打擊交給 grooveSongPlayer（打一下走一步，段落照影片時間）。
 *   · 前導倒數放在「影片開始之前」：這首歌第一小節在 0.39 秒就開始，影片裡塞不下 count-in，
 *     所以姿態就緒後先響 GROOVE_SONG_COUNTIN_BARS 小節的節拍器（第一小節的速度，每小節第一拍重音）、
 *     畫面倒數（2 小節 = 8/7/…/1），
 *     再開始播影片，讓第一小節剛好接在最後一下之後。倒數期間的打擊不出聲（第一段之前）。
 *   · 畫面是 grooveHud 的歌曲時間軌道（setSong / onSongHit / onSongAuto）。
 *
 * ═══ 時間紀律（同 songSession）═══
 *   hitRouter 每次打擊讀一次時鐘，呼叫 hit(nowSec)；hudLoop 每幀讀一次，呼叫 frame(nowSec)。
 *   本模組與 grooveSongPlayer 都不自己讀時鐘。
 */

import { TUNING } from "./tuning.js";
import { buildSongForm } from "./songForm.js";
import { createGrooveSongPlayer } from "./grooveSongPlayer.js";
import { createVideoAdapter } from "../transport/videoAdapter.js";
import { perfLog } from "../poseEngine/perfLog.js";

const PHASES = { IDLE: "IDLE", LOADING: "LOADING", ARMED: "ARMED", PLAYING: "PLAYING" };

/**
 * @param {Object}   deps
 * @param {Object}   deps.state        讀 calibrationProfile（就緒閘門）
 * @param {Object}   deps.audio        audioEngine（整個物件）
 * @param {Function} deps.getTransport
 * @param {Function} deps.setTransport
 * @param {Object}   deps.songUI
 * @param {Object}   deps.hud          grooveHud（setSong / clearSong / onSongHit / onSongAuto / songResync）
 * @param {Function} [deps.onNotice]
 */
export function createGrooveSongSession({ state, audio, getTransport, setTransport, songUI, hud, onNotice }) {
  let phase = PHASES.IDLE;
  let form = null;
  let player = null;
  let currentSong = null;
  /** 鼓譜最後一顆音的時間（ms，謝幕字樣用） */
  let chartEndMs = Infinity;
  let armTimerId = null;
  /** 每次 enter 遞增：await 中途被退出／切歌時，舊的 enter 不再往下做 */
  let token = 0;
  /**
   * 前導倒數：{ a0, beatSec, timer }。a0 = 第 1 下節拍器的 AudioContext 時間。
   * 倒數的畫面用「虛擬時間」(audio.now() − a0) 驅動 songUI.updateCountdown，
   * 因為這段期間影片還沒動（影片時間停在 0）。
   */
  let countIn = null;
  /** 退出時還沒被取走的系統補音紀錄（takeAutoReports 的格式） */
  let leftoverAutos = [];

  function clearCountIn() {
    if (countIn?.timer != null) clearTimeout(countIn.timer);
    countIn = null;
  }

  function notice(msg) {
    if (typeof onNotice === "function") onNotice(msg);
    else if (msg) console.warn("[grooveSongSession]", msg);
  }

  function clearArmTimer() {
    if (armTimerId !== null) {
      clearInterval(armTimerId);
      armTimerId = null;
    }
  }

  function startPlaying() {
    if (phase !== PHASES.ARMED) return;
    phase = PHASES.PLAYING;
    songUI.hideWaitingPose();
    const transport = getTransport();
    if (!transport) return;
    if (!audio.isReady?.()) {
      transport.play(); // 音訊還沒啟動（理論上不會：開鏡頭就啟動了）→ 不倒數，直接播
      return;
    }

    // ── 前導倒數：COUNTIN_BARS 小節，第一小節的拍速 ──
    const bar1 = form.bars[0];
    const beatSec = (bar1.endSec - bar1.startSec) / bar1.beats;
    const n = Math.max(1, TUNING.GROOVE_SONG_COUNTIN_BARS) * bar1.beats;
    const a0 = audio.now() + TUNING.GROOVE_SONG_COUNTIN_DELAY_SEC;
    const cues = [];
    for (let k = 0; k < n; k++) {
      const accent = k % bar1.beats === 0;
      audio.scheduleCue(a0 + k * beatSec, {
        id: accent ? TUNING.CUE_SAMPLE_ID_ACCENT : TUNING.CUE_SAMPLE_ID_NORMAL,
        gain: accent ? TUNING.CUE_ACCENT_GAIN : TUNING.CUE_NORMAL_GAIN,
      });
      // 格式同 cueTrack：songUI 顯示 CUE_COUNT − beat + 1。
      // beat 往前推成負數，讓顯示從 n 倒數到 1（例：8 下 → 8,7,…,1）
      cues.push({ t: k * beatSec * 1000, accent, beat: k + 1 - (n - TUNING.CUE_COUNT) });
    }
    songUI.setCues(cues, n * beatSec * 1000);

    // 第一小節（影片 bar1.startSec 秒）落在第 n+1 拍 → 影片要在那之前 bar1.startSec 秒開始播
    const playAt = a0 + n * beatSec - bar1.startSec - (transport.getCurrentTime() ?? 0);
    countIn = { a0, beatSec, beats: n, timer: null };
    countIn.timer = setTimeout(
      () => {
        if (countIn) countIn.timer = null;
        if (phase === PHASES.PLAYING) getTransport()?.play();
      },
      Math.max(0, (playAt - audio.now()) * 1000),
    );
  }

  async function fetchJson(url, what) {
    const res = await fetch(encodeURI(url));
    if (!res.ok) throw new Error(`${what}載入失敗（HTTP ${res.status}）`);
    return res.json();
  }

  async function enter(song) {
    if (phase !== PHASES.IDLE) exit("switch");
    const my = ++token;
    phase = PHASES.LOADING;
    currentSong = song;

    try {
      const [chartJson, formJson] = await Promise.all([fetchJson(song.chart, "譜面"), fetchJson(song.form, "歌曲地圖")]);
      if (my !== token) return;
      form = buildSongForm(chartJson, formJson);
      chartEndMs = Math.max(...form.sections.flatMap((s) => s.steps.map((st) => st.time))) * 1000;
      player = createGrooveSongPlayer({ form, audio });

      getTransport()?.destroy();
      setTransport(null);
      songUI.enterSongLayout(song.title);
      // 沒有前導倒數、沒有格線
      songUI.setCues([], Infinity);
      songUI.showCuePhase();

      const adapter = createVideoAdapter({ videoEl: songUI.getVideoEl() });
      await adapter.load(song.video);
      if (my !== token) {
        adapter.destroy();
        return;
      }
      setTransport(adapter);

      adapter.on("pause", () => player?.pause(adapter.getCurrentTime()));
      adapter.on("playing", () => {
        // 倒數中使用者自己按了播放 → 倒數作廢（節拍器取消、倒數字收掉）
        if (countIn?.timer != null) {
          audio.cancelScheduled();
          clearCountIn();
          songUI.setCues([], Infinity);
          songUI.updateCountdown(0);
        }
      });
      adapter.on("seeking", () => {
        const t = adapter.getCurrentTime();
        player?.resync(t);
        hud.songResync(t);
      });
      adapter.on("ended", () => exit("ended"));

      hud.setSong(form);
      perfLog.log(
        "info",
        "grooveSong",
        `自由節奏：${song.title}，${form.sections.length} 段（fill ${form.sections.filter((s) => s.kind === "fill").length} 段）`,
        { sections: form.sections.map((s) => ({ kind: s.kind, groove: s.groove, bars: [s.startBar, s.endBar], steps: s.steps.length })) },
      );

      phase = PHASES.ARMED;
      songUI.showWaitingPose();
      if (state.calibrationProfile) startPlaying();
      else {
        armTimerId = setInterval(() => {
          if (state.calibrationProfile) {
            clearArmTimer();
            startPlaying();
          }
        }, TUNING.POSE_READY_POLL_MS);
      }
    } catch (err) {
      if (my !== token) return;
      notice(`歌曲載入失敗：${err.message}`);
      exit("error");
    }
  }

  /** @param {"ended"|"manual"|"camera-off"|"error"|"switch"} reason */
  function exit(reason = "manual") {
    if (phase === PHASES.IDLE) return;
    token++;
    clearArmTimer();
    clearCountIn();
    if (player) {
      player.stop();
      leftoverAutos = takeAutoReports(); // 退出前已確定的補音留給 main.js 下一幀取走
      const st = player.getStats();
      perfLog.log("info", "grooveSong", `結束（${reason}）：打擊 ${st.hits}，fill 打到 ${st.fillHit}、補 ${st.fillAuto}`, st);
    }
    audio.cancelScheduled();
    getTransport()?.destroy();
    setTransport(null);
    songUI.exitSongLayout();
    hud.clearSong();
    form = null;
    player = null;
    currentSong = null;
    phase = PHASES.IDLE;
    if (reason === "ended") songUI.showOutro();
    else songUI.resetOutro();
  }

  /** steps[i] 到下一步的拍數；最後一步算到 endTick（段落／代表小節結束） */
  function beatsAfter(steps, i, endTick) {
    const next = steps[i + 1]?.ticks ?? endTick;
    return +((next - steps[i].ticks) / form.ppq).toFixed(4);
  }

  /** 第 n 小節（1 起算）結束的 tick */
  const barEndTick = (n) => form.bars[n - 1].startTick + form.bars[n - 1].ticks;

  /**
   * 一擊的打擊紀錄（hitReporter.recordHit 的 hit，main.js 補上 src）。
   * 欄位沿用節奏循環（g／kind／step／beats／seg），另加歌曲專屬欄位，報表靠 song 分開：
   *   song  歌曲 id；vt 影片時間（秒）；res 派發結果（pre／groove／loop／fill／fillEarly）
   *   sec   段落 index；bar／beat 這一步在譜上的小節（1 起算）與小節內拍位置
   *   dt    打的時間 − 這一步的譜面時間（秒，負 = 比音樂早）；loop／沒響的沒有
   *   late  fill 打晚一點、補音已經響了（只記成打到）
   *   loop  重複代表小節時，是代表小節的第幾步（step 為 null）
   *   notes 這一擊響的 MIDI 音高
   */
  function reportOf(res, nowSec) {
    const sec = res.sectionIndex >= 0 ? form.sections[res.sectionIndex] : null;
    const rec = {
      song: currentSong?.id ?? null,
      vt: +nowSec.toFixed(3),
      res: res.kind,
      g: sec?.groove ?? null,
      kind: sec?.kind ?? "pre",
      step: res.stepIndex,
      beats: 0,
      seg: !!res.sectionChanged,
      reset: false,
      sec: res.sectionIndex,
      notes: res.notes.map((n) => n.midi),
    };
    let st = null;
    if (res.stepIndex != null && sec) {
      st = sec.steps[res.stepIndex];
      rec.beats = beatsAfter(sec.steps, res.stepIndex, barEndTick(sec.endBar));
      rec.dt = +(nowSec - st.time).toFixed(3);
    } else if (res.kind === "loop" && sec) {
      const g = form.grooves[sec.groove];
      st = g.steps[res.loopStep];
      rec.loop = res.loopStep;
      rec.beats = beatsAfter(g.steps, res.loopStep, barEndTick(g.coreBar));
    }
    if (st) {
      rec.bar = st.bar;
      rec.beat = +st.beat.toFixed(4);
    }
    if (res.late) rec.late = true;
    return rec;
  }

  /**
   * 取走這段期間「確定是系統補的」fill 音，整理成打擊紀錄（欄位同 reportOf，另標 auto: true、res: "auto"）。
   * when = 補音響的 AudioContext 時間：本模組不讀時鐘，由 main.js 換成 log 的時間。
   */
  function takeAutoReports() {
    const left = leftoverAutos;
    leftoverAutos = [];
    if (!player || !form) return left;
    return left.concat(player.takeSettledAutos().map((a) => {
      const sec = form.sections[a.sectionIndex];
      const st = sec.steps[a.stepIndex];
      return {
        when: a.when,
        report: {
          song: currentSong?.id ?? null,
          vt: +a.time.toFixed(3),
          res: "auto",
          auto: true,
          g: sec.groove ?? null,
          kind: sec.kind,
          step: a.stepIndex,
          beats: beatsAfter(sec.steps, a.stepIndex, barEndTick(sec.endBar)),
          seg: false,
          reset: false,
          sec: a.sectionIndex,
          bar: st.bar,
          beat: +st.beat.toFixed(4),
          notes: st.notes.map((n) => n.midi),
        },
      };
    }));
  }

  /**
   * 一次打擊（hitRouter 呼叫，時間由它讀好）。
   * @param {number} nowSec 影片時間（秒）
   * @returns {Object|null} player.hit 的結果，另加 report（打擊紀錄，見 reportOf）
   */
  function hit(nowSec) {
    if (phase !== PHASES.PLAYING || !player) return null;
    const res = player.hit(nowSec);
    res.report = reportOf(res, nowSec);
    hud.onSongHit(res, nowSec);
    if (res.sectionChanged) {
      const s = form.sections[res.sectionIndex];
      perfLog.log("info", "grooveSong", `進入 ${s.kind === "fill" ? "fill" : `groove ${s.groove}`}（第 ${s.startBar}–${s.endBar} 小節）@${nowSec.toFixed(2)}s`);
    }
    return res;
  }

  /**
   * 每幀（hudLoop 呼叫）：fill 補音排程。暫停時不排（影片不動，補音不能自己往前跑）。
   * @param {number} nowSec 影片時間（秒）
   */
  function frame(nowSec) {
    if (phase !== PHASES.PLAYING || !player) return;
    // 前導倒數的畫面（虛擬時間）；「開始」字樣收起後就不再更新
    if (countIn) {
      const v = (audio.now() - countIn.a0) * 1000;
      songUI.updateCountdown(v);
      if (v > (countIn.beats * countIn.beatSec * 1000) + TUNING.COUNTDOWN_GO_HOLD_MS + 100) {
        clearCountIn();
        songUI.setCues([], Infinity);
      }
    }
    const transport = getTransport();
    if (!transport?.isPlaying()) return;
    hud.onSongAuto(player.tick(nowSec, audio.now(), transport.getPlaybackRate?.() ?? 1));
  }

  return {
    PHASES,
    enter,
    exit,
    hit,
    frame,
    takeAutoReports,
    /** 前導倒數中（影片還沒開始播） */
    isCountingIn: () => countIn != null && countIn.timer != null,
    getPhase: () => phase,
    getSong: () => currentSong,
    getForm: () => form,
    getChartEndMs: () => chartEndMs,
    /** 給 syncPerfLog 等共用程式：這個玩法沒有 chart 物件 */
    getChart: () => null,
    isPlaying: () => phase === PHASES.PLAYING,
    isActive: () => phase !== PHASES.IDLE,
  };
}
