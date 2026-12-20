#!/usr/bin/env node
// midi_to_chart.js — 鼓組 MIDI（.mid）→ 歌曲模式用的 chart.json（Tone.js MIDI JSON 格式）。
// 不依賴任何套件（共用 ../../lib/smf.js 解析）。
//
// 做的事：
//   1. 只留鼓（第 10 軌）；沒有第 10 軌就全留。--all 保留所有軌。
//   2. 把 MuseScore「%」反覆記號留下的空小節補成前一小節（--keep-empty 關掉）。
//   3. 依 tempo map 算出每個音符的秒數，輸出 Tone.js 同款 JSON（chartLoader.js 直接讀）。
//   4. 回報：小節數、拍號、速度、音高分布，以及 App 對照表（src/audioEngine.js）沒有的音高。
//
// 用法：node midi_to_chart.js <in.mid> [out.json] [--keep-empty] [--all] [--force]
//   out.json 預設 = MIDI 同資料夾的 chart.json；已存在時不覆蓋，要加 --force。

"use strict";
const fs = require("fs");
const path = require("path");
const { DRUM_CH, parseSmf, splitBars, expandEmptyBars, compressRanges, noteName } = require("../../lib/smf.js");

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const pos = args.filter((a) => !a.startsWith("--"));
if (!pos.length || flags.has("--help") || flags.has("-h")) {
  console.log("用法：node midi_to_chart.js <in.mid> [out.json] [--keep-empty] [--all] [--force]");
  process.exit(pos.length ? 0 : 1);
}
const inPath = path.resolve(pos[0]);
const outPath = path.resolve(pos[1] || path.join(path.dirname(inPath), "chart.json"));
if (fs.existsSync(outPath) && !flags.has("--force")) {
  console.error(`停止：${outPath} 已存在（可能是對拍過的譜面）。確定要覆蓋請加 --force，或指定別的輸出檔。`);
  process.exit(1);
}

const score = parseSmf(fs.readFileSync(inPath));
const { ppq } = score;

// 1. 選音符（記住來自哪一軌，補小節時複本跟著原軌）
const hasDrumCh = score.tracks.some((t) => t.notes.some((n) => n.ch === DRUM_CH));
const keepAll = flags.has("--all") || !hasDrumCh;
const picked = [];
score.tracks.forEach((t, ti) => {
  for (const n of t.notes) if (keepAll || n.ch === DRUM_CH) picked.push({ ...n, ti });
});
if (!picked.length) {
  console.error("MIDI 裡沒有音符");
  process.exit(1);
}
picked.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);

// 2. 補空小節
const bars = splitBars(score, picked);
const filled = flags.has("--keep-empty") ? [] : expandEmptyBars(bars);
const notes = bars.flatMap((b) => b.notes);

// 3. 組 Tone.js JSON
const sec = (tick) => +score.tickToSec(tick).toFixed(9);
const sigMeasures = (tick) => {
  let m = 0;
  for (const b of bars) if (b.start < tick) m++;
  return m;
};
const lastBar = bars[bars.length - 1];
const endTick = Math.max(score.eotTick, lastBar.start + lastBar.len);
const tracks = score.tracks
  .map((t, ti) => {
    const ns = notes.filter((n) => n.ti === ti);
    if (!ns.length) return null;
    const ch = ns[0].ch;
    return {
      channel: ch,
      controlChanges: {},
      pitchBends: [],
      instrument: ch === DRUM_CH
        ? { family: "drums", number: t.program, name: "standard kit", percussion: true }
        : { family: "unknown", number: t.program, name: "" },
      name: t.name,
      notes: ns.map((n) => ({
        duration: +(score.tickToSec(n.tick + n.durTicks) - score.tickToSec(n.tick)).toFixed(9),
        durationTicks: n.durTicks,
        midi: n.pitch,
        name: noteName(n.pitch),
        ticks: n.tick,
        time: sec(n.tick),
        velocity: n.vel,
      })),
      endOfTrackTicks: endTick,
    };
  })
  .filter(Boolean);

const chart = {
  header: {
    keySignatures: [],
    meta: [],
    name: path.basename(inPath, path.extname(inPath)),
    ppq,
    tempos: score.tempos.map((t) => ({ bpm: +t.bpm.toFixed(6), ticks: t.tick, time: +t.time.toFixed(9) })),
    timeSignatures: score.sigs.map((s) => ({ measures: sigMeasures(s.tick), ticks: s.tick, timeSignature: [s.num, s.den] })),
  },
  tracks,
};
fs.writeFileSync(outPath, JSON.stringify(chart, null, 2));

// 4. 報告
const hist = {};
for (const n of notes) hist[n.pitch] = (hist[n.pitch] || 0) + 1;
const sigList = [...new Set(score.sigs.map((s) => `${s.num}/${s.den}`))].join(", ");
const bpms = score.tempos.map((t) => t.bpm.toFixed(1));
console.log(`輸入：${inPath}`);
console.log(`輸出：${outPath}`);
console.log(`小節：${bars.length}（${sigList}）  ppq：${ppq}  速度：${bpms.length > 6 ? `${bpms.length} 段，${bpms[0]} 起` : bpms.join(" → ")} BPM`);
console.log(`音符：${notes.length}（${keepAll ? (hasDrumCh ? "所有軌" : "沒有第 10 軌，取全部") : "只取第 10 軌鼓組"}）`);
if (filled.length) {
  console.log(`[注意] 中間有 ${filled.length} 個空小節，已當作「反覆上一小節」（MuseScore %）補上：${compressRanges(filled)}`);
  console.log("       如果那幾小節原本就是休止，改用 --keep-empty 重轉。");
}
console.log("音高分布：" + Object.entries(hist).map(([p, c]) => `${p}×${c}`).join("  "));

// App 對照表：往上找 src/audioEngine.js，列出 App 不會發聲的音高
const appMap = findAppMap(path.dirname(outPath)) || findAppMap(process.cwd());
if (appMap) {
  const missing = Object.keys(hist).filter((p) => !(p in appMap));
  console.log(missing.length
    ? `[注意] App 對照表（MIDI_TO_SOUND_ID）沒有這些音高，歌曲模式打到時不會響：${missing.map((p) => `${p}×${hist[p]}`).join("  ")}`
    : "App 對照表涵蓋全部音高。");
}

function findAppMap(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    const f = path.join(d, "src", "audioEngine.js");
    if (fs.existsSync(f)) {
      const js = fs.readFileSync(f, "utf8");
      const i = js.indexOf("MIDI_TO_SOUND_ID = {");
      if (i < 0) return null;
      const tbl = js.slice(i, js.indexOf("};", i));
      return Object.fromEntries([...tbl.matchAll(/(\d+):\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
    }
    if (path.dirname(d) === d) return null;
  }
}
