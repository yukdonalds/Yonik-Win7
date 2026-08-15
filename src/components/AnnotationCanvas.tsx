import {
  cloneElement,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Stage,
  Layer,
  Image as KonvaImage,
  Rect,
  Ellipse,
  Arrow,
  Line,
  Text,
  Group,
  Circle,
  Transformer,
} from 'react-konva';
import type Konva from 'konva';
import { v4 as uuid } from 'uuid';
import type {
  Annotation,
  ArrowAnno,
  DimensionAnno,
  EditorSettings,
  ImageAnno,
  LeaderAnno,
  LineAnno,
  NoteAnno,
  TextAnno,
} from '../types';
import {
  annoLetterColor,
  colorWithTranslucency,
  isClosedLineAnno,
  konvaFill,
  konvaStroke,
  lineAnnoPoints,
  lineDash,
  lineEndCap,
  rectCornerRadius,
  roundStrokeWidth,
  textGlyphStrokeProps,
} from '../types';
import {
  constrainToOctant,
  cubicPoint,
  defaultCurveControls,
  endTangentAngle,
  startTangentAngle,
} from '../lib/geometry';
import { dimensionGeometry, dimensionOffsetFromPointer } from '../lib/dimension';
import { computeContentLayout, contentBounds } from '../lib/bounds';
import {
  bringIdsToFront,
  sendIdsToBack,
  translateAnnotations,
} from '../lib/annoMove';
import { CAPTURE_IMAGE_ID, isCaptureImageId } from '../lib/resize';
import { loadImage } from '../lib/stitch';
import {
  marqueeIsValid,
  takePrimedSnippetBitmap,
  type MarqueeSelection,
} from '../lib/marquee';
import {
  getCheckerTile,
  isClearCanvasBackground,
} from '../lib/canvasBackground';
import { clampViewZoom, stepViewZoom } from '../lib/viewZoom';
import {
  disposeOppositeRotateHandle,
  ensureOppositeRotateHandle,
} from '../lib/oppositeRotateHandle';
import { normalizeCropRect, normalizeCropRectBounds, type CropRect } from '../lib/crop';
import { cutStripBounds, resolveCutFromRect } from '../lib/cut';
import {
  fitNoteBoxToSize,
  leaderAttachPoint,
  measureDimLabel,
  measureFloatingText,
  measureNoteBox,
  NOTE_LINE,
  NOTE_MIN_W,
  NOTE_PAD,
  TEXT_PAD,
  noteTextInset,
} from '../lib/noteBox';

/** Full bounding-box hit so image annotations select on any click in their bounds. */
const fullBoundsHitFunc = (context: Konva.Context, shape: Konva.Shape) => {
  context.beginPath();
  context.rect(0, 0, shape.width(), shape.height());
  context.closePath();
  context.fillStrokeShape(shape);
};

/** Stroke-only hit so hollow frames don't block shapes visible underneath. */
const strokeOnlyRectHitFunc = (context: Konva.Context, shape: Konva.Shape) => {
  context.beginPath();
  context.rect(0, 0, shape.width(), shape.height());
  context.closePath();
  context.strokeShape(shape);
};

const strokeOnlyEllipseHitFunc = (context: Konva.Context, shape: Konva.Shape) => {
  const rx = Math.max(1, (shape as Konva.Ellipse).radiusX());
  const ry = Math.max(1, (shape as Konva.Ellipse).radiusY());
  context.beginPath();
  context.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  context.closePath();
  context.strokeShape(shape);
};

const filledEllipseHitFunc = (context: Konva.Context, shape: Konva.Shape) => {
  const rx = Math.max(1, (shape as Konva.Ellipse).radiusX());
  const ry = Math.max(1, (shape as Konva.Ellipse).radiusY());
  context.beginPath();
  context.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  context.closePath();
  context.fillStrokeShape(shape);
};

type Props = {
  image: HTMLImageElement;
  annotations: Annotation[];
  setAnnotations: React.Dispatch<React.SetStateAction<Annotation[]>>;
  settings: EditorSettings;
  selectedId: string | null;
  /** All highlighted annotation ids (shift multi-select / groups) */
  selectedIds?: string[];
  onSelect: (id: string | null, opts?: { shift?: boolean }) => void;
  stageRef: React.RefObject<Konva.Stage | null>;
  /** Absolute view scale (1 = 100% / 1:1 pixels). */
  viewZoom?: number;
  onViewZoomChange?: (zoom: number) => void;
  /** Bump only for a new capture — triggers one-shot fit-to-workspace. */
  fitToViewToken?: number;
  onRequestSelectTool?: () => void;
  onCrop?: (rect: CropRect) => void;
  onCut?: (rect: CropRect) => void;
  onFillAt?: (x: number, y: number) => void;
  /** Sample stroke colour from the capture (draw dropper). */
  onSampleStrokeAt?: (x: number, y: number) => void;
  /** Freehand eraser — punches transparent brush strokes into the capture. */
  onEraseStroke?: (points: number[], strokeWidth: number) => void;
  /** Resample capture (+ annotations) to a new pixel size. */
  onResizeImage?: (width: number, height: number) => void;
  /** Select-tool dotted marquee for copy/cut/paste */
  onMarqueeChange?: (sel: MarqueeSelection | null) => void;
  /** Parent marquee — null clears the on-canvas dotted rect after cut/delete */
  marqueeRect?: MarqueeSelection | null;
  onHistoryCheckpoint?: () => void;
  /** True while handles/boxes are being dragged — parent should skip autosave. */
  onInteractionChange?: (active: boolean) => void;
  /**
   * Underlay behind the capture (shows through eraser holes).
   * 'clear' = checkered; otherwise a solid CSS colour.
   */
  canvasBackground?: string;
  /**
   * When set, the next click samples exactly one capture pixel and calls this
   * (used by Options canvas-background dropper).
   */
  onPixelPick?: (x: number, y: number) => void;
  /** Last click in image space — used for paste placement. */
  onImagePoint?: (p: { x: number; y: number }) => void;
  /** Double-click a pasted image to edit it as its own canvas. */
  onEnterPasteEdit?: (annoId: string) => void;
  /** When true, crop clamps to the paste bitmap (not content pads). */
  pasteEditActive?: boolean;
  /** Drop a library sticker (id) at image-space point */
  onStickerDrop?: (stickerId: string, at: { x: number; y: number }) => void;
  /** After resize of a placed sticker instance — remember place size */
  onStickerPlaceSize?: (
    stickerId: string,
    width: number,
    height: number,
  ) => void;
};

type DimPlace =
  | { phase: 'p1'; x1: number; y1: number }
  | { phase: 'p2'; x1: number; y1: number; x2: number; y2: number }
  | {
      phase: 'dragging';
      id: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      offset: number;
    };

type DragStart = {
  x: number;
  y: number;
} | null;

type TextEdit = {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
};

function arrowPoints(a: ArrowAnno): number[] {
  if (!a.curved) return [a.x1, a.y1, a.x2, a.y2];
  const pts: number[] = [];
  const steps = 32;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = cubicPoint(t, a.x1, a.y1, a.c1x, a.c1y, a.c2x, a.c2y, a.x2, a.y2);
    pts.push(p.x, p.y);
  }
  return pts;
}

/** Arrowhead size from stroke — a touch larger so tips stay readable. */
function arrowHeadSize(strokeWidth: number) {
  const sw = Math.max(0.5, strokeWidth);
  return {
    length: Math.max(8, 4.5 + sw * 1.25),
    width: Math.max(6, 3.2 + sw * 0.95),
  };
}

/** Vertex / endpoint drag dots (radius). Transformer anchors use 2× this. */
const HANDLE_NODE_RADIUS = 4;

function Head({
  x,
  y,
  angle,
  color,
  size,
}: {
  x: number;
  y: number;
  angle: number;
  color: string;
  size: number;
}) {
  if (!color) return null;
  // Filled triangular tip; tip at (x,y), base behind along `angle`
  const { length: len, width: w } = arrowHeadSize(size);
  const bx = x - Math.cos(angle) * len;
  const by = y - Math.sin(angle) * len;
  const px = Math.cos(angle + Math.PI / 2) * (w / 2);
  const py = Math.sin(angle + Math.PI / 2) * (w / 2);
  return (
    <Line
      points={[x, y, bx + px, by + py, bx - px, by - py]}
      closed
      fill={color}
      stroke={color}
      strokeWidth={Math.max(1, size * 0.25)}
      lineJoin="round"
      lineCap="round"
      listening={false}
    />
  );
}

/** Shorten polyline so the shaft meets the arrowhead base instead of the tip. */
function trimShaftEnd(
  pts: number[],
  angle: number,
  trim: number,
): number[] {
  if (pts.length < 4 || trim <= 0) return pts;
  const out = pts.slice();
  const i = out.length - 2;
  out[i] = out[i] - Math.cos(angle) * trim;
  out[i + 1] = out[i + 1] - Math.sin(angle) * trim;
  return out;
}

function trimShaftStart(
  pts: number[],
  angleOutward: number,
  trim: number,
): number[] {
  if (pts.length < 4 || trim <= 0) return pts;
  const out = pts.slice();
  // angleOutward points out of the shaft; step inward = opposite
  out[0] = out[0] - Math.cos(angleOutward) * trim;
  out[1] = out[1] - Math.sin(angleOutward) * trim;
  return out;
}

/** Apply a group's transform to flat points, then reset the group. */
function bakeGroupPoints(group: Konva.Group, points: number[]): number[] {
  const t = group.getTransform();
  const out: number[] = [];
  for (let i = 0; i < points.length; i += 2) {
    const p = t.point({ x: points[i], y: points[i + 1] });
    out.push(p.x, p.y);
  }
  group.rotation(0);
  group.scaleX(1);
  group.scaleY(1);
  group.position({ x: 0, y: 0 });
  return out;
}

export function AnnotationCanvas({
  image,
  annotations,
  setAnnotations,
  settings,
  selectedId,
  selectedIds: selectedIdsProp,
  onSelect,
  stageRef,
  viewZoom = 1,
  onViewZoomChange,
  fitToViewToken = 0,
  onRequestSelectTool,
  onCrop,
  onCut,
  onFillAt,
  onSampleStrokeAt,
  onEraseStroke,
  onResizeImage,
  onMarqueeChange,
  marqueeRect: marqueeRectProp,
  onHistoryCheckpoint,
  onInteractionChange,
  canvasBackground = 'clear',
  onPixelPick,
  onImagePoint,
  onEnterPasteEdit,
  pasteEditActive = false,
  onStickerDrop,
  onStickerPlaceSize,
}: Props) {
  const selectedIds = selectedIdsProp ?? (selectedId ? [selectedId] : []);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const isSelected = (id: string) => selectedIdSet.has(id);
  /** Move/resize only when idle — place tools must not steal the first click */
  const canManipulate = (id: string) =>
    !textEdit && settings.tool === 'none' && isSelected(id);
  const canvasBgClear = isClearCanvasBackground(canvasBackground);
  const checkerTile = useMemo(() => getCheckerTile(), []);
  const [draft, setDraft] = useState<Annotation | null>(null);
  /** Live eraser brush path (image-space points) while dragging */
  const [eraseStroke, setEraseStroke] = useState<{
    points: number[];
    strokeWidth: number;
  } | null>(null);
  /** Eraser hover cursor — brush outline before / during stroke */
  const [eraserCursor, setEraserCursor] = useState<{
    x: number;
    y: number;
  } | null>(null);
  /** Live capture drag-resize — grows the stage with the drag */
  const [liveCaptureResize, setLiveCaptureResize] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  /** Freeze view scale while drag-resizing so the canvas grows instead of shrinking */
  const [frozenViewScale, setFrozenViewScale] = useState<number | null>(null);
  const appliedFitTokenRef = useRef(0);
  const viewZoomRef = useRef(viewZoom);
  viewZoomRef.current = viewZoom;
  /** After Ctrl+wheel zoom, keep the image point under the cursor. */
  const pendingZoomScrollRef = useRef<{
    mouseX: number;
    mouseY: number;
    contentX: number;
    contentY: number;
  } | null>(null);
  const liveCaptureResizeRaf = useRef<number | null>(null);
  const pendingLiveCaptureResize = useRef<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const fitScaleRef = useRef(1);
  const liveAnnoGroupRef = useRef<Konva.Group | null>(null);
  /** Available pixels in .canvas-shell — used so new captures fit the workspace */
  const [viewportPx, setViewportPx] = useState({ w: 800, h: 560 });
  const [dimPlace, setDimPlace] = useState<DimPlace | null>(null);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const cropRectRef = useRef<CropRect | null>(null);
  cropRectRef.current = cropRect;
  const [selectMarquee, setSelectMarquee] = useState<MarqueeSelection | null>(
    null,
  );
  const marqueeTool = settings.tool === 'crop' || settings.tool === 'cut';
  const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    id: string;
    x: number;
    y: number;
    /** Snapshot of selection when menu opened (survives any post-open clear) */
    ids: string[];
  } | null>(null);
  const [snippetImages, setSnippetImages] = useState<
    Record<string, HTMLImageElement>
  >({});
  const selectGesture = useRef<{
    start: { x: number; y: number };
    target: 'capture' | 'empty';
    moved: boolean;
  } | null>(null);
  /**
   * Local geometry while dragging handles. Ref is always current; React state
   * is flushed at most once per animation frame so the Stage isn't reconciled
   * on every pointer event.
   */
  const liveDragRef = useRef<{
    id: string;
    patch: Partial<Annotation>;
  } | null>(null);
  const [liveDrag, setLiveDrag] = useState<{
    id: string;
    patch: Partial<Annotation>;
  } | null>(null);
  const liveDragRaf = useRef<number | null>(null);
  const interactingRef = useRef(false);
  const dragStart = useRef<DragStart>(null);
  const dragHistoryArmed = useRef(false);
  /** close=true → join last point to first, then commit; false → commit open path */
  const finishPolylineDraftRef = useRef<(close: boolean) => void>(() => {});
  const trRef = useRef<Konva.Transformer>(null);
  /** One transformer per selected annotation so each shows handles when multi-selecting */
  const trByIdRef = useRef<Map<string, Konva.Transformer>>(new Map());
  const wrapRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const armDragHistory = () => {
    if (dragHistoryArmed.current) return;
    dragHistoryArmed.current = true;
    onHistoryCheckpoint?.();
  };

  const patchLiveDrag = (next: { id: string; patch: Partial<Annotation> }) => {
    liveDragRef.current = next;
    if (liveDragRaf.current != null) return;
    liveDragRaf.current = window.requestAnimationFrame(() => {
      liveDragRaf.current = null;
      setLiveDrag(liveDragRef.current);
    });
  };

  const clearTransformer = () => {
    const tr = trRef.current;
    if (tr) {
      tr.nodes([]);
      tr.getLayer()?.batchDraw();
    }
    trByIdRef.current.forEach((t) => {
      t.nodes([]);
    });
  };

  /** Position-drag: detach resize handles so they don't fight Konva drag. */
  const beginDragInteract = () => {
    interactingRef.current = true;
    clearTransformer();
    onInteractionChange?.(true);
  };

  /** Resize/rotate via Transformer — keep handles attached. */
  const beginTransformInteract = () => {
    interactingRef.current = true;
    onInteractionChange?.(true);
  };

  const shiftHeldRef = useRef(false);
  const ctrlHeldRef = useRef(false);
  const transformingIdsRef = useRef(new Set<string>());

  const ROTATION_SNAP_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315];

  const applyRotationShiftLock = (shift: boolean) => {
    const apply = (tr: Konva.Transformer | null | undefined) => {
      if (!tr) return;
      // Wide tolerance = always lock to nearest 45° while Shift is held
      tr.rotationSnaps(shift ? ROTATION_SNAP_ANGLES : []);
      tr.rotationSnapTolerance(shift ? 22.5 : 5);
    };
    apply(trRef.current);
    trByIdRef.current.forEach((t) => apply(t));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        shiftHeldRef.current = e.type === 'keydown';
        applyRotationShiftLock(shiftHeldRef.current);
      }
      if (e.key === 'Control' || e.key === 'Meta') {
        ctrlHeldRef.current = e.type === 'keydown';
      }
    };
    const clearMods = () => {
      shiftHeldRef.current = false;
      ctrlHeldRef.current = false;
      applyRotationShiftLock(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', clearMods);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', clearMods);
    };
  }, []);

  const isAdditiveSelect = (ev?: MouseEvent | TouchEvent | PointerEvent | null) =>
    Boolean(
      shiftHeldRef.current ||
        ctrlHeldRef.current ||
        ev?.shiftKey ||
        (ev as MouseEvent | undefined)?.ctrlKey ||
        (ev as MouseEvent | undefined)?.metaKey,
    );

  const beginShapeTransform = (id: string) => {
    transformingIdsRef.current.add(id);
    applyRotationShiftLock(shiftHeldRef.current);
    beginTransformInteract();
  };

  const endShapeTransform = () => {
    transformingIdsRef.current.clear();
    endInteract();
  };

  const endInteract = () => {
    if (liveDragRaf.current != null) {
      window.cancelAnimationFrame(liveDragRaf.current);
      liveDragRaf.current = null;
    }
    liveDragRef.current = null;
    setLiveDrag(null);
    interactingRef.current = false;
    onInteractionChange?.(false);
    dragHistoryArmed.current = false;
    // Re-attach resize handles after the commit render
    window.requestAnimationFrame(() => syncTransformer());
  };

  const findAnnoIdFromNode = (start: Konva.Node | null): string | null => {
    let node: Konva.Node | null = start;
    while (node) {
      const nid = node.id();
      if (nid?.startsWith('anno-')) return nid.slice('anno-'.length);
      const named = node
        .name()
        ?.split(/\s+/)
        .find((part) => part.startsWith('anno-'));
      if (named) return named.slice('anno-'.length);
      node = node.getParent();
    }
    return null;
  };

  const actionIdsFor = (id: string) => {
    if (ctxMenu?.ids && ctxMenu.ids.length > 1 && ctxMenu.ids.includes(id)) {
      return ctxMenu.ids.filter((x) => !isCaptureImageId(x));
    }
    if (selectedIdSet.has(id) && selectedIds.length > 1) return [...selectedIds];
    return [id];
  };

  const bringAnnotationToFront = (id: string) => {
    const ids = actionIdsFor(id);
    onHistoryCheckpoint?.();
    setAnnotations((prev) => bringIdsToFront(prev, ids));
    onSelect(id);
    setCtxMenu(null);
  };

  const sendAnnotationToBack = (id: string) => {
    const ids = actionIdsFor(id);
    onHistoryCheckpoint?.();
    setAnnotations((prev) => sendIdsToBack(prev, ids));
    onSelect(id);
    setCtxMenu(null);
  };

  const groupSelected = () => {
    const ids = (ctxMenu?.ids ?? selectedIds).filter((id) => !isCaptureImageId(id));
    if (ids.length < 2) {
      setCtxMenu(null);
      return;
    }
    onHistoryCheckpoint?.();
    const gid = uuid();
    const idSet = new Set(ids);
    setAnnotations((prev) =>
      prev.map((a) => (idSet.has(a.id) ? { ...a, groupId: gid } : a)),
    );
    setCtxMenu(null);
  };

  const ungroupSelected = () => {
    const ids = (ctxMenu?.ids ?? selectedIds).filter((id) => !isCaptureImageId(id));
    if (ids.length === 0) {
      setCtxMenu(null);
      return;
    }
    onHistoryCheckpoint?.();
    setAnnotations((prev) => {
      const gids = new Set(
        prev
          .filter((a) => ids.includes(a.id) && a.groupId)
          .map((a) => a.groupId!),
      );
      if (gids.size === 0) return prev;
      return prev.map((a) =>
        a.groupId && gids.has(a.groupId) ? { ...a, groupId: undefined } : a,
      );
    });
    setCtxMenu(null);
  };

  const selectAnno = (
    id: string,
    ev?: MouseEvent | TouchEvent | PointerEvent | Konva.KonvaEventObject<MouseEvent | TouchEvent>,
  ) => {
    const native =
      ev && typeof ev === 'object' && 'evt' in ev
        ? (ev.evt as MouseEvent | TouchEvent | PointerEvent | undefined)
        : (ev as MouseEvent | TouchEvent | PointerEvent | undefined);
    onSelect(id, { shift: isAdditiveSelect(native ?? null) });
  };

  /** Selection is done on pointerdown only — ignore the trailing click. */
  const selectAnnoFromClick = (_id: string, _ev: unknown) => {
    /* no-op: multi-select is handled in onAnnoPointerDown / stage pointerdown */
  };

  /** Click-to-activate geometry (handles). Only when idle — never while placing. */
  const shapesArePickable =
    !textEdit &&
    !marqueeTool &&
    settings.tool === 'none' &&
    !onPixelPick;

  const placingTool =
    settings.tool !== 'none' &&
    settings.tool !== 'select' &&
    settings.tool !== 'fill' &&
    settings.tool !== 'eraser' &&
    !settings.strokeSample &&
    !onPixelPick;

  const onAnnoPointerDown = (
    id: string,
    e: Konva.KonvaEventObject<MouseEvent | TouchEvent>,
  ) => {
    if (!shapesArePickable) return;
    // Right-click opens the context menu — do not change multi-selection
    const btn = (e.evt as MouseEvent).button;
    if (btn === 2) {
      e.cancelBubble = true;
      return;
    }
    // Stop stage handler from starting a new draw on top of this shape
    e.cancelBubble = true;
    selectGesture.current = null;
    setSelectMarquee(null);
    onMarqueeChange?.(null);
    selectAnno(id, e);
  };

  /** After dragging one selected item, move the whole selection by the same delta. */
  const commitSelectionDrag = (primaryId: string, dx: number, dy: number) => {
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    const ids =
      selectedIdSet.has(primaryId) && selectedIds.length > 1
        ? selectedIds.filter((id) => !isCaptureImageId(id))
        : [primaryId];
    setAnnotations((prev) => translateAnnotations(prev, ids, dx, dy));
  };

  const onStageContextMenu = (e: Konva.KonvaEventObject<PointerEvent>) => {
    e.evt.preventDefault();
    let annoId = findAnnoIdFromNode(e.target);
    // Right-click on transformer handles — keep the current multi-selection
    if (!annoId) {
      const cls = e.target.getClassName?.() ?? '';
      const onHandle =
        cls === 'Transformer' ||
        Boolean(e.target.name?.()?.includes('_anchor'));
      if (onHandle && selectedIds.length > 0) {
        annoId = selectedIds.find((id) => !isCaptureImageId(id)) ?? selectedId;
      }
    }
    // Allow Send to back / Bring to front on shapes even while Fill is active
    if (!annoId) {
      if (
        marqueeTool ||
        settings.tool === 'fill' ||
        settings.tool === 'eraser' ||
        settings.strokeSample ||
        onPixelPick ||
        textEdit
      ) {
        setCtxMenu(null);
        return;
      }
      setCtxMenu(null);
      return;
    }
    if (draft?.id === annoId || textEdit) {
      setCtxMenu(null);
      return;
    }
    // Only change selection if the target is outside the current selection
    if (!selectedIdSet.has(annoId)) {
      onSelect(annoId);
    }
    const wrap = wrapRef.current?.getBoundingClientRect();
    const ids = selectedIdSet.has(annoId)
      ? selectedIds.filter((id) => !isCaptureImageId(id))
      : [annoId];
    setCtxMenu({
      id: annoId,
      x: e.evt.clientX - (wrap?.left ?? 0),
      y: e.evt.clientY - (wrap?.top ?? 0),
      ids,
    });
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const close = (ev: Event) => {
      // Ignore the right-click that opened the menu (and other non-primary buttons)
      if (ev instanceof PointerEvent && ev.button !== 0) return;
      setCtxMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setCtxMenu(null);
    };
    // Defer so the opening click doesn't immediately close
    const timer = window.setTimeout(() => {
      window.addEventListener('pointerdown', close);
    }, 0);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  // Ctrl / Cmd + mouse wheel zooms toward the cursor (scroll shell keeps the point)
  useEffect(() => {
    const wrap = wrapRef.current;
    const shell = wrap?.closest('.canvas-shell') as HTMLElement | null;
    if (!shell || !onViewZoomChange) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const oldScale = viewZoomRef.current;
      const newZoom = stepViewZoom(oldScale, e.deltaY < 0 ? 1 : -1);
      if (Math.abs(newZoom - oldScale) < 1e-9) return;

      const wrapEl = wrapRef.current;
      if (wrapEl) {
        const shellRect = shell.getBoundingClientRect();
        const wrapRect = wrapEl.getBoundingClientRect();
        pendingZoomScrollRef.current = {
          mouseX: e.clientX - shellRect.left,
          mouseY: e.clientY - shellRect.top,
          contentX: (e.clientX - wrapRect.left) / oldScale,
          contentY: (e.clientY - wrapRect.top) / oldScale,
        };
      }
      onViewZoomChange(newZoom);
    };
    shell.addEventListener('wheel', onWheel, { passive: false });
    return () => shell.removeEventListener('wheel', onWheel);
  }, [onViewZoomChange]);

  useLayoutEffect(() => {
    const pending = pendingZoomScrollRef.current;
    if (!pending) return;
    pendingZoomScrollRef.current = null;
    const wrap = wrapRef.current;
    const shell = wrap?.closest('.canvas-shell') as HTMLElement | null;
    if (!wrap || !shell) return;
    const scale = viewZoomRef.current;
    const shellRect = shell.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const visualX = wrapRect.left - shellRect.left + pending.contentX * scale;
    const visualY = wrapRect.top - shellRect.top + pending.contentY * scale;
    shell.scrollLeft += visualX - pending.mouseX;
    shell.scrollTop += visualY - pending.mouseY;
  }, [viewZoom]);

  // Track workspace size so fit-scale matches the real visible area.
  // Must measure .canvas-shell (full pane), never the wrap (wrap sizes to the stage).
  useEffect(() => {
    let ro: ResizeObserver | null = null;
    let cancelled = false;
    let tries = 0;

    const attach = () => {
      if (cancelled) return;
      const shell = wrapRef.current?.closest(
        '.canvas-shell',
      ) as HTMLElement | null;
      if (!shell) {
        if (tries++ < 20) window.requestAnimationFrame(attach);
        return;
      }
      const measure = () => {
        const w = shell.clientWidth;
        const h = shell.clientHeight;
        // Ignore bogus zero layouts during mount
        if (w < 80 || h < 80) return;
        // Leave room for the Resize label under the capture
        setViewportPx({
          w: Math.max(120, w - 24),
          h: Math.max(120, h - 40),
        });
      };
      measure();
      ro = new ResizeObserver(measure);
      ro.observe(shell);
    };

    attach();
    return () => {
      cancelled = true;
      ro?.disconnect();
    };
  }, [image.width, image.height]);

  // Load pasted image-snippet bitmaps (use primed cache for instant paste)
  useEffect(() => {
    const imageAnnos: ImageAnno[] = [];
    for (const a of annotations) {
      if (a.type === 'image') {
        imageAnnos.push(a);
        for (const inner of a.innerAnnotations ?? []) {
          if (inner.type === 'image') imageAnnos.push(inner);
        }
      }
    }
    const needed = imageAnnos.filter((a) => !snippetImages[a.src]);
    if (needed.length === 0) return;
    let cancelled = false;
    const primedBatch: Record<string, HTMLImageElement> = {};
    for (const a of needed) {
      const primed = takePrimedSnippetBitmap(a.src);
      if (primed) primedBatch[a.src] = primed;
    }
    if (Object.keys(primedBatch).length) {
      setSnippetImages((prev) => ({ ...prev, ...primedBatch }));
    }
    for (const a of needed) {
      if (primedBatch[a.src]) continue;
      void loadImage(a.src)
        .then((img) => {
          if (cancelled) return;
          setSnippetImages((prev) =>
            prev[a.src] ? prev : { ...prev, [a.src]: img },
          );
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [annotations, snippetImages]);

  // Parent cleared marquee (cut / delete / Esc) — drop local dotted rect
  useEffect(() => {
    if (marqueeRectProp == null && !selectGesture.current) {
      setSelectMarquee(null);
    }
  }, [marqueeRectProp]);

  const allAnnos = useMemo(() => {
    let list = draft ? [...annotations, draft] : annotations;
    if (liveDrag) {
      list = list.map((a) =>
        a.id === liveDrag.id ? ({ ...a, ...liveDrag.patch } as Annotation) : a,
      );
    }
    return list;
  }, [annotations, draft, liveDrag]);

  const layout = useMemo(
    () =>
      computeContentLayout(
        image.width,
        image.height,
        allAnnos,
        liveCaptureResize,
      ),
    [image.width, image.height, allAnnos, liveCaptureResize],
  );
  const { padL, padT, contentW, contentH } = layout;
  const cropBounds = useMemo(
    () =>
      pasteEditActive
        ? { minX: 0, minY: 0, maxX: image.width, maxY: image.height }
        : contentBounds(image.width, image.height, allAnnos),
    [pasteEditActive, image.width, image.height, allAnnos],
  );

  // Absolute scale: 1 = 1:1 pixels. Fit-to-screen is applied once via fitToViewToken.
  const scale = frozenViewScale ?? viewZoom;
  fitScaleRef.current = scale;

  /** Keep annotations glued to the capture while drag-resizing it */
  const liveAnnoScaleX = liveCaptureResize
    ? liveCaptureResize.w / Math.max(1, image.width)
    : 1;
  const liveAnnoScaleY = liveCaptureResize
    ? liveCaptureResize.h / Math.max(1, image.height)
    : 1;

  // One-shot fit when a new capture is placed (not on window resize / later edits)
  useEffect(() => {
    if (!fitToViewToken || !onViewZoomChange) return;
    if (appliedFitTokenRef.current === fitToViewToken) return;
    if (viewportPx.w < 80 || viewportPx.h < 80) return;
    if (contentW <= 0 || contentH <= 0) return;
    const fit =
      Math.min(viewportPx.w / contentW, viewportPx.h / contentH) * 0.96;
    appliedFitTokenRef.current = fitToViewToken;
    onViewZoomChange(clampViewZoom(Math.max(0.05, fit)));
  }, [
    fitToViewToken,
    viewportPx.w,
    viewportPx.h,
    contentW,
    contentH,
    onViewZoomChange,
  ]);

  const scheduleLiveCaptureResize = (next: {
    x: number;
    y: number;
    w: number;
    h: number;
  }) => {
    pendingLiveCaptureResize.current = next;
    if (liveCaptureResizeRaf.current != null) return;
    liveCaptureResizeRaf.current = window.requestAnimationFrame(() => {
      liveCaptureResizeRaf.current = null;
      const pending = pendingLiveCaptureResize.current;
      if (pending) setLiveCaptureResize(pending);
    });
  };

  const clearLiveCaptureResize = () => {
    if (liveCaptureResizeRaf.current != null) {
      window.cancelAnimationFrame(liveCaptureResizeRaf.current);
      liveCaptureResizeRaf.current = null;
    }
    pendingLiveCaptureResize.current = null;
    setLiveCaptureResize(null);
    setFrozenViewScale(null);
  };

  const readCaptureLiveResize = (node: Konva.Node) => {
    const sx = Math.abs(node.scaleX());
    const sy = Math.abs(node.scaleY());
    const w = Math.max(16, (node.width() || image.width) * sx);
    const h = Math.max(16, (node.height() || image.height) * sy);
    return { x: node.x(), y: node.y(), w, h };
  };

  /** Keep annotation layer matched to capture transform every pointer move (no React lag). */
  const syncLiveAnnoGroup = (live: {
    x: number;
    y: number;
    w: number;
    h: number;
  }) => {
    const g = liveAnnoGroupRef.current;
    if (!g) return;
    g.position({ x: live.x, y: live.y });
    g.scale({
      x: live.w / Math.max(1, image.width),
      y: live.h / Math.max(1, image.height),
    });
    g.getLayer()?.batchDraw();
  };

  const width = contentW * scale;
  const height = contentH * scale;

  const updateById = (id: string, patch: Partial<Annotation>) => {
    setAnnotations((prev) =>
      prev.map((a) => (a.id === id ? ({ ...a, ...patch } as Annotation) : a)),
    );
  };

  const dimLabelBox = (a: DimensionAnno, text = a.text) => {
    const g = dimensionGeometry(
      a.x1,
      a.y1,
      a.x2,
      a.y2,
      a.offset,
      Math.max(1, a.strokeWidth * 0.55),
    );
    const box = measureDimLabel(text, a.fontSize);
    return {
      ...box,
      x: g.midX - box.width / 2,
      y: g.midY - box.height / 2,
      midX: g.midX,
      midY: g.midY,
    };
  };

  const beginTextEdit = (a: NoteAnno | LeaderAnno | DimensionAnno | TextAnno) => {
    onSelect(a.id);
    interactingRef.current = true;
    onInteractionChange?.(true);
    if (a.type === 'dimension') {
      const box = dimLabelBox(a, a.text);
      setTextEdit({
        id: a.id,
        text: a.text,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        fontSize: a.fontSize,
      });
      return;
    }
    if (a.type === 'text') {
      const seed = a.text === 'Text' ? '' : a.text;
      const box = measureFloatingText(seed || 'Text', a.fontSize);
      setTextEdit({
        id: a.id,
        text: seed,
        x: a.x,
        y: a.y,
        width: box.width,
        height: box.height,
        fontSize: a.fontSize,
      });
      if (a.width !== box.width || a.height !== box.height) {
        updateById(a.id, { width: box.width, height: box.height });
      }
      return;
    }
    const seed =
      a.text === 'Note' || a.text === 'Leader note' ? '' : a.text;
    const box = measureNoteBox(seed || 'Note', a.fontSize, undefined, 'Note', a.strokeWidth);
    setTextEdit({
      id: a.id,
      text: seed,
      x: a.x,
      y: a.y,
      width: box.width,
      height: box.height,
      fontSize: a.fontSize,
    });
    // Snap frame to measured text immediately when editing starts
    if (a.width !== box.width || a.height !== box.height) {
      updateById(a.id, { width: box.width, height: box.height });
    }
  };

  const commitTextEdit = () => {
    if (!textEdit) return;
    const prev = annotations.find((a) => a.id === textEdit.id);
    if (
      !prev ||
      (prev.type !== 'note' &&
        prev.type !== 'leader' &&
        prev.type !== 'dimension' &&
        prev.type !== 'text')
    ) {
      setTextEdit(null);
      onInteractionChange?.(false);
      return;
    }
    const next =
      prev.type === 'dimension'
        ? textEdit.text.trim()
        : prev.type === 'text'
          ? textEdit.text.trim() || 'Text'
          : textEdit.text.trim() || 'Note';

    if (prev.type === 'text') {
      const box = measureFloatingText(next, prev.fontSize);
      if (
        prev.text !== next ||
        prev.width !== box.width ||
        prev.height !== box.height
      ) {
        onHistoryCheckpoint?.();
        updateById(textEdit.id, {
          text: next,
          width: box.width,
          height: box.height,
        });
      }
    } else if (prev.type === 'note' || prev.type === 'leader') {
      const box = measureNoteBox(
        next,
        prev.fontSize,
        undefined,
        'Note',
        prev.strokeWidth,
      );
      if (
        prev.text !== next ||
        prev.width !== box.width ||
        prev.height !== box.height
      ) {
        onHistoryCheckpoint?.();
        updateById(textEdit.id, {
          text: next,
          width: box.width,
          height: box.height,
        });
      }
    } else if (prev.text !== next) {
      onHistoryCheckpoint?.();
      updateById(textEdit.id, { text: next });
    }
    setTextEdit(null);
    onInteractionChange?.(false);
  };

  useEffect(() => {
    if (!textEdit) return;
    const t = window.setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.select();
    }, 0);
    return () => window.clearTimeout(t);
  }, [textEdit?.id]);

  // Esc: finish text edit (commit); otherwise cancel crop / draw / dim place + deselect
  // Enter: edit selected dimension / note / leader text
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA';

      if (
        !typing &&
        e.key === 'Enter' &&
        !e.shiftKey &&
        !textEdit &&
        selectedId
      ) {
        const sel = annotations.find((a) => a.id === selectedId);
        if (
          sel &&
          (sel.type === 'dimension' ||
            sel.type === 'note' ||
            sel.type === 'leader' ||
            sel.type === 'text')
        ) {
          e.preventDefault();
          e.stopPropagation();
          beginTextEdit(sel);
          return;
        }
      }

      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (textEdit) {
        commitTextEdit();
        onRequestSelectTool?.();
        return;
      }
      // Polyline: Esc ends open path (keep drawn), then deactivate geometry tools
      if (
        settings.polyline &&
        draft?.type === 'line' &&
        draft.points &&
        draft.points.length >= 4
      ) {
        finishPolylineDraftRef.current(false);
        onRequestSelectTool?.();
        return;
      }
      if (draft || dimPlace || eraseStroke) {
        setDraft(null);
        setDimPlace(null);
        setEraseStroke(null);
        dragStart.current = null;
      }
      if (cropRect) {
        setCropRect(null);
        dragStart.current = null;
      }
      if (selectMarquee) {
        setSelectMarquee(null);
        onMarqueeChange?.(null);
      }
      selectGesture.current = null;
      // Deactivate Line/Rect/Circle/Arrow/… — back to Select (marquee)
      onRequestSelectTool?.();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [
    textEdit,
    draft,
    dimPlace,
    cropRect,
    selectMarquee,
    eraseStroke,
    onSelect,
    onMarqueeChange,
    onRequestSelectTool,
    annotations,
    selectedId,
    settings.tool,
    settings.polyline,
  ]);

  // Clear marquee / dimension place when leaving tools
  useEffect(() => {
    if (settings.tool !== 'crop' && settings.tool !== 'cut') {
      setCropRect(null);
      if (dragStart.current && !draft) dragStart.current = null;
    }
    if (settings.tool !== 'select') {
      setSelectMarquee(null);
      onMarqueeChange?.(null);
      selectGesture.current = null;
    }
    if (settings.tool !== 'eraser') {
      setEraseStroke(null);
      setEraserCursor(null);
    }
    if (settings.tool !== 'dimension') {
      setDimPlace(null);
    }
  }, [settings.tool, draft, onMarqueeChange]);

  // Switching Rectangle / Circle / Lasso drops the current marquee
  useEffect(() => {
    setSelectMarquee(null);
    onMarqueeChange?.(null);
    selectGesture.current = null;
  }, [settings.selectShape, onMarqueeChange]);

  // Select is marquee-only — drop shape handles when entering it
  useEffect(() => {
    if (settings.tool === 'select') onSelect(null);
  }, [settings.tool, onSelect]);

  const selectedType = annotations.find((a) => a.id === selectedId)?.type;
  const imageSelected = isCaptureImageId(selectedId);
  const multiSelect = selectedIds.length > 1;

  const isTransformableType = (type: string | undefined) =>
    type === 'rect' ||
    type === 'ellipse' ||
    type === 'note' ||
    type === 'text' ||
    type === 'leader' ||
    type === 'image' ||
    type === 'line' ||
    type === 'draw';

  const canRotateType = (type: string | undefined) =>
    type === 'rect' ||
    type === 'text' ||
    type === 'line' ||
    type === 'draw' ||
    type === 'image';

  const rotateOnlyType = (type: string | undefined) =>
    type === 'line' || type === 'draw';

  const syncTransformer = () => {
    const stage = stageRef.current;
    if (!stage) return;

    const detachAll = () => {
      trRef.current?.nodes([]);
      trByIdRef.current.forEach((t) => t.nodes([]));
      trRef.current?.getLayer()?.batchDraw();
    };

    if (
      selectedIds.length === 0 ||
      textEdit ||
      interactingRef.current ||
      liveDragRef.current
    ) {
      detachAll();
      return;
    }

    // Capture image: click-to-activate when no tool (Select is marquee-only)
    if (selectedIds.length === 1 && isCaptureImageId(selectedIds[0]!)) {
      trByIdRef.current.forEach((t) => t.nodes([]));
      if (settings.tool !== 'none') {
        detachAll();
        return;
      }
      const imgNode = stage.findOne('#capture-image');
      trRef.current?.nodes(imgNode ? [imgNode] : []);
      trRef.current?.getLayer()?.batchDraw();
      return;
    }

    trRef.current?.nodes([]);

    // Move / resize / rotate only with no tool (click-to-activate) — not while placing
    if (settings.tool !== 'none') {
      detachAll();
      return;
    }

    const active = selectedIds.filter((id) => !isCaptureImageId(id));
    trByIdRef.current.forEach((t, id) => {
      if (!active.includes(id)) t.nodes([]);
    });

    for (const id of active) {
      const anno = annotations.find((a) => a.id === id);
      const tr = trByIdRef.current.get(id);
      const node = stage.findOne(`#anno-${id}`);
      if (tr && node && isTransformableType(anno?.type)) {
        tr.nodes([node]);
        if (canRotateType(anno?.type)) ensureOppositeRotateHandle(tr);
        else disposeOppositeRotateHandle(tr);
      } else {
        if (tr) disposeOppositeRotateHandle(tr);
        tr?.nodes([]);
      }
    }

    stage.batchDraw();
  };

  useEffect(() => {
    liveDragRef.current = null;
    if (textEdit) {
      clearTransformer();
      return;
    }
    interactingRef.current = false;
    syncTransformer();
    // Refs for new Transformers attach after paint — sync again next frame
    const raf = window.requestAnimationFrame(() => syncTransformer());
    return () => window.cancelAnimationFrame(raf);
  }, [selectedIds.join('|'), selectedType, settings.tool, textEdit, image.width, image.height]);

  useEffect(() => {
    if (interactingRef.current || liveDragRef.current || textEdit) return;
    syncTransformer();
  }, [
    annotations,
    textEdit,
    image.width,
    image.height,
    selectedIds.join('|'),
    Object.keys(snippetImages).length,
  ]);

  const toImageSpace = (pos: { x: number; y: number }) => ({
    x: pos.x / scale - padL,
    y: pos.y / scale - padT,
  });

  const isTransformerTarget = (target: Konva.Node | null) => {
    let node: Konva.Node | null = target;
    while (node) {
      if (node.getClassName() === 'Transformer') return true;
      const name = typeof node.name === 'function' ? node.name() : '';
      if (
        name.includes('_anchor') ||
        name.includes('rotater') ||
        name.includes('yoink-rotater')
      ) {
        return true;
      }
      node = node.getParent();
    }
    return false;
  };

  const onPointerDown = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (textEdit) return;

    // Right-click is for context menu only — never clear / replace selection
    const btn = (e.evt as MouseEvent).button;
    if (btn === 2) return;

    // Resize / rotate nodes — only while idle. Place tools must ignore leftover handles.
    if (isTransformerTarget(e.target)) {
      if (!placingTool) return;
      onSelect(null);
      clearTransformer();
      // Fall through and start the draw at the pointer
    }

    const stageForPoint = e.target.getStage();
    const rawPos = stageForPoint?.getPointerPosition();
    if (rawPos) {
      onImagePoint?.(toImageSpace(rawPos));
    }

    if (onPixelPick) {
      const stage = e.target.getStage();
      if (!stage) return;
      const pos = stage.getPointerPosition();
      if (!pos) return;
      const p = toImageSpace(pos);
      onPixelPick(p.x, p.y);
      return;
    }

    // No tool — empty click clears selection; shapes still pickable via handlers
    if (settings.tool === 'none') {
      onSelect(null);
      return;
    }

    // Select tool = marquee window for copy/cut/paste only (not shape picking)
    if (settings.tool === 'select') {
      const stage = e.target.getStage();
      if (!stage) return;
      const pos = stage.getPointerPosition();
      if (!pos) return;
      const p = toImageSpace(pos);
      const cx = Math.max(0, Math.min(image.width, p.x));
      const cy = Math.max(0, Math.min(image.height, p.y));
      selectGesture.current = {
        start: { x: cx, y: cy },
        target: 'empty',
        moved: false,
      };
      dragStart.current = { x: cx, y: cy };
      if (settings.selectShape === 'lasso') {
        setSelectMarquee({ shape: 'lasso', points: [cx, cy] });
      } else {
        setSelectMarquee(null);
      }
      onMarqueeChange?.(null);
      onSelect(null);
      return;
    }

    const stage = e.target.getStage();
    if (!stage) return;
    const pos = stage.getPointerPosition();
    if (!pos) return;
    const p = toImageSpace(pos);
    onSelect(null);

    // Dimension: click P1, click P2, drag offset, release, type
    if (settings.tool === 'dimension') {
      // Line uses Thickness; label uses Text Height / Text Weight
      const dimStroke = roundStrokeWidth(settings.strokeWidth);
      const dimFont = settings.fontSize;
      if (!dimPlace) {
        setDraft(null);
        setDimPlace({ phase: 'p1', x1: p.x, y1: p.y });
        dragStart.current = null;
        return;
      }
      if (dimPlace.phase === 'p1') {
        const shift = Boolean(e.evt?.shiftKey);
        const end = shift
          ? constrainToOctant(dimPlace.x1, dimPlace.y1, p.x, p.y)
          : { x: p.x, y: p.y };
        if (Math.hypot(end.x - dimPlace.x1, end.y - dimPlace.y1) < 4) return;
        setDraft(null);
        setDimPlace({
          phase: 'p2',
          x1: dimPlace.x1,
          y1: dimPlace.y1,
          x2: end.x,
          y2: end.y,
        });
        dragStart.current = null;
        return;
      }
      if (dimPlace.phase === 'p2' || dimPlace.phase === 'dragging') {
        const id = draft?.type === 'dimension' ? draft.id : uuid();
        const offset = dimensionOffsetFromPointer(
          dimPlace.x1,
          dimPlace.y1,
          dimPlace.x2,
          dimPlace.y2,
          p.x,
          p.y,
        );
        setDimPlace({
          phase: 'dragging',
          id,
          x1: dimPlace.x1,
          y1: dimPlace.y1,
          x2: dimPlace.x2,
          y2: dimPlace.y2,
          offset,
        });
        setDraft({
          id,
          type: 'dimension',
          color: colorWithTranslucency(
            settings.color,
            settings.strokeTranslucent,
          ),
          strokeWidth: dimStroke,
          x1: dimPlace.x1,
          y1: dimPlace.y1,
          x2: dimPlace.x2,
          y2: dimPlace.y2,
          offset,
          text: '',
          fontSize: dimFont,
          textWeight: settings.textWeight,
          textColor: colorWithTranslucency(
            settings.textColor,
            settings.strokeTranslucent,
          ),
          fill:
            settings.fill === 'transparent'
              ? '#ffffff'
              : colorWithTranslucency(settings.fill, settings.fillTranslucent),
        });
        dragStart.current = p;
        beginDragInteract();
        return;
      }
    }

    dragStart.current = p;

    if (settings.tool === 'crop' || settings.tool === 'cut') {
      const start = {
        x: Math.round(p.x),
        y: Math.round(p.y),
        width: 0,
        height: 0,
      };
      cropRectRef.current = start;
      setCropRect(start);
      return;
    }

    if (settings.tool === 'fill') {
      onFillAt?.(p.x, p.y);
      return;
    }

    if (settings.tool === 'draw' && settings.strokeSample) {
      onSampleStrokeAt?.(p.x, p.y);
      return;
    }

    if (settings.tool === 'eraser') {
      setEraserCursor({ x: p.x, y: p.y });
      setEraseStroke({
        points: [p.x, p.y],
        strokeWidth: settings.strokeWidth,
      });
      dragStart.current = p;
      return;
    }

    const strokeColor = colorWithTranslucency(
      settings.color,
      settings.strokeTranslucent,
    );
    const shapeFill =
      settings.fill === 'transparent'
        ? 'transparent'
        : colorWithTranslucency(settings.fill, settings.fillTranslucent);
    const noteFill =
      settings.fill === 'transparent'
        ? colorWithTranslucency('#ffffff', settings.fillTranslucent)
        : shapeFill;
    const base = {
      id: uuid(),
      color: strokeColor,
      strokeWidth: settings.strokeWidth,
    };

    if (settings.tool === 'draw') {
      onSelect(null);
      setDraft({
        ...base,
        type: 'draw',
        points: [p.x, p.y],
      });
    } else if (settings.tool === 'line') {
      // Polyline: each click adds a vertex; rubber-band follows the cursor
      if (settings.polyline && draft?.type === 'line' && draft.points) {
        dragStart.current = p;
        return;
      }
      onSelect(null);
      setDraft({
        ...base,
        type: 'line',
        x1: p.x,
        y1: p.y,
        x2: p.x,
        y2: p.y,
        lineStyle: settings.lineStyle,
        lineEnd: settings.lineEnd,
        points: settings.polyline ? [p.x, p.y, p.x, p.y] : undefined,
      });
      dragStart.current = p;
      return;
    } else if (settings.tool === 'arrow') {
      onSelect(null);
      const ctrl = defaultCurveControls(p.x, p.y, p.x, p.y);
      setDraft({
        ...base,
        type: 'arrow',
        x1: p.x,
        y1: p.y,
        x2: p.x,
        y2: p.y,
        ends: settings.arrowEnds,
        curved: false,
        c1x: ctrl.c1x,
        c1y: ctrl.c1y,
        c2x: ctrl.c2x,
        c2y: ctrl.c2y,
      });
    } else if (settings.tool === 'rect') {
      onSelect(null);
      setDraft({
        ...base,
        type: 'rect',
        x: p.x,
        y: p.y,
        width: 0,
        height: 0,
        fill: shapeFill,
        corner: settings.rectCorner,
        cornerRadius:
          settings.rectCorner === 'round'
            ? settings.rectCornerRadius
            : undefined,
      });
    } else if (settings.tool === 'ellipse') {
      onSelect(null);
      setDraft({
        ...base,
        type: 'ellipse',
        x: p.x,
        y: p.y,
        width: 0,
        height: 0,
        fill: shapeFill,
      });
    } else if (settings.tool === 'text') {
      onSelect(null);
      const box = measureFloatingText('Text', settings.fontSize);
      const letter = colorWithTranslucency(
        settings.textColor,
        settings.strokeTranslucent,
      );
      setDraft({
        ...base,
        type: 'text',
        color: letter,
        textColor: letter,
        x: p.x,
        y: p.y,
        width: box.width,
        height: box.height,
        text: 'Text',
        fontSize: settings.fontSize,
        textWeight: settings.textWeight,
      });
    } else if (settings.tool === 'note') {
      onSelect(null);
      setDraft({
        ...base,
        type: 'note',
        x: p.x,
        y: p.y,
        width: 180,
        height: 90,
        text: 'Note',
        fontSize: settings.fontSize,
        textWeight: settings.textWeight,
        textColor: colorWithTranslucency(
          settings.textColor,
          settings.strokeTranslucent,
        ),
        fill: noteFill,
      });
    } else if (settings.tool === 'leader') {
      onSelect(null);
      setDraft({
        ...base,
        type: 'leader',
        ax: p.x,
        ay: p.y,
        x: p.x + 48,
        y: p.y - 45,
        width: 180,
        height: 90,
        text: 'Leader note',
        fontSize: settings.fontSize,
        textWeight: settings.textWeight,
        textColor: colorWithTranslucency(
          settings.textColor,
          settings.strokeTranslucent,
        ),
        fill: noteFill,
      });
    }
  };

  const onPointerMove = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (textEdit) return;
    const stage = e.target.getStage();
    const pos = stage?.getPointerPosition();
    if (!pos) return;
    const p = toImageSpace(pos);

    if (settings.tool === 'eraser') {
      setEraserCursor({ x: p.x, y: p.y });
    }

    if (settings.tool === 'select' && selectGesture.current && dragStart.current) {
      const s = selectGesture.current.start;
      const cx = Math.max(0, Math.min(image.width, p.x));
      const cy = Math.max(0, Math.min(image.height, p.y));
      if (settings.selectShape === 'lasso') {
        if (!selectGesture.current.moved && Math.hypot(cx - s.x, cy - s.y) < 2) {
          return;
        }
        if (!selectGesture.current.moved) onSelect(null);
        selectGesture.current.moved = true;
        setSelectMarquee((prev) => {
          const pts =
            prev?.shape === 'lasso' ? prev.points.slice() : [s.x, s.y];
          const lx = pts[pts.length - 2]!;
          const ly = pts[pts.length - 1]!;
          if (Math.hypot(cx - lx, cy - ly) < 2) return prev;
          pts.push(cx, cy);
          return { shape: 'lasso', points: pts };
        });
        return;
      }
      if (!selectGesture.current.moved && Math.hypot(cx - s.x, cy - s.y) < 4) {
        return;
      }
      if (!selectGesture.current.moved) {
        // Starting a marquee — drop the click selection
        onSelect(null);
      }
      selectGesture.current.moved = true;
      const rect = normalizeCropRect(
        s,
        { x: cx, y: cy },
        image.width,
        image.height,
      );
      setSelectMarquee({
        shape: settings.selectShape === 'ellipse' ? 'ellipse' : 'rect',
        rect,
      });
      return;
    }

    if (eraseStroke && settings.tool === 'eraser') {
      const pts = eraseStroke.points;
      const lx = pts[pts.length - 2]!;
      const ly = pts[pts.length - 1]!;
      if (Math.hypot(p.x - lx, p.y - ly) >= 1.5) {
        setEraseStroke({
          ...eraseStroke,
          points: [...pts, p.x, p.y],
        });
      }
      return;
    }

    if (dimPlace?.phase === 'dragging' && draft?.type === 'dimension') {
      const offset = dimensionOffsetFromPointer(
        dimPlace.x1,
        dimPlace.y1,
        dimPlace.x2,
        dimPlace.y2,
        p.x,
        p.y,
      );
      setDimPlace({ ...dimPlace, offset });
      setDraft({ ...draft, offset });
      return;
    }

    // Polyline rubber-band keeps tracking between clicks
    if (
      !dragStart.current &&
      settings.polyline &&
      draft?.type === 'line' &&
      draft.points &&
      draft.points.length >= 4
    ) {
      const shift = Boolean(e.evt?.shiftKey);
      const pts = draft.points;
      const anchorX = pts[pts.length - 4]!;
      const anchorY = pts[pts.length - 3]!;
      const end = shift
        ? constrainToOctant(anchorX, anchorY, p.x, p.y)
        : { x: p.x, y: p.y };
      const head = pts.slice(0, -2);
      setDraft({
        ...draft,
        points: [...head, end.x, end.y],
        x2: end.x,
        y2: end.y,
      });
      return;
    }

    if (!dragStart.current) return;
    const s = dragStart.current;

    if ((settings.tool === 'crop' || settings.tool === 'cut') && cropRect) {
      if (settings.tool === 'crop') {
        const next = normalizeCropRectBounds(s, p, cropBounds);
        cropRectRef.current = next;
        setCropRect(next);
      } else {
        const next = normalizeCropRect(s, p, image.width, image.height);
        cropRectRef.current = next;
        setCropRect(next);
      }
      return;
    }

    if (!draft) return;

    if (draft.type === 'draw') {
      const pts = draft.points;
      const lx = pts[pts.length - 2];
      const ly = pts[pts.length - 1];
      if (Math.hypot(p.x - lx, p.y - ly) >= 1.5) {
        setDraft({ ...draft, points: [...pts, p.x, p.y] });
      }
    } else if (draft.type === 'line' || draft.type === 'arrow') {
      const shift = Boolean(e.evt?.shiftKey);
      const end = shift ? constrainToOctant(s.x, s.y, p.x, p.y) : { x: p.x, y: p.y };
      if (draft.type === 'line') {
        if (draft.points && draft.points.length >= 4) {
          const head = draft.points.slice(0, -2);
          setDraft({
            ...draft,
            points: [...head, end.x, end.y],
            x2: end.x,
            y2: end.y,
          });
        } else {
          setDraft({ ...draft, x2: end.x, y2: end.y });
        }
      } else {
        const ctrl = defaultCurveControls(s.x, s.y, end.x, end.y);
        setDraft({
          ...draft,
          x2: end.x,
          y2: end.y,
          c1x: ctrl.c1x,
          c1y: ctrl.c1y,
          c2x: ctrl.c2x,
          c2y: ctrl.c2y,
        });
      }
    } else if (draft.type === 'rect' || draft.type === 'ellipse') {
      setDraft({
        ...draft,
        x: Math.min(s.x, p.x),
        y: Math.min(s.y, p.y),
        width: Math.abs(p.x - s.x),
        height: Math.abs(p.y - s.y),
      });
    } else if (draft.type === 'note' || draft.type === 'text') {
      setDraft({ ...draft, x: p.x, y: p.y });
    } else if (draft.type === 'leader') {
      setDraft({
        ...draft,
        x: p.x + 24,
        y: p.y - 56,
        ax: s.x,
        ay: s.y,
      });
    }
  };

  const onPointerUp = () => {
    if (eraseStroke) {
      const stroke = eraseStroke;
      setEraseStroke(null);
      dragStart.current = null;
      if (stroke.points.length >= 2) {
        onEraseStroke?.(stroke.points, stroke.strokeWidth);
      }
      return;
    }

    if (settings.tool === 'select' && selectGesture.current) {
      const g = selectGesture.current;
      selectGesture.current = null;
      dragStart.current = null;
      const stage = stageRef.current;
      const pos = stage?.getPointerPosition();
      const raw = pos ? toImageSpace(pos) : g.start;
      const p = {
        x: Math.max(0, Math.min(image.width, raw.x)),
        y: Math.max(0, Math.min(image.height, raw.y)),
      };
      if (g.moved) {
        if (settings.selectShape === 'lasso') {
          setSelectMarquee((prev) => {
            const pts =
              prev?.shape === 'lasso' ? prev.points.slice() : [g.start.x, g.start.y];
            const lx = pts[pts.length - 2]!;
            const ly = pts[pts.length - 1]!;
            if (Math.hypot(p.x - lx, p.y - ly) >= 1) pts.push(p.x, p.y);
            const sel: MarqueeSelection = { shape: 'lasso', points: pts };
            if (marqueeIsValid(sel)) {
              onMarqueeChange?.(sel);
              return sel;
            }
            onMarqueeChange?.(null);
            return null;
          });
        } else {
          const rect = normalizeCropRect(g.start, p, image.width, image.height);
          const sel: MarqueeSelection = {
            shape: settings.selectShape === 'ellipse' ? 'ellipse' : 'rect',
            rect,
          };
          if (marqueeIsValid(sel)) {
            setSelectMarquee(sel);
            onMarqueeChange?.(sel);
          } else {
            setSelectMarquee(null);
            onMarqueeChange?.(null);
          }
        }
      } else {
        setSelectMarquee(null);
        onMarqueeChange?.(null);
        // Capture / empty click already handled selection on pointerdown
      }
      return;
    }

    if (dimPlace?.phase === 'dragging' && draft?.type === 'dimension') {
      const created = { ...draft, offset: dimPlace.offset };
      if (Math.abs(created.offset) < 4) {
        // keep a minimum visible offset
        created.offset = created.offset >= 0 ? 48 : -48;
      }
      onHistoryCheckpoint?.();
      setAnnotations((prev) => [...prev, created]);
      onSelect(created.id);
      setDraft(null);
      setDimPlace(null);
      dragStart.current = null;
      endInteract();
      beginTextEdit(created);
      return;
    }

    // Clicks for dimension P1/P2 — do not clear placement
    if (settings.tool === 'dimension' && dimPlace && dimPlace.phase !== 'dragging') {
      dragStart.current = null;
      return;
    }

    if (settings.tool === 'crop' || settings.tool === 'cut') {
      // Prefer live ref — React state can be one event behind on mouseup
      let rect = cropRectRef.current ?? cropRect;
      const start = dragStart.current;
      const stage = stageRef.current;
      const pos = stage?.getPointerPosition();
      if (start && pos) {
        const p = toImageSpace(pos);
        rect =
          settings.tool === 'crop'
            ? normalizeCropRectBounds(start, p, cropBounds)
            : normalizeCropRect(start, p, image.width, image.height);
      }
      dragStart.current = null;
      cropRectRef.current = null;
      setCropRect(null);
      if (rect && rect.width >= 4 && rect.height >= 4) {
        if (settings.tool === 'crop') {
          if (rect.width >= 8 && rect.height >= 8) {
            onSelect(null);
            // Clear dim overlay before parent flattens/crops the stage
            requestAnimationFrame(() => {
              onCrop?.(rect);
            });
          }
        } else {
          const strip = resolveCutFromRect(rect, image.width, image.height);
          if (strip) {
            onCut?.(rect);
          }
        }
      }
      return;
    }

    if (!draft) {
      dragStart.current = null;
      return;
    }

    // Polyline: mouse-up commits a vertex; shape finishes on Enter / double-click
    if (
      settings.polyline &&
      draft.type === 'line' &&
      draft.points &&
      draft.points.length >= 4
    ) {
      const pts = draft.points;
      const n = pts.length;
      const rx = pts[n - 2]!;
      const ry = pts[n - 1]!;
      const px = pts[n - 4]!;
      const py = pts[n - 3]!;
      if (Math.hypot(rx - px, ry - py) >= 6) {
        setDraft({
          ...draft,
          points: [...pts, rx, ry],
          x1: pts[0]!,
          y1: pts[1]!,
          x2: rx,
          y2: ry,
        });
      }
      dragStart.current = null;
      return;
    }

    const tooSmall =
      (draft.type === 'rect' || draft.type === 'ellipse') &&
      (Math.abs(draft.width) < 4 || Math.abs(draft.height) < 4);
    const lineSmall =
      (draft.type === 'line' || draft.type === 'arrow') &&
      Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) < 6;
    const drawSmall = draft.type === 'draw' && draft.points.length < 4;

    if (!tooSmall && !lineSmall && !drawSmall) {
      const created = draft;
      onHistoryCheckpoint?.();
      setAnnotations((prev) => [...prev, created]);
      if (
        created.type === 'note' ||
        created.type === 'text' ||
        created.type === 'leader' ||
        created.type === 'dimension'
      ) {
        beginTextEdit(created);
      } else {
        // Stay on the place tool for another shape — Esc then click activates handles
        onSelect(null);
      }
    }
    setDraft(null);
    dragStart.current = null;
    dragHistoryArmed.current = false;
  };

  const finishPolylineDraft = (close: boolean) => {
    if (!draft || draft.type !== 'line' || !draft.points) return;
    let pts = draft.points.slice();
    // Drop rubber-band end (last pair)
    if (pts.length >= 6) pts = pts.slice(0, -2);
    // Drop a trailing duplicate from a double-click
    while (pts.length >= 6) {
      const dx = pts[pts.length - 2]! - pts[pts.length - 4]!;
      const dy = pts[pts.length - 1]! - pts[pts.length - 3]!;
      if (Math.hypot(dx, dy) < 4) pts = pts.slice(0, -2);
      else break;
    }
    if (pts.length < 4) {
      setDraft(null);
      dragStart.current = null;
      return;
    }
    // Enter: close the loop, then end — fillable closed shape + fill boundary
    let closed = false;
    if (close && pts.length >= 6) {
      const fx = pts[0]!;
      const fy = pts[1]!;
      const lx = pts[pts.length - 2]!;
      const ly = pts[pts.length - 1]!;
      if (Math.hypot(fx - lx, fy - ly) >= 2) {
        pts = [...pts, fx, fy];
      }
      closed = true;
    }
    const created: LineAnno = {
      ...draft,
      x1: pts[0]!,
      y1: pts[1]!,
      x2: pts[pts.length - 2]!,
      y2: pts[pts.length - 1]!,
      points: pts.length > 4 ? pts : undefined,
      closed: closed || undefined,
      fill: closed
        ? settings.fill === 'transparent'
          ? 'transparent'
          : colorWithTranslucency(settings.fill, settings.fillTranslucent)
        : undefined,
    };
    onHistoryCheckpoint?.();
    setAnnotations((prev) => [...prev, created]);
    setDraft(null);
    dragStart.current = null;
    dragHistoryArmed.current = false;
    onSelect(created.id);
  };
  finishPolylineDraftRef.current = finishPolylineDraft;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.shiftKey || textEdit) return;
      if (
        e.key !== 'Enter' ||
        draft?.type !== 'line' ||
        !draft.points ||
        draft.points.length < 4 ||
        !settings.polyline
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      // Enter → close shape and end
      finishPolylineDraftRef.current(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const renderDraw = (
    a: Extract<Annotation, { type: 'draw' }>,
    listening: boolean,
  ) => {
    const canMove = canManipulate(a.id);
    const showHandles =
      canMove &&
      a.points.length >= 4 &&
      !transformingIdsRef.current.has(a.id);
    const sx = a.points[0];
    const sy = a.points[1];
    const ex = a.points[a.points.length - 2];
    const ey = a.points[a.points.length - 1];
    return (
      <Group
        key={a.id}
        id={`anno-${a.id}`}
        listening={listening}
        draggable={canMove}
        onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
        onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
        onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onDragStart={() => {
          beginDragInteract();
          armDragHistory();
        }}
        onDragEnd={(ev) => {
          const dx = ev.target.x();
          const dy = ev.target.y();
          ev.target.position({ x: 0, y: 0 });
          commitSelectionDrag(a.id, dx, dy);
          endInteract();
        }}
        onTransformStart={() => {
          beginShapeTransform(a.id);
        }}
        onTransformEnd={(ev) => {
          armDragHistory();
          const group = ev.target as Konva.Group;
          const body = group.findOne('.anno-body') as Konva.Line | null;
          const pts = body?.points()?.slice() ?? a.points.slice();
          const next = bakeGroupPoints(group, pts);
          updateById(a.id, { points: next });
          endShapeTransform();
        }}
      >
        <Line
          name="anno-body"
          points={a.points}
          stroke={konvaStroke(a.color)}
          strokeWidth={a.strokeWidth}
          lineCap="round"
          lineJoin="round"
          tension={0.35}
          hitStrokeWidth={Math.max(16, a.strokeWidth + 10)}
        />
        {showHandles && (
          <>
            <Circle
              x={sx}
              y={sy}
              radius={HANDLE_NODE_RADIUS}
              fill="#fff"
              stroke="#1e88e5"
              strokeWidth={2}
              draggable
              onDragStart={(ev) => {
                ev.cancelBubble = true;
                beginDragInteract();
                armDragHistory();
              }}
              onDragMove={(ev) => {
                ev.cancelBubble = true;
                const x = ev.target.x();
                const y = ev.target.y();
                const pts = a.points.slice();
                pts[0] = x;
                pts[1] = y;
                const body = ev.target
                  .getParent()
                  ?.findOne('.anno-body') as Konva.Line | null;
                body?.points(pts);
                body?.getLayer()?.batchDraw();
              }}
              onDragEnd={(ev) => {
                ev.cancelBubble = true;
                const pts = a.points.slice();
                pts[0] = ev.target.x();
                pts[1] = ev.target.y();
                updateById(a.id, { points: pts });
                endInteract();
              }}
            />
            <Circle
              x={ex}
              y={ey}
              radius={HANDLE_NODE_RADIUS}
              fill="#fff"
              stroke="#1e88e5"
              strokeWidth={2}
              draggable
              onDragStart={(ev) => {
                ev.cancelBubble = true;
                beginDragInteract();
                armDragHistory();
              }}
              onDragMove={(ev) => {
                ev.cancelBubble = true;
                const x = ev.target.x();
                const y = ev.target.y();
                const pts = a.points.slice();
                pts[pts.length - 2] = x;
                pts[pts.length - 1] = y;
                const body = ev.target
                  .getParent()
                  ?.findOne('.anno-body') as Konva.Line | null;
                body?.points(pts);
                body?.getLayer()?.batchDraw();
              }}
              onDragEnd={(ev) => {
                ev.cancelBubble = true;
                const pts = a.points.slice();
                pts[pts.length - 2] = ev.target.x();
                pts[pts.length - 1] = ev.target.y();
                updateById(a.id, { points: pts });
                endInteract();
              }}
            />
          </>
        )}
      </Group>
    );
  };

  const renderLine = (a: LineAnno, listening: boolean) => {
    const canMove = canManipulate(a.id);
    const showHandles =
      canMove && !transformingIdsRef.current.has(a.id);
    const pts = lineAnnoPoints(a);
    const closed = isClosedLineAnno(a);
    const fillCss = closed ? konvaFill(a.fill) : undefined;
    return (
      <Group
        key={a.id}
        id={`anno-${a.id}`}
        listening={listening}
        draggable={canMove}
        onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
        onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
        onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onDragStart={() => {
          beginDragInteract();
          armDragHistory();
        }}
        onDragEnd={(ev) => {
          const dx = ev.target.x();
          const dy = ev.target.y();
          ev.target.position({ x: 0, y: 0 });
          commitSelectionDrag(a.id, dx, dy);
          endInteract();
        }}
        onTransformStart={() => {
          beginShapeTransform(a.id);
        }}
        onTransformEnd={(ev) => {
          armDragHistory();
          const group = ev.target as Konva.Group;
          const next = bakeGroupPoints(group, pts);
          updateById(a.id, {
            x1: next[0],
            y1: next[1],
            x2: next[next.length - 2],
            y2: next[next.length - 1],
            points: next.length > 4 ? next : undefined,
          });
          endShapeTransform();
        }}
      >
        <Line
          name="anno-body"
          points={pts}
          closed={closed}
          stroke={konvaStroke(a.color)}
          strokeWidth={a.strokeWidth}
          dash={lineDash(a.lineStyle, a.strokeWidth)}
          fill={fillCss}
          fillEnabled={Boolean(fillCss)}
          lineCap={
            a.lineStyle === 'dashed' || a.lineStyle === 'centre'
              ? 'butt'
              : lineEndCap(a.lineEnd)
          }
          lineJoin={a.lineEnd === 'square' ? 'miter' : 'round'}
          hitStrokeWidth={24}
        />
        {showHandles &&
          (pts.length > 4 ? (
            Array.from({ length: pts.length / 2 }, (_, i) => (
              <Circle
                key={`vh-${a.id}-${i}`}
                x={pts[i * 2]}
                y={pts[i * 2 + 1]}
                radius={HANDLE_NODE_RADIUS}
                fill="#fff"
                stroke="#1e88e5"
                strokeWidth={2}
                draggable
                onDragStart={(ev) => {
                  ev.cancelBubble = true;
                  beginDragInteract();
                  armDragHistory();
                }}
                onDragMove={(ev) => {
                  ev.cancelBubble = true;
                  const next = pts.slice();
                  next[i * 2] = ev.target.x();
                  next[i * 2 + 1] = ev.target.y();
                  const body = ev.target
                    .getParent()
                    ?.findOne('.anno-body') as Konva.Line | null;
                  body?.points(next);
                  body?.getLayer()?.batchDraw();
                }}
                onDragEnd={(ev) => {
                  ev.cancelBubble = true;
                  const next = pts.slice();
                  next[i * 2] = ev.target.x();
                  next[i * 2 + 1] = ev.target.y();
                  updateById(a.id, {
                    points: next,
                    x1: next[0]!,
                    y1: next[1]!,
                    x2: next[next.length - 2]!,
                    y2: next[next.length - 1]!,
                  });
                  endInteract();
                }}
              />
            ))
          ) : (
            <>
              <Circle
                x={a.x1}
                y={a.y1}
                radius={HANDLE_NODE_RADIUS}
                fill="#fff"
                stroke="#1e88e5"
                strokeWidth={2}
                draggable
                onDragStart={(ev) => {
                  ev.cancelBubble = true;
                  beginDragInteract();
                  armDragHistory();
                }}
                onDragMove={(ev) => {
                  ev.cancelBubble = true;
                  let x = ev.target.x();
                  let y = ev.target.y();
                  const base = (
                    liveDragRef.current?.id === a.id
                      ? { ...a, ...liveDragRef.current.patch }
                      : a
                  ) as LineAnno;
                  if (ev.evt?.shiftKey) {
                    const snapped = constrainToOctant(base.x2, base.y2, x, y);
                    x = snapped.x;
                    y = snapped.y;
                    ev.target.position({ x, y });
                  }
                  liveDragRef.current = { id: a.id, patch: { x1: x, y1: y } };
                  const body = ev.target
                    .getParent()
                    ?.findOne('.anno-body') as Konva.Line | null;
                  body?.points([x, y, base.x2, base.y2]);
                  body?.getLayer()?.batchDraw();
                }}
                onDragEnd={(ev) => {
                  ev.cancelBubble = true;
                  let x = ev.target.x();
                  let y = ev.target.y();
                  if (ev.evt?.shiftKey) {
                    const snapped = constrainToOctant(a.x2, a.y2, x, y);
                    x = snapped.x;
                    y = snapped.y;
                  }
                  updateById(a.id, { x1: x, y1: y });
                  endInteract();
                }}
              />
              <Circle
                x={a.x2}
                y={a.y2}
                radius={HANDLE_NODE_RADIUS}
                fill="#fff"
                stroke="#1e88e5"
                strokeWidth={2}
                draggable
                onDragStart={(ev) => {
                  ev.cancelBubble = true;
                  beginDragInteract();
                  armDragHistory();
                }}
                onDragMove={(ev) => {
                  ev.cancelBubble = true;
                  let x = ev.target.x();
                  let y = ev.target.y();
                  const base = (
                    liveDragRef.current?.id === a.id
                      ? { ...a, ...liveDragRef.current.patch }
                      : a
                  ) as LineAnno;
                  if (ev.evt?.shiftKey) {
                    const snapped = constrainToOctant(base.x1, base.y1, x, y);
                    x = snapped.x;
                    y = snapped.y;
                    ev.target.position({ x, y });
                  }
                  liveDragRef.current = { id: a.id, patch: { x2: x, y2: y } };
                  const body = ev.target
                    .getParent()
                    ?.findOne('.anno-body') as Konva.Line | null;
                  body?.points([base.x1, base.y1, x, y]);
                  body?.getLayer()?.batchDraw();
                }}
                onDragEnd={(ev) => {
                  ev.cancelBubble = true;
                  let x = ev.target.x();
                  let y = ev.target.y();
                  if (ev.evt?.shiftKey) {
                    const snapped = constrainToOctant(a.x1, a.y1, x, y);
                    x = snapped.x;
                    y = snapped.y;
                  }
                  updateById(a.id, { x2: x, y2: y });
                  endInteract();
                }}
              />
            </>
          ))}
      </Group>
    );
  };

  const renderArrow = (a: ArrowAnno, listening: boolean) => {
    const pts = arrowPoints(a);
    const pointerAtBeginning = a.ends === 'start' || a.ends === 'both';
    const pointerAtEnding = a.ends === 'end' || a.ends === 'both';
    const canMove = canManipulate(a.id);
    const showHandles = canMove;
    const endAng = endTangentAngle(
      a.x1,
      a.y1,
      a.c1x,
      a.c1y,
      a.c2x,
      a.c2y,
      a.x2,
      a.y2,
    );
    const startAng = startTangentAngle(
      a.x1,
      a.y1,
      a.c1x,
      a.c1y,
      a.c2x,
      a.c2y,
      a.x2,
      a.y2,
    );

    let body: ReactNode;
    if (!a.curved) {
      if (a.ends === 'none') {
        body = (
          <Line
            name="anno-body"
            points={[a.x1, a.y1, a.x2, a.y2]}
            stroke={konvaStroke(a.color)}
            strokeWidth={a.strokeWidth}
            lineCap="round"
            hitStrokeWidth={24}
          />
        );
      } else {
        body = (
          <Arrow
            name="anno-body"
            points={[a.x1, a.y1, a.x2, a.y2]}
            stroke={konvaStroke(a.color)}
            fill={konvaStroke(a.color)}
            strokeWidth={a.strokeWidth}
            pointerLength={arrowHeadSize(a.strokeWidth).length}
            pointerWidth={arrowHeadSize(a.strokeWidth).width}
            pointerAtBeginning={pointerAtBeginning}
            pointerAtEnding={pointerAtEnding}
            lineJoin="round"
            hitStrokeWidth={24}
          />
        );
      }
    } else {
      const headLen = arrowHeadSize(a.strokeWidth).length;
      const shaftTrim = headLen * 0.82;
      let shaftPts = pts;
      if (pointerAtEnding) {
        shaftPts = trimShaftEnd(shaftPts, endAng, shaftTrim);
      }
      if (pointerAtBeginning) {
        shaftPts = trimShaftStart(shaftPts, startAng + Math.PI, shaftTrim);
      }
      body = (
        <>
          <Line
            name="anno-body"
            points={shaftPts}
            stroke={konvaStroke(a.color)}
            strokeWidth={a.strokeWidth}
            lineCap="round"
            lineJoin="round"
            hitStrokeWidth={24}
          />
          {(a.ends === 'end' || a.ends === 'both') && (
            <Head x={a.x2} y={a.y2} angle={endAng} color={konvaStroke(a.color) ?? ''} size={a.strokeWidth} />
          )}
          {(a.ends === 'start' || a.ends === 'both') && (
            <Head
              x={a.x1}
              y={a.y1}
              angle={startAng + Math.PI}
              color={konvaStroke(a.color) ?? ''}
              size={a.strokeWidth}
            />
          )}
        </>
      );
    }

    return (
      <Group
        key={a.id}
        id={`anno-${a.id}`}
        listening={listening}
        draggable={canMove}
        onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
        onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
        onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onDragStart={() => {
          beginDragInteract();
          armDragHistory();
        }}
        onDragEnd={(ev) => {
          const dx = ev.target.x();
          const dy = ev.target.y();
          ev.target.position({ x: 0, y: 0 });
          commitSelectionDrag(a.id, dx, dy);
          endInteract();
        }}
      >
        {body}
        {showHandles && (
          <>
            <Circle
              x={a.x1}
              y={a.y1}
              radius={HANDLE_NODE_RADIUS}
              fill="#fff"
              stroke="#1e88e5"
              strokeWidth={2}
              draggable
              onDragStart={(ev) => {
                ev.cancelBubble = true;
                beginDragInteract();
                armDragHistory();
              }}
              onDragMove={(ev) => {
                ev.cancelBubble = true;
                let x = ev.target.x();
                let y = ev.target.y();
                const base = (
                  liveDragRef.current?.id === a.id
                    ? { ...a, ...liveDragRef.current.patch }
                    : a
                ) as ArrowAnno;
                if (!a.curved && ev.evt?.shiftKey) {
                  const snapped = constrainToOctant(base.x2, base.y2, x, y);
                  x = snapped.x;
                  y = snapped.y;
                  ev.target.position({ x, y });
                }
                liveDragRef.current = { id: a.id, patch: { x1: x, y1: y } };
                if (a.curved) {
                  patchLiveDrag({ id: a.id, patch: { x1: x, y1: y } });
                } else {
                  const body = ev.target.getParent()?.findOne('.anno-body') as
                    | Konva.Arrow
                    | Konva.Line
                    | null;
                  body?.points([x, y, base.x2, base.y2]);
                  body?.getLayer()?.batchDraw();
                }
              }}
              onDragEnd={(ev) => {
                ev.cancelBubble = true;
                let x = ev.target.x();
                let y = ev.target.y();
                if (!a.curved && ev.evt?.shiftKey) {
                  const snapped = constrainToOctant(a.x2, a.y2, x, y);
                  x = snapped.x;
                  y = snapped.y;
                }
                updateById(a.id, { x1: x, y1: y });
                endInteract();
              }}
            />
            <Circle
              x={a.x2}
              y={a.y2}
              radius={HANDLE_NODE_RADIUS}
              fill="#fff"
              stroke="#1e88e5"
              strokeWidth={2}
              draggable
              onDragStart={(ev) => {
                ev.cancelBubble = true;
                beginDragInteract();
                armDragHistory();
              }}
              onDragMove={(ev) => {
                ev.cancelBubble = true;
                let x = ev.target.x();
                let y = ev.target.y();
                const base = (
                  liveDragRef.current?.id === a.id
                    ? { ...a, ...liveDragRef.current.patch }
                    : a
                ) as ArrowAnno;
                if (!a.curved && ev.evt?.shiftKey) {
                  const snapped = constrainToOctant(base.x1, base.y1, x, y);
                  x = snapped.x;
                  y = snapped.y;
                  ev.target.position({ x, y });
                }
                liveDragRef.current = { id: a.id, patch: { x2: x, y2: y } };
                if (a.curved) {
                  patchLiveDrag({ id: a.id, patch: { x2: x, y2: y } });
                } else {
                  const body = ev.target.getParent()?.findOne('.anno-body') as
                    | Konva.Arrow
                    | Konva.Line
                    | null;
                  body?.points([base.x1, base.y1, x, y]);
                  body?.getLayer()?.batchDraw();
                }
              }}
              onDragEnd={(ev) => {
                ev.cancelBubble = true;
                let x = ev.target.x();
                let y = ev.target.y();
                if (!a.curved && ev.evt?.shiftKey) {
                  const snapped = constrainToOctant(a.x1, a.y1, x, y);
                  x = snapped.x;
                  y = snapped.y;
                }
                updateById(a.id, { x2: x, y2: y });
                endInteract();
              }}
            />
            {a.curved && (
              <>
                <Line
                  points={[a.x1, a.y1, a.c1x, a.c1y]}
                  stroke="#ffc107"
                  strokeWidth={1}
                  dash={[4, 4]}
                  listening={false}
                />
                <Line
                  points={[a.x2, a.y2, a.c2x, a.c2y]}
                  stroke="#ffc107"
                  strokeWidth={1}
                  dash={[4, 4]}
                  listening={false}
                />
                <Circle
                  x={a.c1x}
                  y={a.c1y}
                  radius={HANDLE_NODE_RADIUS}
                  fill="#ffc107"
                  stroke="#333"
                  strokeWidth={1}
                  draggable
                  onDragStart={(ev) => {
                    ev.cancelBubble = true;
                    beginDragInteract();
                    armDragHistory();
                  }}
                  onDragMove={(ev) => {
                    ev.cancelBubble = true;
                    patchLiveDrag({
                      id: a.id,
                      patch: { c1x: ev.target.x(), c1y: ev.target.y() },
                    });
                  }}
                  onDragEnd={(ev) => {
                    ev.cancelBubble = true;
                    updateById(a.id, { c1x: ev.target.x(), c1y: ev.target.y() });
                    endInteract();
                  }}
                />
                <Circle
                  x={a.c2x}
                  y={a.c2y}
                  radius={HANDLE_NODE_RADIUS}
                  fill="#ff9800"
                  stroke="#333"
                  strokeWidth={1}
                  draggable
                  onDragStart={(ev) => {
                    ev.cancelBubble = true;
                    beginDragInteract();
                    armDragHistory();
                  }}
                  onDragMove={(ev) => {
                    ev.cancelBubble = true;
                    patchLiveDrag({
                      id: a.id,
                      patch: { c2x: ev.target.x(), c2y: ev.target.y() },
                    });
                  }}
                  onDragEnd={(ev) => {
                    ev.cancelBubble = true;
                    updateById(a.id, { c2x: ev.target.x(), c2y: ev.target.y() });
                    endInteract();
                  }}
                />
              </>
            )}
          </>
        )}
      </Group>
    );
  };

  const renderDimension = (a: DimensionAnno, listening: boolean) => {
    const editing = textEdit?.id === a.id;
    // One stroke weight for witnesses, dim line, arrows, and label frame
    const strokeW = Math.max(1, a.strokeWidth * 0.55);
    const g = dimensionGeometry(a.x1, a.y1, a.x2, a.y2, a.offset, strokeW);
    const label = dimLabelBox(a);
    const canMove = canManipulate(a.id) && !editing;
    const showHandles = canMove;
    const inset = NOTE_PAD + strokeW / 2;
    const dx = g.d2x - g.d1x;
    const dy = g.d2y - g.d1y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    // Offset handle sits beside the label so it doesn't steal label clicks
    const handleAlong =
      Math.max(label.width, label.height) / 2 + 16;
    const offsetHandle = {
      x: g.midX + ux * handleAlong,
      y: g.midY + uy * handleAlong,
    };
    const openDimText = () => beginTextEdit(a);
    const onLabelClick = () => {
      if (isSelected(a.id) && selectedIds.length === 1) openDimText();
      else selectAnno(a.id);
    };
    const ang1 = Math.atan2(g.d1y - g.a1y, g.d1x - g.a1x);
    const ang2 = Math.atan2(g.d2y - g.a2y, g.d2x - g.a2x);
    // Shaft stops at the tips (inset from leaders) — gap left to each witness
    const tipSpan = Math.hypot(g.a2x - g.a1x, g.a2y - g.a1y) || 1;
    const headLen = Math.min(arrowHeadSize(strokeW).length, (tipSpan - 2) / 2);
    const shaftPad = Math.min(headLen * 0.85, (tipSpan - 2) / 2);
    const sx1 = g.a1x + ux * shaftPad;
    const sy1 = g.a1y + uy * shaftPad;
    const sx2 = g.a2x - ux * shaftPad;
    const sy2 = g.a2y - uy * shaftPad;
    return (
      <Group
        key={a.id}
        id={`anno-${a.id}`}
        listening={listening}
        onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
        onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
        onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
      >
        {/* Witness lines */}
        <Line
          points={[a.x1, a.y1, g.d1x, g.d1y]}
          stroke={konvaStroke(a.color)}
          strokeWidth={strokeW}
          listening={false}
        />
        <Line
          points={[a.x2, a.y2, g.d2x, g.d2y]}
          stroke={konvaStroke(a.color)}
          strokeWidth={strokeW}
          listening={false}
        />
        <Line
          points={[sx1, sy1, sx2, sy2]}
          stroke={konvaStroke(a.color)}
          strokeWidth={strokeW}
          lineCap="butt"
          hitStrokeWidth={20}
          onDblClick={openDimText}
          onDblTap={openDimText}
        />
        <Head
          x={g.a1x}
          y={g.a1y}
          angle={ang1}
          color={konvaStroke(a.color) ?? ''}
          size={strokeW}
        />
        <Head
          x={g.a2x}
          y={g.a2y}
          angle={ang2}
          color={konvaStroke(a.color) ?? ''}
          size={strokeW}
        />
        {!editing && (
          <Group
            x={label.x}
            y={label.y}
            onClick={onLabelClick}
            onTap={onLabelClick}
            onDblClick={openDimText}
            onDblTap={openDimText}
          >
            {/* Larger hit target around the value box */}
            <Rect
              x={-8}
              y={-8}
              width={label.width + 16}
              height={label.height + 16}
              fill="transparent"
            />
            <Rect
              width={label.width}
              height={label.height}
              fill={konvaFill(a.fill ?? '#ffffff') ?? '#ffffff'}
              fillEnabled
              stroke={konvaStroke(a.color)}
              strokeWidth={strokeW}
              cornerRadius={4}
            />
            <Text
              text={a.text || ' '}
              x={inset}
              y={inset}
              width={Math.max(4, label.width - inset * 2)}
              height={Math.max(4, label.height - inset * 2)}
              fontSize={a.fontSize}
              fontFamily="Segoe UI, sans-serif"
              fontStyle="600"
              lineHeight={NOTE_LINE}
              fill={annoLetterColor(a)}
              {...textGlyphStrokeProps(a.textWeight, annoLetterColor(a))}
              align="center"
              verticalAlign="middle"
              wrap="none"
              listening={false}
            />
          </Group>
        )}
        {showHandles && (
          <>
            <Circle
              x={a.x1}
              y={a.y1}
              radius={HANDLE_NODE_RADIUS}
              fill="#fff"
              stroke="#1e88e5"
              strokeWidth={2}
              draggable
              onMouseDown={(ev) => {
                ev.cancelBubble = true;
              }}
              onTouchStart={(ev) => {
                ev.cancelBubble = true;
              }}
              onDragStart={(ev) => {
                ev.cancelBubble = true;
                beginDragInteract();
                armDragHistory();
              }}
              onDragMove={(ev) => {
                ev.cancelBubble = true;
                patchLiveDrag({
                  id: a.id,
                  patch: { x1: ev.target.x(), y1: ev.target.y() },
                });
              }}
              onDragEnd={(ev) => {
                ev.cancelBubble = true;
                updateById(a.id, { x1: ev.target.x(), y1: ev.target.y() });
                endInteract();
              }}
            />
            <Circle
              x={a.x2}
              y={a.y2}
              radius={HANDLE_NODE_RADIUS}
              fill="#fff"
              stroke="#1e88e5"
              strokeWidth={2}
              draggable
              onMouseDown={(ev) => {
                ev.cancelBubble = true;
              }}
              onTouchStart={(ev) => {
                ev.cancelBubble = true;
              }}
              onDragStart={(ev) => {
                ev.cancelBubble = true;
                beginDragInteract();
                armDragHistory();
              }}
              onDragMove={(ev) => {
                ev.cancelBubble = true;
                patchLiveDrag({
                  id: a.id,
                  patch: { x2: ev.target.x(), y2: ev.target.y() },
                });
              }}
              onDragEnd={(ev) => {
                ev.cancelBubble = true;
                updateById(a.id, { x2: ev.target.x(), y2: ev.target.y() });
                endInteract();
              }}
            />
            <Circle
              x={offsetHandle.x}
              y={offsetHandle.y}
              radius={HANDLE_NODE_RADIUS}
              fill="#fff"
              stroke="#1e88e5"
              strokeWidth={2}
              draggable
              onMouseDown={(ev) => {
                ev.cancelBubble = true;
              }}
              onTouchStart={(ev) => {
                ev.cancelBubble = true;
              }}
              onDragStart={(ev) => {
                ev.cancelBubble = true;
                beginDragInteract();
                armDragHistory();
              }}
              onDragMove={(ev) => {
                ev.cancelBubble = true;
                const offset = dimensionOffsetFromPointer(
                  a.x1,
                  a.y1,
                  a.x2,
                  a.y2,
                  ev.target.x(),
                  ev.target.y(),
                );
                patchLiveDrag({ id: a.id, patch: { offset } });
              }}
              onDragEnd={(ev) => {
                ev.cancelBubble = true;
                const offset = dimensionOffsetFromPointer(
                  a.x1,
                  a.y1,
                  a.x2,
                  a.y2,
                  ev.target.x(),
                  ev.target.y(),
                );
                updateById(a.id, { offset });
                endInteract();
              }}
            />
          </>
        )}
      </Group>
    );
  };

  const renderNoteFrame = (
    a: NoteAnno | LeaderAnno,
    editing: boolean,
    groupProps: {
      key?: string;
      id?: string;
      x: number;
      y: number;
      listening: boolean;
      draggable: boolean;
      onClick: (ev: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => void;
      onTap: (ev: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => void;
      onMouseDown?: (ev: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => void;
      onTouchStart?: (ev: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => void;
      onDblClick: () => void;
      onDblTap: () => void;
      onDragStart: (ev: Konva.KonvaEventObject<DragEvent>) => void;
      onDragMove?: (ev: Konva.KonvaEventObject<DragEvent>) => void;
      onDragEnd: (ev: Konva.KonvaEventObject<DragEvent>) => void;
      onTransformStart: () => void;
      onTransformEnd: (ev: Konva.KonvaEventObject<Event>) => void;
    },
  ) => {
    const strokeW = Math.max(1, a.strokeWidth * 0.7);
    const inset = noteTextInset(a.strokeWidth);
    const live =
      editing && textEdit?.id === a.id
        ? { width: textEdit.width, height: textEdit.height }
        : { width: a.width, height: a.height };
    return (
      <Group
        key={groupProps.key}
        id={groupProps.id}
        x={groupProps.x}
        y={groupProps.y}
        width={live.width}
        height={live.height}
        draggable={groupProps.draggable}
        listening={groupProps.listening}
        onClick={groupProps.onClick}
        onTap={groupProps.onTap}
        onMouseDown={groupProps.onMouseDown}
        onTouchStart={groupProps.onTouchStart}
        onDblClick={groupProps.onDblClick}
        onDblTap={groupProps.onDblTap}
        onDragStart={groupProps.onDragStart}
        onDragMove={groupProps.onDragMove}
        onDragEnd={groupProps.onDragEnd}
        onTransformStart={groupProps.onTransformStart}
        onTransformEnd={groupProps.onTransformEnd}
      >
        <Rect
          width={live.width}
          height={live.height}
          fill={konvaFill(a.fill ?? '#ffffff')}
          stroke={konvaStroke(a.color)}
          strokeWidth={strokeW}
          cornerRadius={4}
          shadowColor={
            (a.fill ?? '#ffffff') === 'transparent' ? undefined : 'rgba(0,0,0,0.18)'
          }
          shadowBlur={(a.fill ?? '#ffffff') === 'transparent' ? 0 : 5}
          shadowOffsetY={(a.fill ?? '#ffffff') === 'transparent' ? 0 : 2}
        />
        {!editing && (
          <Text
            text={a.text}
            x={inset}
            y={inset}
            width={Math.max(4, live.width - inset * 2)}
            height={Math.max(4, live.height - inset * 2)}
            fontSize={a.fontSize}
            fontFamily="Segoe UI, sans-serif"
            lineHeight={NOTE_LINE}
            fill={annoLetterColor(a)}
            {...textGlyphStrokeProps(a.textWeight, annoLetterColor(a))}
            align="center"
            verticalAlign="middle"
            wrap="word"
            listening={false}
          />
        )}
      </Group>
    );
  };

  const finishNoteTransform = (
    a: NoteAnno | LeaderAnno,
    ev: Konva.KonvaEventObject<Event>,
  ) => {
    dragHistoryArmed.current = false;
    const node = ev.target;
    const sx = node.scaleX();
    const sy = node.scaleY();
    node.scaleX(1);
    node.scaleY(1);
    const desiredW = Math.max(NOTE_MIN_W, (node.width() || a.width) * sx);
    const desiredH = Math.max(28, (node.height() || a.height) * sy);
    const fitted = fitNoteBoxToSize(
      a.text,
      a.fontSize,
      desiredW,
      desiredH,
      a.width,
      a.height,
      'Note',
      a.strokeWidth,
    );
    node.width(fitted.width);
    node.height(fitted.height);
    node.getLayer()?.batchDraw();
    updateById(a.id, {
      x: node.x(),
      y: node.y(),
      width: fitted.width,
      height: fitted.height,
    });
  };

  const renderNote = (a: NoteAnno, listening: boolean) => {
    const editing = textEdit?.id === a.id;
    return renderNoteFrame(a, editing, {
      key: a.id,
      id: `anno-${a.id}`,
      x: a.x,
      y: a.y,
      listening: listening && !editing,
      draggable: canManipulate(a.id) && !editing,
      onMouseDown: (ev) => onAnnoPointerDown(a.id, ev),
      onTouchStart: (ev) => onAnnoPointerDown(a.id, ev),
      onClick: (ev) => selectAnnoFromClick(a.id, ev.evt),
      onTap: (ev) => selectAnnoFromClick(a.id, ev.evt),
      onDblClick: () => beginTextEdit(a),
      onDblTap: () => beginTextEdit(a),
      onDragStart: (_ev) => {
        beginDragInteract();
        armDragHistory();
      },
      onDragEnd: (ev) => {
        const dx = ev.target.x() - a.x;
        const dy = ev.target.y() - a.y;
        if (selectedIds.length > 1 && isSelected(a.id)) {
          commitSelectionDrag(a.id, dx, dy);
        } else {
          updateById(a.id, { x: ev.target.x(), y: ev.target.y() });
        }
        endInteract();
      },
      onTransformStart: () => {
        beginTransformInteract();
        armDragHistory();
      },
      onTransformEnd: (ev) => {
        finishNoteTransform(a, ev);
        endInteract();
      },
    });
  };

  const renderFloatingText = (a: TextAnno, listening: boolean) => {
    const editing = textEdit?.id === a.id;
    const live =
      editing && textEdit?.id === a.id
        ? { width: textEdit.width, height: textEdit.height }
        : { width: a.width, height: a.height };
    return (
      <Text
        key={a.id}
        id={`anno-${a.id}`}
        x={a.x}
        y={a.y}
        width={live.width}
        height={live.height}
        rotation={a.rotation ?? 0}
        text={editing ? '' : a.text}
        padding={TEXT_PAD}
        fontSize={a.fontSize}
        fontFamily="Segoe UI, sans-serif"
        lineHeight={NOTE_LINE}
        fill={konvaStroke(annoLetterColor(a))}
        {...textGlyphStrokeProps(a.textWeight, annoLetterColor(a))}
        align="left"
        verticalAlign="top"
        wrap="word"
        listening={listening && !editing}
        draggable={canManipulate(a.id) && !editing}
        onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
        onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
        onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        onDblClick={() => beginTextEdit(a)}
        onDblTap={() => beginTextEdit(a)}
        onDragStart={() => {
          beginDragInteract();
          armDragHistory();
        }}
        onDragEnd={(ev) => {
          const dx = ev.target.x() - a.x;
          const dy = ev.target.y() - a.y;
          const rot = ev.target.rotation();
          if (selectedIds.length > 1 && isSelected(a.id)) {
            commitSelectionDrag(a.id, dx, dy);
            if (Math.abs(rot - (a.rotation ?? 0)) > 0.01) {
              updateById(a.id, { rotation: rot });
            }
          } else {
            updateById(a.id, {
              x: ev.target.x(),
              y: ev.target.y(),
              rotation: rot,
            });
          }
          endInteract();
        }}
        onTransformStart={() => {
          beginShapeTransform(a.id);
        }}
        onTransformEnd={(ev) => {
          armDragHistory();
          const node = ev.target;
          const sx = node.scaleX();
          const sy = node.scaleY();
          node.scaleX(1);
          node.scaleY(1);
          const width = Math.max(24, live.width * Math.abs(sx));
          const height = Math.max(16, live.height * Math.abs(sy));
          node.width(width);
          node.height(height);
          updateById(a.id, {
            x: node.x(),
            y: node.y(),
            width,
            height,
            rotation: node.rotation(),
          });
          endShapeTransform();
        }}
      />
    );
  };

  const syncLeaderShaft = (
    group: Konva.Group | null | undefined,
    ax: number,
    ay: number,
    x: number,
    y: number,
    w: number,
    h: number,
  ) => {
    if (!group) return;
    const attach = leaderAttachPoint(ax, ay, x, y, w, h);
    const shaft = group.findOne('.leader-line') as Konva.Arrow | null;
    shaft?.points([attach.x, attach.y, ax, ay]);
    group.getLayer()?.batchDraw();
  };

  const renderLeader = (a: LeaderAnno, listening: boolean) => {
    const editing = textEdit?.id === a.id;
    const boxW = editing && textEdit ? textEdit.width : a.width;
    const boxH = editing && textEdit ? textEdit.height : a.height;
    const attach = leaderAttachPoint(a.ax, a.ay, a.x, a.y, boxW, boxH);
    const boxDrag = canManipulate(a.id) && !editing;
    return (
      <Group key={a.id} name={`anno-${a.id}`} listening={listening}>
        <Arrow
          name="leader-line"
          points={[attach.x, attach.y, a.ax, a.ay]}
          stroke={konvaStroke(a.color)}
          fill={konvaStroke(a.color)}
          strokeWidth={a.strokeWidth}
          pointerLength={arrowHeadSize(a.strokeWidth).length}
          pointerWidth={arrowHeadSize(a.strokeWidth).width}
          lineJoin="round"
          hitStrokeWidth={20}
          onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
          onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
          onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
          onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
        />
        {/* Text box — drag to move; Transformer binds to this id for resize */}
        {renderNoteFrame(a, editing, {
          id: `anno-${a.id}`,
          x: a.x,
          y: a.y,
          listening: !editing,
          draggable: boxDrag,
          onMouseDown: (ev) => {
            ev.cancelBubble = true;
            onAnnoPointerDown(a.id, ev);
          },
          onTouchStart: (ev) => {
            ev.cancelBubble = true;
            onAnnoPointerDown(a.id, ev);
          },
          onClick: (ev) => selectAnnoFromClick(a.id, ev.evt),
          onTap: (ev) => selectAnnoFromClick(a.id, ev.evt),
          onDblClick: () => beginTextEdit(a),
          onDblTap: () => beginTextEdit(a),
          onDragStart: (ev) => {
            ev.cancelBubble = true;
            beginDragInteract();
            armDragHistory();
          },
          onDragMove: (ev) => {
            ev.cancelBubble = true;
            syncLeaderShaft(
              ev.target.getParent() as Konva.Group,
              a.ax,
              a.ay,
              ev.target.x(),
              ev.target.y(),
              a.width,
              a.height,
            );
          },
          onDragEnd: (ev) => {
            ev.cancelBubble = true;
            const dx = ev.target.x() - a.x;
            const dy = ev.target.y() - a.y;
            if (selectedIds.length > 1 && isSelected(a.id)) {
              commitSelectionDrag(a.id, dx, dy);
            } else {
              updateById(a.id, { x: ev.target.x(), y: ev.target.y() });
            }
            endInteract();
          },
          onTransformStart: () => {
            beginShapeTransform(a.id);
            armDragHistory();
          },
          onTransformEnd: (ev) => {
            finishNoteTransform(a, ev);
            endShapeTransform();
          },
        })}
        {/* Single tip handle — drag the leader point */}
        {boxDrag && (
          <Circle
            name="leader-tip-handle"
            x={a.ax}
            y={a.ay}
            radius={HANDLE_NODE_RADIUS}
            fill="#fff"
            stroke="#1e88e5"
            strokeWidth={2}
            draggable
            onMouseDown={(ev) => {
              ev.cancelBubble = true;
            }}
            onTouchStart={(ev) => {
              ev.cancelBubble = true;
            }}
            onDragStart={(ev) => {
              ev.cancelBubble = true;
              beginDragInteract();
              armDragHistory();
            }}
            onDragMove={(ev) => {
              ev.cancelBubble = true;
              syncLeaderShaft(
                ev.target.getParent() as Konva.Group,
                ev.target.x(),
                ev.target.y(),
                a.x,
                a.y,
                a.width,
                a.height,
              );
            }}
            onDragEnd={(ev) => {
              ev.cancelBubble = true;
              updateById(a.id, { ax: ev.target.x(), ay: ev.target.y() });
              endInteract();
            }}
          />
        )}
      </Group>
    );
  };

  /** Read-only visuals for marks stored on a paste (parent document view). */
  const renderPasteInnerAnno = (inner: Annotation): ReactNode => {
    if (inner.type === 'draw') return renderDraw(inner, false);
    if (inner.type === 'line') return renderLine(inner, false);
    if (inner.type === 'arrow') return renderArrow(inner, false);
    if (inner.type === 'note') return renderNote(inner, false);
    if (inner.type === 'leader') return renderLeader(inner, false);
    if (inner.type === 'dimension') return renderDimension(inner, false);
    if (inner.type === 'rect') {
      return (
        <Rect
          key={inner.id}
          x={inner.x}
          y={inner.y}
          width={inner.width}
          height={inner.height}
          rotation={inner.rotation ?? 0}
          cornerRadius={rectCornerRadius(
            inner.corner,
            inner.width,
            inner.height,
            inner.cornerRadius,
          )}
          stroke={konvaStroke(inner.color)}
          strokeWidth={inner.strokeWidth}
          fill={konvaFill(inner.fill)}
          fillEnabled={Boolean(konvaFill(inner.fill))}
          listening={false}
        />
      );
    }
    if (inner.type === 'ellipse') {
      return (
        <Ellipse
          key={inner.id}
          x={inner.x + inner.width / 2}
          y={inner.y + inner.height / 2}
          radiusX={Math.abs(inner.width / 2)}
          radiusY={Math.abs(inner.height / 2)}
          stroke={konvaStroke(inner.color)}
          strokeWidth={inner.strokeWidth}
          fill={konvaFill(inner.fill)}
          fillEnabled={Boolean(konvaFill(inner.fill))}
          listening={false}
        />
      );
    }
    if (inner.type === 'text') {
      return (
        <Text
          key={inner.id}
          x={inner.x}
          y={inner.y}
          width={inner.width}
          text={inner.text}
          fontSize={inner.fontSize}
          fill={konvaStroke(annoLetterColor(inner))}
          {...textGlyphStrokeProps(inner.textWeight, annoLetterColor(inner))}
          listening={false}
        />
      );
    }
    if (inner.type === 'image') {
      const img = snippetImages[inner.src] ?? takePrimedSnippetBitmap(inner.src);
      if (!img) return null;
      return (
        <KonvaImage
          key={inner.id}
          image={img}
          x={inner.x}
          y={inner.y}
          width={inner.width}
          height={inner.height}
          rotation={inner.rotation ?? 0}
          listening={false}
        />
      );
    }
    return null;
  };

  const editingAnno = textEdit
    ? annotations.find((a) => a.id === textEdit.id)
    : null;
  const editBox = textEdit
    ? editingAnno &&
      (editingAnno.type === 'note' ||
        editingAnno.type === 'leader' ||
        editingAnno.type === 'text')
      ? {
          x: editingAnno.x,
          y: editingAnno.y,
          width: textEdit.width,
          height: textEdit.height,
          fontSize: editingAnno.fontSize,
        }
      : textEdit
    : null;
  return (
    <div
      className={`canvas-wrap${canvasBgClear ? '' : ' canvas-wrap-solid'}`}
      ref={wrapRef}
      style={{
        backgroundColor: canvasBgClear ? undefined : canvasBackground,
        backgroundImage: canvasBgClear ? undefined : 'none',
        cursor:
          settings.tool === 'eraser'
            ? 'none'
            : settings.tool === 'none'
              ? 'default'
              : onPixelPick ||
                  settings.tool === 'fill' ||
                  (settings.tool === 'draw' && settings.strokeSample) ||
                  marqueeTool
                ? 'crosshair'
                : settings.tool === 'select'
                  ? selectGesture.current || selectMarquee
                    ? 'crosshair'
                    : 'default'
                  : 'crosshair',
      }}
      onMouseLeave={() => {
        if (settings.tool === 'eraser') setEraserCursor(null);
      }}
      onContextMenu={(e) => e.preventDefault()}
      onDragOver={(e) => {
        if (!onStickerDrop) return;
        const types = e.dataTransfer.types;
        const ok =
          types.includes('application/x-yoink-sticker') ||
          types.includes('text/plain');
        if (!ok) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(e) => {
        if (!onStickerDrop) return;
        e.preventDefault();
        const id =
          e.dataTransfer.getData('application/x-yoink-sticker') ||
          e.dataTransfer.getData('text/plain');
        if (!id) return;
        const stage = stageRef.current;
        if (!stage) return;
        const box = stage.container().getBoundingClientRect();
        if (box.width < 1 || box.height < 1) return;
        const pos = {
          x: ((e.clientX - box.left) / box.width) * stage.width(),
          y: ((e.clientY - box.top) / box.height) * stage.height(),
        };
        const p = toImageSpace(pos);
        onStickerDrop(id, p);
      }}
    >
      <Stage
        ref={stageRef}
        width={width}
        height={height}
        scaleX={scale}
        scaleY={scale}
        onMouseDown={(e) => {
          if (ctxMenu) setCtxMenu(null);
          onPointerDown(e);
        }}
        onMousemove={onPointerMove}
        onMouseup={onPointerUp}
        onTouchStart={onPointerDown}
        onTouchMove={onPointerMove}
        onTouchEnd={onPointerUp}
        onDblClick={() => {
          if (settings.polyline && draft?.type === 'line' && draft.points) {
            finishPolylineDraft(false);
          }
        }}
        onDblTap={() => {
          if (settings.polyline && draft?.type === 'line' && draft.points) {
            finishPolylineDraft(false);
          }
        }}
        onContextMenu={onStageContextMenu}
      >
        <Layer
          listening={
            !onPixelPick &&
            !marqueeTool &&
            settings.tool !== 'fill' &&
            settings.tool !== 'eraser' &&
            !(settings.tool === 'draw' && settings.strokeSample)
          }
        >
          <Group x={padL} y={padT}>
            {/* Underlay — glass behind the capture (checkers or Options colour) */}
            <Rect
              key={
                canvasBgClear
                  ? 'yoink-bg-clear'
                  : `yoink-bg-${canvasBackground}`
              }
              id="yoink-canvas-bg"
              x={-padL}
              y={-padT}
              width={contentW}
              height={contentH}
              listening={false}
              perfectDrawEnabled={false}
              {...(canvasBgClear
                ? {
                    fill: undefined,
                    fillPatternImage:
                      checkerTile as unknown as HTMLImageElement,
                    fillPatternRepeat: 'repeat' as const,
                  }
                : {
                    fill: canvasBackground,
                    fillPatternImage: undefined,
                    fillPatternRepeat: undefined,
                  })}
            />
            <KonvaImage
              key={`capture-${image.width}x${image.height}-${image.src.slice(-48)}`}
              id="capture-image"
              image={image}
              width={image.width}
              height={image.height}
              listening={settings.tool === 'none' && !textEdit && !onPixelPick}
              hitFunc={fullBoundsHitFunc}
              onMouseDown={(ev) => {
                if (settings.tool !== 'none' || textEdit || onPixelPick) return;
                const btn = (ev.evt as MouseEvent).button;
                if (btn === 2) return;
                ev.cancelBubble = true;
                onSelect(CAPTURE_IMAGE_ID, {
                  shift: isAdditiveSelect(ev.evt),
                });
              }}
              onTouchStart={(ev) => {
                if (settings.tool !== 'none' || textEdit || onPixelPick) return;
                ev.cancelBubble = true;
                onSelect(CAPTURE_IMAGE_ID);
              }}
              onTransformStart={() => {
                setFrozenViewScale(viewZoomRef.current);
                beginTransformInteract();
              }}
              onTransform={(ev) => {
                const live = readCaptureLiveResize(ev.target);
                syncLiveAnnoGroup(live);
                scheduleLiveCaptureResize(live);
              }}
              onTransformEnd={(ev) => {
                const node = ev.target;
                const live = readCaptureLiveResize(node);
                const newW = Math.max(16, Math.round(live.w));
                const newH = Math.max(16, Math.round(live.h));
                node.scaleX(1);
                node.scaleY(1);
                node.position({ x: 0, y: 0 });
                node.width(image.width);
                node.height(image.height);
                const g = liveAnnoGroupRef.current;
                if (g) {
                  g.position({ x: 0, y: 0 });
                  g.scale({ x: 1, y: 1 });
                }
                clearLiveCaptureResize();
                if (
                  Math.abs(newW - image.width) >= 1 ||
                  Math.abs(newH - image.height) >= 1
                ) {
                  onResizeImage?.(newW, newH);
                }
                endInteract();
              }}
            />
          {/* Scale annotations with the capture during drag-resize (baked on mouse-up) */}
          <Group
            ref={(node) => {
              liveAnnoGroupRef.current = node;
            }}
            x={liveCaptureResize?.x ?? 0}
            y={liveCaptureResize?.y ?? 0}
            scaleX={liveAnnoScaleX}
            scaleY={liveAnnoScaleY}
            listening={!liveCaptureResize}
          >
          {allAnnos.map((a, orderIndex) => {
            // Index in key forces Konva remount when Send to back / Bring to front
            const orderKey = `${a.id}#${orderIndex}`;
            const withOrderKey = (node: ReactNode) => {
              if (!isValidElement(node)) return node;
              return cloneElement(node as ReactElement, { key: orderKey });
            };
            const listening =
              shapesArePickable ||
              (settings.tool === 'none' && isSelected(a.id)) ||
              draft?.id === a.id;
            if (a.type === 'image') {
              if (a.fillOverlay) return null;
              const htmlImg =
                snippetImages[a.src] ?? takePrimedSnippetBitmap(a.src);
              if (!htmlImg) return null;
              const inners = a.innerAnnotations ?? [];
              const nativeW = Math.max(1, htmlImg.width);
              const nativeH = Math.max(1, htmlImg.height);
              return (
                <Group
                  key={orderKey}
                  id={`anno-${a.id}`}
                  x={a.x}
                  y={a.y}
                  rotation={a.rotation ?? 0}
                  listening={listening}
                  draggable={canManipulate(a.id)}
                  onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
                  onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
                  onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
                  onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
                  onDblClick={(ev) => {
                    ev.cancelBubble = true;
                    if (shapesArePickable || canManipulate(a.id)) {
                      onEnterPasteEdit?.(a.id);
                    }
                  }}
                  onDblTap={(ev) => {
                    ev.cancelBubble = true;
                    if (shapesArePickable || canManipulate(a.id)) {
                      onEnterPasteEdit?.(a.id);
                    }
                  }}
                  onDragStart={() => {
                    beginDragInteract();
                    armDragHistory();
                  }}
                  onDragEnd={(ev) => {
                    const dx = ev.target.x() - a.x;
                    const dy = ev.target.y() - a.y;
                    const rot = ev.target.rotation();
                    if (selectedIds.length > 1 && isSelected(a.id)) {
                      commitSelectionDrag(a.id, dx, dy);
                      if (Math.abs(rot - (a.rotation ?? 0)) > 0.01) {
                        updateById(a.id, { rotation: rot });
                      }
                    } else {
                      updateById(a.id, {
                        x: ev.target.x(),
                        y: ev.target.y(),
                        rotation: rot,
                      });
                    }
                    endInteract();
                  }}
                  onTransformStart={() => {
                    beginShapeTransform(a.id);
                  }}
                  onTransformEnd={(ev) => {
                    armDragHistory();
                    const node = ev.target;
                    const sx = node.scaleX();
                    const sy = node.scaleY();
                    node.scaleX(1);
                    node.scaleY(1);
                    const nextW = Math.max(8, Math.abs(a.width * sx));
                    const nextH = Math.max(8, Math.abs(a.height * sy));
                    updateById(a.id, {
                      x: node.x(),
                      y: node.y(),
                      width: nextW,
                      height: nextH,
                      rotation: node.rotation(),
                    });
                    if (a.stickerId) {
                      onStickerPlaceSize?.(a.stickerId, nextW, nextH);
                    }
                    endShapeTransform();
                  }}
                >
                  <KonvaImage
                    key={a.src}
                    image={htmlImg}
                    x={0}
                    y={0}
                    width={a.width}
                    height={a.height}
                    listening={listening}
                    hitFunc={fullBoundsHitFunc}
                  />
                  {inners.length > 0 && (
                    <Group
                      x={0}
                      y={0}
                      scaleX={a.width / nativeW}
                      scaleY={a.height / nativeH}
                      listening={false}
                    >
                      {inners.map((inner) => renderPasteInnerAnno(inner))}
                    </Group>
                  )}
                </Group>
              );
            }
            if (a.type === 'draw') {
              return withOrderKey(
                renderDraw(a, listening || settings.tool === 'draw'),
              );
            }
            if (a.type === 'line') return withOrderKey(renderLine(a, listening));
            if (a.type === 'arrow') {
              return withOrderKey(renderArrow(a, listening));
            }
            if (a.type === 'rect') {
              return withOrderKey(
                <Rect
                  id={`anno-${a.id}`}
                  x={a.x}
                  y={a.y}
                  width={a.width}
                  height={a.height}
                  rotation={a.rotation ?? 0}
                  cornerRadius={rectCornerRadius(
                    a.corner,
                    a.width,
                    a.height,
                    a.cornerRadius,
                  )}
                  stroke={konvaStroke(a.color)}
                  strokeWidth={a.strokeWidth}
                  fill={konvaFill(a.fill)}
                  fillEnabled={Boolean(konvaFill(a.fill))}
                  hitFunc={
                    konvaFill(a.fill)
                      ? fullBoundsHitFunc
                      : strokeOnlyRectHitFunc
                  }
                  hitStrokeWidth={Math.max(20, a.strokeWidth + 12)}
                  listening={listening}
                  draggable={canManipulate(a.id)}
                  onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
        onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
        onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
                  onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
                  onDragStart={() => {
                    beginDragInteract();
                    armDragHistory();
                  }}
                  onDragEnd={(ev) => {
                    const dx = ev.target.x() - a.x;
                    const dy = ev.target.y() - a.y;
                    const rot = ev.target.rotation();
                    if (selectedIds.length > 1 && isSelected(a.id)) {
                      commitSelectionDrag(a.id, dx, dy);
                      if (Math.abs(rot - (a.rotation ?? 0)) > 0.01) {
                        updateById(a.id, { rotation: rot });
                      }
                    } else {
                      updateById(a.id, {
                        x: ev.target.x(),
                        y: ev.target.y(),
                        rotation: rot,
                      });
                    }
                    endInteract();
                  }}
                  onTransformStart={() => {
                    beginShapeTransform(a.id);
                  }}
                  onTransformEnd={(ev) => {
                    armDragHistory();
                    const node = ev.target;
                    const sx = node.scaleX();
                    const sy = node.scaleY();
                    node.scaleX(1);
                    node.scaleY(1);
                    updateById(a.id, {
                      x: node.x(),
                      y: node.y(),
                      width: Math.max(4, Math.abs(node.width() * sx)),
                      height: Math.max(4, Math.abs(node.height() * sy)),
                      rotation: node.rotation(),
                    });
                    endShapeTransform();
                  }}
                />,
              );
            }
            if (a.type === 'ellipse') {
              return withOrderKey(
                <Ellipse
                  id={`anno-${a.id}`}
                  x={a.x + a.width / 2}
                  y={a.y + a.height / 2}
                  radiusX={Math.abs(a.width / 2)}
                  radiusY={Math.abs(a.height / 2)}
                  stroke={konvaStroke(a.color)}
                  strokeWidth={a.strokeWidth}
                  fill={konvaFill(a.fill)}
                  fillEnabled={Boolean(konvaFill(a.fill))}
                  hitFunc={
                    konvaFill(a.fill)
                      ? filledEllipseHitFunc
                      : strokeOnlyEllipseHitFunc
                  }
                  hitStrokeWidth={Math.max(20, a.strokeWidth + 12)}
                  listening={listening}
                  draggable={canManipulate(a.id)}
                  onMouseDown={(ev) => onAnnoPointerDown(a.id, ev)}
                  onTouchStart={(ev) => onAnnoPointerDown(a.id, ev)}
                  onClick={(ev) => selectAnnoFromClick(a.id, ev.evt)}
                  onTap={(ev) => selectAnnoFromClick(a.id, ev.evt)}
                  onDragStart={() => {
                    beginDragInteract();
                    armDragHistory();
                  }}
                  onDragEnd={(ev) => {
                    const nx = ev.target.x() - a.width / 2;
                    const ny = ev.target.y() - a.height / 2;
                    const dx = nx - a.x;
                    const dy = ny - a.y;
                    if (selectedIds.length > 1 && isSelected(a.id)) {
                      commitSelectionDrag(a.id, dx, dy);
                    } else {
                      updateById(a.id, { x: nx, y: ny });
                    }
                    endInteract();
                  }}
                  onTransformStart={() => {
                    beginTransformInteract();
                    armDragHistory();
                  }}
                  onTransformEnd={(ev) => {
                    const node = ev.target;
                    const sx = node.scaleX();
                    const sy = node.scaleY();
                    node.scaleX(1);
                    node.scaleY(1);
                    const rw = Math.max(4, node.width() * sx);
                    const rh = Math.max(4, node.height() * sy);
                    updateById(a.id, {
                      x: node.x() - rw / 2,
                      y: node.y() - rh / 2,
                      width: rw,
                      height: rh,
                    });
                    endInteract();
                  }}
                />,
              );
            }
            if (a.type === 'note') return withOrderKey(renderNote(a, listening));
            if (a.type === 'text') {
              return withOrderKey(renderFloatingText(a, listening));
            }
            if (a.type === 'leader') {
              return withOrderKey(renderLeader(a, listening));
            }
            if (a.type === 'dimension') {
              return withOrderKey(renderDimension(a, listening));
            }
            return null;
          })}
          {dimPlace &&
            (dimPlace.phase === 'p1' || dimPlace.phase === 'p2') && (
              <>
                <Circle
                  x={dimPlace.x1}
                  y={dimPlace.y1}
                  radius={5}
                  fill={colorWithTranslucency(
                    settings.color,
                    settings.strokeTranslucent,
                  )}
                  stroke="#fff"
                  strokeWidth={1.5}
                  listening={false}
                />
                {dimPlace.phase === 'p2' && (
                  <Circle
                    x={dimPlace.x2}
                    y={dimPlace.y2}
                    radius={5}
                    fill={colorWithTranslucency(
                      settings.color,
                      settings.strokeTranslucent,
                    )}
                    stroke="#fff"
                    strokeWidth={1.5}
                    listening={false}
                  />
                )}
              </>
            )}
          </Group>
          {!textEdit &&
            !liveCaptureResize &&
            settings.tool === 'none' &&
            selectedIds.map((id) => {
              if (isCaptureImageId(id)) return null;
              const anno = annotations.find((a) => a.id === id);
              if (!anno || !isTransformableType(anno.type)) return null;
              const rotOnly = rotateOnlyType(anno.type);
              const canRot = canRotateType(anno.type);
              // Same size for resize nodes and rotate dots; mild grow when zoomed out
              const inv = 1 / Math.max(0.2, scale);
              const anchorPx = Math.min(
                10,
                Math.max(
                  HANDLE_NODE_RADIUS * 2,
                  Math.round(HANDLE_NODE_RADIUS * 2 * Math.min(inv, 1.4)),
                ),
              );
              return (
                <Transformer
                  key={`tr-${id}`}
                  ref={(el) => {
                    const prev = trByIdRef.current.get(id);
                    if (prev && prev !== el) disposeOppositeRotateHandle(prev);
                    if (el) {
                      trByIdRef.current.set(id, el);
                      if (canRot) ensureOppositeRotateHandle(el);
                      else disposeOppositeRotateHandle(el);
                    } else {
                      if (prev) disposeOppositeRotateHandle(prev);
                      trByIdRef.current.delete(id);
                    }
                  }}
                  rotateEnabled={canRot}
                  rotateAnchorOffset={Math.round(anchorPx * 1.5)}
                  rotateAnchorCursor="grab"
                  rotationSnapTolerance={5}
                  anchorSize={anchorPx}
                  anchorStrokeWidth={1}
                  borderStrokeWidth={Math.max(1, Math.min(1.5, inv))}
                  anchorStyleFunc={(anchor) => {
                    // Force identical size for corner nodes and rotate dots
                    anchor.width(anchorPx);
                    anchor.height(anchorPx);
                    anchor.offsetX(anchorPx / 2);
                    anchor.offsetY(anchorPx / 2);
                    anchor.hitStrokeWidth(Math.max(10, Math.round(anchorPx * 1.4)));
                    if (anchor.hasName('rotater')) {
                      anchor.cornerRadius(anchorPx / 2);
                      anchor.fill('#3b9eff');
                      anchor.stroke('#1a6fd4');
                      anchor.strokeWidth(1);
                    }
                  }}
                  // Multi-select: show handles on each item; block resize until single
                  boundBoxFunc={(oldBox, newBox) => {
                    if (multiSelect) return oldBox;
                    if (rotOnly) return newBox;
                    const sizeUnchanged =
                      Math.abs(oldBox.width - newBox.width) < 0.5 &&
                      Math.abs(oldBox.height - newBox.height) < 0.5;
                    if (sizeUnchanged) return newBox;
                    const minW = anno.type === 'text' ? 24 : 40;
                    const minH = anno.type === 'text' ? 16 : 28;
                    if (newBox.width < minW || newBox.height < minH) return oldBox;
                    return newBox;
                  }}
                  enabledAnchors={
                    rotOnly
                      ? []
                      : [
                          'top-left',
                          'top-right',
                          'bottom-left',
                          'bottom-right',
                          'middle-left',
                          'middle-right',
                          'top-center',
                          'bottom-center',
                        ]
                  }
                  onTransform={() => {
                    applyRotationShiftLock(shiftHeldRef.current);
                  }}
                />
              );
            })}
          {/* Capture-image resize handles (no tool = click-to-activate) */}
          {settings.tool === 'none' &&
            imageSelected &&
            selectedIds.length === 1 && (
            <Transformer
              ref={trRef}
              rotateEnabled={false}
              boundBoxFunc={(oldBox, newBox) => {
                if (newBox.width < 16 || newBox.height < 16) return oldBox;
                return newBox;
              }}
              enabledAnchors={[
                'top-left',
                'top-right',
                'bottom-left',
                'bottom-right',
                'middle-left',
                'middle-right',
                'top-center',
                'bottom-center',
              ]}
              onTransform={() => {
                const node = trRef.current?.nodes()?.[0];
                if (!node) return;
                const live = readCaptureLiveResize(node);
                syncLiveAnnoGroup(live);
                scheduleLiveCaptureResize(live);
              }}
            />
          )}
          </Group>
        </Layer>
        {eraseStroke && eraseStroke.points.length >= 2 && (
          <Layer listening={false}>
            <Group x={padL} y={padT}>
              {eraseStroke.points.length < 4 ? (
                <Circle
                  x={eraseStroke.points[0]}
                  y={eraseStroke.points[1]}
                  radius={eraseStroke.strokeWidth / 2}
                  fill="rgba(255, 80, 80, 0.45)"
                />
              ) : (
                <Line
                  points={eraseStroke.points}
                  stroke="rgba(255, 80, 80, 0.45)"
                  strokeWidth={eraseStroke.strokeWidth}
                  lineCap="round"
                  lineJoin="round"
                  tension={0.35}
                />
              )}
            </Group>
          </Layer>
        )}
        {settings.tool === 'eraser' && eraserCursor && (
          <Layer listening={false}>
            <Group x={padL} y={padT}>
              <Circle
                x={eraserCursor.x}
                y={eraserCursor.y}
                radius={Math.max(0.5, settings.strokeWidth / 2)}
                stroke="#000000"
                strokeWidth={1 / scale}
                listening={false}
              />
            </Group>
          </Layer>
        )}
        {settings.tool === 'select' &&
          selectMarquee &&
          (selectMarquee.shape === 'lasso'
            ? selectMarquee.points.length >= 4
            : selectMarquee.rect.width > 0 && selectMarquee.rect.height > 0) && (
            <Layer listening={false}>
              <Group x={padL} y={padT}>
                {selectMarquee.shape === 'rect' && (
                  <Rect
                    x={selectMarquee.rect.x}
                    y={selectMarquee.rect.y}
                    width={selectMarquee.rect.width}
                    height={selectMarquee.rect.height}
                    stroke="#3aa0ff"
                    strokeWidth={2 / scale}
                    dash={[8 / scale, 6 / scale]}
                    fill="rgba(58, 160, 255, 0.08)"
                  />
                )}
                {selectMarquee.shape === 'ellipse' && (
                  <Ellipse
                    x={selectMarquee.rect.x + selectMarquee.rect.width / 2}
                    y={selectMarquee.rect.y + selectMarquee.rect.height / 2}
                    radiusX={Math.max(0.5, selectMarquee.rect.width / 2)}
                    radiusY={Math.max(0.5, selectMarquee.rect.height / 2)}
                    stroke="#3aa0ff"
                    strokeWidth={2 / scale}
                    dash={[8 / scale, 6 / scale]}
                    fill="rgba(58, 160, 255, 0.08)"
                  />
                )}
                {selectMarquee.shape === 'lasso' && (
                  <Line
                    points={selectMarquee.points}
                    closed
                    stroke="#3aa0ff"
                    strokeWidth={2 / scale}
                    dash={[8 / scale, 6 / scale]}
                    fill="rgba(58, 160, 255, 0.08)"
                    lineCap="round"
                    lineJoin="round"
                  />
                )}
              </Group>
            </Layer>
          )}
        {/* Shade only while actively dragging a crop/cut — not merely when the tool is selected */}
        {settings.tool === 'crop' &&
          cropRect &&
          cropRect.width > 0 &&
          cropRect.height > 0 && (
          <Layer listening={false}>
            <Group x={padL} y={padT}>
              {(() => {
                const cMinX = cropBounds.minX;
                const cMinY = cropBounds.minY;
                const cW = Math.max(1, cropBounds.maxX - cropBounds.minX);
                const cH = Math.max(1, cropBounds.maxY - cropBounds.minY);
                return (
                  <>
                    <Rect
                      x={cMinX}
                      y={cMinY}
                      width={cW}
                      height={Math.max(0, cropRect.y - cMinY)}
                      fill="rgba(12, 18, 28, 0.55)"
                    />
                    <Rect
                      x={cMinX}
                      y={cropRect.y + cropRect.height}
                      width={cW}
                      height={Math.max(
                        0,
                        cMinY + cH - (cropRect.y + cropRect.height),
                      )}
                      fill="rgba(12, 18, 28, 0.55)"
                    />
                    <Rect
                      x={cMinX}
                      y={cropRect.y}
                      width={Math.max(0, cropRect.x - cMinX)}
                      height={cropRect.height}
                      fill="rgba(12, 18, 28, 0.55)"
                    />
                    <Rect
                      x={cropRect.x + cropRect.width}
                      y={cropRect.y}
                      width={Math.max(
                        0,
                        cMinX + cW - (cropRect.x + cropRect.width),
                      )}
                      height={cropRect.height}
                      fill="rgba(12, 18, 28, 0.55)"
                    />
                    <Rect
                      x={cropRect.x}
                      y={cropRect.y}
                      width={cropRect.width}
                      height={cropRect.height}
                      stroke="#3aa0ff"
                      strokeWidth={2 / scale}
                      dash={[8 / scale, 6 / scale]}
                    />
                  </>
                );
              })()}
            </Group>
          </Layer>
        )}
        {settings.tool === 'cut' &&
          cropRect &&
          cropRect.width > 0 &&
          cropRect.height > 0 && (
          <Layer listening={false}>
            <Group x={padL} y={padT}>
              {(() => {
                const strip = resolveCutFromRect(
                  cropRect,
                  image.width,
                  image.height,
                );
                const band = strip
                  ? cutStripBounds(strip, image.width, image.height)
                  : null;
                return (
                  <>
                    {band && (
                      <Rect
                        x={band.x}
                        y={band.y}
                        width={band.width}
                        height={band.height}
                        fill="rgba(229, 57, 53, 0.35)"
                      />
                    )}
                    <Rect
                      x={cropRect.x}
                      y={cropRect.y}
                      width={cropRect.width}
                      height={cropRect.height}
                      stroke="#ffb300"
                      strokeWidth={2 / scale}
                      dash={[8 / scale, 6 / scale]}
                    />
                  </>
                );
              })()}
            </Group>
          </Layer>
        )}
      </Stage>

      {ctxMenu && (
        <div
          className="anno-context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => bringAnnotationToFront(ctxMenu.id)}
          >
            Bring to front
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => sendAnnotationToBack(ctxMenu.id)}
          >
            Send to back
          </button>
          {ctxMenu.ids.filter((id) => !isCaptureImageId(id)).length >= 2 && (
            <button type="button" role="menuitem" onClick={groupSelected}>
              Group
            </button>
          )}
          {(ctxMenu.ids.some((id) => {
            const a = annotations.find((x) => x.id === id);
            return Boolean(a?.groupId);
          }) ||
            Boolean(annotations.find((a) => a.id === ctxMenu.id)?.groupId)) && (
            <button type="button" role="menuitem" onClick={ungroupSelected}>
              Ungroup
            </button>
          )}
        </div>
      )}

      {textEdit && editBox && (
        <div
          className={`note-editor-shell${
            editingAnno?.type === 'text' ? ' floating-text' : ''
          }`}
          style={{
            left: (editBox.x + padL) * scale,
            top: (editBox.y + padT) * scale,
            width:
              editingAnno?.type === 'dimension'
                ? Math.max(24, editBox.width * scale)
                : Math.max(48, editBox.width * scale),
            height:
              editingAnno?.type === 'dimension'
                ? Math.max(20, editBox.height * scale)
                : Math.max(28, editBox.height * scale),
            padding:
              editingAnno?.type === 'text'
                ? `${TEXT_PAD * scale}px`
                : `${noteTextInset(
                    editingAnno && 'strokeWidth' in editingAnno
                      ? editingAnno.strokeWidth
                      : settings.strokeWidth,
                  ) * scale}px`,
            overflow: 'visible',
          }}
        >
          <textarea
            ref={textareaRef}
            className="note-editor"
            value={textEdit.text}
            style={{
              fontSize: Math.max(10, editBox.fontSize * scale),
              fontWeight: editingAnno?.type === 'dimension' ? 600 : undefined,
              whiteSpace: editingAnno?.type === 'dimension' ? 'nowrap' : undefined,
              overflow: 'hidden',
              color:
                editingAnno && editingAnno.type !== 'image'
                  ? annoLetterColor(editingAnno)
                  : undefined,
              WebkitTextStroke:
                editingAnno &&
                editingAnno.type !== 'image' &&
                'textWeight' in editingAnno &&
                (editingAnno.textWeight ?? 0) > 0.05
                  ? `${(editingAnno.textWeight ?? 0) * scale}px ${annoLetterColor(editingAnno)}`
                  : undefined,
              textAlign: editingAnno?.type === 'text' ? 'left' : undefined,
            }}
            placeholder={
              editingAnno?.type === 'dimension'
                ? 'Type dimension…'
                : editingAnno?.type === 'text'
                  ? 'Type text…'
                  : 'Type note text…'
            }
            onChange={(e) => {
              const text = e.target.value;
              if (editingAnno?.type === 'dimension') {
                const box = dimLabelBox(editingAnno, text);
                setTextEdit((prev) =>
                  prev
                    ? {
                        ...prev,
                        text,
                        x: box.x,
                        y: box.y,
                        width: box.width,
                        height: box.height,
                      }
                    : prev,
                );
                return;
              }
              if (editingAnno?.type === 'text') {
                const box = measureFloatingText(text || 'Text', editingAnno.fontSize);
                setTextEdit((prev) =>
                  prev
                    ? { ...prev, text, width: box.width, height: box.height }
                    : prev,
                );
                updateById(editingAnno.id, {
                  width: box.width,
                  height: box.height,
                });
                return;
              }
              if (
                editingAnno?.type === 'note' ||
                editingAnno?.type === 'leader'
              ) {
                const box = measureNoteBox(
                  text || 'Note',
                  editingAnno.fontSize,
                  undefined,
                  'Note',
                  editingAnno.strokeWidth,
                );
                setTextEdit((prev) =>
                  prev
                    ? { ...prev, text, width: box.width, height: box.height }
                    : prev,
                );
                // Keep Konva frame in sync while typing
                updateById(editingAnno.id, {
                  width: box.width,
                  height: box.height,
                });
                return;
              }
              setTextEdit((prev) => (prev ? { ...prev, text } : prev));
            }}
            onBlur={commitTextEdit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                commitTextEdit();
                onRequestSelectTool?.();
              } else if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                editingAnno?.type === 'dimension'
              ) {
                // Dimension: Enter finishes. Note/leader: Enter inserts newline.
                e.preventDefault();
                commitTextEdit();
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
