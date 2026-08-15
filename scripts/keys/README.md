# YOINK license keys

- `yoink-license-private.pem` — signing key for the keygen. Kept in this repo as a backup. **Never ship it** in the Electron app or installer.
- `yoink-license-public.pem` — verify key; also embedded in `electron/license.cjs`.

Anyone with this private key can mint unlock keys for any install code.

## Launcher

```text
npm run license:launcher
```

Creates a desktop shortcut **YOINK Keygen**. Or double-click `scripts/license-keygen.bat`.
