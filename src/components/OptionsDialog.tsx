import { useEffect, useState } from 'react';
import type { AppPreferences } from '../vite-env';
import { isClearCanvasBackground } from '../lib/canvasBackground';
import dropperIcon from '../assets/icon-dropper.png';

type Props = {
  initial: AppPreferences;
  onClose: () => void;
  onSave: (prefs: AppPreferences) => void | Promise<void>;
  /** Pause dialog and let the user click one pixel on the capture. */
  onSampleFromImage?: (draft: AppPreferences) => void;
  canSampleFromImage?: boolean;
};

const CANVAS_PRESETS: { id: string; label: string }[] = [
  { id: 'clear', label: 'Clear' },
  { id: '#ffffff', label: 'White' },
  { id: '#e53935', label: 'Red' },
  { id: '#43a047', label: 'Green' },
  { id: '#1e88e5', label: 'Blue' },
  { id: '#111111', label: 'Black' },
];

function asColorInputValue(hex: string): string {
  const s = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const r = s[1]!;
    const g = s[2]!;
    const b = s[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return '#ffffff';
}

function eventToAccelerator(e: KeyboardEvent): string | null {
  if (e.key === 'Escape') return null;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('CommandOrControl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  // Prefer e.code for F-keys — more reliable than e.key (media/Fn layouts)
  const codeF = /^(?:F([1-9]|1[0-9]|2[0-4]))$/i.exec(e.code || '');
  const keyF = /^(?:F([1-9]|1[0-9]|2[0-4]))$/i.exec(e.key || '');

  let key: string;
  if (codeF) key = `F${codeF[1]}`;
  else if (keyF) key = `F${keyF[1]}`;
  else if (e.key === ' ') key = 'Space';
  else if (e.key === 'PrintScreen' || e.code === 'PrintScreen') key = 'PrintScreen';
  else if (e.key === 'ArrowUp') key = 'Up';
  else if (e.key === 'ArrowDown') key = 'Down';
  else if (e.key === 'ArrowLeft') key = 'Left';
  else if (e.key === 'ArrowRight') key = 'Right';
  else if (e.key.length === 1) key = e.key.toUpperCase();
  else return null; // ignore media keys, browser keys, etc.

  parts.push(key);
  return parts.join('+');
}

export function OptionsDialog({
  initial,
  onClose,
  onSave,
  onSampleFromImage,
  canSampleFromImage,
}: Props) {
  const [canvasBackground, setCanvasBackground] = useState(
    initial.canvasBackground,
  );
  const [captureHotkey, setCaptureHotkey] = useState(initial.captureHotkey);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isClear = isClearCanvasBackground(canvasBackground);
  const isPreset = CANVAS_PRESETS.some((p) => p.id === canvasBackground);

  useEffect(() => {
    setCanvasBackground(initial.canvasBackground);
    setCaptureHotkey(initial.captureHotkey);
  }, [initial.canvasBackground, initial.captureHotkey]);

  useEffect(() => {
    if (!listening) return;
    void window.ancaGrab?.setHotkeyAssignMode?.(true);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setListening(false);
        return;
      }
      const acc = eventToAccelerator(e);
      if (!acc) return;
      setCaptureHotkey(acc);
      setListening(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      void window.ancaGrab?.setHotkeyAssignMode?.(false);
    };
  }, [listening]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const bg = isClearCanvasBackground(canvasBackground)
        ? 'clear'
        : canvasBackground;
      await onSave({ canvasBackground: bg, captureHotkey });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save options');
    } finally {
      setBusy(false);
    }
  };

  const onSample = () => {
    setError(null);
    if (!canSampleFromImage || !onSampleFromImage) {
      setError('Open a capture first, then sample one pixel from it');
      return;
    }
    onSampleFromImage({ canvasBackground, captureHotkey });
  };

  return (
    <div className="options-backdrop" role="presentation" onClick={onClose}>
      <div
        className="options-dialog"
        role="dialog"
        aria-labelledby="options-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="options-header">
          <h2 id="options-title">Options</h2>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </header>

        <div className="options-body">
          <div className="options-field">
            <span className="options-label">Canvas background</span>
            <span className="options-hint">
              Glass under the capture. Clear (checkers) is real transparency —
              eraser and clear-fill punch holes that show this underlay. A solid
              colour shows through those holes instead. Does not change the
              outer workspace.
            </span>

            <div className="options-swatch-row" role="group" aria-label="Canvas presets">
              {CANVAS_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`swatch ${
                    p.id === 'clear' ? 'swatch-transparent' : ''
                  } ${
                    (p.id === 'clear' ? isClear : canvasBackground === p.id)
                      ? 'active'
                      : ''
                  }`}
                  style={
                    p.id === 'clear' ? undefined : { background: p.id }
                  }
                  title={p.label}
                  aria-label={p.label}
                  aria-pressed={
                    p.id === 'clear' ? isClear : canvasBackground === p.id
                  }
                  onClick={() => setCanvasBackground(p.id)}
                />
              ))}
              <button
                type="button"
                className="btn icon-btn options-sample-btn"
                title={
                  canSampleFromImage
                    ? 'Sample one pixel from the capture'
                    : 'Open a capture first to sample'
                }
                aria-label="Sample colour from capture"
                onClick={onSample}
              >
                <img src={dropperIcon} alt="" draggable={false} />
              </button>
            </div>

            <span className="options-colour-row">
              {isClear ? (
                <button
                  type="button"
                  className="options-clear-preview swatch-transparent"
                  title="Clear — checkered transparency (not solid white)"
                  aria-label="Clear canvas background"
                  onClick={() => setCanvasBackground('clear')}
                />
              ) : (
                <input
                  type="color"
                  value={asColorInputValue(canvasBackground)}
                  onChange={(e) => setCanvasBackground(e.target.value)}
                  aria-label="Custom canvas colour"
                />
              )}
              <input
                type="text"
                className="options-hex"
                value={isClear ? 'clear' : canvasBackground}
                spellCheck={false}
                onChange={(e) => {
                  const v = e.target.value.trim().toLowerCase();
                  if (v === 'clear' || v === 'transparent' || v === 'checker') {
                    setCanvasBackground('clear');
                    return;
                  }
                  setCanvasBackground(e.target.value);
                }}
              />
              {!isClear && (
                <span
                  className="options-colour-swatch"
                  style={{ background: canvasBackground }}
                  aria-hidden
                />
              )}
              {!isPreset && !isClear && (
                <span className="options-hint">Custom</span>
              )}
            </span>
            <span className="options-hint">
              Clear shows a checker pattern under erased pixels (real
              transparency on copy/export). The colour picker only appears for
              solid backgrounds — it is not white when Clear is selected.
              Dropper samples a single pixel from the capture (not an average).
            </span>
          </div>

          <label className="options-field">
            <span className="options-label">Capture hotkey</span>
            <span className="options-hotkey-row">
              <code className="options-hotkey-value">{captureHotkey}</code>
              <button
                type="button"
                className={`btn ${listening ? 'primary' : ''}`}
                onClick={() => setListening((v) => !v)}
              >
                {listening ? 'Press a key…' : 'Assign key'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setCaptureHotkey('PrintScreen')}
                title="Reset to Print Screen"
              >
                Reset
              </button>
            </span>
            <span className="options-hint">
              Starts a region capture. F-keys work system-wide (on laptops, turn
              off Fn-lock / media mode with Fn+Esc if needed). Ctrl+PrintScreen
              and Ctrl+Alt+G remain as backups.
            </span>
          </label>

          {error && <p className="options-error">{error}</p>}
        </div>

        <footer className="options-footer">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void save()}
            disabled={busy}
          >
            Save
          </button>
        </footer>
      </div>
    </div>
  );
}
