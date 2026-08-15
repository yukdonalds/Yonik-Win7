import { loadImage } from './stitch';

/**
 * Punch transparent holes along a freehand path (round brush).
 * `strokeWidth` is the brush diameter in image pixels.
 */
export async function eraseBrushStroke(
  image: HTMLImageElement,
  points: number[],
  strokeWidth: number,
): Promise<HTMLImageElement> {
  if (points.length < 2) return image;

  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return image;

  ctx.drawImage(image, 0, 0);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.strokeStyle = '#000';
  ctx.fillStyle = '#000';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const diameter = Math.max(0.5, strokeWidth);
  ctx.lineWidth = diameter;

  if (points.length < 4) {
    ctx.beginPath();
    ctx.arc(points[0]!, points[1]!, diameter / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(points[0]!, points[1]!);
    for (let i = 2; i < points.length; i += 2) {
      ctx.lineTo(points[i]!, points[i + 1]!);
    }
    ctx.stroke();
  }

  return loadImage(canvas.toDataURL('image/png'));
}
