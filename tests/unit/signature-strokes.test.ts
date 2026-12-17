import { describe, expect, it } from "vitest";
import { strokeBounds } from "@/lib/signature-strokes";

describe("strokeBounds", () => {
  it("is null with no strokes", () => {
    expect(strokeBounds([])).toBeNull();
  });

  it("covers every stroke, including parts drawn past the pad's edges", () => {
    const strokes = [[{ x: -20, y: 10 }, { x: 50, y: 30 }], [{ x: 60, y: 250 }]];
    expect(strokeBounds(strokes)).toEqual({ x: -24, y: 6, width: 88, height: 248 });
  });
});
