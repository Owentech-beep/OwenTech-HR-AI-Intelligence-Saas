import { pino, type DestinationStream, type Logger } from "pino";

/**
 * Structured logger. Redacts credentials and cookies (spec §14, threat model T10/T11).
 * Never log request bodies, chat text or document content.
 */
export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "headers.authorization",
  "headers.cookie",
  "*.password",
  "*.token",
  "*.apiKey",
  "*.secret",
];

const EMAIL = /[^\s@"'<>(),;:[\]]+@[^\s@"'<>(),;:[\]]+\.[A-Za-z]{2,}/g;
// Values Postgres quotes in its messages, e.g. invalid input syntax for type uuid: "abc".
const QUOTED_VALUE = /"[^"]*"/g;
const DB_ERROR_NAMES = new Set(["DrizzleQueryError", "PostgresError"]);
// Connection failures from postgres.js / Node carry the database host in their message.
const CONNECTION_CODE = /^(CONNECTION_|ECONN|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN)/;

const maskEmails = (s: string) => s.replace(EMAIL, "[email]");

type ErrorLike = {
  name?: unknown;
  message?: unknown;
  stack?: unknown;
  code?: unknown;
  cause?: unknown;
  severity?: unknown;
  routine?: unknown;
  table_name?: unknown;
  column_name?: unknown;
  constraint_name?: unknown;
};

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * Error serializer for logs (security review M3, T11).
 * Database and connection errors: type, SQLSTATE and object names only. Drizzle's message contains the
 * full query AND its parameters (emails, user ids), and connection errors contain the database host, so
 * neither message is logged; Postgres's own message is kept with quoted values and emails masked.
 * Other errors: the usual fields, with email addresses masked.
 */
export function serializeError(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return { type: typeof value, message: maskEmails(String(value)) };
  const err = value as ErrorLike;
  const cause = (err.cause && typeof err.cause === "object" ? err.cause : undefined) as ErrorLike | undefined;
  const type = str(err.name) ?? "Error";
  const code = str(err.code) ?? str(cause?.code);
  const pg = [err, cause].find((e): e is ErrorLike => !!e && "severity" in e);

  if (DB_ERROR_NAMES.has(type) || pg || (code !== undefined && CONNECTION_CODE.test(code))) {
    const out: Record<string, unknown> = { type, code };
    if (pg) {
      out.severity = str(pg.severity);
      out.routine = str(pg.routine);
      out.table = str(pg.table_name);
      out.column = str(pg.column_name);
      out.constraint = str(pg.constraint_name);
      const msg = str(pg.message);
      if (msg) out.message = maskEmails(msg).replace(QUOTED_VALUE, '"[value]"');
    }
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
  }

  const out: Record<string, unknown> = { type };
  const message = str(err.message);
  if (message) out.message = maskEmails(message);
  if (code) out.code = code;
  const stack = str(err.stack);
  if (stack) out.stack = maskEmails(stack);
  if (cause) out.cause = serializeError(cause);
  return out;
}

export function createLogger(level: string, service = "api", destination?: DestinationStream): Logger {
  const options = {
    level,
    base: { service, env: process.env.NODE_ENV ?? "development" },
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    serializers: { err: serializeError },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
  return destination ? pino(options, destination) : pino(options);
}

export type { Logger };
