import type { IncidentRecorder } from "../incidents/recorder";
import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import type { Logger } from "../lib/logger";

const SAFE_INCOMING_ID = /^[A-Za-z0-9-]{8,64}$/;

declare module "express-serve-static-core" {
  interface Request {
    requestId: string;
    /** M8: reports serious problems (set for every request in app.ts; absent in bare tests). */
    incidents?: IncidentRecorder;
  }
}

/** Assigns a correlation ID (reusing a well-formed incoming X-Request-Id) and echoes it back. */
export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get("x-request-id");
  req.requestId = incoming && SAFE_INCOMING_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  next();
};

/** Logs one line per request: method, path (no query string), status and duration. No bodies. */
export function requestLogger(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      logger.info(
        {
          requestId: req.requestId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Math.round(durationMs * 10) / 10,
        },
        "request completed",
      );
    });
    next();
  };
}
