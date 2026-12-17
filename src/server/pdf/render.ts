import { PDFDocument, PDFPage, degrees, rgb } from "pdf-lib";
import {
  alignedOffset,
  localToPdf,
  toPdfPlacement,
  type PageGeometry,
  type PdfPlacement,
} from "@/lib/coordinates";
import {
  DEFAULT_CHECK_STYLE,
  DEFAULT_FONT_SIZE,
  formatDate,
  type AttachmentValue,
  type CheckStyle,
  type FieldConfig,
  type FieldKind,
  type SignatureValue,
  type TextAlign,
} from "@/lib/fields";
import { drawRun, FontSet, wrapText } from "./fonts";

const INK = rgb(0.05, 0.09, 0.22);
const STAMP_INK = rgb(0.72, 0.11, 0.11);
const LINE_HEIGHT = 1.25;
const PADDING = 2;
const MIN_FONT_SIZE = 5;

export interface RenderField {
  id: string;
  pageNumber: number;
  fieldType: FieldKind;
  x: number;
  y: number;
  width: number;
  height: number;
  configuration: FieldConfig;
  value: unknown;
  partyName: string;
  signedAt: Date | null;
}

export function pageGeometry(page: PDFPage): PageGeometry {
  const rotation = page.getRotation().angle;
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  // Viewers clip the crop box to the media box, and ignore it if they don't overlap.
  const x = Math.max(crop.x, media.x);
  const y = Math.max(crop.y, media.y);
  const width = Math.min(crop.x + crop.width, media.x + media.width) - x;
  const height = Math.min(crop.y + crop.height, media.y + media.height) - y;
  if (width <= 0 || height <= 0) return { ...media, rotation };
  return { x, y, width, height, rotation };
}

/** Reads each page's geometry, as the browser's pdf.js viewport will display it. */
export function readPages(doc: PDFDocument): PageGeometry[] {
  return doc.getPages().map(pageGeometry);
}

class FieldPainter {
  constructor(
    private readonly page: PDFPage,
    private readonly placement: PdfPlacement,
    private readonly fonts: FontSet,
  ) {}

  /** Draws text with its baseline at local (lx, ly), measured from the field's bottom-left. */
  async text(text: string, lx: number, ly: number, size: number, color = INK) {
    let cursor = lx;
    for (const run of await this.fonts.runs(text)) {
      const at = localToPdf(this.placement, cursor, ly);
      cursor += drawRun(this.page, run, { ...at, size, color, rotate: this.placement.rotate });
    }
  }

  line(x1: number, y1: number, x2: number, y2: number, thickness: number, color = INK) {
    this.page.drawLine({
      start: localToPdf(this.placement, x1, y1),
      end: localToPdf(this.placement, x2, y2),
      thickness,
      color,
    });
  }

  circle(cx: number, cy: number, radius: number, filled: boolean) {
    const at = localToPdf(this.placement, cx, cy);
    this.page.drawCircle({
      x: at.x,
      y: at.y,
      size: radius,
      borderColor: INK,
      borderWidth: Math.max(0.6, radius * 0.14),
      color: filled ? INK : undefined,
    });
  }

  /** Draws an image scaled to fit the field, centered and keeping its aspect ratio. */
  async image(bytes: Uint8Array) {
    const doc = this.page.doc;
    const image = await doc.embedPng(bytes);
    const { width: boxW, height: boxH } = this.placement;
    const scale = Math.min(boxW / image.width, boxH / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    const at = localToPdf(this.placement, (boxW - width) / 2, (boxH - height) / 2);
    this.page.drawImage(image, {
      x: at.x,
      y: at.y,
      width,
      height,
      rotate: degrees(this.placement.rotate),
    });
  }

  /** Largest size up to `preferred` at which the single line fits the field. */
  async fitSingleLine(text: string, preferred: number): Promise<number> {
    const { width, height } = this.placement;
    let size = Math.min(preferred, height / LINE_HEIGHT);
    const available = Math.max(1, width - PADDING * 2);
    const measured = await this.fonts.width(text, size);
    if (measured > available) size = (size * available) / measured;
    return Math.max(size, MIN_FONT_SIZE);
  }

  async singleLine(text: string, preferred: number, align: TextAlign = "left") {
    const size = await this.fitSingleLine(text, preferred);
    // Noto's cap height is about 0.71em; this visually centers the line in the box.
    const baseline = (this.placement.height - size * 0.71) / 2;
    const textWidth = await this.fonts.width(text, size);
    await this.text(text, alignedOffset(align, this.placement.width, textWidth, PADDING), baseline, size);
  }

  async multiLine(text: string, preferred: number, align: TextAlign = "left") {
    const { width, height } = this.placement;
    const available = Math.max(1, width - PADDING * 2);
    let size = preferred;
    let lines = await wrapText(this.fonts, text, size, available);
    while (size > MIN_FONT_SIZE && lines.length * size * LINE_HEIGHT > height - PADDING) {
      size = Math.max(MIN_FONT_SIZE, size - 0.5);
      lines = await wrapText(this.fonts, text, size, available);
    }
    let baseline = height - PADDING - size;
    for (const line of lines) {
      if (baseline < 0) break;
      const lineWidth = await this.fonts.width(line, size);
      await this.text(line, alignedOffset(align, width, lineWidth, PADDING), baseline, size);
      baseline -= size * LINE_HEIGHT;
    }
  }

  checkbox(checked: boolean, style: CheckStyle) {
    const { width, height } = this.placement;
    const side = Math.min(width, height);
    const left = (width - side) / 2;
    const bottom = (height - side) / 2;
    const stroke = Math.max(0.6, side * 0.06);
    if (style === "box") {
      this.line(left, bottom, left + side, bottom, stroke);
      this.line(left + side, bottom, left + side, bottom + side, stroke);
      this.line(left + side, bottom + side, left, bottom + side, stroke);
      this.line(left, bottom + side, left, bottom, stroke);
    }
    if (checked) {
      const check = Math.max(1, side * 0.13);
      this.line(left + side * 0.2, bottom + side * 0.5, left + side * 0.42, bottom + side * 0.24, check);
      this.line(left + side * 0.42, bottom + side * 0.24, left + side * 0.82, bottom + side * 0.78, check);
    }
  }

  async radio(options: string[], selected: string, preferred: number) {
    const { height } = this.placement;
    const rowHeight = height / options.length;
    const size = Math.min(preferred, rowHeight * 0.72);
    const radius = Math.min(rowHeight * 0.3, 6);
    for (const [index, option] of options.entries()) {
      const center = height - rowHeight * (index + 0.5);
      this.circle(radius + PADDING, center, radius, false);
      if (option === selected) this.circle(radius + PADDING, center, radius * 0.5, true);
      await this.text(option, radius * 2 + PADDING * 3, center - size * 0.35, size);
    }
  }

  async stamp(text: string, partyName: string, date: string) {
    const { width, height } = this.placement;
    const inset = 1;
    const stroke = 1.4;
    this.line(inset, inset, width - inset, inset, stroke, STAMP_INK);
    this.line(width - inset, inset, width - inset, height - inset, stroke, STAMP_INK);
    this.line(width - inset, height - inset, inset, height - inset, stroke, STAMP_INK);
    this.line(inset, height - inset, inset, inset, stroke, STAMP_INK);
    const titleSize = Math.min(height * 0.36, await this.fitCentered(text, height * 0.36));
    const titleWidth = await this.fonts.width(text, titleSize);
    await this.text(text, (width - titleWidth) / 2, height * 0.56, titleSize, STAMP_INK);
    const detail = [partyName, date].filter(Boolean).join(" · ");
    const detailSize = await this.fitCentered(detail, height * 0.17);
    const detailWidth = await this.fonts.width(detail, detailSize);
    await this.text(detail, (width - detailWidth) / 2, height * 0.2, detailSize, STAMP_INK);
  }

  private async fitCentered(text: string, preferred: number): Promise<number> {
    const available = this.placement.width - 8;
    const measured = await this.fonts.width(text, preferred);
    return measured > available ? (preferred * available) / measured : preferred;
  }
}

async function paintField(
  page: PDFPage,
  field: RenderField,
  fonts: FontSet,
  loadFile: (fileId: string) => Promise<Uint8Array>,
) {
  const { value, configuration: config } = field;
  const placement = toPdfPlacement(field, pageGeometry(page));
  const painter = new FieldPainter(page, placement, fonts);
  const fontSize = config.fontSize ?? DEFAULT_FONT_SIZE;

  switch (field.fieldType) {
    case "signature":
    case "initials":
      if (value) await painter.image(await loadFile((value as SignatureValue).fileId));
      return;
    case "checkbox":
      painter.checkbox(value === true, config.checkStyle ?? DEFAULT_CHECK_STYLE);
      return;
    case "radio":
      if (value) await painter.radio(config.options ?? [], value as string, fontSize);
      return;
    case "textarea":
      if (value) await painter.multiLine(value as string, fontSize, config.textAlign);
      return;
    case "attachment":
      if (value) {
        await painter.singleLine(`Attached: ${(value as AttachmentValue).fileName}`, fontSize);
      }
      return;
    case "stamp":
      if (value) {
        await painter.stamp(
          config.stampText || "APPROVED",
          field.partyName,
          field.signedAt?.toISOString().slice(0, 10) ?? "",
        );
      }
      return;
    default:
      if (value !== null && value !== undefined && value !== "") {
        const text =
          field.fieldType === "date" ? formatDate(String(value), config.dateFormat) : String(value);
        await painter.singleLine(text, fontSize, config.textAlign);
      }
  }
}

/** Draws every completed field onto the original pages; page sizes are not altered. */
export async function stampFields(
  original: Uint8Array,
  fields: RenderField[],
  loadFile: (fileId: string) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(original);
  const fonts = new FontSet(doc);
  const pages = doc.getPages();
  for (const field of fields) {
    const page = pages[field.pageNumber - 1];
    if (!page) throw new Error(`Field ${field.id} targets missing page ${field.pageNumber}`);
    await paintField(page, field, fonts, loadFile);
  }
  return doc.save();
}
