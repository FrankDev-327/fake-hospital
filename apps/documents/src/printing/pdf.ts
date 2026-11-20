import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';

const require = createRequire(import.meta.url);
/** DejaVu Sans: the PDF base fonts can't show č, ć, đ (Croatian names and words). */
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const FONT_BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

export interface PatientHeader {
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  mrn: string;
  oib: string | null;
}

export interface PdfMeta {
  title: string;
  documentId: string;
  patient: PatientHeader;
}

/** Small layout helpers so every template looks the same. */
export class PdfWriter {
  constructor(readonly doc: PDFKit.PDFDocument) {}

  heading(text: string) {
    this.doc
      .moveDown(0.8)
      .font('bold')
      .fontSize(12)
      .text(text)
      .moveDown(0.3)
      .font('regular')
      .fontSize(10);
    return this;
  }

  /** "Label: value" lines, skipping empty values. */
  fields(rows: [string, string | number | null | undefined][]) {
    for (const [label, value] of rows) {
      if (value === null || value === undefined || value === '') continue;
      this.doc
        .font('bold')
        .text(`${label}: `, { continued: true })
        .font('regular')
        .text(String(value));
    }
    return this;
  }

  paragraph(text: string) {
    this.doc.font('regular').fontSize(10).text(text, { align: 'left' });
    return this;
  }

  /** Simple table: fixed column widths (fractions of the page width). */
  table(columns: { title: string; width: number }[], rows: string[][]) {
    const left = this.doc.page.margins.left;
    const usable = this.doc.page.width - left - this.doc.page.margins.right;
    const row = (cells: string[], bold: boolean) => {
      const y = this.doc.y;
      let x = left;
      let bottom = y;
      cells.forEach((cell, i) => {
        const w = columns[i].width * usable;
        this.doc
          .font(bold ? 'bold' : 'regular')
          .fontSize(9)
          .text(cell, x, y, { width: w - 6 });
        bottom = Math.max(bottom, this.doc.y);
        x += w;
      });
      this.doc.x = left;
      this.doc.y = bottom + 3;
    };
    row(
      columns.map((c) => c.title),
      true,
    );
    rows.forEach((r) => row(r, false));
    this.doc.fontSize(10);
    return this;
  }
}

const fmtDate = (d: Date) =>
  d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/**
 * Builds a PDF in memory. Every page: hospital + document title + patient identification at the
 * top (a loose page must still say whose it is), document id + time + page number at the bottom
 * (the id finds the stored original and its sha256).
 */
export function renderPdf(
  meta: PdfMeta,
  body: (w: PdfWriter) => void,
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 50, bottom: 60, left: 50, right: 50 },
    bufferPages: true,
    info: { Title: meta.title, Producer: 'fake-hospital' }, // no patient name in metadata
  });
  doc.registerFont('regular', FONT);
  doc.registerFont('bold', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const hospital = process.env.HOSPITAL_NAME ?? 'Fake Hospital Zagreb';
  const p = meta.patient;
  doc
    .font('bold')
    .fontSize(9)
    .fillColor('#555')
    .text(hospital)
    .fillColor('black');
  doc.font('bold').fontSize(16).text(meta.title).moveDown(0.4);
  doc.font('regular').fontSize(10);
  new PdfWriter(doc).fields([
    ['Patient', `${p.lastName}, ${p.firstName}`],
    ['Date of birth', p.dateOfBirth],
    ['MRN', p.mrn],
    ['OIB', p.oib],
  ]);
  doc
    .moveTo(50, doc.y + 6)
    .lineTo(doc.page.width - 50, doc.y + 6)
    .stroke('#999')
    .moveDown(0.8);

  body(new PdfWriter(doc));

  const generated = fmtDate(new Date());
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // The footer sits inside the bottom margin. With the margin in place pdfkit would think the
    // page is full and start a new (blank) page for it, so lift the margin while writing it.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 45;
    doc
      .font('regular')
      .fontSize(7)
      .fillColor('#777')
      .text(
        `Document ${meta.documentId} · generated ${generated} · ${p.lastName}, ${p.firstName} (MRN ${p.mrn}) · page ${i + 1}/${range.count}`,
        50,
        y,
        { width: doc.page.width - 100, align: 'center', lineBreak: false },
      )
      .fillColor('black');
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
  return done;
}

export { fmtDate };
