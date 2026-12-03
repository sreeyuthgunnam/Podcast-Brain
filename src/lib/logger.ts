/**
 * Structured server logging
 *
 * One JSON object per line, so Vercel's log search can filter on fields
 * like `podcastId` or `route`. Never log secrets, tokens or transcript text.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';
type Context = Record<string, unknown>;

function serializeError(error: unknown): Context {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: error.message,
      ...(process.env.NODE_ENV !== 'production' && error.stack
        ? { stack: error.stack.split('\n').slice(0, 6).join('\n') }
        : {}),
    };
  }
  if (error && typeof error === 'object' && 'message' in error) {
    return { errorMessage: String((error as { message: unknown }).message) };
  }
  return { errorMessage: String(error) };
}

function write(level: Level, message: string, context: Context = {}) {
  if (level === 'debug' && process.env.NODE_ENV === 'production') return;

  const { error, ...rest } = context;
  const entry = {
    level,
    msg: message,
    time: new Date().toISOString(),
    ...rest,
    ...(error !== undefined ? serializeError(error) : {}),
  };

  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export interface Logger {
  debug(message: string, context?: Context): void;
  info(message: string, context?: Context): void;
  warn(message: string, context?: Context): void;
  error(message: string, context?: Context): void;
  child(context: Context): Logger;
}

export function createLogger(base: Context = {}): Logger {
  return {
    debug: (message, context) => write('debug', message, { ...base, ...context }),
    info: (message, context) => write('info', message, { ...base, ...context }),
    warn: (message, context) => write('warn', message, { ...base, ...context }),
    error: (message, context) => write('error', message, { ...base, ...context }),
    child: (context) => createLogger({ ...base, ...context }),
  };
}

export const logger = createLogger();
