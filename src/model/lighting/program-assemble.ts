// Instructions with symbolic jumps and constants, laid out into a program:
// the constant table, jump offsets, and the stack depth every path reaches.

import { CompileError } from "./program-lex";
import { encodeProgram, isJump, MAX_CONSTS, MAX_LOCALS, MAX_STACK, Op, OP_INFO, PROGRAM_MAX } from "./program-format";

export class Label {
  pos = -1;
}

export type Instr =
  | { kind: "op"; op: number; arg?: number }
  | { kind: "const"; value: number }
  | { kind: "jump"; op: number; target: Label }
  | { kind: "label"; label: Label };

export const op = (code: number, arg?: number): Instr => ({ kind: "op", op: code, arg });
export const konst = (value: number): Instr => ({ kind: "const", value });
export const jump = (code: number, target: Label): Instr => ({ kind: "jump", op: code, target });
export const mark = (label: Label): Instr => ({ kind: "label", label });

const size = (instr: Instr) => (instr.kind === "label" ? 0 : instr.kind === "jump" ? 3 : instr.kind === "const" ? 2 : 1 + (instr.arg === undefined ? 0 : 1));

const f32Bits = (value: number) => {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, value);
  return view.getUint32(0);
};

/** The deepest the stack gets on any path; throws if paths disagree. */
function maxDepth(code: Uint8Array): number {
  const depthAt = new Map<number, number>([[0, 0]]);
  const work = [0];
  let max = 0;
  while (work.length > 0) {
    const pc = work.pop() as number;
    if (pc >= code.length) continue;
    const info = OP_INFO.get(code[pc]);
    if (!info) throw new Error(`internal: opcode ${code[pc]}`);
    const depth = depthAt.get(pc) as number;
    if (depth < info.pops) throw new Error(`internal: stack underflow at ${pc}`);
    const after = depth - info.pops + info.pushes;
    max = Math.max(max, depth, after);
    if (info.ends) continue;
    const next = pc + 1 + info.operand;
    const successors = [];
    if (code[pc] !== Op.JMP) successors.push(next);
    if (isJump(code[pc])) successors.push(next + ((code[pc + 1] | (code[pc + 2] << 8)) << 16 >> 16));
    for (const target of successors) {
      const known = depthAt.get(target);
      if (known === undefined) {
        depthAt.set(target, after);
        work.push(target);
      } else if (known !== after) throw new Error(`internal: stack depth differs at ${target}`);
    }
  }
  return max;
}

export interface Assembled {
  bytes: Uint8Array;
  /** The constants before they were narrowed to f32, in table order. */
  consts: number[];
}

export function assemble(instrs: readonly Instr[], nLocals: number, loopMs: number): Assembled {
  if (nLocals > MAX_LOCALS) throw new CompileError(`The effect needs ${nLocals} variables; the keyboard holds ${MAX_LOCALS}.`);
  const consts: number[] = [];
  const constIndex = new Map<number, number>();
  let pos = 0;
  for (const instr of instrs) {
    if (instr.kind === "label") {
      if (instr.label.pos >= 0) throw new Error("internal: label placed twice");
      instr.label.pos = pos;
    } else if (instr.kind === "const") {
      const bits = Number.isNaN(instr.value) ? f32Bits(NaN) : f32Bits(instr.value);
      if (!constIndex.has(bits)) {
        constIndex.set(bits, consts.length);
        consts.push(instr.value);
      }
    }
    pos += size(instr);
  }
  const all = instrs.some((instr) => instr.kind === "label" && instr.label.pos === pos) ? [...instrs, op(Op.HALT)] : instrs;
  if (consts.length > MAX_CONSTS) throw new CompileError(`The effect needs ${consts.length} different numbers; the keyboard holds ${MAX_CONSTS}.`);

  const code: number[] = [];
  for (const instr of all) {
    if (instr.kind === "op") {
      code.push(instr.op);
      if (instr.arg !== undefined) code.push(instr.arg);
    } else if (instr.kind === "const") {
      code.push(Op.CONST, constIndex.get(Number.isNaN(instr.value) ? f32Bits(NaN) : f32Bits(instr.value)) as number);
    } else if (instr.kind === "jump") {
      if (instr.target.pos < 0) throw new Error("internal: jump to a label never placed");
      const offset = instr.target.pos - (code.length + 3);
      code.push(instr.op, offset & 0xff, (offset >> 8) & 0xff);
    }
  }
  const bytes = encodeProgram(
    consts.map((value) => Math.fround(value)),
    nLocals,
    Math.max(0, Math.min(0xffffffff, Math.round(loopMs))),
    Uint8Array.from(code),
  );
  if (bytes.length > PROGRAM_MAX) throw new CompileError(`The compiled effect is ${bytes.length} bytes; the keyboard takes at most ${PROGRAM_MAX}.`);
  const depth = maxDepth(Uint8Array.from(code));
  if (depth > MAX_STACK) throw new CompileError(`The effect nests too deeply: it needs ${depth} stack slots; the keyboard has ${MAX_STACK}.`);
  return { bytes, consts };
}
