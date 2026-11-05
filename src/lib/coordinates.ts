/**
 * Field geometry. Fields are stored as fractions (0..1) of the page *as displayed*
 * with a top-left origin, so they are independent of zoom and screen resolution.
 * `toPdfPlacement` converts them to PDF user space, whose origin is bottom-left
 * and which may be rotated or have a non-zero crop box.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export const MIN_FIELD_SIZE = 0.008;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Size of the page as a viewer shows it, in points. */
export function displayedSize(page: PageGeometry): { width: number; height: number } {
  const quarterTurn = normalizeRotation(page.rotation) % 180 !== 0;
  return quarterTurn
    ? { width: page.height, height: page.width }
    : { width: page.width, height: page.height };
}

export function normalizeRotation(rotation: number): number {
  return ((rotation % 360) + 360) % 360;
}

/** Keeps a rect inside the page, preserving its size where possible. */
export function clampRect(rect: Rect): Rect {
  const width = clamp(rect.width, MIN_FIELD_SIZE, 1);
  const height = clamp(rect.height, MIN_FIELD_SIZE, 1);
  return {
    width,
    height,
    x: clamp(rect.x, 0, 1 - width),
    y: clamp(rect.y, 0, 1 - height),
  };
}

/** Converts a pixel rectangle on a rendered page into page-relative coordinates. */
export function pixelsToRect(
  px: Rect,
  renderedWidth: number,
  renderedHeight: number,
): Rect {
  return clampRect({
    x: px.x / renderedWidth,
    y: px.y / renderedHeight,
    width: px.width / renderedWidth,
    height: px.height / renderedHeight,
  });
}

export function rectToPixels(
  rect: Rect,
  renderedWidth: number,
  renderedHeight: number,
): Rect {
  return {
    x: rect.x * renderedWidth,
    y: rect.y * renderedHeight,
    width: rect.width * renderedWidth,
    height: rect.height * renderedHeight,
  };
}

export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

/** Applies a drag of (dx, dy), in page fractions, to one resize handle. */
export function resizeRect(rect: Rect, handle: ResizeHandle, dx: number, dy: number): Rect {
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.width;
  let bottom = rect.y + rect.height;
  if (handle.includes("w")) left = clamp(left + dx, 0, right - MIN_FIELD_SIZE);
  if (handle.includes("e")) right = clamp(right + dx, left + MIN_FIELD_SIZE, 1);
  if (handle.includes("n")) top = clamp(top + dy, 0, bottom - MIN_FIELD_SIZE);
  if (handle.includes("s")) bottom = clamp(bottom + dy, top + MIN_FIELD_SIZE, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export interface PdfPlacement {
  /** The field's content origin (its displayed bottom-left corner) in user space. */
  x: number;
  y: number;
  /** Field size in points. */
  width: number;
  height: number;
  /** Counter-clockwise degrees that make drawn content upright on the displayed page. */
  rotate: number;
}

/** Maps a displayed point (u right, v down, in points) into PDF user space. */
export function displayedPointToPdf(
  page: PageGeometry,
  u: number,
  v: number,
): { x: number; y: number } {
  switch (normalizeRotation(page.rotation)) {
    case 90:
      return { x: page.x + v, y: page.y + u };
    case 180:
      return { x: page.x + page.width - u, y: page.y + v };
    case 270:
      return { x: page.x + page.width - v, y: page.y + page.height - u };
    default:
      return { x: page.x + u, y: page.y + page.height - v };
  }
}

export function toPdfPlacement(rect: Rect, page: PageGeometry): PdfPlacement {
  const size = displayedSize(page);
  const width = rect.width * size.width;
  const height = rect.height * size.height;
  const origin = displayedPointToPdf(
    page,
    rect.x * size.width,
    (rect.y + rect.height) * size.height,
  );
  return { ...origin, width, height, rotate: normalizeRotation(page.rotation) };
}

/** Converts an offset local to a placement (x right, y up) into user space. */
export function localToPdf(
  placement: PdfPlacement,
  lx: number,
  ly: number,
): { x: number; y: number } {
  const radians = (placement.rotate * Math.PI) / 180;
  const cos = Math.round(Math.cos(radians));
  const sin = Math.round(Math.sin(radians));
  return {
    x: placement.x + lx * cos - ly * sin,
    y: placement.y + lx * sin + ly * cos,
  };
}

/**
 * Where content starts inside a box of `boxWidth`, for the given alignment. Content too
 * wide for the box starts at the left padding, so its beginning is never cut off.
 */
export function alignedOffset(
  align: "left" | "center" | "right",
  boxWidth: number,
  contentWidth: number,
  padding: number,
): number {
  if (align === "left") return padding;
  const offset = align === "center" ? (boxWidth - contentWidth) / 2 : boxWidth - padding - contentWidth;
  return Math.max(padding, offset);
}
