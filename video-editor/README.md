# MyVideo

A professional desktop video editor for macOS (also runs on Windows/Linux), built toward the
workflow of tools like DaVinci Resolve: a media pool, a multi-track timeline, a real-time
GPU color engine with scopes, an audio mixer, titles, transitions and high-quality export.

![pages](docs/screenshot-edit.png)

## Run it on your Mac

You need **Node.js 20 or newer** (one-time install).

1. Install Node: download the macOS installer from https://nodejs.org (LTS), or with Homebrew run `brew install node`.
2. Open **Terminal** and run:

   ```bash
   git clone https://github.com/mikhailcdon-hash/MyVisualWorkFlow.git
   cd MyVisualWorkFlow/video-editor
   npm install
   npm start
   ```

   `npm install` also downloads FFmpeg for your Mac automatically (it is bundled with the app,
   nothing else to install). `npm start` builds the interface and opens the app.

3. For development with instant reload use `npm run dev` instead.

To build a real double-clickable app (`MyVideo.dmg` in the `release` folder): `npm run dist`.
The app is not code-signed, so the first time macOS may say it can't be opened: right-click the
app, choose **Open**, then **Open** again.

## How to use it (quick tour)

The app has four pages, switched with the tabs at the bottom (or Shift+4 / 5 / 6 / 8):

| Page | What it's for |
|------|---------------|
| **Edit** | Import media, cut your story on the timeline, add titles/transitions, adjust clips in the Inspector |
| **Color** | Grade each clip with serial nodes: wheels, curves, qualifier, power windows, LUTs, effects; auto color, shot match, before/after split, a gallery of saved looks, and scopes |
| **Audio** | Mixing console: a fader, pan, mute/solo and live meter per audio track, master bus and a LUFS loudness meter |
| **Deliver** | Pick a preset (YouTube, ProRes master, fast hardware export, audio only…), render now or line up several jobs in the render queue |

When the app opens you get a **Project Manager** with your recent projects and new-project presets
(1080p, 4K, vertical for social). Reopen it any time with the **Projects** button.

**Basic workflow**

1. Drag files from Finder onto the window (or click **Import**). Video, audio and images are supported.
   Formats a browser engine can't play directly (ProRes, DNxHD, etc.) get an *optimized playback copy*
   automatically; export always uses your original files at full quality.
2. Drag clips from the Media Pool onto the timeline. Video with sound creates a linked
   video + audio pair. Or double-click a clip to open it in the **Source** viewer, mark In (I) and
   Out (O), and press **F9** (insert) / **F10** (overwrite) to put just that part at the playhead.
   **Q** flips the viewer between Source and Timeline.
3. Edit: drag clips to move them (they snap to edges and the playhead), drag clip edges to trim,
   press **B** for the blade tool or **⌘B / S** to split at the playhead, **Delete** to remove
   (**Shift+Delete** closes the gap). **T** switches to ripple trim. Alt-drag a clip to duplicate it.
   Drag the little white squares at a clip's top corners to make fades.
   More precise tools: **Y** = slip (drag a clip to change which part of the source it shows),
   **Alt-drag a cut between two clips** = roll (move the edit point), **Alt-drag in slip mode** =
   slide (move a clip between its neighbours). Audio clips show a volume line you can drag up/down;
   Alt-click it to add a volume keyframe. Drag the edge of a transition to change its length.
   Right-click a clip for freeze frame, reverse, stabilize, speed and more.
   The **History** tab (next to Media Pool) lists every edit; click one to go back to it.
4. Open the **Effects** tab for transitions (drag one onto a clip), title templates and generators.
5. Grade on the **Color** page, balance sound on the **Audio** page.
6. Render on the **Deliver** page.

Press **?** in the app for every keyboard shortcut (J/K/L shuttle, I/O in-out points, arrows for
frame steps, markers, zoom, and more). Projects save as `.myvideo` files (⌘S), and the app also
autosaves every 20 seconds and restores your last session if it closes unexpectedly.

## How it works (for the curious)

- **Electron** desktop shell with a **React + TypeScript** interface (built with Vite).
- **Preview engine** (`src/engine/preview.ts`): keeps `<video>`/`<audio>` elements in sync with
  the playhead and draws every frame through a **WebGL2 compositor** (`src/engine/gl.ts`).
- **Color engine**: every clip is graded on the GPU (one shader pass per color node): exposure, white balance,
  lift/gamma/gain/offset, contrast/pivot, saturation, hue, highlights/shadows, vignette and real
  3D LUTs (`.cube` import, plus 8 built-in looks). Adjustment clips grade everything under them.
- **Audio**: Web Audio mixer (clip EQ/compressor/gain → track fader/pan → master) with peak meters and an
  AudioWorklet-based EBU R128 loudness meter (`src/engine/loudness.ts`).
- **Export** (`src/engine/exporter.ts`, `electron/export.cjs`, `electron/decoder.cjs`): FFmpeg decodes
  each clip frame-accurately, the *same* WebGL engine renders each frame (so the export matches the
  viewer exactly), and FFmpeg encodes video and mixes all the audio from the original files.
  Codecs: H.264, H.265, Apple VideoToolbox hardware H.264/H.265, ProRes 422 HQ, VP9.
- **Media tools** (`electron/media.cjs`): ffprobe analysis, thumbnail strips, waveforms, proxies.

Project layout:

```
electron/     main process: window, media:// file protocol, ffmpeg tools, export
src/engine/   playback, WebGL compositor + color, LUTs, titles, exporter
src/components/  Timeline, Viewer, MediaPool, Inspector, Color/Audio/Deliver pages
src/store.ts  app state + undo/redo + all editing operations
src/model.ts  pure timeline logic (split, overwrite, ripple, snapping) – unit tested
tests/        unit tests (npm test)
scripts/e2e.mjs  automated end-to-end test that drives the real app
```

## Testing

- `npm test` runs the unit tests for the timeline logic, evaluation and LUT parsing.
- `npm run build && node scripts/e2e.mjs <folder-with-media> test-output` (on Linux wrap it in `xvfb-run -a`) launches the real app,
  imports media, builds an edit with transitions/titles/grades, plays it, visits every page,
  takes screenshots and renders an export.

## Decisions made along the way

- **Electron + WebGL + FFmpeg** instead of a native app: it runs on any Mac, the GPU does the
  heavy color/compositing work, and FFmpeg handles virtually every format. A native Metal engine
  could come later for 8K/RAW performance.
- **Transitions sit at the start of the incoming clip** and use the outgoing clip's extra footage
  (handles) when available, like most NLEs; if there's no extra footage the last frame is held.
- **Speed changes keep the same footage** (the clip gets longer/shorter) and preserve audio pitch.
- **Video clips are always silent in preview; their sound lives on the linked audio clip**, so
  audio can be edited, faded and mixed independently (unlink with ⌘L).
- Export renders on the GPU in real time steps, so render speed depends on your Mac's GPU;
  "Fast (Apple hardware)" uses the VideoToolbox encoder.

## Roadmap

**Done (v0.1)**
- [x] Media pool with thumbnails, waveforms, automatic optimized media for ProRes/other codecs, offline media detection
- [x] Multi-track video/audio timeline: move, trim, ripple trim, blade, split, overwrite/insert, snapping, marquee select, linked clips, markers, in/out points, track lock/hide/mute/solo, clip colors, enable/disable
- [x] Undo/redo for every edit, save/open projects, autosave + crash restore
- [x] Real-time WebGL preview with J/K/L shuttle, frame stepping, safe-area guides, preview resolution
- [x] Transform (position/zoom/rotation/flip/crop), opacity, blend modes, fades
- [x] 10 transitions (dissolve, dips, wipes, push, zoom, iris)
- [x] Titles with fonts, outline, shadow, background box and 4 animations; solid colors; adjustment clips
- [x] Color page: Lift/Gamma/Gain/Offset wheels with master, primaries, LUT import + 8 built-in looks, bypass, copy/paste grade, apply to all
- [x] Custom curves (Y/R/G/B), blur, sharpen and film grain per clip
- [x] Power windows: circle, rectangle and gradient masks with softness/invert, limiting the grade
- [x] HSL qualifier (secondary correction) with skin/sky/foliage presets and a highlight view
- [x] Subtitles: import .srt onto a subtitle track, export titles as .srt
- [x] Scopes: RGB parade, luma waveform, vectorscope, histogram
- [x] Clip audio EQ (low/mid/high), compressor, noise reduction (export) with a one-click "Voice" preset
- [x] Freeze frame at the playhead (right-click a clip)
- [x] Audio page: mixer with faders, pan, mute/solo, live meters, master bus; clip volume/pan/fades
- [x] Keyframe animation for position, zoom, rotation, opacity and volume (◆ buttons in the Inspector)
- [x] Source viewer with in/out marks and 3-point editing: Insert (F9), Overwrite (F10), Place on Top (F12), Append (Shift+F12)
- [x] Deliver page: presets, H.264/H.265/ProRes/VP9 and Apple hardware encoding, resolution, in/out range rendering, progress + cancel

**Done (v0.2, overnight additions)**
- [x] On-viewer handles: drag/scale/rotate the selected clip on the Edit viewer, drag power windows on the Color viewer
- [x] Slip (Y), roll (Alt-drag a cut) and slide (Alt-drag in slip mode) edits; drag transition length; S/M/L track heights
- [x] Volume line on audio clips (drag, Alt-click for keyframes)
- [x] Serial color nodes (each node is a full correction with its own qualifier/window/LUT)
- [x] Auto color balance and shot match; before/after split wipe; Gallery of saved looks (grab still / apply)
- [x] LUFS loudness meter (momentary, short-term, integrated with gating) and loudness normalization on export (−14/−16/−23 LUFS)
- [x] Render queue (several jobs, render all), audio-only export (WAV/AAC/MP3), export the current frame as PNG
- [x] Reverse clip and stabilize clip (rendered in place with FFmpeg / vid.stab)
- [x] Undo History panel, media pool hover-skimming, welcome screen / project manager with recent projects
- [x] Recovers from GPU resets (WebGL context loss)
- [x] Multiple timelines per project (toolbar switcher + Timelines section in the Media Pool)
- [x] Hue vs Hue, Hue vs Sat, Hue vs Lum and Lum vs Sat curves (per color node)
- [x] Animate color grades with keyframes (exposure, contrast, saturation, hue, temperature, tint, lift/gamma/gain master)
- [x] Track-level audio effects on the mixer: 3-band EQ, compressor, high-pass filter (preview and export)
- [x] Generate optimized media on demand (right-click in the Media Pool) and a Proxy on/off switch in the viewer
- [x] Keyboard power tools: nudge (, .), trim start/end to playhead ([ ], Alt = ripple), match frame (F), replace edit (F11), fit to fill (Shift+F11)
- [x] Speed ramps: smooth slow-mo / speed-up presets per clip (Inspector → Speed ramp), with a speed graph, "ramp" badge, matching preview playback and pitch-kept audio on export
- [x] Green/blue screen keyer (Inspector → Keyer: Green/Blue presets or pick from the viewer, tolerance, softness, spill, shrink, matte view)
- [x] Stylize effects: glow, pixelate, color fringe, lens distortion, mirror/kaleidoscope, posterize, invert
- [x] Smart edit tools (right-click): Detect Scene Cuts, Remove Silences, Close All Gaps; auto-duck music under dialogue (Audio page → Duck)
- [x] Social versions: one click makes a 9:16 / 1:1 / 4:5 copy of the timeline with smart auto reframe that follows the subject; every timeline keeps its own frame size
- [x] Polish: console-style mixer and loudness card, viewer header that fits small windows, Deliver presets for Reels/TikTok/Shorts (9:16), Instagram 1:1 and 4:5 that offer to make the reframed version for you
- [x] Fixed a rare export freeze at the very end (the final audio pad now has a fixed length)
- [x] Reliability pass: export can't hang if FFmpeg fails, cancel always works, atomic project saves, safer undo with media, linked clips stay correctly paired after overwrite/insert, ripple keeps audio in sync, locked tracks are respected

**Next**
- [ ] A curve/graph editor for keyframes
- [ ] Ripple overwrite, speed ramps
- [ ] Parallel/layer color nodes, window tracking
- [ ] Audio buses and more track effects (gate, de-esser, reverb)
- [ ] Speed ramps and optical-flow retiming
- [ ] Multicam editing, compound clips, nested timelines
- [ ] Auto-captions (speech to text)
- [ ] Background render cache and GPU decoding via WebCodecs for 4K/8K smoothness
- [ ] XML/EDL/OTIO interchange with other editors
- [ ] Code signing + notarized macOS builds
