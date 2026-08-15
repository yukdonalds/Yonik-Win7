import { useEffect, useRef, useState } from 'react';

type Props = {
  width: number;
  height: number;
  disabled?: boolean;
  onCommit: (width: number, height: number) => void;
};

const MIN = 16;
const MAX = 16000;

function clampDim(n: number) {
  return Math.max(MIN, Math.min(MAX, Math.round(n)));
}

export function ImageSizeLabel({ width, height, disabled, onCommit }: Props) {
  const [editing, setEditing] = useState(false);
  const [wText, setWText] = useState(String(width));
  const [hText, setHText] = useState(String(height));
  const aspectRef = useRef(width / Math.max(1, height));
  const wInputRef = useRef<HTMLInputElement>(null);
  const closingRef = useRef(false);

  useEffect(() => {
    if (editing) return;
    setWText(String(width));
    setHText(String(height));
    aspectRef.current = width / Math.max(1, height);
  }, [width, height, editing]);

  useEffect(() => {
    if (!editing) return;
    closingRef.current = false;
    wInputRef.current?.focus();
    wInputRef.current?.select();
  }, [editing]);

  const beginEdit = () => {
    if (disabled) return;
    aspectRef.current = width / Math.max(1, height);
    setWText(String(width));
    setHText(String(height));
    setEditing(true);
  };

  const cancel = () => {
    closingRef.current = true;
    setEditing(false);
    setWText(String(width));
    setHText(String(height));
  };

  const commit = () => {
    if (closingRef.current) return;
    const w = clampDim(Number(wText));
    const h = clampDim(Number(hText));
    if (!Number.isFinite(w) || !Number.isFinite(h)) {
      cancel();
      return;
    }
    closingRef.current = true;
    setEditing(false);
    if (w === width && h === height) return;
    onCommit(w, h);
  };

  const onWidthChange = (raw: string) => {
    setWText(raw);
    const w = Number(raw);
    if (!Number.isFinite(w) || w <= 0) return;
    setHText(String(clampDim(w / aspectRef.current)));
  };

  const onHeightChange = (raw: string) => {
    setHText(raw);
    const h = Number(raw);
    if (!Number.isFinite(h) || h <= 0) return;
    setWText(String(clampDim(h * aspectRef.current)));
  };

  const onFieldKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      commit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  };

  if (editing) {
    return (
      <div
        className="image-size-label editing"
        title="Aspect ratio locked — change width or height"
      >
        <span className="image-size-caption">Resize</span>
        <input
          ref={wInputRef}
          className="image-size-input"
          type="text"
          inputMode="numeric"
          value={wText}
          aria-label="Width"
          disabled={disabled}
          onChange={(e) => onWidthChange(e.target.value)}
          onKeyDown={onFieldKeyDown}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            const root = e.currentTarget.parentElement;
            if (next && root?.contains(next)) return;
            commit();
          }}
        />
        <span className="image-size-x" aria-hidden>
          ×
        </span>
        <input
          className="image-size-input"
          type="text"
          inputMode="numeric"
          value={hText}
          aria-label="Height"
          disabled={disabled}
          onChange={(e) => onHeightChange(e.target.value)}
          onKeyDown={onFieldKeyDown}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            const root = e.currentTarget.parentElement;
            if (next && root?.contains(next)) return;
            commit();
          }}
        />
        <button
          type="button"
          className="btn image-size-apply"
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => commit()}
        >
          Apply
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      className="image-size-label"
      title="Double-click to resize (keeps aspect ratio)"
      disabled={disabled}
      onDoubleClick={(e) => {
        e.preventDefault();
        beginEdit();
      }}
    >
      <span className="image-size-caption">Resize</span>
      <span className="image-size-dims">
        {width} × {height}
      </span>
    </button>
  );
}
