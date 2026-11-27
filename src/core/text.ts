import { createHash } from "node:crypto";

// Text that leaves a session log or enters the (public) repository goes through here:
// secrets are masked first, then the text is cut to a short single line.

export const QUOTE_MAX = 200;
export const REDACTED = "[REDACTED]";

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${REDACTED}`],
  // credentials inside URLs: scheme://user:password@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${REDACTED}@`],
  // .env-style or JSON-style assignments whose name looks secret: API_KEY=..., "password": "..."
  [
    /(["']?\b[A-Za-z0-9_.-]*(?:secret|token|passwd|password|pwd|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_.-]*["']?\s*[:=]\s*)("[^"\n]{4,}"|'[^'\n]{4,}'|[^\s"',;`]{4,})/gi,
    `$1${REDACTED}`,
  ],
];

export function maskSecrets(text: string): string {
  let out = text;
  for (const [re, repl] of SECRET_PATTERNS) out = out.replace(re, repl);
  return out;
}

export function oneLine(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Cut to `max` code points, ending with "…" when cut. */
export function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join("")}…`;
}

/** Safe short quote: masked, one line, at most QUOTE_MAX characters. */
export function safeQuote(text: string, max = QUOTE_MAX): string {
  return truncate(maskSecrets(oneLine(text)), max);
}

/** For free text stored in the repo: masked, newlines kept, length-limited. */
export function safeText(text: string, max: number): string {
  return truncate(maskSecrets(text.normalize("NFC").trim()), max);
}

/** Normalized form for "is this quote part of that message" checks. */
export function normalizeForMatch(text: string): string {
  return oneLine(text).toLowerCase();
}

/** Hash of a message's masked, normalized text: detects later changes without storing (or leaking) the text. */
export function textHash(text: string): string {
  return createHash("sha256").update(normalizeForMatch(maskSecrets(text))).digest("hex").slice(0, 24);
}
