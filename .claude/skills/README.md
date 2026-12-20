# 歌曲鼓譜工具組（Claude Code skills）

把一首歌做成歌曲模式能用的素材：MIDI 鼓譜 → 對拍 → 分析段落 → 合成試聽／去鼓伴奏。
每個資料夾是一個 skill（`SKILL.md` 寫給 Claude 看，觸發詞在 frontmatter 的 `description`）。

| Skill | 腳本 | 做什麼 |
|---|---|---|
| `midi-to-song-chart` | `midi_to_chart.js` | `.mid` → `chart.json`，補 MuseScore「%」空小節，檢查 App 對照表 |
| `align-song-chart` | `align_chart.py` | 固定速度的譜面對到現場錄音的每一拍（速度浮動也對得上） |
| `analyze-drum-form` | `analyze_drum_form.js` | 找出每種 groove 的範圍與 fill 小節（使用者自訂規則） |
| `add-song-drums` | `add_drums.py` | 用 App 的音色把譜面合成成鼓聲，疊到影片上試聽 |
| `remove-song-drums` | `separate_stems.py` | Demucs 濾掉原曲的鼓（或人聲等），接回影片 |
| `_lib/` | `smf.js`、`stems.py` | 共用程式：MIDI／chart 解析、補空小節；音源分離與快取。不是 skill |

## 新歌的標準流程

```bash
# 0. 影片放到 assets/songs/<id>/video.mp4（資料夾名用 ASCII）
# 1. MIDI → 譜面
node .claude/skills/midi-to-song-chart/midi_to_chart.js <鼓譜.mid> assets/songs/<id>/chart.json
# 2. 對拍（會先備份 chart.unaligned.json）
~/.venvs/forge-audio/Scripts/python.exe .claude/skills/align-song-chart/align_chart.py assets/songs/<id>
# 3. 去鼓伴奏（沿用第 2 步的分離快取，幾秒完成）
~/.venvs/forge-audio/Scripts/python.exe .claude/skills/remove-song-drums/separate_stems.py assets/songs/<id>
# 4. 試聽：去鼓伴奏 + App 鼓聲
py .claude/skills/add-song-drums/add_drums.py assets/songs/<id> --video video_nodrums.mp4 --output assets/songs/<id>/video_nodrums_with_drums.mp4
# 5. 段落分析（直接讀對拍後的譜面，秒數＝影片時間）
node .claude/skills/analyze-drum-form/analyze_drum_form.js assets/songs/<id>/chart.json
```

之後要在 App 裡玩，還要把歌加進 `src/songMode/manifest.js`。

## 環境

- **Node**：`midi_to_chart.js`、`analyze_drum_form.js` 只用 Node 內建模組，不用 `npm install`。
- **ffmpeg / ffprobe**：在 PATH 上。
- **Python**：這台電腦裸的 `python` 是 Windows Store 空殼，會卡住，不要用。
  - `add_drums.py` 只需要 numpy：`py`（Python 3.13）或下面的 venv 都可以。
  - `align_chart.py`、`separate_stems.py` 需要 Demucs，用 venv `~/.venvs/forge-audio`。

建立 venv（只要一次，torch 用 CPU 版）：

```bash
uv venv -p 3.11 ~/.venvs/forge-audio
uv pip install -p ~/.venvs/forge-audio/Scripts/python.exe torch torchaudio --index-url https://download.pytorch.org/whl/cpu
uv pip install -p ~/.venvs/forge-audio/Scripts/python.exe demucs soundfile librosa scipy
```

第一次分離時 Demucs 會自動下載模型（htdemucs 約 80 MB）。

## 慣例

- 所有指令從專案根目錄執行。
- 產生的影片每支約 60–70 MB，要不要 commit 先問使用者。
- 分離快取在系統暫存 `forge_stems/<資料夾_檔名_大小_修改時間>/`，換了影片會自動重算。
- 共用程式改了，要把用到它的 skill 都重跑驗證一次（見各 SKILL.md 的「驗證」）。
