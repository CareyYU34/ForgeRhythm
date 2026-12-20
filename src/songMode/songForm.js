/**
 * songMode/songForm.js
 *
 * 職責：純資料轉換。譜面（chart.json）＋ 段落分析（form.json）→ 「自由節奏」玩法用的歌曲地圖。
 * 狀態：無狀態、不碰瀏覽器 API（Node 也能直接 import 來測）。
 *
 * ═══ 輸入 ═══
 *
 *   chart  對拍後的 Tone.js MIDI JSON：音符的 time 就是影片時間（align-song-chart 產生）。
 *   form   analyze-drum-form 的 --json 輸出：每小節屬於哪個 groove、是不是 fill、起訖秒數，
 *          每個 groove 的代表小節 coreBar。
 *          產生方式：node .claude/skills/analyze-drum-form/analyze_drum_form.js <chart.json> --json form.json
 *
 * ═══ 輸出 ═══
 *
 *   sections   連續的 groove 小節合成一段；fill 小節（相鄰的合成一段）另成一段。
 *              每段都帶 steps：這幾小節「照譜」的音符依 tick 分組 → 一組 = 打一下要響的音（一擊一步）。
 *              忠於鼓譜：點綴、段落開頭的變化都在裡面，不用代表小節取代。
 *              每一組有 time（在歌曲裡的秒數）、bar、beat（小節內拍位置，0 起算）。
 *   grooves[name].steps  代表小節（coreBar）的步驟。只在玩家打得比音樂快、
 *              提早走完一段 groove 時，拿來重複到換段為止。
 *   sectionIndexAt(sec)  影片時間 → 段落索引（第一段之前 = -1，最後一段之後 = 最後一段）。
 *
 * ⚠ 這裡只描述「歌曲長什麼樣子」。什麼時候換段、fill 怎麼補音是上一層的事（讀時間的那一層）。
 */

/** 依 tick 把音符分組，回傳 [{ ticks, time, bar, beat, notes:[{midi, velocity}] }]（依 tick 排序） */
function groupByTick(notes, bars, ppq) {
  const map = new Map();
  for (const n of notes) {
    if (!map.has(n.ticks)) map.set(n.ticks, { ticks: n.ticks, time: n.time, notes: [] });
    map.get(n.ticks).notes.push({ midi: n.midi, velocity: n.velocity ?? 1 });
  }
  const steps = [...map.values()].sort((a, b) => a.ticks - b.ticks);
  let bi = 0;
  for (const st of steps) {
    while (bi + 1 < bars.length && bars[bi + 1].startTick <= st.ticks) bi++;
    st.bar = bars[bi].bar;
    st.beat = (st.ticks - bars[bi].startTick) / ppq;
  }
  return steps;
}

/**
 * @param {Object} chart  Tone.js MIDI JSON（對拍後）
 * @param {Object} form   analyze-drum-form --json 的輸出
 */
export function buildSongForm(chart, form) {
  const ppq = chart?.header?.ppq ?? form?.ppq ?? 480;
  const notes = (chart?.tracks ?? []).flatMap((t) => t.notes ?? []);
  if (!notes.length) throw new Error("譜面沒有音符");
  if (!Array.isArray(form?.bars) || !form.bars.length) throw new Error("form.json 缺少 bars（請用 analyze-drum-form --json 產生）");

  const bars = form.bars.map((b) => ({
    bar: b.bar,
    startTick: b.startTick,
    ticks: b.ticks,
    beats: b.beats,
    startSec: b.startSec,
    endSec: b.endSec,
    groove: b.groove,
    label: b.label,
  }));
  if (bars.some((b) => !Number.isFinite(b.startSec) || !Number.isFinite(b.startTick))) {
    throw new Error("form.json 的小節缺少 startSec / startTick（analyze-drum-form 需 1.0.1 以上）");
  }
  const notesInBars = (first, last) => {
    const t0 = bars[first - 1].startTick;
    const t1 = bars[last - 1].startTick + bars[last - 1].ticks;
    return notes.filter((n) => n.ticks >= t0 && n.ticks < t1);
  };

  // ── groove：代表小節 → 一擊一步 ──
  const grooves = {};
  for (const g of form.grooves ?? []) {
    const bar = bars[g.coreBar - 1];
    if (!bar) throw new Error(`groove ${g.name} 的代表小節 ${g.coreBar} 不存在`);
    const steps = groupByTick(notesInBars(g.coreBar, g.coreBar), bars, ppq);
    grooves[g.name] = { name: g.name, coreBar: g.coreBar, beats: bar.beats, steps };
  }

  // ── 段落：連續同 groove 的非 fill 小節合成一段；相鄰的 fill 小節合成一段 ──
  const sections = [];
  for (const b of bars) {
    const kind = b.label === "fill" ? "fill" : "groove";
    const last = sections[sections.length - 1];
    if (last && last.kind === kind && last.groove === b.groove) {
      last.endBar = b.bar;
      last.endSec = b.endSec;
    } else {
      sections.push({ kind, groove: b.groove, startBar: b.bar, endBar: b.bar, startSec: b.startSec, endSec: b.endSec });
    }
  }
  for (const s of sections) s.steps = groupByTick(notesInBars(s.startBar, s.endBar), bars, ppq);

  function sectionIndexAt(sec) {
    if (sec < sections[0].startSec) return -1;
    for (let i = sections.length - 1; i >= 0; i--) if (sec >= sections[i].startSec) return i;
    return -1;
  }

  return { ppq, bars, grooves, sections, sectionIndexAt };
}
