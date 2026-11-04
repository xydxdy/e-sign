import { PDFDocument, rgb, type PDFPage } from "pdf-lib";
import { drawRun, FontSet, wrapText } from "./fonts";

export interface CertificateParty {
  name: string;
  email: string | null;
  role: string;
  status: string;
  signedAt: Date | null;
  consentAt: Date | null;
  assuranceLevel: string;
  signatureMethods: string[];
  ipAddress: string | null;
}

export interface CertificateData {
  documentId: string;
  title: string;
  version: number;
  owner: { name: string; email: string };
  completedAt: Date;
  originalSha256: string;
  signedContentSha256: string;
  parties: CertificateParty[];
  events: { timestamp: Date; label: string; actor: string | null; ipAddress: string | null }[];
}

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 48;
const INK = rgb(0.09, 0.09, 0.11);
const MUTED = rgb(0.42, 0.42, 0.47);
const RULE = rgb(0.86, 0.86, 0.88);

const utc = (date: Date) => `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;

const NOTICE =
  "This certificate records the electronic signing process. The SHA-256 values let anyone " +
  "detect later changes to the file; they are an integrity record, not a certificate-based " +
  "(PKI) digital signature, and a visual signature alone does not prove a signer's identity. " +
  "Assurance levels: L1 means access to the invitation link; L2 means the signer also entered " +
  "a one-time code sent to the invited email address.";

class Writer {
  private page!: PDFPage;
  private cursor = 0;
  pageCount = 0;

  constructor(
    private readonly doc: PDFDocument,
    private readonly fonts: FontSet,
  ) {
    this.addPage();
  }

  private addPage() {
    this.page = this.doc.addPage([A4.width, A4.height]);
    this.cursor = A4.height - MARGIN;
    this.pageCount += 1;
  }

  private ensure(height: number) {
    if (this.cursor - height < MARGIN) this.addPage();
  }

  async line(
    text: string,
    options: { size?: number; color?: typeof INK; indent?: number; gap?: number } = {},
  ) {
    const size = options.size ?? 9.5;
    const indent = options.indent ?? 0;
    const width = A4.width - MARGIN * 2 - indent;
    for (const wrapped of await wrapText(this.fonts, text, size, width)) {
      this.ensure(size * 1.4);
      let x = MARGIN + indent;
      for (const run of await this.fonts.runs(wrapped)) {
        x += drawRun(this.page, run, {
          x,
          y: this.cursor - size,
          size,
          color: options.color ?? INK,
        });
      }
      this.cursor -= size * 1.4;
    }
    this.cursor -= options.gap ?? 0;
  }

  async heading(text: string) {
    this.ensure(44);
    this.cursor -= 12;
    await this.line(text, { size: 11.5, gap: 3 });
    this.page.drawLine({
      start: { x: MARGIN, y: this.cursor },
      end: { x: A4.width - MARGIN, y: this.cursor },
      thickness: 0.7,
      color: RULE,
    });
    this.cursor -= 7;
  }

  async pair(label: string, value: string) {
    await this.line(label, { size: 8, color: MUTED });
    await this.line(value, { gap: 4 });
  }
}

/** Appends the completion certificate after the signed pages. */
export async function appendCertificate(
  stamped: Uint8Array,
  data: CertificateData,
): Promise<{ bytes: Uint8Array; certificatePageCount: number }> {
  const doc = await PDFDocument.load(stamped);
  const fonts = new FontSet(doc);
  const writer = new Writer(doc, fonts);

  await writer.line("Certificate of Completion", { size: 19, gap: 10 });
  await writer.pair("Document", data.title);
  await writer.pair("Document ID", `${data.documentId} (version ${data.version})`);
  await writer.pair("Sent by", `${data.owner.name} <${data.owner.email}>`);
  await writer.pair("Completed", utc(data.completedAt));

  await writer.heading("Integrity");
  await writer.pair("SHA-256 of the original PDF", data.originalSha256);
  await writer.pair(
    "SHA-256 of the signed pages, before this certificate was added",
    data.signedContentSha256,
  );
  await writer.line(
    "The SHA-256 of this complete file is recorded by the application at finalization.",
    { size: 8, color: MUTED },
  );

  await writer.heading("Signing parties");
  for (const party of data.parties) {
    await writer.line(`${party.role}: ${party.name}`, { size: 10.5 });
    const details = [
      party.email,
      `Status: ${party.status}`,
      party.signedAt ? `Signed: ${utc(party.signedAt)}` : null,
      party.consentAt ? `Consent recorded: ${utc(party.consentAt)}` : null,
      party.signatureMethods.length ? `Method: ${party.signatureMethods.join(", ")}` : null,
      `Assurance: ${party.assuranceLevel}`,
      party.ipAddress ? `IP: ${party.ipAddress}` : null,
    ].filter(Boolean);
    await writer.line(details.join("  ·  "), { size: 8.5, color: MUTED, gap: 7 });
  }

  await writer.heading("Audit history");
  for (const event of data.events) {
    const suffix = [event.actor, event.ipAddress].filter(Boolean).join(" · ");
    await writer.line(
      `${utc(event.timestamp)}   ${event.label}${suffix ? `  (${suffix})` : ""}`,
      { size: 8.5, gap: 1 },
    );
  }

  await writer.heading("About this certificate");
  await writer.line(NOTICE, { size: 8.5, color: MUTED });

  return { bytes: await doc.save(), certificatePageCount: writer.pageCount };
}
