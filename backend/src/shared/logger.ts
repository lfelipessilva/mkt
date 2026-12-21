export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function minLevel(): number {
  const raw = (process.env.LOG_LEVEL || "info").toLowerCase();
  if (raw in LEVEL_PRIORITY) {
    return LEVEL_PRIORITY[raw as LogLevel];
  }
  return LEVEL_PRIORITY.info;
}

function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const extra: Record<string, unknown> = {};
    for (const key of ["code", "statusCode", "cause"]) {
      const value = (err as unknown as Record<string, unknown>)[key];
      if (value !== undefined) {
        extra[key] = value instanceof Error ? serializeError(value) : value;
      }
    }
    return {
      name: err.name,
      message: err.message,
      stack: err.stack,
      ...extra,
    };
  }
  if (typeof err === "string") {
    return { message: err };
  }
  if (err && typeof err === "object") {
    try {
      return JSON.parse(JSON.stringify(err));
    } catch {
      return { message: String(err) };
    }
  }
  return { message: String(err) };
}

export function logEvent(
  level: LogLevel,
  scope: string,
  message: string,
  fields: Record<string, unknown> = {}
): void {
  if (LEVEL_PRIORITY[level] < minLevel()) return;

  const entry: Record<string, unknown> = {
    level,
    time: new Date().toISOString(),
    scope,
    msg: message,
    ...fields,
  };

  let line: string;
  try {
    line = JSON.stringify(entry, (_key, value) => {
      if (value instanceof Error) return serializeError(value);
      return value;
    });
  } catch {
    line = JSON.stringify({
      level,
      time: new Date().toISOString(),
      scope,
      msg: message,
      serializationError: true,
    });
  }

  if (level === "error" || level === "warn") {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export function logDebug(
  scope: string,
  message: string,
  fields?: Record<string, unknown>
): void {
  logEvent("debug", scope, message, fields);
}

export function logInfo(
  scope: string,
  message: string,
  fields?: Record<string, unknown>
): void {
  logEvent("info", scope, message, fields);
}

export function logWarn(
  scope: string,
  message: string,
  fields?: Record<string, unknown>
): void {
  logEvent("warn", scope, message, fields);
}

export function logError(
  scope: string,
  message: string,
  fields?: Record<string, unknown>
): void {
  logEvent("error", scope, message, fields);
}

export function errorDetails(err: unknown): Record<string, unknown> {
  return serializeError(err);
}
