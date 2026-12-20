#!/usr/bin/env python3
"""
add_drums.py — 把歌曲模式譜面（chart.json）的每顆音符合成成鼓聲，疊到原影片上。

音色對照（--map）：
  files  掃描樣本資料夾，檔名開頭的數字就是 MIDI 音高：
         「36_Kick.wav」→ 36；「41_43_Floor Tom.wav」→ 41 與 43。
         譜面用到、資料夾卻沒有的音高，改用相近的 GM 打擊音高（例如 45 低音 tom → 47），並列出來。
  app    Forge Rhythm 專案專用：讀 src/audioEngine.js 的 SOUND_LIBRARY + MIDI_TO_SOUND_ID，
         含 rate（變調），聽到的就是歌曲模式會發的聲音；App 沒有的音高略過。
  auto（預設）從歌曲資料夾或目前資料夾往上找得到 src/audioEngine.js 就用 app，否則用 files。

樣本資料夾（--sounds-dir）預設：專案的 assets/sounds/，否則歌曲資料夾裡的 sounds/。

鼓軌峰值超過上限時會自動整體降音量，不會削波爆音。

需要：ffmpeg、ffprobe、numpy（任何有 numpy 的 python）。
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile
import wave

import numpy as np

SR = 48000  # 影片常見取樣率；鼓聲樣本都轉成這個
PEAK_LIMIT = 0.98  # 鼓軌峰值上限，超過就整體縮小

AUDIO_EXT = (".wav", ".mp3", ".ogg", ".flac", ".aif", ".aiff", ".m4a")

# 資料夾裡沒有某個音高時，依序試這些相近的 GM 打擊音高
GM_FALLBACK = {
    35: [36], 36: [35],
    37: [38, 40], 38: [40], 39: [38, 40], 40: [38],
    41: [43, 45], 43: [41, 45], 45: [47, 43], 47: [45, 48], 48: [50, 47], 50: [48, 47],
    42: [44, 46], 44: [42], 46: [42],
    49: [57, 55, 52], 57: [49, 55, 52], 52: [49, 57], 55: [49, 57],
    51: [59, 53], 59: [51, 53], 53: [51, 59],
    54: [42], 56: [37], 69: [42], 70: [42],
}


def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        sys.stderr.write(p.stderr)
        raise SystemExit(f"command failed ({p.returncode}): {' '.join(cmd)}")
    return p


def resample_to_48k_stereo(src, dst):
    run(["ffmpeg", "-y", "-v", "error", "-i", src,
         "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s16le", dst])


def read_wav_stereo(path):
    with wave.open(path, "rb") as w:
        assert w.getframerate() == SR and w.getnchannels() == 2 and w.getsampwidth() == 2
        raw = w.readframes(w.getnframes())
    a = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    return a.reshape(-1, 2)


def collect_notes(chart):
    notes = []
    if isinstance(chart.get("tracks"), list):
        for tr in chart["tracks"]:
            notes += tr.get("notes", []) or []
    elif isinstance(chart.get("notes"), list):
        notes = chart["notes"]
    notes = [n for n in notes
             if isinstance(n.get("time"), (int, float))
             and isinstance(n.get("midi"), (int, float))]
    notes.sort(key=lambda n: n["time"])
    return notes


def apply_time_shift(notes, offset, anchor_first):
    """Shift every onset along the timeline so the chart lines up with the video.

    The chart's t=0 is the MIDI's origin, not the video's — a song has a lead-in,
    and the MIDI may have been authored against a differently-trimmed cut. Either
    lever produces a single constant delta added to every onset:

      --offset S       add S seconds to every onset (S may be negative).
      --anchor-first S make the EARLIEST onset land at video time S; every other
                       onset moves by the same delta. This is the "mark where the
                       first drum should sound" workflow: read that timestamp off
                       the video, pass it here, done.

    Onsets pushed before 0 are dropped (they'd fall before the video starts).
    Returns (shifted_notes, delta, dropped).
    """
    if not notes:
        return notes, 0.0, 0
    if anchor_first is not None:
        delta = anchor_first - notes[0]["time"]
    else:
        delta = offset or 0.0
    if delta == 0.0:
        return notes, 0.0, 0
    out = []
    dropped = 0
    for n in notes:
        t = n["time"] + delta
        if t < 0:
            dropped += 1
            continue
        m = dict(n)
        m["time"] = t
        out.append(m)
    return out, delta, dropped


def build_drum_track(notes, samples, hit_gain, uniform, tmpdir):
    if not notes:
        raise SystemExit("chart has no usable notes")
    last_time = notes[-1]["time"]
    max_tail = max(len(s) for s in samples.values())
    total = int(np.ceil(last_time * SR)) + max_tail + SR  # +1s safety tail
    buf = np.zeros((total, 2), dtype=np.float32)

    placed = 0
    skipped = 0
    for n in notes:
        s = samples.get(int(n["midi"]))
        if s is None:
            skipped += 1
            continue
        start = int(round(n["time"] * SR))
        vel = 1.0 if uniform else float(n.get("velocity", 1.0))
        buf[start:start + len(s)] += s * (hit_gain * vel)
        placed += 1

    peak = float(np.max(np.abs(buf))) if buf.size else 0.0
    if peak > PEAK_LIMIT:  # 疊太多會削波：整體降音量，而不是硬切
        buf *= PEAK_LIMIT / peak
    np.clip(buf, -1.0, 1.0, out=buf)

    out = os.path.join(tmpdir, "drums.wav")
    i16 = (buf * 32767.0).astype("<i2")
    with wave.open(out, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(i16.tobytes())
    return out, placed, skipped, peak, last_time


def mux(video, drums, output, drums_gain, drums_only):
    if drums_only:
        # Replace the audio entirely with the drum track.
        run(["ffmpeg", "-y", "-v", "error", "-stats",
             "-i", video, "-i", drums,
             "-filter_complex", f"[1:a]volume={drums_gain},alimiter=limit=0.95[aout]",
             "-map", "0:v", "-map", "[aout]",
             "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
             "-shortest", output])
    else:
        run(["ffmpeg", "-y", "-v", "error", "-stats",
             "-i", video, "-i", drums,
             "-filter_complex",
             "[0:a]volume=1.0[a0];"
             f"[1:a]volume={drums_gain}[a1];"
             "[a0][a1]amix=inputs=2:duration=first:normalize=0[m];"
             "[m]alimiter=limit=0.95[aout]",
             "-map", "0:v", "-map", "[aout]",
             "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
             output])


def scan_sounds(folder):
    """{midi: (檔名, 1.0)}：檔名開頭以底線分隔的數字都算（41_43_Floor Tom.wav → 41、43）。同音高多個檔取排序第一個。"""
    import re
    out = {}
    for f in sorted(os.listdir(folder)):
        if not f.lower().endswith(AUDIO_EXT):
            continue
        m = re.match(r"^(\d+(?:_\d+)*)_", f)
        if not m:
            continue
        for p in m.group(1).split("_"):
            out.setdefault(int(p), (f, 1.0))
    return out


def fill_fallbacks(sample_map, needed):
    """譜面需要但沒有樣本的音高，借用相近音高的樣本。回傳 {缺的音高: 借用的音高}。"""
    borrowed = {}
    for p in sorted(needed - set(sample_map)):
        for alt in GM_FALLBACK.get(p, []):
            if alt in sample_map:
                sample_map[p] = sample_map[alt]
                borrowed[p] = alt
                break
    return borrowed


def find_project(*starts):
    """往上找含 src/audioEngine.js 的資料夾（Forge Rhythm 專案根目錄）。"""
    for start in starts:
        d = os.path.abspath(start)
        while True:
            if os.path.exists(os.path.join(d, "src", "audioEngine.js")):
                return d
            parent = os.path.dirname(d)
            if parent == d:
                break
            d = parent
    return None


def load_app_map(proj):
    """回傳 None 表示找不到 audioEngine.js。
    讀 src/audioEngine.js 的 SOUND_LIBRARY + MIDI_TO_SOUND_ID → {midi: (取樣檔名, rate)}，與 App 實際發聲一致。"""
    import re
    f = os.path.join(proj, "src", "audioEngine.js")
    if not os.path.exists(f):
        return None
    js = open(f, encoding="utf-8").read()
    lib = js[js.index("SOUND_LIBRARY = ["):]
    lib = lib[: lib.index("];")]
    urls = {}
    for entry in re.findall(r"\{[^{}]*\}", lib):
        i, u = re.search(r'id:\s*"([^"]+)"', entry), re.search(r'url:\s*"[^"]*/([^"/]+)"', entry)
        r = re.search(r"rate:\s*([0-9.]+)", entry)
        if i and u:
            urls[i.group(1)] = (u.group(1), float(r.group(1)) if r else 1.0)
    tbl = js[js.index("MIDI_TO_SOUND_ID = {"):]
    tbl = tbl[: tbl.index("};")]
    return {int(m): urls[i] for m, i in re.findall(r'(\d+):\s*"([^"]+)"', tbl) if i in urls}


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("song_dir", help="folder containing chart.json and video.mp4")
    ap.add_argument("--video", default="video.mp4", help="video filename inside song_dir")
    ap.add_argument("--chart", default="chart.json", help="chart filename inside song_dir")
    ap.add_argument("--output", default=None,
                    help="output path (default: <song_dir>/video_with_drums.mp4)")
    ap.add_argument("--sounds-dir", default=None,
                    help="樣本資料夾（預設：專案的 assets/sounds/，否則 <歌曲資料夾>/sounds/）")
    ap.add_argument("--drum-gain", type=float, default=1.15,
                    help="drum bus volume when mixed over the song (default 1.15)")
    ap.add_argument("--hit-gain", type=float, default=0.9,
                    help="per-hit gain before summing/clipping (default 0.9)")
    ap.add_argument("--offset", type=float, default=0.0,
                    help="shift every onset by this many seconds (may be negative) "
                         "to align the chart with the video")
    ap.add_argument("--anchor-first", type=float, default=None,
                    help="video time (s) where the FIRST drum hit should land; shifts "
                         "the whole chart so its earliest onset sits there "
                         "(overrides --offset)")
    ap.add_argument("--uniform", action="store_true",
                    help="ignore note velocity; every hit at full strength")
    ap.add_argument("--drums-only", action="store_true",
                    help="output the drum track alone (mute the original song)")
    ap.add_argument("--map", choices=("auto", "app", "files", "gm"), default="auto",
                    help="auto（預設）／app＝Forge Rhythm 的 audioEngine.js 對照表／files＝依樣本檔名開頭的音高（gm 同 files）")
    ap.add_argument("--app-map", action="store_true", help=argparse.SUPPRESS)  # 舊參數，等同 --map app
    args = ap.parse_args()

    video = os.path.join(args.song_dir, args.video)
    chart_path = os.path.join(args.song_dir, args.chart)
    output = args.output or os.path.join(args.song_dir, "video_with_drums.mp4")

    proj = find_project(args.song_dir, os.getcwd())
    mode = "app" if args.app_map else ("files" if args.map == "gm" else args.map)
    if mode == "auto":
        mode = "app" if proj else "files"
    if mode == "app" and not proj:
        raise SystemExit("--map app 需要在 Forge Rhythm 專案裡（找不到 src/audioEngine.js）；改用 --map files")
    sounds_dir = args.sounds_dir or (os.path.join(proj, "assets", "sounds") if proj
                                     else os.path.join(args.song_dir, "sounds"))
    if not os.path.isdir(sounds_dir):
        raise SystemExit(f"找不到樣本資料夾：{sounds_dir}\n用 --sounds-dir 指定，檔名開頭寫 MIDI 音高，例如 36_Kick.wav、38_Snare.wav")
    for p in (video, chart_path):
        if not os.path.exists(p):
            raise SystemExit(f"找不到：{p}")

    chart = json.load(open(chart_path, encoding="utf-8"))
    notes = collect_notes(chart)

    if notes:
        first_before = notes[0]["time"]
        notes, delta, dropped = apply_time_shift(notes, args.offset, args.anchor_first)
        if delta:
            print(f"time-shift: delta={delta:+.3f}s "
                  f"(first onset {first_before:.3f}s -> {notes[0]['time']:.3f}s"
                  f"{f', dropped {dropped} onset(s) before 0' if dropped else ''})")

    with tempfile.TemporaryDirectory() as tmp:
        samples = {}
        needed = {int(n["midi"]) for n in notes}
        if mode == "app":
            sample_map = load_app_map(proj)
            borrowed = {}
        else:
            sample_map = scan_sounds(sounds_dir)
            borrowed = fill_fallbacks(sample_map, needed)
        missing = sorted(needed - set(sample_map))
        print(f"對照表：{mode}（{sounds_dir}），{len(sample_map)} 個音高；譜面裡沒有聲音的音高：{missing or '無'}")
        if borrowed:
            print("借用相近音高的樣本：" + "  ".join(f"{p}←{alt}" for p, alt in borrowed.items()))
        sample_map = {m: e for m, e in sample_map.items() if m in needed}
        for midi, entry in sample_map.items():
            fname, rate = entry if isinstance(entry, tuple) else (entry, 1.0)
            src = os.path.join(sounds_dir, fname)
            if not os.path.exists(src):
                raise SystemExit(f"drum sample missing: {src}")
            dst = os.path.join(tmp, f"s{midi}.wav")
            resample_to_48k_stereo(src, dst)
            samples[midi] = read_wav_stereo(dst)
            if rate != 1.0:  # 同 Web Audio playbackRate：變調也變長度
                s = samples[midi]
                pos = np.arange(0, len(s) - 1, rate)
                samples[midi] = np.stack([np.interp(pos, np.arange(len(s)), s[:, c]) for c in range(s.shape[1])], 1).astype(s.dtype)

        drums, placed, skipped, peak, last_time = build_drum_track(
            notes, samples, args.hit_gain, args.uniform, tmp)

        print(f"音符 {len(notes)}：合成 {placed}，略過（沒有對照）{skipped}；最後一顆 {last_time:.2f}s")
        if peak > PEAK_LIMIT:
            print(f"鼓軌峰值 {peak:.2f} 超過 {PEAK_LIMIT}，已整體降 {20 * np.log10(peak / PEAK_LIMIT):.1f} dB 避免爆音"
                  f"（要更大聲改 --drum-gain）")

        mux(video, drums, output, args.drum_gain, args.drums_only)

    print(f"已寫入 {output}")


if __name__ == "__main__":
    main()
