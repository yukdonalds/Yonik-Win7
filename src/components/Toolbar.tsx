import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  ArrowEnds,
  EditorSettings,
  LineEnd,
  LineStyle,
  RectCorner,
  SelectShape,
  Tool,
} from '../types';
import { VIEW_ZOOM_MAX, VIEW_ZOOM_MIN } from '../lib/viewZoom';
import yoinkLogo from '../assets/yoink-splash.png';
import toolboxIcon from '../assets/icon-toolbox.png';

type Props = {
  settings: EditorSettings;
  onChange: (patch: Partial<EditorSettings>) => void;
  selectedId: string | null;
  /** Annotation type of current selection (for contextual controls) */
  selectedType?: string | null;
  canCurve: boolean;
  isCurved: boolean;
  onToggleCurve: () => void;
  onUndo: () => void;
  canUndo?: boolean;
  onDelete: () => void;
  onCopy: () => void;
  onOpenFolder?: () => void;
  /** Add current selection / marquee to the left Tool Box */
  onAddToToolbox?: () => void;
  /** True when a selection or marquee can be saved to the Tool Box */
  canAddToToolbox?: boolean;
  onNewRegion: () => void;
  onNewScroll: () => void;
  onNewGif?: () => void;
  /** When true, capture actions are disabled (trial/license locked). */
  captureLocked?: boolean;
  gifRecording?: boolean;
  onStopGif?: () => void;
  canPlayGif?: boolean;
  onPlayGif?: () => void;
  onCopyGif?: () => void;
  /** View zoom (1 = 100% / 1:1 pixels). Shown when an image is open. */
  viewZoom?: number;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  /** Click zoom % to return to 100% */
  onZoomReset?: () => void;
  status?: string;
  /** Editing a pasted image as its own canvas */
  pasteEditActive?: boolean;
  onExitPasteEdit?: () => void;
};

type ToolBtn = { id: Tool; label: string; title?: string };

/** Crop / Cut — spaced as their own group between Folder and Select */
const cutTools: ToolBtn[] = [
  { id: 'crop', label: 'Crop' },
  {
    id: 'cut',
    label: 'Cut',
    title:
      'Draw a rectangle — long side sets cut direction, short side is slice width; strip is removed and sewn shut',
  },
];

const tools: ToolBtn[] = [
  {
    id: 'select',
    label: 'Select',
    title:
      'Select region for copy / cut / paste — choose Rectangle, Circle, or Lasso',
  },
  { id: 'draw', label: 'Draw' },
  {
    id: 'eraser',
    label: 'Eraser',
    title: 'Erase the picture — brush size follows Thickness',
  },
  {
    id: 'line',
    label: 'Line',
    title: 'Straight line — hold Shift for horizontal, vertical, or 45°',
  },
  { id: 'rect', label: 'Rectangle' },
  { id: 'ellipse', label: 'Circle' },
  { id: 'arrow', label: 'Arrow' },
  {
    id: 'dimension',
    label: 'Dimension',
    title:
      'Click 1, click 2, drag leaders/label, type — uses Thickness, Text Height & Text Weight',
  },
  { id: 'leader', label: 'Leader' },
  { id: 'note', label: 'Note' },
  {
    id: 'text',
    label: 'Text',
    title: 'Floating text — no background or frame',
  },
];

const ends: { id: ArrowEnds; label: string }[] = [
  { id: 'end', label: '→ End' },
  { id: 'start', label: '← Start' },
  { id: 'both', label: '↔ Both' },
  { id: 'none', label: '— Line' },
];

const lineStyles: { id: LineStyle; label: string; title: string }[] = [
  { id: 'solid', label: 'Solid', title: 'Continuous solid line' },
  { id: 'centre', label: 'Centre', title: 'Centre line (long–short dash)' },
  { id: 'dashed', label: 'Dashed', title: 'Even dashed line' },
];

const lineEnds: {
  id: LineEnd;
  title: string;
  label: string;
}[] = [
  { id: 'round', title: 'Round ends', label: 'Round' },
  { id: 'square', title: 'Square ends', label: 'Square' },
];

/** Classic crop-frame mark (overlapping corner brackets). */
function CropIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M7 2v15h15M17 22V7H2"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

/**
 * Cut = row/column strip delete — offset crosshair like the mockup:
 * thick vertical column × thin horizontal row (short stubs top/left,
 * long arms bottom/right).
 */
function CutIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      {/* Thin horizontal row cut — short left stub, long right arm */}
      <rect x="2" y="6" width="20" height="2.5" fill="currentColor" />
      {/* Wide vertical column cut — short top stub, long bottom arm */}
      <rect x="6" y="2" width="5.5" height="20" fill="currentColor" />
    </svg>
  );
}

/** Select — Windows-style mouse pointer arrow. */
function SelectIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M4.5 3.5v17.5l4.8-4.9 2.9 6.5 2.6-1.2-2.9-6.4h7.1L4.5 3.5z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Draw — smooth freehand S-squiggle. */
function DrawIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M5 18c4 0 3-12 7-12s3 12 7 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Eraser — block eraser. */
function EraserIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M15.5 4.5l4 4-9.5 9.5H6l-2.5-2.5 12-11z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M8 20h12"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Straight line. */
function LineIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M4 18L20 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Rectangle outline. */
function RectIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <rect
        x="4"
        y="6"
        width="16"
        height="12"
        rx="1"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
    </svg>
  );
}

/** Circle / ellipse outline. */
function CircleIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <ellipse
        cx="12"
        cy="12"
        rx="8"
        ry="6.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
    </svg>
  );
}

/** Arrow. */
function ArrowIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M4 18L18 6M11 6h7v7"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Dimension — double-arrow measure line with mid label tick. */
function DimensionIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M3 12h18M5 9l-2 3 2 3M19 9l2 3-2 3"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10 8v8M14 8v8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Leader — line to a callout tip. */
function LeaderIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M5 19l8-8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <rect
        x="11"
        y="4"
        width="9"
        height="7"
        rx="1.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
    </svg>
  );
}

/** Note — sticky note with fold. */
function NoteIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M6 4h9l5 5v11H6V4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M15 4v5h5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Text — capital T. */
function TextIcon() {
  return (
    <svg
      className="tool-glyph-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path
        d="M5 6h14M12 6v13"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ToolGlyph({ id }: { id: Tool }) {
  switch (id) {
    case 'crop':
      return <CropIcon />;
    case 'cut':
      return <CutIcon />;
    case 'select':
      return <SelectIcon />;
    case 'draw':
      return <DrawIcon />;
    case 'eraser':
      return <EraserIcon />;
    case 'line':
      return <LineIcon />;
    case 'rect':
      return <RectIcon />;
    case 'ellipse':
      return <CircleIcon />;
    case 'arrow':
      return <ArrowIcon />;
    case 'dimension':
      return <DimensionIcon />;
    case 'leader':
      return <LeaderIcon />;
    case 'note':
      return <NoteIcon />;
    case 'text':
      return <TextIcon />;
    default:
      return null;
  }
}

function LineEndIcon({ end }: { end: LineEnd }) {
  return (
    <svg
      className="line-end-icon"
      width="28"
      height="14"
      viewBox="0 0 28 14"
      aria-hidden
    >
      {end === 'round' ? (
        <path
          d="M4 7h20"
          stroke="currentColor"
          strokeWidth="8"
          strokeLinecap="round"
        />
      ) : (
        <path
          d="M4 7h20"
          stroke="currentColor"
          strokeWidth="8"
          strokeLinecap="square"
        />
      )}
    </svg>
  );
}

const rectCorners: {
  id: RectCorner;
  title: string;
  label: string;
}[] = [
  { id: 'sharp', title: 'Sharp corners', label: 'Sharp' },
  { id: 'round', title: 'Radius corners', label: 'Radius' },
];

function RectCornerIcon({ corner }: { corner: RectCorner }) {
  // Close-up of one corner so sharp vs radius reads clearly at toolbar size
  return (
    <svg
      className="rect-corner-icon"
      width="22"
      height="22"
      viewBox="0 0 22 22"
      aria-hidden
    >
      {corner === 'round' ? (
        <>
          <path
            d="M3 19V12A9 9 0 0 1 12 3H19"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M12 3v4M3 12h4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            opacity="0.55"
          />
        </>
      ) : (
        <path
          d="M3 19V3H19"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="square"
          strokeLinejoin="miter"
        />
      )}
    </svg>
  );
}

const selectShapes: {
  id: SelectShape;
  label: string;
  title: string;
}[] = [
  {
    id: 'rect',
    label: 'Rectangle',
    title: 'Rectangle selection — drag a box',
  },
  {
    id: 'ellipse',
    label: 'Circle',
    title: 'Ellipse selection — drag an oval',
  },
  {
    id: 'lasso',
    label: 'Lasso',
    title: 'Lasso selection — freehand draw around an area',
  },
];

function SelectShapeIcon({ shape }: { shape: SelectShape }) {
  return (
    <svg
      className="select-shape-icon"
      width="22"
      height="22"
      viewBox="0 0 22 22"
      aria-hidden
    >
      {shape === 'rect' && (
        <rect
          x="4"
          y="5"
          width="14"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray="3 2"
        />
      )}
      {shape === 'ellipse' && (
        <ellipse
          cx="11"
          cy="11"
          rx="7"
          ry="5.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray="3 2"
        />
      )}
      {shape === 'lasso' && (
        <path
          d="M5 14c0-4 2-8 6-8s5 3 6 5c1 2 0 5-2 6s-5 0-6-2-2-4-1-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void window.ancaGrab?.windowIsMaximized?.().then((value) => {
      if (!cancelled && typeof value === 'boolean') setMaximized(value);
    });
    const off = window.ancaGrab?.onWindowMaximizeChange?.((value) => {
      setMaximized(value);
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  if (typeof window === 'undefined' || !window.ancaGrab?.windowMinimize) {
    return null;
  }

  return (
    <div className="window-controls">
      <button
        type="button"
        className="window-control-btn"
        title="Minimize"
        onClick={() => void window.ancaGrab.windowMinimize?.()}
      >
        –
      </button>
      <button
        type="button"
        className="window-control-btn"
        title={maximized ? 'Restore' : 'Maximize'}
        onClick={() => void window.ancaGrab.windowMaximizeToggle?.()}
      >
        {maximized ? '❐' : '□'}
      </button>
      <button
        type="button"
        className="window-control-btn close"
        title="Close"
        onClick={() => void window.ancaGrab.windowClose?.()}
      >
        ×
      </button>
    </div>
  );
}

export function Toolbar({
  settings,
  onChange,
  selectedId,
  selectedType,
  canCurve,
  isCurved,
  onToggleCurve,
  onUndo,
  canUndo,
  onDelete,
  onCopy,
  onOpenFolder,
  onAddToToolbox,
  canAddToToolbox,
  onNewRegion,
  onNewScroll,
  onNewGif,
  captureLocked,
  gifRecording,
  onStopGif,
  canPlayGif,
  onPlayGif,
  onCopyGif,
  viewZoom,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  status,
  pasteEditActive,
  onExitPasteEdit,
}: Props) {
  const selectActive = settings.tool === 'select';
  const lineOptions =
    settings.tool === 'line' || selectedType === 'line';
  const rectOptions =
    settings.tool === 'rect' || selectedType === 'rect';
  const arrowOptions =
    settings.tool === 'arrow' || selectedType === 'arrow';
  const showToolOptions =
    selectActive || lineOptions || arrowOptions || rectOptions || canCurve;

  const toolsHostRef = useRef<HTMLDivElement | null>(null);
  const toolsFitRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const host = toolsHostRef.current;
    const fit = toolsFitRef.current;
    if (!host || !fit) return;

    const applyScale = () => {
      // Prefer transform over zoom — zoom left Copy clipped by a few px on Windows
      fit.style.zoom = '';
      fit.style.transform = '';
      fit.style.width = '100%';
      const main = fit.querySelector('.toolbar-tools-main');
      if (!(main instanceof HTMLElement)) return;
      main.style.width = 'max-content';
      const need = main.scrollWidth;
      main.style.width = '';
      // Keep a small gutter so Copy is never flush-clipped
      const have = Math.max(1, host.clientWidth - 14);
      if (need < 1) return;
      const scale = Math.min(1, have / need);
      if (scale < 0.999) {
        const s = Math.max(0.6, scale);
        fit.style.transformOrigin = 'left top';
        fit.style.transform = `scale(${s})`;
        fit.style.width = `${100 / s}%`;
      }
    };

    applyScale();
    const ro = new ResizeObserver(() => {
      requestAnimationFrame(applyScale);
    });
    ro.observe(host);
    window.addEventListener('resize', applyScale);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', applyScale);
    };
  }, [
    selectActive,
    lineOptions,
    arrowOptions,
    rectOptions,
    canCurve,
    pasteEditActive,
    gifRecording,
    canPlayGif,
    viewZoom,
    selectedId,
    selectedType,
    settings.rectCorner,
    settings.polyline,
  ]);

  return (
    <header className="toolbar">
      <div className="toolbar-titlebar">
        <div className="brand" title="YOINK Win7">
          <img
            className="brand-logo"
            src={yoinkLogo}
            alt="YOINK Win7"
            draggable={false}
          />
        </div>
        {typeof window !== 'undefined' && window.ancaGrab?.popupAppMenu && (
          <nav className="app-menubar" aria-label="Application menu">
            {(['File', 'Edit', 'View', 'About'] as const).map((id) => (
              <button
                key={id}
                type="button"
                className="app-menu-item"
                onClick={() => void window.ancaGrab?.popupAppMenu?.(id)}
              >
                {id}
              </button>
            ))}
          </nav>
        )}
        <WindowControls />
      </div>

      <div className="toolbar-tools" ref={toolsHostRef}>
        <div className="toolbar-tools-fit" ref={toolsFitRef}>
          <div className="toolbar-tools-main">
      {pasteEditActive && onExitPasteEdit && (
        <div className="tool-group paste-edit-exit">
          <button
            type="button"
            className="btn primary"
            onClick={onExitPasteEdit}
            title="Finish editing this paste and return to the full document (Esc)"
          >
            Exit paste
          </button>
        </div>
      )}

      <div className="tool-group">
        <button
          type="button"
          className="btn primary"
          onClick={onNewRegion}
          disabled={!!captureLocked || !!pasteEditActive}
          title={
            pasteEditActive
              ? 'Exit paste edit before capturing'
              : captureLocked
                ? 'Trial ended — activate in About'
                : undefined
          }
        >
          Capture
        </button>
        <button
          type="button"
          className="btn"
          onClick={onNewScroll}
          disabled={!!captureLocked || !!pasteEditActive}
          title={
            pasteEditActive
              ? 'Exit paste edit before capturing'
              : captureLocked
                ? 'Trial ended — activate in About'
                : undefined
          }
        >
          Scroll capture
        </button>
        {onNewGif && (
          <button
            type="button"
            className="btn"
            onClick={onNewGif}
            disabled={!!gifRecording || !!captureLocked || !!pasteEditActive}
            title={
              pasteEditActive
                ? 'Exit paste edit before capturing'
                : captureLocked
                  ? 'Trial ended — activate in About'
                  : 'Record a region as an animated GIF (up to 30 seconds)'
            }
          >
            GIF capture
          </button>
        )}
        {gifRecording && onStopGif && (
          <button
            type="button"
            className="btn danger"
            onClick={onStopGif}
            title="Stop GIF recording"
          >
            Stop GIF
          </button>
        )}
        {canPlayGif && onPlayGif && !gifRecording && (
          <button
            type="button"
            className="btn"
            onClick={onPlayGif}
            title="Play the last recorded GIF at real speed"
          >
            Play GIF
          </button>
        )}
        {canPlayGif && onCopyGif && !gifRecording && (
          <button
            type="button"
            className="btn"
            onClick={onCopyGif}
            title="Copy a small looping Teams GIF for chat paste"
          >
            Copy for Teams
          </button>
        )}
        {onOpenFolder && (
          <button
            type="button"
            className="btn"
            onClick={onOpenFolder}
            title="Open the YOINK Images folder"
          >
            Folder
          </button>
        )}
      </div>

      <div className="tool-group tools tools-cut-group" title="Crop & cut">
        {cutTools.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`btn tool tool-with-glyph ${
              settings.tool === t.id ? 'active' : ''
            }`}
            onClick={() => onChange({ tool: t.id })}
            title={t.title ?? t.label}
          >
            <ToolGlyph id={t.id} />
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      <div className="tool-group tools">
        {tools.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`btn tool tool-with-glyph ${
              settings.tool === t.id ? 'active' : ''
            }`}
            onClick={() => onChange({ tool: t.id })}
            title={t.title ?? t.label}
          >
            <ToolGlyph id={t.id} />
            <span>{t.label}</span>
          </button>
        ))}
        {onAddToToolbox && (
          <button
            type="button"
            className="btn tool tool-with-glyph"
            onClick={onAddToToolbox}
            disabled={!canAddToToolbox}
            title={
              canAddToToolbox
                ? 'Save selected item’s look to Tool Box (colour, thickness, text…)'
                : 'Select a shape, line, note, or text first'
            }
          >
            <img
              className="tool-glyph-icon tool-glyph-img"
              src={toolboxIcon}
              alt=""
              width={16}
              height={16}
              draggable={false}
            />
            <span>Tool Box</span>
          </button>
        )}
      </div>

      <div className="spacer" />

      {viewZoom != null && onZoomIn && onZoomOut && (
        <div className="tool-group zoom-group" title="Zoom view (Ctrl + mouse wheel)">
          <button
            type="button"
            className="btn zoom-btn"
            onClick={onZoomOut}
            disabled={viewZoom <= VIEW_ZOOM_MIN + 1e-6}
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            className="btn zoom-label-btn"
            onClick={onZoomReset}
            disabled={!onZoomReset || Math.abs(viewZoom - 1) < 1e-6}
            title="Reset to 100%"
            aria-label="Reset zoom to 100%"
          >
            {Math.round(viewZoom * 100)}%
          </button>
          <button
            type="button"
            className="btn zoom-btn"
            onClick={onZoomIn}
            disabled={viewZoom >= VIEW_ZOOM_MAX - 1e-6}
            aria-label="Zoom in"
          >
            +
          </button>
        </div>
      )}

      <button
        type="button"
        className="btn"
        onClick={onUndo}
        disabled={!canUndo}
        title="Undo (Ctrl+Z)"
      >
        Undo
      </button>

      {selectedId && selectedType && (
        <button type="button" className="btn danger" onClick={onDelete}>
          Delete
        </button>
      )}
      <button
        type="button"
        className="btn"
        onClick={onCopy}
        title="Copy image or selection (Ctrl+C)"
      >
        Copy
      </button>
          </div>

          <div
            className={`toolbar-options${showToolOptions ? '' : ' is-empty'}`}
            role="toolbar"
            aria-label="Tool options"
            aria-hidden={!showToolOptions}
          >
          {selectActive && (
            <div
              className="tool-group select-shape-group"
              title="Selection shape"
              role="radiogroup"
              aria-label="Selection shape"
            >
              {selectShapes.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={settings.selectShape === s.id}
                  className={`btn tool select-shape-btn ${
                    settings.selectShape === s.id ? 'active' : ''
                  }`}
                  title={s.title}
                  onClick={() => onChange({ selectShape: s.id })}
                >
                  <SelectShapeIcon shape={s.id} />
                  <span>{s.label}</span>
                </button>
              ))}
            </div>
          )}

          {lineOptions && (
            <>
              <div className="tool-group" title="Line style">
                {lineStyles.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`btn tool ${settings.lineStyle === s.id ? 'active' : ''}`}
                    title={s.title}
                    onClick={() => onChange({ lineStyle: s.id })}
                  >
                    {s.label}
                  </button>
                ))}
                <label className="polyline-check">
                  <input
                    type="checkbox"
                    checked={settings.polyline}
                    onChange={(e) => onChange({ polyline: e.target.checked })}
                  />
                  Polyline
                </label>
              </div>
              <div
                className="tool-group line-end-group"
                title="Line end"
                role="radiogroup"
                aria-label="Line end"
              >
                {lineEnds.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    role="radio"
                    aria-checked={settings.lineEnd === e.id}
                    className={`btn tool line-end-btn ${
                      settings.lineEnd === e.id ? 'active' : ''
                    }`}
                    title={e.title}
                    onClick={() => onChange({ lineEnd: e.id })}
                  >
                    <LineEndIcon end={e.id} />
                    <span>{e.label}</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {arrowOptions && (
            <div className="tool-group">
              {ends.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className={`btn tool ${settings.arrowEnds === e.id ? 'active' : ''}`}
                  onClick={() => onChange({ arrowEnds: e.id })}
                >
                  {e.label}
                </button>
              ))}
            </div>
          )}

          {rectOptions && (
            <>
              <div
                className="tool-group rect-corner-group"
                title="Rectangle corners"
                role="radiogroup"
                aria-label="Rectangle corners"
              >
                {rectCorners.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={settings.rectCorner === c.id}
                    className={`btn tool rect-corner-btn ${
                      settings.rectCorner === c.id ? 'active' : ''
                    }`}
                    title={c.title}
                    onClick={() => onChange({ rectCorner: c.id })}
                  >
                    <RectCornerIcon corner={c.id} />
                    <span>{c.label}</span>
                  </button>
                ))}
              </div>
              {settings.rectCorner === 'round' && (
                <label className="slider" title="Corner radius in pixels">
                  <span className="slider-row">
                    <span>Radius</span>
                    <input
                      type="range"
                      min={1}
                      max={80}
                      step={1}
                      value={settings.rectCornerRadius}
                      onChange={(e) =>
                        onChange({
                          rectCorner: 'round',
                          rectCornerRadius: Number(e.target.value),
                        })
                      }
                    />
                    <em>{settings.rectCornerRadius}</em>
                  </span>
                </label>
              )}
            </>
          )}

          {canCurve && (
            <button
              type="button"
              className={`btn ${isCurved ? 'active' : ''}`}
              onClick={onToggleCurve}
              title="Convert arrow to bezier curve"
            >
              {isCurved ? 'Straighten' : 'Bezier curve'}
            </button>
          )}
          </div>
        </div>

        <div
          className={`toolbar-status${
            settings.polyline &&
            (settings.tool === 'line' || selectedType === 'line')
              ? ' status-polyline'
              : ''
          }`}
          role="status"
          aria-live="polite"
        >
          {settings.polyline &&
          (settings.tool === 'line' || selectedType === 'line')
            ? 'Polyline — Esc ends open · Enter closes (fillable + fill boundary)'
            : (status ?? '')}
        </div>
      </div>
    </header>
  );
}
