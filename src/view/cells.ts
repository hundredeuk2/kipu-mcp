// Terminal cells: how wide text is on a terminal, and text cut to fit. Wide characters (CJK, Hangul, fullwidth,
// most emoji) take two cells. The Claude Code pane has its own copy: a mod cannot import from the package.

/** Cells a character takes on a terminal: two for wide, else one. */
export function cellWidth(ch: string): number {
  const c = ch.codePointAt(0) ?? 0;
  const wide =
    (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd);
  return wide ? 2 : 1;
}

export const cellsOf = (text: string): number => [...text].reduce((n, c) => n + cellWidth(c), 0);

/** Text cut to at most `max` cells, ending in … when cut. */
export function fitCells(text: string, max: number): string {
  if (max <= 0) return "";
  if (cellsOf(text) <= max) return text;
  let used = 0;
  let out = "";
  for (const ch of text) {
    const w = cellWidth(ch);
    if (used + w > max - 1) break;
    out += ch;
    used += w;
  }
  return `${out}…`;
}

/** Lines cut into screen rows of at most `width` cells. */
export function wrapRows(lines: string[], width: number): string[] {
  const out: string[] = [];
  const max = Math.max(10, width);
  for (const line of lines) {
    let row = "";
    let used = 0;
    for (const ch of line) {
      const w = cellWidth(ch);
      if (used + w > max) {
        out.push(row);
        row = "";
        used = 0;
      }
      row += ch;
      used += w;
    }
    out.push(row);
  }
  return out;
}

/** Text padded with spaces to exactly `width` cells (cut first when longer). */
export const padCells = (text: string, width: number): string => {
  const fit = fitCells(text, width);
  return fit + " ".repeat(Math.max(0, width - cellsOf(fit)));
};
