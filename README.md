# Mik's creative apps

This repository holds two separate desktop apps. Each one lives in its own folder, with its own README, dependencies and run steps.

| Folder | What it is |
| --- | --- |
| [`video-editor/`](video-editor/) | **MyVideo**: a DaVinci-Resolve-style video editor (Edit, Color, Audio and Deliver pages). Electron + React + WebGL + FFmpeg. |
| [`3d-studio/`](3d-studio/) | A 3D modeling app (being built in parallel). |

## Running an app

Open a terminal, go into the app's folder and follow its README. For the video editor on a Mac:

```bash
git clone https://github.com/mikhailcdon-hash/MyVisualWorkFlow.git
cd MyVisualWorkFlow/video-editor
npm install
npm start
```

Each app is fully independent: installing or changing one never affects the other.
