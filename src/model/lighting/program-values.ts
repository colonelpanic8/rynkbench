// What an expression compiles to: a value known while compiling (the effect's
// settings and everything computed from them alone), code that leaves a
// number on the stack, or text with numbers computed at runtime in it.

import { konst, op, type Instr } from "./program-assemble";
import { Op } from "./program-format";
import { fail } from "./program-lex";

export type Static = number | string | boolean | undefined | null;
/** What a runtime value is in JavaScript: the VM holds both as numbers. */
export type Kind = "num" | "bool" | "mixed";

export interface Hole {
  code: Instr[];
  kind: Kind;
  /** Code that runs before the text's later holes but writes no text. */
  silent?: boolean;
  stable?: boolean;
}

export type TextPart = string | Hole;

export type Operand =
  | { tag: "static"; value: Static }
  /** `stable`: one read of a value that never changes, so it can be repeated. */
  | { tag: "code"; code: Instr[]; kind: Kind; stable?: boolean }
  | { tag: "text"; parts: TextPart[] };

export const staticOp = (value: Static): Operand => ({ tag: "static", value });
export const codeOp = (code: Instr[], kind: Kind, stable = false): Operand => ({ tag: "code", code, kind, ...(stable ? { stable } : {}) });

export const joinKind = (a: Kind, b: Kind): Kind => (a === b ? a : "mixed");

export function staticKind(value: Static): Kind | "str" | "undef" {
  if (typeof value === "number") return "num";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "string") return "str";
  return "undef";
}

export const isPure = (code: readonly Instr[]) => !code.some((instr) => instr.kind === "op" && instr.op === Op.STORE);

/** The operand as code leaving a number, converted as JavaScript does. */
export function numCode(operand: Operand, line: number): Instr[] {
  if (operand.tag === "code") return operand.code;
  if (operand.tag === "static") return [konst(Number(operand.value))];
  return fail(line, "text built from runtime values can only be returned as a colour, not used as a number.");
}

export function runtimeKind(operand: Operand): Kind {
  if (operand.tag === "code") return operand.kind;
  return operand.tag === "static" && typeof operand.value === "boolean" ? "bool" : "num";
}

/** Code for evaluating the operand and dropping its value. */
export function discard(operand: Operand): Instr[] {
  if (operand.tag === "static") return [];
  if (operand.tag === "text") return operand.parts.flatMap((part) => (typeof part === "string" ? [] : discard(codeOp(part.code, part.kind))));
  const { code } = operand;
  if (isPure(code)) return [];
  const last = code[code.length - 1];
  const before = code[code.length - 2];
  if (last?.kind === "op" && last.op === Op.STORE && before?.kind === "op" && before.op === Op.DUP) return [...code.slice(0, -2), last];
  return [...code, op(Op.POP)];
}

export function textOf(parts: TextPart[]): Operand {
  const merged: TextPart[] = [];
  for (const part of parts) {
    const last = merged[merged.length - 1];
    if (typeof part === "string" && typeof last === "string") merged[merged.length - 1] = last + part;
    else if (part !== "") merged.push(part);
  }
  if (merged.every((part) => typeof part === "string")) return staticOp(merged.join(""));
  return { tag: "text", parts: merged };
}

export function partsOf(operand: Operand): TextPart[] {
  if (operand.tag === "static") return [String(operand.value)];
  if (operand.tag === "text") return operand.parts;
  return [{ code: operand.code, kind: operand.kind, ...(operand.stable ? { stable: true } : {}) }];
}

export const truthy = (value: Static) => Boolean(value);

// JavaScript's own operators on values known while compiling, so folding
// follows its coercions exactly.
type Loose = number;
export function foldBinary(operator: string, left: Static, right: Static): Static {
  const a = left as Loose;
  const b = right as Loose;
  switch (operator) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    case "%":
      return a % b;
    case "**":
      return a ** b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "==":
      return left == right;
    case "!=":
      return left != right;
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    default:
      throw new Error(`internal: operator ${operator}`);
  }
}

export function foldUnary(operator: string, value: Static): Static {
  if (operator === "!") return !value;
  if (operator === "-") return -(value as Loose);
  return Number(value);
}

export const BINARY_OPS: Record<string, number> = {
  "+": Op.ADD, "-": Op.SUB, "*": Op.MUL, "/": Op.DIV, "%": Op.MOD, "**": Op.POW,
  "<": Op.LT, "<=": Op.LE, ">": Op.GT, ">=": Op.GE, "==": Op.EQ, "!=": Op.NE, "===": Op.EQ, "!==": Op.NE,
};

export const MATH_UNARY: Record<string, number> = {
  sin: Op.SIN, cos: Op.COS, tan: Op.TAN, asin: Op.ASIN, acos: Op.ACOS, atan: Op.ATAN, sqrt: Op.SQRT, exp: Op.EXP, log: Op.LOG,
  abs: Op.ABS, floor: Op.FLOOR, ceil: Op.CEIL, round: Op.ROUND, trunc: Op.TRUNC, sign: Op.SIGN,
};
export const MATH_BINARY: Record<string, number> = { atan2: Op.ATAN2, pow: Op.POW };
export const MATH_CONSTANTS = new Set(["PI", "E", "LN2", "LN10", "LOG2E", "LOG10E", "SQRT2", "SQRT1_2"]);

/** String methods that fold when the string and arguments are known while compiling. */
export const STRING_METHODS = new Set([
  "replace", "replaceAll", "substring", "substr", "slice", "toLowerCase", "toUpperCase", "trim", "trimStart", "trimEnd", "padStart", "padEnd",
  "charAt", "indexOf", "lastIndexOf", "startsWith", "endsWith", "includes", "repeat", "concat", "at",
]);
export const GLOBAL_FOLDS: Record<string, (...args: Static[]) => Static> = {
  parseInt: (text, radix) => parseInt(String(text), radix === undefined ? undefined : Number(radix)),
  parseFloat: (text) => parseFloat(String(text)),
  String: (...args) => (args.length ? String(args[0]) : ""),
  Number: (...args) => (args.length ? Number(args[0]) : 0),
  isNaN: (value) => Number.isNaN(Number(value)),
};
