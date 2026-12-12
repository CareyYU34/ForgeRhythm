export function bindCameraToggle({
  button,
  state,
  getPoseLandmarker,
  startWebcam,
  stopWebcam,
}) {
  button.onclick = async () => {
    if (!getPoseLandmarker()) return;
    state.running = !state.running;
    button.textContent = state.running ? "關閉鏡頭" : "開啟鏡頭";
    if (state.running) {
      await startWebcam();
    } else {
      stopWebcam();
    }
  };
}

function populateSelect(selectEl, selectedId, soundLibrary) {
  selectEl.innerHTML = "";
  for (const s of soundLibrary) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.label;
    if (s.id === selectedId) opt.selected = true;
    selectEl.appendChild(opt);
  }
}

function createNumericControl({
  label,
  value,
  min,
  max,
  onChange,
  displayMin = min,
  displayMax = max,
  displayStep = 1,
  toDisplay = (v) => v,
  toInternal = (v) => v,
}) {
  const row = document.createElement("div");
  row.className = "settings-control-row";

  const title = document.createElement("label");
  title.className = "settings-control-label";
  title.textContent = label;

  const inputsWrap = document.createElement("div");
  inputsWrap.className = "settings-control-inputs";

  const range = document.createElement("input");
  range.type = "range";
  range.min = String(displayMin);
  range.max = String(displayMax);
  range.step = String(displayStep);

  const number = document.createElement("input");
  number.type = "number";
  number.min = String(displayMin);
  number.max = String(displayMax);
  number.step = String(displayStep);
  number.className = "settings-number-input";

  const clampInternal = (v) => Math.min(max, Math.max(min, v));
  const clampDisplay = (v) => Math.min(displayMax, Math.max(displayMin, v));

  const setFromDisplay = (nextDisplay) => {
    if (!Number.isFinite(nextDisplay)) return;
    const safeDisplay = Math.round(clampDisplay(nextDisplay));
    const safeInternal = clampInternal(toInternal(safeDisplay));
    const normalizedDisplay = Math.round(clampDisplay(toDisplay(safeInternal)));

    range.value = String(normalizedDisplay);
    number.value = String(normalizedDisplay);
    onChange(safeInternal);
  };

  const setFromInternal = (nextInternal) => {
    if (!Number.isFinite(nextInternal)) return;
    const safeInternal = clampInternal(nextInternal);
    const safeDisplay = Math.round(clampDisplay(toDisplay(safeInternal)));

    range.value = String(safeDisplay);
    number.value = String(safeDisplay);
    onChange(safeInternal);
  };

  // 距上次使用者操作在此時間窗內就不覆蓋顯示，避免打斷拖曳/輸入。
  // ⚠ 不能用 focus 判斷：range 被拖曳/點擊後仍保有 focus，以 focus 為準會讓
  //   syncDisplay 永久跳過（放開滑桿後自動下降也不會反映）。改用時間窗。
  const USER_EDIT_SUPPRESS_MS = 800;
  let lastUserEditMs = -Infinity;

  // 靜默同步顯示值：只更新兩個輸入框，不觸發 onChange。
  // 供外部（自動化調整）即時反映用。
  const syncDisplay = (nextInternal) => {
    if (!Number.isFinite(nextInternal)) return;
    if (performance.now() - lastUserEditMs < USER_EDIT_SUPPRESS_MS) return;
    const safeDisplay = Math.round(
      clampDisplay(toDisplay(clampInternal(nextInternal))),
    );
    const next = String(safeDisplay);
    if (range.value !== next) range.value = next;
    if (number.value !== next) number.value = next;
  };

  range.addEventListener("input", () => {
    lastUserEditMs = performance.now();
    setFromDisplay(Number(range.value));
  });

  number.addEventListener("input", () => {
    lastUserEditMs = performance.now();
    if (number.value.trim() === "") return;
    setFromDisplay(Number(number.value));
  });

  number.addEventListener("blur", () => {
    setFromDisplay(Number(number.value));
  });

  setFromInternal(value);

  // 滑桿下方的刻度（像混音台推桿的刻度），每 10% 一格、每 30% 長一點；純裝飾，不可點
  const rangeWrap = document.createElement("div");
  rangeWrap.className = "settings-range";
  const ticks = document.createElement("div");
  ticks.className = "settings-range-ticks";
  ticks.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 10; i++) {
    const t = document.createElement("i");
    if (i % 3 === 0) t.className = "is-major";
    ticks.appendChild(t);
  }
  rangeWrap.append(range, ticks);

  inputsWrap.appendChild(rangeWrap);
  inputsWrap.appendChild(number);
  row.appendChild(title);
  row.appendChild(inputsWrap);

  return { row, syncDisplay };
}

/**
 * 開關一列。hint：標籤右邊的一句說明（muted），讓人不用猜這個開關做什麼。
 */
function createToggleControl({ label, value, onChange, id, hint }) {
  const row = document.createElement("div");
  row.className = "settings-control-row settings-toggle-row";
  if (hint) row.classList.add("has-hint");

  const title = document.createElement("div");
  title.className = "settings-control-label";
  title.textContent = label;

  const toggleWrap = document.createElement("button");
  toggleWrap.type = "button";
  toggleWrap.className = "settings-switch";
  toggleWrap.setAttribute("role", "switch");
  toggleWrap.setAttribute("aria-label", label);
  if (id) toggleWrap.id = id;

  const toggleTrack = document.createElement("span");
  toggleTrack.className = "settings-switch-track";

  const toggleThumb = document.createElement("span");
  toggleThumb.className = "settings-switch-thumb";
  toggleTrack.appendChild(toggleThumb);

  toggleWrap.appendChild(toggleTrack);

  const syncButtonState = (enabled) => {
    toggleWrap.dataset.enabled = String(enabled);
    toggleWrap.setAttribute("aria-checked", String(enabled));
  };

  syncButtonState(value);

  toggleWrap.addEventListener("click", () => {
    const nextValue = toggleWrap.dataset.enabled !== "true";
    syncButtonState(nextValue);
    onChange(nextValue);
  });

  row.appendChild(title);
  if (hint) {
    const hintEl = document.createElement("div");
    hintEl.className = "settings-control-hint";
    hintEl.textContent = hint;
    row.appendChild(hintEl);
  }
  row.appendChild(toggleWrap);

  return row;
}

/**
 * 二～三選一的分段按鈕（取代下拉選單：選項少時一眼看得到全部）。
 * options 可帶 hint：選到時顯示在按鈕右邊，說明這個選項的實際效果。
 */
function createSegmentedControl({ label, value, options, onChange }) {
  const row = document.createElement("div");
  row.className = "settings-control-row";

  const title = document.createElement("div");
  title.className = "settings-control-label";
  title.textContent = label;

  const right = document.createElement("div");
  right.className = "settings-segmented-wrap";

  const group = document.createElement("div");
  group.className = "settings-segmented";
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", label);

  const hintEl = document.createElement("div");
  hintEl.className = "settings-control-hint";

  const buttons = options.map((opt) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.textContent = opt.label;
    b.addEventListener("click", () => {
      if (current === opt.value) return;
      select(opt.value);
      onChange(opt.value);
    });
    group.appendChild(b);
    return b;
  });

  let current = null;
  const select = (v) => {
    current = v;
    options.forEach((opt, i) => {
      const on = opt.value === v;
      buttons[i].setAttribute("aria-checked", String(on));
      buttons[i].classList.toggle("is-selected", on);
    });
    hintEl.textContent = options.find((o) => o.value === v)?.hint ?? "";
  };
  select(value);

  right.append(group, hintEl);
  row.append(title, right);
  return row;
}

/**
 * 畫面模塊卡片：上面是這個模塊在畫面上的樣子（CSS 畫的縮圖，用鼓色），下面是名稱＋開關。
 * 關掉時縮圖變暗，開關狀態一眼可見。
 */
function createModuleTile({ kind, label, value, onChange, id }) {
  const tile = document.createElement("div");
  tile.className = "hud-module-tile";
  tile.dataset.enabled = String(value);

  const preview = document.createElement("div");
  preview.className = "hud-module-preview";
  preview.dataset.kind = kind;
  preview.setAttribute("aria-hidden", "true");
  const parts = { kit: 3, track: 5, energy: 1 }[kind] ?? 0;
  for (let i = 0; i < parts; i++) preview.appendChild(document.createElement("i"));

  const row = createToggleControl({
    id,
    label,
    value,
    onChange: (v) => {
      tile.dataset.enabled = String(v);
      onChange(v);
    },
  });

  tile.append(preview, row);
  return tile;
}

/** 分區小標題（設定面板用），回傳一個 div。 */
/** 橫排容器：把幾個控制項排在同一行（放不下自動換行），省面板高度 */
function inlineGroup(className = "") {
  const el = document.createElement("div");
  el.className = `settings-inline-group ${className}`.trim();
  return el;
}

function sectionTitle(text) {
  const el = document.createElement("div");
  el.className = "settings-section-title";
  el.textContent = text;
  return el;
}

/**
 * 三選一（以上）的下拉控制項，樣式沿用 .rack-select。
 * @param {{label:string, value:string, options:{value:string,label:string}[], onChange:(v:string)=>void, id?:string}} opts
 */
/** 設定面板內的動作按鈕（例：匯出 log）。 */
function createButtonControl({ label, onClick, id }) {
  const row = document.createElement("div");
  row.className = "settings-control-row";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "settings-action-btn";
  if (id) btn.id = id;
  btn.textContent = label;
  btn.addEventListener("click", onClick);

  row.appendChild(btn);
  return row;
}

function createSelectControl({ label, value, options, onChange, id }) {
  const row = document.createElement("div");
  row.className = "settings-control-row";

  const title = document.createElement("div");
  title.className = "settings-control-label";
  title.textContent = label;

  const sel = document.createElement("select");
  sel.className = "rack-select";
  if (id) sel.id = id;
  for (const opt of options) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    if (opt.value === value) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener("change", () => onChange(sel.value));

  row.appendChild(title);
  row.appendChild(sel);
  return row;
}

export function bindSoundUI({ rackEl, soundLibrary, zones, zoneSound }) {
  rackEl.innerHTML = "";

  for (const side of ["left", "right"]) {
    const block = document.createElement("div");
    block.className = "zone-block";

    const header = document.createElement("div");
    header.className = "zone-header";
    header.textContent = side === "left" ? "左腿" : "右腿";

    const body = document.createElement("div");
    body.className = "zone-body";

    for (const z of zones) {
      const row = document.createElement("div");
      row.className = "zone-row";

      const label = document.createElement("div");
      label.className = "zone-label";
      label.textContent = z.label;

      const sel = document.createElement("select");
      sel.className = "rack-select";
      const key = `${side}_${z.id}`;
      sel.id = `sound_${key}`;

      populateSelect(sel, zoneSound[key], soundLibrary);

      sel.addEventListener("change", () => {
        zoneSound[key] = sel.value;
      });

      row.appendChild(label);
      row.appendChild(sel);
      body.appendChild(row);
    }

    block.appendChild(header);
    block.appendChild(body);
    rackEl.appendChild(block);
  }
}

/**
 * 設定面板最下方的「場域模式」：輸入密碼 → 通過後顯示倒數與「結束」。
 * 平常（未啟用）App 完全不記錄打擊與截圖；啟用後 2 小時內這台電腦的 log 都會上傳。
 */
function renderFieldMode(el, fm) {
  el.innerHTML = "";
  el.appendChild(sectionTitle("場域模式"));

  const hint = document.createElement("div");
  hint.className = "field-mode-hint";
  hint.textContent = "輸入密碼後 2 小時內，這台電腦的打擊紀錄與截圖會上傳；平常不記錄。";
  el.appendChild(hint);

  // 未啟用：密碼欄＋啟用
  const lockedRow = document.createElement("div");
  lockedRow.className = "settings-control-row field-mode-row";
  const input = document.createElement("input");
  input.type = "password";
  input.className = "settings-password-input";
  input.id = "fieldModePassword";
  input.placeholder = fm.isConfigured ? "密碼" : "尚未設定密碼";
  input.autocomplete = "off";
  input.disabled = !fm.isConfigured;
  const unlockBtn = document.createElement("button");
  unlockBtn.type = "button";
  unlockBtn.className = "settings-action-btn";
  unlockBtn.id = "fieldModeUnlockBtn";
  unlockBtn.textContent = "啟用";
  unlockBtn.disabled = !fm.isConfigured;
  lockedRow.append(input, unlockBtn);

  // 啟用中：倒數＋結束
  const activeRow = document.createElement("div");
  activeRow.className = "settings-control-row field-mode-row";
  const status = document.createElement("div");
  status.className = "settings-control-label field-mode-status";
  const endBtn = document.createElement("button");
  endBtn.type = "button";
  endBtn.className = "settings-action-btn";
  endBtn.id = "fieldModeEndBtn";
  endBtn.textContent = "結束";
  activeRow.append(status, endBtn);

  const msg = document.createElement("div");
  msg.className = "field-mode-msg";
  msg.setAttribute("role", "status");

  el.append(lockedRow, activeRow, msg);

  const sync = (active = fm.isActive(), ms = fm.remainingMs()) => {
    lockedRow.hidden = active;
    activeRow.hidden = !active;
    if (active) status.textContent = `記錄中・剩 ${fm.formatRemaining(ms)}`;
  };

  let busy = false;
  const submit = async () => {
    if (busy || !fm.isConfigured) return;
    if (!input.value) {
      msg.textContent = "請輸入密碼";
      return;
    }
    busy = true;
    unlockBtn.disabled = true;
    msg.textContent = "驗證中…";
    try {
      const ok = await fm.unlock(input.value);
      msg.textContent = ok ? "" : "密碼錯誤";
      if (ok) input.value = "";
    } catch (err) {
      msg.textContent = String(err?.message ?? err);
    } finally {
      busy = false;
      unlockBtn.disabled = false;
      sync();
    }
  };
  unlockBtn.addEventListener("click", submit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
  });
  endBtn.addEventListener("click", () => {
    fm.end();
    msg.textContent = "已結束，不再記錄";
  });

  fm.onChange((active, ms) => sync(active, ms));
  sync();
}

export function initSettingsPanel({
  toggleBtn,
  panelEl,
  outputGain,
  visibilityThreshold,
  limbMode,
  freeStyle,
  advancedDifficulty,
  playbackSpeed,
  drawPoseDebugEnabled,
  showCameraFeed,
  showPFOverlay,
  kneeTriggerEnabled,
  onOutputGainChange,
  onVisibilityThresholdChange,
  onLimbModeChange,
  onFreeStyleChange,
  onAdvancedDifficultyChange,
  onPlaybackSpeedChange,
  onDrawPoseDebugChange,
  onShowCameraFeedChange,
  onShowPFOverlayChange,
  onKneeTriggerChange,
  // 畫面模塊開關：{ kit, track, energy } 初始值；onHudModuleChange(key, value)
  hudModules,
  onHudModuleChange,
  // 讀取即時（自動化調整後）的可見度閾值。adaptiveMonitor 會在背景漂移
  // state.visibilityThreshold，UI 端輪詢此函式把最新值反映到控制項顯示。
  getLiveVisibilityThreshold,
  // ── 診斷 log 匯出（本地端限定）──
  // showExportLog 為 true 時才渲染「匯出 log」按鈕，點擊呼叫 onExportLog。
  showExportLog = false,
  onExportLog,
  // 手動記錄：點一下開始、再點一下停止並匯出。回傳切換後是否正在記錄。
  onToggleRecordLog,
  // ── 打擊紀錄（App 開在 GitHub Pages 時存在瀏覽器，見 grooveMode/browserStore.js）──
  // showHitExport 為 true 時渲染「匯出打擊紀錄」「清除打擊紀錄」。
  showHitExport = false,
  onExportHits,
  onClearHits,
  // ── 場域模式（見 grooveMode/fieldMode.js）──
  // { isConfigured, isActive(), remainingMs(), formatRemaining(ms), unlock(pw), end(), onChange(fn) }
  fieldMode = null,
}) {
  const controlsEl = panelEl.querySelector("#runtimeControls");
  const debugControlsEl = panelEl.querySelector("#debugControls");
  const fieldModeEl = panelEl.querySelector("#fieldModeControls");
  if (fieldModeEl && fieldMode) renderFieldMode(fieldModeEl, fieldMode);

  let visibilityControl = null;

  if (controlsEl) {
    controlsEl.innerHTML = "";

    // ── 一般 ──
    controlsEl.appendChild(sectionTitle("一般"));

    controlsEl.appendChild(
      createNumericControl({
        label: "音量",
        value: outputGain,
        min: 1,
        max: 10,
        displayMin: 10,
        displayMax: 100,
        displayStep: 1,
        toDisplay: (internal) => internal * 10,
        toInternal: (display) => Number((display / 10).toFixed(3)),
        onChange: onOutputGainChange,
      }).row,
    );

    visibilityControl = createNumericControl({
      label: "模型可見度閾值",
      value: visibilityThreshold,
      min: 0,
      max: 1,
      displayMin: 10,
      displayMax: 100,
      displayStep: 1,
      toDisplay: (internal) => internal * 100,
      toInternal: (display) => Number((display / 100).toFixed(4)),
      onChange: onVisibilityThresholdChange,
    });
    controlsEl.appendChild(visibilityControl.row);

    // 膝蓋觸發：關閉後膝蓋動作完全不產生打擊（自由／歌曲模式皆然）。
    // 歌曲模式的部位配對在關閉時視同「不配對」（見 main.js getLimbMode）。
    controlsEl.appendChild(
      createToggleControl({
        label: "膝蓋觸發",
        hint: "關閉後抬膝不會發聲",
        value: kneeTriggerEnabled,
        onChange: onKneeTriggerChange,
      }),
    );

    // ── 自由模式 ──
    controlsEl.appendChild(sectionTitle("自由模式"));

    // 打法：groove = 任何部位都推進 groove／fill（預設）；mapping = 打哪裡響哪個音
    controlsEl.appendChild(
      createSegmentedControl({
        label: "打法",
        value: freeStyle ?? "groove",
        options: [
          { value: "groove", label: "節奏循環", hint: "任何部位都推進節奏" },
          { value: "mapping", label: "位置對應", hint: "打哪裡響哪個音" },
        ],
        onChange: onFreeStyleChange,
      }),
    );

    // 畫面模塊（節奏循環，見 grooveMode/grooveHud.js）：現場依需求即時開關
    if (hudModules && typeof onHudModuleChange === "function") {
      controlsEl.appendChild(sectionTitle("畫面模塊（節奏循環時顯示）"));
      const moduleGroup = document.createElement("div");
      moduleGroup.className = "hud-module-grid";
      for (const [key, label] of [
        ["kit", "鼓組"],
        ["track", "挑戰軌道"],
        ["energy", "能量條"],
      ]) {
        moduleGroup.appendChild(
          createModuleTile({
            id: `hudModule-${key}`,
            kind: key,
            label,
            value: !!hudModules[key],
            onChange: (value) => onHudModuleChange(key, value),
          }),
        );
      }
      controlsEl.appendChild(moduleGroup);
    }

    // ── 歌曲模式 ──
    controlsEl.appendChild(sectionTitle("歌曲模式"));

    // 部位配對（三選一）：
    //   off      = 任何部位都推進下一顆
    //   standard = 大鼓限膝蓋、其餘限手部
    //   allKnee  = 全部音符都限膝蓋
    controlsEl.appendChild(
      createSegmentedControl({
        label: "部位配對",
        value: limbMode,
        options: [
          { value: "off", label: "不配對", hint: "任何部位都算" },
          { value: "standard", label: "標準", hint: "大鼓限膝蓋，其餘限手部" },
          { value: "allKnee", label: "全膝蓋", hint: "全部音符限膝蓋" },
        ],
        onChange: onLimbModeChange,
      }),
    );

    // 難度：關閉 = 預設（四分，只吃四分位置音符）；
    // 開啟 = 進階（八分，吃全部音符）。於下次載入譜面（重新選歌）時生效。
    controlsEl.appendChild(
      createToggleControl({
        id: "settingsDifficultyToggle",
        label: "進階難度",
        hint: "吃全部八分音符，下次選歌時生效",
        value: advancedDifficulty,
        onChange: onAdvancedDifficultyChange,
      }),
    );

    // 播放速度：與影片控制列的 #playbackSpeed 雙向同步（見 main.js 接線）。
    // 沒有影片 / 播放器不支援變速時由 mediaPanel.setActiveTransport 設為 disabled。
    controlsEl.appendChild(
      createSelectControl({
        id: "settingsPlaybackSpeed",
        label: "播放速度",
        value: playbackSpeed ?? "1",
        options: [
          { value: "0.5", label: "0.5x" },
          { value: "0.75", label: "0.75x" },
          { value: "1", label: "1x" },
          { value: "1.25", label: "1.25x" },
          { value: "1.5", label: "1.5x" },
          { value: "2", label: "2x" },
        ],
        onChange: onPlaybackSpeedChange,
      }),
    );
  }

  if (debugControlsEl) {
    debugControlsEl.innerHTML = "";

    // ── 除錯 ──
    debugControlsEl.appendChild(sectionTitle("除錯"));

    // 開關：三格並排的小卡片
    const toggleGroup = inlineGroup("settings-toggle-tiles");
    debugControlsEl.appendChild(toggleGroup);

    toggleGroup.appendChild(
      createToggleControl({
        label: "顯示鏡頭畫面",
        value: showCameraFeed,
        onChange: onShowCameraFeedChange,
      }),
    );

    toggleGroup.appendChild(
      createToggleControl({
        label: "全身節點",
        value: drawPoseDebugEnabled,
        onChange: onDrawPoseDebugChange,
      }),
    );

    toggleGroup.appendChild(
      createToggleControl({
        label: "PF 值顯示",
        value: showPFOverlay,
        onChange: onShowPFOverlayChange,
      }),
    );

    // log 按鈕橫排（兩顆平分寬度）
    const buttonGroup = inlineGroup("settings-button-group");

    // 匯出診斷 log —— 只在本地端出現（showExportLog 由 main 傳 perfLog.isLocal()）。
    if (showExportLog && typeof onToggleRecordLog === "function") {
      const recordRow = createButtonControl({
        id: "recordLogBtn",
        label: "開始記錄 log",
        onClick: () => {
          const recording = onToggleRecordLog();
          const btn = recordRow.querySelector("button");
          // 記錄中的紅燈由 CSS（.is-recording::before）畫，文字不放符號
          btn.textContent = recording ? "停止並匯出 log" : "開始記錄 log";
          btn.classList.toggle("is-recording", recording);
        },
      });
      buttonGroup.appendChild(recordRow);
    }

    if (showExportLog && typeof onExportLog === "function") {
      buttonGroup.appendChild(
        createButtonControl({
          id: "exportLogBtn",
          label: "匯出全部 log",
          onClick: onExportLog,
        }),
      );
    }
    if (buttonGroup.children.length) debugControlsEl.appendChild(buttonGroup);

    if (showHitExport) {
      const hitGroup = inlineGroup("settings-button-group");
      hitGroup.appendChild(createButtonControl({ id: "exportHitsBtn", label: "匯出打擊紀錄", onClick: onExportHits }));
      hitGroup.appendChild(createButtonControl({ id: "clearHitsBtn", label: "清除打擊紀錄", onClick: onClearHits }));
      debugControlsEl.appendChild(hitGroup);
    }
  }

  toggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    panelEl.classList.toggle("is-hidden");
  });

  panelEl.addEventListener("click", (e) => {
    e.stopPropagation();
  });

  document.addEventListener("click", () => {
    panelEl.classList.add("is-hidden");
  });

  // 即時反映自動化調整：輪詢 state.visibilityThreshold 並靜默同步到控制項顯示。
  // 面板關閉時不更新（省去無意義的 DOM 寫入）；使用者操作中由 syncDisplay 自行跳過。
  // adaptiveMonitor 約每 2s 才漂移一次，250ms 輪詢已等同即時。
  if (visibilityControl && typeof getLiveVisibilityThreshold === "function") {
    setInterval(() => {
      if (panelEl.classList.contains("is-hidden")) return;
      visibilityControl.syncDisplay(getLiveVisibilityThreshold());
    }, 250);
  }
}