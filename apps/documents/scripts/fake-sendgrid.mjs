#!/usr/bin/env node
// Posts an email to the intake webhook the way SendGrid Inbound Parse does (multipart form),
// because a real SendGrid needs a public domain with an MX record. Same fields SendGrid sends:
// from, to, subject, text, headers (with Message-ID), SPF, dkim, attachments + attachmentN files.
//
//   node apps/documents/scripts/fake-sendgrid.mjs \
//     --url http://localhost:3000/api/documents/intake/sendgrid/<INTAKE_WEBHOOK_SECRET> \
//     --from "Ana Kovač <ana.kovac@example.com>" --to docs+abcd1234@fake-hospital.local \
//     --file ./nalaz.pdf [--file ./photo.jpg] [--spf fail] [--dkim fail] [--message-id <id>]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const files = args.flatMap((a, i) => (a === '--file' ? [args[i + 1]] : []));
const url = opt('url');
if (!url) throw new Error('--url is required');

const fromHeader = opt('from', 'Ana Kovač <ana.kovac@example.com>');
const domain = /@([^>\s]+)/.exec(fromHeader)?.[1] ?? 'example.com';
const messageId = opt('message-id', `<${randomUUID()}@${domain}>`);

const form = new FormData();
form.set('from', fromHeader);
form.set('to', opt('to', 'docs@fake-hospital.local'));
form.set('subject', opt('subject', 'Nalaz iz laboratorija'));
form.set('text', opt('text', 'Poštovani, u prilogu šaljem nalaz. Lijep pozdrav.'));
form.set('headers', `Message-ID: ${messageId}\nFrom: ${fromHeader}\nDate: ${new Date().toUTCString()}`);
form.set('SPF', opt('spf', 'pass'));
form.set('dkim', `{@${domain} : ${opt('dkim', 'pass')}}`);
form.set('attachments', String(files.length));
form.set(
  'attachment-info',
  JSON.stringify(Object.fromEntries(files.map((f, i) => [`attachment${i + 1}`, { filename: basename(f) }]))),
);
files.forEach((f, i) => form.set(`attachment${i + 1}`, new Blob([readFileSync(f)]), basename(f)));

const res = await fetch(url, { method: 'POST', body: form });
console.log(res.status, await res.text());
console.log(`message id: ${messageId} (send again with --message-id to test the duplicate check)`);
