import { perfLog } from "./poseEngine/perfLog.js";

/**
 * 鼓組取樣（全部）。自由模式的音色選單（bindSoundUI）、MIDI_TO_SOUND_ID 查表、
 * 歌曲／分部／節奏循環模式的發聲都用這一張。選單順序 = 這裡的順序。
 *
 * ⚠ 新增取樣：這裡加一筆 → MIDI_TO_SOUND_ID 加 MIDI 對應 →
 *   （要給 grooveMode 用的話）grooveTable.js 的 SOUNDS 加同名音名。
 *
 * rate（選填，預設 1）：播放速度，同一個取樣做出不同音色用。>1 音調較高、較亮、較短。
 *   所有播放路徑都經 makeSource 套用；離線合成（add-song-drums 的 app 對照表）也讀這個值。
 */
export const SOUND_LIBRARY = [
  {
    id: "snare",
    label: "小鼓 Snare",
    url: "./assets/sounds/38_Standard Snare 1_v1.wav",
  },
  {
    id: "kick",
    label: "大鼓 Kick",
    url: "./assets/sounds/36_Standard Kick 3.wav",
  },
  {
    // GM 35 Acoustic Bass Drum
    id: "kick_acoustic",
    label: "原聲大鼓 Acoustic Kick",
    url: "./assets/sounds/35_Standard Kick 2.wav",
  },
  {
    id: "hihat",
    label: "Hi-hat",
    url: "./assets/sounds/42_Hi-Hat Closed Soft.wav",
  },
  {
    id: "hihat_open",
    label: "Hi-hat 開 Open",
    url: "./assets/sounds/46_Hi-Hat Open.wav",
  },
  {
    id: "pedal",
    label: "踏鈸 Pedal Hi-hat",
    url: "./assets/sounds/44_Hi-Hat Pedal.wav",
  },
  {
    id: "cross_stick",
    label: "邊擊 Cross Stick",
    url: "./assets/sounds/37_Cross-stick.wav",
  },
  {
    id: "crash",
    label: "碎音鈸 Crash",
    url: "./assets/sounds/49_57_Crash Cymbal.wav",
  },
  {
    // GM 57 Crash 2：沒有獨立取樣，用 49 的檔案升約 2 個半音，跟 crash 聽得出差別
    id: "crash2",
    label: "碎音鈸 2 Crash 2",
    url: "./assets/sounds/49_57_Crash Cymbal.wav",
    rate: 1.12,
  },
  {
    id: "china",
    label: "中國鈸 China",
    url: "./assets/sounds/52_Chinese Cymbal.wav",
  },
  {
    id: "ride",
    label: "叮叮鈸 Ride",
    url: "./assets/sounds/51_59_Ride Cymbal.wav",
  },
  {
    id: "ride_bell",
    label: "叮叮鈸鈴 Ride Bell",
    url: "./assets/sounds/53_Ride Bell.wav",
  },
  {
    id: "splash",
    label: "水鈸 Splash",
    url: "./assets/sounds/55_Splash Cymbal.wav",
  },
  { id: "tom1", label: "高音鼓 Tom 1", url: "./assets/sounds/50_Tom 2.wav" },
  // GM 48 Hi-Mid Tom（介於 50 高音與 47 中音之間）
  { id: "tom_hi_mid", label: "中高音鼓 Hi-Mid Tom", url: "./assets/sounds/48_Standard Tom 2.wav" },
  { id: "tom2", label: "中音鼓 Tom 2", url: "./assets/sounds/47_Tom 2.wav" },
  // GM 45 Low Tom（介於 47 中音與 41/43 落地鼓之間）
  { id: "tom_low", label: "低音鼓 Low Tom", url: "./assets/sounds/45_Standard Tom 4.wav" },
  // GM 40 Electric Snare（副小鼓，聽海的過門用）
  { id: "snare2", label: "小鼓 2 Snare 2", url: "./assets/sounds/40_Standard Snare 3.wav" },
  {
    id: "floor",
    label: "落地鼓 Floor Tom",
    url: "./assets/sounds/41_43_Floor Tom.wav",
  },
  {
    id: "none",
    label: "靜音",
  },
];

/**
 * 引導音取樣。
 *
 * ⚠ 絕對不可併入 SOUND_LIBRARY。
 *   那張表同時餵給 bindSoundUI 的音色選單與 MIDI_TO_SOUND_ID 查表，
 *   混進去會讓節拍器出現在使用者的鼓組選項裡。
 *
 * ⚠ buffer 也存在獨立的 cueBuffers，與鼓組的 buffers 分開，
 *   避免 playMidi 誤查到。
 *
 * 實測規格（兩檔一致）：
 *   48 kHz / 16-bit / 立體聲，檔案長 0.170 s，實際發聲僅前 51 ms
 *   峰值 −14.6 dBFS（線性 0.186）
 *   hi 主頻約 1900 Hz，能量 83% 落在 1.5–3 kHz
 *   lo 主頻約 940 Hz + 泛音，分佈較寬
 */
export const CUE_LIBRARY = [
  {
    id: "cue_hi",
    label: "引導音（重音）",
    url: "./assets/cue/metronome_hi.wav",
  },
  {
    id: "cue_lo",
    label: "引導音（一般）",
    url: "./assets/cue/metronome_lo.wav",
  },
];

// 手部觸發區固定為大腿正面；heel 由膝蓋踢擊觸發。
export const ZONES = [
  { id: "front", label: "大腿正面" },
  { id: "heel", label: "腳跟" },
];

/**
 * MIDI 音高 → 鼓組取樣 id（SOUND_LIBRARY）。
 *
 * 歌曲模式的 sequencer 與背景排程器都回傳 MIDI 音高，需要這張表才能發聲。
 *   36/38/42 為原本的月亮 song mode 三音；37/44/51 為分部模式（中南美）新增；
 *   49、50/47/41/43 為節奏循環模式（grooveMode）過門用（41／43 共用 floor 取樣，
 *   與檔名一致）；46 為 open hi-hat；53／55 為 ride bell、splash。
 *   35（GM Acoustic Bass Drum）→ kick_acoustic、48（Hi-Mid Tom）→ tom_hi_mid：MuseScore
 *   匯出的鼓譜常用這兩個音高（Fly Me To The Moon 的大鼓與前奏筒鼓），沒對應時整段無聲。
 *   57（Crash 2）→ crash2（49 的取樣調高音）、52 → china。各用自己的 id 以便在 log／HUD 分辨。
 *   40（Electric Snare）→ snare2、45（Low Tom）→ tom_low：聽海的鼓譜用到。
 *
 * ⚠ 取樣 id 與 grooveMode/grooveTable.js 的 SOUNDS 音名一致（含大小寫），
 *   新增音色時兩邊用同一個名字。
 */
export const MIDI_TO_SOUND_ID = {
  35: "kick_acoustic",
  36: "kick",
  38: "snare",
  42: "hihat",
  37: "cross_stick",
  44: "pedal",
  46: "hihat_open",
  49: "crash",
  51: "ride",
  53: "ride_bell",
  55: "splash",
  50: "tom1",
  48: "tom_hi_mid",
  57: "crash2",
  52: "china",
  47: "tom2",
  45: "tom_low",
  40: "snare2",
  43: "floor",
  41: "floor",
};

/**
 * 歌曲模式「部位配對」：哪些鼓聲要求用膝蓋（heel）觸發。
 *
 * 大鼓（kick）刻意限膝蓋，其餘（snare / hihat）限手部（front）——
 * 讓身體打擊與鼓組在物理上對應，而不是「打哪裡都推進下一顆」。
 *
 * ⚠ 這是「膝蓋 → kick」對應的唯一來源，與 zoneSound 的自由模式對應無關。
 *   若日後想讓別的音也限膝蓋，只需在這裡加 id。
 */
export const KNEE_SOUND_IDS = new Set(["kick", "kick_acoustic"]);

/**
 * 重音銅鈸：歌曲模式「下一顆是重音 → 雙手齊打」與自由模式的重音判斷都用這一組。
 * 新增銅鈸類取樣時在這裡加 id。
 */
export const CRASH_SOUND_IDS = new Set(["crash", "crash2", "china"]);

/** 某個 MIDI 音高是不是重音銅鈸 */
export const isCrashMidi = (midi) => CRASH_SOUND_IDS.has(MIDI_TO_SOUND_ID[midi]);

/**
 * 某個 MIDI 音高在部位配對下是否要求用膝蓋觸發。
 * 查不到對應鼓聲（不在 MIDI_TO_SOUND_ID）時視為「不要求膝蓋」。
 */
export function midiRequiresKnee(midi) {
  return KNEE_SOUND_IDS.has(MIDI_TO_SOUND_ID[midi]);
}

export function createDefaultZoneSound() {
  const zoneSound = {};
  for (const side of ["left", "right"]) {
    for (const z of ZONES) {
      const key = `${side}_${z.id}`;
      if (z.id === "front" && side === "left") zoneSound[key] = "hihat";
      if (z.id === "front" && side === "right") zoneSound[key] = "snare";

      if (z.id === "heel") zoneSound[key] = "kick";
    }
  }
  return zoneSound;
}

export function createAudioEngine(soundLibrary = SOUND_LIBRARY) {
  let audioCtx = null;
  const buffers = new Map();
  /** 取樣 id → 播放速度（SOUND_LIBRARY 的 rate，預設 1） */
  const rates = new Map(soundLibrary.filter((s) => s.rate && s.rate !== 1).map((s) => [s.id, s.rate]));

  /** 建立打擊音 source：套上 buffer 與該取樣的 rate。所有鼓組播放路徑都走這裡。 */
  function makeSource(id, buf) {
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const rate = rates.get(id);
    if (rate) src.playbackRate.value = rate;
    return src;
  }
  /** 引導音專用 buffer，與 buffers 分開 */
  const cueBuffers = new Map();

  let masterGain = null;
  /**
   * 引導音匯流排。
   *
   * ⚠ 直連 destination，刻意不經過 masterGain。
   *   引導音是「系統對使用者說話」，不該被打擊音量（state.outputGain）
   *   牽動 —— 使用者把鼓聲調小時，節拍器必須維持原音量。
   */
  let cueGain = null;
  let cueBusGain = 1;

  /**
   * 背景分部匯流排（分部模式）。
   *
   * ⚠ 與 masterGain 分開，語意同 cueGain：背景是「系統在放伴奏」，
   *   不該被使用者的打擊音量（state.outputGain → masterGain）牽動 ——
   *   使用者把自己的打擊調小時，背景伴奏必須維持原音量。
   */
  let backingGain = null;
  let backingBusGain = 1;

  /**
   * 伴奏避讓（打擊音的第二級音量）：masterGain → duckGain → destination。
   *
   * 有背景音樂（歌曲／分部／自由節奏）時，打擊聲自動壓低，否則鼓蓋過歌曲、聽不到伴奏。
   * 與 setOutputVolume（使用者自己調的打擊音量）分開相乘 —— 使用者的設定不被改寫，
   * 離開歌曲時只要把避讓設回 1。引導音、背景分部不經過這裡。
   */
  let duckGain = null;
  let duckLevel = 1;

  let ready = false;

  /**
   * 打擊聲監聽（畫面特效用：crash 改畫衝擊波，見 hitEffects.js markCrash）。
   * 只在 playZone / playMidi 通知 —— 這兩個只在打擊派發期內被同步呼叫；
   * 引導音與背景伴奏不通知。
   */
  let hitSoundListener = null;

  /**
   * 已排程但尚未播完的節點。
   *
   * ⚠ 只收「排程」的節點（scheduleCue），不收立即觸發的打擊音。
   *   打擊音一旦觸發就該響完，不應被暫停切斷。
   */
  const pending = new Set();

  /**
   * 正在響（或已排程）的開鈸：{ when, gain: GainNode, level, end, chokeAt }。
   * 給 chokeOpenHats 淡出用；只有呼叫 chokeOpenHats 的模式才會被截斷。
   */
  const openHats = new Set();

  /**
   * 把打擊音接上主音量。開鈸一定有自己的 GainNode，choke 才能單獨淡出它。
   */
  function connectHit(src, id, gain, when) {
    if (gain === 1 && id !== "hihat_open") {
      src.connect(masterGain);
      return;
    }
    const g = audioCtx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(masterGain);
    if (id !== "hihat_open") return;
    const hat = { when, gain: g, level: gain, end: when + src.buffer.duration / src.playbackRate.value, chokeAt: null };
    openHats.add(hat);
    src.addEventListener("ended", () => openHats.delete(hat));
  }

  async function loadInto(map, id, url) {
    const res = await fetch(encodeURI(url));
    if (!res.ok) throw new Error(`${url}（HTTP ${res.status}）`);
    const arr = await res.arrayBuffer();
    const buf = await audioCtx.decodeAudioData(arr);
    map.set(id, buf);
  }

  async function initAudio() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)({
        latencyHint: "interactive",
      });

      masterGain = audioCtx.createGain();
      masterGain.gain.value = 1; //fallback value
      duckGain = audioCtx.createGain();
      duckGain.gain.value = duckLevel;
      masterGain.connect(duckGain);
      duckGain.connect(audioCtx.destination);

      cueGain = audioCtx.createGain();
      cueGain.gain.value = cueBusGain;
      cueGain.connect(audioCtx.destination);

      backingGain = audioCtx.createGain();
      backingGain.gain.value = backingBusGain;
      backingGain.connect(audioCtx.destination);
    }

    if (audioCtx.state === "suspended") {
      await audioCtx.resume().catch(() => {});
    }

    // 鼓組與引導音平行載入，全部完成才算就緒。
    await Promise.all([
      ...soundLibrary
        .filter((s) => s.url)
        .map((s) => loadInto(buffers, s.id, s.url)),
      ...CUE_LIBRARY.map((c) => loadInto(cueBuffers, c.id, c.url)),
    ]);

    ready = true;
  }

  /**
   * 診斷：記下打擊聲「何時真正從喇叭出來」，掛到 perfLog 當前派發中的那一擊。
   * 只在 perfLog 錄製中才計算；非打擊派發期（節拍器等）perfLog 會自己忽略。
   *
   *   outT    以 getOutputTimestamp() 換算：該 context 時刻對應的實際輸出時間
   *   outEstT 呼叫時間 + baseLatency + outputLatency（瀏覽器不給 timestamp 時的備案）
   *
   * @param {string} kind  "zone" | "midi" | "cue"
   * @param {number} when  src.start() 的 AudioContext 秒數
   */
  function noteHitSound(kind, when, id = null) {
    if (!perfLog.isActive()) return;
    const callT = performance.now();
    const baseMs = (audioCtx.baseLatency ?? 0) * 1000;
    const outMs = (audioCtx.outputLatency ?? 0) * 1000;
    let outT = null;
    const ts = audioCtx.getOutputTimestamp?.();
    if (ts && ts.performanceTime > 0) {
      // ⚠ start(t) 的 t 若已過去，實際在下一個 render quantum 才開始，取兩者較晚者
      const startCtx = Math.max(when, audioCtx.currentTime);
      outT = ts.performanceTime + (startCtx - ts.contextTime) * 1000;
    }
    perfLog.noteSound({
      kind,
      id,
      callT,
      outT,
      outEstT: callT + Math.max(0, (when - audioCtx.currentTime) * 1000) + baseMs + outMs,
      baseLatencyMs: Math.round(baseMs * 10) / 10,
      outputLatencyMs: Math.round(outMs * 10) / 10,
      ctxState: audioCtx.state,
    });
  }

  /** 排程節點的生命週期追蹤，供 cancelScheduled 使用 */
  function track(node) {
    pending.add(node);
    node.onended = () => pending.delete(node);
  }

  function playZone(side, zoneId, zoneSound) {
    if (!audioCtx || !masterGain) return;
    const key = `${side}_${zoneId}`;
    const id = zoneSound[key];
    const buf = buffers.get(id);
    if (!buf) return;

    const src = makeSource(id, buf);
    src.connect(masterGain);
    src.start(audioCtx.currentTime);
    noteHitSound("zone", audioCtx.currentTime, id);
    hitSoundListener?.(id);
  }

  /**
   * 依 MIDI 音高立即觸發（歌曲模式的打擊用）。
   *
   * ⚠ 刻意不加入 pending —— 打擊音一旦觸發就該響完，不受暫停切斷。
   *
   * @returns {boolean} 是否成功發聲
   */
  function playMidi(midi, gain = 1) {
    if (!audioCtx || !masterGain) return false;
    const id = MIDI_TO_SOUND_ID[midi];
    const buf = id ? buffers.get(id) : null;
    if (!buf) return false;

    const src = makeSource(id, buf);
    connectHit(src, id, gain, audioCtx.currentTime);

    src.start(audioCtx.currentTime);
    noteHitSound("midi", audioCtx.currentTime, id);
    hitSoundListener?.(id);
    return true;
  }

  /**
   * 依 MIDI 音高在絕對音訊時刻排程發聲，走主音量（自由模式節奏循環的自動音用）。
   *
   * 與 scheduleMidi 的差異：走 masterGain（與打擊音同一個音量），
   * 且不加入 pending —— 由呼叫端保存回傳的節點、自己決定何時 stop()，
   * cancelScheduled 不會動到它（反之亦然）。
   *
   * ⚠ 不觸發 hitSoundListener：那是「這一擊」的畫面回饋，自動音不是使用者打的。
   *
   * @param {number} midi
   * @param {number} when AudioContext 時間軸上的絕對秒數（過期一律丟棄）
   * @param {number} [gain=1]
   * @returns {AudioBufferSourceNode|null}
   */
  function playMidiAt(midi, when, gain = 1) {
    if (!audioCtx || !masterGain) return null;
    const id = MIDI_TO_SOUND_ID[midi];
    const buf = id ? buffers.get(id) : null;
    if (!buf) return null;
    if (when < audioCtx.currentTime) return null;

    const src = makeSource(id, buf);
    connectHit(src, id, gain, when);

    src.start(when);
    return src;
  }

  /**
   * 在 when 開始淡出還在響的開鈸（踩合 hi-hat）。
   * 淡出後不 stop：靜音的節點會自己播完，取消 choke 時才不必重新安排結束時間。
   *
   * ⚠ 已有 choke 的開鈸不重複處理，否則取消較晚的 choke 會把已淡出的開鈸救回來。
   *
   * @param {number} when AudioContext 時間軸上的絕對秒數
   * @param {number} fadeSec 淡出秒數
   * @returns {{cut: boolean, undo: Function}} cut = 有截斷到開鈸；
   *   undo = 取消這次 choke（給還沒發生的自動音用）
   */
  function chokeOpenHats(when, fadeSec) {
    const choked = [];
    for (const hat of openHats) {
      if (hat.chokeAt !== null || hat.when >= when || hat.end <= when) continue;
      hat.chokeAt = when;
      hat.gain.gain.setValueAtTime(hat.level, when);
      hat.gain.gain.linearRampToValueAtTime(0, when + fadeSec);
      choked.push(hat);
    }
    return {
      cut: choked.length > 0,
      undo() {
        for (const hat of choked) {
          hat.gain.gain.cancelScheduledValues(hat.chokeAt);
          hat.chokeAt = null;
        }
      },
    };
  }

  /**
   * 依 MIDI 音高在絕對音訊時刻排程發聲（分部模式的背景伴奏用）。
   *
   * 與 playMidi 的差異：
   *   - 走 backingGain 匯流排（不受使用者打擊音量牽動）。
   *   - 在 when（AudioContext 絕對秒數）觸發，不是立即。
   *   - ⚠ 必須 track() 進 pending，否則暫停 / seek 時 cancelScheduled
   *     取消不到，背景會照原定時刻繼續響出來（與引導音同理）。
   *
   * ⚠ 過期（when < now）一律丟棄、不夾限。夾限會把過期音壓成立即發聲、
   *   落在錯的拍點上 —— 與 scheduleCue 的取捨一致。
   *
   * @param {number} midi
   * @param {number} when AudioContext 時間軸上的絕對秒數
   * @param {number} [gain=1]
   * @returns {AudioBufferSourceNode|null}
   */
  function scheduleMidi(midi, when, gain = 1) {
    if (!audioCtx || !backingGain) return null;
    const id = MIDI_TO_SOUND_ID[midi];
    const buf = id ? buffers.get(id) : null;
    if (!buf) return null;
    if (when < audioCtx.currentTime) return null;

    const src = makeSource(id, buf);

    if (gain === 1) {
      src.connect(backingGain);
    } else {
      const g = audioCtx.createGain();
      g.gain.value = gain;
      src.connect(g);
      g.connect(backingGain);
    }

    src.start(when);
    track(src);
    return src;
  }

  /**
   * 排程一顆引導音（前導拍 / 前奏跟拍回饋音）。
   *
   * 取樣而非合成音：節拍器取樣是寬頻瞬態、能量落在 1.5–3 kHz，
   * 在有伴奏的混音裡遠比純正弦波容易聽見；且音色與三個鼓組取樣
   * 完全分離，使用者不會誤認為譜面內容。
   *
   * @param {number} when  AudioContext 時間軸上的絕對秒數
   * @param {Object} opts  { id, gain } —— gain 為 cue 匯流排內的相對值
   * @returns {AudioBufferSourceNode|null} 過期或取樣不存在則回傳 null
   *
   * ⚠ 刻意不做 Math.max(when, currentTime) 的夾限。
   *   夾限會把過期排程壓成立即發聲，讓引導音落在錯的拍點上 ——
   *   那比不發更糟。過期一律丟棄。
   */
  function scheduleCue(when, opts = {}) {
    if (!audioCtx || !cueGain) return null;

    const buf = cueBuffers.get(opts.id);
    if (!buf) return null;

    if (when < audioCtx.currentTime) return null;

    const src = audioCtx.createBufferSource();
    src.buffer = buf;

    const gain = opts.gain ?? 1;
    if (gain === 1) {
      src.connect(cueGain);
    } else {
      const g = audioCtx.createGain();
      g.gain.value = gain;
      src.connect(g);
      g.connect(cueGain);
    }

    src.start(when);
    // 打擊路徑上的提示音（前奏期 / 部位不符）也記；HUD loop 排的節拍器不在派發期，perfLog 會忽略
    noteHitSound("cue", when);

    // ⚠ 必須 track，否則 cancelScheduled 取消不到，
    //   暫停後引導音仍會照原定時刻響出來。
    track(src);
    return src;
  }

  /**
   * 取消所有已排程但尚未播完的引導音。
   *
   * ⚠ 暫停與 seek 時必須呼叫。AudioContext 的時間軸不會因為影片暫停
   *   而停止 —— 不取消的話，暫停後引導音仍會照原定時刻響出來。
   */
  function cancelScheduled() {
    for (const node of pending) {
      try {
        node.stop();
      } catch {
        /* 已停止 */
      }
    }
    pending.clear();
  }

  function setOutputVolume(gainValue = 1) {
    if (!masterGain) return;
    masterGain.gain.value = Math.max(0, gainValue);
  }

  /** 引導音匯流排總增益。與 setOutputVolume 完全獨立。 */
  function setCueVolume(gainValue = 1) {
    cueBusGain = Math.max(0, gainValue);
    if (cueGain) cueGain.gain.value = cueBusGain;
  }

  /**
   * 伴奏避讓：有背景音樂時把所有打擊聲乘上 level（1 = 不避讓）。
   * 每幀呼叫也無妨：值沒變就不動節點；變了用短淡入淡出（約 50 ms），不會喀一聲。
   */
  function setHitDuck(level = 1) {
    const v = Math.max(0, level);
    if (v === duckLevel) return;
    duckLevel = v;
    if (duckGain) duckGain.gain.setTargetAtTime(v, audioCtx.currentTime, 0.05);
  }

  /** 背景分部匯流排總增益。與 setOutputVolume / setCueVolume 完全獨立。 */
  function setBackingVolume(gainValue = 1) {
    backingBusGain = Math.max(0, gainValue);
    if (backingGain) backingGain.gain.value = backingBusGain;
  }

  /** 目前的 AudioContext 時間（秒） */
  function now() {
    return audioCtx ? audioCtx.currentTime : 0;
  }

  function isReady() {
    return ready;
  }

  /** @param {((soundId: string) => void) | null} fn */
  function setHitSoundListener(fn) {
    hitSoundListener = fn;
  }

  return {
    initAudio,
    playZone,
    setOutputVolume,
    setHitSoundListener,
    // ── 歌曲模式 ──
    playMidi,
    playMidiAt,
    chokeOpenHats,
    scheduleMidi,
    scheduleCue,
    setCueVolume,
    setBackingVolume,
    setHitDuck,
    cancelScheduled,
    now,
    isReady,
  };
}
