/** Geometry and drawing for hand-drawn signatures, in CSS pixels relative to the pad. */
export interface Point {
  x: number;
  y: number;
}
export type Stroke = Point[];

export const PEN_WIDTH = 2.4;
const EXPORT_PADDING = 4;

type Context = Pick<
  CanvasRenderingContext2D,
  "beginPath" | "arc" | "fill" | "moveTo" | "quadraticCurveTo" | "stroke"
>;

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Draws the part of a stroke that ends at `index`, so it can be painted as it is drawn. */
export function drawStrokePoint(ctx: Context, stroke: Stroke, index: number) {
  const point = stroke[index];
  ctx.beginPath();
  if (index === 0) {
    ctx.arc(point.x, point.y, PEN_WIDTH / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const previous = stroke[index - 1];
  const start = index === 1 ? previous : midpoint(stroke[index - 2], previous);
  const end = midpoint(previous, point);
  ctx.moveTo(start.x, start.y);
  ctx.quadraticCurveTo(previous.x, previous.y, end.x, end.y);
  ctx.stroke();
}

/**
 * The padded area covering all strokes, or null if there are none. The pointer stays
 * captured when it leaves the pad, so this can extend past the pad on any side.
 */
export function strokeBounds(strokes: Stroke[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { x, y } of strokes.flat()) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (minX === Infinity) return null;
  return {
    x: minX - EXPORT_PADDING,
    y: minY - EXPORT_PADDING,
    width: maxX - minX + EXPORT_PADDING * 2,
    height: maxY - minY + EXPORT_PADDING * 2,
  };
}
