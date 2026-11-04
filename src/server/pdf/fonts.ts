import { readFileSync } from "node:fs";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import {
  beginText,
  degrees,
  endText,
  PDFHexString,
  popGraphicsState,
  pushGraphicsState,
  rotateAndSkewTextDegreesAndTranslate,
  setFillingColor,
  setFontAndSize,
  showText,
  type Color,
  type PDFDocument,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";

const FONT_FILES = [
  "noto-sans-latin-400-normal.ttf",
  "noto-sans-latin-ext-400-normal.ttf",
  "noto-sans-thai-thai-400-normal.ttf",
  "noto-sans-cyrillic-400-normal.ttf",
  "noto-sans-greek-400-normal.ttf",
] as const;

// pdf-lib maps ligature glyphs to the wrong text, which breaks PDF search and copy.
const FEATURES = { liga: false, clig: false };

/** Scripts that stack marks. pdf-lib ignores shaped positions, so these are drawn glyph by glyph. */
const POSITIONED_FACES = new Set<number>([FONT_FILES.indexOf("noto-sans-thai-thai-400-normal.ttf")]);

interface ShapedText {
  glyphs: { id: number }[];
  positions: { xAdvance: number; xOffset: number; yOffset: number }[];
}

interface FontFace {
  bytes: Uint8Array;
  unitsPerEm: number;
  hasGlyph(codePoint: number): boolean;
  layout(text: string): ShapedText;
}

let cachedFaces: FontFace[] | null = null;

function loadFaces(): FontFace[] {
  if (!cachedFaces) {
    const dir = join(process.cwd(), "assets/fonts");
    cachedFaces = FONT_FILES.map((file) => {
      const bytes = readFileSync(join(dir, file));
      const face = fontkit.create(bytes) as unknown as {
        unitsPerEm: number;
        hasGlyphForCodePoint(codePoint: number): boolean;
        layout(text: string, features: Record<string, boolean>): ShapedText;
      };
      return {
        bytes,
        unitsPerEm: face.unitsPerEm,
        hasGlyph: (cp: number) => face.hasGlyphForCodePoint(cp),
        layout: (text: string) => face.layout(text, FEATURES),
      };
    });
  }
  return cachedFaces;
}

export interface TextRun {
  text: string;
  font: PDFFont;
  faceIndex: number;
}

function runWidth(run: TextRun, size: number): number {
  if (!POSITIONED_FACES.has(run.faceIndex)) return run.font.widthOfTextAtSize(run.text, size);
  const face = loadFaces()[run.faceIndex];
  const units = face.layout(run.text).positions.reduce((sum, p) => sum + p.xAdvance, 0);
  return (units * size) / face.unitsPerEm;
}

/** Draws one run with its baseline at (x, y). Returns its width. */
export function drawRun(
  page: PDFPage,
  run: TextRun,
  options: { x: number; y: number; size: number; color: Color; rotate?: number },
): number {
  const { x, y, size, color, rotate = 0 } = options;
  if (!POSITIONED_FACES.has(run.faceIndex)) {
    page.drawText(run.text, {
      x,
      y,
      size,
      font: run.font,
      color,
      rotate: degrees(rotate),
    });
    return run.font.widthOfTextAtSize(run.text, size);
  }

  const face = loadFaces()[run.faceIndex];
  const { glyphs, positions } = face.layout(run.text);
  const scale = size / face.unitsPerEm;
  const radians = (rotate * Math.PI) / 180;
  const cos = Math.round(Math.cos(radians));
  const sin = Math.round(Math.sin(radians));
  const key = page.node.newFontDictionary(run.font.name, run.font.ref);
  const operators = [pushGraphicsState(), setFillingColor(color), beginText(), setFontAndSize(key, size)];
  let pen = 0;
  glyphs.forEach((glyph, index) => {
    const position = positions[index];
    const lx = pen + position.xOffset * scale;
    const ly = position.yOffset * scale;
    operators.push(
      rotateAndSkewTextDegreesAndTranslate(rotate, 0, 0, x + lx * cos - ly * sin, y + lx * sin + ly * cos),
      // Glyph IDs are stable because these fonts are embedded whole, without subsetting.
      showText(PDFHexString.of(glyph.id.toString(16).padStart(4, "0"))),
    );
    pen += position.xAdvance * scale;
  });
  operators.push(endText(), popGraphicsState());
  page.pushOperators(...operators);
  return pen;
}

/**
 * Standard PDF fonts only cover WinAnsi, which would throw on a Thai or Cyrillic
 * name. This embeds Noto faces on demand and splits text into per-font runs.
 * Scripts outside the bundled faces (such as CJK) render as "?" in typed values;
 * drawn and typed signatures are images, so they are unaffected.
 */
export class FontSet {
  private readonly embedded = new Map<number, PDFFont>();

  constructor(private readonly doc: PDFDocument) {
    doc.registerFontkit(fontkit);
  }

  private async embed(index: number): Promise<PDFFont> {
    let font = this.embedded.get(index);
    if (!font) {
      font = await this.doc.embedFont(loadFaces()[index].bytes, {
        subset: false,
        features: FEATURES,
      });
      this.embedded.set(index, font);
    }
    return font;
  }

  async runs(text: string): Promise<TextRun[]> {
    const faces = loadFaces();
    const runs: { text: string; face: number }[] = [];
    for (const char of text) {
      const cp = char.codePointAt(0)!;
      const previous = runs[runs.length - 1];
      let face = previous && faces[previous.face].hasGlyph(cp) ? previous.face : -1;
      if (face === -1) face = faces.findIndex((f) => f.hasGlyph(cp));
      const output = face === -1 ? "?" : char;
      if (face === -1) face = previous?.face ?? 0;
      if (previous && previous.face === face) previous.text += output;
      else runs.push({ text: output, face });
    }
    return Promise.all(
      runs.map(async (run) => ({
        text: run.text,
        font: await this.embed(run.face),
        faceIndex: run.face,
      })),
    );
  }

  async width(text: string, size: number): Promise<number> {
    const runs = await this.runs(text);
    return runs.reduce((sum, run) => sum + runWidth(run, size), 0);
  }
}

/** Breaks text to a width, preferring spaces and falling back to characters (for Thai). */
export async function wrapText(
  fonts: FontSet,
  text: string,
  size: number,
  maxWidth: number,
): Promise<string[]> {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let current = "";
    for (const token of paragraph.split(/(\s+)/)) {
      if (!token) continue;
      const candidate = current + token;
      if ((await fonts.width(candidate, size)) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current.trim()) lines.push(current.trimEnd());
      current = "";
      if (/^\s+$/.test(token)) continue;
      for (const char of token) {
        if (current && (await fonts.width(current + char, size)) > maxWidth) {
          lines.push(current);
          current = "";
        }
        current += char;
      }
    }
    lines.push(current.trimEnd());
  }
  return lines;
}
