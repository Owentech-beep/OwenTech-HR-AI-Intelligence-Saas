import { z } from "zod";

/** Stable error codes returned by the API (Technical Spec §14). Add new codes here only. */
export const ErrorCode = {
  BAD_REQUEST: "BAD_REQUEST",
  VALIDATION_FAILED: "VALIDATION_FAILED",
  UNAUTHENTICATED: "UNAUTHENTICATED",
  FORBIDDEN: "FORBIDDEN",
  RESOURCE_NOT_FOUND: "RESOURCE_NOT_FOUND",
  CONFLICT: "CONFLICT",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  RATE_LIMITED: "RATE_LIMITED",
  QUOTA_EXCEEDED: "QUOTA_EXCEEDED",
  COMPANY_SUSPENDED: "COMPANY_SUSPENDED",
  NO_ACTIVE_MEMBERSHIP: "NO_ACTIVE_MEMBERSHIP",
  COMPANY_SELECTION_REQUIRED: "COMPANY_SELECTION_REQUIRED",
  TENANT_MISMATCH: "TENANT_MISMATCH",
  ALREADY_MEMBER: "ALREADY_MEMBER",
  LAST_ADMIN: "LAST_ADMIN",
  /** M5: an answer is already being prepared in this conversation. */
  CONVERSATION_BUSY: "CONVERSATION_BUSY",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.enum(Object.values(ErrorCode) as [ErrorCode, ...ErrorCode[]]),
    message: z.string(),
    requestId: z.string(),
  }),
});

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;
