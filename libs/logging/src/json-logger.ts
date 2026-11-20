import type { LoggerService } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import { currentRequestId } from './request-context.js';

type Level = 'error' | 'warn' | 'info' | 'debug' | 'verbose';

/**
 * Nest logger that writes one JSON object per line to stdout, for Loki/Alloy later:
 *   {"time":"...","level":"info","service":"patients","context":"OutboxRelay","requestId":"...","msg":"..."}
 *
 * Rule for the whole codebase: log ids and codes, never personal data (names, OIB, emails,
 * search text, request bodies). The logger takes plain messages only, no objects to dump.
 */
export class JsonLogger implements LoggerService {
  constructor(private readonly service: string) {}

  log(message: unknown, context?: string) {
    this.write('info', message, context);
  }
  error(message: unknown, stackOrContext?: string, context?: string) {
    // Nest calls error(message, stack, context) or error(message, context)
    const stack = context ? stackOrContext : undefined;
    this.write('error', message, context ?? stackOrContext, stack);
  }
  warn(message: unknown, context?: string) {
    this.write('warn', message, context);
  }
  debug(message: unknown, context?: string) {
    if (process.env.LOG_LEVEL === 'debug')
      this.write('debug', message, context);
  }
  verbose(message: unknown, context?: string) {
    if (process.env.LOG_LEVEL === 'debug')
      this.write('verbose', message, context);
  }

  /** Structured line (used by the access log). */
  line(fields: Record<string, unknown>) {
    this.print({ level: 'info', ...fields });
  }

  private write(
    level: Level,
    message: unknown,
    context?: string,
    stack?: string,
  ) {
    const msg =
      message instanceof Error
        ? message.message
        : typeof message === 'string'
          ? message
          : JSON.stringify(message);
    this.print({ level, context, msg, ...(stack ? { stack } : {}) });
  }

  private print(fields: Record<string, unknown>) {
    process.stdout.write(
      JSON.stringify({
        time: new Date().toISOString(),
        service: this.service,
        requestId: currentRequestId(),
        // set when tracing is on: Grafana links the log line to its trace in Tempo
        trace_id: trace.getActiveSpan()?.spanContext().traceId,
        ...fields,
      }) + '\n',
    );
  }
}
