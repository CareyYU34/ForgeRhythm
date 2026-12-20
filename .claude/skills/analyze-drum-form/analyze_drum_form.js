#!/usr/bin/env node
// analyze_drum_form.js — 讀鼓譜（.mid 或歌曲模式的 chart.json），找出各段主 groove（頭到尾）與 fill 小節。
// 規則見同資料夾 SKILL.md「判斷規則」；不依賴任何套件（共用 ../../lib/smf.js 讀譜）。
// 給 chart.json 時秒數直接用譜面時間：對拍過的譜面＝影片時間，不用再加 --offset。
//
// 用法：node analyze_drum_form.js <file.mid|chart.json> [--offset 秒] [--grid] [--json 輸出路徑] [--keep-empty]

"use strict";
const fs = require("fs");
const { loadScore, drumNotes: drumNotes_, splitBars, expandEmptyBars, compressRanges } = require("../../lib/smf.js");

// ───────── 參數 ─────────
const args = process.argv.slice(2);
if (!args.length || args.includes("-h") || args.includes("--help")) {
  console.log("用法：node analyze_drum_form.js <file.mid|chart.json> [--offset 秒] [--grid] [--json out.json] [--keep-empty]");
  process.exit(args.length ? 0 : 1);
}
const midiPath = args[0];
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i < 0 ? dflt : args[i + 1];
};
const OFFSET = parseFloat(opt("--offset", "0")) || 0;
const SHOW_GRID = args.includes("--grid");
const JSON_OUT = opt("--json", null);
const KEEP_EMPTY = args.includes("--keep-empty");

// ───────── 可調參數 ─────────
const TUNING = {
  MIN_CORE: 3, // 連續完全相同 ≥3 小節 → 一個 groove 的「核心」
  RECUR_MIN: 2, // 已知 groove 再出現時，連續 ≥2 小節即可認定
  LATE_BEAT_FRAC: 0.625, // 小節後段：拍位 ≥ 每小節拍數 × 0.625（4/4 = 第 3 拍反拍之後）
  BIG_DIFF_FRAC: 0.5, // 差異數 ≥ groove 音數 × 0.5 → 大變化
  POS_RES: 12, // 每拍量化格數（12 同時容納 16 分音符與三連音）
};

// GM 打擊音高 → 樂器類別（同類視為同一個聲部比對）
const CLASS = {
  35: "Kick", 36: "Kick",
  37: "XStick", 38: "Snare", 40: "Snare", 39: "Clap",
  42: "HHclose", 44: "HHpedal", 46: "HHopen",
  41: "Tom", 43: "Tom", 45: "Tom", 47: "Tom", 48: "Tom", 50: "Tom",
  49: "Crash", 57: "Crash", 52: "China", 55: "Splash",
  51: "Ride", 59: "Ride", 53: "RideBell",
};
const cls = (p) => CLASS[p] || "P" + p;

// ───────── 讀譜（.mid 或 chart.json，共用 ../../lib/smf.js）─────────
const score = loadScore(midiPath);
const drumNotes = drumNotes_(score);
if (!drumNotes.length) throw new Error("譜裡沒有音符");
const tickToSec = score.tickToSec;
const tempos = score.tempos;

// ───────── 切小節 ─────────
const bars = splitBars(score, drumNotes);

// ───────── 空小節（MuseScore 的「%」反覆記號匯出時不會展開）─────────
const expanded = KEEP_EMPTY ? [] : expandEmptyBars(bars);

// ───────── 小節指紋 ─────────
for (const b of bars) {
  const set = new Set();
  for (const n of b.notes) {
    const pos = Math.round(((n.tick - b.start) / b.beatTicks) * TUNING.POS_RES);
    set.add(cls(n.pitch) + "@" + pos);
  }
  b.set = set;
  b.key = [...set].sort().join(",");
}
const diff = (a, b) => {
  const only = [];
  for (const x of a.set) if (!b.has(x)) only.push(x);
  for (const x of b) if (!a.set.has(x)) only.push(x);
  return only;
};
const lateOf = (b) => b.beats * TUNING.LATE_BEAT_FRAC * TUNING.POS_RES;
const hasLate = (b, d) => d.some((x) => +x.split("@")[1] >= lateOf(b));

// ───────── 1. 找 groove 核心 ─────────
const N = bars.length;
const runs = [];
for (let i = 0; i < N; ) {
  let j = i;
  while (j + 1 < N && bars[j + 1].key === bars[i].key) j++;
  if (bars[i].notes.length) runs.push({ s: i, e: j, key: bars[i].key });
  i = j + 1;
}
const grooveKeys = []; // 依出現順序 → A, B, C …
const cores = [];
for (const r of runs) if (r.e - r.s + 1 >= TUNING.MIN_CORE && !grooveKeys.includes(r.key)) grooveKeys.push(r.key);
for (const r of runs) {
  const len = r.e - r.s + 1, gi = grooveKeys.indexOf(r.key);
  if (gi >= 0 && len >= (len >= TUNING.MIN_CORE ? TUNING.MIN_CORE : TUNING.RECUR_MIN)) cores.push({ ...r, g: gi });
}
cores.sort((a, b) => a.s - b.s);
if (!cores.length) {
  console.log("找不到任何連續重複 ≥3 小節的節奏型，無法判斷主 groove。請用 --grid 人工看。");
  process.exit(0);
}
const gName = (g) => String.fromCharCode(65 + g);
const gSet = (g) => new Set(grooveKeys[g].split(","));

// ───────── 2. 每小節歸到哪一段（段落 = 一個 groove 從頭到尾）─────────
const owner = new Array(N).fill(-1); // groove index
const sectionStartBar = new Set();
// 第一個核心之前：前奏，歸第一個核心的 groove
for (let i = 0; i < cores[0].s; i++) owner[i] = cores[0].g;
for (let c = 0; c < cores.length; c++) {
  const P = cores[c], Nx = cores[c + 1];
  for (let i = P.s; i <= P.e; i++) owner[i] = P.g;
  if (!Nx) {
    for (let i = P.e + 1; i < N; i++) owner[i] = P.g;
    break;
  }
  if (P.g === Nx.g) {
    for (let i = P.e + 1; i < Nx.s; i++) owner[i] = P.g;
    continue;
  }
  // 不同 groove：交界 = 最早的 b，使 b..Nx.s-1 都「接近」下一段（差異小，且比上一段更像）。
  // 跟兩段都差很多的小節（大型過門）留在上一段的結尾。
  const sP = gSet(P.g), sN = gSet(Nx.g);
  let boundary = Nx.s;
  for (let b = Nx.s - 1; b > P.e; b--) {
    const dN = diff(bars[b], sN).length;
    if (dN < sN.size * TUNING.BIG_DIFF_FRAC && dN < diff(bars[b], sP).length) boundary = b;
    else break;
  }
  for (let i = P.e + 1; i < Nx.s; i++) owner[i] = i < boundary ? P.g : Nx.g;
  for (let i = boundary; i < Nx.s; i++) sectionStartBar.add(i);
}

// 段落列表
const sections = [];
for (let i = 0; i < N; i++) {
  const last = sections[sections.length - 1];
  if (last && last.g === owner[i]) last.e = i;
  else sections.push({ g: owner[i], s: i, e: i });
}

// ───────── 3. 每小節分類 ─────────
// groove / 段落開頭 / 點綴 / fill / 尾奏
const lastCoreEnd = cores[cores.length - 1].e;
const firstCoreStart = cores[0].s;
const sectionEnds = new Set(sections.map((s) => s.e));
const info = bars.map((b, i) => {
  const ref = gSet(owner[i]);
  const d = diff(b, ref);
  return { i, d, late: hasLate(b, d), big: d.length >= ref.size * TUNING.BIG_DIFF_FRAC };
});
const label = new Array(N).fill("groove");
for (const x of info) {
  const i = x.i;
  if (!x.d.length) continue;
  if (!bars[i].notes.length) { label[i] = "休止"; continue; }
  if (i > lastCoreEnd && sections[sections.length - 1].s <= i) {
    // 最後一段核心之後：音數明顯少 → 尾奏
    if (bars[i].notes.length < gSet(owner[i]).size * TUNING.BIG_DIFF_FRAC) { label[i] = "尾奏"; continue; }
  }
  if (sectionStartBar.has(i)) { label[i] = "段落開頭"; continue; }
  if (i === firstCoreStart - 1) { label[i] = "fill"; continue; } // 例外：前奏最後一小節
  if (x.late && (sectionEnds.has(i) || x.big)) label[i] = "fill";
  else label[i] = "點綴";
}
// 夾在 fill 旁、且後段有變化的小節併入同一個 fill；重複到收斂
for (let changed = true; changed; ) {
  changed = false;
  for (const x of info) {
    if (label[x.i] !== "點綴" || !x.late) continue;
    if (label[x.i - 1] === "fill" || label[x.i + 1] === "fill") { label[x.i] = "fill"; changed = true; }
  }
}

// ───────── 輸出 ─────────
const fmtT = (tick) => (tickToSec(tick) + OFFSET).toFixed(2);
const barT = (i) => fmtT(bars[i].start);
const barEndT = (i) => fmtT(bars[i].start + bars[i].len);
const range = (s, e) => (s === e ? `${s + 1}` : `${s + 1}–${e + 1}`);

function gridOf(set, beats) {
  const rows = {};
  const cells = beats * 4; // 16 分格（三連音四捨五入，僅供目視）
  for (const x of set) {
    const [c, pos] = x.split("@");
    rows[c] = rows[c] || Array(cells).fill(".");
    rows[c][Math.min(cells - 1, Math.round((+pos / TUNING.POS_RES) * 4))] = "o";
  }
  return Object.entries(rows).sort().map(([c, r]) => `${c.padEnd(8)} ${r.join("")}`);
}

console.log(`檔案：${midiPath}`);
console.log(`小節：${N}（${[...new Set(bars.map((b) => b.sig))].join(", ")}）  音符：${drumNotes.length}  tempo：${tempos.length > 6 ? `${tempos.length} 段（已對拍），${tempos[0].bpm.toFixed(1)} 起` : tempos.map((t) => t.bpm.toFixed(1)).join(" → ")} BPM${OFFSET ? `  時間已加 offset ${OFFSET}s` : ""}`);
if (expanded.length) console.log(`[注意] 中間有 ${expanded.length} 個空小節，已當作「反覆上一小節」補上：${compressRanges(expanded)}（不想補請加 --keep-empty）`);
console.log("");
console.log("== Groove ==");
grooveKeys.forEach((k, g) => {
  const secs = sections.filter((s) => s.g === g).map((s) => `${range(s.s, s.e)} 小節（${barT(s.s)}–${barEndT(s.e)}s）`);
  console.log(`Groove ${gName(g)}：${secs.join("、")}`);
  for (const line of gridOf(gSet(g), bars[cores.find((c) => c.g === g).s].beats)) console.log("    " + line);
});
console.log("");
console.log("== Fill ==");
const fills = blocks("fill");
if (!fills.length) console.log("（無）");
for (const f of fills) {
  const next = f.e + 1 < N ? `→ 接 ${f.e + 2} 小節（Groove ${gName(owner[f.e + 1])}${sectionStartBar.has(f.e + 1) || owner[f.e + 1] !== owner[f.s] ? "，換段" : ""}）` : "";
  console.log(`${range(f.s, f.e)} 小節（${barT(f.s)}–${barEndT(f.e)}s） ${next}`);
}
console.log("");
console.log("== 其他非 groove 小節 ==");
for (const kind of ["段落開頭", "點綴", "尾奏", "休止"]) {
  const bs = blocks(kind);
  if (bs.length) console.log(`${kind}：${bs.map((b) => range(b.s, b.e)).join("、")}`);
}

if (SHOW_GRID) {
  console.log("\n== 逐小節（相對所屬 groove 的差異）==");
  for (const x of info) {
    const b = bars[x.i];
    console.log(`${String(x.i + 1).padStart(3)} ${barT(x.i).padStart(6)}s  G${gName(owner[x.i])} ${label[x.i].padEnd(4)} diff=${x.d.length}${x.late ? " 後段" : ""}`);
    if (label[x.i] !== "groove") for (const line of gridOf(b.set, b.beats)) console.log("        " + line);
  }
}

if (JSON_OUT) {
  // JSON 的秒數取 4 位小數（畫面用的 barT 只有 2 位）；給程式用，例如歌曲地圖
  const sec4 = (tick) => +(tickToSec(tick) + OFFSET).toFixed(4);
  fs.writeFileSync(JSON_OUT, JSON.stringify({
    file: midiPath, offset: OFFSET, ppq: score.ppq, expandedEmptyBars: expanded,
    // coreBar：這個 groove 第一次「連續完全相同」的第一小節，可當它的代表小節
    grooves: grooveKeys.map((k, g) => ({ name: gName(g), coreBar: cores.find((c) => c.g === g).s + 1, hits: k.split(","), sections: sections.filter((s) => s.g === g).map((s) => ({ startBar: s.s + 1, endBar: s.e + 1, startSec: +barT(s.s), endSec: +barEndT(s.e) })) })),
    fills: fills.map((f) => ({ startBar: f.s + 1, endBar: f.e + 1, startSec: +barT(f.s), endSec: +barEndT(f.e) })),
    bars: info.map((x) => {
      const b = bars[x.i];
      return { bar: x.i + 1, startTick: b.start, ticks: b.len, beats: b.beats, startSec: sec4(b.start), endSec: sec4(b.start + b.len), groove: gName(owner[x.i]), label: label[x.i], diff: x.d };
    }),
  }, null, 2));
  console.log(`\n已寫出 ${JSON_OUT}`);
}

function blocks(kind) {
  const out = [];
  for (let i = 0; i < N; i++) {
    if (label[i] !== kind) continue;
    const last = out[out.length - 1];
    if (last && last.e === i - 1) last.e = i;
    else out.push({ s: i, e: i });
  }
  return out;
}
