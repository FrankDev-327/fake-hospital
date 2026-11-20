import { counter, histogram } from '@hospital/metrics';

export const emails = counter({
  name: 'emails_total',
  help: 'Emails by kind and result',
  labelNames: ['kind', 'result'] as const,
});
export const intakeEmails = counter({
  name: 'intake_emails_total',
  help: 'Inbound emails by outcome (matched, needs_review, rejected, duplicate)',
  labelNames: ['status'] as const,
});
export const ocrJobs = counter({
  name: 'ocr_jobs_total',
  help: 'OCR jobs by result and method',
  labelNames: ['result', 'method'] as const,
});
export const ocrDuration = histogram({
  name: 'ocr_duration_seconds',
  help: 'OCR job duration',
  labelNames: ['method'] as const,
  buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120],
});
export const criticalEscalations = counter({
  name: 'critical_escalations_total',
  help: 'Critical results escalated because nobody acknowledged them',
  labelNames: ['level'] as const,
});
