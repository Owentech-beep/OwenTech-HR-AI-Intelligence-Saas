import { ErrorCode } from "@owentech/shared";

const STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  RESOURCE_NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  QUOTA_EXCEEDED: 429,
  COMPANY_SUSPENDED: 403,
  NO_ACTIVE_MEMBERSHIP: 403,
  COMPANY_SELECTION_REQUIRED: 409,
  TENANT_MISMATCH: 403,
  ALREADY_MEMBER: 409,
  LAST_ADMIN: 409,
  CONVERSATION_BUSY: 409,
  AI_ALLOWANCE_EXHAUSTED: 402,
  SEAT_LIMIT_REACHED: 409,
  FEATURE_NOT_IN_PLAN: 403,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

/** An error that is safe to show to the client: its message must not contain internal details. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, safeMessage: string) {
    super(safeMessage);
    this.name = "AppError";
    this.code = code;
    this.status = STATUS[code];
  }
}

export function statusFor(code: ErrorCode): number {
  return STATUS[code];
}
