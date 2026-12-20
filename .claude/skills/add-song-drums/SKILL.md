---
name: add-song-drums
description: Render a song-mode chart (chart.json) as drum audio with the app's own samples and mapping, mixed over the song's video (original or drumless) into an MP4 for listening/sync checks. Use when the user wants to hear the chart against the song, asks to "合成鼓聲", "在原曲上加入鼓聲", "拿我的音檔合成", "聽同步", or wants a reference/answer-key track for a song under assets/songs/.
---

# 把譜面合成成鼓聲，疊到影片上

```bash
py .claude/skills/add-song-drums/add_drums.py assets/songs/<id> [選項]
```

- 讀 `chart.json` 的每一顆音符，在它的時間點放一個鼓聲樣本，再跟影片原本的聲音混在一起。
- 預設輸出 `<歌曲資料夾>/video_with_drums.mp4`。
- 這是歌曲模式的離線版：音色、對照表、變調都跟 App 一樣。
- 需要 ffmpeg 和 numpy（`py` 就有）。環境說明見 `.claude/skills/README.md`。

## 常用組合

```bash
# 去鼓伴奏 + App 鼓聲：聽譜面跟歌對不對得上（最常用）
py .claude/skills/add-song-drums/add_drums.py assets/songs/<id> \
  --video video_nodrums.mp4 --output assets/songs/<id>/video_nodrums_with_drums.mp4
# 原曲 + App 鼓聲：跟原鼓手比對
py .claude/skills/add-song-drums/add_drums.py assets/songs/<id>
# 只有鼓聲（靜音原曲）
py .claude/skills/add-song-drums/add_drums.py assets/songs/<id> --drums-only --output assets/songs/<id>/video_drumsonly_chart.mp4
```

- 去鼓伴奏用 `remove-song-drums` 產生。
- 譜面如果還沒對拍，先用 `align-song-chart`。

## 選項

| 選項 | 用途 |
|---|---|
| `--map app\|gm` | `app`（預設）：讀 `src/audioEngine.js` 的 `SOUND_LIBRARY` 和 `MIDI_TO_SOUND_ID`，含每個音色的 `rate`（變調，跟 Web Audio 的 `playbackRate` 一樣，音高和長度一起變）。<br>`gm`：用腳本裡的 `DEFAULT_MAP`。<br>找不到 `audioEngine.js`（在別的專案用）時自動改用 `gm`。 |
| `--video` / `--chart` / `--output` | 指定歌曲資料夾裡的影片、譜面檔名，或輸出路徑。 |
| `--offset S` | 每顆音符加 S 秒，可以是負數。**只用在沒對拍的譜面。** |
| `--anchor-first S` | 讓第一顆音符落在影片第 S 秒，整份譜一起平移。會蓋過 `--offset`。 |
| `--drum-gain N` | 鼓聲相對原曲的音量，預設 1.15。 |
| `--hit-gain N` | 每一下的音量，預設 0.9。 |
| `--uniform` | 忽略力度，每一下都一樣大聲。 |
| `--drums-only` | 只輸出鼓聲。 |
| `--sounds-dir` | 樣本資料夾，預設 `assets/sounds/`。 |

鼓聲疊太多時峰值會超過上限。腳本會**自動整體降音量**，不會削波爆音，並印出降了幾 dB。

## 報告要看的

- `譜面裡沒有聲音的音高`：這些音高在 App 裡也不會響。要列給使用者，問要加樣本還是對到現有音色。
- `合成 N，略過 M`：M 應該是 0。
- 對拍過的譜面不要再加 `--offset`。

## 時間對齊

- **對拍過的譜面**（`align-song-chart` 處理過，有 `chart.unaligned.json`）：音符時間就是影片時間，什麼都不用加。
- **固定速度、整體差一段**：用 `--offset`，或用 `--anchor-first` 標出第一下鼓應該在影片第幾秒。
  - 影片頭被剪掉幾秒的話，音樂會提早，但譜面不會跟著動，要補負的 `--offset`。
- **速度會飄、前面準後面不準**：不要調 offset，改用 `align-song-chart`。

## 流程

1. 讀 `chart.json`（`tracks[].notes` 或最外層 `notes`），取 `{time, midi, velocity}`。
2. 每個用到的樣本，用 ffmpeg 轉成 48 kHz 立體聲。`rate` 不是 1 時重新取樣。
3. 在每顆音符的位置疊上樣本，音量 = `hit_gain × velocity`。峰值超過 0.98 就整體縮小。
4. 用 ffmpeg 合成影片：
   - 畫面直接複製，不重新編碼。
   - 原曲和鼓聲用 `amix normalize=0` 混合，再過 `alimiter`。
   - 音訊轉成 AAC 192k。

## 驗證

改了這支腳本之後，對 flymetothemoon 合成：
- 要合成 863 顆、略過 0 顆。
- 音高 35、48、52、57 都要有聲音。57 是 49 的 crash 檔案，加上 `rate 1.12`。
