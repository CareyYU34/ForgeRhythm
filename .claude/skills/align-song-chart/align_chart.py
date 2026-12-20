#!/usr/bin/env python3
"""
align_chart.py — 把 chart.json 的音符時間對齊到原曲實際的節拍（beat-level tempo map）。

MIDI 通常是固定速度，現場錄音的速度會浮動，整體平移（--offset）只能修好一段。
這支腳本讓鼓譜第 k 拍對到原曲第 k 個拍點：

  1. 從影片抽音訊，用 Demucs 拆出鼓軌（共用 ../_lib/stems.py，與 remove-song-drums 同一份快取）
  2. librosa 抓整首的拍點，每拍吸附到 ±60ms 內鼓軌的起音峰值
  3. 檢查：抓到的拍數必須等於鼓譜拍數、拍間隔不能亂跳 → 不符就停下來
  4. 局部穩健線性擬合（±6 拍）平滑拍點，保留速度變化、去掉吸附抖動
  5. 依每個音符的拍位（ticks/ppq）線性內插到拍點時間
  6. 第二輪：逐小節在 ±0.15s 內拿鼓軌比對細修（3 小節中位數平滑）
  7. 輸出對齊前／後每 4 小節的殘差

第一次執行會把原檔備份成 chart.unaligned.json，之後一律從備份重新對齊（可重跑）。
對齊後的 chart.json 時間就是影片時間：add_drums.py 不要再加 --offset。
要去鼓版影片請用 remove-song-drums（會直接沿用這裡的分離快取）。

需要：ffmpeg、numpy、scipy、librosa、demucs（用 ~/.venvs/forge-audio 的 python 執行，見 .claude/skills/README.md）。
"""

import argparse
import json
import math
import os
import shutil
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "_lib"))
import stems  # noqa: E402

SR = 22050
HOP = 256  # ~11.6ms
SNAP_S = 0.06  # 拍點吸附到鼓軌起音的範圍
SMOOTH_HALF = 6  # 平滑：前後各幾拍做局部線性擬合
REFINE_S = 0.15  # 第二輪細修的搜尋範圍
IBI_TOL = (0.75, 1.33)  # 平滑後拍間隔 / 中位數 超出此範圍 → 視為拍點異常


def smooth_beats(rt):
    k = np.arange(len(rt))
    sm = np.empty_like(rt)
    for i in k:
        a, b = max(0, i - SMOOTH_HALF), min(len(rt), i + SMOOTH_HALF + 1)
        xs, ys = k[a:b], rt[a:b]
        for _ in range(3):
            p = np.polyfit(xs, ys, 1)
            r = ys - np.polyval(p, xs)
            keep = np.abs(r) <= max(0.03, 2.5 * np.median(np.abs(r)))
            if keep.sum() < 3:
                break
            xs, ys = xs[keep], ys[keep]
        sm[i] = np.polyval(p, i)
    return sm


def warp_chart(src, beats, ppq):
    k = np.arange(len(beats))
    ibi = np.diff(beats)

    def warp(q):
        if q <= k[-1]:
            return float(np.interp(q, k, beats))
        return float(beats[-1] + (q - k[-1]) * ibi[-1])

    out = json.loads(json.dumps(src))
    for t in out["tracks"]:
        for n in t["notes"]:
            q = n["ticks"] / ppq
            n["time"] = round(warp(q), 6)
            if "durationTicks" in n:
                n["duration"] = round(warp((n["ticks"] + n["durationTicks"]) / ppq) - n["time"], 6)
    # tempo map 每拍一筆，讓 ticks ↔ time 一致（barGrid 用得到）
    out["header"]["tempos"] = [
        {"ticks": int(i * ppq), "bpm": round(60 / ibi[min(i, len(ibi) - 1)], 4), "time": round(float(beats[i]), 6)}
        for i in range(len(beats))
    ]
    return out


def note_list(chart, ppq):
    return [(n["time"], n["ticks"] / ppq) for t in chart["tracks"] for n in t["notes"]]


def best_lag(env, fr, times, rng, step=0.005):
    lags = np.arange(-rng, rng + 1e-9, step)
    scores = [env[np.clip(np.round((times + L) * fr).astype(int), 0, len(env) - 1)].sum() for L in lags]
    return float(lags[int(np.argmax(scores))])


def residuals(chart, ppq, env, fr, bpb, nbars, shift=0.0, group=4, rng=0.25):
    ns = note_list(chart, ppq)
    out = []
    for b0 in range(0, nbars, group):
        seg = np.array(sorted({round(t + shift, 3) for t, q in ns if b0 * bpb <= q < (b0 + group) * bpb}))
        if not len(seg):
            out.append((b0 + 1, None))
            continue
        lag = best_lag(env, fr, seg, rng)
        # 最佳位置落在搜尋邊界 = 這段找不到明確峰值（搖擺節奏常見的半拍混疊），數字不可信
        out.append((b0 + 1, float("nan") if abs(lag) >= rng - 0.006 else lag))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("song_dir")
    ap.add_argument("--chart", default="chart.json")
    ap.add_argument("--video", default="video.mp4")
    ap.add_argument("--work", default=None, help="分離快取資料夾（預設 系統暫存/forge_stems/<影片識別>）")
    ap.add_argument("--skip-beats", type=int, default=0, help="丟掉開頭抓到的前 N 拍（原曲在鼓譜開始前就有拍子時）")
    ap.add_argument("--force", action="store_true", help="拍數不符時仍對齊（只取前面對得上的拍數）；結果必須用耳朵確認")
    ap.add_argument("--no-separate", action="store_true", help="不跑 Demucs（原曲沒有鼓時）；吸附與細修改用整首混音")
    ap.add_argument("--no-refine", action="store_true", help="跳過第二輪逐小節細修")
    ap.add_argument("--dry-run", action="store_true", help="只檢查與報告，不寫 chart.json")
    a = ap.parse_args()

    import librosa
    from scipy.signal import medfilt

    song = os.path.abspath(a.song_dir)
    chart_path = os.path.join(song, a.chart)
    backup = os.path.join(song, os.path.splitext(a.chart)[0] + ".unaligned.json")
    video = os.path.join(song, a.video)

    if not os.path.exists(backup):
        shutil.copyfile(chart_path, backup)
        print(f"已備份原始鼓譜 → {backup}")
    src = json.load(open(backup, encoding="utf-8"))
    ppq = src["header"]["ppq"]
    ts = src["header"].get("timeSignatures") or [{"ticks": 0, "timeSignature": [4, 4]}]
    if len(ts) > 1 or ts[0]["timeSignature"][1] != 4:
        raise SystemExit(f"目前只支援單一 x/4 拍號，這份是 {[t['timeSignature'] for t in ts]}")
    bpb = ts[0]["timeSignature"][0]
    last_tick = max(n["ticks"] for t in src["tracks"] for n in t["notes"])
    nbars = last_tick // (ppq * bpb) + 1
    need = nbars * bpb
    tempos = src["header"].get("tempos") or [{"bpm": 120}]
    start_bpm = float(tempos[0]["bpm"])

    if not os.path.exists(video):
        raise SystemExit(f"找不到影片：{video}")
    if a.no_separate:
        mix = stems.extract_mix(video, a.work)
        ref_path = mix
    else:
        mix, ref_path, _ = stems.separate(video, "drums", "htdemucs", a.work)

    print("抓拍點中…", flush=True)
    y, _ = librosa.load(mix, sr=SR, mono=True)
    oenv = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
    tempo, bf = librosa.beat.beat_track(onset_envelope=oenv, sr=SR, hop_length=HOP, start_bpm=start_bpm, tightness=300)
    yr, _ = librosa.load(ref_path, sr=SR, mono=True)
    renv = librosa.onset.onset_strength(y=yr, sr=SR, hop_length=HOP)
    w = int(SNAP_S * SR / HOP)
    snapped = [max(0, f - w) + int(np.argmax(renv[max(0, f - w): f + w + 1])) for f in bf]
    rt = librosa.frames_to_time(np.array(snapped), sr=SR, hop_length=HOP)[a.skip_beats:]

    print(f"鼓譜：{nbars} 小節 × {bpb} 拍 = {need} 拍（標示 {start_bpm:g} BPM）")
    print(f"原曲：抓到 {len(rt)} 拍（略過開頭 {a.skip_beats}），整體約 {float(np.atleast_1d(tempo)[0]):.1f} BPM，"
          f"第一拍 {rt[0]:.2f}s，最後一拍 {rt[-1]:.2f}s")

    problems = []
    if len(rt) < need:
        problems.append(f"拍數不足：原曲 {len(rt)} 拍 < 鼓譜 {need} 拍（可能漏拍、原曲有段落被剪、或樂譜多寫了小節）")
    elif len(rt) > need:
        problems.append(f"拍數過多：原曲 {len(rt)} 拍 > 鼓譜 {need} 拍（可能前奏/尾奏有鼓譜沒寫的拍子、或多抓了拍；"
                        f"開頭多就用 --skip-beats）")
    use = min(len(rt), need)
    sm = smooth_beats(rt[:use])
    ibi = np.diff(sm)
    ratio = ibi / np.median(ibi)
    odd = [(i, round(float(v), 3)) for i, v in enumerate(ibi) if not (IBI_TOL[0] <= ratio[i] <= IBI_TOL[1])]
    if odd:
        problems.append(f"平滑後仍有 {len(odd)} 個異常拍間隔（第幾拍, 秒）：{odd[:10]}")
    print(f"平滑後速度範圍 {60 / ibi.max():.1f} ~ {60 / ibi.min():.1f} BPM")
    if problems:
        print("\n[警告] " + "\n[警告] ".join(problems))
        if not a.force:
            raise SystemExit("\n停止：拍子對不上時硬對會整段錯位。確認原因後可用 --skip-beats 或 --force。")
        print("（--force：照樣對齊，只用前 %d 拍）" % use)

    out = warp_chart(src, sm, ppq)
    fr = SR / HOP
    if not a.no_refine:
        lags = []
        ns = note_list(out, ppq)
        nb = len(sm) // bpb
        for bar in range(nb):
            seg = np.array(sorted({round(t, 3) for t, q in ns if bar * bpb <= q < (bar + 1) * bpb}))
            lags.append(best_lag(renv, fr, seg, REFINE_S) if len(seg) else 0.0)
        lags = medfilt(np.array(lags), 3)
        beats2 = sm.copy()
        beats2[: nb * bpb] += np.repeat(lags, bpb)
        if np.all(np.diff(beats2) > 0):
            sm = beats2
            out = warp_chart(src, sm, ppq)
        else:
            print("[警告] 細修後拍點順序錯亂，略過細修")

    before_shift = float(rt[0]) - next((n["time"] for t in src["tracks"] for n in t["notes"] if n["ticks"] == 0), 0.0)
    before = residuals(src, ppq, renv, fr, bpb, nbars, shift=before_shift)
    after = residuals(out, ppq, renv, fr, bpb, nbars)
    fmt = lambda rs: " ".join(f"{b}:  -  " if v is None else f"{b}:  ?  " if math.isnan(v) else f"{b}:{v:+.2f}" for b, v in rs)
    print("\n每 4 小節殘差（秒，越接近 0 越好；對齊前 = 原速度並把第一拍對到原曲第一拍）")
    print("對齊前 " + fmt(before))
    print("對齊後 " + fmt(after))
    print("（? ＝ 這 4 小節量不出明確位置，不代表對歪；- ＝ 沒有音符）")
    unsure = [b for b, v in after if v is not None and math.isnan(v)]
    if unsure:
        print(f"[注意] 第 {'、'.join(map(str, unsure))} 小節起的 4 小節殘差量不準，請用耳朵確認")
    worst = max([abs(v) for _, v in after if v is not None and not math.isnan(v)] or [0.0])
    if worst > 0.05:
        print(f"[警告] 對齊後最大殘差 {worst:.2f}s，該段請特別用耳朵確認")
    if not a.no_separate:
        print("（註：殘差拿同一份鼓軌計算，數字偏樂觀；最終以耳朵為準）")
    for bar in (1, 5, nbars):
        i = (bar - 1) * bpb
        if i < len(sm):
            print(f"第 {bar} 小節第 1 拍 → {sm[i]:.3f}s")

    if a.dry_run:
        print("\n--dry-run：未寫入")
        return
    json.dump(out, open(chart_path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"\n已寫入 {chart_path}（音符時間＝影片時間，add_drums.py 不要再加 --offset）")


if __name__ == "__main__":
    main()
