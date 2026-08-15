/**
 * Embed build/icon.ico and Windows version/copyright strings into Yoink-win7.exe.
 * Needed because win.signAndEditExecutable is false (winCodeSign extract
 * fails on this machine without symlink privilege), so electron-builder
 * never runs rcedit itself.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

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

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const info = context.packager.appInfo;
  const exeName = `${info.productFilename}.exe`;
  const exe = path.join(context.appOutDir, exeName);
  const icon = path.join(context.packager.projectDir, 'build', 'icon.ico');

  if (!fs.existsSync(exe)) {
    console.warn(`[afterPack-set-icon] EXE not found: ${exe}`);
    return;
  }

  const rcedit = findRcedit();
  if (!rcedit) {
    throw new Error(
      '[afterPack-set-icon] rcedit-x64.exe not found under %LOCALAPPDATA%\\electron-builder\\Cache\\winCodeSign. ' +
        'Run a failed dist once or extract winCodeSign-2.6.0 there.',
    );
  }

  const args = [exe];
  if (fs.existsSync(icon)) {
    args.push('--set-icon', icon);
  } else {
    console.warn(`[afterPack-set-icon] Icon not found: ${icon}`);
  }

  const copyright =
    info.copyright ||
    'Copyright © 2026 Matthew Chernikeeff. All rights reserved.';
  const company = info.companyName || 'Matthew Chernikeeff';
  const product = info.productName || 'YOINK Win7';
  const description =
    info.description ||
    'YOINK Win7 — screen capture with scrolling stitch and annotations';
  // Windows file version wants a.b.c.d
  const ver = String(info.version || '0.0.0').split(/[^\d]+/).filter(Boolean);
  while (ver.length < 4) ver.push('0');
  const fileVersion = ver.slice(0, 4).join('.');

  args.push(
    '--set-version-string',
    'LegalCopyright',
    copyright,
    '--set-version-string',
    'CompanyName',
    company,
    '--set-version-string',
    'FileDescription',
    description,
    '--set-version-string',
    'ProductName',
    product,
    '--set-version-string',
    'ProductVersion',
    String(info.version || fileVersion),
    '--set-version-string',
    'OriginalFilename',
    exeName,
    '--set-file-version',
    fileVersion,
    '--set-product-version',
    fileVersion,
  );

  console.log(
    `[afterPack-set-icon] ${path.basename(rcedit)} -> ${exeName} (icon + copyright)`,
  );
  execFileSync(rcedit, args, { stdio: 'inherit' });
};
