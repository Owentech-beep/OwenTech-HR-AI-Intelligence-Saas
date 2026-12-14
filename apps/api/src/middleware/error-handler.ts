import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { ErrorCode, type ErrorEnvelope } from "@owentech/shared";
import { AppError, statusFor } from "../lib/app-error";
import type { Logger } from "../lib/logger";
import { errorClass } from "../incidents/recorder";

function envelope(code: ErrorCode, message: string, requestId: string): ErrorEnvelope {
  return { error: { code, message, requestId } };
}

export const notFound: RequestHandler = (req, res) => {
  res
    .status(404)
    .json(envelope(ErrorCode.RESOURCE_NOT_FOUND, "The requested resource was not found.", req.requestId));
};

/** Maps any error to the standard envelope. Stack traces and internals go to logs only, never the client. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    const requestId = req.requestId ?? "unknown";

    let code: ErrorCode = ErrorCode.INTERNAL_ERROR;
    let message = "An unexpected error occurred.";

    if (err instanceof AppError) {
      code = err.code;
      message = err.message;
    } else if (err instanceof ZodError) {
      code = ErrorCode.VALIDATION_FAILED;
      message = "The request did not pass validation.";
    } else if (err && typeof err === "object" && "type" in err) {
      // body-parser errors
      if (err.type === "entity.too.large") {
        code = ErrorCode.PAYLOAD_TOO_LARGE;
        message = "The request body is too large.";
      } else if (err.type === "entity.parse.failed") {
        code = ErrorCode.BAD_REQUEST;
        message = "The request body is not valid JSON.";
      }
    }

    const status = statusFor(code);
    if (code === ErrorCode.INTERNAL_ERROR) {
      // M8: unexpected errors only (not 503s we chose to return). Counted; alerts after 5 in 5 minutes.
      void req.incidents?.record("api.unhandled_error", {
        detailCode: errorClass(err),
        correlationId: requestId,
      });
    }
    if (status >= 500) {
      logger.error({ requestId, err }, "unhandled error");
    } else {
      logger.warn({ requestId, code }, "request rejected");
    }

    res.status(status).json(envelope(code, message, requestId));
  };
}
