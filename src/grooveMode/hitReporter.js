/**
 * grooveMode/hitReporter.js
 *
 * 職責：把每一擊（節奏循環、對應打法、歌曲；打在譜上的哪一格、什麼時候打）上傳，給報表網站
 * （ForgeRhythmReport，另一個專案）分析。送到哪裡依 App 開在哪裡自動決定（resolveTarget）：
 *
 *   本機（localhost）         → 本機報表伺服器 REPORT_TUNING.LOCAL_URL（`node server.js`）
 *   學校（SCHOOL_HOST）       → 同網站的 REPORT_TUNING.SERVER_URL（/forge-api/data，見 ForgeRhythm_Log指南）
 *                               寫進學校的 data.jsonl，報表頁（GitHub Pages）帶密鑰自動讀
 *   其他（GitHub Pages 等）   → 不上傳，存在玩家瀏覽器（browserStore.js，IndexedDB）
 *                               設定面板「匯出打擊紀錄」→ 報表頁「載入檔案」
 *
 * ═══ 場域模式（fieldMode.js）═══
 *
 * 只有場域模式（設定面板輸入密碼後 2 小時）才記錄：平常完全不送、不存、不拍（isEnabled）。
 * 每筆 log 在第一擊時決定要不要記錄：
 *   第一擊時是場域模式 → 這一筆整筆記錄（中途到期也收尾送完）；
 *   不是 → 這一擊不記，下一擊再看（場域模式中途才啟用，就從啟用後的第一擊開始記）。
 *
 * ═══ 一筆 log ═══
 *
 * 一筆 log = 一次選人：每次進入選人階段（開鏡頭後第一次選人、追丟重選、按「選擇玩家」）
 * 就結束上一筆、開新的一筆（playerSelector 的 onSelectStage → startLog）。
 * 關鏡頭、關頁也結束目前這一筆。
 * ⚠ 沒有打擊的 log 不送：log_start 延到這筆的第一擊才送，所以 t（相對 log 開始的毫秒）
 *   從第一擊 = 0 起算，伺服器加上的 time 也就是第一擊的時間。
 *
 * ═══ 上傳格式（報表網站 data.jsonl，一行一個事件；伺服器自動加 time）═══
 *
 *   {"session","event":"table","app","grooves":{id:{unit,steps,special}},"fills":{...}}   每個頁面一次
 *   {"session","event":"log_start","log","reason","app"}
 *   {"session","event":"mode","log","t","mode",…}                                  這一段是什麼功能（見下方）
 *   {"session","event":"hits","log","confirmed","hits":[{seq,t,g,kind,step,beats,seg,reset,src,pre?}]}
 *   {"session","event":"strikes","log","strikes":[{t, type:"hand"|"knee", side, hit, reason?, …}]}
 *   {"session","event":"adapt","log","adapts":[{t, source, level, text, thr, before?}]}
 *   {"session","event":"frames","log","cols":[...],"rows":[[t, pfL, pfR, …], …]}
 *   {"session","event":"log_end","log","reason","hits","strikes","frames","dur"}
 *
 *   g/kind/step：這一擊屬於哪段譜（groove id 或 fill id）、第幾擊（不含自動音）。
 *   beats：這一擊到下一擊的拍數（含自動音）。seg：新一段 groove 的第一擊。
 *   reset：閒置歸零後的第一擊（log 的第一擊不標）。src：L／R 手，LK／RK 膝蓋。
 *
 * ═══ 每個功能都記（App 0.7.0 起）═══
 *
 * 以前只記節奏循環；現在節奏循環、對應打法、歌曲（自由節奏／照譜打／分部）的 hits、strikes、
 * adapt、frames 全部照記，同一筆 log 裡用 mode 事件標出每一段是什麼功能：
 *
 *   {"session","event":"mode","log","t","mode":"groove"|"mapping"|"song","song?","title?","play?","state?","vt?"}
 *     play：grooveSong 自由節奏｜chart 照譜打｜part 分部
 *     state：waiting 等姿態｜countIn 前導倒數｜playing 播放中｜paused 暫停
 *   log 開始時送一個（t = 0），之後每次換功能（或歌曲狀態變了）再送。
 *
 * 歌曲播放中整首都記：不等第一擊，歌曲一開始這筆 log 就開始（setMode 的 track）。
 *
 * hits 依功能多的欄位：
 *   對應打法  kind "zone"，zone（front／heel）、sound（響的音色），沒有 g／step／beats
 *   歌曲      song（歌曲 id）、vt（影片秒數）、res（派發結果）、dt（打的時間 − 譜面時間，秒）、
 *             notes（響的 MIDI 音高）等，見 songMode/grooveSongSession.js 的 reportOf 與
 *             songMode/hitRouter.js 的 reportChartHit（照譜打／分部 kind 為 "chart"）
 *   系統補音  自由節奏 fill 沒打到、系統小聲補上的音：auto: true、res "auto"、沒有 src（不是玩家打的）
 *
 * ═══ 打擊過程（strikes）與門檻調整（adapt）═══
 *
 * 給「調 poseEngine 動態門檻」用，欄位見 poseEngine/strikeTracer.js：
 *   strikes：每一下打擊的過程，有響的、沒響的都記（沒響附 reason），附當時的動態門檻與
 *            PF／手速（膝：下落量）軌跡 tr。t 是過程中觸發（沒響則谷底／下落最大）那一幀，
 *            相對 log 開始，與 hits 的 t 同一時間軸（同側、時間最近的那一擊就是它）。
 *   adapt：  adaptiveMonitor／校準改了門檻時的那一行訊息＋改完後的門檻快照 thr。
 *            log 開始前發生的（冷啟動、校準）收最近 ADAPT_BEFORE 筆，開始時補送，標 before、t 為負。
 * 一筆 log 從第一擊「或第一下沒響的下擊」開始（整段都打不響也要看得到），
 * 所以 log 的第一個事件不一定是 hits。
 *
 * ═══ 逐幀紀錄（frames）═══
 *
 * strikes 是切過段的（太小的晃動不記），frames 則是每一幀的原始量，記下使用者真實的動作。
 * 欄位與順序見 poseEngine/strikeTracer.js 的 FRAME_COLS（cols 也一起送，報表照 cols 讀）。
 * 一列的 t 換成相對 log 開始（整數 ms）。逐幀紀錄本身不會開始一筆 log（沒有任何下擊的 log 不送），
 * 但開始前最近 FRAMES_BEFORE_MS 的幀會留著，開始時一起補送（t 為負），看得到第一下之前的動作。
 * 每 FLUSH_FRAMES 列送一批（約 80 bytes 一列，一批遠低於 keepalive 的 64KB 上限）。
 *
 * ═══ 確認 ═══
 *
 * 手速剛開始量時（tempoTracker 的 measuring）打擊先存著不送；量完（狀態離開 measuring）
 * 這筆 log 才算「已確認」，存著的那些標 pre: true 一次補送。之後照常每 FLUSH_HITS 擊或
 * FLUSH_MS 送一批。到結束都沒確認的 log 以 confirmed: false 送出（報表預設不算進總覽）。
 *
 * ═══ 傳送 ═══
 *
 * 本機：一次 POST 多行（text/plain，一行一個 JSON）。text/plain 是「簡單請求」，跨來源
 *   （App 在 Live Server 5500、報表在 8787）也不用 CORS preflight，sendBeacon（關頁時）也能用。
 * 伺服器：照指南一個請求一個 JSON（application/json，同網站不用 CORS）。
 * 一批打擊最多 MAX_HITS_PER_EVENT 擊（確認時一次補送很多擊也會切開，單一請求不會太大）。
 * 伺服器沒開不影響遊戲：送失敗的事件留在佇列下次再送（上限 MAX_QUEUE 行，超過丟最舊的），
 * 只在 pose log 警告一次。
 *
 * ═══ 截圖 ═══
 *
 * 確認報表上的 log 打的是不是對的人：這筆 log 的第一擊、閒置歸零後的第一擊、log 結束時各拍一張
 * （snapshot.js：鏡頭畫面＋玩家骨架與框，旁人的臉塗黑）。一張一個請求：
 *   { session, event: "snapshot", log, tag: "first"|"reset"|"end", t, image: JPEG dataURL }
 * 本機送到 /api/snapshot：報表伺服器存成檔案，data.jsonl 只記檔名。
 * 伺服器送到同一個 SERVER_URL：整張圖（base64，約 27KB）就是 data.jsonl 的一行。
 * 送失敗留著，SHOT_RETRY_MS 後重試（上限 MAX_SHOTS 張）。
 */

import { GROOVES, FILLS } from "./grooveTable.js";
import { perfLog } from "../poseEngine/perfLog.js";
import { FRAME_COLS } from "../poseEngine/strikeTracer.js";
import { appendLines } from "./browserStore.js";

export const REPORT_TUNING = {
  /** App 開在本機時：本機報表伺服器的收資料端點（截圖送同一台的 /api/snapshot） */
  LOCAL_URL: "http://localhost:8787/api/ingest",
  /** 學校伺服器的網址（只有開在這裡才送 SERVER_URL） */
  SCHOOL_HOST: "imuse.ncnu.edu.tw",
  /** App 開在學校伺服器時：同網站的收資料端點（相對路徑，見 ForgeRhythm_Log指南） */
  SERVER_URL: "/forge-api/data",
  /** 寫進 log_start／table 的 App 版本（對照 commit 訊息的版本號） */
  APP_VERSION: "0.10.0",
  /** 確認後每幾擊送一批 */
  FLUSH_HITS: 16,
  /** 一個 hits 事件最多幾擊（確認時補送的、沒確認的會切成多個事件） */
  MAX_HITS_PER_EVENT: 200,
  /** 有未送的打擊時，最多等多久就送（ms） */
  FLUSH_MS: 5000,
  /** 確認前最多存幾擊（打很久都量不出手速時不無限增長） */
  MAX_PRE_HITS: 2000,
  /** 送不出去時佇列最多留幾行 */
  MAX_QUEUE: 5000,
  /** fetch keepalive 的 body 上限（瀏覽器限制 64KB，留餘裕） */
  KEEPALIVE_MAX_BYTES: 60000,
  /** 截圖送不出去時最多留幾張 */
  MAX_SHOTS: 20,
  /** 截圖上傳失敗後多久重試（ms） */
  SHOT_RETRY_MS: 5000,
  /** 打擊紀錄上傳失敗後多久重試（ms）：log 結束後不會再有新事件觸發送出，要靠這個把最後一批送完 */
  SEND_RETRY_MS: 5000,
  /** 打擊過程每幾筆送一批（一筆含軌跡，約 300–500 bytes） */
  FLUSH_STRIKES: 24,
  /** 一個 strikes 事件最多幾筆 */
  MAX_STRIKES_PER_EVENT: 100,
  /** log 開始前的門檻調整最多留幾筆（開始時補送） */
  ADAPT_BEFORE: 20,
  /** 逐幀紀錄每幾列送一批（30fps 約 10 秒） */
  FLUSH_FRAMES: 300,
  /** log 開始前的逐幀紀錄留多久（ms，開始時補送） */
  FRAMES_BEFORE_MS: 5000,
};

const uuid = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

const round1 = (x) => Math.round(x * 10) / 10;

/** 譜表只送報表需要的欄位（unit、steps、special） */
function tableOf(defs) {
  const out = {};
  for (const [id, d] of Object.entries(defs)) {
    out[id] = { unit: d.unit, steps: d.steps, ...(d.special ? { special: true } : {}) };
  }
  return out;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", ""]);

/**
 * 送到哪裡：本機 → 本機報表伺服器；學校 → 同網站的 SERVER_URL；其他 → 存在瀏覽器。
 * @returns {{ kind: "local"|"school"|"browser", local: boolean, ingest: string, shot: string, type: string }}
 *   type = 送出的 Content-Type（本機 text/plain 免 preflight；學校照指南 application/json）
 */
export function resolveTarget(hostname = globalThis.location?.hostname ?? "") {
  if (LOCAL_HOSTS.has(hostname)) {
    const ingest = REPORT_TUNING.LOCAL_URL;
    return { kind: "local", local: true, ingest, shot: ingest.replace(/\/api\/ingest$/, "/api/snapshot"), type: "text/plain" };
  }
  if (hostname === REPORT_TUNING.SCHOOL_HOST) {
    return { kind: "school", local: false, ingest: REPORT_TUNING.SERVER_URL, shot: REPORT_TUNING.SERVER_URL, type: "application/json" };
  }
  return { kind: "browser", local: false, ingest: "browser", shot: "browser", type: "application/json" };
}

/**
 * @param {Object} [opts]
 * @param {ReturnType<typeof resolveTarget>} [opts.target]  送到哪裡（預設依網址自動判斷）
 * @param {(opts?: { sync?: boolean }) => any} [opts.snapshot]
 *   拍一張，見 snapshot.js（sync 時直接回傳 { image, drawMs, encodeMs }|null，否則回傳 Promise）
 * @param {() => boolean} [opts.isEnabled]  現在要不要記錄（場域模式，見 fieldMode.js）；每筆 log 的第一擊時問
 */
export function createHitReporter({ target = resolveTarget(), snapshot = null, isEnabled = () => true } = {}) {
  const session = uuid();
  const url = target.ingest;
  const shotUrl = target.shot;
  /** 待送的截圖（已序列化的 JSON） */
  let shots = [];
  let sendingShots = false;
  let shotWarned = false;
  let shotRetryTimer = null;
  let tableSent = false;
  /**
   * 目前這筆 log：{ id, reason, t0, seq, confirmed, pre: [], batch: [], strikes: [], nStrikes, preFrames: [], frames: [], nFrames }
   * t0 = null 表示還沒開始記；preFrames 是開始前的幀（絕對時間），frames 是待送的幀（相對 log）
   */
  let log = null;
  /** 目前的功能（setMode）：{ mode, song?, title?, play?, state? }；key 用來判斷有沒有變 */
  let curMode = null;
  let curModeKey = "";
  /** log 開始前的門檻調整（絕對時間 ms），開始時補送 */
  let adaptBefore = [];
  const newLog = (reason) => ({ id: uuid(), reason, t0: null, seq: 0, confirmed: false, pre: [], batch: [], strikes: [], nStrikes: 0, preFrames: [], frames: [], nFrames: 0 });
  /** 待送的事件（已序列化成一行 JSON） */
  let queue = [];
  let flushTimer = null;
  let sending = false;
  let failWarned = false;
  let sendRetryTimer = null;

  function enqueue(event) {
    queue.push(JSON.stringify({ session, ...event }));
    if (queue.length > REPORT_TUNING.MAX_QUEUE) queue.splice(0, queue.length - REPORT_TUNING.MAX_QUEUE);
  }

  function scheduleFlush() {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushBatch();
      send();
    }, REPORT_TUNING.FLUSH_MS);
  }

  /** 打擊排進佇列：超過 MAX_HITS_PER_EVENT 擊切成多個事件 */
  function enqueueHits(confirmed, hits) {
    for (let i = 0; i < hits.length; i += REPORT_TUNING.MAX_HITS_PER_EVENT) {
      enqueue({ event: "hits", log: log.id, confirmed, hits: hits.slice(i, i + REPORT_TUNING.MAX_HITS_PER_EVENT) });
    }
  }

  /** 已確認的打擊、打擊過程排進佇列 */
  function flushBatch() {
    if (!log) return;
    if (log.batch.length) {
      enqueueHits(true, log.batch);
      log.batch = [];
    }
    for (let i = 0; i < log.strikes.length; i += REPORT_TUNING.MAX_STRIKES_PER_EVENT) {
      enqueue({ event: "strikes", log: log.id, strikes: log.strikes.slice(i, i + REPORT_TUNING.MAX_STRIKES_PER_EVENT) });
    }
    log.strikes = [];
    if (log.frames.length) {
      enqueue({ event: "frames", log: log.id, cols: FRAME_COLS, rows: log.frames });
      log.frames = [];
    }
  }

  /**
   * 這筆 log 還沒開始記 → 現在開始（場域模式才開始，見檔頭）。
   * @returns {boolean} 這筆 log 是否正在記
   */
  function ensureStarted(nowMs) {
    if (!log) log = newLog("initial"); // 還沒選人就打（理論上不會：沒鎖定玩家就沒有骨架）→ 照樣開一筆
    if (log.t0 !== null) return true;
    if (!isEnabled()) return false;
    log.t0 = nowMs;
    if (!tableSent) {
      tableSent = true;
      enqueue({ event: "table", app: REPORT_TUNING.APP_VERSION, grooves: tableOf(GROOVES), fills: tableOf(FILLS) });
    }
    enqueue({ event: "log_start", log: log.id, reason: log.reason, app: REPORT_TUNING.APP_VERSION });
    // 這筆 log 一開始是什麼功能（之後換功能時 setMode 再送）
    if (curMode) enqueue({ event: "mode", log: log.id, t: 0, ...curMode });
    if (adaptBefore.length) {
      enqueue({ event: "adapt", log: log.id, adapts: adaptBefore.map((a) => ({ ...a, t: round1(a.t - nowMs), before: true })) });
      adaptBefore = [];
    }
    if (log.preFrames.length) {
      log.frames.push(...log.preFrames.map((row) => relFrame(row, nowMs)));
      log.nFrames += log.preFrames.length;
      log.preFrames = [];
    }
    shoot("first", 0);
    sendShots();
    return true;
  }

  /** 一列逐幀紀錄的 t（第 0 欄，絕對 ms）換成相對 log 開始 */
  const relFrame = (row, t0) => [Math.round(row[0] - t0), ...row.slice(1)];

  /**
   * POST 一個 body；回應不是 2xx 就丟錯。
   * ⚠ 一定要把回應 body 讀完：Chrome 的 keepalive 請求在回應 body 讀完前都算「進行中」，
   *   佔著全頁合計 64KB 的額度。沒讀的話，累計送滿約 64KB 後之後的 keepalive 請求全部
   *   Failed to fetch（實測：14KB 一筆，第 5 筆起全失敗；讀完 body 則一直成功）。
   *   App 0.4.29 加了逐幀紀錄後一批變大，約 20 秒就用完額度，log 後段與 log_end 都送不到。
   */
  async function post(to, body, keepalive) {
    const res = await fetch(to, { method: "POST", headers: { "Content-Type": target.type }, body, keepalive });
    await res.text().catch(() => {});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }

  async function send() {
    if (sending || !queue.length) return;
    sending = true;
    const lines = queue;
    queue = [];
    let ok = false;
    let done = 0; // 已送出的行數（伺服器一行一個請求，中途失敗只把沒送的放回去）
    try {
      if (target.kind === "browser") {
        await appendLines(lines);
        done = lines.length;
      } else if (target.local) {
        const body = lines.join("\n");
        await post(url, body, body.length < REPORT_TUNING.KEEPALIVE_MAX_BYTES);
        done = lines.length;
      } else {
        // 依序送：同時只有一個 keepalive 請求，不會撞到瀏覽器 64KB 的合計上限
        for (; done < lines.length; done++) {
          await post(url, lines[done], lines[done].length < REPORT_TUNING.KEEPALIVE_MAX_BYTES);
        }
      }
      ok = true;
      if (failWarned) {
        failWarned = false;
        perfLog.log("log", "hitReporter", "打擊紀錄恢復上傳", { url });
      }
    } catch (err) {
      queue = [...lines.slice(done), ...queue].slice(-REPORT_TUNING.MAX_QUEUE);
      // 過一陣子自己重試：log 結束後沒有新事件會觸發 send()，不重試的話最後一批（含 log_end）就留在佇列裡
      if (sendRetryTimer === null) {
        sendRetryTimer = setTimeout(() => {
          sendRetryTimer = null;
          send();
        }, REPORT_TUNING.SEND_RETRY_MS);
      }
      if (!failWarned) {
        failWarned = true;
        perfLog.log("warn", "hitReporter", "打擊紀錄上傳失敗（伺服器沒開？之後會重試）", {
          url,
          error: String(err),
        });
      }
    } finally {
      sending = false;
    }
    // 送的期間又排進來的（例如上一批還在送時 log 就結束了）接著送；失敗就等下次觸發
    if (ok && queue.length) send();
  }

  /** 關頁時：sendBeacon 不會被頁面關閉中斷 */
  function sendBeacon() {
    if (target.kind === "browser") {
      appendLines([...queue, ...shots]).catch(() => {});
      queue = [];
      shots = [];
      return;
    }
    const beacon = (to, body) => !!navigator.sendBeacon?.(to, new Blob([body], { type: target.type }));
    if (target.local) {
      if (queue.length && beacon(url, queue.join("\n"))) queue = [];
    } else {
      queue = queue.filter((line) => !beacon(url, line));
    }
    shots = shots.filter((body) => !beacon(shotUrl, body));
  }

  /**
   * 拍一張排進待送（鏡頭沒畫面就不拍）。畫圖同步、壓縮在背景，壓好才排進去並送出。
   * sync = 關頁：同步壓好直接排進去，讓接著的 sendBeacon 帶走。
   */
  function shoot(tag, tMs, sync = false) {
    if (!log || !snapshot) return;
    const logId = log.id;
    const t = Math.round(tMs);
    const fail = (err) => perfLog.log("warn", "hitReporter", `截圖失敗（${tag}）`, { error: String(err) });
    const done = (r) => {
      if (!r) return perfLog.log("warn", "hitReporter", `截圖失敗（${tag}）：鏡頭沒有畫面`);
      // ⚠ data 不能叫 t：會蓋掉 pose log 事件本身的時間
      perfLog.log("log", "hitReporter", `截圖 ${tag}（${Math.round((r.image.length * 3) / 4 / 1024)} KB，畫圖 ${r.drawMs.toFixed(1)} ms，壓縮 ${r.encodeMs.toFixed(1)} ms${sync ? "，同步" : "，背景"}）`, {
        logMs: t,
        drawMs: +r.drawMs.toFixed(2),
        encodeMs: +r.encodeMs.toFixed(2),
      });
      shots.push(JSON.stringify({ session, event: "snapshot", log: logId, tag, t, image: r.image }));
      if (shots.length > REPORT_TUNING.MAX_SHOTS) shots.splice(0, shots.length - REPORT_TUNING.MAX_SHOTS);
    };
    let p;
    try {
      p = snapshot({ sync });
    } catch (err) {
      return fail(err);
    }
    if (sync) return done(p); // 同步：當下就排進去，接著的 sendBeacon 帶得走
    p.then((r) => {
      done(r);
      sendShots();
    }, fail);
  }

  /**
   * 截圖一張一個請求依序送；失敗就停，SHOT_RETRY_MS 後重試。
   * ⚠ 不用 keepalive：瀏覽器限制「進行中的 keepalive 請求」body 合計 64KB，一張截圖約 27KB，
   *   跟打擊的 keepalive 上傳撞在一起就直接 Failed to fetch（實測如此）。關頁那張走 sendBeacon。
   */
  async function sendShots() {
    if (sendingShots) return;
    clearTimeout(shotRetryTimer);
    shotRetryTimer = null;
    sendingShots = true;
    try {
      while (shots.length) {
        const body = shots[0];
        try {
          if (target.kind === "browser") await appendLines([body]);
          else await post(shotUrl, body, false);
        } catch (err) {
          if (!shotWarned) {
            shotWarned = true;
            perfLog.log("warn", "hitReporter", "截圖上傳失敗（之後會重試）", { url: shotUrl, error: String(err) });
          }
          shotRetryTimer = setTimeout(sendShots, REPORT_TUNING.SHOT_RETRY_MS);
          break;
        }
        if (shotWarned) perfLog.log("log", "hitReporter", "截圖恢復上傳");
        shotWarned = false;
        shots.shift();
      }
    } finally {
      sendingShots = false;
    }
  }

  /** 結束目前這筆 log（沒有打擊就直接丟掉，不送任何東西） */
  function endLog(reason, nowMs = performance.now()) {
    if (!log) return;
    if (log.t0 !== null) {
      shoot("end", nowMs - log.t0, reason === "page_unload");
      // 到結束都沒確認：確認前存的那些照送，標 confirmed: false
      if (log.pre.length) enqueueHits(false, log.pre);
      flushBatch();
      enqueue({ event: "log_end", log: log.id, reason, hits: log.seq, strikes: log.nStrikes, frames: log.nFrames, dur: Math.round(nowMs - log.t0) });
    }
    log = null;
  }

  return {
    /**
     * 進入選人階段：結束上一筆、開新的一筆。
     * @param {"initial"|"lost"|"pick"} reason  開鏡頭後第一次選人／追丟重選／按「選擇玩家」
     */
    startLog(reason) {
      endLog("player_select");
      sendShots();
      log = newLog(reason);
      send();
    },

    /**
     * 一擊（任何功能，欄位見檔頭；系統補音也走這裡，標 auto）。
     * @param {Object} hit  { g, kind, step, beats, seg, reset, src, … }
     * @param {boolean} confirmed  手速已量完（tempoTracker 不是 measuring）；對應打法、歌曲一律 true
     */
    recordHit(hit, confirmed, nowMs = performance.now()) {
      // 不是場域模式：這一擊不記（t0 留 null，下一擊再問；整筆沒記到就什麼都不送）
      if (!ensureStarted(nowMs)) return;
      const seq = log.seq++;
      const rec = { seq, t: round1(nowMs - log.t0), ...hit, reset: hit.reset && seq > 0 };
      if (rec.reset) {
        shoot("reset", rec.t);
        sendShots();
      }

      if (!log.confirmed) {
        if (!confirmed) {
          if (log.pre.length < REPORT_TUNING.MAX_PRE_HITS) log.pre.push({ ...rec, pre: true });
          return;
        }
        log.confirmed = true;
        log.batch.push(...log.pre);
        log.pre = [];
      }
      log.batch.push(rec);
      if (log.batch.length >= REPORT_TUNING.FLUSH_HITS) {
        flushBatch();
        send();
      } else {
        scheduleFlush();
      }
    },

    /**
     * 一下打擊的過程（strikeTracer 呼叫，有響沒響都有）。rec.t 是 performance.now() ms，這裡換成相對 log。
     * 每個功能都記（App 0.7.0 起）。
     */
    recordStrike(rec) {
      if (!ensureStarted(rec.t)) return;
      log.strikes.push({ ...rec, t: round1(rec.t - log.t0) });
      log.nStrikes++;
      if (log.strikes.length >= REPORT_TUNING.FLUSH_STRIKES) {
        flushBatch();
        send();
      } else {
        scheduleFlush();
      }
    },

    /**
     * 一幀的原始量（strikeTracer 呼叫，欄位見 FRAME_COLS；row[0] 是 performance.now() ms）。
     * 不會自己開始一筆 log：還沒開始時只留最近 FRAMES_BEFORE_MS，開始時補送（見 ensureStarted）。
     */
    recordFrame(row) {
      if (!log) return;
      if (log.t0 === null) {
        log.preFrames.push(row);
        const keepFrom = row[0] - REPORT_TUNING.FRAMES_BEFORE_MS;
        let drop = 0;
        while (drop < log.preFrames.length && log.preFrames[drop][0] < keepFrom) drop++;
        if (drop) log.preFrames.splice(0, drop);
        return;
      }
      log.frames.push(relFrame(row, log.t0));
      log.nFrames++;
      if (log.frames.length >= REPORT_TUNING.FLUSH_FRAMES) {
        flushBatch();
        send();
      } else {
        scheduleFlush();
      }
    },

    /**
     * 目前在用哪個功能（main.js 的 hudLoop 每幀呼叫；沒變就什麼都不做）。
     * 變了 → 這筆 log 已開始就送一個 mode 事件（t 相對 log 開始）；還沒開始的話，開始時會送當下的功能。
     * @param {{ mode: "groove"|"mapping"|"song", song?: string, title?: string, play?: string, state?: string }} desc
     *   song 才有 song／title／play（grooveSong 自由節奏｜chart 照譜打｜part 分部）／
     *   state（waiting 等姿態｜countIn 前導倒數｜playing 播放中｜paused 暫停）
     * @param {Object} [opts]
     * @param {boolean} [opts.track]  整段都要記（歌曲播放中）：這筆 log 還沒開始就現在開始，不等第一擊
     * @param {number}  [opts.vt]     影片時間（秒），附在 mode 事件上
     */
    setMode(desc, { track = false, vt = null } = {}, nowMs = performance.now()) {
      const key = `${desc.mode}|${desc.song ?? ""}|${desc.play ?? ""}|${desc.state ?? ""}`;
      if (key !== curModeKey) {
        curModeKey = key;
        curMode = { ...desc };
        if (log && log.t0 !== null) {
          enqueue({ event: "mode", log: log.id, t: round1(nowMs - log.t0), ...curMode, ...(vt != null ? { vt: +vt.toFixed(3) } : {}) });
          scheduleFlush();
        }
      }
      if (track && log && log.t0 === null && ensureStarted(nowMs)) {
        flushBatch();
        send();
      }
    },

    /**
     * 門檻調整（adaptiveMonitor／校準的 perfLog.log，見 main.js）。
     * @param {{ source: string, level: string, text: string, thr: Object|null }} a
     */
    recordAdapt(a, nowMs = performance.now()) {
      if (!log || log.t0 === null) {
        adaptBefore.push({ ...a, t: nowMs });
        if (adaptBefore.length > REPORT_TUNING.ADAPT_BEFORE) adaptBefore.shift();
        return;
      }
      enqueue({ event: "adapt", log: log.id, adapts: [{ ...a, t: round1(nowMs - log.t0) }] });
      scheduleFlush();
    },

    /**
     * 結束目前這筆並送出。
     * @param {"camera_off"|"page_unload"} reason
     */
    endLog(reason) {
      endLog(reason);
      if (reason === "page_unload") sendBeacon();
      else {
        send();
        sendShots();
      }
    },

    /** 關頁時呼叫（pagehide）：結束這一筆並用 sendBeacon 送出 */
    pageUnload() {
      this.endLog("page_unload");
    },
  };
}
