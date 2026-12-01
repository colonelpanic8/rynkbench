// Compiles an RGB Studio effect, with its settings fixed, into a program the
// keyboard runs for each LED (program-format.ts). Settings fold into
// constants; functions are inlined at each call; loops become jumps. What the
// subset cannot express is an error naming it, never a different program.

import { assemble, jump, Label, mark, op, type Instr } from "./program-assemble";
import { compileColour } from "./program-colour";
import { alwaysJumps, ExprCompiler, Scope, valueCode, type Binding, type Frame, type FunctionStmt } from "./program-expr";
import { Op } from "./program-format";
import { CompileError, fail } from "./program-lex";
import { parseProgram, type Declarator, type Expr, type Stmt } from "./program-parse";
import { codeOp, discard, partsOf, runtimeKind, staticOp, textOf, type Operand, type TextPart } from "./program-values";
import type { StudioEffect, StudioParams } from "./studio";

export interface CompiledStudioProgram {
  bytes: Uint8Array;
  /** The program's constants before they were narrowed to f32. */
  consts: number[];
}

interface Out {
  code: Instr[];
  /** Control never reaches the statement after this one. */
  ends: boolean;
}

const none: Out = { code: [], ends: false };
const INPUTS = ["nx", "ny", "t"];

/** Names that are ever assigned after their declaration: only these need to
 *  live in a variable; every other name is bound once to what it holds. */
function changedNames(body: readonly Stmt[]): Set<string> {
  const changed = new Set<string>();
  const declaredVar = new Set<string>(INPUTS);
  const expr = (e: Expr | null): void => {
    if (!e) return;
    switch (e.type) {
      case "assign":
      case "update":
        if (e.target.type === "name") changed.add(e.target.name);
        if (e.type === "assign") expr(e.value);
        return;
      case "template":
        return e.exprs.forEach(expr);
      case "member":
        expr(e.object);
        if (typeof e.property !== "string") expr(e.property);
        return;
      case "call":
        expr(e.callee);
        return e.args.forEach(expr);
      case "unary":
        return expr(e.arg);
      case "binary":
        expr(e.left);
        return expr(e.right);
      case "cond":
        [e.test, e.then, e.else].forEach(expr);
        return;
      case "seq":
        return e.exprs.forEach(expr);
      default:
        return;
    }
  };
  const stmt = (s: Stmt | null): void => {
    if (!s) return;
    switch (s.type) {
      case "decl":
        for (const d of s.decls) {
          // A var may be declared again, which assigns it.
          if (s.kind === "var" && declaredVar.has(d.name)) changed.add(d.name);
          if (s.kind === "var") declaredVar.add(d.name);
          expr(d.init);
        }
        return;
      case "function":
      case "block":
        return s.body.forEach(stmt);
      case "return":
        return expr(s.arg);
      case "if":
        expr(s.test);
        stmt(s.then);
        return stmt(s.else);
      case "for":
        stmt(s.init);
        expr(s.test);
        expr(s.update);
        return stmt(s.body);
      case "while":
      case "do":
        expr(s.test);
        return stmt(s.body);
      case "expr":
        return expr(s.expr);
      default:
        return;
    }
  };
  body.forEach(stmt);
  return changed;
}

/** `x++` alone as a statement: its old value is not needed. */
const asStatement = (e: Expr): Expr =>
  e.type === "update" ? { ...e, prefix: true } : e.type === "seq" ? { ...e, exprs: e.exprs.map(asStatement) } : e;

class Compiler extends ExprCompiler {
  private readonly active: FunctionStmt[] = [];

  private readonly changed: Set<string>;

  constructor(params: StudioParams, changed: Set<string>) {
    super(params);
    this.changed = changed;
  }

  effect(body: Stmt[]): Instr[] {
    const frame: Frame = { end: null, early: [], loops: [], top: null };
    const root = new Scope(null, frame);
    frame.top = root;
    const code: Instr[] = [];
    INPUTS.forEach((name, index) => {
      if (this.changed.has(name)) {
        const slot = this.newSlot(1);
        code.push(op(Op.INPUT, index), op(Op.STORE, slot));
        root.vars.set(name, { tag: "local", slot, kind: "num", constant: false, isConst: false });
      } else root.vars.set(name, { tag: "value", operand: codeOp([op(Op.INPUT, index)], "num", true) });
    });
    const out = this.block(body, root);
    return [...code, ...out.code, ...(out.ends ? [] : [op(Op.HALT)])];
  }

  private block(body: readonly Stmt[], scope: Scope): Out {
    for (const s of body) {
      if (s.type !== "function") continue;
      if (scope.vars.has(s.name)) fail(s.line, `${s.name} is declared twice.`);
      scope.vars.set(s.name, { tag: "function", decl: s, scope });
    }
    const code: Instr[] = [];
    for (const s of body) {
      const out = this.statement(s, scope);
      code.push(...out.code);
      if (out.ends) return { code, ends: true };
    }
    return { code, ends: false };
  }

  private statement(s: Stmt, scope: Scope): Out {
    const { frame } = scope;
    switch (s.type) {
      case "block":
        return this.block(s.body, new Scope(scope, frame));
      case "empty":
      case "function":
        return none;
      case "expr":
        return { code: discard(this.expr(asStatement(s.expr), scope)), ends: false };
      case "decl":
        return { code: s.decls.flatMap((d) => this.declare(s.kind, d, scope)), ends: false };
      case "return":
        return frame.end ? this.earlyReturn(s.arg, scope, s.line) : { code: this.colourReturn(s.arg, scope, s.line), ends: true };
      case "if":
        return this.ifStatement(s, scope);
      case "break":
      case "continue": {
        const loop = frame.loops[frame.loops.length - 1];
        if (!loop) fail(s.line, `${s.type} outside a loop.`);
        return { code: [jump(Op.JMP, s.type === "break" ? loop.brk : loop.cont)], ends: true };
      }
      default:
        return this.loop(s, scope);
    }
  }

  private ifStatement(s: Extract<Stmt, { type: "if" }>, scope: Scope): Out {
    const otherwise = new Label();
    const check = this.jumpIf(s.test, false, otherwise, scope);
    if (check.length === 0) return this.statement(s.then, scope);
    if (alwaysJumps(check, otherwise)) return s.else ? this.statement(s.else, scope) : none;
    const yes = this.statement(s.then, scope);
    if (!s.else) return { code: [...check, ...yes.code, mark(otherwise)], ends: false };
    const no = this.statement(s.else, scope);
    const end = new Label();
    return {
      code: [...check, ...yes.code, ...(yes.ends ? [] : [jump(Op.JMP, end)]), mark(otherwise), ...no.code, mark(end)],
      ends: yes.ends && no.ends,
    };
  }

  private loop(s: Extract<Stmt, { type: "for" | "while" | "do" }>, outer: Scope): Out {
    const scope = new Scope(outer, outer.frame);
    const [top, cont, end] = [new Label(), new Label(), new Label()];
    const init = s.type === "for" && s.init ? this.statement(s.init, scope).code : [];
    const check = s.type !== "do" && s.test ? this.jumpIf(s.test, false, end, scope) : [];
    if (alwaysJumps(check, end)) return { code: init, ends: false };
    scope.frame.loops.push({ brk: end, cont });
    const body = this.statement(s.body, scope);
    scope.frame.loops.pop();
    if (s.type === "do") return { code: [mark(top), ...body.code, mark(cont), ...this.jumpIf(s.test, true, top, scope), mark(end)], ends: false };
    const update = s.type === "for" && s.update ? discard(this.expr(asStatement(s.update), scope)) : [];
    return { code: [...init, mark(top), ...check, ...body.code, mark(cont), ...update, jump(Op.JMP, top), mark(end)], ends: false };
  }

  /** Binds a declared name (or a function's parameter) to its first value. */
  private bind(scope: Scope, name: string, value: Operand, isConst: boolean, line: number): Instr[] {
    if (!this.changed.has(name)) {
      if (value.tag === "static" || (value.tag === "code" && value.stable)) {
        scope.vars.set(name, { tag: "value", operand: value });
        return [];
      }
      if (value.tag === "text") {
        const code: Instr[] = [];
        const parts: TextPart[] = [];
        for (const part of value.parts) {
          if (typeof part === "string") parts.push(part);
          else if (part.silent) code.push(...part.code);
          else if (part.stable) parts.push(part);
          else {
            const slot = this.newSlot(line);
            code.push(...part.code, op(Op.STORE, slot));
            parts.push({ code: [op(Op.LOAD, slot)], kind: part.kind, stable: true });
          }
        }
        scope.vars.set(name, { tag: "value", operand: textOf(parts) });
        return code;
      }
    }
    if (value.tag === "text" || (value.tag === "static" && typeof value.value === "string")) {
      fail(line, `${name} holds text and is changed later; only numbers can change while the effect runs.`);
    }
    const code = valueCode(value, line);
    const slot = this.newSlot(line);
    const constant = !this.changed.has(name);
    scope.vars.set(name, { tag: "local", slot, kind: runtimeKind(value), constant, isConst });
    return [...code, op(Op.STORE, slot)];
  }

  private declare(kind: "let" | "const" | "var", d: Declarator, scope: Scope): Instr[] {
    const target = kind === "var" ? (scope.frame.top as Scope) : scope;
    if (target.vars.has(d.name)) {
      if (kind !== "var") fail(d.line, `${d.name} is declared twice.`);
      return d.init ? discard(this.assign(d.name, this.expr(d.init, scope), "=", scope, d.line)) : [];
    }
    if (d.init) return this.bind(target, d.name, this.expr(d.init, scope), kind === "const", d.line);
    if (!this.changed.has(d.name)) {
      target.vars.set(d.name, { tag: "value", operand: staticOp(undefined) });
      return [];
    }
    const slot = this.newSlot(d.line);
    target.vars.set(d.name, { tag: "local", slot, kind: null, constant: false, isConst: false });
    return [...valueCode(staticOp(NaN), d.line), op(Op.STORE, slot)];
  }

  protected assign(name: string, value: Operand | null, operator: string, scope: Scope, line: number): Operand {
    const binding = scope.lookup(name);
    if (!binding) return fail(line, `${name} is not declared.`);
    if (binding.tag !== "local") return fail(line, `${name} cannot be changed.`);
    if (binding.isConst) return fail(line, `${name} is a const and cannot be changed.`);
    const current = codeOp([op(Op.LOAD, binding.slot)], binding.kind ?? "num");
    const postfix = operator === "x++" || operator === "x--";
    const rhs = postfix
      ? this.binary(operator === "x++" ? "+" : "-", codeOp([op(Op.LOAD, binding.slot), op(Op.DUP)], "num"), staticOp(1), line)
      : operator === "="
        ? (value as Operand)
        : this.binary(operator.slice(0, -1), current, value as Operand, line);
    const code = valueCode(rhs, line);
    const kind = runtimeKind(rhs);
    if (binding.kind === null) binding.kind = kind;
    else if (binding.kind !== kind) fail(line, `${name} changes between a number and true/false, which is not supported.`);
    // A postfix update leaves the old value below the new one.
    return codeOp(postfix ? [...code, op(Op.STORE, binding.slot)] : [...code, op(Op.DUP), op(Op.STORE, binding.slot)], kind);
  }

  private earlyReturn(arg: Expr | null, scope: Scope, line: number): Out {
    const value = arg ? this.expr(arg, scope) : staticOp(undefined);
    if (value.tag === "text" || (value.tag === "static" && typeof value.value === "string")) {
      fail(line, "a function can return text only from its last statement.");
    }
    scope.frame.early.push(runtimeKind(value));
    return { code: [...valueCode(value, line), jump(Op.JMP, scope.frame.end as Label)], ends: true };
  }

  private colourReturn(arg: Expr | null, scope: Scope, line: number): Instr[] {
    if (!arg) return [op(Op.HALT)];
    if (arg.type === "cond") {
      const otherwise = new Label();
      const check = this.jumpIf(arg.test, false, otherwise, scope);
      if (check.length === 0) return this.colourReturn(arg.then, scope, line);
      if (alwaysJumps(check, otherwise)) return this.colourReturn(arg.else, scope, line);
      return [...check, ...this.colourReturn(arg.then, scope, line), mark(otherwise), ...this.colourReturn(arg.else, scope, line)];
    }
    const value = this.expr(arg, scope);
    if (value.tag === "static" && (value.value === undefined || value.value === null)) return [op(Op.HALT)];
    if (value.tag === "code" || (value.tag === "static" && typeof value.value !== "string")) {
      fail(line, "the effect returns a number; Studio expects a colour string such as `hsl(${h}, 100%, 50%)`.");
    }
    return compileColour(partsOf(value), line);
  }

  protected inline(binding: Extract<Binding, { tag: "function" }>, argExprs: Expr[], caller: Scope, line: number): Operand {
    const { decl } = binding;
    if (this.active.includes(decl)) fail(line, `${decl.name} calls itself; recursion is not supported.`);
    const args = argExprs.map((arg) => this.expr(arg, caller));
    const frame: Frame = { end: new Label(), early: [], loops: [], top: null };
    const scope = new Scope(binding.scope, frame);
    frame.top = scope;
    const code: Instr[] = [];
    decl.params.forEach((name, i) => code.push(...this.bind(scope, name, args[i] ?? staticOp(undefined), false, line)));
    code.push(...args.slice(decl.params.length).flatMap(discard));

    this.active.push(decl);
    const last = decl.body[decl.body.length - 1];
    const finalReturn = last?.type === "return" ? last : null;
    const body = this.block(finalReturn ? decl.body.slice(0, -1) : decl.body, scope);
    code.push(...body.code);
    let final: Operand | null = null;
    if (!body.ends) final = finalReturn?.arg ? this.expr(finalReturn.arg, scope) : staticOp(undefined);
    this.active.pop();

    const textual = final !== null && (final.tag === "text" || (final.tag === "static" && typeof final.value === "string"));
    if (frame.early.length === 0 && final) {
      if (code.length === 0) return final;
      if (textual) return textOf([{ code, kind: "num", silent: true }, ...partsOf(final)]);
      return codeOp([...code, ...valueCode(final, line)], runtimeKind(final));
    }
    if (textual) fail(line, `${decl.name} returns text from more than one place.`);
    const kinds = final ? [...frame.early, runtimeKind(final)] : frame.early;
    const kind = kinds.reduce((a, b) => (a === b ? a : "mixed"));
    return codeOp([...code, ...(final ? valueCode(final, line) : []), mark(frame.end as Label)], kind);
  }
}

/** The effect as a keyboard program with `params` fixed, or why it cannot be one. */
export function compileStudioProgram(
  effect: StudioEffect,
  params: StudioParams,
  options: { loopMs: number },
): CompiledStudioProgram | { error: string } {
  try {
    const body = parseProgram(effect.body);
    const compiler = new Compiler(params, changedNames(body));
    const code = compiler.effect(body);
    return assemble(code, compiler.slots, options.loopMs);
  } catch (error) {
    if (error instanceof CompileError) return { error: error.message };
    throw error;
  }
}
