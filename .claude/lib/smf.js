// smf.js — 歌曲鼓譜共用工具（不依賴任何套件）
//   - parseSmf(buf)        解析 Standard MIDI File（.mid）
//   - fromToneJson(json)   讀 Tone.js 格式的 chart.json（App 用的譜面）
//   - loadScore(path)      依副檔名自動選上面其中一個
//   - splitBars / expandEmptyBars  切小節、補 MuseScore「%」反覆記號留下的空小節
//
// 兩種來源都轉成同一個內部格式：
//   { ppq, tempos:[{tick,bpm,time}], sigs:[{tick,num,den}], tracks:[{name,channel,program,notes}], eotTick }
//   note = { tick, pitch, vel(0–1), ch, durTicks }
// tempos 一定從 tick 0 開始且帶 time（秒）：chart.json 對拍後的 time 是影片時間，要沿用不能重算。
//
// 使用者：analyze-drum-form/analyze_drum_form.js、midi-to-song-chart/midi_to_chart.js

"use strict";
const fs = require("fs");

const DRUM_CH = 9; // GM 第 10 軌

function parseSmf(buf) {
  let p = 0;
  const u32 = () => ((buf[p++] << 24) | (buf[p++] << 16) | (buf[p++] << 8) | buf[p++]) >>> 0;
  const u16 = () => (buf[p++] << 8) | buf[p++];
  const vlq = () => {
    let v = 0, b;
    do { b = buf[p++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80);
    return v;
  };
  if (buf.toString("ascii", 0, 4) !== "MThd") throw new Error("不是 MIDI 檔（缺 MThd）");
  p = 4;
  const hlen = u32();
  u16(); // format
  const ntrk = u16();
  const div = u16();
  if (div & 0x8000) throw new Error("不支援 SMPTE 時基");
  p = 8 + hlen;

  const tempos = [], sigs = [], tracks = [];
  let eotTick = 0;
  for (let t = 0; t < ntrk && p < buf.length; t++) {
    if (buf.toString("ascii", p, p + 4) !== "MTrk") throw new Error(`第 ${t + 1} 軌格式錯誤（缺 MTrk）`);
    p += 4;
    const len = u32(), end = p + len;
    const tr = { name: "", channel: null, program: 0, notes: [] };
    const open = new Map(); // "ch:pitch" → 還沒收到 note-off 的音符（先進先出）
    let tick = 0, status = 0;
    while (p < end) {
      tick += vlq();
      let b = buf[p];
      if (b & 0x80) { status = b; p++; }
      const type = status & 0xf0, ch = status & 0x0f;
      if (status === 0xff) {
        const mt = buf[p++], ml = vlq(), d = buf.slice(p, p + ml);
        p += ml;
        if (mt === 0x51) tempos.push({ tick, bpm: 60e6 / ((d[0] << 16) | (d[1] << 8) | d[2]) });
        else if (mt === 0x58) sigs.push({ tick, num: d[0], den: 1 << d[1] });
        else if (mt === 0x03 && !tr.name) tr.name = d.toString("utf8");
        else if (mt === 0x2f) eotTick = Math.max(eotTick, tick);
      } else if (status === 0xf0 || status === 0xf7) {
        p += vlq();
      } else if (type === 0x90 || type === 0x80) {
        const pitch = buf[p++], vel = buf[p++];
        const key = ch + ":" + pitch;
        if (type === 0x90 && vel > 0) {
          const n = { tick, pitch, vel: vel / 127, ch, durTicks: 0 };
          tr.notes.push(n);
          if (tr.channel === null) tr.channel = ch;
          if (!open.has(key)) open.set(key, []);
          open.get(key).push(n);
        } else {
          const q = open.get(key);
          if (q && q.length) { const n = q.shift(); n.durTicks = tick - n.tick; }
        }
      } else if (type === 0xc0) { tr.program = buf[p++]; }
      else if (type === 0xd0) p += 1;
      else p += 2;
    }
    p = end;
    tracks.push(tr);
  }
  return finish({ ppq: div, tempos, sigs, tracks, eotTick });
}

function fromToneJson(json) {
  const h = json.header || {};
  const ppq = Number.isFinite(h.ppq) ? h.ppq : 480;
  const tempos = (h.tempos || []).filter((t) => t.bpm > 0)
    .map((t) => ({ tick: t.ticks || 0, bpm: t.bpm, time: Number.isFinite(t.time) ? t.time : undefined }));
  const sigs = (h.timeSignatures || []).map((s) => ({ tick: s.ticks || 0, num: s.timeSignature[0], den: s.timeSignature[1] }));
  const srcTracks = Array.isArray(json.tracks) ? json.tracks : [{ notes: json.notes || [] }];
  let eotTick = 0;
  const tracks = srcTracks.map((t) => {
    eotTick = Math.max(eotTick, t.endOfTrackTicks || 0);
    const ch = Number.isFinite(t.channel) ? t.channel : (t.instrument?.percussion || t.instrument?.family === "drums" ? DRUM_CH : 0);
    return {
      name: t.name || "", channel: ch, program: t.instrument?.number || 0,
      notes: (t.notes || []).filter((n) => Number.isFinite(n.ticks) && Number.isFinite(n.midi))
        .map((n) => ({ tick: n.ticks, pitch: n.midi, vel: Number.isFinite(n.velocity) ? n.velocity : 1, ch, durTicks: n.durationTicks || 0, time: n.time })),
    };
  });
  return finish({ ppq, tempos, sigs, tracks, eotTick });
}

// 排序、補 tick 0 的預設速度與拍號、算出每段速度的起始秒數
function finish(score) {
  const byTick = (a, b) => a.tick - b.tick;
  score.tempos.sort(byTick);
  score.sigs.sort(byTick);
  for (const t of score.tracks) t.notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
  if (!score.tempos.length || score.tempos[0].tick > 0) score.tempos.unshift({ tick: 0, bpm: 120, time: 0 });
  if (!score.sigs.length || score.sigs[0].tick > 0) score.sigs.unshift({ tick: 0, num: 4, den: 4 });
  // 同一 tick 多筆只留最後一筆
  score.tempos = score.tempos.filter((t, i, a) => !(a[i + 1] && a[i + 1].tick === t.tick));
  score.sigs = score.sigs.filter((s, i, a) => !(a[i + 1] && a[i + 1].tick === s.tick));
  const tp = score.tempos;
  if (!Number.isFinite(tp[0].time)) tp[0].time = 0;
  for (let i = 1; i < tp.length; i++) {
    if (!Number.isFinite(tp[i].time)) tp[i].time = tp[i - 1].time + ((tp[i].tick - tp[i - 1].tick) / score.ppq) * (60 / tp[i - 1].bpm);
  }
  score.tickToSec = (tick) => {
    let i = 0;
    while (i + 1 < tp.length && tp[i + 1].tick <= tick) i++;
    return tp[i].time + ((tick - tp[i].tick) / score.ppq) * (60 / tp[i].bpm);
  };
  return score;
}

function loadScore(file) {
  const buf = fs.readFileSync(file);
  if (/\.json$/i.test(file)) return fromToneJson(JSON.parse(buf.toString("utf8")));
  return parseSmf(buf);
}

// 鼓的音符：有第 10 軌就只取第 10 軌，否則全部
function drumNotes(score) {
  const all = score.tracks.flatMap((t) => t.notes);
  const drums = all.filter((n) => n.ch === DRUM_CH);
  return (drums.length ? drums : all).sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

// 依拍號切小節，涵蓋到 lastTick 為止。bar = {start, len, beats, beatTicks, sig, notes:[]}
function splitBars(score, notes, lastTick = notes.length ? notes[notes.length - 1].tick : 0) {
  const bars = [];
  let tick = 0, si = 0;
  while (tick <= lastTick) {
    while (si + 1 < score.sigs.length && score.sigs[si + 1].tick <= tick) si++;
    const s = score.sigs[si];
    const beatTicks = (score.ppq * 4) / s.den;
    bars.push({ start: tick, len: beatTicks * s.num, beats: s.num, beatTicks, sig: `${s.num}/${s.den}`, notes: [] });
    tick += beatTicks * s.num;
  }
  let bi = 0;
  for (const n of notes) {
    while (bi + 1 < bars.length && bars[bi + 1].start <= n.tick) bi++;
    bars[bi].notes.push(n);
  }
  return bars;
}

// MuseScore 匯出 MIDI 不會展開「反覆上一小節」記號（%），那些小節會是空的。
// 把第一個與最後一個有音符的小節之間的空小節，換成前一小節的複本（連續的 % 會一路複製下去）。
// 回傳補上的小節號（從 1 起算）。
function expandEmptyBars(bars) {
  const filled = [];
  const first = bars.findIndex((b) => b.notes.length);
  const last = bars.length - 1 - [...bars].reverse().findIndex((b) => b.notes.length);
  if (first < 0) return filled;
  for (let i = first + 1; i < last; i++) {
    if (bars[i].notes.length) continue;
    const prev = bars[i - 1];
    if (prev.len !== bars[i].len) continue; // 拍號不同就不猜
    bars[i].notes = prev.notes.map((n) => ({ ...n, tick: n.tick - prev.start + bars[i].start, time: undefined }));
    filled.push(i + 1);
  }
  return filled;
}

// [6,7,8,12] → "6–8、12"
function compressRanges(list) {
  const out = [];
  for (const n of list) {
    const last = out[out.length - 1];
    if (last && last[1] === n - 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join("、");
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const noteName = (midi) => NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);

module.exports = { DRUM_CH, parseSmf, fromToneJson, loadScore, drumNotes, splitBars, expandEmptyBars, compressRanges, noteName };
