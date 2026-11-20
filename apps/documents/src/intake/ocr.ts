import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** A PDF with less text than this has no real text layer (a scan): OCR it instead. */
const MIN_TEXT_CHARS = 50;
const MAX_PAGES = 10;
const TOOL_TIMEOUT_MS = 90_000;

export interface Extracted {
  text: string;
  method: 'pdftotext' | 'tesseract';
}

/**
 * Text from a PDF or image:
 *   PDF with a text layer -> pdftotext (exact, instant)
 *   scanned PDF -> pdftoppm (300 dpi PNG per page, max 10 pages) -> tesseract per page
 *   JPEG/PNG -> tesseract
 * Languages from OCR_LANGS (default hrv+eng: Croatian reports with English lab terms).
 *
 * External tools run with execFile (no shell, file paths as arguments) in a private temp dir
 * that is always removed, with timeouts so a hostile file can't hang the worker.
 */
export async function extractText(
  bytes: Buffer,
  contentType: string,
): Promise<Extracted> {
  const langs = process.env.OCR_LANGS ?? 'hrv+eng';
  const dir = await mkdtemp(join(tmpdir(), 'ocr-'));
  try {
    if (contentType === 'application/pdf') {
      const pdf = join(dir, 'in.pdf');
      await writeFile(pdf, bytes);
      const { stdout } = await run(
        'pdftotext',
        ['-layout', '-l', String(MAX_PAGES), pdf, '-'],
        {
          timeout: TOOL_TIMEOUT_MS,
          maxBuffer: 20 * 1024 * 1024,
        },
      );
      if (stdout.replace(/\s/g, '').length >= MIN_TEXT_CHARS)
        return { text: stdout, method: 'pdftotext' };

      await run(
        'pdftoppm',
        ['-r', '300', '-png', '-l', String(MAX_PAGES), pdf, join(dir, 'page')],
        {
          timeout: TOOL_TIMEOUT_MS,
        },
      );
      const pages = (await readdir(dir))
        .filter((f) => f.startsWith('page') && f.endsWith('.png'))
        .sort();
      const texts: string[] = [];
      for (const page of pages)
        texts.push(await tesseract(join(dir, page), langs));
      return { text: texts.join('\n\f\n'), method: 'tesseract' };
    }
    const image = join(dir, contentType === 'image/png' ? 'in.png' : 'in.jpg');
    await writeFile(image, bytes);
    return { text: await tesseract(image, langs), method: 'tesseract' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function tesseract(imagePath: string, langs: string): Promise<string> {
  const { stdout } = await run('tesseract', [imagePath, '-', '-l', langs], {
    timeout: TOOL_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}
