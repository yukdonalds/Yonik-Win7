import { useRef, useState } from 'react';
import type { Sticker } from '../vite-env';
import { YOINK_STICKER_MIME } from './ColorRail';
import type { ToolboxPreset } from '../lib/toolboxPreset';

/** In-panel reorder (not canvas place). */
const YOINK_STICKER_REORDER_MIME = 'application/x-yoink-sticker-reorder';
const YOINK_TOOLBOX_REORDER_MIME = 'application/x-yoink-toolbox-reorder';

type Props = {
  presets: ToolboxPreset[];
  stickers: Sticker[];
  canAddPreset: boolean;
  canSaveSticker: boolean;
  onAddPreset?: () => void;
  onUsePreset?: (preset: ToolboxPreset) => void;
  onRemovePreset?: (id: string) => void;
  onReorderPresets?: (fromId: string, toId: string) => void;
  onSaveSticker?: () => void;
  onPlaceSticker?: (sticker: Sticker, at?: { x: number; y: number }) => void;
  onRemoveSticker?: (id: string) => void;
  onReorderStickers?: (fromId: string, toId: string) => void;
};

function reorderListLocally<T extends { id: string }>(
  list: T[],
  fromId: string,
  toId: string,
): T[] {
  const from = list.findIndex((i) => i.id === fromId);
  const to = list.findIndex((i) => i.id === toId);
  if (from < 0 || to < 0 || from === to) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** Left rail — Tool Box style presets (top) + Stickers (lower left). */
export function ToolBox({
  presets,
  stickers,
  canAddPreset,
  canSaveSticker,
  onAddPreset,
  onUsePreset,
  onRemovePreset,
  onReorderPresets,
  onSaveSticker,
  onPlaceSticker,
  onRemoveSticker,
  onReorderStickers,
}: Props) {
  const [presetOverId, setPresetOverId] = useState<string | null>(null);
  const [stickerOverId, setStickerOverId] = useState<string | null>(null);
  const [draggingPresetId, setDraggingPresetId] = useState<string | null>(null);
  const [draggingStickerId, setDraggingStickerId] = useState<string | null>(
    null,
  );
  const suppressPresetClick = useRef(false);
  const suppressStickerClick = useRef(false);

  return (
    <aside className="left-rail" aria-label="Tool Box and Stickers">
      <section className="color-panel toolbox-panel" aria-label="Tool Box">
        <header className="color-panel-head">
          <h2>Tool Box</h2>
          <button
            type="button"
            className="btn tool sticker-save-btn"
            disabled={!canAddPreset || !onAddPreset}
            title={
              canAddPreset
                ? 'Save the selected item’s look (colour, thickness, text…) to Tool Box'
                : 'Select a shape, line, note, or text first'
            }
            onClick={() => onAddPreset?.()}
          >
            Add
          </button>
        </header>
        {presets.length === 0 ? (
          <p className="sticker-empty">
            Select geometry and press Tool Box to save its look for reuse
          </p>
        ) : (
          <div
            className="sticker-grid toolbox-preset-grid"
            role="list"
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setPresetOverId(null);
              }
            }}
          >
            {presets.map((p) => (
              <div
                key={p.id}
                className={`sticker-tile toolbox-preset-tile${
                  draggingPresetId === p.id ? ' is-dragging' : ''
                }${presetOverId === p.id ? ' reorder-over' : ''}`}
                role="listitem"
                onDragOver={(e) => {
                  const types = Array.from(e.dataTransfer.types);
                  if (!types.includes(YOINK_TOOLBOX_REORDER_MIME)) {
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (presetOverId !== p.id) setPresetOverId(p.id);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const fromId = e.dataTransfer.getData(
                    YOINK_TOOLBOX_REORDER_MIME,
                  );
                  setPresetOverId(null);
                  if (!fromId || fromId === p.id || !onReorderPresets) return;
                  onReorderPresets(fromId, p.id);
                }}
              >
                <button
                  type="button"
                  className="sticker-thumb"
                  title={`${p.label} — click to use · drag to reorder`}
                  draggable={Boolean(onReorderPresets)}
                  onDragStart={(e) => {
                    if (!onReorderPresets) return;
                    e.dataTransfer.setData(YOINK_TOOLBOX_REORDER_MIME, p.id);
                    e.dataTransfer.effectAllowed = 'move';
                    setDraggingPresetId(p.id);
                    suppressPresetClick.current = false;
                  }}
                  onDragEnd={() => {
                    setDraggingPresetId(null);
                    setPresetOverId(null);
                    suppressPresetClick.current = true;
                  }}
                  onClick={() => {
                    if (suppressPresetClick.current) {
                      suppressPresetClick.current = false;
                      return;
                    }
                    onUsePreset?.(p);
                  }}
                >
                  <img src={p.preview} alt="" draggable={false} />
                </button>
                <span className="toolbox-preset-label">{p.label}</span>
                {onRemovePreset && (
                  <button
                    type="button"
                    className="sticker-remove"
                    title="Remove from Tool Box"
                    aria-label="Remove from Tool Box"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemovePreset(p.id);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section
        className="color-panel color-panel-stickers stickers-panel-left"
        aria-label="Stickers"
      >
        <header className="color-panel-head">
          <h2>Stickers</h2>
          <button
            type="button"
            className="btn tool sticker-save-btn"
            disabled={!canSaveSticker || !onSaveSticker}
            title={
              canSaveSticker
                ? 'Save the current selection or marquee as a sticker'
                : 'Select a region (Select tool) or a pasted image first'
            }
            onClick={() => onSaveSticker?.()}
          >
            Save
          </button>
        </header>
        {stickers.length === 0 ? (
          <p className="sticker-empty">
            Save screen caps here — drag onto the canvas to place
          </p>
        ) : (
          <div
            className="sticker-grid"
            role="list"
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setStickerOverId(null);
              }
            }}
          >
            {stickers.map((s) => (
              <div
                key={s.id}
                className={`sticker-tile${
                  draggingStickerId === s.id ? ' is-dragging' : ''
                }${stickerOverId === s.id ? ' reorder-over' : ''}`}
                role="listitem"
                onDragOver={(e) => {
                  const types = Array.from(e.dataTransfer.types);
                  if (!types.includes(YOINK_STICKER_REORDER_MIME)) {
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (stickerOverId !== s.id) setStickerOverId(s.id);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const fromId = e.dataTransfer.getData(
                    YOINK_STICKER_REORDER_MIME,
                  );
                  setStickerOverId(null);
                  if (!fromId || fromId === s.id || !onReorderStickers) return;
                  onReorderStickers(fromId, s.id);
                }}
              >
                <button
                  type="button"
                  className="sticker-thumb"
                  title={`Drag onto canvas to place · drag onto another sticker to reorder (${s.placeWidth ?? s.width}×${s.placeHeight ?? s.height})`}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(YOINK_STICKER_MIME, s.id);
                    e.dataTransfer.setData(YOINK_STICKER_REORDER_MIME, s.id);
                    e.dataTransfer.setData('text/plain', s.id);
                    e.dataTransfer.effectAllowed = 'copyMove';
                    setDraggingStickerId(s.id);
                    suppressStickerClick.current = false;
                  }}
                  onDragEnd={() => {
                    setDraggingStickerId(null);
                    setStickerOverId(null);
                    suppressStickerClick.current = true;
                  }}
                  onClick={() => {
                    if (suppressStickerClick.current) {
                      suppressStickerClick.current = false;
                      return;
                    }
                    onPlaceSticker?.(s);
                  }}
                >
                  <img src={s.src} alt="" draggable={false} />
                </button>
                {onRemoveSticker && (
                  <button
                    type="button"
                    className="sticker-remove"
                    title="Remove sticker"
                    aria-label="Remove sticker"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveSticker(s.id);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </aside>
  );
}

export { reorderListLocally };
