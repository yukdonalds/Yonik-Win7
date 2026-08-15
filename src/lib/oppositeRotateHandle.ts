import Konva from 'konva';

type TrWithInternals = Konva.Transformer & {
  _handleMouseDown: (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => void;
  update: (...args: unknown[]) => void;
};

const cleanups = new WeakMap<Konva.Transformer, () => void>();

/**
 * Konva only has one rotate knob (above). Attach a matching knob on the
 * opposite side so a selection flush with the top edge stays rotatable.
 * Gestures are delegated to the built-in rotater logic.
 */
export function ensureOppositeRotateHandle(tr: Konva.Transformer): void {
  // react-konva may wipe manually added children on reconcile — reattach if missing
  if (cleanups.has(tr) && tr.findOne('.yoink-rotater-opp')) {
    tr.forceUpdate();
    return;
  }
  cleanups.get(tr)?.();

  const line = new Konva.Line({
    name: 'yoink-rotater-opp-line',
    stroke: 'rgb(0, 161, 255)',
    listening: false,
    perfectDrawEnabled: false,
  });
  const knob = new Konva.Rect({
    name: 'yoink-rotater-opp _anchor',
    fill: '#3b9eff',
    stroke: '#1a6fd4',
    draggable: true,
    dragDistance: 0,
  });

  tr.add(line);
  tr.add(knob);

  const sync = () => {
    if (!tr.getParent()) return;
    const enabled = tr.rotateEnabled();
    // Hide while the built-in rotater is active (opposite drag reuses it)
    const moving = Boolean(tr.getActiveAnchor());
    const show = enabled && !moving;
    line.visible(show && tr.rotateLineVisible());
    knob.visible(show);
    if (!show) return;

    const width = tr.width();
    const height = tr.height();
    const padding = tr.padding();
    const offset = tr.rotateAnchorOffset();
    const anchorSize = tr.anchorSize();
    const x = width / 2;
    const y = height + padding + offset;

    knob.setAttrs({
      width: anchorSize,
      height: anchorSize,
      offsetX: anchorSize / 2,
      offsetY: anchorSize / 2,
      x,
      y,
      cornerRadius: anchorSize / 2,
      strokeWidth: tr.anchorStrokeWidth(),
      hitStrokeWidth: Math.max(10, Math.round(anchorSize * 1.4)),
    });
    line.setAttrs({
      points: [width / 2, height + padding, x, y],
      stroke: tr.borderStroke() || 'rgb(0, 161, 255)',
      strokeWidth: tr.borderStrokeWidth(),
    });
    knob.moveToTop();
  };

  knob.on('dragstart', (e) => {
    knob.stopDrag();
    e.cancelBubble = true;
  });

  knob.on('mousedown touchstart', (e) => {
    e.cancelBubble = true;
    const rotater = tr.findOne('.rotater');
    const stage = tr.getStage();
    if (!rotater || !stage) return;
    const pp = stage.getPointerPosition();
    if (pp) rotater.setAbsolutePosition(pp);
    // Built-in rotate path keys off e.target name ("rotater")
    Object.defineProperty(e, 'target', { configurable: true, value: rotater });
    (tr as TrWithInternals)._handleMouseDown(e);
  });

  knob.on('mouseenter', () => {
    const stage = tr.getStage();
    if (stage?.content) {
      stage.content.style.cursor = tr.rotateAnchorCursor() || 'grab';
    }
  });
  knob.on('mouseout', () => {
    const stage = tr.getStage();
    if (stage?.content) stage.content.style.cursor = '';
  });

  const trHack = tr as TrWithInternals;
  const originalUpdate = trHack.update.bind(tr);
  trHack.update = (...args: unknown[]) => {
    originalUpdate(...args);
    sync();
  };

  tr.on('transformend.yoinkOppRot', () => sync());

  sync();

  cleanups.set(tr, () => {
    trHack.update = originalUpdate;
    tr.off('.yoinkOppRot');
    line.destroy();
    knob.destroy();
    cleanups.delete(tr);
  });
}

export function disposeOppositeRotateHandle(tr: Konva.Transformer): void {
  cleanups.get(tr)?.();
}
