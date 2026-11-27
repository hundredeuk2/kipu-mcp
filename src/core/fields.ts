// What a caller may write: one-line fields, free text, ids and short lists, each with its own length limit.
// Every write path validates through one FieldRules, so a limit is changed in one place.

import { LedgerError } from "./errors.ts";
import { isSafeId } from "./ids.ts";
import { oneLine, safeText } from "./text.ts";

export const WRITE_LIMITS = { purpose: 300, next_action: 300, waiting_on_user: 300, status_reason: 300, choice: 200, reason: 2000, change_reason: 1000, item: 200, ref: 300, key: 200 };
export type LineField = keyof typeof WRITE_LIMITS;

export class FieldRules {
  readonly #limits: typeof WRITE_LIMITS;

  constructor(limits: typeof WRITE_LIMITS = WRITE_LIMITS) {
    this.#limits = limits;
  }

  limit(field: LineField): number {
    return this.#limits[field];
  }

  /** One line of text: undefined = not given, otherwise trimmed to one line, secrets masked, within its limit. */
  line(value: string | undefined, field: LineField, required = false): string | undefined {
    if (value === undefined || value === null) {
      if (required) LedgerError.invalid(`${field} is required`);
      return undefined;
    }
    if (typeof value !== "string") LedgerError.invalid(`${field} must be a string`);
    const v = oneLine(value);
    if (required && v === "") LedgerError.invalid(`${field} is required`);
    if (Array.from(v).length > this.#limits[field]) LedgerError.invalid(`${field} is longer than ${this.#limits[field]} characters`);
    return safeText(v, this.#limits[field]);
  }

  /** Free text (a reason): may span lines. */
  text(value: string | undefined, field: "reason" | "change_reason", required: boolean): string {
    if (typeof value !== "string" || value.trim() === "") {
      if (required) LedgerError.invalid(`${field} is required`);
      return "";
    }
    if (Array.from(value.trim()).length > this.#limits[field]) LedgerError.invalid(`${field} is longer than ${this.#limits[field]} characters`);
    return safeText(value, this.#limits[field]);
  }

  /** An optional link to another work item: undefined = leave as is, "" = clear, otherwise a valid id. */
  workRef(value: string | undefined, field: "parent" | "replaced_by"): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") LedgerError.invalid(`${field} must be a string`);
    const v = value.trim();
    if (v !== "" && !isSafeId(v)) LedgerError.invalid(`${field} must be a work id`);
    return v;
  }

  /** A short list of one-line items, empty ones dropped. */
  list(values: string[] | undefined, field: "item" | "ref", name: string, max: number): string[] {
    if (values === undefined) return [];
    if (!Array.isArray(values)) LedgerError.invalid(`${name} must be a list`);
    if (values.length > max) LedgerError.invalid(`${name} has more than ${max} entries`);
    return values.map((v) => this.line(v, field, true)!).filter((v) => v !== "");
  }

  /** A work id given by the caller. */
  id(value: unknown, name = "work_id"): string {
    if (typeof value !== "string" || !isSafeId(value)) LedgerError.invalid(`${name} is not a valid id`);
    return value;
  }
}
