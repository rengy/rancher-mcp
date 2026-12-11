import type { LogFormat, LogLevel } from '../config/schema.js';
import { redactText, redactValue } from './redact.js';

const RANK: Record<LogLevel, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50 };

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value.includes(' ') ? JSON.stringify(value) : value;
  if (value === undefined) return '';
  return JSON.stringify(value);
}

export function createLogger(options: { level: LogLevel; format: LogFormat }): Logger {
  const threshold = RANK[options.level];

  const emit = (level: LogLevel, message: string, fields: Record<string, unknown> = {}): void => {
    if (RANK[level] < threshold) return;
    const safeFields = redactValue(fields) as Record<string, unknown>;
    const safeMessage = redactText(message);
    const line =
      options.format === 'json'
        ? JSON.stringify({ ts: new Date().toISOString(), level, message: safeMessage, ...safeFields })
        : `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${safeMessage}${
            Object.keys(safeFields).length > 0
              ? ` ${Object.entries(safeFields)
                  .map(([key, value]) => `${key}=${formatValue(value)}`)
                  .join(' ')}`
              : ''
          }`;
    process.stderr.write(`${line}\n`);
  };

  const make = (base: Record<string, unknown>): Logger => ({
    debug: (message, fields) => emit('debug', message, { ...base, ...fields }),
    info: (message, fields) => emit('info', message, { ...base, ...fields }),
    warn: (message, fields) => emit('warn', message, { ...base, ...fields }),
    error: (message, fields) => emit('error', message, { ...base, ...fields }),
    child: (fields) => make({ ...base, ...fields }),
  });

  return make({});
}
