/**
 * songMode/manifest.js
 *
 * 本機歌曲清單。
 *
 * ⚠ 檔名一律使用 ASCII。
 *   原始素材檔名含中文（月亮代表我的心_h264.mp4），fetch 必須 encodeURI
 *   才不會失敗。改名後這個陷阱直接消失。
 *
 * hidden: true —— 暫不出現在歌單（還在調整的歌），資料保留，拿掉這行就恢復。
 *
 * ⚠ bpm / noteCount / duration 僅供清單顯示，避免點擊前就得載入 JSON。
 *   發聲用的數值一律以 chartLoader 的解析結果為準，兩邊不一致時以後者為對。
 */

export const SONG_LIBRARY = [
  {
    id: "moon",
    title: "月亮代表我的心",
    /** 2026-12-20 暫時隱藏：有伴奏時的音量平衡還要調整 */
    hidden: true,
    video: "./assets/songs/moon/video.mp4",
    chart: "./assets/songs/moon/chart.json",
    /** 無縮圖時清單顯示占位方塊 */
    cover: null,
    bpm: 78,
    noteCount: 487,
    duration: "3:41",
  },
  {
    /**
     * 分部模式（無影片）：使用者選一個鼓件自己打，背景播其餘分部。
     * ⚠ mode:"part" 讓 main.js 分派到 partSession 而非 songSession。
     */
    id: "latin",
    title: "中南美",
    /** 2026-12-20 暫時隱藏：有伴奏時的音量平衡還要調整 */
    hidden: true,
    mode: "part",
    chart: "./assets/songs/latin/chart.json",
    /**
     * 寫死進階（八分，吃全部音符）＝原本譜該怎麼樣就怎麼樣。
     * ⚠ 選歌時 main.js 會把 state.songDifficulty 設成這個值（沒寫 = basic）。
     */
    difficulty: "advanced",
    cover: null,
    bpm: 60,
    noteCount: 471,
    duration: "—",
  },
  {
    /**
     * 自由節奏玩法：打一下走一步（照鼓譜每一小節），段落照影片時間換；
     * fill 照歌曲時間開始，沒打到的系統小聲補上。背景是去鼓版影片。
     * ⚠ mode:"grooveSong" 讓 main.js 分派到 grooveSongSession。
     * ⚠ form = analyze-drum-form --json 的輸出（需 1.0.1 以上：小節要有 startSec）。
     *   譜面重新對拍後要重產 form.json。
     */
    id: "flymetothemoon-groove",
    title: "Fly Me To The Moon",
    mode: "grooveSong",
    video: "./assets/songs/flymetothemoon/video_nodrums.mp4",
    chart: "./assets/songs/flymetothemoon/chart.json",
    form: "./assets/songs/flymetothemoon/form.json",
    cover: null,
    bpm: 124,
    noteCount: 863,
    duration: "2:27",
  },
  {
    /**
     * 自由節奏玩法（同上）。原曲約 62 BPM（MIDI 標 70）；鼓譜第 41 小節（2/4 空小節）原曲沒有，
     * chart.json 已拿掉，之後的小節號 = 鼓譜小節號 −1。副歌的 groove／fill 是人工標在 form.json。
     */
    id: "tinghai-groove",
    title: "聽海",
    mode: "grooveSong",
    video: "./assets/songs/tinghai/video_nodrums.mp4",
    chart: "./assets/songs/tinghai/chart.json",
    form: "./assets/songs/tinghai/form.json",
    cover: null,
    bpm: 62,
    noteCount: 460,
    duration: "5:17",
  },
  {
    /**
     * 自由節奏玩法（同上）。鳳飛飛版，影片剪掉片頭 15.68 秒（完整版 video_full.mp4）。鼓譜是另一個編曲，
     * chart.json 已依原曲重排小節（對照見 bar_map.json）；groove／fill 是人工標在 form.json。
     */
    id: "wangchunfeng-groove",
    title: "望春風",
    mode: "grooveSong",
    video: "./assets/songs/wangchunfeng/video_nodrums_ft.mp4",
    chart: "./assets/songs/wangchunfeng/chart.json",
    form: "./assets/songs/wangchunfeng/form.json",
    cover: null,
    bpm: 67,
    noteCount: 356,
    duration: "4:12",
  },
  {
    /**
     * 自由節奏玩法（同上）。鳳飛飛版；譜是照這支影片寫的，全曲同一個 groove。
     * ⚠ 第 65–66、81–82 小節的停頓比正常速度長，align-song-chart 會多抓半拍；
     *   chart.json 從第 65 小節起是用原曲鼓點重新定位的，重跑對拍會蓋掉。
     *   form.json 的第 89 小節（最後一下）是人工改成 fill。
     */
    id: "sigihong-groove",
    title: "四季紅",
    mode: "grooveSong",
    video: "./assets/songs/sigihong/video_nodrums.mp4",
    chart: "./assets/songs/sigihong/chart.json",
    form: "./assets/songs/sigihong/form.json",
    cover: null,
    bpm: 113,
    noteCount: 961,
    duration: "3:24",
  },
];
