---
name: remove-song-drums
description: Filter the drums (or vocals / bass / other) out of a song video or audio file with Demucs source separation and mux the result back onto the original picture, e.g. assets/songs/<id>/video.mp4 → video_nodrums.mp4; can also isolate a single stem. Use when the user asks to "濾掉鼓聲", "去鼓", "把原曲的鼓拿掉", "只留鼓聲", "去人聲", "分離音軌", or wants a drumless backing track for song mode.
---

# 濾掉歌曲裡的鼓聲（音源分離）

用 Demucs 把歌曲拆成「某一軌」和「其餘」兩軌，再把選好的那軌接回原影片的畫面。
全部在本機用 CPU 跑，不上傳到任何地方。

```bash
~/.venvs/forge-audio/Scripts/python.exe .claude/skills/remove-song-drums/separate_stems.py assets/songs/<id>
```

- 預設濾掉鼓聲，輸出 `assets/songs/<id>/video_nodrums.mp4`。
- 第一個參數可以是歌曲資料夾（裡面要有 `video.mp4`），也可以直接給影片或音訊檔。
- **只有音訊**（mp3、wav…）時，輸出改成 wav，例如 `song_nodrums.wav`。
- 環境（venv、Demucs）見 `.claude/skills/README.md`。

## 選項

| 選項 | 作用 |
|---|---|
| `--stem drums\|vocals\|bass\|other` | 處理哪一軌，預設 `drums`。 |
| `--mode remove\|isolate` | `remove`（預設）濾掉這一軌，輸出 `<檔名>_no<stem>`。<br>`isolate` 只留這一軌，輸出 `<檔名>_<stem>only`。 |
| `--model htdemucs\|htdemucs_ft` | `htdemucs_ft` 比較乾淨，但約慢 4 倍。檔名會加 `_ft`，不會蓋掉原本那版。 |
| `--video <檔名>` | 資料夾裡的影片不叫 `video.mp4` 時用。 |
| `--output <路徑>` | 指定輸出檔。 |
| `--keep-stems` | 把分好的兩個 wav 也複製到輸入檔的資料夾。wav 很大，預設不複製。 |
| `--force` | 不用快取，重新抽音訊、重新分離。 |
| `--work <資料夾>` | 指定快取位置。 |

範例：

```bash
... separate_stems.py assets/songs/<id> --stem vocals          # 去人聲（卡拉 OK 版）
... separate_stems.py assets/songs/<id> --mode isolate         # 只留原曲的鼓（對照原鼓手）
... separate_stems.py assets/songs/<id> --model htdemucs_ft    # 較乾淨 → video_nodrums_ft.mp4
... separate_stems.py C:/path/song.mp3                         # 純音訊 → song_nodrums.wav
```

## 流程

1. 用 ffmpeg 從影片抽出 `mix.wav`（44.1 kHz 立體聲）。
2. 執行 `demucs --two-stems <stem> -n <model>`，得到 `<stem>.wav` 和 `no_<stem>.wav`。
3. 用 ffmpeg 接回原畫面：
   - 畫面直接複製，不重新編碼。
   - 音訊轉成 AAC 192k。
   - 加 `-shortest`。
4. 報告以該軌為主、連續 2 秒以上的時段（每 1 秒比一次）。
   - 例如前奏只有鼓在打拍子的段落，濾掉後會很空，殘留也最明顯。
   - 請使用者先聽這幾段。

分離、快取、接回影片的程式都在 `../_lib/stems.py`，`align-song-chart` 也用同一份快取。所以對拍過的歌，再去鼓只要幾秒。
快取位置在系統暫存 `forge_stems/<資料夾_檔名_大小_修改時間>/`，換了影片會自動重算。

## 限制與提醒

- **鈸最難濾乾淨**：ride、hi-hat、crash 的尾音跟其他樂器的高頻重疊。想更乾淨用 `--model htdemucs_ft`。
- 偶爾會有一點非鼓的聲音被分進鼓軌，去鼓版的部分樂器可能聽起來稍微變薄。
- Demucs 每次跑的結果會有極小的差異，音量差異約 0.1 dB。
- 輸出的影片每支約 60–70 MB，要不要 commit 先問使用者。

## 為什麼用 Demucs

- 一個參數就能得到「鼓 / 非鼓」兩軌。
- 本機、免費，CPU 跑得動。
- 鼓的分離品質好，而且對拍也用得到同一份鼓軌。

其他選擇：
- BS-RoFormer / Mel-RoFormer（透過 `audio-separator` 或 UVR）分人聲最強，但專門分鼓的模型比較零散。
- Spleeter 很快，但品質較舊。

## 驗證

改了這支腳本或 `_lib/stems.py` 之後：
- 對 flymetothemoon 跑一次。輸出要是 VP9 畫面加 AAC 聲音、長 147.2 秒，以鼓為主的時段要包含 0:00–0:06。
- 用一段只有音訊的 mp3 跑一次，要輸出 wav。
