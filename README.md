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

`release/Yoink-win7-1.0.0.exe`

That package is production-locked (ASAR archive, DevTools disabled) and uses Electron 22 — the last Chromium that still runs on Windows 7. Share the Setup `.exe` — no Node/npm needed on the target PC.

Windows 7 needs **SP1**, the **SHA-2 code-signing update** (KB4474419), and the **Universal C Runtime**. .NET Framework 4 is required for Explorer `.yk` thumbnails.

## Develop

```bash
npm install
npm run dev
```

Hotkey: **Print Screen** (backups: Ctrl+PrintScreen, Ctrl+Alt+G, Ctrl+Shift+G).

Requires Node.js 20+ and Windows for development builds.
