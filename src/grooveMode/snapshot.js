/**
 * grooveMode/snapshot.js
 *
 * 職責：打擊紀錄的截圖 —— 讓報表看得出「這筆 log 打的是誰」。
 *
 * 畫面 = 鏡頭原始畫面（整張，不是畫面上 cover 裁過的那塊）
 *      + 其他人的臉塗黑（playerSelector 最近一次選人看到的臉，與 tracker 輸入同一份）
 *      + 追蹤中的玩家骨架與玩家框（看得出系統「當時鎖定的是誰」，不只是誰站在鏡頭前）
 * 最後左右翻轉，跟畫面上看到的（CSS scaleX(-1) 鏡像）一致；縮成 SNAPSHOT_TUNING.WIDTH 寬的 JPEG。
 *
 * ⚠ 畫圖同步（當下那一幀，關鏡頭前也拍得到），壓 JPEG 走 toBlob 在背景做：
 *   打擊流程裡只多畫圖那 1～2 ms。關頁（pagehide）等不到背景壓縮 → sync: true 改用 toDataURL。
 * ⚠ 旁人的臉是「上次選人時」的位置：之後旁人移動就遮不到（與 tracker 輸入的遮臉限制相同）。
 */

import { paintFace } from "../poseEngine/playerSelector.js";

export const SNAPSHOT_TUNING = {
  /** 截圖寬度（px），高度照鏡頭比例 */
  WIDTH: 480,
  /** JPEG 品質 */
  QUALITY: 0.7,
  /** 骨架節點可見度門檻 */
  MIN_VISIBILITY: 0.5,
  /** 骨架、玩家框顏色 */
  COLOR: "#00e5ff",
};

/** MediaPipe Pose 的身體連線（不含臉） */
const BONES = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [15, 17], [15, 19], [17, 19], [16, 18], [16, 20], [18, 20],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28],
];

/**
 * @param {Object} deps
 * @param {HTMLVideoElement} deps.video
 * @param {() => Array|null} deps.getLandmarks  最近一幀追蹤到的玩家 landmarks（正規化座標）
 * @param {() => Array} deps.getOtherFaces       其他人的臉 [{ x, y, r }]
 * @param {() => Object|null} deps.getPlayerBox  玩家框 { x0, y0, x1, y1 }
 */
export function createSnapshotter({ video, getLandmarks, getOtherFaces, getPlayerBox }) {
  /**
   * 拍一張。
   * @param {{ sync?: boolean }} [opts]  sync = 同步壓 JPEG（關頁時用）
   * @returns 結果 { image: JPEG dataURL, drawMs: 同步畫圖花的時間（打擊流程裡實際多出來的），
   *   encodeMs: 壓縮花的時間 }；鏡頭沒畫面為 null。
   *   ⚠ sync 時直接回傳結果（關頁要在同一個 tick 交給 sendBeacon），否則回傳 Promise。
   */
  function capture({ sync = false } = {}) {
    const t0 = performance.now();
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || video.readyState < 2) return sync ? null : Promise.resolve(null);
    const w = SNAPSHOT_TUNING.WIDTH;
    const h = Math.round((w * vh) / vw);
    // 每張一個 canvas：背景壓縮還沒完成時，下一張不會蓋掉它
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    canvas.width = w;
    canvas.height = h;

    ctx.save();
    // 鏡像：跟畫面上看到的一致（之後畫的骨架、遮臉都用原始座標，一起翻）
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);

    for (const f of getOtherFaces() ?? []) paintFace(ctx, f, w, h);

    const box = getPlayerBox();
    ctx.strokeStyle = SNAPSHOT_TUNING.COLOR;
    ctx.fillStyle = SNAPSHOT_TUNING.COLOR;
    if (box) {
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(box.x0 * w, box.y0 * h, (box.x1 - box.x0) * w, (box.y1 - box.y0) * h);
      ctx.setLineDash([]);
    }

    const lm = getLandmarks();
    if (lm) {
      const ok = (p) => p && (p.visibility ?? 1) >= SNAPSHOT_TUNING.MIN_VISIBILITY;
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      for (const [a, b] of BONES) {
        if (!ok(lm[a]) || !ok(lm[b])) continue;
        ctx.beginPath();
        ctx.moveTo(lm[a].x * w, lm[a].y * h);
        ctx.lineTo(lm[b].x * w, lm[b].y * h);
        ctx.stroke();
      }
      for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
        if (!ok(lm[i])) continue;
        ctx.beginPath();
        ctx.arc(lm[i].x * w, lm[i].y * h, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    const t1 = performance.now();
    const drawMs = t1 - t0;

    if (sync) {
      const image = canvas.toDataURL("image/jpeg", SNAPSHOT_TUNING.QUALITY);
      return { image, drawMs, encodeMs: performance.now() - t1 };
    }
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) return resolve(null);
          const reader = new FileReader();
          reader.onload = () => resolve({ image: reader.result, drawMs, encodeMs: performance.now() - t1 });
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        },
        "image/jpeg",
        SNAPSHOT_TUNING.QUALITY,
      );
    });
  }

  return { capture };
}
