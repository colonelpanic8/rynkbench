// Parses the JavaScript subset of RGB Studio effects into a small syntax tree.
// Anything outside the subset is an error naming the construct.

import { fail, lex, type Token } from "./program-lex";

export type Expr = { line: number } & (
  | { type: "num"; value: number }
  | { type: "str"; value: string }
  | { type: "template"; quasis: string[]; exprs: Expr[] }
  | { type: "name"; name: string }
  | { type: "member"; object: Expr; property: string | Expr }
  | { type: "call"; callee: Expr; args: Expr[] }
  | { type: "unary"; op: string; arg: Expr }
  | { type: "update"; op: "++" | "--"; prefix: boolean; target: Expr }
  | { type: "binary"; op: string; left: Expr; right: Expr }
  | { type: "cond"; test: Expr; then: Expr; else: Expr }
  | { type: "assign"; op: string; target: Expr; value: Expr }
  | { type: "seq"; exprs: Expr[] }
);

export interface Declarator {
  name: string;
  init: Expr | null;
  line: number;
}

export type Stmt = { line: number } & (
  | { type: "decl"; kind: "let" | "const" | "var"; decls: Declarator[] }
  | { type: "function"; name: string; params: string[]; body: Stmt[] }
  | { type: "return"; arg: Expr | null }
  | { type: "if"; test: Expr; then: Stmt; else: Stmt | null }
  | { type: "for"; init: Stmt | null; test: Expr | null; update: Expr | null; body: Stmt }
  | { type: "while"; test: Expr; body: Stmt }
  | { type: "do"; body: Stmt; test: Expr }
  | { type: "break" }
  | { type: "continue" }
  | { type: "block"; body: Stmt[] }
  | { type: "expr"; expr: Expr }
  | { type: "empty" }
);

const BINARY: Record<string, number> = {
  "||": 1, "&&": 2, "==": 6, "!=": 6, "===": 6, "!==": 6, "<": 7, "<=": 7, ">": 7, ">=": 7, "+": 9, "-": 9, "*": 10, "/": 10, "%": 10, "**": 11,
};
const UNSUPPORTED_BINARY: Record<string, string> = {
  "??": "the ?? operator", "|": "bitwise |", "&": "bitwise &", "^": "bitwise ^", "<<": "bit shifts", ">>": "bit shifts", ">>>": "bit shifts",
  instanceof: "instanceof", in: "the in operator",
};
const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "**="]);
const UNSUPPORTED_STATEMENTS: Record<string, string> = {
  switch: "switch statements", try: "try/catch", throw: "throw", class: "classes", with: "with", import: "import", export: "export",
  async: "async functions", yield: "generators", await: "await", debugger: "debugger",
};
const KEYWORDS = new Set([
  "let", "const", "var", "function", "return", "if", "else", "for", "while", "do", "break", "continue", "new", "typeof", "delete", "void", "this",
  ...Object.keys(UNSUPPORTED_STATEMENTS), "instanceof", "in", "of",
]);

class Parser {
  private i = 0;
  private readonly tokens: Token[];
  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private get peek(): Token {
    return this.tokens[this.i];
  }
  private next(): Token {
    return this.tokens[this.i++];
  }
  private isPunct(value: string, token = this.peek): boolean {
    return token.type === "punct" && token.value === value;
  }
  private isName(value: string, token = this.peek): boolean {
    return token.type === "name" && token.value === value;
  }
  private expect(value: string): Token {
    const token = this.next();
    if (!this.isPunct(value, token)) fail(token.line, `expected '${value}' but found ${describe(token)}.`);
    return token;
  }
  private name(): string {
    const token = this.next();
    if (token.type !== "name" || KEYWORDS.has(token.value)) fail(token.line, `expected a name but found ${describe(token)}.`);
    return (token as { value: string }).value;
  }
  private semicolon(): void {
    const token = this.peek;
    if (this.isPunct(";")) this.i++;
    else if (!(token.nl || token.type === "eof" || this.isPunct("}"))) fail(token.line, `expected ';' but found ${describe(token)}.`);
  }

  program(): Stmt[] {
    const body: Stmt[] = [];
    while (this.peek.type !== "eof") body.push(this.statement());
    return body;
  }

  /** The whole token list as one expression (a template's `${…}`). */
  lone(): Expr {
    const expr = this.expression();
    if (this.peek.type !== "eof") fail(this.peek.line, `unexpected ${describe(this.peek)} in a template's \${…}.`);
    return expr;
  }

  private block(): Stmt[] {
    this.expect("{");
    const body: Stmt[] = [];
    while (!this.isPunct("}")) {
      if (this.peek.type === "eof") fail(this.peek.line, "a block is never closed with '}'.");
      body.push(this.statement());
    }
    this.i++;
    return body;
  }

  private declaration(): Stmt {
    const token = this.next();
    const kind = (token as { value: string }).value as "let" | "const" | "var";
    const decls: Declarator[] = [];
    do {
      const line = this.peek.line;
      if (this.isPunct("[") || this.isPunct("{")) fail(line, "destructuring is not supported.");
      const name = this.name();
      let init: Expr | null = null;
      if (this.isPunct("=")) {
        this.i++;
        init = this.assignment();
      } else if (kind === "const") fail(line, `const ${name} has no value.`);
      decls.push({ name, init, line });
    } while (this.isPunct(",") && this.next());
    return { type: "decl", kind, decls, line: token.line };
  }

  private statement(): Stmt {
    const token = this.peek;
    const line = token.line;
    if (this.isPunct("{")) return { type: "block", body: this.block(), line };
    if (this.isPunct(";")) {
      this.i++;
      return { type: "empty", line };
    }
    if (token.type === "name") {
      const word = token.value;
      if (Object.hasOwn(UNSUPPORTED_STATEMENTS, word)) fail(line, `${UNSUPPORTED_STATEMENTS[word]} are not supported.`);
      if (word === "let" || word === "const" || word === "var") {
        const decl = this.declaration();
        this.semicolon();
        return decl;
      }
      if (word === "function") {
        this.i++;
        const name = this.name();
        this.expect("(");
        const params: string[] = [];
        while (!this.isPunct(")")) {
          if (this.isPunct("...")) fail(this.peek.line, "rest parameters are not supported.");
          params.push(this.name());
          if (this.isPunct("=")) fail(this.peek.line, "default parameter values are not supported.");
          if (!this.isPunct(")")) this.expect(",");
        }
        this.i++;
        return { type: "function", name, params, body: this.block(), line };
      }
      if (word === "return") {
        this.i++;
        const bare = this.peek.nl || this.peek.type === "eof" || this.isPunct(";") || this.isPunct("}");
        const arg = bare ? null : this.expression();
        this.semicolon();
        return { type: "return", arg, line };
      }
      if (word === "if") {
        this.i++;
        const test = this.condition();
        const then = this.statement();
        const otherwise = this.isName("else") ? (this.i++, this.statement()) : null;
        return { type: "if", test, then, else: otherwise, line };
      }
      if (word === "while") {
        this.i++;
        const test = this.condition();
        return { type: "while", test, body: this.statement(), line };
      }
      if (word === "do") {
        this.i++;
        const body = this.statement();
        if (!this.isName("while")) fail(this.peek.line, "expected 'while' after a do block.");
        this.i++;
        const test = this.condition();
        if (this.isPunct(";")) this.i++;
        return { type: "do", body, test, line };
      }
      if (word === "for") return this.forStatement();
      if (word === "break" || word === "continue") {
        this.i++;
        if (this.peek.type === "name" && !this.peek.nl) fail(line, `labelled ${word} is not supported.`);
        this.semicolon();
        return { type: word, line };
      }
    }
    const expr = this.expression();
    this.semicolon();
    return { type: "expr", expr, line };
  }

  private condition(): Expr {
    this.expect("(");
    const test = this.expression();
    this.expect(")");
    return test;
  }

  private forStatement(): Stmt {
    const line = this.next().line;
    this.expect("(");
    let init: Stmt | null = null;
    if (this.isName("let") || this.isName("const") || this.isName("var")) init = this.declaration();
    else if (!this.isPunct(";")) init = { type: "expr", expr: this.expression(), line: this.peek.line };
    if (this.isName("of") || this.isName("in")) fail(line, `for…${(this.peek as { value: string }).value} loops are not supported.`);
    this.expect(";");
    const test = this.isPunct(";") ? null : this.expression();
    this.expect(";");
    const update = this.isPunct(")") ? null : this.expression();
    this.expect(")");
    return { type: "for", init, test, update, body: this.statement(), line };
  }

  private expression(): Expr {
    const first = this.assignment();
    if (!this.isPunct(",")) return first;
    const exprs = [first];
    while (this.isPunct(",")) {
      this.i++;
      exprs.push(this.assignment());
    }
    return { type: "seq", exprs, line: first.line };
  }

  private assignment(): Expr {
    const left = this.conditional();
    const token = this.peek;
    if (token.type === "punct" && ASSIGN.has(token.value)) {
      this.i++;
      if (left.type !== "name") fail(token.line, "only a variable can be assigned to.");
      return { type: "assign", op: token.value, target: left, value: this.assignment(), line: token.line };
    }
    if (token.type === "punct" && token.value.endsWith("=") && token.value.length > 1 && !Object.hasOwn(BINARY, token.value)) {
      fail(token.line, `the ${token.value} operator is not supported.`);
    }
    if (this.isPunct("=>")) fail(token.line, "arrow functions are not supported; use a function declaration.");
    return left;
  }

  private conditional(): Expr {
    const test = this.binary(1);
    if (!this.isPunct("?")) return test;
    this.i++;
    const then = this.assignment();
    this.expect(":");
    return { type: "cond", test, then, else: this.assignment(), line: test.line };
  }

  private binary(min: number): Expr {
    let left = this.unary();
    for (;;) {
      const token = this.peek;
      const op = token.type === "punct" || token.type === "name" ? token.value : "";
      if (Object.hasOwn(UNSUPPORTED_BINARY, op)) fail(token.line, `${UNSUPPORTED_BINARY[op]} is not supported.`);
      const prec = token.type === "punct" && Object.hasOwn(BINARY, op) ? BINARY[op] : undefined;
      if (prec === undefined || prec < min) return left;
      this.i++;
      // ** groups to the right; everything else to the left.
      const right = this.binary(op === "**" ? prec : prec + 1);
      left = { type: "binary", op, left, right, line: token.line };
    }
  }

  private unary(): Expr {
    const token = this.peek;
    if (token.type === "punct" && (token.value === "-" || token.value === "+" || token.value === "!")) {
      this.i++;
      const arg = this.unary();
      if (this.isPunct("**")) fail(token.line, "a unary operator before ** needs parentheses.");
      return { type: "unary", op: token.value, arg, line: token.line };
    }
    if (token.type === "punct" && (token.value === "++" || token.value === "--")) {
      this.i++;
      return { type: "update", op: token.value, prefix: true, target: this.unary(), line: token.line };
    }
    if (token.type === "punct" && token.value === "~") fail(token.line, "bitwise ~ is not supported.");
    if (token.type === "name" && (token.value === "typeof" || token.value === "delete" || token.value === "void")) {
      fail(token.line, `${token.value} is not supported.`);
    }
    let expr = this.postfix();
    const after = this.peek;
    if (after.type === "punct" && (after.value === "++" || after.value === "--") && !after.nl) {
      this.i++;
      expr = { type: "update", op: after.value, prefix: false, target: expr, line: after.line };
    }
    return expr;
  }

  private postfix(): Expr {
    let expr = this.primary();
    for (;;) {
      const token = this.peek;
      if (this.isPunct(".")) {
        this.i++;
        const name = this.next();
        if (name.type !== "name") fail(name.line, `expected a property name but found ${describe(name)}.`);
        expr = { type: "member", object: expr, property: (name as { value: string }).value, line: token.line };
      } else if (this.isPunct("[")) {
        this.i++;
        const property = this.expression();
        this.expect("]");
        expr = { type: "member", object: expr, property, line: token.line };
      } else if (this.isPunct("(")) {
        this.i++;
        const args: Expr[] = [];
        while (!this.isPunct(")")) {
          if (this.isPunct("...")) fail(this.peek.line, "spread arguments are not supported.");
          args.push(this.assignment());
          if (!this.isPunct(")")) this.expect(",");
        }
        this.i++;
        expr = { type: "call", callee: expr, args, line: token.line };
      } else if (this.isPunct("?.")) fail(token.line, "optional chaining (?.) is not supported.");
      else return expr;
    }
  }

  private primary(): Expr {
    const token = this.next();
    const line = token.line;
    switch (token.type) {
      case "num":
        return { type: "num", value: token.value, line };
      case "str":
        return { type: "str", value: token.value, line };
      case "template":
        return { type: "template", quasis: token.quasis, exprs: token.exprs.map((tokens) => new Parser(tokens).lone()), line };
      case "name":
        if (token.value === "function") fail(line, "function expressions are not supported; use a function declaration.");
        if (token.value === "new") fail(line, "new is not supported.");
        if (token.value === "this") fail(line, "this is not supported.");
        if (KEYWORDS.has(token.value)) fail(line, `unexpected '${token.value}'.`);
        return { type: "name", name: token.value, line };
      case "punct":
        if (token.value === "(") {
          const expr = this.expression();
          this.expect(")");
          return expr;
        }
        if (token.value === "[") fail(line, "arrays are not supported.");
        if (token.value === "{") fail(line, "object literals are not supported.");
        if (token.value === "/") fail(line, "regular expressions are not supported.");
        return fail(line, `unexpected ${describe(token)}.`);
      default:
        return fail(line, "the code ends too soon.");
    }
  }
}

function describe(token: Token): string {
  switch (token.type) {
    case "eof":
      return "the end of the code";
    case "num":
      return `the number ${token.value}`;
    case "str":
      return "a string";
    case "template":
      return "a template literal";
    default:
      return `'${token.value}'`;
  }
}

export function parseProgram(source: string): Stmt[] {
  return new Parser(lex(source)).program();
}
