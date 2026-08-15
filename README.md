# YOINK for Windows 7

Windows 7 screen capture tool inspired by Snagit — region capture, scrolling stitch, and annotation tools.

This repository is the **W7 v1.0.0** project.

## Install (distributable)

Build a single Windows installer:

```bash
npm install
npm run dist
```

Installer output:

`release/YOINK-Setup-1.0.0.exe`

That package is production-locked (ASAR archive, DevTools disabled). Share the Setup `.exe` — no Node/npm needed on the target PC.

## Develop

```bash
npm install
npm run dev
```

Hotkey: **Print Screen** (backups: Ctrl+PrintScreen, Ctrl+Alt+G, Ctrl+Shift+G).

Requires Node.js 20+ and Windows for development builds.
