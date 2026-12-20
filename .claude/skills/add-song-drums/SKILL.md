---
name: add-song-drums
description: Render a drum chart (chart.json, Tone.js MIDI JSON) as drum audio from a folder of samples named by MIDI pitch (or, inside a Forge Rhythm project, the app's own sound mapping), mixed over the song's video (original or drumless) into an MP4 for listening/sync checks. Use when the user wants to hear the chart against the song, asks to "合成鼓聲", "在原曲上加入鼓聲", "拿我的音檔合成", "聽同步", or wants a reference/answer-key track.
---

# 把譜面合成成鼓聲，疊到影片上

```bash
python <skill 資料夾>/add_drums.py <歌曲資料夾> [選項]
```

- 讀 `chart.json` 的每一顆音符，在它的時間點放一個鼓聲樣本，再跟影片原本的聲音混在一起。
- 預設輸出 `<歌曲資料夾>/video_with_drums.mp4`。
- 歌曲資料夾裡要有 `video.mp4` 和 `chart.json`。檔名不同就用 `--video`、`--chart` 指定。
- 需要 ffmpeg 和 numpy。環境說明見 plugin 的 `README.md`。

## 鼓聲樣本從哪來（`--map`）

| 模式 | 說明 |
|---|---|
| `files` | 掃描樣本資料夾，**檔名開頭的數字就是 MIDI 音高**：<br>`36_Kick.wav` → 36。<br>`41_43_Floor Tom.wav` → 41 和 43。<br>同一個音高有多個檔案時，取排序第一個。<br>支援 wav、mp3、ogg、flac、aif、m4a。 |
| `app` | **只在 Forge Rhythm 專案裡有效**。讀 `src/audioEngine.js` 的 `SOUND_LIBRARY` 和 `MIDI_TO_SOUND_ID`，含每個音色的 `rate`（變調，跟 Web Audio 的 `playbackRate` 一樣，音高和長度一起變），聽到的就是歌曲模式會發的聲音。 |
| `auto`（預設） | 從歌曲資料夾或目前資料夾往上找得到 `src/audioEngine.js` 就用 `app`，否則用 `files`。 |

**樣本資料夾**（`--sounds-dir`）預設：
- Forge Rhythm 專案：`assets/sounds/`。
- 其他地方：`<歌曲資料夾>/sounds/`。
- 都沒有就停下來，請使用者指定。

**`files` 模式缺音高時**：譜面用到、資料夾卻沒有的音高，會借用相近的 GM 打擊音高並列出來。例如 45 低音 tom 借 47、57 Crash 2 借 49、40 電小鼓借 38。借不到的音高會列在「沒有聲音的音高」。

## 常用組合

```bash
# 去鼓伴奏 + 鼓聲：聽譜面跟歌對不對得上（最常用）
python <skill 資料夾>/add_drums.py <歌曲資料夾> \
  --video video_nodrums.mp4 --output <歌曲資料夾>/video_nodrums_with_drums.mp4
# 原曲 + 鼓聲：跟原鼓手比對
python <skill 資料夾>/add_drums.py <歌曲資料夾>
# 只有鼓聲（靜音原曲）
python <skill 資料夾>/add_drums.py <歌曲資料夾> --drums-only --output <歌曲資料夾>/video_drumsonly_chart.mp4
# 不在專案裡，指定樣本資料夾
python <skill 資料夾>/add_drums.py <歌曲資料夾> --sounds-dir <樣本資料夾>
```

- 去鼓伴奏用 `remove-song-drums` 產生。
- 譜面如果還沒對拍，先用 `align-song-chart`。

## 選項

| 選項 | 用途 |
|---|---|
| `--map auto\|app\|files` | 見上方。`gm` 等同 `files`。 |
| `--sounds-dir` | 樣本資料夾。 |
| `--video` / `--chart` / `--output` | 影片、譜面檔名，或輸出路徑。 |
| `--offset S` | 每顆音符加 S 秒，可以是負數。**只用在沒對拍的譜面。** |
| `--anchor-first S` | 讓第一顆音符落在影片第 S 秒，整份譜一起平移。會蓋過 `--offset`。 |
| `--drum-gain N` | 鼓聲相對原曲的音量，預設 1.15。 |
| `--hit-gain N` | 每一下的音量，預設 0.9。 |
| `--uniform` | 忽略力度，每一下都一樣大聲。 |
| `--drums-only` | 只輸出鼓聲。 |

鼓聲疊太多時峰值會超過上限。腳本會**自動整體降音量**，不會削波爆音，並印出降了幾 dB。

## 報告要看的

- `沒有聲音的音高`：要列給使用者，問要加樣本還是對到現有音色。
  - Forge Rhythm 專案裡，這些音高在 App 也不會響。對照表在 `src/audioEngine.js`。
- `借用相近音高的樣本`：告訴使用者哪些音色是借來的。
- `合成 N，略過 M`：M 應該是 0。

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

改了這支腳本之後，對 Forge Rhythm 的 flymetothemoon 合成（作者的回歸測試檔）：
- `--map app` 和 `--map files` 都要合成 863 顆、略過 0 顆。
- 音高 35、48、52、57 都要有聲音。在 app 模式，57 是 49 的 crash 檔案，加上 `rate 1.12`。
- 在專案外、沒有樣本資料夾時，要停下來並提示 `--sounds-dir`。
