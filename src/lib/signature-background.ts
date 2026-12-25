/**
 * Removes the paper behind a photographed or scanned signature, so only the ink is
 * placed on the document. Works on raw RGBA pixels, so the browser (for the preview)
 * and the server (for the stored image) produce the same result.
 *
 * Paper brightness is estimated per region, which copes with phone photos that are
 * lit unevenly. Each pixel's opacity follows how much darker it is than the paper
 * around it, and its colour is un-blended from the paper, so stroke edges stay smooth
 * instead of keeping a light fringe.
 */

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Share of pixels that must already be see-through for an image to be left as it is. */
const ALREADY_TRANSPARENT = 0.01;
/** Pixels at least this opaque count as ink when cropping. */
const INK_ALPHA = 24;

const luminance = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

function percentile(histogram: Uint32Array, total: number, fraction: number): number {
  const target = total * fraction;
  let seen = 0;
  for (let value = 0; value < histogram.length; value += 1) {
    seen += histogram[value];
    if (seen >= target) return value;
  }
  return histogram.length - 1;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}

/** True when the image already has a transparent background, e.g. an exported PNG. */
export function hasTransparency(data: ArrayLike<number>): boolean {
  const pixels = data.length / 4;
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) clear += 1;
  return clear / pixels > ALREADY_TRANSPARENT;
}

/**
 * Makes the background of an RGBA image transparent, in place. Returns false, changing
 * nothing, when the image already has transparency.
 */
export function removeBackground(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): boolean {
  if (width === 0 || height === 0 || hasTransparency(data)) return false;
  const pixels = width * height;
  const lum = new Float32Array(pixels);
  const histogram = new Uint32Array(256);
  for (let p = 0; p < pixels; p += 1) {
    const i = p * 4;
    const value = luminance(data[i], data[i + 1], data[i + 2]);
    lum[p] = value;
    histogram[Math.round(value)] += 1;
  }
  const ink = percentile(histogram, pixels, 0.01);
  const globalPaper = percentile(histogram, pixels, 0.75);

  // Paper colour, for un-blending: the average of the brightest pixels.
  const paperColor = [0, 0, 0];
  let paperCount = 0;
  for (let p = 0; p < pixels; p += 1) {
    if (lum[p] < globalPaper) continue;
    paperColor[0] += data[p * 4];
    paperColor[1] += data[p * 4 + 1];
    paperColor[2] += data[p * 4 + 2];
    paperCount += 1;
  }
  for (let c = 0; c < 3; c += 1) paperColor[c] /= Math.max(paperCount, 1);
  const paperColorLum = Math.max(luminance(paperColor[0], paperColor[1], paperColor[2]), 1);

  // Local paper brightness: a bright percentile per cell, interpolated between cells.
  const cell = Math.max(16, Math.round(Math.min(width, height) / 6));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const grid = new Float32Array(cols * rows);
  const cellHistogram = new Uint32Array(256);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      cellHistogram.fill(0);
      let count = 0;
      for (let y = row * cell; y < Math.min((row + 1) * cell, height); y += 1) {
        for (let x = col * cell; x < Math.min((col + 1) * cell, width); x += 1) {
          cellHistogram[Math.round(lum[y * width + x])] += 1;
          count += 1;
        }
      }
      grid[row * cols + col] = percentile(cellHistogram, count, 0.9);
    }
  }
  const sample = (col: number, row: number) =>
    grid[Math.min(Math.max(row, 0), rows - 1) * cols + Math.min(Math.max(col, 0), cols - 1)];

  for (let y = 0; y < height; y += 1) {
    const gy = (y + 0.5) / cell - 0.5;
    const row = Math.floor(gy);
    const fy = gy - row;
    for (let x = 0; x < width; x += 1) {
      const gx = (x + 0.5) / cell - 0.5;
      const col = Math.floor(gx);
      const fx = gx - col;
      const paper =
        (sample(col, row) * (1 - fx) + sample(col + 1, row) * fx) * (1 - fy) +
        (sample(col, row + 1) * (1 - fx) + sample(col + 1, row + 1) * fx) * fy;
      const p = y * width + x;
      const i = p * 4;
      const contrast = Math.max(paper - ink, 24);
      const alpha = smoothstep(0.12, 0.55, (paper - lum[p]) / contrast);
      if (alpha <= 0) {
        data[i + 3] = 0;
        continue;
      }
      // Un-blend from the local paper colour: colour = (seen - (1 - a) * paper) / a.
      const scale = paper / paperColorLum;
      for (let c = 0; c < 3; c += 1) {
        const background = Math.min(paperColor[c] * scale, 255);
        const value = (data[i + c] - (1 - alpha) * background) / alpha;
        data[i + c] = Math.min(Math.max(Math.round(value), 0), 255);
      }
      data[i + 3] = Math.round(alpha * 255);
    }
  }
  return true;
}

/** The smallest box around the visible ink, with some padding; null if there is none. */
export function inkBounds(
  data: ArrayLike<number>,
  width: number,
  height: number,
  padding = 8,
): Bounds | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] < INK_ALPHA) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const x = Math.max(minX - padding, 0);
  const y = Math.max(minY - padding, 0);
  return {
    x,
    y,
    width: Math.min(maxX + padding + 1, width) - x,
    height: Math.min(maxY + padding + 1, height) - y,
  };
}
