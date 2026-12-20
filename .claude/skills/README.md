# 歌曲鼓譜工具（Forge Rhythm 專案內的副本）

這裡的 skill 和 `../lib/` 是 plugin **song-drum-tools** 的副本。
- 原始碼在 https://github.com/CareyYU34/claude-code-skills 。
- 換電腦或在別的專案要用，就安裝 plugin，不用複製這個資料夾。

完整說明（環境、樣本命名、每個 skill 的細節）見 plugin 的 `song-drum-tools/README.md`。這裡只寫 Forge Rhythm 專用的部分。

## 同步規則

- **以 plugin repo 為準**：改 skill 時先改 `C:\Dev\claude-code-skills`。
- 改完後把 `plugin.json` 的 `version` 往上加，push 上去。
- 再把 `song-drum-tools/skills/*` 複製到這裡的 `.claude/skills/`，`song-drum-tools/lib/*` 複製到 `.claude/lib/`。
- 兩邊的檔案保持完全相同。共用程式的相對位置也一樣，都是 `<skill 資料夾>/../../lib`，所以不用改任何路徑。

## 在這個專案裡的用法

所有指令都從專案根目錄執行。

```bash
# 1. MIDI → 譜面
node .claude/skills/midi-to-song-chart/midi_to_chart.js <鼓譜.mid> assets/songs/<id>/chart.json
# 2. 對拍（會先備份 chart.unaligned.json）
~/.venvs/forge-audio/Scripts/python.exe .claude/skills/align-song-chart/align_chart.py assets/songs/<id>
# 3. 去鼓伴奏（沿用第 2 步的分離快取）
~/.venvs/forge-audio/Scripts/python.exe .claude/skills/remove-song-drums/separate_stems.py assets/songs/<id>
# 4. 試聽：去鼓伴奏 + App 鼓聲（自動用 src/audioEngine.js 的對照表與 assets/sounds/）
py .claude/skills/add-song-drums/add_drums.py assets/songs/<id> --video video_nodrums.mp4 --output assets/songs/<id>/video_nodrums_with_drums.mp4
# 5. 段落分析（秒數＝影片時間）
node .claude/skills/analyze-drum-form/analyze_drum_form.js assets/songs/<id>/chart.json
```

- 要在 App 裡玩，還要把歌加進 `src/songMode/manifest.js`。
- 這台電腦的音訊 python 是 `~/.venvs/forge-audio`。
- 裸的 `python` 是 Windows Store 空殼，會卡住，不要用。
