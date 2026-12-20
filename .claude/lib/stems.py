"""
stems.py — 歌曲音訊共用工具：抽音訊、Demucs 音源分離（含快取）、把音軌接回影片。

使用者：remove-song-drums/separate_stems.py、align-song-chart/align_chart.py
匯入方式（腳本在 skills/<skill>/ 底下，本檔在 plugin 根目錄的 lib/）：
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "lib"))
    import stems

快取位置：系統暫存/forge_stems/<影片識別>/
  影片識別 = 資料夾名_檔名_大小_修改時間 → 換了影片（即使同名）會自動重算，不會拿到舊歌的結果。
"""

import os
import re
import subprocess
import sys
import tempfile

CACHE_ROOT = os.path.join(tempfile.gettempdir(), "forge_stems")
STEMS = ("drums", "vocals", "bass", "other")
MODELS = ("htdemucs", "htdemucs_ft")


def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        sys.stderr.write(p.stderr[-3000:])
        raise SystemExit(f"command failed ({p.returncode}): {' '.join(map(str, cmd))}")
    return p


def video_key(video):
    st = os.stat(video)
    folder = os.path.basename(os.path.dirname(os.path.abspath(video)))
    base = os.path.splitext(os.path.basename(video))[0]
    raw = f"{folder}_{base}_{st.st_size}_{int(st.st_mtime)}"
    return re.sub(r"[^\w.-]+", "_", raw)


def cache_dir(video, work=None):
    return work or os.path.join(CACHE_ROOT, video_key(video))


def has_audio(video):
    p = run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", video])
    return bool(p.stdout.strip())


def has_video(video):
    p = run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=index", "-of", "csv=p=0", video])
    return bool(p.stdout.strip())


def extract_mix(video, work=None, force=False):
    """影片 → mix.wav（44.1 kHz 立體聲）。回傳路徑。"""
    work = cache_dir(video, work)
    os.makedirs(work, exist_ok=True)
    mix = os.path.join(work, "mix.wav")
    if force or not os.path.exists(mix):
        if not has_audio(video):
            raise SystemExit(f"影片沒有音軌：{video}")
        run(["ffmpeg", "-y", "-v", "error", "-i", video, "-vn", "-ac", "2", "-ar", "44100", mix])
    return mix


def separate(video, stem="drums", model="htdemucs", work=None, force=False):
    """Demucs --two-stems：回傳 (mix, 只有該軌.wav, 去掉該軌.wav)。有快取就直接用。"""
    if stem not in STEMS:
        raise SystemExit(f"--stem 只能是 {STEMS}")
    if model not in MODELS:
        raise SystemExit(f"--model 只能是 {MODELS}")
    work = cache_dir(video, work)
    mix = extract_mix(video, work, force)
    out = os.path.join(work, model, "mix")
    only, rest = os.path.join(out, f"{stem}.wav"), os.path.join(out, f"no_{stem}.wav")
    if force or not (os.path.exists(only) and os.path.exists(rest)):
        try:
            import demucs  # noqa: F401
        except ImportError:
            raise SystemExit("這個 python 沒有 demucs。請改用裝了 demucs 的 python 執行（建議的 venv 與安裝指令見 plugin 的 README.md「環境」）")
        slow = "，htdemucs_ft 約再慢 4 倍" if model == "htdemucs_ft" else ""
        print(f"Demucs {model} 分離 {stem} 中（CPU 約為歌曲長度的 1/3{slow}）…", flush=True)
        run([sys.executable, "-m", "demucs", "--two-stems", stem, "-n", model, "-o", work, mix])
    else:
        print(f"沿用分離快取：{out}")
    return mix, only, rest


def mux_audio(video, audio, dst):
    """原影片畫面（直接複製，不重新編碼）＋新音軌（AAC 192k）→ dst。"""
    if not has_video(video):
        raise SystemExit(f"沒有畫面可以接：{video}（只有音訊時請直接用分離出的 wav）")
    run(["ffmpeg", "-y", "-v", "error", "-i", video, "-i", audio, "-map", "0:v", "-map", "1:a",
         "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", dst])
    return dst
