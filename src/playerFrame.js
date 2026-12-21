/**
 * playerFrame.js
 *
 * 職責：影片卡（#ytPanel）的版面操作 —— 純顯示，不碰播放、時間、發聲。
 *
 *   1. 拖動：按住標題列（#playerHead，按鈕除外）拖整張卡。
 *   2. 調大小：拉右下角（#playerResize），只改寬度，高度由內容比例決定（比例固定）。
 *      還原預設位置與大小（預設在左上角）：雙擊標題列、按標題列的還原鈕（#playerFrameReset，
 *      移動或調過大小後才出現）、或雙擊右下角。
 *   3. 畫面縮放：在影片上滾輪放大／縮小（以游標為中心），放大後拖曳平移，雙擊復原。
 *      框不變，只縮放 #videoZoom（裡面是 YouTube 宿主與本機 <video>）。
 *
 * ═══ 為什麼要一層透明的 catcher ═══
 *   YouTube 是 iframe，滑鼠事件（滾輪、拖曳）進了 iframe 就不會冒泡回這個頁面。
 *   所以影片上方蓋一層 #videoZoomCatcher 接事件。YouTube 是 controls: 0（控制都在下方控制列），
 *   擋掉 iframe 的點擊沒有損失。
 *
 * ═══ 記住什麼（使用者 2026-12-20 定案）═══
 *   框的位置與寬度存 localStorage（重新整理後保持）；畫面縮放不存，每次換影片
 *   （mediaPanel.setActiveTransport）都呼叫 resetVideoZoom 回到原狀。
 *
 * ═══ 窄螢幕 ═══
 *   ≤960px 時 CSS 把影片卡改成 position: static 排在畫面下方 —— 那時不能拖、不能調大小，
 *   也不套用存下來的位置（畫面縮放仍可用）。
 */

/**
 * v2：預設位置從右上改到左上（2026-12-22）。換 key 讓之前存的位置作廢一次，
 * 大家都先回到新的預設位置；舊 key 順手清掉。
 */
const STORE_KEY = "forgeRhythm.playerFrame.v2";
const OLD_STORE_KEYS = ["forgeRhythm.playerFrame"];
const MIN_WIDTH = 280;
const ZOOM_MAX = 5;
/** 滾輪一格（deltaY ≈ 100）約放大 16% */
const ZOOM_WHEEL_K = 0.0015;
/** 按下後移動超過幾 px 才算拖曳（避免手抖把雙擊變成拖曳） */
const DRAG_SLOP = 3;

export function initPlayerFrame() {
  const card = document.getElementById("ytPanel");
  const head = document.getElementById("playerHead");
  const grip = document.getElementById("playerResize");
  const area = document.getElementById("videoArea");
  const zoomEl = document.getElementById("videoZoom");
  const catcher = document.getElementById("videoZoomCatcher");
  const badge = document.getElementById("videoZoomBadge");
  const badgeText = document.getElementById("videoZoomText");
  const resetBtn = document.getElementById("playerFrameReset");
  if (!card || !head || !grip || !area || !zoomEl || !catcher) return;
  try {
    for (const k of OLD_STORE_KEYS) localStorage.removeItem(k);
  } catch {
    /* 存不了就算了 */
  }

  const parentOf = () => card.offsetParent ?? card.parentElement;
  const isFloating = () => getComputedStyle(card).position === "absolute";

  // ═══ 框：位置與大小 ═══

  /** 把卡夾在容器內（至少標題列整條看得到），寬度夾在 [MIN_WIDTH, 容器寬] */
  function clampFrame(f) {
    const p = parentOf();
    const pw = p.clientWidth, ph = p.clientHeight;
    const width = Math.max(MIN_WIDTH, Math.min(f.width, pw));
    const h = card.offsetHeight || 0;
    const left = Math.max(0, Math.min(f.left, pw - width));
    const top = Math.max(0, Math.min(f.top, Math.max(0, ph - Math.min(h, ph))));
    return { left, top, width };
  }

  function applyFrame(f) {
    card.style.left = `${f.left}px`;
    card.style.top = `${f.top}px`;
    card.style.right = "auto";
    card.style.width = `${f.width}px`;
    card.style.minWidth = "0";
  }

  function clearFrame() {
    for (const k of ["left", "top", "right", "width", "minWidth"]) card.style[k] = "";
  }

  /** 目前卡的位置（相對容器） */
  function currentFrame() {
    const p = parentOf().getBoundingClientRect(), r = card.getBoundingClientRect();
    return { left: r.left - p.left, top: r.top - p.top, width: r.width };
  }

  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
  } catch {
    saved = null;
  }
  const valid = (f) => f && [f.left, f.top, f.width].every(Number.isFinite);
  if (!valid(saved)) saved = null;

  /** 還原鈕只在「有存下來的位置」時出現（窄螢幕不能拖，也不顯示） */
  const syncResetBtn = () => resetBtn?.classList.toggle("is-hidden", !saved || !isFloating());

  function save(f) {
    saved = f;
    syncResetBtn();
    try {
      if (f) localStorage.setItem(STORE_KEY, JSON.stringify(f));
      else localStorage.removeItem(STORE_KEY);
    } catch {
      /* 私密模式等存不了：這次有效就好 */
    }
  }

  /** 套用存下來的位置（卡顯示中、浮動版面時）；視窗變小時重新夾回容器內 */
  function restore() {
    if (!saved || !isFloating() || card.classList.contains("is-hidden")) return;
    applyFrame(clampFrame(saved));
  }
  restore();
  syncResetBtn();
  // 卡從隱藏變顯示（載入 YouTube／進歌曲模式）時才量得到高度，那時再套一次
  new MutationObserver(restore).observe(card, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("resize", () => {
    syncResetBtn();
    if (!isFloating()) {
      clearFrame();
      return;
    }
    restore();
  });

  /** 回到預設位置與大小（左上角、CSS 的預設寬度），有個短動畫看得出來是還原了 */
  function resetFrame() {
    if (!saved && !card.style.left) return;
    card.classList.add("is-resetting");
    save(null);
    clearFrame();
    setTimeout(() => card.classList.remove("is-resetting"), 220);
  }

  /** 拖曳共用：按下 → 移動超過 DRAG_SLOP 才開始 → 放開存檔 */
  function dragGesture(target, { canStart, onStart, onMove, onEnd }) {
    target.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !canStart(e)) return;
      const x0 = e.clientX, y0 = e.clientY;
      let started = false, ctx = null;
      target.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dx = ev.clientX - x0, dy = ev.clientY - y0;
        if (!started) {
          if (Math.hypot(dx, dy) < DRAG_SLOP) return;
          started = true;
          ctx = onStart();
        }
        onMove(ctx, dx, dy);
      };
      const up = () => {
        target.removeEventListener("pointermove", move);
        target.removeEventListener("pointerup", up);
        target.removeEventListener("pointercancel", up);
        if (started) onEnd(ctx);
      };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", up);
      target.addEventListener("pointercancel", up);
    });
  }

  // 拖動整張卡：標題列（按鈕上不算）
  dragGesture(head, {
    canStart: (e) => isFloating() && !e.target.closest("button, a, input, select"),
    onStart: () => {
      card.classList.add("is-dragging");
      return currentFrame();
    },
    onMove: (f0, dx, dy) => applyFrame(clampFrame({ ...f0, left: f0.left + dx, top: f0.top + dy })),
    onEnd: () => {
      card.classList.remove("is-dragging");
      save(currentFrame());
    },
  });

  // 調大小：右下角，只改寬度（高度跟著內容比例）
  dragGesture(grip, {
    canStart: () => isFloating(),
    onStart: () => {
      card.classList.add("is-dragging");
      return currentFrame();
    },
    onMove: (f0, dx) => applyFrame(clampFrame({ ...f0, width: f0.width + dx })),
    onEnd: () => {
      card.classList.remove("is-dragging");
      save(currentFrame());
    },
  });
  // 還原：雙擊右下角、雙擊標題列（按鈕上不算）、按標題列的還原鈕
  grip.addEventListener("dblclick", resetFrame);
  head.addEventListener("dblclick", (e) => {
    if (!isFloating() || e.target.closest("button, a, input, select")) return;
    resetFrame();
  });
  resetBtn?.addEventListener("click", resetFrame);

  // ═══ 畫面縮放 ═══
  // 位移存成「影片區寬高的比例」，影片卡調大小後不用重算。
  // transform = translate(tx, ty) scale(s)，原點左上：影片區上的點 p 對應內容點 (p − t) / s。

  let s = 1, fx = 0, fy = 0;

  function clampPan() {
    // 放大後內容寬 s·W，可移動範圍 [W − s·W, 0] → 比例 [1 − s, 0]
    fx = Math.max(1 - s, Math.min(0, fx));
    fy = Math.max(1 - s, Math.min(0, fy));
  }

  function renderZoom() {
    const W = area.clientWidth, H = area.clientHeight;
    zoomEl.style.transform = s === 1 ? "" : `translate(${fx * W}px, ${fy * H}px) scale(${s})`;
    area.classList.toggle("is-zoomed", s > 1);
    if (badge) {
      badge.classList.toggle("is-hidden", s <= 1);
      if (badgeText) badgeText.textContent = `${s.toFixed(1)}×`;
    }
  }
  new ResizeObserver(renderZoom).observe(area);

  function resetVideoZoom(animate = false) {
    s = 1;
    fx = fy = 0;
    if (animate) {
      zoomEl.classList.add("is-animating");
      setTimeout(() => zoomEl.classList.remove("is-animating"), 220);
    }
    renderZoom();
  }

  catcher.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = area.getBoundingClientRect();
      const cx = (e.clientX - r.left) / r.width, cy = (e.clientY - r.top) / r.height;
      const ns = Math.max(1, Math.min(ZOOM_MAX, s * Math.exp(-e.deltaY * ZOOM_WHEEL_K)));
      if (ns === s) return;
      // 游標下的那一點縮放前後不動
      fx = cx - (cx - fx) * (ns / s);
      fy = cy - (cy - fy) * (ns / s);
      s = ns;
      if (s <= 1.001) {
        s = 1;
        fx = fy = 0;
      }
      clampPan();
      renderZoom();
    },
    { passive: false },
  );

  dragGesture(catcher, {
    canStart: () => s > 1,
    onStart: () => {
      area.classList.add("is-panning");
      return { fx, fy, W: area.clientWidth, H: area.clientHeight };
    },
    onMove: (c, dx, dy) => {
      fx = c.fx + dx / c.W;
      fy = c.fy + dy / c.H;
      clampPan();
      renderZoom();
    },
    onEnd: () => area.classList.remove("is-panning"),
  });
  catcher.addEventListener("dblclick", () => resetVideoZoom(true));
  badge?.addEventListener("click", () => resetVideoZoom(true));

  resetZoomImpl = resetVideoZoom;
}

let resetZoomImpl = null;

/** 換影片時回到原始畫面（mediaPanel.setActiveTransport 呼叫） */
export function resetVideoZoom() {
  resetZoomImpl?.(false);
}
