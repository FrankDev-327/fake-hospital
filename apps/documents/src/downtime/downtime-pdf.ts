import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';

const require = createRequire(import.meta.url);
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const FONT_BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

export interface BedSnapshot {
  room: string;
  bed: string;
  admittedAt: string;
  patient: {
    firstName: string;
    lastName: string;
    dateOfBirth: string;
    mrn: string;
  } | null;
  allergies: { substance: string | null; severity: string }[];
  diagnoses: { code: string; title: string }[];
  medications: {
    drug: string;
    doseAmount: string;
    doseUnit: string;
    route: string;
    intervalHours: number | null;
    asNeeded: boolean;
    lastGivenAt: string | null;
  }[];
  vitals: {
    type: string;
    value: string | null;
    value2: string | null;
    unit: string;
    recordedAt: string;
  }[];
}

const local = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('hr-HR', {
        timeZone: 'Europe/Zagreb',
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(new Date(iso))
    : '-';

/**
 * One ward's downtime sheet: a bed per block, ALLERGIES first and in red (the line that
 * prevents harm on paper), then diagnoses, current medication with the last given dose, latest
 * vitals. Password-protected (AES-256, PDF 1.7 ext 3): it is full of health data and lives
 * outside the system. Ward staff know the password; IT rotates it.
 */
export function renderWardSheet(
  ward: { code: string; name: string },
  beds: BedSnapshot[],
  password: string,
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 40, bottom: 50, left: 40, right: 40 },
    pdfVersion: '1.7ext3', // AES-256 encryption
    userPassword: password,
    ownerPassword: password,
    permissions: {
      printing: 'highResolution',
      copying: false,
      modifying: false,
    },
    info: { Title: `Downtime ${ward.code}`, Producer: 'fake-hospital' },
  });
  doc.registerFont('regular', FONT);
  doc.registerFont('bold', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const generated = local(new Date().toISOString());
  doc
    .font('bold')
    .fontSize(15)
    .text(`DOWNTIME SHEET: ${ward.name} (${ward.code})`);
  doc
    .font('regular')
    .fontSize(9)
    .fillColor('#a00')
    .text(
      `Generated ${generated}. May be up to 15 minutes old. Use only while the system is down; verify with the patient.`,
    )
    .fillColor('black')
    .moveDown(0.5);

  for (const b of beds) {
    if (doc.y > doc.page.height - 200) doc.addPage();
    const p = b.patient;
    doc
      .font('bold')
      .fontSize(11)
      .text(
        `Room ${b.room} / bed ${b.bed}: ${p ? `${p.lastName}, ${p.firstName}` : 'unknown patient'}`,
      );
    doc.font('regular').fontSize(9);
    if (p)
      doc.text(
        `Born ${p.dateOfBirth}   MRN ${p.mrn}   admitted ${local(b.admittedAt)}`,
      );
    doc
      .font('bold')
      .fillColor(b.allergies.length ? '#c00' : 'black')
      .text(
        `ALLERGIES: ${b.allergies.length ? b.allergies.map((a) => `${a.substance ?? '?'} (${a.severity})`).join(', ') : 'none recorded'}`,
      )
      .fillColor('black')
      .font('regular');
    if (b.diagnoses.length)
      doc.text(
        `Diagnoses: ${b.diagnoses.map((d) => `${d.code} ${d.title}`).join('; ')}`,
      );
    if (b.medications.length) {
      doc.text('Medication:');
      for (const m of b.medications) {
        const schedule = m.asNeeded
          ? 'as needed'
          : `every ${m.intervalHours} h`;
        doc.text(
          `  • ${m.drug}: ${Number(m.doseAmount)} ${m.doseUnit} ${m.route}, ${schedule}, last given ${local(m.lastGivenAt)}`,
        );
      }
    } else {
      doc.text('Medication: none active');
    }
    if (b.vitals.length) {
      doc.text(
        `Last vitals: ${b.vitals
          .map(
            (v) =>
              `${v.type} ${v.value}${v.value2 ? `/${v.value2}` : ''} ${v.unit} (${local(v.recordedAt)})`,
          )
          .join(', ')}`,
      );
    }
    doc
      .moveDown(0.3)
      .moveTo(40, doc.y)
      .lineTo(doc.page.width - 40, doc.y)
      .stroke('#bbb')
      .moveDown(0.5);
  }
  if (!beds.length) doc.text('No admitted patients on this ward.');
  doc.end();
  return done;
}
