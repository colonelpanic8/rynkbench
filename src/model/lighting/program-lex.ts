// Tokens of the JavaScript subset that RGB Studio effects are written in.

export class CompileError extends Error {}

export const fail = (line: number, message: string): never => {
  throw new CompileError(`Line ${line}: ${message}`);
};

interface TokenBase {
  line: number;
  /** A line break comes before it, for semicolon insertion. */
  nl: boolean;
}

export type Token = TokenBase &
  (
    | { type: "num"; value: number }
    | { type: "str"; value: string }
    | { type: "template"; quasis: string[]; exprs: Token[][] }
    | { type: "name"; value: string }
    | { type: "punct"; value: string }
    | { type: "eof" }
  );

const PUNCTS = [
  ">>>=", "===", "!==", "**=", "...", ">>>", "<<=", ">>=",
  "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "**", "=>", "<<", ">>", "&=", "|=", "^=",
  "{", "}", "(", ")", "[", "]", ";", ",", ".", "?", ":", "+", "-", "*", "/", "%", "<", ">", "=", "!", "~", "&", "|", "^",
];

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };

const isIdentStart = (c: string) => /[A-Za-z_$]/.test(c);
const isIdent = (c: string) => /[A-Za-z0-9_$]/.test(c);

class Lexer {
  pos = 0;
  line = 1;
  private readonly src: string;
  constructor(src: string) {
    this.src = src;
  }

  /** Tokens up to the end, or up to the `}` that closes a template's `${`. */
  tokens(inTemplate: boolean): Token[] {
    const out: Token[] = [];
    let depth = 0;
    let nl = false;
    for (;;) {
      nl = this.skipSpace() || nl;
      const { src, pos, line } = this;
      if (pos >= src.length) {
        if (inTemplate) fail(line, "a template literal's ${ is never closed.");
        out.push({ type: "eof", line, nl: true });
        return out;
      }
      const c = src[pos];
      if (inTemplate && c === "}" && depth === 0) {
        this.pos++;
        return out;
      }
      if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[pos + 1] ?? ""))) out.push({ type: "num", value: this.number(), line, nl });
      else if (c === "'" || c === '"') out.push({ type: "str", value: this.string(c), line, nl });
      else if (c === "`") out.push({ type: "template", ...this.template(), line, nl });
      else if (isIdentStart(c)) {
        let end = pos;
        while (end < src.length && isIdent(src[end])) end++;
        out.push({ type: "name", value: src.slice(pos, end), line, nl });
        this.pos = end;
      } else {
        const punct = PUNCTS.find((p) => src.startsWith(p, pos));
        if (!punct) fail(line, `unexpected character '${c}'.`);
        if (punct === "{") depth++;
        if (punct === "}") depth--;
        out.push({ type: "punct", value: punct as string, line, nl });
        this.pos += (punct as string).length;
      }
      nl = false;
    }
  }

  private skipSpace(): boolean {
    const { src } = this;
    let nl = false;
    while (this.pos < src.length) {
      const c = src[this.pos];
      if (c === "\n") {
        nl = true;
        this.line++;
        this.pos++;
      } else if (/\s/.test(c)) this.pos++;
      else if (src.startsWith("//", this.pos)) {
        while (this.pos < src.length && src[this.pos] !== "\n") this.pos++;
      } else if (src.startsWith("/*", this.pos)) {
        const end = src.indexOf("*/", this.pos + 2);
        if (end < 0) fail(this.line, "a /* comment is never closed.");
        const comment = src.slice(this.pos, end + 2);
        const breaks = comment.split("\n").length - 1;
        if (breaks) nl = true;
        this.line += breaks;
        this.pos = end + 2;
      } else break;
    }
    return nl;
  }

  private number(): number {
    const rest = this.src.slice(this.pos);
    const match = rest.match(/^0[xX][0-9a-fA-F]+/) ?? rest.match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/);
    const text = (match as RegExpMatchArray)[0];
    if (isIdent(rest[text.length] ?? "")) fail(this.line, `'${text}${rest[text.length]}' is not a number this compiler reads.`);
    this.pos += text.length;
    return Number(text);
  }

  private escape(): string {
    const c = this.src[this.pos + 1];
    if (c === undefined) fail(this.line, "a string ends in a backslash.");
    if (c === "u" || c === "x") {
      const hex = c === "u" ? this.src.slice(this.pos + 2, this.pos + 6) : this.src.slice(this.pos + 2, this.pos + 4);
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== (c === "u" ? 4 : 2)) fail(this.line, "an unreadable escape in a string.");
      this.pos += 2 + hex.length;
      return String.fromCharCode(parseInt(hex, 16));
    }
    this.pos += 2;
    if (c === "\n") {
      this.line++;
      return "";
    }
    return ESCAPES[c] ?? c;
  }

  private string(quote: string): string {
    this.pos++;
    let value = "";
    for (;;) {
      const c = this.src[this.pos];
      if (c === undefined || c === "\n") fail(this.line, "a string is never closed.");
      if (c === quote) {
        this.pos++;
        return value;
      }
      if (c === "\\") value += this.escape();
      else {
        value += c;
        this.pos++;
      }
    }
  }

  private template(): { quasis: string[]; exprs: Token[][] } {
    this.pos++;
    const quasis: string[] = [];
    const exprs: Token[][] = [];
    let value = "";
    for (;;) {
      const c = this.src[this.pos];
      if (c === undefined) fail(this.line, "a template literal is never closed.");
      if (c === "`") {
        this.pos++;
        quasis.push(value);
        return { quasis, exprs };
      }
      if (c === "\\") value += this.escape();
      else if (c === "$" && this.src[this.pos + 1] === "{") {
        quasis.push(value);
        value = "";
        this.pos += 2;
        const line = this.line;
        const inner = this.tokens(true);
        inner.push({ type: "eof", line: this.line, nl: true });
        if (inner.length === 1) fail(line, "an empty ${} in a template literal.");
        exprs.push(inner);
      } else {
        if (c === "\n") this.line++;
        value += c;
        this.pos++;
      }
    }
  }
}

export function lex(src: string): Token[] {
  return new Lexer(src).tokens(false);
}
