import { useState } from 'react';
import yoinkLogo from '../assets/yoink-splash.png';
import type { LicenseStatus } from '../vite-env';
import { EulaDialog } from './EulaDialog';

type Props = {
  onClose?: () => void;
  showClose?: boolean;
  license?: LicenseStatus | null;
  onActivated?: (status: LicenseStatus) => void;
};

function formatDate(iso: string | null | undefined) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function HelpAbout({ onClose, showClose, license, onActivated }: Props) {
  const [keyInput, setKeyInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showEula, setShowEula] = useState(false);

  const licenseLabel =
    license?.state === 'licensed'
      ? `Licensed until ${formatDate(license.licensedUntil)}`
      : license?.state === 'trial'
        ? `Free trial — ${license.trialDaysLeft} day${license.trialDaysLeft === 1 ? '' : 's'} left`
        : 'Trial ended — enter a security key to unlock';

  const copyInstallCode = async () => {
    if (!license?.installCode) return;
    try {
      await navigator.clipboard.writeText(license.installCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setMsg('Could not copy install code');
    }
  };

  const activate = async () => {
    if (!window.ancaGrab?.activateLicense) return;
    const trimmed = keyInput.trim();
    if (!trimmed) {
      setMsg('Paste a security key first');
      return;
    }
    try {
      setBusy(true);
      setMsg(null);
      const result = await window.ancaGrab.activateLicense(trimmed);
      if (!result.ok || !result.status) {
        setMsg(result.error || 'Activation failed');
        return;
      }
      setKeyInput('');
      setMsg(`Unlocked until ${formatDate(result.status.licensedUntil)}`);
      onActivated?.(result.status);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Activation failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="help-about">
      <div className="help-about-header">
        <img className="help-logo" src={yoinkLogo} alt="YOINK" draggable={false} />
        {showClose && onClose && (
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        )}
      </div>

      <dl className="about-details">
        <div>
          <dt>Version</dt>
          <dd>YOINK Win7 1.0.0</dd>
        </div>
        <div>
          <dt>Made by</dt>
          <dd>Matthew Chernikeeff</dd>
        </div>
        <div>
          <dt>License</dt>
          <dd>
            <span
              className={`license-pill state-${license?.state || 'trial'}`}
            >
              {license ? licenseLabel : 'Checking…'}
            </span>
          </dd>
        </div>
        <div>
          <dt>Install code</dt>
          <dd className="install-code-row">
            <code className="install-code">{license?.installCode || '—'}</code>
            <button
              type="button"
              className="btn"
              disabled={!license?.installCode}
              onClick={() => void copyInstallCode()}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </dd>
        </div>
        <div>
          <dt>Security key</dt>
          <dd className="license-activate">
            <p className="license-hint">
              Send your install code to get a one-year unlock key (starts with{' '}
              <code>Y1.</code>). The same install code works for renewals. The
              free trial is bound to this PC and is not reset by uninstalling.
            </p>
            <div className="license-activate-row">
              <input
                type="text"
                className="license-key-input"
                placeholder="Paste security key"
                value={keyInput}
                disabled={busy}
                onChange={(e) => setKeyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void activate();
                }}
                spellCheck={false}
                autoCapitalize="characters"
              />
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void activate()}
              >
                Unlock
              </button>
            </div>
            {msg && <p className="license-msg">{msg}</p>}
          </dd>
        </div>
        <div>
          <dt>Fast capture</dt>
          <dd>
            Press <strong>Print Screen</strong> to open capture (app can stay in the tray).
            Backups: <strong>Ctrl+PrintScreen</strong>, <strong>Ctrl+Alt+G</strong>, or{' '}
            <strong>Ctrl+Shift+G</strong>.
          </dd>
        </div>
        <div>
          <dt>Editor</dt>
          <dd>
            <strong>Select</strong>: click to edit; drag a dotted rectangle to
            mark a region, then <strong>Ctrl+C</strong> / <strong>Ctrl+X</strong>{' '}
            and <strong>Ctrl+V</strong> to paste it as a separate image in the
            window. <strong>Esc</strong> clears selection.{' '}
            <strong>Ctrl+C</strong> with no marquee copies the full image.{' '}
            <strong>Ctrl+Z</strong> undoes. <strong>Line</strong> /{' '}
            <strong>Arrow</strong>: hold <strong>Shift</strong> for horizontal,
            vertical, or 45°. <strong>Dimension</strong>: click point 1, click
            point 2, drag leaders/label, release, then type.
          </dd>
        </div>
        <div>
          <dt>Files</dt>
          <dd>
            Captures autosave as <strong>.yk</strong> documents in{' '}
            <strong>Pictures\YOINK Images</strong>. Explorer shows image
            thumbnails; reopen in YOINK to keep editing annotations. Use{' '}
            <strong>Folder</strong> to jump there.
          </dd>
        </div>
        <div>
          <dt>GIF capture</dt>
          <dd>
            Record a screen region for up to <strong>30 seconds</strong> (~15
            fps). Press <strong>Esc</strong> or <strong>Stop</strong> to finish
            early. Use <strong>Copy for Teams</strong> for a small looping chat
            GIF (plain Copy is still a single frame).
          </dd>
        </div>
      </dl>

      <footer className="about-copyright">
        <p>
          Copyright © 2026 Matthew Chernikeeff. All rights reserved.
        </p>
        <p>
          This software and its associated materials are protected by copyright
          and intellectual property laws.
        </p>
        <p>
          Unauthorised copying, modification, distribution, reverse engineering,
          resale, or use outside the terms of the applicable licence is
          prohibited.
        </p>
        <p className="about-copyright-actions">
          <button
            type="button"
            className="btn"
            onClick={() => setShowEula(true)}
          >
            View Licence Agreement
          </button>
        </p>
      </footer>
      {showEula && (
        <EulaDialog viewOnly onAccept={() => undefined} onClose={() => setShowEula(false)} />
      )}
    </div>
  );
}
