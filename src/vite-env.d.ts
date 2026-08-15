/// <reference types="vite/client" />

declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.txt?raw' {
  const src: string;
  export default src;
}

declare global {
  /** Chromium ImageDecoder — used to re-encode history GIFs for Teams paste. */
  interface ImageDecoderInit {
    data: BufferSource;
    type: string;
  }
  interface ImageDecodeResult {
    image: VideoFrame;
  }
  interface ImageTrack {
    frameCount: number;
  }
  interface ImageTrackList {
    ready: Promise<void>;
    selectedTrack: ImageTrack | null;
  }
  interface ImageDecoder {
    tracks: ImageTrackList;
    decode(options: { frameIndex: number }): Promise<ImageDecodeResult>;
    close(): void;
  }
  var ImageDecoder: {
    prototype: ImageDecoder;
    new (init: ImageDecoderInit): ImageDecoder;
  };
}

export type CaptureMode = 'region' | 'scroll' | 'gif';

export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type RegionSelectedPayload = {
  mode: CaptureMode;
  rect: Rect;
  /** Pre-cropped image from frozen overlay (fast path) */
  dataUrl?: string;
  width?: number;
  height?: number;
  /** Cross-monitor capture — stitch in renderer */
  multi?: boolean;
  parts?: Array<{
    dataUrl: string;
    x: number;
    y: number;
    destW: number;
    destH: number;
  }>;
};

export type LicenseStatus = {
  installCode: string;
  firstRunAt: string;
  trialDays: number;
  trialDaysLeft: number;
  trialEndsAt: string;
  licensedUntil: string | null;
  licenseValid: boolean;
  inTrial: boolean;
  allowed: boolean;
  state: 'trial' | 'licensed' | 'locked';
};

export type Sticker = {
  id: string;
  src: string;
  width: number;
  height: number;
  /** Last size used when placing — next drop/place uses these */
  placeWidth: number;
  placeHeight: number;
  createdAt: string;
};

export type AppPreferences = {
  /** 'clear' = checkered underlay; otherwise #rrggbb under the capture */
  canvasBackground: string;
  captureHotkey: string;
};

export type AncaGrabApi = {
  /** Open File / Edit / View / About under the custom title-bar menubar */
  popupAppMenu?: (menuId: 'File' | 'Edit' | 'View' | 'About') => Promise<{ ok: boolean }>;
  windowMinimize?: () => Promise<{ ok: boolean }>;
  windowMaximizeToggle?: () => Promise<{ ok: boolean; maximized?: boolean }>;
  windowClose?: () => Promise<{ ok: boolean }>;
  windowIsMaximized?: () => Promise<boolean>;
  onWindowMaximizeChange?: (cb: (maximized: boolean) => void) => () => void;
  getLicenseStatus: () => Promise<LicenseStatus>;
  activateLicense: (
    licenseKey: string,
  ) => Promise<{ ok: boolean; status?: LicenseStatus; error?: string }>;
  getEulaStatus: () => Promise<{ accepted: boolean }>;
  acceptEula: () => Promise<{ ok: boolean; version?: number; acceptedAt?: string; error?: string }>;
  onEulaRequired: (cb: () => void) => () => void;
  onLicenseRequired: (cb: (status: LicenseStatus) => void) => () => void;
  onOpenAbout: (cb: () => void) => () => void;
  onOpenOptions: (cb: () => void) => () => void;
  onFileNew: (cb: () => void) => () => void;
  onFileSaveSticker: (cb: () => void) => () => void;
  getPreferences: () => Promise<AppPreferences>;
  setPreferences: (
    patch: Partial<AppPreferences>,
  ) => Promise<{
    ok: boolean;
    preferences?: AppPreferences;
    error?: string;
    hotkeyOk?: boolean;
    hotkeyGlobalOk?: boolean;
    hotkeyHookOk?: boolean;
  }>;
  listStickers: () => Promise<Sticker[]>;
  addSticker: (payload: {
    src: string;
    width: number;
    height: number;
    placeWidth?: number;
    placeHeight?: number;
  }) => Promise<{ ok: boolean; sticker?: Sticker; stickers?: Sticker[]; error?: string }>;
  updateStickerPlaceSize: (payload: {
    id: string;
    placeWidth: number;
    placeHeight: number;
  }) => Promise<{ ok: boolean; stickers?: Sticker[]; error?: string }>;
  removeSticker: (
    id: string,
  ) => Promise<{ ok: boolean; stickers?: Sticker[]; error?: string }>;
  reorderStickers: (payload: {
    fromId: string;
    toId: string;
  }) => Promise<{ ok: boolean; stickers?: Sticker[]; error?: string }>;
  listToolboxPresets: () => Promise<import('./lib/toolboxPreset').ToolboxPreset[]>;
  addToolboxPreset: (payload: {
    label: string;
    preview: string;
    style: import('./lib/toolboxPreset').ToolboxStyle;
  }) => Promise<{
    ok: boolean;
    preset?: import('./lib/toolboxPreset').ToolboxPreset;
    presets?: import('./lib/toolboxPreset').ToolboxPreset[];
    error?: string;
  }>;
  removeToolboxPreset: (
    id: string,
  ) => Promise<{
    ok: boolean;
    presets?: import('./lib/toolboxPreset').ToolboxPreset[];
    error?: string;
  }>;
  reorderToolboxPresets: (payload: {
    fromId: string;
    toId: string;
  }) => Promise<{
    ok: boolean;
    presets?: import('./lib/toolboxPreset').ToolboxPreset[];
    error?: string;
  }>;
  setHotkeyAssignMode: (enabled: boolean) => Promise<{ ok: boolean }>;
  getDisplays: () => Promise<
    Array<{
      id: number;
      bounds: Rect;
      size: { width: number; height: number };
      scaleFactor: number;
      primary: boolean;
    }>
  >;
  captureScreen: (displayId: number) => Promise<{
    dataUrl: string;
    bounds: Rect;
    size: { width: number; height: number };
    scaleFactor: number;
  }>;
  captureRegion: (rect: Rect) => Promise<{
    dataUrl: string;
    width: number;
    height: number;
    rect: Rect;
  }>;
  prepareGifStream: (rect: Rect) => Promise<{
    sourceId: string;
    displayId: number;
    displayBounds: Rect;
    scaleFactor: number;
    streamSize: { width: number; height: number };
  }>;
  startRegionCapture: (mode: CaptureMode) => Promise<boolean>;
  onRegionSelected: (cb: (payload: RegionSelectedPayload) => void) => () => void;
  onHotkeyCapture: (cb: (mode: CaptureMode) => void) => () => void;
  cancelCapture: () => Promise<boolean>;
  hideForCapture: () => Promise<boolean>;
  showMain: () => Promise<boolean>;
  scrollWheel: (
    deltaY: number,
    point?: { x: number; y: number },
  ) => Promise<boolean>;
  clickScreen: (point: { x: number; y: number }) => Promise<boolean>;
  getYoinkImagesDir: () => Promise<string>;
  createYkPath: () => Promise<string>;
  createGifPath: () => Promise<string>;
  saveGif: (
    filePath: string,
    bytes: Uint8Array,
    /** First-frame PNG data URL for Recent history thumbs */
    previewDataUrl?: string,
  ) => Promise<{ ok: boolean; filePath?: string; fileUrl?: string; error?: string }>;
  gifProgress: (payload: {
    elapsedSec?: number;
    maxSeconds?: number;
    frameCount?: number;
    phase?: string;
  }) => Promise<boolean>;
  gifRecordingFinished: () => Promise<boolean>;
  stopGifCapture: () => Promise<boolean>;
  onGifStop: (cb: () => void) => () => void;
  listRecentYk: (limit?: number) => Promise<
    Array<{
      filePath: string;
      name: string;
      mtimeMs: number;
      thumb: string;
      kind?: 'yk' | 'gif';
    }>
  >;
  autosaveYk: (
    filePath: string,
    jsonText: string,
  ) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  readYk: (
    filePath: string,
  ) => Promise<{ ok: boolean; filePath?: string; jsonText?: string; error?: string }>;
  readCaptureImage: (
    filePath: string,
  ) => Promise<{
    ok: boolean;
    dataUrl?: string;
    width?: number;
    height?: number;
    error?: string;
  }>;
  readGif: (filePath: string) => Promise<{
    ok: boolean;
    filePath?: string;
    /** file:// URL for animated playback (preferred) */
    fileUrl?: string;
    /** Alias of fileUrl, or legacy data URL */
    dataUrl?: string;
    previewDataUrl?: string;
    error?: string;
  }>;
  openYkDialog: () => Promise<{
    ok: boolean;
    filePath?: string;
    jsonText?: string;
  }>;
  openYoinkImagesFolder: () => Promise<{ ok: boolean; dir?: string }>;
  getPendingOpenYk: () => Promise<string | null>;
  onOpenYk: (cb: (filePath: string) => void) => () => void;
  copyImage: (dataUrl: string) => Promise<boolean>;
  copyGif: (
    filePath: string,
  ) => Promise<{
    ok: boolean;
    filePath?: string;
    error?: string;
    note?: string;
    teamsOptimized?: boolean;
  }>;
  teamsGifExists: (
    gifPath: string,
  ) => Promise<{ ok: boolean; exists?: boolean; teamsPath?: string }>;
  deleteYoinkDoc: (
    filePath: string,
  ) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  sendOverlaySelection: (payload: RegionSelectedPayload) => void;
  sendOverlayCancel: () => void;
  sendOverlayDragStart: (payload: { mode: CaptureMode; x: number; y: number }) => void;
  sendOverlayDragMove: (payload: { x: number; y: number }) => void;
  sendOverlayDragEnd: (payload: { x: number; y: number }) => void;
  onOverlayDrag: (
    cb: (payload: { mode: CaptureMode; rect: Rect } | null) => void,
  ) => () => void;
};

declare global {
  interface Window {
    ancaGrab: AncaGrabApi;
  }
}

export {};
