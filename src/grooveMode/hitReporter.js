/**
 * grooveMode/hitReporter.js
 *
 * 職責：把節奏循環模式的每一擊（打在譜上的哪一格、什麼時候打）上傳到報表網站
 * （ForgeRhythmReport，另一個專案；`node server.js` 起在 REPORT_TUNING.URL）。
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
 *   {"session","event":"hits","log","confirmed","hits":[{seq,t,g,kind,step,beats,seg,reset,src,pre?}]}
 *   {"session","event":"log_end","log","reason","hits","dur"}
 *
 *   g/kind/step：這一擊屬於哪段譜（groove id 或 fill id）、第幾擊（不含自動音）。
 *   beats：這一擊到下一擊的拍數（含自動音）。seg：新一段 groove 的第一擊。
 *   reset：閒置歸零後的第一擊（log 的第一擊不標）。src：L／R 手，LK／RK 膝蓋。
 *
 * ═══ 確認 ═══
 *
 * 手速剛開始量時（tempoTracker 的 measuring）打擊先存著不送；量完（狀態離開 measuring）
 * 這筆 log 才算「已確認」，存著的那些標 pre: true 一次補送。之後照常每 FLUSH_HITS 擊或
 * FLUSH_MS 送一批。到結束都沒確認的 log 以 confirmed: false 送出（報表預設不算進總覽）。
 *
 * ═══ 傳送 ═══
 *
 * POST 純文字（一行一個 JSON）：text/plain 是「簡單請求」，跨來源也不用 CORS preflight，
 * sendBeacon（關頁時）也能用。伺服器沒開不影響遊戲：送失敗的事件留在佇列下次再送
 * （上限 MAX_QUEUE 行，超過丟最舊的），只在 pose log 警告一次。
 *
 * ═══ 截圖 ═══
 *
 * 確認報表上的 log 打的是不是對的人：這筆 log 的第一擊、閒置歸零後的第一擊、log 結束時各拍一張
 * （snapshot.js：鏡頭畫面＋玩家骨架與框，旁人的臉塗黑）。送到 /api/snapshot（與 URL 同一台），
 * 一張一個請求：純文字 JSON { session, log, tag: "first"|"reset"|"end", t, image: JPEG dataURL }。
 * 伺服器存成檔案並在 data.jsonl 記一行 snapshot 事件。送失敗留著下次再送（上限 MAX_SHOTS 張）。
 */

import { GROOVES, FILLS } from "./grooveTable.js";
import { perfLog } from "../poseEngine/perfLog.js";

export const REPORT_TUNING = {
  /** 報表網站的收資料端點 */
  URL: "http://localhost:8787/api/ingest",
  /** 寫進 log_start／table 的 App 版本（對照 commit 訊息的版本號） */
  APP_VERSION: "0.4.22",
  /** 確認後每幾擊送一批 */
  FLUSH_HITS: 16,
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

/**
 * @param {Object} [opts]
 * @param {string} [opts.url]  收打擊的端點；截圖送到同一台的 /api/snapshot
 * @param {(opts?: { sync?: boolean }) => any} [opts.snapshot]
 *   拍一張，見 snapshot.js（sync 時直接回傳 { image, drawMs, encodeMs }|null，否則回傳 Promise）
 */
export function createHitReporter({ url = REPORT_TUNING.URL, snapshot = null } = {}) {
  const session = uuid();
  const shotUrl = url.replace(/\/api\/ingest$/, "/api/snapshot");
  /** 待送的截圖（已序列化的 JSON） */
  let shots = [];
  let sendingShots = false;
  let shotWarned = false;
  let shotRetryTimer = null;
  let tableSent = false;
  /** 目前這筆 log：{ id, reason, t0, seq, confirmed, pre: [], batch: [] }；t0 = null 表示還沒有打擊 */
  let log = null;
  /** 待送的事件（已序列化成一行 JSON） */
  let queue = [];
  let flushTimer = null;
  let sending = false;
  let failWarned = false;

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

  /** 已確認的打擊排進佇列 */
  function flushBatch() {
    if (!log || !log.batch.length) return;
    enqueue({ event: "hits", log: log.id, confirmed: true, hits: log.batch });
    log.batch = [];
  }

  async function send() {
    if (sending || !queue.length) return;
    sending = true;
    const lines = queue;
    queue = [];
    const body = lines.join("\n");
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body,
        keepalive: body.length < REPORT_TUNING.KEEPALIVE_MAX_BYTES,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (failWarned) {
        failWarned = false;
        perfLog.log("log", "hitReporter", "打擊紀錄恢復上傳", { url });
      }
    } catch (err) {
      queue = [...lines, ...queue].slice(-REPORT_TUNING.MAX_QUEUE);
      if (!failWarned) {
        failWarned = true;
        perfLog.log("warn", "hitReporter", "打擊紀錄上傳失敗（報表伺服器沒開？之後會重試）", {
          url,
          error: String(err),
        });
      }
    } finally {
      sending = false;
    }
  }

  /** 關頁時：sendBeacon 不會被頁面關閉中斷 */
  function sendBeacon() {
    if (queue.length) {
      const ok = navigator.sendBeacon?.(url, new Blob([queue.join("\n")], { type: "text/plain" }));
      if (ok) queue = [];
    }
    shots = shots.filter((body) => !navigator.sendBeacon?.(shotUrl, new Blob([body], { type: "text/plain" })));
  }

  /** 拍一張排進待送（鏡頭沒畫面就不拍） */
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
      shots.push(JSON.stringify({ session, log: logId, tag, t, image: r.image }));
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
          const res = await fetch(shotUrl, { method: "POST", headers: { "Content-Type": "text/plain" }, body });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
      if (log.pre.length) enqueue({ event: "hits", log: log.id, confirmed: false, hits: log.pre });
      flushBatch();
      enqueue({ event: "log_end", log: log.id, reason, hits: log.seq, dur: Math.round(nowMs - log.t0) });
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
      log = { id: uuid(), reason, t0: null, seq: 0, confirmed: false, pre: [], batch: [] };
      send();
    },

    /**
     * 節奏循環的一擊（freePlayRouter 呼叫）。
     * @param {Object} hit  { g, kind, step, beats, seg, reset, src }
     * @param {boolean} confirmed  手速已量完（tempoTracker 不是 measuring）
     */
    recordHit(hit, confirmed, nowMs = performance.now()) {
      // 還沒選人就打（理論上不會：沒鎖定玩家就沒有骨架）→ 照樣開一筆
      if (!log) log = { id: uuid(), reason: "initial", t0: null, seq: 0, confirmed: false, pre: [], batch: [] };
      if (log.t0 === null) {
        log.t0 = nowMs;
        if (!tableSent) {
          tableSent = true;
          enqueue({ event: "table", app: REPORT_TUNING.APP_VERSION, grooves: tableOf(GROOVES), fills: tableOf(FILLS) });
        }
        enqueue({ event: "log_start", log: log.id, reason: log.reason, app: REPORT_TUNING.APP_VERSION });
        shoot("first", 0);
        sendShots();
      }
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
