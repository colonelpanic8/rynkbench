// The keyboard's effect program format (v1): a header, an f32 constant table
// and bytecode that the firmware runs once per LED per frame. The compiler
// (program-compile.ts) writes it, the reference VM (program-vm.ts) runs it.

export const PROGRAM_MAGIC = [0x52, 0x4b, 0x46, 0x58]; // "RKFX"
export const PROGRAM_VERSION = 1;
export const PROGRAM_HEADER = 14;
export const PROGRAM_MAX = 1024;
export const MAX_LOCALS = 64;
export const MAX_CONSTS = 255;
export const MAX_STACK = 32;
export const INSTRUCTION_BUDGET = 4096;
export const INPUT_COUNT = 3;

export const Op = {
  HALT: 0x00,
  CONST: 0x01,
  LOAD: 0x02,
  STORE: 0x03,
  INPUT: 0x04,
  DUP: 0x05,
  POP: 0x06,
  ADD: 0x10,
  SUB: 0x11,
  MUL: 0x12,
  DIV: 0x13,
  MOD: 0x14,
  NEG: 0x15,
  LT: 0x18,
  LE: 0x19,
  GT: 0x1a,
  GE: 0x1b,
  EQ: 0x1c,
  NE: 0x1d,
  NOT: 0x1e,
  SIN: 0x20,
  COS: 0x21,
  TAN: 0x22,
  ASIN: 0x23,
  ACOS: 0x24,
  ATAN: 0x25,
  ATAN2: 0x26,
  SQRT: 0x27,
  POW: 0x28,
  EXP: 0x29,
  LOG: 0x2a,
  ABS: 0x2b,
  FLOOR: 0x2c,
  CEIL: 0x2d,
  ROUND: 0x2e,
  TRUNC: 0x2f,
  SIGN: 0x30,
  MIN: 0x31,
  MAX: 0x32,
  JMP: 0x40,
  JZ: 0x41,
  JNZ: 0x42,
  RET_RGBA: 0x50,
  RET_HSLA: 0x51,
} as const;

export type OpCode = (typeof Op)[keyof typeof Op];

export interface OpInfo {
  /** Operand bytes after the opcode: a u8 index or an i16 jump offset. */
  operand: 0 | 1 | 2;
  pops: number;
  pushes: number;
  /** HALT and the returns end the program for this LED. */
  ends?: boolean;
}

const unary: OpInfo = { operand: 0, pops: 1, pushes: 1 };
const binary: OpInfo = { operand: 0, pops: 2, pushes: 1 };

export const OP_INFO: ReadonlyMap<number, OpInfo> = new Map<number, OpInfo>([
  [Op.HALT, { operand: 0, pops: 0, pushes: 0, ends: true }],
  [Op.CONST, { operand: 1, pops: 0, pushes: 1 }],
  [Op.LOAD, { operand: 1, pops: 0, pushes: 1 }],
  [Op.STORE, { operand: 1, pops: 1, pushes: 0 }],
  [Op.INPUT, { operand: 1, pops: 0, pushes: 1 }],
  [Op.DUP, { operand: 0, pops: 1, pushes: 2 }],
  [Op.POP, { operand: 0, pops: 1, pushes: 0 }],
  ...[Op.ADD, Op.SUB, Op.MUL, Op.DIV, Op.MOD, Op.LT, Op.LE, Op.GT, Op.GE, Op.EQ, Op.NE, Op.ATAN2, Op.POW, Op.MIN, Op.MAX].map(
    (op): [number, OpInfo] => [op, binary],
  ),
  ...[
    Op.NEG, Op.NOT, Op.SIN, Op.COS, Op.TAN, Op.ASIN, Op.ACOS, Op.ATAN, Op.SQRT, Op.EXP, Op.LOG, Op.ABS, Op.FLOOR, Op.CEIL, Op.ROUND,
    Op.TRUNC, Op.SIGN,
  ].map((op): [number, OpInfo] => [op, unary]),
  [Op.JMP, { operand: 2, pops: 0, pushes: 0 }],
  [Op.JZ, { operand: 2, pops: 1, pushes: 0 }],
  [Op.JNZ, { operand: 2, pops: 1, pushes: 0 }],
  [Op.RET_RGBA, { operand: 0, pops: 4, pushes: 0, ends: true }],
  [Op.RET_HSLA, { operand: 0, pops: 4, pushes: 0, ends: true }],
]);

export const isJump = (op: number) => op === Op.JMP || op === Op.JZ || op === Op.JNZ;

export interface StudioProgram {
  consts: Float32Array;
  nLocals: number;
  loopMs: number;
  code: Uint8Array;
}

export function encodeProgram(consts: readonly number[], nLocals: number, loopMs: number, code: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(PROGRAM_HEADER + consts.length * 4 + code.length);
  const view = new DataView(bytes.buffer);
  bytes.set(PROGRAM_MAGIC, 0);
  view.setUint8(4, PROGRAM_VERSION);
  view.setUint8(5, consts.length);
  view.setUint8(6, nLocals);
  view.setUint8(7, 0);
  view.setUint32(8, loopMs, true);
  view.setUint16(12, code.length, true);
  consts.forEach((value, i) => view.setFloat32(PROGRAM_HEADER + i * 4, value, true));
  bytes.set(code, PROGRAM_HEADER + consts.length * 4);
  return bytes;
}

/** CRC-32 (IEEE, as zlib computes it): how the keyboard checks an uploaded
 *  program arrived whole, and tells its halves' programs apart. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Reads a program and checks it as the firmware does before installing it. */
export function validateStudioProgram(bytes: Uint8Array): StudioProgram | { error: string } {
  if (bytes.length < PROGRAM_HEADER) return { error: `The program is ${bytes.length} bytes, shorter than its header.` };
  if (bytes.length > PROGRAM_MAX) return { error: `The program is ${bytes.length} bytes, more than ${PROGRAM_MAX}.` };
  if (PROGRAM_MAGIC.some((byte, i) => bytes[i] !== byte)) return { error: "The program does not start with RKFX." };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(4) !== PROGRAM_VERSION) return { error: `Program version ${view.getUint8(4)} is not supported.` };
  const nConsts = view.getUint8(5);
  const nLocals = view.getUint8(6);
  if (nLocals > MAX_LOCALS) return { error: `The program has ${nLocals} locals, more than ${MAX_LOCALS}.` };
  const codeLen = view.getUint16(12, true);
  const codeStart = PROGRAM_HEADER + nConsts * 4;
  if (codeStart + codeLen !== bytes.length) return { error: "The program's sizes do not add up to its length." };
  const consts = new Float32Array(nConsts);
  for (let i = 0; i < nConsts; i++) consts[i] = view.getFloat32(PROGRAM_HEADER + i * 4, true);
  const code = bytes.slice(codeStart, codeStart + codeLen);

  const starts = new Set<number>();
  const targets: Array<[number, number]> = [];
  for (let pc = 0; pc < code.length; ) {
    const op = code[pc];
    const info = OP_INFO.get(op);
    if (!info) return { error: `Unknown opcode 0x${op.toString(16).padStart(2, "0")} at ${pc}.` };
    starts.add(pc);
    const next = pc + 1 + info.operand;
    if (next > code.length) return { error: `The instruction at ${pc} is cut off.` };
    const arg = code[pc + 1];
    if (op === Op.CONST && arg >= nConsts) return { error: `Constant ${arg} at ${pc} is out of range.` };
    if ((op === Op.LOAD || op === Op.STORE) && arg >= nLocals) return { error: `Local ${arg} at ${pc} is out of range.` };
    if (op === Op.INPUT && arg >= INPUT_COUNT) return { error: `Input ${arg} at ${pc} is out of range.` };
    if (isJump(op)) targets.push([pc, next + view.getInt16(codeStart + pc + 1, true)]);
    pc = next;
  }
  for (const [pc, target] of targets) {
    if (!starts.has(target)) return { error: `The jump at ${pc} lands outside the code or inside an instruction.` };
  }
  return { consts, nLocals, loopMs: view.getUint32(8, true), code };
}
