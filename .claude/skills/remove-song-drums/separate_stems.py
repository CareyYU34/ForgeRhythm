#!/usr/bin/env python3
"""
separate_stems.py — 用 Demucs 把歌曲的某一軌（預設：鼓）濾掉或單獨抽出，接回原影片。

流程：
  1. ffmpeg 從影片抽音訊 → mix.wav（44.1kHz 立體聲）
  2. Demucs `--two-stems <stem>` 拆成 <stem>.wav 與 no_<stem>.wav（快取，重跑不重算）
  3. ffmpeg 把選好的那軌接回原畫面（畫面直接複製，不重新編碼；音訊 AAC 192k）
     輸入只有音訊（mp3/wav…）時改輸出 wav。
  4. 印出以該軌為主的時段（1 秒解析度），方便判斷哪段殘留風險高

輸出（預設放在輸入檔的資料夾）：
  --mode remove   → video_no<stem>.mp4   （例：video_nodrums.mp4）
  --mode isolate  → video_<stem>only.mp4 （例：video_drumsonly.mp4）
  檔名開頭取輸入檔名（video.mp4 → video_…；song.mp3 → song_…wav）

分離、快取、接回影片都在 ../../lib/stems.py（align-song-chart 共用同一份快取）。
需要：ffmpeg、demucs、soundfile、numpy（用裝了這些套件的 python 執行，見 plugin 的 README.md）。
"""

import argparse
import os
import shutil
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "lib"))
import stems  # noqa: E402


def resolve_input(path, video_arg):
    if os.path.isfile(path):
        return os.path.abspath(path)
    v = os.path.join(path, video_arg)
    if not os.path.isfile(v):
        raise SystemExit(f"找不到影片：{v}")
    return os.path.abspath(v)


def db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)


def report(only, rest, stem):
    import soundfile as sf

    a, sr = sf.read(only)
    b, _ = sf.read(rest)
    a = a.mean(1) if a.ndim > 1 else a
    b = b.mean(1) if b.ndim > 1 else b
    n = min(len(a), len(b))
    a, b = a[:n], b[:n]
    print(f"\n{stem} 軌整體 {db(a):.1f} dB，其餘 {db(b):.1f} dB")
    # 每 1 秒比較一次，把「該軌比其餘大」的連續秒數合併成時段
    flags = [db(a[i:i + sr]) - db(b[i:i + sr]) > 0 for i in range(0, n - sr // 2, sr)]
    spans, start = [], None
    for s, f in enumerate(flags + [False]):
        if f and start is None:
            start = s
        elif not f and start is not None:
            spans.append((start, s))
            start = None
    # 只有 1 秒的多半是單一重擊或過門，不列出，只計數
    long_spans = [(s, e) for s, e in spans if e - s >= 2]
    short = len(spans) - len(long_spans)
    if long_spans:
        print(f"以 {stem} 為主、連續 2 秒以上的時段（濾掉後會很空、殘留最明顯，先聽這幾段）：")
        for s, e in long_spans:
            print(f"  {s // 60}:{s % 60:02d}–{e // 60}:{e % 60:02d}（{e - s} 秒）")
    else:
        print(f"沒有連續 2 秒以上以 {stem} 為主的段落")
    if short:
        print(f"另有 {short} 處只有 1 秒（多半是單一重擊或過門）")


def main():
    ap = argparse.ArgumentParser(description="用 Demucs 濾掉（或單獨抽出）歌曲的鼓／人聲等，接回原影片")
    ap.add_argument("song", help="歌曲資料夾（內含 video.mp4），或直接給影片／音訊檔")
    ap.add_argument("--video", default="video.mp4", help="資料夾內的影片檔名（預設 video.mp4）")
    ap.add_argument("--stem", default="drums", choices=stems.STEMS, help="要處理的軌（預設 drums）")
    ap.add_argument("--mode", default="remove", choices=("remove", "isolate"),
                    help="remove＝濾掉該軌（預設）；isolate＝只留該軌")
    ap.add_argument("--model", default="htdemucs", choices=stems.MODELS,
                    help="htdemucs（預設，快）或 htdemucs_ft（較乾淨，約慢 4 倍）")
    ap.add_argument("--output", help="輸出檔路徑（預設放在輸入檔的資料夾）")
    ap.add_argument("--keep-stems", action="store_true", help="把拆好的兩個 wav 也複製到輸入檔的資料夾")
    ap.add_argument("--work", help="快取資料夾（預設 系統暫存/forge_stems/<影片識別>）")
    ap.add_argument("--force", action="store_true", help="忽略快取，重新抽音訊與分離")
    a = ap.parse_args()

    src = resolve_input(a.song, a.video)
    out_dir = os.path.dirname(src)
    base = os.path.splitext(os.path.basename(src))[0]
    _, only, rest = stems.separate(src, a.stem, a.model, a.work, a.force)

    audio = rest if a.mode == "remove" else only
    suffix = (f"no{a.stem}" if a.mode == "remove" else f"{a.stem}only") + ("_ft" if a.model != "htdemucs" else "")
    if stems.has_video(src):
        dst = a.output or os.path.join(out_dir, f"{base}_{suffix}.mp4")
        stems.mux_audio(src, audio, dst)
    else:
        dst = a.output or os.path.join(out_dir, f"{base}_{suffix}.wav")
        shutil.copyfile(audio, dst)
    print(f"已寫入 {dst}")

    if a.keep_stems:
        for s in (only, rest):
            tgt = os.path.join(out_dir, f"{base}_{os.path.splitext(os.path.basename(s))[0]}_{a.model}.wav")
            shutil.copyfile(s, tgt)
            print(f"已複製 {tgt}")

    report(only, rest, a.stem)


if __name__ == "__main__":
    main()
