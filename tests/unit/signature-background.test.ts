import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { hasTransparency, inkBounds, removeBackground } from "@/lib/signature-background";
import { sanitizeSignatureImage } from "@/server/services/signing";

const W = 200;
const H = 80;

/** Off-white paper, darker towards the right like a badly lit photo, with a dark stroke. */
function photo(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const paper = 245 - Math.round((x / W) * 60); // 245 on the left, 185 on the right
      const ink = y >= 38 && y <= 42 && x >= 40 && x <= 180;
      data[i] = ink ? 20 : paper;
      data[i + 1] = ink ? 30 : paper - 3;
      data[i + 2] = ink ? 70 : paper - 10;
      data[i + 3] = 255;
    }
  }
  return data;
}

const alphaAt = (data: ArrayLike<number>, x: number, y: number) => data[(y * W + x) * 4 + 3];

describe("removeBackground", () => {
  it("makes paper transparent, including the darker, unevenly lit parts", () => {
    const data = photo();
    expect(removeBackground(data, W, H)).toBe(true);
    expect(alphaAt(data, 5, 5)).toBe(0);
    expect(alphaAt(data, 195, 75)).toBe(0); // the shadowed corner
    expect(alphaAt(data, 100, 40)).toBe(255);
    expect(alphaAt(data, 175, 40)).toBe(255); // ink on the shadowed side
  });

  it("keeps the ink's colour", () => {
    const data = photo();
    removeBackground(data, W, H);
    const i = (40 * W + 100) * 4;
    expect([data[i], data[i + 1], data[i + 2]]).toEqual([20, 30, 70]);
  });

  it("leaves images that already have a transparent background alone", () => {
    const data = photo();
    for (let i = 3; i < data.length / 2; i += 4) data[i] = 0;
    expect(hasTransparency(data)).toBe(true);
    const before = data.slice();
    expect(removeBackground(data, W, H)).toBe(false);
    expect(data).toEqual(before);
  });
});

describe("inkBounds", () => {
  it("crops to the ink with padding", () => {
    const data = photo();
    removeBackground(data, W, H);
    expect(inkBounds(data, W, H, 4)).toEqual({ x: 36, y: 34, width: 149, height: 13 });
  });

  it("is null for a blank page", () => {
    const data = new Uint8ClampedArray(W * H * 4).fill(240);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    removeBackground(data, W, H);
    expect(inkBounds(data, W, H)).toBeNull();
  });
});

describe("sanitizeSignatureImage", () => {
  const jpeg = () =>
    sharp(Buffer.from(photo()), { raw: { width: W, height: H, channels: 4 } }).jpeg().toBuffer();

  it("returns a transparent PNG cropped to the ink for uploads", async () => {
    const png = await sanitizeSignatureImage(await jpeg(), { removeBackground: true });
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    expect(info.width).toBeLessThan(W);
    expect(info.height).toBeLessThan(30);
    expect(data[3]).toBe(0); // top-left corner is see-through
  });

  it("rejects an upload with no signature in it", async () => {
    const blank = await sharp({ create: { width: 100, height: 50, channels: 3, background: "#f4f4f0" } })
      .png()
      .toBuffer();
    await expect(sanitizeSignatureImage(blank, { removeBackground: true })).rejects.toThrow(
      "No signature could be found",
    );
  });

  it("keeps drawn and typed signatures as they are", async () => {
    const png = await sanitizeSignatureImage(await jpeg());
    const info = await sharp(png).metadata();
    expect([info.width, info.height]).toEqual([W, H]);
  });
});
