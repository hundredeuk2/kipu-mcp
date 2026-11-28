// Keys from a terminal's input stream. One read can hold several keys ("jq"), and an escape sequence can arrive cut
// in two; the decoder keeps what is incomplete and hands out whole keys, by name for the ones that are sequences.
// A read ending in Esc cannot say whether it is the Esc key or the start of a sequence: it waits, and the caller
// flushes it as Esc when nothing follows within a moment.

export type Key = "up" | "down" | "pageup" | "pagedown" | "home" | "end" | "enter" | "escape" | "interrupt" | (string & {});

const SEQUENCES: Record<string, Key> = {
  "[A": "up",
  OA: "up",
  "[B": "down",
  OB: "down",
  "[5~": "pageup",
  "[6~": "pagedown",
  "[H": "home",
  OH: "home",
  "[1~": "home",
  "[7~": "home",
  "[F": "end",
  OF: "end",
  "[4~": "end",
  "[8~": "end",
};

export class KeyDecoder {
  #pending = "";

  /** The whole keys in this chunk (with what was left over from the last); an incomplete sequence waits. */
  feed(chunk: string): Key[] {
    const text = this.#pending + chunk;
    this.#pending = "";
    const keys: Key[] = [];
    let i = 0;
    while (i < text.length) {
      const ch = text[i]!;
      if (ch !== "\x1b") {
        if (ch === "\r" || ch === "\n") keys.push("enter");
        else if (ch === "\x03") keys.push("interrupt");
        else keys.push(String.fromCodePoint(text.codePointAt(i)!));
        i += ch.length === 1 && text.codePointAt(i)! > 0xffff ? 2 : 1;
        continue;
      }
      const intro = text[i + 1];
      if (intro === undefined) {
        this.#pending = "\x1b"; // Esc, or a sequence cut right after it: flush() decides
        break;
      }
      if (intro !== "[" && intro !== "O") {
        keys.push("escape"); // Esc, then an ordinary key
        i += 1;
        continue;
      }
      // CSI: parameters then one final byte (@ to ~); SS3: one byte
      let end = i + 2;
      if (intro === "[") while (end < text.length && !/[@-~\x00-\x1f]/.test(text[end]!)) end++;
      if (end < text.length && /[\x00-\x1f]/.test(text[end]!)) {
        i = end; // a control key (Ctrl-C) cuts an unfinished sequence short: drop it, handle the key
        continue;
      }
      if (end >= text.length) {
        this.#pending = text.slice(i);
        break;
      }
      const name = SEQUENCES[text.slice(i + 1, end + 1)];
      if (name) keys.push(name);
      i = end + 1;
    }
    return keys;
  }

  /** Whether a lone Esc is waiting: the caller flushes it after a moment with no more input. */
  get waiting(): boolean {
    return this.#pending === "\x1b";
  }

  /** What is still waiting, as keys: a lone Esc is the Esc key; a cut sequence that never finished is dropped. */
  flush(): Key[] {
    const lone = this.#pending === "\x1b";
    this.#pending = "";
    return lone ? ["escape"] : [];
  }
}
