import { pino, type Logger } from "pino";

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

export function createLogger(level: string, service = "api"): Logger {
  return pino({
    level,
    base: { service, env: process.env.NODE_ENV ?? "development" },
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type { Logger };
