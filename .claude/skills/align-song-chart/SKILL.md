---
name: align-song-chart
description: Beat-align a fixed-tempo song chart (chart.json) to a live recording whose tempo drifts, so chart beat k lands on the recording's beat k (Demucs drum stem + librosa beat tracking, per-beat tempo map). Use when the user says the drums drift against the song, "鼓聲跟原曲對不準", "一下快一下慢", "節拍對齊", "對拍", or after converting a new song's MIDI.
---

# 譜面對拍（beat-level 對齊）

MIDI 通常是固定速度，現場錄音的速度會浮動。例如 Fly Me To The Moon 標示 120 BPM，實際在 113–128 之間。
整體平移（`add_drums.py --offset`）只能修好一段，其他段還是差 ±0.25 秒。
這支腳本讓譜面第 k 拍對到原曲第 k 拍。

```bash
~/.venvs/forge-audio/Scripts/python.exe .claude/skills/align-song-chart/align_chart.py assets/songs/<id> [--dry-run]
```

環境（venv、Demucs）見 `.claude/skills/README.md`。

## 流程

1. Demucs 拆出鼓軌。分離和快取都在 `../_lib/stems.py`，跟 `remove-song-drums` 共用。
2. 用 librosa 抓整首的拍點，每一拍吸附到 ±60 ms 內鼓軌的起音。
3. **檢查**：抓到的拍數必須等於譜面拍數（小節數 × 每小節拍數），拍間隔也不能亂跳。不符就停下來（exit 1）。
4. 每一拍取前後各 6 拍做穩健線性擬合來平滑：保留速度變化，去掉吸附造成的抖動。
5. 每顆音符依拍位（`ticks/ppq`）內插到拍點時間。`header.tempos` 每拍寫一筆。
6. 第二輪細修：逐小節在 ±0.15 秒內跟鼓軌比對，再做 3 小節中位數平滑。
7. 印出對齊前和對齊後每 4 小節的殘差。

第一次執行會把原檔備份成 `chart.unaligned.json`，之後每次都從備份重新對齊，可以放心重跑。
對齊後 `chart.json` 的時間就是影片時間：`add_drums.py` 不用再加 `--offset`，`analyze_drum_form.js` 讀 chart.json 也直接是影片秒數。

## 選項

| 選項 | 用途 |
|---|---|
| `--dry-run` | 只檢查、報告，不寫檔。第一次跑建議先用。 |
| `--skip-beats N` | 原曲開頭有譜面沒寫的拍子，例如鼓手先數拍，就丟掉前 N 拍。 |
| `--force` | 拍數不符時仍然對齊，只用前面對得上的拍。**一定要使用者用耳朵確認。** |
| `--no-separate` | 原曲沒有鼓時用。直接用整首混音抓拍，誤差約 ±0.03–0.08 秒，可能漏拍。 |
| `--no-refine` | 跳過第二輪細修。 |
| `--chart` / `--video` / `--work` | 指定檔名或快取位置。 |

## 停下來時怎麼辦（不要直接加 --force）

- **拍數過多**：前奏有譜面沒寫的拍子 → `--skip-beats`。
- **拍數不足**：原曲剪掉一段、有延長記號（fermata）或自由速度（rubato），或樂譜多寫了小節 → 要人工指定錨點。告訴使用者是哪一段。
- **拍間隔異常**：同上，列出是第幾拍。

## 回報給使用者

- 拍數有沒有對上、速度範圍、對齊前 → 對齊後的殘差。
- 第 1 小節，以及人聲進來那一小節的第 1 拍時間。
- 殘差顯示 `?` 的那 4 小節：最佳位置落在搜尋邊界，量不出明確位置，**不代表對歪**。搖擺節奏的半拍混疊很常見。請使用者聽那一段。
- 要說清楚：殘差是拿同一份鼓軌算的，數字偏樂觀，耳朵才是最終判斷。

## 限制

- 只支援單一 x/4 拍號。
- App 端：`chartLoader.js` 只用第一筆 tempo 當 `baseBpm`，譜面有多筆速度時會印警告。音符時間本身就是對齊後的 `time`，所以判定不受影響。但 `barGrid.js` 換算時間和小節，用的是固定 BPM。**對拍後的譜面在 App 的小節格子、倒數是否正確，還沒有在瀏覽器驗證過。**

## 驗證

改了這支腳本或 `_lib/stems.py` 之後，對 flymetothemoon 跑 `--dry-run`：
- 要抓到 288 拍（72 小節 × 4）。
- 對齊後殘差除了 `?` 以外都在 ±0.02 秒內。
- 第 5 小節第 1 拍約 8.2 秒，這是人聲 "Fly" 進來的位置，約 8.03 秒。
