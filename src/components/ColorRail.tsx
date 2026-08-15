import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react';
import type { EditorSettings } from '../types';
import {
  COLORS,
  HIGHLIGHT_YELLOW,
  colorWithTranslucency,
  roundStrokeWidth,
  roundTextWeight,
} from '../types';
import dropperIcon from '../assets/icon-dropper.png';
import fillBucketIcon from '../assets/icon-fill-bucket.png';

export const YOINK_STICKER_MIME = 'application/x-yoink-sticker';

/** Solid fill, or CSS var for translucent colour over a checkerboard. */
function swatchPaintStyle(
  color: string,
  translucent: boolean,
): CSSProperties {
  const painted = colorWithTranslucency(color, translucent);
  if (translucent) {
    return { ['--swatch-color' as string]: painted };
  }
  return { background: painted };
}

type Props = {
  settings: EditorSettings;
  onChange: (patch: Partial<EditorSettings>) => void;
};

const STROKE_BASICS = COLORS;

const TEXT_BASICS: { id: string; label: string }[] = [
  { id: '#ffffff', label: 'White' },
  { id: '#111111', label: 'Black' },
  { id: '#e53935', label: 'Red' },
  { id: '#43a047', label: 'Green' },
  { id: '#1e88e5', label: 'Blue' },
  { id: HIGHLIGHT_YELLOW, label: 'Yellow' },
];

const FILL_BASICS: { id: string; label: string; swatch?: string }[] = [
  { id: 'transparent', label: 'Clear / no fill', swatch: undefined },
  { id: '#ffffff', label: 'White', swatch: '#ffffff' },
  { id: '#e53935', label: 'Red', swatch: '#e53935' },
  { id: '#43a047', label: 'Green', swatch: '#43a047' },
  { id: '#1e88e5', label: 'Blue', swatch: '#1e88e5' },
  { id: '#111111', label: 'Black', swatch: '#111111' },
  { id: HIGHLIGHT_YELLOW, label: 'Yellow', swatch: HIGHLIGHT_YELLOW },
];

function TranslucentSwitch({
  checked,
  onChange,
  label,
  title,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  title: string;
}) {
  return (
    <label className="translucent-toggle" title={title}>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={label}
      />
      <span className="translucent-toggle-track" aria-hidden />
      <span>{label}</span>
    </label>
  );
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function RainbowChart({
  onPick,
  title,
}: {
  onPick: (hex: string) => void;
  title: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const hue = (x / Math.max(1, w - 1)) * 360;
        const light = 92 - (y / Math.max(1, h - 1)) * 72;
        const hex = hslToHex(hue, 100, light);
        const i = (y * w + x) * 4;
        img.data[i] = parseInt(hex.slice(1, 3), 16);
        img.data[i + 1] = parseInt(hex.slice(3, 5), 16);
        img.data[i + 2] = parseInt(hex.slice(5, 7), 16);
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, []);

  const pick = (clientX: number, clientY: number) => {
    const canvas = ref.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(
      0,
      Math.min(
        canvas.width - 1,
        Math.floor(((clientX - rect.left) / rect.width) * canvas.width),
      ),
    );
    const y = Math.max(
      0,
      Math.min(
        canvas.height - 1,
        Math.floor(((clientY - rect.top) / rect.height) * canvas.height),
      ),
    );
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
    onPick(
      `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`,
    );
  };

  return (
    <canvas
      ref={ref}
      className="rainbow-chart color-rail-chart"
      width={168}
      height={48}
      title={title}
      onMouseDown={(e) => {
        e.preventDefault();
        pick(e.clientX, e.clientY);
      }}
      onMouseMove={(e) => {
        if (e.buttons !== 1) return;
        pick(e.clientX, e.clientY);
      }}
    />
  );
}

function ModeIcon({ src }: { src: string }) {
  return (
    <img
      className="fill-mode-icon"
      src={src}
      alt=""
      draggable={false}
      aria-hidden="true"
    />
  );
}

/** Permanent stroke + fill colour panels on the right of the canvas. */
export function ColorRail({ settings, onChange }: Props) {
  const fillToolActive = settings.tool === 'fill';
  const strokeIsCustom = !STROKE_BASICS.some((c) => c.id === settings.color);
  const textIsBasic = TEXT_BASICS.some((c) => c.id === settings.textColor);
  const fillIsCustom =
    settings.paintColor !== 'transparent' &&
    !FILL_BASICS.some((c) => c.id === settings.paintColor);

  const railHostRef = useRef<HTMLElement | null>(null);
  const railFitRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const host = railHostRef.current;
    const fit = railFitRef.current;
    if (!host || !fit) return;

    const applyScale = () => {
      fit.style.zoom = '1';
      fit.style.height = 'auto';
      const need = fit.scrollHeight;
      const have = host.clientHeight;
      if (have < 1 || need < 1) return;
      if (need > have) {
        fit.style.zoom = String(Math.max(0.7, have / need));
        fit.style.height = 'auto';
      } else {
        fit.style.zoom = '1';
        fit.style.height = '100%';
      }
    };

    applyScale();
    const ro = new ResizeObserver(applyScale);
    ro.observe(host);
    ro.observe(fit);
    return () => ro.disconnect();
  }, [fillToolActive]);

  return (
    <aside
      ref={railHostRef}
      className="color-rail"
      aria-label="Size, stroke and fill"
    >
      <div className="color-rail-fit" ref={railFitRef}>
      <section className="color-panel color-panel-size" aria-label="Size">
        <label
          className="color-size-row color-size-row-thickness"
          title={
            settings.tool === 'eraser'
              ? 'Eraser brush size (dot diameter)'
              : 'Stroke thickness'
          }
        >
          <span className="color-size-label">Thickness</span>
          <input
            type="range"
            min={0.5}
            max={24}
            step={0.01}
            value={settings.strokeWidth}
            onChange={(e) =>
              onChange({
                strokeWidth: roundStrokeWidth(Number(e.target.value)),
              })
            }
          />
          <em>{roundStrokeWidth(settings.strokeWidth).toFixed(1)}</em>
          <span className="color-size-preview color-size-preview-stroke" aria-hidden>
            <span
              className={`size-sample-dot${
                settings.tool === 'eraser' ? ' eraser' : ''
              }`}
              style={{
                width: roundStrokeWidth(settings.strokeWidth),
                height: roundStrokeWidth(settings.strokeWidth),
                background:
                  settings.tool === 'eraser'
                    ? undefined
                    : colorWithTranslucency(
                        settings.color,
                        settings.strokeTranslucent,
                      ),
              }}
            />
          </span>
        </label>

        <div className="color-size-text-block" aria-label="Text size">
          <div className="color-size-text-sliders">
            <label
              className="color-size-row color-size-row-text"
              title="Text height (font size)"
            >
              <span className="color-size-label">Text Height</span>
              <input
                type="range"
                min={10}
                max={48}
                value={settings.fontSize}
                onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
              />
              <em>{settings.fontSize}</em>
            </label>
            <label
              className="color-size-row color-size-row-text"
              title="Text weight — line thickness of the letters"
            >
              <span className="color-size-label">Text Weight</span>
              <input
                type="range"
                min={0}
                max={8}
                step={0.1}
                value={settings.textWeight}
                onChange={(e) =>
                  onChange({ textWeight: roundTextWeight(Number(e.target.value)) })
                }
              />
              <em>{roundTextWeight(settings.textWeight).toFixed(1)}</em>
            </label>
          </div>
          <span
            className="color-size-preview color-size-preview-text size-sample-a"
            aria-hidden
            style={{
              fontSize: settings.fontSize,
              color: colorWithTranslucency(
                settings.textColor,
                settings.strokeTranslucent,
              ),
              WebkitTextStroke:
                settings.textWeight > 0.05
                  ? `${roundTextWeight(settings.textWeight)}px ${colorWithTranslucency(
                      settings.textColor,
                      settings.strokeTranslucent,
                    )}`
                  : undefined,
            }}
          >
            A
          </span>
        </div>
      </section>

      <section className="color-panel color-panel-colors" aria-label="Stroke">
        <header className="color-panel-head">
          <h2>Stroke</h2>
          <span
            className={`paint-preview ${strokeIsCustom ? '' : 'is-preset'}${
              settings.strokeTranslucent ? ' has-checker' : ''
            }`}
            style={swatchPaintStyle(settings.color, settings.strokeTranslucent)}
            title={`Stroke: ${settings.color}`}
          />
        </header>

        <div className="color-panel-tools-row" role="group" aria-label="Stroke colours">
          <button
            type="button"
            className={`btn tool icon-btn ${settings.strokeSample ? 'active' : ''}`}
            title="Sample dropper — click the image to pick a stroke colour"
            onClick={() =>
              onChange(
                settings.strokeSample
                  ? { strokeSample: false }
                  : { tool: 'draw', strokeSample: true },
              )
            }
            aria-label="Sample stroke colour"
          >
            <ModeIcon src={dropperIcon} />
          </button>
          {STROKE_BASICS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`swatch ${
                settings.color === c.id && !settings.strokeSample ? 'active' : ''
              }${settings.strokeTranslucent ? ' has-checker' : ''}`}
              style={swatchPaintStyle(c.id, settings.strokeTranslucent)}
              title={c.label}
              onClick={() => onChange({ color: c.id, strokeSample: false })}
              aria-label={c.label}
            />
          ))}
        </div>

        <TranslucentSwitch
          checked={settings.strokeTranslucent}
          onChange={(strokeTranslucent) => onChange({ strokeTranslucent })}
          label="Translucent"
          title="Stroke / text at 45% opacity (marker look)"
        />

        <RainbowChart
          title="Colour board — click to pick a stroke colour"
          onPick={(hex) => onChange({ color: hex, strokeSample: false })}
        />
      </section>

      <section className="color-panel color-panel-colors" aria-label="Fill">
        <header className="color-panel-head">
          <h2>Fill</h2>
          <span
            className={`paint-preview ${
              settings.paintColor === 'transparent' ? 'swatch-transparent' : ''
            } ${fillIsCustom ? '' : 'is-preset'}${
              settings.fillTranslucent &&
              settings.paintColor !== 'transparent'
                ? ' has-checker'
                : ''
            }`}
            style={
              settings.paintColor === 'transparent'
                ? undefined
                : swatchPaintStyle(
                    settings.paintColor,
                    settings.fillTranslucent,
                  )
            }
            title={`Fill: ${settings.paintColor}`}
          />
        </header>

        <div className="color-panel-tools-row" role="group" aria-label="Fill colours">
          <button
            type="button"
            className={`btn tool icon-btn ${
              fillToolActive && settings.fillMode === 'sample' ? 'active' : ''
            }`}
            title="Sample dropper — click the image or chart to pick a fill colour"
            onClick={() => onChange({ tool: 'fill', fillMode: 'sample' })}
            aria-label="Sample fill colour"
          >
            <ModeIcon src={dropperIcon} />
          </button>
          <button
            type="button"
            className={`btn tool icon-btn ${
              fillToolActive && settings.fillMode === 'pour' ? 'active' : ''
            }`}
            title="Paint bucket — click a region to pour fill"
            onClick={() => onChange({ tool: 'fill', fillMode: 'pour' })}
            aria-label="Pour fill"
          >
            <ModeIcon src={fillBucketIcon} />
          </button>
          {FILL_BASICS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`swatch ${
                c.id === 'transparent' ? 'swatch-transparent' : ''
              } ${settings.paintColor === c.id ? 'active' : ''}${
                settings.fillTranslucent && c.id !== 'transparent'
                  ? ' has-checker'
                  : ''
              }`}
              style={
                c.id === 'transparent'
                  ? undefined
                  : swatchPaintStyle(c.id, settings.fillTranslucent)
              }
              title={c.label}
              onClick={() =>
                onChange({
                  paintColor: c.id,
                  // Keep shape fill in sync for rect / ellipse / note
                  fill: c.id,
                })
              }
              aria-label={c.label}
            />
          ))}
        </div>

        <TranslucentSwitch
          checked={settings.fillTranslucent}
          onChange={(fillTranslucent) => onChange({ fillTranslucent })}
          label="Translucent"
          title="Fill / pour at 45% opacity (marker / highlighter)"
        />

        <RainbowChart
          title="Colour board — click to pick a fill colour"
          onPick={(hex) =>
            onChange({
              paintColor: hex,
              fill: hex,
            })
          }
        />

        {fillToolActive && settings.fillMode === 'pour' && (
          <label
            className="slider color-rail-bleed"
            title="Live edge tolerance — drag after pouring to grow or shrink the fill"
          >
            <span>Bleed</span>
            <input
              type="range"
              min={0}
              max={100}
              value={settings.fillTolerance}
              onChange={(e) =>
                onChange({ fillTolerance: Number(e.target.value) })
              }
            />
            <em>{settings.fillTolerance}</em>
          </label>
        )}
      </section>

      <section className="color-panel color-panel-text-colors" aria-label="Text Colour">
        <header className="color-panel-head">
          <h2>Text Colour</h2>
          <span
            className={`paint-preview ${textIsBasic ? '' : 'is-preset'}${
              settings.strokeTranslucent ? ' has-checker' : ''
            }`}
            style={swatchPaintStyle(settings.textColor, settings.strokeTranslucent)}
            title={`Text colour: ${settings.textColor}`}
          />
        </header>
        <div className="color-panel-tools-row" role="group" aria-label="Text colours">
          {TEXT_BASICS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`swatch ${
                settings.textColor === c.id ? 'active' : ''
              }${settings.strokeTranslucent ? ' has-checker' : ''}`}
              style={swatchPaintStyle(c.id, settings.strokeTranslucent)}
              title={c.label}
              onClick={() => onChange({ textColor: c.id })}
              aria-label={c.label}
            />
          ))}
        </div>
      </section>
      </div>
    </aside>
  );
}
