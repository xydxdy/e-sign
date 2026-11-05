import { describe, expect, it } from "vitest";
import {
  alignedOffset,
  clampRect,
  displayedSize,
  localToPdf,
  pixelsToRect,
  rectToPixels,
  resizeRect,
  toPdfPlacement,
  MIN_FIELD_SIZE,
} from "@/lib/coordinates";

const LETTER = { x: 0, y: 0, width: 612, height: 792, rotation: 0 };

describe("page-relative coordinates", () => {
  it("gives the same stored rect at any zoom level", () => {
    const px = { x: 122.4, y: 79.2, width: 183.6, height: 39.6 };
    const atOne = pixelsToRect(px, 612, 792);
    const atTwo = pixelsToRect(
      { x: px.x * 2, y: px.y * 2, width: px.width * 2, height: px.height * 2 },
      1224,
      1584,
    );
    const atHalf = pixelsToRect(
      { x: px.x / 2, y: px.y / 2, width: px.width / 2, height: px.height / 2 },
      306,
      396,
    );
    for (const key of ["x", "y", "width", "height"] as const) {
      expect(atTwo[key]).toBeCloseTo(atOne[key], 10);
      expect(atHalf[key]).toBeCloseTo(atOne[key], 10);
    }
    expect(atOne).toEqual({ x: 0.2, y: 0.1, width: 0.3, height: 0.05 });
  });

  it("round-trips through pixels", () => {
    const rect = { x: 0.25, y: 0.5, width: 0.1, height: 0.2 };
    expect(pixelsToRect(rectToPixels(rect, 800, 1000), 800, 1000)).toEqual(rect);
  });

  it("clamps a rect dragged off the page", () => {
    expect(clampRect({ x: 0.9, y: -0.2, width: 0.3, height: 0.1 })).toEqual({
      x: expect.closeTo(0.7),
      y: 0,
      width: 0.3,
      height: 0.1,
    });
  });

  it("resizes from a corner without leaving the page or inverting", () => {
    const rect = { x: 0.2, y: 0.2, width: 0.2, height: 0.2 };
    const grown = resizeRect(rect, "se", 0.1, 0.1);
    expect(grown.width).toBeCloseTo(0.3);
    expect(grown.x).toBe(0.2);
    const nw = resizeRect(rect, "nw", -0.5, -0.5);
    expect(nw.x).toBe(0);
    expect(nw.y).toBe(0);
    const inverted = resizeRect(rect, "e", -5, 0);
    expect(inverted.width).toBeCloseTo(MIN_FIELD_SIZE);
  });
});

describe("conversion to PDF user space", () => {
  const rect = { x: 0.1, y: 0.2, width: 0.3, height: 0.05 };

  it("flips the y axis on an unrotated page", () => {
    const placed = toPdfPlacement(rect, LETTER);
    expect(placed.x).toBeCloseTo(61.2);
    // top = 0.2 * 792 = 158.4, height = 39.6, so the bottom edge is 792 - 198 = 594.
    expect(placed.y).toBeCloseTo(594);
    expect(placed.width).toBeCloseTo(183.6);
    expect(placed.height).toBeCloseTo(39.6);
    expect(placed.rotate).toBe(0);
  });

  it("honours a crop box with a non-zero origin", () => {
    const placed = toPdfPlacement(rect, { x: 50, y: 100, width: 500, height: 600, rotation: 0 });
    expect(placed.x).toBeCloseTo(50 + 50);
    expect(placed.y).toBeCloseTo(100 + 600 - 150);
  });

  it("swaps width and height of a quarter-turned page", () => {
    expect(displayedSize({ ...LETTER, rotation: 90 })).toEqual({ width: 792, height: 612 });
    expect(displayedSize({ ...LETTER, rotation: 270 })).toEqual({ width: 792, height: 612 });
    expect(displayedSize({ ...LETTER, rotation: 180 })).toEqual({ width: 612, height: 792 });
  });

  // The displayed top-left corner of the page is a known point for each rotation.
  it.each([
    [0, { x: 0, y: 792 }],
    [90, { x: 0, y: 0 }],
    [180, { x: 612, y: 0 }],
    [270, { x: 612, y: 792 }],
  ])("maps the displayed top-left corner at rotation %i", (rotation, expected) => {
    const placed = toPdfPlacement(
      { x: 0, y: 0, width: 1e-9, height: 1e-9 },
      { ...LETTER, rotation },
    );
    expect(placed.x).toBeCloseTo(expected.x, 3);
    expect(placed.y).toBeCloseTo(expected.y, 3);
    expect(placed.rotate).toBe(rotation);
  });

  it("moves along the displayed x axis when drawing on a rotated page", () => {
    const placed = toPdfPlacement(rect, { ...LETTER, rotation: 90 });
    const start = localToPdf(placed, 0, 0);
    const right = localToPdf(placed, 10, 0);
    // Rotate 90: rightwards on screen is +y in user space.
    expect(right.x).toBeCloseTo(start.x);
    expect(right.y).toBeCloseTo(start.y + 10);
  });
});

describe("alignedOffset", () => {
  it("places content at the left, center, or right of the box", () => {
    expect(alignedOffset("left", 100, 40, 2)).toBe(2);
    expect(alignedOffset("center", 100, 40, 2)).toBe(30);
    expect(alignedOffset("right", 100, 40, 2)).toBe(58);
  });

  it("keeps the start of content that is too wide for the box", () => {
    expect(alignedOffset("center", 100, 140, 2)).toBe(2);
    expect(alignedOffset("right", 100, 140, 2)).toBe(2);
  });
});
