// The one error a caller of the ledger handles: a stable code for tools and screens, a message for people.

export type ErrorCode =
  | "invalid_input"
  | "unknown_work"
  | "unknown_decision"
  | "reason_required"
  | "provenance_unverified"
  | "already_superseded"
  | "invalid_record"
  | "busy";

export class LedgerError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }

  /** A caller sent something the ledger does not accept. */
  static invalid(message: string): never {
    throw new LedgerError("invalid_input", message);
  }
}
