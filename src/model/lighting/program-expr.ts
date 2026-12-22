// Compiling expressions: folding what the effect's settings decide, and code
// for what depends on the key and the time. Statements and function calls
// are in program-compile.ts, which extends this.

import { jump, konst, Label, mark, op, type Instr } from "./program-assemble";
import { MAX_LOCALS, Op } from "./program-format";
import { fail } from "./program-lex";
import type { Expr, Stmt } from "./program-parse";
import {
  BINARY_OPS, codeOp, discard, foldBinary, foldUnary, GLOBAL_FOLDS, joinKind, MATH_BINARY, MATH_CONSTANTS, MATH_UNARY, numCode, partsOf,
  runtimeKind, staticKind, staticOp, STRING_METHODS, textOf, truthy, type Kind, type Operand, type Static, type TextPart,
} from "./program-values";
import type { StudioParams } from "./studio";

export type FunctionStmt = Extract<Stmt, { type: "function" }>;

export type Binding =
  /** Static, text whose numbers are held, or a stable read. */
  | { tag: "value"; operand: Operand }
  | { tag: "local"; slot: number; kind: Kind | null; constant: boolean; isConst: boolean }
  | { tag: "function"; decl: FunctionStmt; scope: Scope };

export interface Frame {
  /** An inlined function: its returns jump to `end`; null for the effect itself. */
  end: Label | null;
  early: Kind[];
  loops: Array<{ brk: Label; cont: Label }>;
  top: Scope | null;
}

export class Scope {
  readonly vars = new Map<string, Binding>();
  readonly parent: Scope | null;
  readonly frame: Frame;
  constructor(parent: Scope | null, frame: Frame) {
    this.parent = parent;
    this.frame = frame;
  }
  lookup(name: string): Binding | undefined {
    return this.vars.get(name) ?? this.parent?.lookup(name);
  }
}

const COMPARISON = new Set(["<", "<=", ">", ">=", "==", "!=", "===", "!=="]);
const LITERALS: Record<string, Static> = { true: true, false: false, null: null };
const GLOBALS: Record<string, Static> = { undefined: undefined, NaN: NaN, Infinity: Infinity };

export const alwaysJumps = (code: readonly Instr[], label: Label) =>
  code.length === 1 && code[0].kind === "jump" && code[0].op === Op.JMP && code[0].target === label;

const isText = (operand: Operand) => operand.tag === "text" || (operand.tag === "static" && typeof operand.value === "string");

/** A value that stays a number or true/false at runtime: text cannot. */
export function valueCode(operand: Operand, line: number): Instr[] {
  if (isText(operand)) fail(line, "text can only be chosen or kept where the compiler knows it; at runtime only numbers exist.");
  return numCode(operand, line);
}

export abstract class ExprCompiler {
  slots = 0;
  protected readonly params: StudioParams;

  constructor(params: StudioParams) {
    this.params = params;
  }

  protected abstract inline(binding: Extract<Binding, { tag: "function" }>, args: Expr[], scope: Scope, line: number): Operand;
  protected abstract assign(target: string, value: Operand | null, op: string, scope: Scope, line: number): Operand;

  newSlot(line: number): number {
    if (this.slots >= MAX_LOCALS) fail(line, `the effect needs more than ${MAX_LOCALS} variables.`);
    return this.slots++;
  }

  private builtin(name: string, scope: Scope): boolean {
    return scope.lookup(name) === undefined && (name === "params" || name === "Math" || name === "fmod" || Object.hasOwn(GLOBAL_FOLDS, name));
  }

  expr(e: Expr, scope: Scope): Operand {
    switch (e.type) {
      case "num":
      case "str":
        return staticOp(e.value);
      case "template": {
        const parts: TextPart[] = [];
        e.quasis.forEach((quasi, i) => {
          parts.push(quasi);
          if (i < e.exprs.length) parts.push(...partsOf(this.expr(e.exprs[i], scope)));
        });
        return textOf(parts);
      }
      case "name":
        return this.name(e.name, scope, e.line);
      case "member":
        return this.member(e, scope);
      case "call":
        return this.call(e, scope);
      case "unary": {
        const arg = this.expr(e.arg, scope);
        if (arg.tag === "static") return staticOp(foldUnary(e.op, arg.value));
        const code = numCode(arg, e.line);
        if (e.op === "-") return codeOp([...code, op(Op.NEG)], "num");
        if (e.op === "!") return codeOp([...code, op(Op.NOT)], "bool");
        return codeOp(code, "num");
      }
      case "update": {
        if (e.target.type !== "name") return fail(e.line, `${e.op} needs a variable.`);
        return this.assign(e.target.name, staticOp(1), e.op === "++" ? (e.prefix ? "+=" : "x++") : e.prefix ? "-=" : "x--", scope, e.line);
      }
      case "assign":
        if (e.target.type !== "name") return fail(e.line, "only a variable can be assigned to.");
        return this.assign(e.target.name, this.expr(e.value, scope), e.op, scope, e.line);
      case "binary":
        if (e.op === "&&" || e.op === "||") return this.logical(e.op, e.left, e.right, scope, e.line);
        return this.binary(e.op, this.expr(e.left, scope), this.expr(e.right, scope), e.line);
      case "cond":
        return this.conditional(e.test, e.then, e.else, scope, e.line);
      case "seq": {
        const operands = e.exprs.map((item) => this.expr(item, scope));
        const last = operands.pop() as Operand;
        const before = operands.flatMap(discard);
        return before.length === 0 ? last : codeOp([...before, ...valueCode(last, e.line)], runtimeKind(last));
      }
    }
  }

  private name(name: string, scope: Scope, line: number): Operand {
    if (Object.hasOwn(LITERALS, name)) return staticOp(LITERALS[name]);
    const binding = scope.lookup(name);
    if (binding?.tag === "value") return binding.operand;
    if (binding?.tag === "local") return codeOp([op(Op.LOAD, binding.slot)], binding.kind ?? "num", binding.constant);
    if (binding?.tag === "function") return fail(line, `the function ${name} can only be called, not used as a value.`);
    if (Object.hasOwn(GLOBALS, name)) return staticOp(GLOBALS[name]);
    if (this.builtin(name, scope)) return fail(line, `${name} on its own is not supported.`);
    return fail(line, `${name} is not defined.`);
  }

  private member(e: Extract<Expr, { type: "member" }>, scope: Scope): Operand {
    const prop = this.propertyName(e.property, scope, e.line);
    if (e.object.type === "name" && this.builtin(e.object.name, scope)) {
      if (e.object.name === "params") {
        if (!Object.hasOwn(this.params, prop)) fail(e.line, `params.${prop} is not one of the effect's settings.`);
        return staticOp(this.params[prop]);
      }
      if (e.object.name === "Math" && MATH_CONSTANTS.has(prop)) return staticOp((Math as unknown as Record<string, number>)[prop]);
      return fail(e.line, `${e.object.name}.${prop} is not supported here.`);
    }
    const object = this.expr(e.object, scope);
    if (prop === "length" && object.tag === "static" && typeof object.value === "string") return staticOp(object.value.length);
    return fail(e.line, `the property .${prop} is not supported.`);
  }

  private propertyName(property: string | Expr, scope: Scope, line: number): string {
    if (typeof property === "string") return property;
    const key = this.expr(property, scope);
    if (key.tag !== "static") fail(line, "a [property] must be known while compiling.");
    return String((key as { value: Static }).value);
  }

  private call(e: Extract<Expr, { type: "call" }>, scope: Scope): Operand {
    const { callee, line } = e;
    if (callee.type === "name") {
      const binding = scope.lookup(callee.name);
      if (binding?.tag === "function") return this.inline(binding, e.args, scope, line);
      if (binding) return fail(line, `${callee.name} is not a function.`);
      const args = e.args.map((arg) => this.expr(arg, scope));
      if (callee.name === "fmod") return this.binary("%", args[0] ?? staticOp(undefined), args[1] ?? staticOp(undefined), line, args.slice(2));
      if (Object.hasOwn(GLOBAL_FOLDS, callee.name)) {
        if (args.every((arg) => arg.tag === "static")) return staticOp(GLOBAL_FOLDS[callee.name](...args.map((arg) => (arg as { value: Static }).value)));
        if (callee.name === "Number" && args.length === 1 && args[0].tag === "code") return codeOp(args[0].code, "num");
        return fail(line, `${callee.name}() only works on values known while compiling.`);
      }
      return fail(line, `${callee.name}() is not supported.`);
    }
    if (callee.type === "member") {
      const method = this.propertyName(callee.property, scope, line);
      if (callee.object.type === "name" && callee.object.name === "Math" && this.builtin("Math", scope)) return this.math(method, e.args, scope, line);
      const object = this.expr(callee.object, scope);
      const args = e.args.map((arg) => this.expr(arg, scope));
      if (object.tag === "static" && args.every((arg) => arg.tag === "static")) {
        const values = args.map((arg) => (arg as { value: Static }).value);
        if (typeof object.value === "string" && STRING_METHODS.has(method)) {
          const fn = (String.prototype as unknown as Record<string, (...a: Static[]) => Static>)[method];
          return staticOp(fn.apply(object.value, values));
        }
        if (typeof object.value === "number" && (method === "toFixed" || method === "toString")) {
          return staticOp(method === "toFixed" ? object.value.toFixed(Number(values[0] ?? 0)) : object.value.toString(values[0] as number | undefined));
        }
      }
      return fail(line, `.${method}() is not supported${object.tag === "static" ? "" : " on values computed at runtime"}.`);
    }
    return fail(line, "this kind of call is not supported.");
  }

  private math(name: string, argExprs: Expr[], scope: Scope, line: number): Operand {
    if (name === "random") fail(line, "Math.random() is not supported: the keyboard has no random numbers; derive noise from nx, ny and t instead.");
    const args = argExprs.map((arg) => this.expr(arg, scope));
    const fn = (Math as unknown as Record<string, (...a: number[]) => number>)[name];
    const arity = Object.hasOwn(MATH_UNARY, name) ? 1 : Object.hasOwn(MATH_BINARY, name) ? 2 : name === "min" || name === "max" ? Infinity : 0;
    if (arity === 0) return fail(line, `Math.${name}() is not supported.`);
    if (args.every((arg) => arg.tag === "static")) return staticOp(fn(...args.map((arg) => Number((arg as { value: Static }).value))));
    if (arity === Infinity) {
      const statics = args.filter((arg) => arg.tag === "static").map((arg) => Number((arg as { value: Static }).value));
      const opcode = name === "min" ? Op.MIN : Op.MAX;
      const code = args.filter((arg) => arg.tag !== "static").flatMap((arg, i) => [...numCode(arg, line), ...(i > 0 ? [op(opcode)] : [])]);
      if (statics.length > 0) code.push(konst(fn(...statics)), op(opcode));
      return codeOp(code, "num");
    }
    const used = Array.from({ length: arity }, (_, i) => args[i] ?? staticOp(undefined));
    const extra = args.slice(arity).flatMap(discard);
    return codeOp([...used.flatMap((arg) => numCode(arg, line)), ...extra, op(MATH_UNARY[name] ?? MATH_BINARY[name])], "num");
  }

  binary(operator: string, left: Operand, right: Operand, line: number, extra: Operand[] = []): Operand {
    const after = extra.flatMap(discard);
    if (left.tag === "static" && right.tag === "static" && after.length === 0) return staticOp(foldBinary(operator, left.value, right.value));
    if (operator === "+" && (isText(left) || isText(right))) {
      if (after.length > 0) fail(line, "extra arguments with side effects are not supported here.");
      return textOf([...partsOf(left), ...partsOf(right)]);
    }
    const kind: Kind = COMPARISON.has(operator) ? "bool" : "num";
    if (operator === "===" || operator === "!==" || operator === "==" || operator === "!=") {
      const kinds = [left, right].map((side) => (side.tag === "static" ? staticKind(side.value) : side.tag === "code" ? side.kind : "str"));
      const strict = operator.length === 3;
      if (kinds.includes("mixed")) fail(line, `${operator} compares a value that may be a number or true/false.`);
      const nullish = [left, right].some((side) => side.tag === "static" && side.value === null);
      if ((strict && kinds[0] !== kinds[1]) || nullish) {
        // JavaScript's answer does not depend on the runtime value here.
        const same = left.tag === "static" && right.tag === "static" ? foldBinary(operator, left.value, right.value) : operator.startsWith("!");
        return codeOp([...discard(left), ...discard(right), ...after, konst(same ? 1 : 0)], "bool");
      }
    }
    return codeOp([...numCode(left, line), ...numCode(right, line), ...after, op(BINARY_OPS[operator])], kind);
  }

  private logical(operator: "&&" | "||", leftExpr: Expr, rightExpr: Expr, scope: Scope, line: number): Operand {
    const left = this.expr(leftExpr, scope);
    if (left.tag === "static") return truthy(left.value) === (operator === "&&") ? this.expr(rightExpr, scope) : left;
    const right = this.expr(rightExpr, scope);
    const end = new Label();
    const code = [...valueCode(left, line), op(Op.DUP), jump(operator === "&&" ? Op.JZ : Op.JNZ, end), op(Op.POP), ...valueCode(right, line), mark(end)];
    return codeOp(code, joinKind(runtimeKind(left), runtimeKind(right)));
  }

  private conditional(test: Expr, thenExpr: Expr, elseExpr: Expr, scope: Scope, line: number): Operand {
    const otherwise = new Label();
    const check = this.jumpIf(test, false, otherwise, scope);
    if (check.length === 0) return this.expr(thenExpr, scope);
    if (alwaysJumps(check, otherwise)) return this.expr(elseExpr, scope);
    const yes = this.expr(thenExpr, scope);
    const no = this.expr(elseExpr, scope);
    const end = new Label();
    const code = [...check, ...valueCode(yes, line), jump(Op.JMP, end), mark(otherwise), ...valueCode(no, line), mark(end)];
    return codeOp(code, joinKind(runtimeKind(yes), runtimeKind(no)));
  }

  /** Code that jumps to `label` when `e` is truthy (`sense`) or falsy; nothing
   *  when it never does, a lone JMP when it always does. */
  jumpIf(e: Expr, sense: boolean, label: Label, scope: Scope): Instr[] {
    if (e.type === "unary" && e.op === "!") return this.jumpIf(e.arg, !sense, label, scope);
    if (e.type === "binary" && (e.op === "&&" || e.op === "||")) {
      if ((e.op === "&&") !== sense) {
        const first = this.jumpIf(e.left, sense, label, scope);
        return alwaysJumps(first, label) ? first : [...first, ...this.jumpIf(e.right, sense, label, scope)];
      }
      const skip = new Label();
      const first = this.jumpIf(e.left, !sense, skip, scope);
      if (alwaysJumps(first, skip)) return [];
      const second = this.jumpIf(e.right, sense, label, scope);
      return first.length === 0 ? second : [...first, ...second, mark(skip)];
    }
    const operand = this.expr(e, scope);
    if (operand.tag === "static") return truthy(operand.value) === sense ? [jump(Op.JMP, label)] : [];
    if (operand.tag === "text") return fail(e.line, "text built from runtime values cannot be a condition.");
    return [...operand.code, jump(sense ? Op.JNZ : Op.JZ, label)];
  }
}
