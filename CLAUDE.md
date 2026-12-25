# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Reply to the user in Traditional Chinese (Taiwan) at all times — including mid-task status updates in long sessions.** (Global rule; repeated here because it was missed.)

## What this is

"Forge Rhythm" — a client-side web app that turns a webcam into a body-percussion instrument. MediaPipe Pose tracks the player; hitting your thighs (hands) or lifting your knees triggers drum sounds. A **song mode** overlays a MIDI chart so you play along to a video, hit-by-hit.

## Running & tooling

- **No build system, no package manager, no tests.** Pure ES modules loaded directly by the browser (`index.html` → `src/main.js`).
- **Must be served over HTTP** (not `file://`): ES modules, `getUserMedia`, and `fetch()` of local `.task`/`.json` all require it. Use VS Code **Live Server** or any static server. `localhost` counts as a secure context, so the webcam works without HTTPS.
- **Formatting:** Prettier, auto-format on save/paste (`.vscode/settings.json`). Match existing style; there is no lint step.
- **Models** live in `Model/` (`pose_landmarker_full.task` is the one in use). Loaded via `./Model/...` relative path in `src/poseEngine/Mediapipe/poseLandmarker.js`. MediaPipe `tasks-vision@0.10.11` comes from CDN.
- Ignore `mediapipe-original-file/` (vendored reference demos) and `mediapipe-original-file.zip`.
- Specs are Chinese Markdown in the repo root (`歌曲模式整合規格書_v1.md`, `songMode-L1-規格書.md`) — the song-mode source references these by section (e.g. "規格書 §5"). Code comments are in Traditional Chinese and are unusually detailed; **read them before changing anything** — they encode hard-won invariants.

## The one number that gates everything: `state.calibrationProfile`

`state` (created in `main.js`, shape in `poseEngine/poseLoop.js:createInitialPoseState`) is a single mutable object passed by reference into every engine module. Its most important field:

- `calibrationProfile === null` → **all hit detection is skipped and nothing makes sound.** The entire hand/knee detection block in `poseLoop` is wrapped in `if (state.calibrationProfile)`.
- It gets populated two ways: (1) **cold start** — `adaptiveMonitor` auto-applies `DEFAULT_CALIBRATION_PROFILE` after key landmarks are continuously visible ~3s; (2) **formal calibration** — the "校準" button runs `calibration.js`, then `buildCalibrationProfile()` produces a personalized profile.

Song mode's `ARMED → PLAYING` gate polls this exact field. If you ever see "video plays but hitting does nothing," a null profile is the first suspect.

Toggling the camera off (`stopCam` → `resetPoseState`) is meant to equal a page reload: `calibrationProfile`, `visibilityThreshold` and all drifted thresholds are cleared (cold start runs again), calibration is aborted, and `predictWebcam.reset()` clears closure state (accent pose). Only display/toggle preferences in `USER_PREFERENCE_KEYS` survive.

## Test mode (`?test=1`, `src/testMode.js`)

Play without a camera: open `http://127.0.0.1:5500/?test=1`. Keyboard (F/J hands, D/K knees), auto-play (A cycles: off / perfect / slow / random) and section jumps (←/→) feed hits into `hitRouter.route` — the same seam `poseLoop` uses — so everything *after* detection behaves as in real play (songs, groove loop, count-in, fills, challenge track). It cannot test tracking, hit detection, calibration, player picking, or anything drawn from the body. The module is dynamically imported only with `?test=1`; models and camera are not loaded and nothing is written to hit reports. Audio needs one click/key press first.

## Two independent `requestAnimationFrame` loops

Keep these separate — conflating them is an explicit anti-pattern noted in the code:

1. **Pose loop** (`poseEngine/poseLoop.js:createPredictWebcam`) — bound to the camera. Runs `poseLandmarker.detectForVideo`, computes metrics, detects hits, draws the canvas. Sole responsibility: pose → sound.
2. **HUD loop** (`main.js:hudLoop`) — the only per-frame **time anchor** for song mode. Reads `transport.getCurrentTime()`, drives block alignment, countdown, and grid paging. Never put HUD work in the pose loop or hit detection in the HUD loop.

### Groove HUD and skeleton centering (main.js hudLoop)

`hudLoop` is no longer song-mode only: every frame it also runs `updateCameraIndicator`, `skeletonCenter.frame` and `grooveHud.frame` (in that order — the HUD's drum kit reads this frame's centering offset).

- **`grooveMode/grooveHud.js`** — the three toggleable screen modules (drum kit / challenge track / energy bar), drawn on `#grooveHud`, a canvas *between* the video and `#output` (skeleton always on top), not mirrored. **Read-only:** it learns each hit from `freePlayRouter`'s `onGrooveStep` (notes played + `engine.getSegmentPlan()`), never plays sound, never influences groove/fill dispatch. Turning a module off must cancel *all* its effects, including ones already on screen (see `setModule`). Track timing uses its own ms-per-beat from groove intervals only — not `tempoTracker`'s hit rate, which fills inflate.
- **`skeletonCenter.js`** — in black-background mode, centers the skeleton by a CSS `translate` on `#output`. Display only: landmarks, hit detection, logs and snapshots are untouched. Anything drawn "beside the skeleton" on another canvas must add `skeletonCenter.getOffset()`. `clientToVideoNorm` relies on `getBoundingClientRect()`, which includes the translate.
- **Camera indicator** — driven by whether the stream's video track is actually `live`, not by the button's state. `bootstrap` catches `startCam` failures so `hudLoop` still starts.

## Player lock: two landmarkers (`poseEngine/playerSelector.js`)

Single-pose MediaPipe tracks the *highest-confidence* person, which is often a full-body bystander instead of the half-body player close to the camera. So there are two landmarkers (`poseLandmarker.js`): a **tracker** (full, `numPoses: 1`, VIDEO, every frame) and a **selector** (full, `numPoses: 1`, IMAGE). MediaPipe's person detector is face-anchored, so the selector finds people one at a time — detect, paint that face black, detect again (up to `SELECTOR_MAX_PEOPLE`). Multi-pose mode was tried and fails when two people sit side by side (drops the second person, or merges both into one skeleton). `createPlayerTracker` runs the selector only when needed — before the first lock, after the locked player is lost for `LOST_MS`, and on a manual pick. **No periodic scans** — once a player is locked only the single-person tracker runs (the user's design: pay the selection cost only when selecting). Face masks don't need refreshing: the tracker only re-detects when lost, and losing triggers a rescan. "Closest" = max(shoulder width, torso length) — not the sum of all segments (penalises half-body) and not `z`/world landmarks (hip-relative). Other people's **faces** are painted black in the tracker's input (faces, not boxes: side-by-side boxes overlap and would hide the player's limbs; masking, not cropping, so output coords stay full-frame and nothing downstream changes); tracker output that doesn't match the lock is dropped for that frame. On a switch `poseLoop` clears all cross-frame tracking, `bodyScale` and `kneeRestY`.

**Manual pick ("選擇玩家" button):** re-enters the selector stage with a recognition mode — selector scans every `PICK_SCAN_MS`, all candidates are drawn (camera feed forced visible), the tracker and hit detection are paused, and clicking a person locks them. A manual lock is pinned: when lost it only reacquires someone near the old position (gives up to auto after `MANUAL_GIVEUP_MS`). Unavailable during a song; Esc/button cancels. The tracker instance is created in `main.js` (UI needs it) and injected into `createPredictWebcam`. After any switch or a mismatched tracker output, the tracker first gets **one all-black frame** (VIDEO-mode tracking follows the previous ROI and doesn't need the face, so with side-by-side people it keeps following the old target's body inside the new player's box forever — black makes it lose the target and re-detect), then the input is "strict" (everything outside the player box black) to force MediaPipe to drop its old target. In strict frames the match gate is relaxed to "center inside the player box and nearer the player than any other person", and `locked` is re-based on the tracker's measurement — the lock comes from the *selector's* measurement, which can differ from the tracker's by >1.5× for the same person, and a fixed gate then rejects forever (no skeleton ever appears).

## Hit-detection pipeline (poseEngine/)

Per frame, for each side (left/right):

- **Hands:** `math.js:thighLineDistance` computes **PF** — the perpendicular distance from the hand base point to the hip→knee thigh line, normalized by thigh length. Low PF = hand near thigh. `conditions.js:monitoringTriggerConditions` is an arm/fire state machine: fire when `PF ≤ PF_HIT` and the **downstroke peak hand speed** (max speed since PF last made a new high) `≥ SPEED_HIT × TUNING.SPEED_HIT_SCALE (0.6)` (scaled in `poseLoop` only, like the slack below); re-arm as soon as `PF > PF_HIT` (there is no separate `PF_RELEASE` any more — `COOLDOWN_MS` and the downstroke-peak speed gate guard against jitter double-hits). The line actually compared (and logged as `pfHit*`) is `PF_HIT + TUNING.PF_HIT_SLACK (0.05) + knee adj` — the slack is applied only in `poseLoop`, never written back into the profile, so `adaptiveMonitor` keeps drifting the raw `PF_HIT`. Hip/knee are EMA-smoothed; a knee-rising compensation (`calcKneeRisingAdj`) raises the threshold when the knee lifts, to prevent false hits from thigh-line rotation. Its baseline is `state.kneeRestY` (measured resting knee y, tracked by `adaptiveMonitor`), falling back to `profile.kneeBaseline` only until measured — the default profile's baseline is someone else's camera framing and once inflated `PF_HIT` by 0.2–0.28 permanently. The hand state also exposes `strikeLandMs` (PF crossed down through `PF_HIT` on a real downstroke, hit or not) and `strikeDescending` for the knee mask below.
- **Hand PF depends on posture:** hands usually land above the hip in 2D (foot point clamped at the hip end), so landing PF ≈ 0 with knees together and ≈ 0.2–0.3 with knees apart. Thresholds must be adaptive; don't assume a fixed landing PF.
- **Knees:** a short history window (`pushPointHistory` → `summarizeKneeMotion`) feeds `conditions.js:monitoringKneeKickConditions` (downward drop + speed + direction). Knee hits use `zoneId: "heel"`. **Hand-strike mask** (`KNEE_HAND_MASK_MS`): while the same-side hand is descending or within 250ms of landing/hitting, the knee is disarmed — hand slaps drag the knee landmark down and look exactly like a stomp.
- Landmark indices are MediaPipe Pose (hips 23/24, knees 25/26; hand base = avg of pinky+index 17/19 left, 18/20 right). Any point failing visibility/normalization clears tracking history for that frame (`skipPoints` → `clearTrackingHistory`).
- Thresholds come from `calibrationProfile` per zone (`calibrationProfile.js:getZoneParams`), with static fallbacks (`KNEE_THRESHOLDS_DEFAULT`) for the knee.

### `adaptiveMonitor.js` — runs alongside, never inside, the pose loop

Communicates with the pose loop **only through `state`**; the pose loop doesn't know it exists. It (1) handles cold start, (2) tracks each zone's PF trough to drift `PF_HIT` over time (v2 cyclic median estimator — read the header comment before touching; the trough-sample path may only **lower** `PF_HIT`, the hand near-miss path only **raises** it), (3) adjusts knee thresholds on "near-miss" (gated off for 400ms after any hand hit *or* landing), (4) auto-tunes `visibilityThreshold`, (5) tracks `state.kneeRestY`. Hand near-miss raise is deliberately fast (1 miss / 800ms cooldown) because landing PF jumps with posture. All tunables in `MONITOR_TUNING`.

## The single integration seam: `playZone(side, zoneId, zoneSound)`

This is the **only** connection point between the pose engine and everything downstream. `poseLoop` calls it with three args and has no idea what it's calling.

- Free play: it's `audioEngine.playZone` (looks up `zoneSound` map → sample).
- Song mode: `main.js` injects `hitRouter.route` instead — **same signature**, so `poseEngine/` needs zero changes. **If a song-mode change seems to require editing `poseLoop`, the seam was chosen wrong — go back to `hitRouter`.**

## Song mode (`src/songMode/` + `src/transport/`)

- **`songSession.js`** — lifecycle state machine `IDLE → LOADING → ARMED → PLAYING`. Loads the chart, swaps the player layout (destroys the YT player), wires video events. Owns `syncBlock(nowMs)` — the **only** place that decides "which onset should the cursor be at": it must stay **idempotent** and **one-directional** (reads time, writes cursor; never reads cursor to decide whether to align).
- **`sequencer.js`** — "one hit → one note," advancing a cursor. **Deliberately time-blind:** no clock, no drift, no resync. `setCursor(index)` takes only an index. Do not add time parameters here; if you think you need to, the logic belongs a layer up.
- **`hitRouter.js`** — routes each hit. Reads the transport clock **once**, applies the **pre-roll gate** (before the first onset, hits play a soft metronome click and do **not** advance the cursor), calls `syncBlock`, then `sequencer.hit()`. Both time-based decisions live here so the sequencer stays pure.
- **`chartLoader.js`** — Tone.js MIDI-export JSON → onset list. `baseBpm` drives both cue timing and bar grid; if absent it's estimated and the UI must flag it. `ticks`/`ppq`/`timeSignatures` feed `barGrid.js` and must not be dropped. Provides `firstIndexAtOrAfter` (use for block boundaries) vs `nearestIndex` (do **not** use for alignment — can jump backward).
- **`barGrid.js`** maps time↔bars/blocks (block = `BLOCK_BARS`, default 2). **`cueTrack.js`** schedules the count-in metronome via the audio engine's independent cue bus.
- **`tuning.js`** — all song-mode magic numbers with rationale. Change one at a time.
- **`manifest.js`** — the local song list (`assets/songs/<id>/{video.mp4,chart.json}`). Keep filenames ASCII. `mode` picks the session in `main.js` (`part` → `partSession`, `grooveSong` → `grooveSongSession`, else `songSession`); `hidden: true` keeps a song out of the list while it is being tuned.
- **"自由節奏" play style (`mode: "grooveSong"`)** — `songForm.js` (chart + `form.json` from the `analyze-drum-form` skill ≥1.0.1 → sections of real score steps), `grooveSongPlayer.js` (rules: one hit = one step of the score; sections switch by video time; fills start by song time, a hit may claim the next fill note at most `GROOVE_SONG_CLAIM_BEATS` early, unhit notes are auto-played quietly, a slightly late hit claims the just-auto-played note), `grooveSongSession.js` (lifecycle; count-in plays *before* the video starts). Time-blind like the sequencer: `hitRouter` reads the clock once and calls `session.hit(sec)`; `hudLoop` calls `session.frame(sec)` and passes the same `sec` to `grooveHud.frame`, whose challenge track then runs on song time (`setSong` / `onSongHit` / `onSongAuto`). Re-run `analyze-drum-form --json` whenever the chart is re-aligned.

### Transport abstraction (`src/transport/`)

`ytAdapter.js` (YouTube iframe) and `videoAdapter.js` (local `<video>`) expose one unified interface (`play/pause/getCurrentTime/seekTo/on/destroy/...`). `mediaPanel.js` holds the single `activeTransport` — **the one source of playback time.** Anything needing `currentTime` goes through `getActiveTransport()`, never touches `YT.Player` or the `<video>` element directly. Control-bar listeners are bound **once** (`bindTransportControls`); switching players swaps the adapter instance, not the DOM. `videoAdapter` supports variable rate (`supportsRate = true`): anything that turns video seconds into audio-clock times must divide by the playback rate.

## Audio (`audioEngine.js`)

Web Audio, initialized on first user gesture (camera toggle). Two separate buses: the **master gain** (`state.outputGain`, user-controlled hit volume) (followed by a **hit duck** stage, `setHitDuck`: `hudLoop` sets it to `TUNING.SONG_HIT_DUCK` whenever any song session is active, so drums don't drown the backing track) and an **independent cue bus** (`setCueVolume`) for the metronome/guide sounds — decoupling is intentional so lowering hit volume never silences the beat. `SOUND_LIBRARY` (drum kit) and `CUE_LIBRARY` (metronome) are kept strictly separate; never merge them or the metronome shows up in the kit picker and `playMidi` can mis-resolve. Song mode uses `playMidi`, `scheduleCue`, `cancelScheduled`, `now` — so `main.js` must keep the whole `audioEngine` object, not a destructured subset.

## Diagnostics: the pose log is the main log

`poseEngine/perfLog.js` (local-only; schema in `poseEngine/perfLog說明.md`) is this project's **primary log** — the user analyses exported `poseLog-*.json` files, not the console. Any diagnostic message worth reading alongside the log goes through `perfLog.log(level, source, text, data)` (prints to console **and** records a `type: "log"` event; messages while not recording are buffered and back-filled with `beforeRun: true`). Don't add bare `console.log` for diagnostics. Groove tempo/selection lines use `perfLog.tempo` (attached to the hit's `terminator.tempo`).

## Commit convention

Messages are versioned Chinese one-liners, e.g. `v0.3.1 落拍補償機制 SongUi 畫面優化`.

**Versioning (from 2026-12-20, agreed with the user):** `APP_VERSION` is stamped on every player hit report, so it must only change when the app changes.
- `0.x.0` — a player-visible new feature or mode, or a change that alters how hit reports should be read. 0.5.0 = Fly Me To The Moon playable in song mode (自由節奏).
- `0.x.y` — fixes, tuning, small UI changes.
- Tool / doc / skill / git-hook only commits: **no version and no `APP_VERSION` bump**; subject starts with `工具：` (e.g. `工具：鼓譜 skill 放回專案`).
- Skills in `.claude/skills/` + `.claude/lib/` are copies of the plugin `song-drum-tools` in https://github.com/CareyYU34/claude-code-skills (local clone `C:\Dev\claude-code-skills`). Edit the plugin repo first, bump its `plugin.json` version, push, then copy the files here unchanged.

Git hooks in `.githooks/` (enable once per clone: `git config core.hooksPath .githooks`) block commits that contain keys (exact values listed in the untracked `.git/forbidden-secrets`, plus `key=…` / `X-Forge-Key` patterns) or player data (`data/`, `.jsonl`, snapshots). The repo is public and the school read key guards players' face snapshots — never write the key into code, docs, or commit messages.

## Working conventions (from usage review, 2026-12)

### File editing
- Line endings are **mixed per file** (most LF; `src/ui.js`, `src/grooveMode/freePlayRouter.js` are CRLF). Preserve each file's existing endings. Prefer the Edit tool; if scripting a replacement, detect `\r\n` and match it rather than assuming LF.
- `python` is the Windows Store stub here and hangs — use `node` for scripts.
- Avoid backslashes inside bash heredocs passed to node (they get mangled); prefer the Edit tool or a script file.

### Prototypes and ambiguous requests
- Prototypes and demos go in a Claude artifact, never in this repo folder.
- Before building a prototype, state in 1–3 bullets which mechanic it explores and wait for confirmation.
- When a short request has two plausible behaviours (e.g. auto-load vs manual load), ask which one before building.

### Groove / fill data (`src/grooveMode/grooveTable.js`)
- The notation grammar (`+` chords, `(x)` ghost, `{x}` flam, `~` auto-note, `/8 /16 /8. /8t` durations, `rest`) is documented in that file's header — it is the source of truth; read it before editing the tables.
- Naming: grooves are `<style><Letter>` (e.g. `rock8B`, `shuffleA`); fills are always `fill<beats><Letter>` (e.g. `fill2H`, `fill3D`), shuffle fills included — never a prefix like `shuffleFill`. A new fill takes the next unused letter for its beat count.
- Transcribing from score screenshots: first read the score back as a bar-by-bar, instrument-by-instrument text grid and wait for the user's confirmation; only then write the table. After writing, re-check each image against the table.

### Debugging tracking / detection bugs
- Ask for or analyze the pose log before proposing a fix. List the competing root-cause hypotheses and what log evidence would confirm or rule out each; fix only the cause the log supports. New diagnostics go through `perfLog`, not `console.log`.

### Verification & commits
- Node simulation is not enough for camera, tracking, or audio changes. When finishing, state plainly what was verified only in simulation and give a short browser / real-camera test checklist (expected on-screen behaviour and the pose-log lines to look for).
- Browser check before committing UI changes: Live Server is usually already running at `http://127.0.0.1:5500/` — open it with the Chrome tools, confirm no console errors and that the changed UI behaves. Never screenshot while the camera feed is visible (privacy); check state via DOM/JS instead.
- If a bug can't be reproduced, say so and label the fix as a hypothesis.
- Each app release bumps `APP_VERSION` in `src/grooveMode/hitReporter.js` to match the commit version (tool-only commits do not; see Versioning above).
- Commit message: versioned Chinese subject line (or `工具：…` for tool-only commits), a blank line, then the `Co-Authored-By` trailer. Commit only the files related to the current task; "commit" also means push.
