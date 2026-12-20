---
name: midi-to-song-chart
description: Convert a drum MIDI file (.mid) into the song-mode chart.json (Tone.js MIDI JSON) with no npm install, expanding MuseScore measure-repeat (%) bars that export as empty, and report pitches the app's MIDI_TO_SOUND_ID cannot play. Use when the user gives a .mid for a song, asks to "把 MIDI 轉成譜面", "轉 chart.json", "加一首新歌", or when drums drop out for whole sections because % bars were not expanded.
---

# MIDI → 歌曲模式譜面（chart.json）

```bash
node .claude/skills/midi-to-song-chart/midi_to_chart.js <鼓譜.mid> [輸出.json] [--keep-empty] [--all] [--force]
```

- 輸出預設是 MIDI 同資料夾的 `chart.json`。通常直接指定 `assets/songs/<id>/chart.json`。
- **輸出檔已存在就停下來**：那可能是對拍過的譜面。確定要覆蓋才加 `--force`。
- 只用 Node 內建模組，解析在 `../_lib/smf.js`。

## 它做的事

1. **只留鼓**：有第 10 軌（channel 10）就只取那一軌。`--all` 保留全部軌。
2. **補空小節**：MuseScore 匯出 MIDI 時**不會展開「反覆上一小節」記號（%）**，那些小節會是空的，鼓聲整段消失。
   - 第一個和最後一個有音符的小節之間，空小節會換成前一小節的複本。連續的 % 會一路往下複製。
   - 那幾小節如果原本就是休止，改用 `--keep-empty`。
3. **算秒數**：依 tempo map 算出每顆音符的 `time`，輸出跟 `@tonejs/midi` 的 `toJSON()` 同樣的結構，`chartLoader.js` 可以直接讀。保留 `ticks`、`ppq`、`timeSignatures`，`barGrid` 要用。
4. **報告**：
   - 小節數、拍號、速度、音高分布。
   - 補了哪些小節。
   - App 對照表（`src/audioEngine.js` 的 `MIDI_TO_SOUND_ID`）沒有哪些音高。這些音高在歌曲模式不會響。

## 回報給使用者

- 補了空小節就一定要說，附上小節範圍，請使用者確認那裡是 % 而不是休止。
  - 有 `.mscz` 或 `.mscz.autosave` 可以對照：它們是 zip 檔，裡面的 `.mscx` 搜尋 `<MeasureRepeat>`。
- App 不會響的音高要列出來，問使用者要新增樣本，還是對到現有的音色。對照表在 `src/audioEngine.js`。
- 下一步通常是 `align-song-chart`（對拍）。

## 限制

- 不處理 MuseScore 的反覆記號（`|: :|`）和 D.S. / D.C.，MuseScore 匯出時會自己展開。只處理 % 留下的空小節。
- 拍號在 % 範圍中途改變時，不會補那一小節。

## 驗證

改了這支腳本或 `_lib/smf.js` 之後：
- `fly-me-to-the-moon-Drums.mid` 要得到 863 顆音符，補第 6–19、23–34、42–50、54–60 小節。
- 結果要跟 `assets/songs/flymetothemoon/chart.unaligned.json` 的音符逐顆相同，比對 ticks、midi、velocity、durationTicks、time。
- `月亮代表我的心_系統用.mid` 要得到 487 顆音符，沒有補任何小節。
