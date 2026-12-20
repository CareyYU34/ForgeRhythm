#!/usr/bin/env python3
"""
add_drums.py — 把歌曲模式譜面（chart.json）的每顆音符合成成鼓聲，疊到原影片上。

音色對照（--map）：
  app（預設）讀 src/audioEngine.js 的 SOUND_LIBRARY + MIDI_TO_SOUND_ID，
              含 rate（變調），聽到的就是歌曲模式會發的聲音；App 沒有的音高略過。
              找不到 audioEngine.js（在別的專案用）時自動改用 gm。
  gm          用下方 DEFAULT_MAP（GM 打擊音高 → assets/sounds/ 檔名）。

鼓軌峰值超過上限時會自動整體降音量，不會削波爆音。

需要：ffmpeg、ffprobe、numpy（py 或 ~/.venvs/forge-audio 的 python 都可以）。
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

# --map gm：GM 打擊音高 → --sounds-dir 裡的檔名
DEFAULT_MAP = {
    36: "36_Standard Kick 3.wav",  # kick
    38: "38_Standard Snare 1_v1.wav",  # snare
    42: "42_Hi-Hat Closed Soft.wav",  # hihat
    # GM 其餘打擊音高，對到 assets/sounds/ 現有樣本
    35: "35_Standard Kick 2.wav",  # acoustic kick
    37: "37_Cross-stick.wav",
    41: "41_43_Floor Tom.wav",
    43: "41_43_Floor Tom.wav",
    44: "44_Hi-Hat Pedal.wav",
    46: "46_Hi-Hat Open.wav",
    45: "47_Tom 2.wav",
    47: "47_Tom 2.wav",
    48: "48_Standard Tom 2.wav",
    50: "50_Tom 2.wav",
    49: "49_57_Crash Cymbal.wav",
    52: "52_Chinese Cymbal.wav",
    57: "49_57_Crash Cymbal.wav",
    51: "51_59_Ride Cymbal.wav",
    59: "51_59_Ride Cymbal.wav",
    53: "53_Ride Bell.wav",
    55: "55_Splash Cymbal.wav",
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
    here = os.path.dirname(os.path.abspath(__file__))
    proj_default = os.path.abspath(os.path.join(here, "..", "..", ".."))

    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("song_dir", help="folder containing chart.json and video.mp4")
    ap.add_argument("--video", default="video.mp4", help="video filename inside song_dir")
    ap.add_argument("--chart", default="chart.json", help="chart filename inside song_dir")
    ap.add_argument("--output", default=None,
                    help="output path (default: <song_dir>/video_with_drums.mp4)")
    ap.add_argument("--sounds-dir",
                    default=os.path.join(proj_default, "assets", "sounds"),
                    help="folder holding the drum sample wavs")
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
    ap.add_argument("--map", choices=("app", "gm"), default="app",
                    help="app（預設）＝照 src/audioEngine.js 的對照表與 rate；gm＝用腳本內的 DEFAULT_MAP")
    ap.add_argument("--app-map", action="store_true", help=argparse.SUPPRESS)  # 舊參數，等同 --map app
    args = ap.parse_args()

    video = os.path.join(args.song_dir, args.video)
    chart_path = os.path.join(args.song_dir, args.chart)
    output = args.output or os.path.join(args.song_dir, "video_with_drums.mp4")

    for p in (video, chart_path, args.sounds_dir):
        if not os.path.exists(p):
            raise SystemExit(f"not found: {p}")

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
        sample_map = load_app_map(proj_default) if args.map == "app" else None
        if sample_map is None:
            if args.map == "app":
                print("找不到 src/audioEngine.js，改用 --map gm")
            sample_map = DEFAULT_MAP
        missing = sorted({int(n["midi"]) for n in notes} - set(sample_map))
        print(f"對照表：{'app' if sample_map is not DEFAULT_MAP else 'gm'}，{len(sample_map)} 個音高；"
              f"譜面裡沒有聲音的音高：{missing or '無'}")
        sample_map = {m: e for m, e in sample_map.items() if m in {int(n['midi']) for n in notes}}
        for midi, entry in sample_map.items():
            fname, rate = entry if isinstance(entry, tuple) else (entry, 1.0)
            src = os.path.join(args.sounds_dir, fname)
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
