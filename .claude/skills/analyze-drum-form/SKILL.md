---
name: analyze-drum-form
description: Analyze a drum score (.mid or a song-mode chart.json) and report its main grooves (which bars each one spans, start to end, in video seconds when given an aligned chart) and which bars are fills, using the user's own fill rules. Use when the user gives a drum .mid or a song and asks where the grooves/fills are, asks to "辨別 groove / fill", "哪裡是過門", or wants song form for groove/fill authoring.
---

# 分析鼓譜的 groove 與 fill

輸入一個鼓譜，可以是 `.mid` 或歌曲模式的 `chart.json`，輸出：
- **Groove**：每一種主節奏型（A、B、C…），它出現在哪幾段小節（頭到尾，含秒數），附節奏格子。
- **Fill**：哪些小節是過門，各自轉接到哪一段。
- 其他非 groove 小節：段落開頭、點綴、尾奏。

## 用法

```bash
node <skill 資料夾>/analyze_drum_form.js <file.mid|chart.json> [--offset 秒] [--grid] [--json out.json] [--keep-empty]
```

- **歌曲資料夾裡已經有 `chart.json` 時，優先給它**：
  - 對拍過的譜面，秒數直接就是影片時間。
  - 速度浮動也準，不需要 `--offset`。
- `--offset`：所有秒數加上這個值。只在給 `.mid`、而且影片前面有一段固定時間差時用。速度會浮動的現場錄音，固定的 offset 只有前幾小節準。
- `--grid`：逐小節列出所屬 groove、分類、跟 groove 差幾個音，並畫出非 groove 小節的格子。有疑問時一定要開。
- `--json`：輸出結構化結果給後續程式用：每個 groove 的範圍與代表小節（`coreBar`）、fill 範圍、每小節的分類與起訖（tick、秒，4 位小數）。例如 Forge Rhythm 的歌曲地圖 `form.json`。
- `--keep-empty`：不補空小節，見下方「空小節」。

只用 Node 內建模組，讀譜和補空小節的程式在 `../../lib/smf.js`，跟 `midi-to-song-chart` 共用。有第 10 軌（channel 10）時只取鼓。

## 判斷規則（使用者定義，以〈Fly Me To The Moon〉鼓譜確認過）

1. **主 groove**：連續**完全相同**的小節達 3 個以上，就是一個 groove 的核心。已知 groove 之後再出現時，連續 2 小節即可。
2. **段落開頭不算 fill**：新段落第一小節的變化（第 1 拍銅鈸、還沒完全進入新節奏型）歸到新段落，標成「段落開頭」。條件是這小節跟新 groove 差異小，而且比上一段更像。
3. **fill 是「轉接到下一段的手段」**：
   - 小節**後段**（4/4 是第 3 拍反拍之後）有跟主 groove 不同的地方，而且
   - 它是段落最後一小節（下一小節換 groove），**或**變化很大（差異 ≥ groove 音數的一半）。
   - 只多一下大鼓也算，只要它在段落交界。跟管樂一起的停頓重音、齊奏重音，在轉接處也算。
   - 連續幾個變化小節中，只要有一個是 fill，相鄰且後段有變化的小節也併進同一個 fill（例如 61–64）。
4. **點綴不算 fill**：段落中間、不在交界的小變化，或只在小節前段的變化（例如第 1 拍多一下銅鈸或小鼓）。
5. **例外：前奏最後一小節**（第一個 groove 核心的前一小節，通常是人聲或樂團即將進來）有變化就算 fill，不管變化在哪一拍。
6. 最後一個 groove 核心之後，音數明顯變少的小節是「尾奏」。

所有門檻都在腳本的 `TUNING`。

## 空小節（MuseScore「%」反覆記號）

MuseScore 匯出 MIDI 時**不會展開「反覆上一小節」記號（%）**，所以那些小節會變成空的。腳本預設把音樂中間的空小節當成反覆上一小節補上，並在開頭印 `[注意]` 列出補了哪些。用 `midi-to-song-chart` 轉出的 chart.json 已經補好了，不會再補一次。如果使用者有 `.mscz` / `.mscz.autosave`（zip 檔，裡面有 `.mscx`），可以對照鼓那一行有沒有 `<MeasureRepeat>`，確認真的是 % 而不是休止。

## 回報給使用者

1. 用表格列出 groove（名稱、小節範圍、秒數、一句話描述節奏型）和 fill（小節、秒數、轉接到哪）。
2. 有補空小節就要說明。
3. 規則判斷不了、或結果跟音樂感覺不合的小節（例如前奏以外的特殊段落），列出來請使用者確認，不要自己決定。
4. 使用者修正後，如果是規則本身的問題，就更新這份 SKILL.md 的規則和腳本，再驗證。

## 驗證

改了規則、腳本或 `lib/smf.js` 之後，下面兩種輸入都要得到：
- Groove：A 1–20、B 21–36、C 37–40、D 41–52 和 69–72、E 53–68。
- Fill：4、20、35–36、51–52、61–64、66。
- 段落開頭：21、37。點綴：2、65、67–68。尾奏：71–72。

兩種輸入（作者的回歸測試檔，不在這個 repo 裡）：
- `fly-me-to-the-moon-Drums.mid`
- Forge Rhythm 的 `assets/songs/flymetothemoon/chart.json`：這份第 5 小節要約 8.2 秒。
