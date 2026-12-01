// The reference interpreter for effect programs: what the firmware computes
// for one LED, in f32 as the firmware does.

import type { LightingRgb8 } from "../lighting-types";
import { INSTRUCTION_BUDGET, MAX_STACK, Op, validateStudioProgram, type StudioProgram } from "./program-format";
import { hslToRgb } from "./studio";

export interface ProgramOutput {
  model: "rgba" | "hsla";
  values: [number, number, number, number];
}

const truthy = (value: number) => value !== 0 && !Number.isNaN(value);

/** JS Math.sign, which keeps NaN and signed zeros. */
const sign = (value: number) => Math.sign(value);

const UNARY: ReadonlyMap<number, (a: number) => number> = new Map([
  [Op.NEG, (a: number) => -a],
  [Op.NOT, (a: number) => (truthy(a) ? 0 : 1)],
  [Op.SIN, Math.sin],
  [Op.COS, Math.cos],
  [Op.TAN, Math.tan],
  [Op.ASIN, Math.asin],
  [Op.ACOS, Math.acos],
  [Op.ATAN, Math.atan],
  [Op.SQRT, Math.sqrt],
  [Op.EXP, Math.exp],
  [Op.LOG, Math.log],
  [Op.ABS, Math.abs],
  [Op.FLOOR, Math.floor],
  [Op.CEIL, Math.ceil],
  [Op.TRUNC, Math.trunc],
  [Op.SIGN, sign],
]);

const BINARY: ReadonlyMap<number, (a: number, b: number) => number> = new Map([
  [Op.ADD, (a: number, b: number) => a + b],
  [Op.SUB, (a: number, b: number) => a - b],
  [Op.MUL, (a: number, b: number) => a * b],
  [Op.DIV, (a: number, b: number) => a / b],
  // An f32 remainder is exact, so JS's on the widened values is the firmware's.
  [Op.MOD, (a: number, b: number) => a % b],
  [Op.LT, (a: number, b: number) => (a < b ? 1 : 0)],
  [Op.LE, (a: number, b: number) => (a <= b ? 1 : 0)],
  [Op.GT, (a: number, b: number) => (a > b ? 1 : 0)],
  [Op.GE, (a: number, b: number) => (a >= b ? 1 : 0)],
  [Op.EQ, (a: number, b: number) => (a === b ? 1 : 0)],
  [Op.NE, (a: number, b: number) => (a !== b ? 1 : 0)],
  [Op.ATAN2, Math.atan2],
  [Op.POW, Math.pow],
  [Op.MIN, (a: number, b: number) => Math.min(a, b)],
  [Op.MAX, (a: number, b: number) => Math.max(a, b)],
]);

/** Runs a validated program for one LED. Null is unlit: HALT, falling off the
 *  end, a stack fault or the budget running out. `round` narrows every value
 *  (f32 by default; tests pass the identity to check logic against Studio). */
export function executeProgram(
  program: StudioProgram,
  nx: number,
  ny: number,
  t: number,
  round: (value: number) => number = Math.fround,
): ProgramOutput | null {
  const { code, consts } = program;
  const inputs = [round(nx), round(ny), round(t)];
  const locals = new Array<number>(program.nLocals).fill(0);
  const stack: number[] = [];
  const push = (value: number) => {
    if (stack.length >= MAX_STACK) return false;
    stack.push(round(value));
    return true;
  };
  let pc = 0;
  for (let executed = 0; pc < code.length; executed++) {
    if (executed >= INSTRUCTION_BUDGET) return null;
    const op = code[pc];
    const arg = code[pc + 1];
    const unary = UNARY.get(op);
    const binary = BINARY.get(op);
    if (unary) {
      if (stack.length < 1) return null;
      push(unary(stack.pop() as number));
      pc += 1;
    } else if (binary) {
      if (stack.length < 2) return null;
      const b = stack.pop() as number;
      push(binary(stack.pop() as number, b));
      pc += 1;
    } else if (op === Op.ROUND) {
      if (stack.length < 1) return null;
      push(Math.floor(round((stack.pop() as number) + 0.5)));
      pc += 1;
    } else if (op === Op.JMP || op === Op.JZ || op === Op.JNZ) {
      const target = pc + 3 + ((code[pc + 1] | (code[pc + 2] << 8)) << 16 >> 16);
      if (op === Op.JMP) {
        pc = target;
        continue;
      }
      if (stack.length < 1) return null;
      const jump = truthy(stack.pop() as number) === (op === Op.JNZ);
      pc = jump ? target : pc + 3;
    } else if (op === Op.RET_RGBA || op === Op.RET_HSLA) {
      if (stack.length < 4) return null;
      const values = stack.splice(-4) as [number, number, number, number];
      return { model: op === Op.RET_RGBA ? "rgba" : "hsla", values };
    } else {
      switch (op) {
        case Op.HALT:
          return null;
        case Op.CONST:
          if (!push(consts[arg])) return null;
          break;
        case Op.LOAD:
          if (!push(locals[arg])) return null;
          break;
        case Op.STORE:
          if (stack.length < 1) return null;
          locals[arg] = stack.pop() as number;
          break;
        case Op.INPUT:
          if (!push(inputs[arg])) return null;
          break;
        case Op.DUP:
          if (stack.length < 1 || !push(stack[stack.length - 1])) return null;
          break;
        case Op.POP:
          if (stack.length < 1) return null;
          stack.pop();
          break;
        default:
          return null;
      }
      pc += op === Op.DUP || op === Op.POP ? 1 : 2;
    }
  }
  return null;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A program's output over an unlit LED, rounded as Studio rounds its colours. */
export function programColor(output: ProgramOutput | null): LightingRgb8 {
  const off = { r: 0, g: 0, b: 0 };
  if (!output || output.values.some(Number.isNaN)) return off;
  const [x, y, z, alpha] = output.values;
  const rgb = output.model === "rgba" ? [x, y, z] : hslToRgb(x, y, z);
  if (rgb.some(Number.isNaN)) return off;
  const a = clamp(alpha, 0, 1);
  const [r, g, b] = rgb.map((channel) => Math.round(clamp(channel, 0, 255) * a));
  return { r, g, b };
}

/** The colour the keyboard shows for one LED at (nx, ny) and `t` seconds. Throws for an invalid program. */
export function runStudioProgram(bytes: Uint8Array, nx: number, ny: number, t: number): LightingRgb8 {
  const program = validateStudioProgram(bytes);
  if ("error" in program) throw new Error(program.error);
  return programColor(executeProgram(program, nx, ny, t));
}
