import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"; // Crockford base32, lowercase

function encode(bytes: Uint8Array, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i]! & 31];
  return out;
}

/** Random id such as `d-7k2m9xqp`. Collisions are still rejected by exclusive create. */
export function randomId(prefix: "w" | "d"): string {
  return `${prefix}-${encode(randomBytes(8), 8)}`;
}

/** Id derived from a retry key: the same key always maps to the same file, so a retried call cannot duplicate. */
export function keyedId(prefix: "w" | "d", key: string): string {
  return `${prefix}-${encode(createHash("sha256").update(`${prefix}:${key}`).digest(), 8)}`;
}

export function keyHash(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** Ids that are safe as file names: lowercase, no path separators. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function isSafeId(id: string): boolean {
  return ID_PATTERN.test(id) && !id.includes("..");
}
