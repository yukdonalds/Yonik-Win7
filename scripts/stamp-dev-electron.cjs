/**
 * Copy electron.exe → YOINK-dev.exe beside Electron's DLLs (same dist folder)
 * and stamp YOINK metadata so the Windows taskbar jump list does not say "Electron".
 * Must stay next to ffmpeg.dll / etc. — a lone copy in build/ will exit immediately.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const projectDir = path.join(__dirname, '..');
const electronDir = path.join(projectDir, 'node_modules', 'electron', 'dist');
const electronExe = path.join(electronDir, 'electron.exe');
const outExe = path.join(electronDir, 'YOINK-dev.exe');
const icon = path.join(projectDir, 'build', 'icon.ico');
const legacyBuildExe = path.join(projectDir, 'build', 'YOINK-dev.exe');

function findRcedit() {
  const cacheRoot = path.join(
    process.env.LOCALAPPDATA || '',
    'electron-builder',
    'Cache',
    'winCodeSign',
  );
  const preferred = path.join(cacheRoot, 'winCodeSign-2.6.0', 'rcedit-x64.exe');
  if (fs.existsSync(preferred)) return preferred;
  if (!fs.existsSync(cacheRoot)) return null;
  const stack = [cacheRoot];
  while (stack.length) {
    const dir = stack.pop();
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) stack.push(full);
      else if (name.toLowerCase() === 'rcedit-x64.exe') return full;
    }
  }
  return null;
}

function needsRefresh() {
  if (!fs.existsSync(outExe)) return true;
  if (!fs.existsSync(electronExe)) return false;
  return fs.statSync(electronExe).mtimeMs > fs.statSync(outExe).mtimeMs;
}

function copyWithRetry() {
  let lastErr;
  for (let i = 0; i < 5; i++) {
    try {
      fs.copyFileSync(electronExe, outExe);
      return;
    } catch (err) {
      lastErr = err;
      const code = err && err.code;
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') throw err;
      const until = Date.now() + 350;
      while (Date.now() < until) {
        /* wait for file unlock */
      }
    }
  }
  throw lastErr;
}

function main() {
  if (!fs.existsSync(electronExe)) {
    console.error(`[stamp-dev-electron] Missing: ${electronExe}`);
    process.exit(1);
  }

  // Remove broken lone copy from earlier approach (no DLLs beside it)
  try {
    if (fs.existsSync(legacyBuildExe)) fs.unlinkSync(legacyBuildExe);
  } catch {
    /* ignore */
  }

  if (needsRefresh()) {
    copyWithRetry();
    console.log(`[stamp-dev-electron] Copied → ${outExe}`);
  } else {
    console.log(`[stamp-dev-electron] Up to date: ${outExe}`);
  }

  const rcedit = findRcedit();
  if (!rcedit) {
    console.warn(
      '[stamp-dev-electron] rcedit not found — exe renamed only; jump list may still say Electron until a dist has cached winCodeSign.',
    );
    return;
  }

  try {
    const args = [
      outExe,
      '--set-version-string',
      'ProductName',
      'YOINK',
      '--set-version-string',
      'FileDescription',
      'YOINK',
      '--set-version-string',
      'InternalName',
      'YOINK',
      '--set-version-string',
      'OriginalFilename',
      'YOINK-dev.exe',
      '--set-version-string',
      'CompanyName',
      'Matthew Chernikeeff',
    ];
    if (fs.existsSync(icon)) {
      args.push('--set-icon', icon);
    }
    execFileSync(rcedit, args, { stdio: 'inherit' });
    console.log('[stamp-dev-electron] Stamped ProductName/FileDescription = YOINK');
  } catch (err) {
    console.warn(
      '[stamp-dev-electron] rcedit failed (exe may be locked); continuing with copy:',
      err && err.message ? err.message : err,
    );
  }
}

main();
