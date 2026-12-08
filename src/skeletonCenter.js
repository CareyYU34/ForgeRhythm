/**
 * skeletonCenter.js
 *
 * 黑底模式（「顯示鏡頭畫面」關閉，只畫骨架）時，把玩家的骨架移到畫面正中央（左右、上下都置中）；
 * 鏡頭畫面打開時骨架回到人像上（才對得上是哪個人 —— 用來識別操作對象）。
 *
 *   · 只移動畫面：對骨架 canvas（#output）加 CSS translate，大小比例不變。
 *     打擊特效、PF 顯示畫在同一張 canvas 上，跟著一起移；偵測、座標、log、截圖完全不受影響。
 *   · 置中的基準（main.js getBodyCenter）：
 *       左右 = 軀幹中線（肩、髖中點）—— 不用整個人的外框，揮手不會讓骨架左右跳。
 *       上下 = 看得到的身體上下範圍的中點（頭頂估計 → 最低的髖／膝／腳踝）。
 *   · 跟隨是慢的（BODY_FOLLOW_S）：身體晃動、往前傾照樣看得到，只有整個人慢慢偏移才被拉回中間。
 *   · 切換黑底／鏡頭時用 SWITCH_MS 滑過去，不瞬間跳。
 *   · 選擇玩家（辨認模式）會強制顯示鏡頭畫面 → 自動回到人像上。
 *
 * 每幀由 main.js 的 hudLoop 呼叫 frame()（不在 poseLoop 裡做）。
 */

/** 身體中心的跟隨時間常數（秒）：越大越穩、越慢拉回中間 */
const BODY_FOLLOW_S = 0.6;
/** 黑底 ↔ 鏡頭切換時，骨架滑過去的時間（ms） */
const SWITCH_MS = 350;

/**
 * @param {Object}   deps
 * @param {HTMLCanvasElement} deps.canvas  骨架 canvas（#output，CSS 有 scaleX(-1) 鏡像）
 * @param {Function} deps.getBodyCenter    () → 玩家身體中心 { x, y }（畫面 CSS px，不含置中位移）或 null
 * @param {Function} deps.isCentered       () → 現在要不要置中（黑底且不在辨認模式）
 */
export function createSkeletonCenter({ canvas, getBodyCenter, isCentered }) {
  let body = null; // 平滑後的身體中心
  let k = 0; // 0 = 在人像上，1 = 置中（切換時在兩者之間滑）
  let offset = { x: 0, y: 0 };
  let lastNow = 0;
  let applied = "";

  function apply({ x, y }) {
    const next =
      Math.abs(x) < 0.5 && Math.abs(y) < 0.5 ? "" : `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scaleX(-1)`;
    if (next === applied) return;
    applied = next;
    canvas.style.transform = next; // "" → 回到 CSS 的 scaleX(-1)
  }

  return {
    frame(now) {
      const dt = Math.min(0.1, (now - (lastNow || now)) / 1000);
      lastNow = now;
      const c = getBodyCenter();
      if (c) {
        const a = 1 - Math.exp(-dt / BODY_FOLLOW_S);
        body = body ? { x: body.x + (c.x - body.x) * a, y: body.y + (c.y - body.y) * a } : c;
      }
      const target = isCentered() ? 1 : 0;
      const step = dt / (SWITCH_MS / 1000);
      k = target > k ? Math.min(target, k + step) : Math.max(target, k - step);
      const ease = k * k * (3 - 2 * k);
      // 玩家暫時不見：維持原本的位移，不跳回去
      if (body) {
        const r = canvas.getBoundingClientRect(); // translate 不影響寬高
        offset = { x: ease * (r.width / 2 - body.x), y: ease * (r.height / 2 - body.y) };
      } else if (ease === 0) offset = { x: 0, y: 0 };
      apply(offset);
    },

    /** 目前骨架的位移 { x, y }（CSS px）：畫面上其他跟著骨架畫的東西（鼓組）要加上它 */
    getOffset: () => offset,
  };
}
