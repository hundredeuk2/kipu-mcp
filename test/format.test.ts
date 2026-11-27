import { describe, expect, it } from "vitest";
import { formatDocument, FormatError, parseDocument } from "../src/core/frontmatter.ts";
import { maskSecrets, QUOTE_MAX, safeQuote } from "../src/core/text.ts";

describe("frontmatter codec", () => {
  it("round-trips scalars, lists and lists of maps", () => {
    const fm = {
      id: "d-1",
      choice: "JWT 대신 세션 쿠키: 폐기가 쉽다",
      empty: "",
      tricky: '  leading space, "quotes" # not a comment',
      alternatives: ["JWT", "- dash first", "true"],
      none: [],
      evidence: [{ client: "claude-code", quote: "줄바꿈\n포함", verified: "true" }],
    };
    const text = formatDocument(fm, "## Reason\n\n본문");
    const back = parseDocument(text);
    expect(back.fm).toEqual(fm);
    expect(back.body).toBe("## Reason\n\n본문\n");
  });

  it("reads what a person typically writes by hand", () => {
    const text = [
      "---",
      "# a comment",
      "id: w-1",
      "purpose: 'it''s fine'",
      "status: active   # trailing comment",
      "refs:",
      "  - src/a.ts",
      "",
      "  - src/b.ts",
      "history:",
      "  - at: 2026-11-26",
      "    field: created",
      "next_action: ~",
      "---",
      "notes",
    ].join("\r\n");
    const { fm, body } = parseDocument(text);
    expect(fm).toEqual({
      id: "w-1",
      purpose: "it's fine",
      status: "active",
      refs: ["src/a.ts", "src/b.ts"],
      history: [{ at: "2026-11-26", field: "created" }],
      next_action: "",
    });
    expect(body).toBe("notes");
  });

  it.each([
    ["no frontmatter", "id: x\n"],
    ["unclosed", "---\nid: x\n"],
    ["duplicate key", "---\nid: x\nid: y\n---\n"],
    ["flow mapping", "---\nid: {a: 1}\n---\n"],
    ["mixed list", "---\nl:\n  - a\n  - k: v\n---\n"],
    ["bad quote", '---\nid: "abc\n---\n'],
    ["stray indent", "---\n  id: x\n---\n"],
  ])("rejects %s", (_name, text) => {
    expect(() => parseDocument(text)).toThrow(FormatError);
  });
});

describe("quotes from logs", () => {
  it("masks common secret shapes", () => {
    // fake tokens are assembled at runtime so the source holds no literal secret-shaped strings
    const raw = [
      `key ${"sk-" + "ant-api03-"}abcdefghijklmnopqrstuvwxyz`,
      `gh ${"gh" + "p_"}abcdefghijklmnopqrstuvwxyz0123456789`,
      `aws ${"AK" + "IA"}ABCDEFGHIJKLMNOP`,
      "OPENAI_API_KEY=abcd1234efgh",
      '"password": "hunter2hunter2"',
      "Authorization: Bearer abcdefghijklmnop123",
      "postgres://app:s3cretpass@db:5432/x",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      `-----BEGIN RSA ${"PRIVATE"} KEY-----\nMIIabc\n-----END RSA ${"PRIVATE"} KEY-----`,
    ].join("\n");
    const masked = maskSecrets(raw);
    for (const secret of ["sk-ant-api03", "ghp_abc", "AKIAABCD", "abcd1234efgh", "hunter2", "abcdefghijklmnop123", "s3cretpass", "eyJhbGci", "MIIabc"]) {
      expect(masked).not.toContain(secret);
    }
    expect(masked).toContain("OPENAI_API_KEY=[REDACTED]");
    expect(masked).toContain("postgres://app:[REDACTED]@db");
  });

  it("leaves ordinary text alone", () => {
    const text = "세션 쿠키로 간다. author: Kim, tokens: 5, see src/auth.ts";
    expect(maskSecrets(text)).toBe(text);
  });

  it("cuts to 200 characters on one line, after masking", () => {
    const q = safeQuote(`${"가".repeat(195)} sk-abcdefghijklmnopqrstuvwxyz\nmore text after`);
    expect(Array.from(q).length).toBeLessThanOrEqual(QUOTE_MAX);
    expect(q).not.toContain("\n");
    expect(q).not.toContain("sk-abc");
    expect(q.endsWith("…")).toBe(true);
  });
});
