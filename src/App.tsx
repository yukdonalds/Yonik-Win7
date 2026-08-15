import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type Konva from 'konva';
import { Toolbar } from './components/Toolbar';
import { ColorRail } from './components/ColorRail';
import { ToolBox, reorderListLocally } from './components/ToolBox';
import { AnnotationCanvas } from './components/AnnotationCanvas';
import { HelpAbout } from './components/HelpAbout';
import { EulaDialog } from './components/EulaDialog';
import { OptionsDialog } from './components/OptionsDialog';
import { ImageSizeLabel } from './components/ImageSizeLabel';
import { RecentHistory, type RecentYkItem } from './components/RecentHistory';
import { captureScrollingRegion, composeMultiCapture, loadImage } from './lib/stitch';
import { captureRegionGif, GIF_MAX_SECONDS } from './lib/gifCapture';
import { buildTeamsGifFromFileUrl, teamsGifPathFor } from './lib/teamsGif';
import { GifPlayer } from './components/GifPlayer';
import type { AppPreferences, CaptureMode, LicenseStatus, Sticker } from './vite-env';
import type { ToolboxPreset } from './lib/toolboxPreset';
import {
  extractToolboxStyle,
  renderToolboxPreview,
  toolboxPresetLabel,
  toolboxStyleToSettingsPatch,
  toolboxToolFromAnno,
} from './lib/toolboxPreset';
import { defaultCurveControls } from './lib/geometry';
import { applyCropToImage, shiftAnnotationsForCrop, type CropRect } from './lib/crop';
import {
  applyResizeToImage,
  CAPTURE_IMAGE_ID,
  isCaptureImageId,
  scaleAnnotations,
} from './lib/resize';
import {
  applyCutToImage,
  resolveCutFromRect,
  shiftAnnotationsForCut,
} from './lib/cut';
import {
  floodFillAt,
  isClearPaintColor,
  sampleColorAt,
} from './lib/floodFill';
import { buildFillBoundaryMask, findFillableShapeAt } from './lib/fillBoundaries';
import { eraseBrushStroke } from './lib/eraser';
import { expandCaptureToContent, trimCaptureToContent } from './lib/expandCapture';
import { computeContentLayout } from './lib/bounds';
import {
  annotationsUnionBox,
  cloneAnnotationsForPaste,
  idsInSameGroup,
} from './lib/annoMove';
import {
  imageElementToDataUrl,
  mergePasteIntoParent,
  sessionFromImageAnno,
  type PasteEditSession,
} from './lib/pasteEdit';
import {
  buildYkDocument,
  parseYkDocument,
  serializeYkDocument,
  type YkDocument,
} from './lib/yk';
import type { Annotation, ArrowAnno, EditorSettings, ImageAnno } from './types';
import { isClosedLineAnno } from './types';
import {
  clampViewZoom,
  stepViewZoom,
} from './lib/viewZoom';
import {
  clearImageRegion,
  extractImageRegion,
  marqueeBounds,
  marqueeIsValid,
  primeSnippetBitmap,
  type ImageSnippet,
  type MarqueeSelection,
} from './lib/marquee';
import { withExportCanvasBackground } from './lib/canvasBackground';
import { v4 as uuid } from 'uuid';
import { colorWithTranslucency, roundStrokeWidth, roundTextWeight, annoLetterColor } from './types';
import { fitNoteBoxToSize, measureFloatingText } from './lib/noteBox';

const defaultSettings: EditorSettings = {
  tool: 'select',
  color: '#e53935',
  textColor: '#111111',
  fill: '#ffffff',
  strokeTranslucent: false,
  fillTranslucent: false,
  strokeWidth: 5,
  fontSize: 16,
  textWeight: 0,
  arrowEnds: 'end',
  lineStyle: 'solid',
  lineEnd: 'round',
  rectCorner: 'sharp',
  rectCornerRadius: 16,
  polyline: false,
  fillMode: 'pour',
  paintColor: '#ffffff',
  fillTolerance: 28,
  strokeSample: false,
  selectShape: 'rect',
};

const MAX_UNDO = 40;
const AUTOSAVE_MS = 450;

const DEFAULT_PREFS: AppPreferences = {
  canvasBackground: 'clear',
  captureHotkey: 'PrintScreen',
};

function hotkeyStatusHint(hotkey: string) {
  const label = hotkey === 'PrintScreen' ? 'Print Screen' : hotkey;
  return `Ready — Press ${label} to capture · autosaves to YOINK Images`;
}

type AnnoClipboard = {
  items: Annotation[];
  originX: number;
  originY: number;
  pasteX: number;
  pasteY: number;
};

type YoinkClipboard =
  | { kind: 'image'; snippet: ImageSnippet }
  | { kind: 'annotations'; anno: AnnoClipboard };

type HistoryEntry = {
  annotations: Annotation[];
  imageSrc: string;
  /** Full-fidelity bitmap for later resize (may differ from display after shrink). */
  resizeSourceSrc: string;
};

function fileNameOf(filePath: string) {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || filePath;
}

/** Transparent blank canvas for File → New (checker / solid bg shows underneath). */
function createBlankCanvasDataUrl(width = 1280, height = 720): string {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas.toDataURL('image/png');
}

export default function App() {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectedId = selectedIds.length ? selectedIds[selectedIds.length - 1]! : null;
  const [settings, setSettings] = useState<EditorSettings>(defaultSettings);
  const [viewZoom, setViewZoom] = useState(1);
  /** Incremented only for a brand-new capture → one-shot fit-to-workspace */
  const [fitToViewToken, setFitToViewToken] = useState(0);
  /** When set, the pasted image is the working canvas; parent doc is stashed */
  const [pasteEdit, setPasteEdit] = useState<PasteEditSession | null>(null);
  const pasteEditRef = useRef<PasteEditSession | null>(null);
  pasteEditRef.current = pasteEdit;
  const [marqueeRect, setMarqueeRect] = useState<MarqueeSelection | null>(null);
  const [stickers, setStickers] = useState<Sticker[]>([]);
  const [toolboxPresets, setToolboxPresets] = useState<ToolboxPreset[]>([]);
  const editorClipboard = useRef<YoinkClipboard | null>(null);
  /** Invalidates in-flight paste so Esc / deactivate can't be overwritten. */
  const pasteGenRef = useRef(0);
  /** Last click in image space — paste lands here if set; else beside original */
  const lastImagePointRef = useRef<{ x: number; y: number } | null>(null);
  const [prefs, setPrefs] = useState<AppPreferences>(DEFAULT_PREFS);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [status, setStatus] = useState(hotkeyStatusHint(DEFAULT_PREFS.captureHotkey));
  const [busy, setBusy] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  /** Draft prefs while Options is closed for a 1px canvas-bg sample click. */
  const [optionsDraft, setOptionsDraft] = useState<AppPreferences | null>(null);
  const [optionsColorPick, setOptionsColorPick] = useState(false);
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const licenseRef = useRef<LicenseStatus | null>(null);
  licenseRef.current = license;
  /** null = still checking; false = must accept; true = ok */
  const [eulaAccepted, setEulaAccepted] = useState<boolean | null>(() =>
    window.ancaGrab ? null : true,
  );
  const [canUndo, setCanUndo] = useState(false);
  const [docPath, setDocPath] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentYkItem[]>([]);
  /** History-bar selection (click) — Ctrl+C copies this capture */
  const [historyHighlightPath, setHistoryHighlightPath] = useState<string | null>(
    null,
  );
  const stageRef = useRef<Konva.Stage | null>(null);
  const historyRef = useRef<HistoryEntry[]>([]);
  const annotationsRef = useRef(annotations);
  const imageRef = useRef(image);
  const docPathRef = useRef<string | null>(null);
  const ykMetaRef = useRef<Pick<YkDocument, 'createdAt'> | null>(null);
  const skipAutosaveRef = useRef(false);
  const autosaveTimerRef = useRef<number | null>(null);
  const recentRefreshTimerRef = useRef<number | null>(null);
  /** Last pour — Bleed / paint colour re-run from this pre-pour base until cleared. */
  const liveFillRef = useRef<{
    base: HTMLImageElement;
    x: number;
    y: number;
  } | null>(null);
  const liveFillRaf = useRef<number | null>(null);
  const lastImageSizeKeyRef = useRef<string | null>(null);
  /**
   * Full-fidelity bitmap for resize. Pure size changes resample from this so
   * shrinking then enlarging does not permanently destroy resolution.
   * Updated whenever the capture changes for any reason other than resize.
   */
  const resizeSourceRef = useRef<HTMLImageElement | null>(null);
  const skipResizeSourceSyncRef = useRef(false);
  annotationsRef.current = annotations;
  imageRef.current = image;
  docPathRef.current = docPath;

  useEffect(() => {
    if (!image) {
      resizeSourceRef.current = null;
      skipResizeSourceSyncRef.current = false;
      return;
    }
    if (skipResizeSourceSyncRef.current) {
      skipResizeSourceSyncRef.current = false;
      return;
    }
    resizeSourceRef.current = image;
  }, [image]);

  useEffect(() => {
    if (!image) {
      lastImageSizeKeyRef.current = null;
      setMarqueeRect(null);
      return;
    }
    // Clear marquee when bitmap size changes — do not reset zoom (fit is one-shot on capture)
    const key = `${image.width}x${image.height}`;
    if (lastImageSizeKeyRef.current === key) return;
    lastImageSizeKeyRef.current = key;
    setMarqueeRect(null);
  }, [image]);

  // Drop legacy paint-bucket overlay layers (fills now bake into the capture)
  useEffect(() => {
    setAnnotations((prev) => {
      const next = prev.filter((a) => !(a.type === 'image' && a.fillOverlay));
      return next.length === prev.length ? prev : next;
    });
  }, []);

  const zoomIn = useCallback(() => {
    setViewZoom((z) => stepViewZoom(z, 1));
  }, []);
  const zoomOut = useCallback(() => {
    setViewZoom((z) => stepViewZoom(z, -1));
  }, []);
  const zoomReset = useCallback(() => {
    setViewZoom(1);
  }, []);
  const setViewZoomClamped = useCallback((z: number) => {
    setViewZoom(clampViewZoom(z));
  }, []);

  const selected = annotations.find((a) => a.id === selectedId) ?? null;
  const canCurve = selected?.type === 'arrow';
  const isCurved = selected?.type === 'arrow' ? selected.curved : false;

  // When a shape is highlighted, mirror its stroke / text size into the toolbar sliders
  useEffect(() => {
    if (!selected || selected.type === 'image') return;
    setSettings((s) => {
      let strokeWidth = roundStrokeWidth(selected.strokeWidth);
      let fontSize = s.fontSize;
      let textWeight = s.textWeight;
      let color = s.color;
      let textColor = s.textColor;
      let fill = s.fill;
      if (
        selected.type === 'note' ||
        selected.type === 'leader' ||
        selected.type === 'dimension' ||
        selected.type === 'text'
      ) {
        fontSize = selected.fontSize;
        textWeight = roundTextWeight(selected.textWeight ?? 0);
        textColor = annoLetterColor(selected);
        if (selected.type !== 'text') {
          color = selected.color;
        }
        if (
          selected.type === 'note' ||
          selected.type === 'leader' ||
          selected.type === 'dimension'
        ) {
          fill =
            selected.type === 'dimension'
              ? selected.fill ?? '#ffffff'
              : selected.fill;
        }
      } else {
        color = selected.color;
        if (selected.type === 'rect' || selected.type === 'ellipse') {
          fill = selected.fill;
        } else if (selected.type === 'line' && isClosedLineAnno(selected)) {
          fill = selected.fill ?? s.fill;
        }
      }
      const arrowEnds = selected.type === 'arrow' ? selected.ends : s.arrowEnds;
      const lineStyle =
        selected.type === 'line' ? selected.lineStyle ?? 'solid' : s.lineStyle;
      const lineEnd =
        selected.type === 'line' ? selected.lineEnd ?? 'round' : s.lineEnd;
      const rectCorner =
        selected.type === 'rect' ? selected.corner ?? 'sharp' : s.rectCorner;
      const rectCornerRadius =
        selected.type === 'rect'
          ? selected.cornerRadius ?? s.rectCornerRadius
          : s.rectCornerRadius;
      if (
        strokeWidth === s.strokeWidth &&
        fontSize === s.fontSize &&
        textWeight === s.textWeight &&
        color === s.color &&
        textColor === s.textColor &&
        fill === s.fill &&
        arrowEnds === s.arrowEnds &&
        lineStyle === s.lineStyle &&
        lineEnd === s.lineEnd &&
        rectCorner === s.rectCorner &&
        rectCornerRadius === s.rectCornerRadius
      ) {
        return s;
      }
      return {
        ...s,
        strokeWidth,
        fontSize,
        textWeight,
        color,
        textColor,
        fill,
        arrowEnds,
        lineStyle,
        lineEnd,
        rectCorner,
        rectCornerRadius,
      };
    });
  }, [selected]);

  const clearHistory = useCallback(() => {
    historyRef.current = [];
    setCanUndo(false);
    liveFillRef.current = null;
    if (liveFillRaf.current != null) {
      window.cancelAnimationFrame(liveFillRaf.current);
      liveFillRaf.current = null;
    }
  }, []);

  const clearLiveFill = useCallback(() => {
    liveFillRef.current = null;
    if (liveFillRaf.current != null) {
      window.cancelAnimationFrame(liveFillRaf.current);
      liveFillRaf.current = null;
    }
  }, []);

  const checkpoint = useCallback(() => {
    const img = imageRef.current;
    if (!img) return;
    historyRef.current.push({
      annotations: structuredClone(annotationsRef.current),
      imageSrc: img.src,
      resizeSourceSrc: resizeSourceRef.current?.src ?? img.src,
    });
    while (historyRef.current.length > MAX_UNDO) historyRef.current.shift();
    setCanUndo(true);
  }, []);

  const undo = useCallback(async () => {
    const prev = historyRef.current.pop();
    setCanUndo(historyRef.current.length > 0);
    if (!prev) return;
    clearLiveFill();
    setAnnotations(prev.annotations);
    setSelectedIds([]);
    const masterSrc = prev.resizeSourceSrc || prev.imageSrc;
    if (imageRef.current?.src !== prev.imageSrc) {
      const img = await loadImage(prev.imageSrc);
      if (masterSrc !== prev.imageSrc) {
        resizeSourceRef.current = await loadImage(masterSrc);
        skipResizeSourceSyncRef.current = true;
      }
      setImage(img);
    } else if (resizeSourceRef.current?.src !== masterSrc) {
      resizeSourceRef.current = await loadImage(masterSrc);
    }
    setStatus('Undid last change');
  }, [clearLiveFill]);

  const enterPasteEdit = useCallback(
    async (annoId: string) => {
      if (pasteEditRef.current) {
        setStatus('Already editing a paste — Exit paste first');
        return;
      }
      const img = imageRef.current;
      if (!img) return;
      const anno = annotationsRef.current.find(
        (a): a is ImageAnno => a.type === 'image' && a.id === annoId,
      );
      if (!anno) return;
      try {
        setBusy(true);
        clearLiveFill();
        const session = sessionFromImageAnno(
          anno,
          img,
          annotationsRef.current,
          historyRef.current,
        );
        const pasteImg = await loadImage(anno.src);
        primeSnippetBitmap(anno.src, pasteImg);
        pasteEditRef.current = session;
        setPasteEdit(session);
        clearHistory();
        setImage(pasteImg);
        setAnnotations(structuredClone(anno.innerAnnotations ?? []));
        setSelectedIds([]);
        setMarqueeRect(null);
        setFitToViewToken((n) => n + 1);
        setStatus(
          'Editing paste — draw / erase / annotate here · Exit paste keeps marks editable',
        );
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Could not open paste for editing');
      } finally {
        setBusy(false);
      }
    },
    [clearHistory, clearLiveFill],
  );

  /** Return to the parent document; keep paste marks as editable inner annotations. */
  const exitPasteEdit = useCallback(
    async (opts?: { selectPaste?: boolean }) => {
    const session = pasteEditRef.current;
    const workImage = imageRef.current;
    if (!session || !workImage) return;
    const selectPaste = opts?.selectPaste !== false;
    try {
      setBusy(true);
      clearLiveFill();
      setSelectedIds([]);
      setMarqueeRect(null);

      // Drop transparent margins left by expand-while-editing
      const tight = await trimCaptureToContent(
        workImage,
        annotationsRef.current,
      );
      const pixelUrl = imageElementToDataUrl(tight.image);
      const pixelImg = await loadImage(pixelUrl);
      primeSnippetBitmap(pixelUrl, pixelImg);
      const merged = mergePasteIntoParent(
        session,
        pixelUrl,
        tight.annotations,
        { width: tight.image.width, height: tight.image.height },
      );

      historyRef.current = session.parentHistory.map((h) => ({
        imageSrc: h.imageSrc,
        annotations: structuredClone(h.annotations),
        resizeSourceSrc: h.resizeSourceSrc ?? h.imageSrc,
      }));
      // One undo step restores the document before this paste-edit session
      historyRef.current.push({
        imageSrc: session.parentImageDataUrl,
        annotations: structuredClone(session.parentAnnotations),
        resizeSourceSrc: session.parentImageDataUrl,
      });
      while (historyRef.current.length > MAX_UNDO) historyRef.current.shift();
      setCanUndo(true);

      const parentImg = await loadImage(session.parentImageDataUrl);
      pasteEditRef.current = null;
      setPasteEdit(null);
      setImage(parentImg);
      setAnnotations(merged);
      setFitToViewToken((n) => n + 1);
      if (selectPaste) {
        setSelectedIds([session.annoId]);
        setSettings((s) => (s.tool === 'select' ? { ...s, tool: 'none' } : s));
        setStatus(
          tight.trimmed
            ? `Back to document — paste trimmed to ${tight.image.width}×${tight.image.height}`
            : 'Back to document — paste selected · double-click again to keep editing',
        );
      } else {
        setSelectedIds([]);
        setSettings((s) => ({ ...s, tool: 'none', strokeSample: false }));
        setStatus('Back to document — click capture or paste to activate');
      }
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Could not exit paste edit');
    } finally {
      setBusy(false);
    }
  },
  [clearLiveFill],
  );

  const discardPasteEdit = useCallback(() => {
    pasteEditRef.current = null;
    setPasteEdit(null);
  }, []);

  const reapplyLiveFill = useCallback(
    async (paintColor: string, fillTolerance: number) => {
      const live = liveFillRef.current;
      if (!live) return;
      try {
        const boundary = buildFillBoundaryMask(
          live.base.width,
          live.base.height,
          annotationsRef.current,
        );
        const result = await floodFillAt(
          live.base,
          live.x,
          live.y,
          paintColor,
          fillTolerance,
          boundary,
        );
        if (liveFillRef.current !== live) return;
        if (result.filled === 0) {
          setStatus('Bleed too tight — raise Bleed to spread further');
          return;
        }
        // Always bake into the capture — glass underlay shows through clear pixels
        setImage(result.image);
        const clear = isClearPaintColor(paintColor);
        setStatus(
          clear
            ? `Cleared · Bleed ${fillTolerance} · ${result.filled.toLocaleString()} px · underlay shows through`
            : `Filled · Bleed ${fillTolerance} · ${result.filled.toLocaleString()} px`,
        );
      } catch (err) {
        console.error(err);
      }
    },
    [],
  );

  const scheduleLiveFillReapply = useCallback(
    (paintColor: string, fillTolerance: number) => {
      if (!liveFillRef.current) return;
      if (liveFillRaf.current != null) {
        window.cancelAnimationFrame(liveFillRaf.current);
      }
      liveFillRaf.current = window.requestAnimationFrame(() => {
        liveFillRaf.current = null;
        void reapplyLiveFill(paintColor, fillTolerance);
      });
    },
    [reapplyLiveFill],
  );

  const refreshRecent = useCallback(async () => {
    if (!window.ancaGrab?.listRecentYk) return;
    try {
      const items = await window.ancaGrab.listRecentYk(40);
      setRecent(items);
    } catch (err) {
      console.warn('Could not refresh recent history', err);
    }
  }, []);

  const scheduleRefreshRecent = useCallback(() => {
    if (recentRefreshTimerRef.current != null) {
      window.clearTimeout(recentRefreshTimerRef.current);
    }
    recentRefreshTimerRef.current = window.setTimeout(() => {
      recentRefreshTimerRef.current = null;
      void refreshRecent();
    }, 350);
  }, [refreshRecent]);

  const persistYk = useCallback(async (filePath: string, img: HTMLImageElement, annos: Annotation[]) => {
    if (!window.ancaGrab) return;
    // Never rewrite a GIF path as a .yk still-frame document.
    if (/\.gif$/i.test(filePath)) return;
    const previous = ykMetaRef.current
      ? ({
          version: 1 as const,
          type: 'yoink' as const,
          createdAt: ykMetaRef.current.createdAt,
          updatedAt: ykMetaRef.current.createdAt,
          image: img.src,
          annotations: annos,
        } satisfies YkDocument)
      : null;
    const doc = buildYkDocument(img.src, annos, previous);
    // Bake annotations into preview PNG so Explorer + recent strip show them
    let preview = img.src;
    const stage = stageRef.current;
    if (stage && annos.length > 0) {
      try {
        preview = withExportCanvasBackground(
          stage,
          prefsRef.current.canvasBackground,
          () =>
            stage.toDataURL({
              pixelRatio: 1 / stage.scaleX(),
              mimeType: 'image/png',
            }),
        );
      } catch {
        preview = img.src;
      }
    }
    const toSave: YkDocument = { ...doc, preview };
    ykMetaRef.current = { createdAt: doc.createdAt };
    const result = await window.ancaGrab.autosaveYk(filePath, serializeYkDocument(toSave));
    if (!result.ok) {
      setStatus(result.error || 'Autosave failed');
      return;
    }
    setStatus(`Autosaved ${fileNameOf(filePath)}`);
    scheduleRefreshRecent();
  }, [scheduleRefreshRecent]);

  const scheduleAutosave = useCallback(() => {
    if (!window.ancaGrab || skipAutosaveRef.current) return;
    if (!docPathRef.current || !imageRef.current) return;
    if (/\.gif$/i.test(docPathRef.current)) return;
    if (autosaveTimerRef.current != null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      const path = docPathRef.current;
      const img = imageRef.current;
      if (!path || !img || skipAutosaveRef.current) return;
      if (/\.gif$/i.test(path)) return;
      void persistYk(path, img, annotationsRef.current);
    }, AUTOSAVE_MS);
  }, [persistYk]);

  /** Load a still preview for a GIF without creating a sibling .yk document. */
  const showGifStill = useCallback(
    async (previewDataUrl: string, gifPath: string) => {
      const img = await loadImage(previewDataUrl);
      skipAutosaveRef.current = true;
      setImage(img);
      setAnnotations([]);
      setSelectedIds([]);
      clearHistory();
      ykMetaRef.current = null;
      setDocPath(gifPath);
      docPathRef.current = gifPath;
    },
    [clearHistory],
  );

  const beginNewDocument = useCallback(
    async (dataUrl: string, opts?: { statusVerb?: string }) => {
      const img = await loadImage(dataUrl);
      skipAutosaveRef.current = true;
      lastImageSizeKeyRef.current = null;
      discardPasteEdit();
      setImage(img);
      setAnnotations([]);
      setSelectedIds([]);
      clearHistory();
      ykMetaRef.current = null;
      // Fit this new capture to the workspace once (not on later zooms / opens)
      setFitToViewToken((n) => n + 1);

      const verb = opts?.statusVerb ?? 'Captured';
      let filePath: string | null = null;
      if (window.ancaGrab) {
        filePath = await window.ancaGrab.createYkPath();
        setDocPath(filePath);
        docPathRef.current = filePath;
        await persistYk(filePath, img, []);
        setStatus(`${verb} · autosaving ${fileNameOf(filePath)}`);
      } else {
        setDocPath(null);
        docPathRef.current = null;
        setStatus(`${verb} · blank canvas`);
      }
      skipAutosaveRef.current = false;
      return filePath;
    },
    [clearHistory, discardPasteEdit, persistYk],
  );

  const loadYkFromPayload = useCallback(
    async (filePath: string, jsonText: string) => {
      const doc = parseYkDocument(jsonText);
      const img = await loadImage(doc.image);
      skipAutosaveRef.current = true;
      discardPasteEdit();
      ykMetaRef.current = { createdAt: doc.createdAt };
      setImage(img);
      setAnnotations(doc.annotations);
      setSelectedIds([]);
      setHelpOpen(false);
      clearHistory();
      setDocPath(filePath);
      docPathRef.current = filePath;
      setStatus(`Opened ${fileNameOf(filePath)} · annotations editable`);
      skipAutosaveRef.current = false;
      scheduleRefreshRecent();
    },
    [clearHistory, discardPasteEdit, scheduleRefreshRecent],
  );

  const isElectron = typeof window !== 'undefined' && !!window.ancaGrab;
  const [gifRecording, setGifRecording] = useState(false);
  const [gifPlaying, setGifPlaying] = useState(false);
  const [lastGif, setLastGif] = useState<{
    dataUrl: string;
    title: string;
    filePath: string;
  } | null>(null);
  const gifStopRef = useRef(false);

  const newBlankDocument = useCallback(async () => {
    setGifPlaying(false);
    setLastGif(null);
    setHelpOpen(false);
    setOptionsOpen(false);
    try {
      setBusy(true);
      await beginNewDocument(createBlankCanvasDataUrl(), {
        statusVerb: 'New blank canvas',
      });
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Could not create blank canvas');
    } finally {
      setBusy(false);
    }
  }, [beginNewDocument]);

  const openYkPath = useCallback(
    async (filePath: string) => {
      if (!window.ancaGrab) return;
      try {
        setBusy(true);
        const result = await window.ancaGrab.readYk(filePath);
        if (!result.ok || !result.jsonText) {
          setStatus(result.error || 'Could not open file');
          return;
        }
        setGifPlaying(false);
        setLastGif(null);
        await loadYkFromPayload(result.filePath || filePath, result.jsonText);
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Open failed');
      } finally {
        setBusy(false);
      }
    },
    [loadYkFromPayload],
  );

  const openGifPath = useCallback(
    async (filePath: string) => {
      if (!window.ancaGrab?.readGif) return;
      try {
        setBusy(true);
        setHelpOpen(false);
        const result = await window.ancaGrab.readGif(filePath);
        const playSrc = result.fileUrl || result.dataUrl;
        if (!result.ok || !playSrc) {
          setStatus(result.error || 'Could not open GIF');
          return;
        }
        const path = result.filePath || filePath;
        // Start playback immediately — don't wait on still-frame decode.
        setLastGif({
          dataUrl: playSrc,
          title: fileNameOf(path),
          filePath: path,
        });
        setGifPlaying(true);
        setDocPath(path);
        docPathRef.current = path;
        skipAutosaveRef.current = true;
        setStatus(`Playing ${fileNameOf(path)}`);
        if (result.previewDataUrl) {
          void showGifStill(result.previewDataUrl, path);
        }
        scheduleRefreshRecent();
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Open GIF failed');
      } finally {
        setBusy(false);
      }
    },
    [scheduleRefreshRecent, showGifStill],
  );

  const openRecentPath = useCallback(
    (filePath: string) => {
      if (/\.gif$/i.test(filePath)) {
        void openGifPath(filePath);
        return;
      }
      void openYkPath(filePath);
    },
    [openGifPath, openYkPath],
  );

  const refreshLicense = useCallback(async () => {
    if (!window.ancaGrab?.getLicenseStatus) return null;
    try {
      const status = await window.ancaGrab.getLicenseStatus();
      setLicense((prev) => {
        if (
          prev &&
          prev.installCode === status.installCode &&
          prev.state === status.state &&
          prev.allowed === status.allowed &&
          prev.trialDaysLeft === status.trialDaysLeft &&
          prev.licensedUntil === status.licensedUntil
        ) {
          return prev;
        }
        return status;
      });
      return status;
    } catch (err) {
      console.warn('Could not read license status', err);
      return null;
    }
  }, []);

  const refreshEula = useCallback(async () => {
    if (!window.ancaGrab?.getEulaStatus) {
      setEulaAccepted(true);
      return true;
    }
    try {
      const { accepted } = await window.ancaGrab.getEulaStatus();
      setEulaAccepted(accepted);
      return accepted;
    } catch (err) {
      console.warn('Could not read EULA status', err);
      setEulaAccepted(false);
      return false;
    }
  }, []);

  const onAcceptEula = useCallback(async () => {
    if (!window.ancaGrab?.acceptEula) {
      setEulaAccepted(true);
      return;
    }
    const result = await window.ancaGrab.acceptEula();
    if (!result.ok) {
      setStatus(result.error || 'Could not save licence acceptance');
      return;
    }
    setEulaAccepted(true);
    setStatus('Licence Agreement accepted — ready to capture');
  }, []);

  const applyPreferences = useCallback((next: AppPreferences) => {
    setPrefs(next);
    setStatus((prev) =>
      prev.startsWith('Ready —') ? hotkeyStatusHint(next.captureHotkey) : prev,
    );
  }, []);

  const savePreferences = useCallback(
    async (next: AppPreferences) => {
      if (!window.ancaGrab?.setPreferences) {
        applyPreferences(next);
        return;
      }
      const result = await window.ancaGrab.setPreferences(next);
      if (!result.ok || !result.preferences) {
        throw new Error(result.error || 'Could not save options');
      }
      applyPreferences(result.preferences);
      if (result.hotkeyOk === false && result.error) {
        throw new Error(result.error);
      }
    },
    [applyPreferences],
  );

  const beginOptionsColorPick = useCallback((draft: AppPreferences) => {
    if (!imageRef.current) {
      setStatus('Open a capture first, then sample one pixel');
      return;
    }
    setOptionsDraft(draft);
    setOptionsOpen(false);
    setOptionsColorPick(true);
    setStatus('Click one pixel on the capture to sample · Esc to cancel');
  }, []);

  const finishOptionsColorPick = useCallback((css: string | null) => {
    setOptionsColorPick(false);
    setOptionsDraft((draft) => {
      const base = draft ?? prefsRef.current;
      const next = css
        ? { ...base, canvasBackground: css }
        : base;
      // Re-open Options on next tick so state settles
      window.setTimeout(() => {
        setOptionsDraft(next);
        setOptionsOpen(true);
      }, 0);
      return next;
    });
    setStatus(
      css
        ? `Sampled ${css} — single pixel (Save in Options to apply)`
        : 'Sample cancelled',
    );
  }, []);

  useEffect(() => {
    if (!optionsColorPick) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      finishOptionsColorPick(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [optionsColorPick, finishOptionsColorPick]);

  const startCapture = useCallback(async (mode: CaptureMode) => {
    if (!window.ancaGrab) {
      setStatus(
        'Capture only works in the Electron window — run npm run dev (not Cursor Browser)',
      );
      return;
    }
    if (pasteEditRef.current) {
      setStatus('Exit paste edit before capturing');
      return;
    }
    if (eulaAccepted === false) {
      setStatus('Accept the Licence Agreement to continue');
      return;
    }
    // Use cached status — main process also gates capture. Avoid IPC here (was laggy).
    if (licenseRef.current && !licenseRef.current.allowed) {
      setHelpOpen(true);
      setStatus('Trial ended — enter a security key in About to unlock');
      return;
    }
    const labels: Record<CaptureMode, string> = {
      region: 'Select region…',
      scroll: 'Select scroll region…',
      gif: 'Select GIF region…',
    };
    setStatus(labels[mode] ?? 'Select region…');
    await window.ancaGrab.startRegionCapture(mode);
  }, []);

  const stopGifRecording = useCallback(() => {
    gifStopRef.current = true;
    void window.ancaGrab?.stopGifCapture();
  }, []);

  useEffect(() => {
    if (!window.ancaGrab) return;

    const offGifStop = window.ancaGrab.onGifStop(() => {
      gifStopRef.current = true;
    });

    const offRegion = window.ancaGrab.onRegionSelected(async (payload) => {
      try {
        setBusy(true);
        setHelpOpen(false);
        if (payload.mode === 'gif') {
          gifStopRef.current = false;
          setGifRecording(true);
          setStatus(`Recording GIF (max ${GIF_MAX_SECONDS}s) — Esc or Stop…`);
          const result = await captureRegionGif(payload.rect, {
            shouldStop: () => gifStopRef.current,
            onProgress: (info) => {
              setStatus(
                `Recording GIF ${info.elapsedSec.toFixed(1)}s / ${info.maxSeconds}s (${info.frameCount} frames)`,
              );
              void window.ancaGrab.gifProgress(info);
            },
            onEncoding: () => {
              setStatus('Encoding GIF…');
              void window.ancaGrab.gifProgress({
                phase: 'encoding',
                frameCount: 0,
                elapsedSec: GIF_MAX_SECONDS,
                maxSeconds: GIF_MAX_SECONDS,
              });
            },
          });
          const filePath = await window.ancaGrab.createGifPath();
          const saved = await window.ancaGrab.saveGif(
            filePath,
            result.gifBytes,
            result.previewDataUrl,
          );
          if (saved.ok && result.teamsGifBytes?.byteLength) {
            await window.ancaGrab.saveGif(teamsGifPathFor(filePath), result.teamsGifBytes);
          }
          await window.ancaGrab.gifRecordingFinished();
          setGifRecording(false);
          if (saved.ok) {
            const playSrc = saved.fileUrl || result.dataUrl;
            setLastGif({
              dataUrl: playSrc,
              title: fileNameOf(filePath),
              filePath,
            });
            // Preview only — do not create a sibling .yk (it steals Recent clicks).
            await showGifStill(result.previewDataUrl, filePath);
            setGifPlaying(true);
            setStatus(
              `GIF saved — Copy for Teams to paste into chat (${result.frameCount} frames, ${result.durationSec.toFixed(1)}s)`,
            );
          } else {
            setLastGif(null);
            setGifPlaying(false);
            await beginNewDocument(result.previewDataUrl);
            setStatus(`GIF encoded but save failed: ${saved.error || 'unknown error'}`);
          }
          await window.ancaGrab.showMain();
          void refreshRecent();
        } else if (payload.mode === 'scroll') {
          setStatus('Scrolling capture in progress…');
          setLastGif(null);
          setGifPlaying(false);
          const result = await captureScrollingRegion(payload.rect, {
            onProgress: (f, max) => setStatus(`Scrolling capture frame ${f}/${max}…`),
          });
          await beginNewDocument(result.dataUrl);
          setStatus(
            result.frameCount <= 2
              ? `Scroll capture got ${result.frameCount} frame(s) — select a wheel-scrollable area`
              : `Scroll capture done — ${result.frameCount} frames, ${result.width}×${result.height}`,
          );
          await window.ancaGrab.showMain();
        } else if (payload.multi && payload.parts && payload.width && payload.height) {
          setLastGif(null);
          setGifPlaying(false);
          const dataUrl = await composeMultiCapture({
            width: payload.width,
            height: payload.height,
            parts: payload.parts,
          });
          await beginNewDocument(dataUrl);
          setStatus(`Captured ${payload.width}×${payload.height} (multi-monitor)`);
        } else if (payload.dataUrl) {
          // Fast path: already cropped from the freeze-frame
          setLastGif(null);
          setGifPlaying(false);
          await beginNewDocument(payload.dataUrl);
        } else {
          setStatus('Capturing…');
          setLastGif(null);
          setGifPlaying(false);
          await window.ancaGrab.hideForCapture();
          const shot = await window.ancaGrab.captureRegion(payload.rect);
          await beginNewDocument(shot.dataUrl);
          await window.ancaGrab.showMain();
        }
      } catch (err) {
        console.error(err);
        setGifRecording(false);
        gifStopRef.current = false;
        void window.ancaGrab.gifRecordingFinished();
        setStatus(err instanceof Error ? err.message : 'Capture failed');
        await window.ancaGrab.showMain();
      } finally {
        setBusy(false);
        setGifRecording(false);
      }
    });

    const offHotkey = window.ancaGrab.onHotkeyCapture((mode) => {
      setHelpOpen(false);
      void startCapture(mode);
    });

    const offOpenYk = window.ancaGrab.onOpenYk((filePath) => {
      void openYkPath(filePath);
    });

    void window.ancaGrab.getPendingOpenYk().then((filePath) => {
      if (filePath) void openYkPath(filePath);
    });

    void refreshRecent();

    const offLicense = window.ancaGrab.onLicenseRequired?.((status) => {
      setLicense(status);
      setHelpOpen(true);
      setStatus('Trial ended — enter a security key in About to unlock');
    });

    const offEula = window.ancaGrab.onEulaRequired?.(() => {
      setEulaAccepted(false);
      setStatus('Accept the Licence Agreement to continue');
    });

    const offAbout = window.ancaGrab.onOpenAbout?.(() => {
      setHelpOpen(true);
      setOptionsOpen(false);
      setGifPlaying(false);
    });

    const offOptions = window.ancaGrab.onOpenOptions?.(() => {
      setOptionsOpen(true);
      setHelpOpen(false);
      setGifPlaying(false);
    });

    const offFileNew = window.ancaGrab.onFileNew?.(() => {
      void newBlankDocument();
    });

    return () => {
      offRegion();
      offHotkey();
      offOpenYk();
      offGifStop();
      offLicense?.();
      offEula?.();
      offAbout?.();
      offOptions?.();
      offFileNew?.();
    };
  }, [
    beginNewDocument,
    newBlankDocument,
    openYkPath,
    refreshRecent,
    showGifStill,
    startCapture,
  ]);

  // License status once on mount (and when Help opens) — not inside the capture IPC effect.
  useEffect(() => {
    void refreshLicense();
  }, [refreshLicense]);

  useEffect(() => {
    void refreshEula();
  }, [refreshEula]);

  useEffect(() => {
    if (!window.ancaGrab?.listStickers) return;
    void window.ancaGrab.listStickers().then(setStickers).catch(() => {
      /* ignore */
    });
  }, []);

  useEffect(() => {
    if (!window.ancaGrab?.listToolboxPresets) return;
    void window.ancaGrab
      .listToolboxPresets()
      .then((presets) =>
        setToolboxPresets(
          presets.map((p) => ({
            ...p,
            preview: renderToolboxPreview(p.style) || p.preview,
          })),
        ),
      )
      .catch(() => {
        /* ignore */
      });
  }, []);

  useEffect(() => {
    if (!window.ancaGrab?.getPreferences) return;
    void window.ancaGrab.getPreferences().then((loaded) => {
      applyPreferences(loaded);
    });
  }, [applyPreferences]);

  useEffect(() => {
    if (helpOpen) void refreshLicense();
  }, [helpOpen, refreshLicense]);

  const interactingRef = useRef(false);

  // Debounced autosave whenever the editable document changes
  useEffect(() => {
    if (!image || !docPath) return;
    if (interactingRef.current) return;
    // Don't autosave the nested paste as if it were the whole document
    if (pasteEditRef.current) return;
    scheduleAutosave();
    return () => {
      if (autosaveTimerRef.current != null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [image, annotations, docPath, scheduleAutosave, pasteEdit]);

  const onCrop = useCallback(
    async (rect: CropRect) => {
      if (!image) return;
      if (rect.width < 8 || rect.height < 8) {
        setStatus('Crop too small');
        return;
      }
      try {
        setBusy(true);
        setSelectedIds([]);
        setMarqueeRect(null);
        clearLiveFill();

        // Paste-edit: crop the paste bitmap (clamp to bitmap — not content pads)
        if (pasteEditRef.current) {
          const x = Math.max(0, Math.round(rect.x));
          const y = Math.max(0, Math.round(rect.y));
          const width = Math.max(
            8,
            Math.min(image.width - x, Math.round(rect.width)),
          );
          const height = Math.max(
            8,
            Math.min(image.height - y, Math.round(rect.height)),
          );
          if (
            width >= image.width - 1 &&
            height >= image.height - 1 &&
            x <= 1 &&
            y <= 1
          ) {
            // Whole-frame crop → shrink-wrap empty expand margins instead
            const tight = await trimCaptureToContent(image, annotations);
            if (!tight.trimmed) {
              setStatus('Crop covers the whole paste — draw a smaller box');
              return;
            }
            checkpoint();
            setImage(tight.image);
            setAnnotations(tight.annotations);
            setStatus(
              `Trimmed paste to ${tight.image.width}×${tight.image.height} — Exit paste to apply on the document`,
            );
            return;
          }
          checkpoint();
          const crop = { x, y, width, height };
          const cropped = await applyCropToImage(image, crop);
          const croppedAnnos = shiftAnnotationsForCrop(annotations, crop);
          // Drop leftover transparent margins inside the crop box
          const tight = await trimCaptureToContent(cropped, croppedAnnos);
          setImage(tight.image);
          setAnnotations(tight.annotations);
          // Keep zoom — fitting again hides that the paste got smaller
          setStatus(
            `Cropped paste to ${tight.image.width}×${tight.image.height} — Exit paste to apply on the document`,
          );
          return;
        }

        checkpoint();
        const stage = stageRef.current;
        if (!stage) return;
        // Wait for crop dim / selection chrome to leave the stage
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });

        const layout = computeContentLayout(
          image.width,
          image.height,
          annotations,
        );
        // Bake the visible canvas (capture + annotations) then crop to the box
        const fullUrl = withExportCanvasBackground(
          stage,
          prefs.canvasBackground,
          () =>
            stage.toDataURL({
              pixelRatio: 1 / stage.scaleX(),
              mimeType: 'image/png',
            }),
        );
        const full = await loadImage(fullUrl);
        const nextImg = await applyCropToImage(full, {
          x: rect.x + layout.padL,
          y: rect.y + layout.padT,
          width: rect.width,
          height: rect.height,
        });
        setImage(nextImg);
        setAnnotations([]);
        setFitToViewToken((n) => n + 1);
        setStatus(`Cropped to ${nextImg.width}×${nextImg.height}`);
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Crop failed');
      } finally {
        setBusy(false);
      }
    },
    [image, annotations, checkpoint, clearLiveFill, prefs.canvasBackground],
  );

  const onResizeImage = useCallback(
    async (width: number, height: number) => {
      if (!image) return;
      const w = Math.max(16, Math.round(width));
      const h = Math.max(16, Math.round(height));
      if (w === image.width && h === image.height) return;
      try {
        setBusy(true);
        checkpoint();
        // Always resample from the pre-resize master — not the already-shrunk bitmap
        const source = resizeSourceRef.current ?? image;
        const sx = w / image.width;
        const sy = h / image.height;
        const restored = source.width === w && source.height === h;
        const nextImg = restored ? source : await applyResizeToImage(source, w, h);
        const nextAnnos = scaleAnnotations(annotations, sx, sy);
        skipResizeSourceSyncRef.current = true;
        setImage(nextImg);
        setAnnotations(nextAnnos);
        setSelectedIds([CAPTURE_IMAGE_ID]);
        setStatus(
          restored
            ? `Restored to ${w}×${h} (original detail)`
            : `Resized to ${w}×${h}`,
        );
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Resize failed');
      } finally {
        setBusy(false);
      }
    },
    [image, annotations, checkpoint],
  );

  const onCut = useCallback(
    async (rect: CropRect) => {
      if (!image) return;
      const strip = resolveCutFromRect(rect, image.width, image.height);
      if (!strip) {
        setStatus('Cut too small or would remove the whole image');
        return;
      }
      try {
        setBusy(true);
        checkpoint();
        const nextImg = await applyCutToImage(image, strip);
        const nextAnnos = shiftAnnotationsForCut(annotations, strip);
        setImage(nextImg);
        setAnnotations(nextAnnos);
        setSelectedIds([]);
        const dir = strip.orientation === 'horizontal' ? 'horizontal' : 'vertical';
        setStatus(
          `Cut ${dir} strip (${strip.thickness}px) — sewn to ${nextImg.width}×${nextImg.height}`,
        );
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Cut failed');
      } finally {
        setBusy(false);
      }
    },
    [image, annotations, checkpoint],
  );

  const onFillAt = useCallback(
    async (x: number, y: number) => {
      if (!image) return;
      try {
        setBusy(true);

        // Pour inside closed geometry → vector fill (moves / transforms with the shape).
        // Outside shapes → glass model (bake into the capture bitmap).
        if (settings.fillMode === 'pour') {
          const shape = findFillableShapeAt(annotations, x, y);
          if (
            shape &&
            (shape.type === 'rect' ||
              shape.type === 'ellipse' ||
              shape.type === 'line')
          ) {
            checkpoint();
            clearLiveFill();
            const pourColor = colorWithTranslucency(
              settings.paintColor,
              settings.fillTranslucent,
            );
            const clear = isClearPaintColor(pourColor);
            const nextFill = clear ? 'transparent' : pourColor;
            setAnnotations((prev) =>
              prev.map((a) => {
                if (a.id !== shape.id) return a;
                if (a.type === 'rect' || a.type === 'ellipse') {
                  return { ...a, fill: nextFill };
                }
                if (a.type === 'line') {
                  return { ...a, fill: nextFill };
                }
                return a;
              }),
            );
            setSelectedIds([shape.id]);
            setStatus(
              clear
                ? 'Cleared shape fill — moves with geometry'
                : 'Filled shape — moves with geometry',
            );
            return;
          }
        }

        // Promote capture to full annotation layout so pour/sample cover
        // areas outside the original bitmap (expanded canvas).
        const promoted = await expandCaptureToContent(image, annotations);
        const workImage = promoted.image;
        const fx = x + promoted.offsetX;
        const fy = y + promoted.offsetY;
        const baseAnnos = (
          promoted.expanded ? promoted.annotations : annotations
        ).filter((a) => !(a.type === 'image' && a.fillOverlay));

        if (settings.fillMode === 'sample') {
          // Sample without keeping expanded transparent frame
          const { css } = sampleColorAt(workImage, fx, fy);
          setSettings((s) => ({ ...s, paintColor: css }));
          setStatus(`Sampled ${css} — switch to paint tin to pour`);
          return;
        }

        // Glass model: pour paints into the capture bitmap.
        // Clear → transparent holes (Options underlay shows through).
        // Colour → opaque paint replacing matching pixels up to boundaries.
        checkpoint();
        const boundary = buildFillBoundaryMask(
          workImage.width,
          workImage.height,
          baseAnnos,
        );
        const pourColor = colorWithTranslucency(
          settings.paintColor,
          settings.fillTranslucent,
        );
        const clear = isClearPaintColor(pourColor);
        const result = await floodFillAt(
          workImage,
          fx,
          fy,
          pourColor,
          settings.fillTolerance,
          boundary,
        );
        if (result.filled === 0) {
          setStatus('Nothing filled — try another spot or raise Bleed');
          clearLiveFill();
          // Keep expansion only on the main document (not paste-edit)
          if (promoted.expanded && !pasteEditRef.current) {
            setImage(workImage);
            setAnnotations(baseAnnos);
          } else {
            historyRef.current.pop();
            setCanUndo(historyRef.current.length > 0);
          }
          return;
        }

        setImage(result.image);
        setAnnotations(baseAnnos);
        setSelectedIds([]);
        liveFillRef.current = {
          base: workImage,
          x: fx,
          y: fy,
        };
        setStatus(
          clear
            ? `Cleared ${result.filled.toLocaleString()} px — underlay shows through · Bleed adjusts live`
            : `Filled ${result.filled.toLocaleString()} px — eraser / clear fill remove paint · Bleed adjusts live`,
        );
      } catch (err) {
        console.error(err);
        clearLiveFill();
        setStatus(err instanceof Error ? err.message : 'Fill failed');
      } finally {
        setBusy(false);
      }
    },
    [
      image,
      annotations,
      checkpoint,
      clearLiveFill,
      settings.fillMode,
      settings.paintColor,
      settings.fillTranslucent,
      settings.fillTolerance,
    ],
  );

  const onSampleStrokeAt = useCallback(
    async (x: number, y: number) => {
      if (!image) return;
      try {
        setBusy(true);
        // Temporary expansion for sampling outside the bitmap — do not keep
        // the empty frame (that caused huge paste-edit canvases).
        const promoted = await expandCaptureToContent(image, annotations);
        const workImage = promoted.image;
        const fx = x + promoted.offsetX;
        const fy = y + promoted.offsetY;
        const { css, rgba } = sampleColorAt(workImage, fx, fy);
        if (rgba.a < 16) {
          setStatus('Nothing to sample there — try an opaque pixel');
          return;
        }
        setSettings((s) => ({
          ...s,
          color: css,
          strokeSample: false,
        }));
        setStatus(`Draw colour ${css} — resume drawing`);
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Sample failed');
      } finally {
        setBusy(false);
      }
    },
    [image, annotations],
  );

  const onEraseStroke = useCallback(
    async (points: number[], strokeWidth: number) => {
      if (!image || points.length < 2) return;
      try {
        setBusy(true);
        clearLiveFill();
        const promoted = await expandCaptureToContent(image, annotations);
        let workImage = promoted.image;
        let pts = points;
        if (promoted.expanded) {
          pts = points.map((v, i) =>
            i % 2 === 0 ? v + promoted.offsetX : v + promoted.offsetY,
          );
        }
        checkpoint();
        if (promoted.expanded) {
          setAnnotations(promoted.annotations);
        }
        const next = await eraseBrushStroke(workImage, pts, strokeWidth);
        if (pasteEditRef.current) {
          const tight = await trimCaptureToContent(
            next,
            promoted.expanded ? promoted.annotations : annotations,
          );
          setImage(tight.image);
          setAnnotations(tight.annotations);
          setStatus(
            tight.trimmed
              ? `Erased · paste trimmed to ${tight.image.width}×${tight.image.height}`
              : 'Erased · Ctrl+Z to undo',
          );
        } else {
          setImage(next);
          setStatus('Erased · Ctrl+Z to undo');
        }
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Erase failed');
      } finally {
        setBusy(false);
      }
    },
    [image, annotations, checkpoint, clearLiveFill],
  );

  const onSettingsChange = (patch: Partial<EditorSettings>) => {
    let nextPatch: Partial<EditorSettings> =
      patch.strokeWidth != null
        ? { ...patch, strokeWidth: roundStrokeWidth(patch.strokeWidth) }
        : patch;

    if (nextPatch.tool && nextPatch.tool !== 'draw') {
      nextPatch = { ...nextPatch, strokeSample: false };
    }

    const nextSettings = { ...settings, ...nextPatch };
    setSettings((s) => ({ ...s, ...nextPatch }));

    if (nextPatch.tool && nextPatch.tool !== 'fill') {
      clearLiveFill();
    }
    if (nextPatch.tool === 'none') {
      setStatus('Ready — click a shape to activate · pick a tool to draw');
    }
    if (nextPatch.tool === 'select' || nextPatch.selectShape != null) {
      const shape = nextPatch.selectShape ?? nextSettings.selectShape;
      const shapeHint =
        shape === 'ellipse'
          ? 'drag an ellipse'
          : shape === 'lasso'
            ? 'draw a freehand lasso'
            : 'drag a rectangle';
      setStatus(
        pasteEditRef.current
          ? 'Select — Esc or Exit paste returns to the full document'
          : `Select — ${shapeHint} to copy / cut / paste · Esc then click capture or shapes to activate`,
      );
    }
    if (nextPatch.polyline != null) {
      setStatus(
        nextPatch.polyline
          ? 'Polyline — click points · Esc ends open · Enter closes (fillable + fill boundary)'
          : 'Polyline off — drag a single line segment',
      );
    }
    if (nextPatch.tool === 'line') {
      const polyOn = nextPatch.polyline ?? settings.polyline;
      setStatus(
        polyOn
          ? 'Polyline — click points · Esc ends open · Enter closes (fillable + fill boundary)'
          : 'Line — drag a segment · hold Shift for H/V/45° · tick Polyline for multi-point',
      );
    }
    if (nextPatch.tool === 'crop') {
      setSelectedIds([]);
      setStatus(
        pasteEditRef.current
          ? 'Crop paste — drag around the content to shrink · or crop the whole frame to auto-trim empty margins'
          : 'Crop — drag a box; everything inside is baked and the canvas becomes that size · Esc cancel',
      );
    }
    if (nextPatch.tool === 'cut') {
      setSelectedIds([]);
      setStatus(
        'Cut — drag a dotted rect · long side = direction, short = width · release to sew · Esc cancel',
      );
    }
    if (
      nextPatch.tool === 'rect' ||
      nextPatch.tool === 'ellipse' ||
      nextPatch.tool === 'line' ||
      nextPatch.tool === 'arrow' ||
      nextPatch.tool === 'draw' ||
      nextPatch.tool === 'note' ||
      nextPatch.tool === 'text' ||
      nextPatch.tool === 'leader' ||
      nextPatch.tool === 'dimension'
    ) {
      setSelectedIds([]);
    }
    if (nextPatch.tool === 'fill') {
      setSelectedIds([]);
      setStatus(
        'Fill — pour inside closed shapes (they act as boundaries) · Bleed adjusts live · Esc cancel',
      );
    }
    if (nextPatch.tool === 'eraser') {
      setSelectedIds([]);
      clearLiveFill();
      setStatus(
        'Eraser — drag to erase the picture · glass / Options canvas shows through · Ctrl+Z undoes · Esc cancel',
      );
    }
    if (nextPatch.tool === 'draw' || nextPatch.strokeSample != null) {
      if (nextSettings.tool === 'draw') {
        setStatus(
          nextSettings.strokeSample
            ? 'Sample — click the image to pick a draw colour'
            : 'Draw — freehand · dropper samples a colour from the image',
        );
      }
    }
    if (nextPatch.fillMode === 'sample' && (nextPatch.tool === 'fill' || settings.tool === 'fill')) {
      setStatus('Sample — click the image or colour chart to pick a paint colour');
    }
    if (nextPatch.fillMode === 'pour' && (nextPatch.tool === 'fill' || settings.tool === 'fill')) {
      setStatus(
        'Pour — click to paint into the image · Clear punches glass · colour replaces matching pixels · strokes stop the fill',
      );
    }

    // Live re-pour when Bleed, paint colour, or fill translucency changes
    if (
      liveFillRef.current &&
      (nextPatch.fillTolerance != null ||
        nextPatch.paintColor != null ||
        nextPatch.fillTranslucent != null)
    ) {
      scheduleLiveFillReapply(
        colorWithTranslucency(
          nextSettings.paintColor,
          nextSettings.fillTranslucent,
        ),
        nextSettings.fillTolerance,
      );
    }

    if (!selectedId) return;
    const touchesAnno =
      nextPatch.color != null ||
      nextPatch.textColor != null ||
      nextPatch.strokeTranslucent != null ||
      nextPatch.strokeWidth != null ||
      nextPatch.fill !== undefined ||
      nextPatch.fillTranslucent != null ||
      nextPatch.fontSize != null ||
      nextPatch.textWeight != null ||
      nextPatch.arrowEnds != null ||
      nextPatch.lineStyle != null ||
      nextPatch.lineEnd != null ||
      nextPatch.rectCorner != null ||
      nextPatch.rectCornerRadius != null;
    if (touchesAnno) checkpoint();
    setAnnotations((prev) =>
      prev.map((a) => {
        if (a.id !== selectedId) return a;
        if (a.type === 'image') return a;
        const next = { ...a };
        if (nextPatch.color != null || nextPatch.strokeTranslucent != null) {
          if (a.type !== 'text') {
            next.color = colorWithTranslucency(
              nextSettings.color,
              nextSettings.strokeTranslucent,
            );
          }
        }
        if (
          nextPatch.textColor != null ||
          (nextPatch.strokeTranslucent != null &&
            (a.type === 'text' ||
              a.type === 'note' ||
              a.type === 'leader' ||
              a.type === 'dimension'))
        ) {
          if (
            a.type === 'text' ||
            a.type === 'note' ||
            a.type === 'leader' ||
            a.type === 'dimension'
          ) {
            const letter = colorWithTranslucency(
              nextSettings.textColor,
              nextSettings.strokeTranslucent,
            );
            (next as { textColor?: string }).textColor = letter;
            if (a.type === 'text') {
              next.color = letter;
            }
          }
        }
        if (nextPatch.strokeWidth != null) {
          next.strokeWidth = roundStrokeWidth(nextPatch.strokeWidth);
        }
        if (
          (nextPatch.fill !== undefined || nextPatch.fillTranslucent != null) &&
          (a.type === 'rect' ||
            a.type === 'ellipse' ||
            a.type === 'note' ||
            a.type === 'leader' ||
            a.type === 'dimension' ||
            (a.type === 'line' && isClosedLineAnno(a)))
        ) {
          const baseFill =
            (a.type === 'note' ||
              a.type === 'leader' ||
              a.type === 'dimension') &&
            nextSettings.fill === 'transparent'
              ? '#ffffff'
              : nextSettings.fill;
          const applied =
            baseFill === 'transparent'
              ? 'transparent'
              : colorWithTranslucency(baseFill, nextSettings.fillTranslucent);
          return { ...next, fill: applied } as Annotation;
        }
        if (
          (nextPatch.rectCorner != null || nextPatch.rectCornerRadius != null) &&
          a.type === 'rect'
        ) {
          const corner = nextPatch.rectCorner ?? a.corner ?? 'sharp';
          const cornerRadius =
            nextPatch.rectCornerRadius ??
            a.cornerRadius ??
            nextSettings.rectCornerRadius;
          return {
            ...next,
            corner,
            cornerRadius:
              corner === 'round'
                ? Math.max(1, Math.round(cornerRadius))
                : a.cornerRadius,
          } as Annotation;
        }
        if (
          (nextPatch.fontSize != null || nextPatch.textWeight != null) &&
          (a.type === 'note' ||
            a.type === 'leader' ||
            a.type === 'dimension' ||
            a.type === 'text')
        ) {
          const nextFont =
            nextPatch.fontSize != null ? nextPatch.fontSize : a.fontSize;
          const nextWeight =
            nextPatch.textWeight != null
              ? roundTextWeight(nextPatch.textWeight)
              : roundTextWeight(a.textWeight ?? 0);
          if (a.type === 'note' || a.type === 'leader') {
            const fitted = fitNoteBoxToSize(
              a.text,
              nextFont,
              a.width,
              a.height,
              a.width,
              a.height,
              'Note',
              a.strokeWidth,
            );
            return {
              ...next,
              fontSize: nextFont,
              textWeight: nextWeight,
              width: fitted.width,
              height: fitted.height,
            } as Annotation;
          }
          if (a.type === 'text') {
            const box = measureFloatingText(a.text, nextFont);
            return {
              ...next,
              fontSize: nextFont,
              textWeight: nextWeight,
              width: box.width,
              height: box.height,
            } as Annotation;
          }
          return {
            ...next,
            fontSize: nextFont,
            textWeight: nextWeight,
          } as Annotation;
        }
        if (nextPatch.lineStyle && a.type === 'line') {
          return { ...next, lineStyle: nextPatch.lineStyle } as Annotation;
        }
        if (nextPatch.lineEnd && a.type === 'line') {
          return { ...next, lineEnd: nextPatch.lineEnd } as Annotation;
        }
        if (nextPatch.arrowEnds && a.type === 'arrow') {
          return { ...next, ends: nextPatch.arrowEnds } as Annotation;
        }
        return next as Annotation;
      }),
    );
  };

  const onToggleCurve = () => {
    if (!selected || selected.type !== 'arrow') return;
    checkpoint();
    setAnnotations((prev) =>
      prev.map((a) => {
        if (a.id !== selected.id || a.type !== 'arrow') return a;
        if (a.curved) return { ...a, curved: false };
        const ctrl = defaultCurveControls(a.x1, a.y1, a.x2, a.y2);
        return {
          ...a,
          curved: true,
          c1x: ctrl.c1x,
          c1y: ctrl.c1y,
          c2x: ctrl.c2x,
          c2y: ctrl.c2y,
        } satisfies ArrowAnno;
      }),
    );
  };

  const exportDataUrl = () => {
    const stage = stageRef.current;
    if (!stage || !image) return null;
    // Export at 1:1 image pixels. Hide checker underlay so clear stays transparent;
    // solid canvas colour stays baked in.
    return withExportCanvasBackground(stage, prefs.canvasBackground, () =>
      stage.toDataURL({
        pixelRatio: 1 / stage.scaleX(),
        mimeType: 'image/png',
      }),
    );
  };

  const selectedImageAnno = useMemo(() => {
    if (selectedIds.length !== 1) return null;
    const id = selectedIds[0]!;
    const a = annotations.find(
      (x): x is ImageAnno => x.type === 'image' && x.id === id,
    );
    return a ?? null;
  }, [annotations, selectedIds]);

  const canSaveSticker =
    (!!image && marqueeIsValid(marqueeRect)) || !!selectedImageAnno;

  const canAddToolboxPreset = useMemo(() => {
    if (!selected || selected.type === 'image') return false;
    return toolboxToolFromAnno(selected) != null;
  }, [selected]);

  const onAddToolboxPreset = useCallback(async () => {
    if (!selected || selected.type === 'image') {
      setStatus('Select a shape, line, note, or text first');
      return;
    }
    if (!window.ancaGrab?.addToolboxPreset) {
      setStatus('Tool Box needs the YOINK app window');
      return;
    }
    const style = extractToolboxStyle(selected, settings);
    if (!style) {
      setStatus('That item cannot be saved to Tool Box');
      return;
    }
    try {
      const preview = renderToolboxPreview(style);
      if (!preview) {
        setStatus('Could not build Tool Box preview');
        return;
      }
      const result = await window.ancaGrab.addToolboxPreset({
        label: toolboxPresetLabel(style.tool),
        preview,
        style,
      });
      if (!result.ok || !result.presets) {
        setStatus(result.error || 'Could not add to Tool Box');
        return;
      }
      setToolboxPresets(result.presets);
      setStatus(
        `${toolboxPresetLabel(style.tool)} saved to Tool Box — click it to reuse`,
      );
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Could not add to Tool Box');
    }
  }, [selected, settings]);

  const onUseToolboxPreset = (preset: ToolboxPreset) => {
    setSelectedIds([]);
    setMarqueeRect(null);
    onSettingsChange(toolboxStyleToSettingsPatch(preset.style));
    setStatus(
      `${preset.label} ready — draw with saved colour, thickness, and text settings`,
    );
  };

  const onRemoveToolboxPreset = useCallback(async (id: string) => {
    if (!window.ancaGrab?.removeToolboxPreset) return;
    try {
      const result = await window.ancaGrab.removeToolboxPreset(id);
      if (result.presets) setToolboxPresets(result.presets);
      if (!result.ok) setStatus(result.error || 'Could not remove preset');
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Could not remove preset');
    }
  }, []);

  const onReorderToolboxPresets = useCallback(
    async (fromId: string, toId: string) => {
      setToolboxPresets((prev) => reorderListLocally(prev, fromId, toId));
      if (!window.ancaGrab?.reorderToolboxPresets) return;
      try {
        const result = await window.ancaGrab.reorderToolboxPresets({
          fromId,
          toId,
        });
        if (result.presets) setToolboxPresets(result.presets);
        else if (!result.ok) {
          setStatus(result.error || 'Could not reorder Tool Box');
        }
      } catch (err) {
        console.error(err);
        setStatus(
          err instanceof Error ? err.message : 'Could not reorder Tool Box',
        );
      }
    },
    [],
  );

  const onSaveSticker = useCallback(async () => {
    if (!window.ancaGrab?.addSticker) {
      setStatus('Stickers need the YOINK app window');
      return;
    }
    try {
      setBusy(true);
      let src = '';
      let width = 0;
      let height = 0;
      if (image && marqueeIsValid(marqueeRect)) {
        const snippet = await extractImageRegion(image, marqueeRect!);
        src = snippet.dataUrl;
        width = snippet.width;
        height = snippet.height;
      } else if (selectedImageAnno) {
        src = selectedImageAnno.src;
        width = Math.max(1, Math.round(selectedImageAnno.width));
        height = Math.max(1, Math.round(selectedImageAnno.height));
      } else {
        setStatus('Select a region or pasted image first, then Save sticker');
        return;
      }
      const result = await window.ancaGrab.addSticker({
        src,
        width,
        height,
        placeWidth: width,
        placeHeight: height,
      });
      if (!result.ok || !result.stickers) {
        setStatus(result.error || 'Could not save sticker');
        return;
      }
      setStickers(result.stickers);
      setStatus(
        `Sticker saved (${width}×${height}) — drag onto the canvas to place`,
      );
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Could not save sticker');
    } finally {
      setBusy(false);
    }
  }, [image, marqueeRect, selectedImageAnno]);

  useEffect(() => {
    const off = window.ancaGrab.onFileSaveSticker?.(() => {
      void onSaveSticker();
    });
    return () => off?.();
  }, [onSaveSticker]);

  const onPlaceSticker = useCallback(
    (sticker: Sticker, at?: { x: number; y: number }) => {
      if (!image) {
        setStatus('Open a capture before placing a sticker');
        return;
      }
      if (pasteEditRef.current) {
        setStatus('Exit paste edit before placing a sticker');
        return;
      }
      void (async () => {
        try {
          const bitmap = await loadImage(sticker.src);
          primeSnippetBitmap(sticker.src, bitmap);
          const placeW = Math.max(
            8,
            Math.round(sticker.placeWidth || sticker.width),
          );
          const placeH = Math.max(
            8,
            Math.round(sticker.placeHeight || sticker.height),
          );
          const pt = at ?? lastImagePointRef.current;
          const x = pt
            ? Math.round(pt.x - placeW / 2)
            : Math.round(40);
          const y = pt
            ? Math.round(pt.y - placeH / 2)
            : Math.round(40);
          checkpoint();
          const id = uuid();
          const pasted: ImageAnno = {
            id,
            type: 'image',
            x,
            y,
            width: placeW,
            height: placeH,
            src: sticker.src,
            rotation: 0,
            stickerId: sticker.id,
          };
          lastImagePointRef.current = null;
          setHelpOpen(false);
          setGifPlaying(false);
          setMarqueeRect(null);
          setSettings((s) => ({ ...s, tool: 'none' }));
          setAnnotations((prev) => [...prev, pasted]);
          setSelectedIds([id]);
          setStatus(
            at
              ? 'Sticker dropped — resize remembered next time · Esc clears'
              : pt
                ? 'Sticker placed at click — drag / resize · Esc clears'
                : 'Sticker placed — drag from Stickers onto the canvas for exact spot',
          );
        } catch (err) {
          console.error(err);
          setStatus(err instanceof Error ? err.message : 'Could not place sticker');
        }
      })();
    },
    [image, checkpoint],
  );

  const onStickerDrop = useCallback(
    (stickerId: string, at: { x: number; y: number }) => {
      const sticker = stickers.find((s) => s.id === stickerId);
      if (!sticker) {
        setStatus('Unknown sticker');
        return;
      }
      onPlaceSticker(sticker, at);
    },
    [stickers, onPlaceSticker],
  );

  const onStickerPlaceSize = useCallback(
    async (stickerId: string, width: number, height: number) => {
      if (!window.ancaGrab?.updateStickerPlaceSize) return;
      try {
        const result = await window.ancaGrab.updateStickerPlaceSize({
          id: stickerId,
          placeWidth: width,
          placeHeight: height,
        });
        if (result.stickers) setStickers(result.stickers);
      } catch (err) {
        console.error(err);
      }
    },
    [],
  );

  const onRemoveSticker = useCallback(async (id: string) => {
    if (!window.ancaGrab?.removeSticker) return;
    try {
      const result = await window.ancaGrab.removeSticker(id);
      if (result.stickers) setStickers(result.stickers);
      if (!result.ok) setStatus(result.error || 'Could not remove sticker');
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Could not remove sticker');
    }
  }, []);

  const onReorderStickers = useCallback(
    async (fromId: string, toId: string) => {
      setStickers((prev) => reorderListLocally(prev, fromId, toId));
      if (!window.ancaGrab?.reorderStickers) return;
      try {
        const result = await window.ancaGrab.reorderStickers({ fromId, toId });
        if (result.stickers) setStickers(result.stickers);
        else if (!result.ok) {
          setStatus(result.error || 'Could not reorder stickers');
        }
      } catch (err) {
        console.error(err);
        setStatus(
          err instanceof Error ? err.message : 'Could not reorder stickers',
        );
      }
    },
    [],
  );

  const copySnippetToSystem = async (snippet: ImageSnippet) => {
    if (!window.ancaGrab) return;
    await window.ancaGrab.copyImage(snippet.dataUrl);
  };

  const armImagePaste = (
    snippet: ImageSnippet,
    verb: 'Copied' | 'Cut',
  ) => {
    editorClipboard.current = { kind: 'image', snippet };
    lastImagePointRef.current = null;
    setMarqueeRect(null);
    setSelectedIds([]);
    setSettings((s) => (s.tool === 'select' ? s : { ...s, tool: 'select' }));
    setStatus(
      snippet.fitHalfCanvas
        ? `${verb} canvas ${snippet.width}×${snippet.height} — Ctrl+V pastes at half this canvas size`
        : `${verb} ${snippet.width}×${snippet.height} — Ctrl+V beside it, or click then Ctrl+V`,
    );
  };

  const copyHistoryCapture = async (filePath: string) => {
    if (!window.ancaGrab) return;
    try {
      setBusy(true);
      let dataUrl = '';
      let width = 0;
      let height = 0;

      const sameOpen =
        docPath &&
        filePath.replace(/\//g, '\\').toLowerCase() ===
          docPath.replace(/\//g, '\\').toLowerCase();

      if (sameOpen && image && !/\.gif$/i.test(filePath)) {
        const live = exportDataUrl();
        if (live) {
          dataUrl = live;
          width = image.width;
          height = image.height;
        }
      }

      if (!dataUrl) {
        if (!window.ancaGrab.readCaptureImage) {
          setStatus('Could not copy history capture');
          return;
        }
        const result = await window.ancaGrab.readCaptureImage(filePath);
        if (!result.ok || !result.dataUrl || !result.width || !result.height) {
          setStatus(result.error || 'Could not copy history capture');
          return;
        }
        dataUrl = result.dataUrl;
        width = result.width;
        height = result.height;
      }

      const snippet: ImageSnippet = {
        dataUrl,
        width,
        height,
        pasteX: 24,
        pasteY: 24,
        fitHalfCanvas: true,
      };
      try {
        await copySnippetToSystem(snippet);
      } catch {
        /* still keep internal clipboard */
      }
      armImagePaste(snippet, 'Copied');
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Copy history failed');
    } finally {
      setBusy(false);
    }
  };

  const armAnnoPaste = (
    items: Annotation[],
    verb: 'Copied' | 'Cut',
  ) => {
    const box = annotationsUnionBox(items);
    const originX = box?.x ?? 0;
    const originY = box?.y ?? 0;
    editorClipboard.current = {
      kind: 'annotations',
      anno: {
        items: structuredClone(items),
        originX,
        originY,
        pasteX: originX + 16,
        pasteY: originY + 16,
      },
    };
    lastImagePointRef.current = null;
    setMarqueeRect(null);
    setSelectedIds([]);
    setSettings((s) => ({ ...s, tool: 'none', strokeSample: false }));
    const n = items.length;
    setStatus(
      `${verb} ${n} annotation${n === 1 ? '' : 's'} — Ctrl+V to paste · Esc clears`,
    );
  };

  const selectedAnnotatable = () => {
    const ids = selectedIds.filter((id) => !isCaptureImageId(id));
    if (ids.length === 0) return [] as Annotation[];
    const idSet = new Set(ids);
    return annotations.filter((a) => idSet.has(a.id));
  };

  const onCopy = async () => {
    if (marqueeIsValid(marqueeRect) && image) {
      if (!window.ancaGrab) return;
      try {
        const snippet = await extractImageRegion(image, marqueeRect!);
        await copySnippetToSystem(snippet);
        armImagePaste(snippet, 'Copied');
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Copy selection failed');
      }
      return;
    }

    if (image) {
      const selected = selectedAnnotatable();
      if (selected.length > 0) {
        // Single bitmap layer → also put pixels on the system clipboard
        if (selected.length === 1 && selected[0]!.type === 'image' && window.ancaGrab) {
          const img = selected[0]!;
          const snippet: ImageSnippet = {
            dataUrl: img.src,
            width: Math.round(img.width),
            height: Math.round(img.height),
            pasteX: img.x + 16,
            pasteY: img.y + 16,
          };
          try {
            await copySnippetToSystem(snippet);
          } catch {
            /* still keep internal clipboard */
          }
        }
        armAnnoPaste(selected, 'Copied');
        return;
      }
    }

    if (historyHighlightPath) {
      await copyHistoryCapture(historyHighlightPath);
      return;
    }

    if (!image || !window.ancaGrab) return;
    const dataUrl = exportDataUrl();
    if (!dataUrl) return;
    const snippet: ImageSnippet = {
      dataUrl,
      width: image.width,
      height: image.height,
      pasteX: 24,
      pasteY: 24,
      fitHalfCanvas: true,
    };
    await window.ancaGrab.copyImage(dataUrl);
    armImagePaste(snippet, 'Copied');
  };

  const onCutSelection = async () => {
    if (!image) return;

    const selected = selectedAnnotatable();
    if (selected.length > 0) {
      checkpoint();
      if (selected.length === 1 && selected[0]!.type === 'image') {
        const img = selected[0]!;
        const snippet: ImageSnippet = {
          dataUrl: img.src,
          width: Math.round(img.width),
          height: Math.round(img.height),
          pasteX: img.x,
          pasteY: img.y,
        };
        try {
          await copySnippetToSystem(snippet);
        } catch {
          /* still keep internal clipboard */
        }
      }
      const idSet = new Set(selected.map((a) => a.id));
      setAnnotations((prev) => prev.filter((a) => !idSet.has(a.id)));
      armAnnoPaste(selected, 'Cut');
      return;
    }

    if (!marqueeIsValid(marqueeRect)) {
      setStatus('Select a shape (handles on) or a Select region, then Ctrl+X');
      return;
    }

    try {
      setBusy(true);
      checkpoint();
      const snippet = await extractImageRegion(image, marqueeRect!);
      const nextImg = await clearImageRegion(image, marqueeRect!);
      setImage(nextImg);
      try {
        await copySnippetToSystem(snippet);
      } catch {
        /* still keep internal clipboard */
      }
      armImagePaste(snippet, 'Cut');
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Cut selection failed');
    } finally {
      setBusy(false);
    }
  };

  const onPasteSnippet = () => {
    const clip = editorClipboard.current;
    if (!clip || !image) {
      setStatus('Nothing to paste — select shapes or a region, then Ctrl+C / Ctrl+X');
      return;
    }

    if (clip.kind === 'annotations') {
      const pasteGen = ++pasteGenRef.current;
      const { anno } = clip;
      const pt = lastImagePointRef.current;
      const box = annotationsUnionBox(anno.items);
      const w = box?.width ?? 0;
      const h = box?.height ?? 0;
      const targetX = pt
        ? Math.round(pt.x - w / 2)
        : Math.round(anno.pasteX);
      const targetY = pt
        ? Math.round(pt.y - h / 2)
        : Math.round(anno.pasteY);
      const dx = targetX - anno.originX;
      const dy = targetY - anno.originY;
      checkpoint();
      const pasted = cloneAnnotationsForPaste(anno.items, dx, dy, () => uuid());
      if (pasteGen !== pasteGenRef.current) return;
      lastImagePointRef.current = null;
      editorClipboard.current = {
        kind: 'annotations',
        anno: {
          ...anno,
          pasteX: targetX + 16,
          pasteY: targetY + 16,
        },
      };
      setHelpOpen(false);
      setGifPlaying(false);
      setMarqueeRect(null);
      setSettings((s) => ({ ...s, tool: 'none', strokeSample: false }));
      setAnnotations((prev) => [...prev, ...pasted]);
      setSelectedIds(pasted.map((a) => a.id));
      for (const a of pasted) {
        if (a.type === 'image') {
          void loadImage(a.src).then((bitmap) => {
            primeSnippetBitmap(a.src, bitmap);
          });
        }
      }
      setStatus(
        pt
          ? `Pasted ${pasted.length} at click — Esc clears handles`
          : `Pasted ${pasted.length} — Esc clears handles`,
      );
      return;
    }

    const snippet = clip.snippet;
    const pasteGen = ++pasteGenRef.current;
    void (async () => {
      try {
        // Decode first so the layer appears immediately with transform handles
        const bitmap = await loadImage(snippet.dataUrl);
        if (pasteGen !== pasteGenRef.current) return;
        primeSnippetBitmap(snippet.dataUrl, bitmap);

        let placeW = snippet.width;
        let placeH = snippet.height;
        if (snippet.fitHalfCanvas && image) {
          const maxW = Math.max(8, image.width / 2);
          const maxH = Math.max(8, image.height / 2);
          const scale = Math.min(
            maxW / Math.max(1, snippet.width),
            maxH / Math.max(1, snippet.height),
          );
          placeW = Math.max(8, Math.round(snippet.width * scale));
          placeH = Math.max(8, Math.round(snippet.height * scale));
        }

        const pt = lastImagePointRef.current;
        const x = pt
          ? Math.round(pt.x - placeW / 2)
          : Math.round(snippet.pasteX);
        const y = pt
          ? Math.round(pt.y - placeH / 2)
          : Math.round(snippet.pasteY);

        checkpoint();
        const id = uuid();
        const pasted: ImageAnno = {
          id,
          type: 'image',
          x,
          y,
          width: placeW,
          height: placeH,
          src: snippet.dataUrl,
          rotation: 0,
        };
        lastImagePointRef.current = null;
        editorClipboard.current = {
          kind: 'image',
          snippet: {
            ...snippet,
            pasteX: x + 16,
            pasteY: y + 16,
          },
        };
        setHelpOpen(false);
        setGifPlaying(false);
        setMarqueeRect(null);
        setSettings((s) => ({ ...s, tool: 'none' }));
        setAnnotations((prev) => [...prev, pasted]);
        setSelectedIds([id]);
        setStatus(
          snippet.fitHalfCanvas
            ? `Pasted at ${placeW}×${placeH} (half canvas) — drag / resize · Esc clears handles`
            : pt
              ? 'Pasted at click — drag / resize / rotate · Esc clears handles'
              : 'Pasted beside original — drag / resize / rotate · Esc clears handles',
        );
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Paste failed');
      }
    })();
  };

  const onCopyGif = useCallback(async () => {
    if (!window.ancaGrab || !lastGif?.filePath) {
      setStatus('No GIF to copy — record one first');
      return;
    }
    try {
      setBusy(true);
      const check = await window.ancaGrab.teamsGifExists?.(lastGif.filePath);
      if (!check?.exists) {
        setStatus('Optimizing GIF for Teams…');
        const read = await window.ancaGrab.readGif(lastGif.filePath);
        const src =
          (lastGif.dataUrl.startsWith('file:') && lastGif.dataUrl) ||
          read.fileUrl ||
          read.dataUrl;
        if (!src) {
          setStatus('Could not read GIF for Teams optimize');
          return;
        }
        const teamsBytes = await buildTeamsGifFromFileUrl(src);
        const teamsPath = teamsGifPathFor(lastGif.filePath);
        const saved = await window.ancaGrab.saveGif(teamsPath, teamsBytes);
        if (!saved.ok) {
          setStatus(saved.error || 'Could not save Teams GIF');
          return;
        }
      }
      const result = await window.ancaGrab.copyGif(lastGif.filePath);
      setStatus(
        result.ok
          ? `Teams GIF copied — paste into chat (small, loops)`
          : `Copy failed: ${result.error || 'unknown error'}`,
      );
    } catch (err) {
      console.error(err);
      setStatus(err instanceof Error ? err.message : 'Copy for Teams failed');
    } finally {
      setBusy(false);
    }
  }, [lastGif]);

  const onDelete = () => {
    const ids = selectedIds.filter((id) => !isCaptureImageId(id));
    if (ids.length === 0) {
      setStatus('Select an annotation to delete — the capture stays intact');
      return;
    }
    checkpoint();
    const idSet = new Set(ids);
    setAnnotations((prev) => prev.filter((a) => !idSet.has(a.id)));
    setSelectedIds([]);
  };

  /** Delete key: erase marquee region, or remove selected annotation — never the whole doc. */
  const onDeleteKey = async () => {
    if (marqueeIsValid(marqueeRect) && image) {
      try {
        setBusy(true);
        checkpoint();
        const bounds = marqueeBounds(marqueeRect!);
        const nextImg = await clearImageRegion(image, marqueeRect!);
        setImage(nextImg);
        setMarqueeRect(null);
        setSelectedIds([]);
        setStatus(
          `Deleted selection ${Math.round(bounds.width)}×${Math.round(bounds.height)}`,
        );
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Delete selection failed');
      } finally {
        setBusy(false);
      }
      return;
    }
    if (selectedIds.some((id) => !isCaptureImageId(id))) {
      onDelete();
    }
  };

  const deleteRecentPath = useCallback(
    async (filePath: string) => {
      if (!window.ancaGrab?.deleteYoinkDoc || busy) return;
      try {
        setBusy(true);
        const result = await window.ancaGrab.deleteYoinkDoc(filePath);
        if (!result.ok) {
          setStatus(result.error || 'Delete failed');
          return;
        }
        const deleted = (result.filePath || filePath).replace(/\//g, '\\').toLowerCase();
        const current = (docPathRef.current || '').replace(/\//g, '\\').toLowerCase();
        // Removing a history file must never wipe the open capture from the editor
        if (current && current === deleted) {
          skipAutosaveRef.current = true;
          setDocPath(null);
          docPathRef.current = null;
          ykMetaRef.current = null;
          setStatus(
            `Removed ${fileNameOf(filePath)} from history — open capture kept in editor`,
          );
        } else if (
          lastGif?.filePath.replace(/\//g, '\\').toLowerCase() === deleted
        ) {
          setGifPlaying(false);
          setLastGif(null);
          setStatus(`Deleted ${fileNameOf(filePath)}`);
        } else {
          setStatus(`Deleted ${fileNameOf(filePath)}`);
        }
        setHistoryHighlightPath((prev) =>
          prev &&
          prev.replace(/\//g, '\\').toLowerCase() === deleted
            ? null
            : prev,
        );
        await refreshRecent();
      } catch (err) {
        console.error(err);
        setStatus(err instanceof Error ? err.message : 'Delete failed');
      } finally {
        setBusy(false);
      }
    },
    [busy, lastGif, refreshRecent],
  );

  /** Esc / cancel — no tool active (not Select), clear shape selection */
  const deactivateTools = useCallback(() => {
    pasteGenRef.current += 1;
    setSelectedIds([]);
    setMarqueeRect(null);
    clearLiveFill();
    setSettings((s) => {
      if (s.tool === 'none' && !s.strokeSample) return s;
      return { ...s, tool: 'none', strokeSample: false };
    });
    setStatus('Ready — click capture or a shape to activate · pick a tool to draw');
  }, [clearLiveFill]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inputType =
        tag === 'INPUT' ? (e.target as HTMLInputElement).type : '';
      // Allow Ctrl+Z while Bleed (range) or other non-text controls are focused
      const typing =
        tag === 'TEXTAREA' ||
        (tag === 'INPUT' &&
          inputType !== 'range' &&
          inputType !== 'checkbox' &&
          inputType !== 'radio' &&
          inputType !== 'button');

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        void undo();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !typing) {
        e.preventDefault();
        void onCopy();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x' && !typing) {
        e.preventDefault();
        void onCutSelection();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && !typing) {
        e.preventDefault();
        onPasteSnippet();
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        setHelpOpen(false);
        // Esc while editing a paste returns to the parent document (nothing selected)
        if (pasteEditRef.current) {
          void exitPasteEdit({ selectPaste: false });
          return;
        }
        // Deactivate every tool button — including Select
        deactivateTools();
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !typing) {
        // Only erase marquee / selected annotations — never the whole capture session
        if (
          marqueeIsValid(marqueeRect) ||
          selectedIds.some((id) => !isCaptureImageId(id))
        ) {
          e.preventDefault();
          void onDeleteKey();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onSelectAnnotation = useCallback(
    (id: string | null, opts?: { shift?: boolean }) => {
      if (!id) {
        setSelectedIds([]);
        return;
      }
      if (isCaptureImageId(id)) {
        if (opts?.shift) {
          setSelectedIds((prev) => {
            if (prev.includes(id)) {
              return prev.filter((p) => p !== id);
            }
            return [...prev.filter((p) => !isCaptureImageId(p)), id];
          });
          return;
        }
        setSelectedIds([id]);
        return;
      }
      const group = idsInSameGroup(annotationsRef.current, id);
      const additive = Boolean(opts?.shift);
      if (additive) {
        setSelectedIds((prev) => {
          const withoutCapture = prev.filter((p) => !isCaptureImageId(p));
          const allIn = group.every((g) => withoutCapture.includes(g));
          if (allIn) {
            // Shift+click again on an already-selected item removes it
            return withoutCapture.filter((p) => !group.includes(p));
          }
          return [...withoutCapture, ...group.filter((g) => !withoutCapture.includes(g))];
        });
        return;
      }
      // Plain click: replace selection (keep multi only if re-clicking within it)
      setSelectedIds((prev) => {
        if (prev.length > 1 && prev.includes(id)) return prev;
        return group;
      });
    },
    [],
  );

  return (
    <div className={`app ${busy ? 'busy' : ''}`}>
      {eulaAccepted === false && (
        <EulaDialog onAccept={onAcceptEula} />
      )}
      <Toolbar
        settings={settings}
        onChange={onSettingsChange}
        selectedId={selectedId}
        selectedType={selected?.type ?? null}
        canCurve={!!canCurve}
        isCurved={!!isCurved}
        onToggleCurve={onToggleCurve}
        onUndo={() => void undo()}
        canUndo={canUndo}
        onDelete={onDelete}
        onCopy={onCopy}
        onOpenFolder={
          isElectron
            ? () => {
                void window.ancaGrab.openYoinkImagesFolder();
              }
            : undefined
        }
        onAddToToolbox={
          isElectron ? () => void onAddToolboxPreset() : undefined
        }
        canAddToToolbox={canAddToolboxPreset}
        onNewRegion={() => void startCapture('region')}
        onNewScroll={() => void startCapture('scroll')}
        onNewGif={() => void startCapture('gif')}
        captureLocked={license?.allowed === false || eulaAccepted === false}
        gifRecording={gifRecording}
        onStopGif={stopGifRecording}
        canPlayGif={!!lastGif && !gifPlaying}
        onPlayGif={() => {
          if (!lastGif) return;
          setHelpOpen(false);
          setGifPlaying(true);
        }}
        onCopyGif={() => void onCopyGif()}
        pasteEditActive={!!pasteEdit}
        onExitPasteEdit={() => void exitPasteEdit()}
        viewZoom={image ? viewZoom : undefined}
        onZoomIn={image ? zoomIn : undefined}
        onZoomOut={image ? zoomOut : undefined}
        onZoomReset={image ? zoomReset : undefined}
        status={status}
      />

      <div
        className={`workspace-row${gifPlaying && lastGif ? ' is-gif' : ''}`}
      >
      <main className={`workspace ${gifPlaying && lastGif ? 'workspace-gif' : ''}`}>
        {helpOpen ? (
          <div className="empty">
            <HelpAbout
              showClose={!!image}
              onClose={() => setHelpOpen(false)}
              license={license}
              onActivated={(status) => {
                setLicense(status);
                setStatus(
                  status.licensedUntil
                    ? `Unlocked until ${new Date(status.licensedUntil).toLocaleDateString()}`
                    : 'Unlocked',
                );
              }}
            />
            {!image && license?.allowed !== false && (
              <div className="empty-actions">
                <button
                  type="button"
                  className="btn primary lg"
                  onClick={() => {
                    setHelpOpen(false);
                    void startCapture('region');
                  }}
                >
                  Capture region
                </button>
                <button
                  type="button"
                  className="btn lg"
                  onClick={() => {
                    setHelpOpen(false);
                    void startCapture('scroll');
                  }}
                >
                  Scroll capture
                </button>
                <button
                  type="button"
                  className="btn lg"
                  onClick={() => {
                    setHelpOpen(false);
                    void startCapture('gif');
                  }}
                >
                  GIF capture
                </button>
              </div>
            )}
            {!isElectron && (
              <p className="hint" style={{ color: '#b3261e' }}>
                Use the YOINK desktop window for capture (not the browser preview).
              </p>
            )}
          </div>
        ) : !image ? (
          <div className="empty">
            <HelpAbout
              license={license}
              onActivated={(status) => {
                setLicense(status);
                setStatus(
                  status.licensedUntil
                    ? `Unlocked until ${new Date(status.licensedUntil).toLocaleDateString()}`
                    : 'Unlocked',
                );
              }}
            />
            {license?.allowed !== false && (
              <div className="empty-actions">
                <button
                  type="button"
                  className="btn primary lg"
                  onClick={() => void startCapture('region')}
                >
                  Capture region
                </button>
                <button
                  type="button"
                  className="btn lg"
                  onClick={() => void startCapture('scroll')}
                >
                  Scroll capture
                </button>
                <button
                  type="button"
                  className="btn lg"
                  onClick={() => void startCapture('gif')}
                >
                  GIF capture
                </button>
              </div>
            )}
            {!isElectron && (
              <p className="hint" style={{ color: '#b3261e' }}>
                Use the YOINK desktop window for capture (not the browser preview).
              </p>
            )}
          </div>
        ) : gifPlaying && lastGif ? (
          <GifPlayer
            key={lastGif.filePath}
            src={lastGif.dataUrl}
            title={lastGif.title}
            onStop={() => setGifPlaying(false)}
            onCopyGif={() => void onCopyGif()}
          />
        ) : (
          <div className="canvas-shell">
            <div className="canvas-stack">
              {pasteEdit && (
                <div className="paste-edit-banner" role="status">
                  Editing pasted image — marks stay editable when you{' '}
                  <strong>Exit paste</strong> (or Esc) and double-click
                  again later to resume.
                </div>
              )}
              <AnnotationCanvas
                image={image}
                annotations={annotations}
                setAnnotations={setAnnotations}
                settings={settings}
                selectedId={selectedId}
                selectedIds={selectedIds}
                onSelect={onSelectAnnotation}
                stageRef={stageRef}
                canvasBackground={prefs.canvasBackground}
                viewZoom={viewZoom}
                onViewZoomChange={setViewZoomClamped}
                fitToViewToken={fitToViewToken}
                onEnterPasteEdit={(id) => void enterPasteEdit(id)}
                pasteEditActive={!!pasteEdit}
                onStickerDrop={onStickerDrop}
                onStickerPlaceSize={(id, w, h) => void onStickerPlaceSize(id, w, h)}
                onRequestSelectTool={deactivateTools}
                onCrop={(rect) => void onCrop(rect)}
                onCut={(rect) => void onCut(rect)}
                onFillAt={(x, y) => void onFillAt(x, y)}
                onSampleStrokeAt={(x, y) => void onSampleStrokeAt(x, y)}
                onEraseStroke={(pts, w) => void onEraseStroke(pts, w)}
                onResizeImage={(w, h) => void onResizeImage(w, h)}
                onPixelPick={
                  optionsColorPick
                    ? (x, y) => {
                        const img = imageRef.current;
                        if (!img) {
                          finishOptionsColorPick(null);
                          return;
                        }
                        const { css, rgba } = sampleColorAt(img, x, y);
                        if (rgba.a < 250) {
                          setStatus(
                            'Click an opaque pixel — sampler reads exactly 1×1',
                          );
                          return;
                        }
                        finishOptionsColorPick(css);
                      }
                    : undefined
                }
                onMarqueeChange={setMarqueeRect}
                marqueeRect={marqueeRect}
                onHistoryCheckpoint={checkpoint}
                onImagePoint={(p) => {
                  lastImagePointRef.current = p;
                  if (editorClipboard.current) {
                    setStatus('Location set — Ctrl+V to paste here');
                  }
                }}
                onInteractionChange={(active) => {
                  interactingRef.current = active;
                  if (!active) scheduleAutosave();
                }}
              />
              <ImageSizeLabel
                width={image.width}
                height={image.height}
                disabled={busy}
                onCommit={(w, h) => void onResizeImage(w, h)}
              />
            </div>
            {lastGif && (
              <button
                type="button"
                className="gif-play-fab"
                onClick={() => setGifPlaying(true)}
                title="Play animated GIF"
              >
                <span className="gif-play-fab-icon" aria-hidden="true" />
                Play GIF
              </button>
            )}
          </div>
        )}
      </main>
      {!(gifPlaying && lastGif) && (
        <>
          <ToolBox
            presets={toolboxPresets}
            stickers={stickers}
            canAddPreset={canAddToolboxPreset}
            canSaveSticker={canSaveSticker}
            onAddPreset={() => void onAddToolboxPreset()}
            onUsePreset={onUseToolboxPreset}
            onRemovePreset={(id) => void onRemoveToolboxPreset(id)}
            onReorderPresets={(fromId, toId) =>
              void onReorderToolboxPresets(fromId, toId)
            }
            onSaveSticker={() => void onSaveSticker()}
            onPlaceSticker={onPlaceSticker}
            onRemoveSticker={(id) => void onRemoveSticker(id)}
            onReorderStickers={(fromId, toId) =>
              void onReorderStickers(fromId, toId)
            }
          />
          <ColorRail
            settings={settings}
            onChange={onSettingsChange}
          />
        </>
      )}
      </div>

      {isElectron && (
        <RecentHistory
          items={recent}
          activePath={docPath}
          highlightedPath={historyHighlightPath}
          disabled={busy}
          onHighlight={(filePath) => {
            if (busy) return;
            setHistoryHighlightPath(filePath);
            setStatus('History selected — Ctrl+C to copy · double-click to open');
          }}
          onOpen={(filePath) => {
            if (busy) return;
            setHelpOpen(false);
            setHistoryHighlightPath(filePath);
            openRecentPath(filePath);
          }}
          onDelete={(filePath) => {
            void deleteRecentPath(filePath);
          }}
        />
      )}

      {optionsOpen && (
        <OptionsDialog
          initial={optionsDraft ?? prefs}
          onClose={() => {
            setOptionsOpen(false);
            setOptionsDraft(null);
          }}
          onSave={async (next) => {
            await savePreferences(next);
            setOptionsDraft(null);
          }}
          canSampleFromImage={!!image}
          onSampleFromImage={beginOptionsColorPick}
        />
      )}
    </div>
  );
}
