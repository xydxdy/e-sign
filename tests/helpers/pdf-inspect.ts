import { getDocument, OPS, Util } from "pdfjs-dist/legacy/build/pdf.mjs";

export interface PlacedText {
  str: string;
  x: number;
  y: number;
}

export interface PlacedImage {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Reads a PDF back with an independent library, to verify what was actually drawn. */
export async function inspectPdf(bytes: Uint8Array) {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const texts: PlacedText[] = content.items
      .filter((item) => "str" in item && item.str.trim())
      .map((item) => {
        const t = item as { str: string; transform: number[] };
        return { str: t.str, x: t.transform[4], y: t.transform[5] };
      });
    const images: PlacedImage[] = [];
    const ops = await page.getOperatorList();
    const stack: number[][] = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    for (let i = 0; i < ops.fnArray.length; i += 1) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
      else if (fn === OPS.transform) ctm = Util.transform(ctm, args) as number[];
      else if (fn === OPS.paintImageXObject) {
        images.push({
          x: ctm[4],
          y: ctm[5],
          width: Math.hypot(ctm[0], ctm[1]),
          height: Math.hypot(ctm[2], ctm[3]),
        });
      }
    }
    pages.push({ number: n, width: viewport.width, height: viewport.height, texts, images });
  }
  await task.destroy();
  return pages;
}
