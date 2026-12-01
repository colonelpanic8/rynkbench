import { describe, expect, it } from "vitest";
import { crc32, encodeProgram, Op, validateStudioProgram, type StudioProgram } from "./program-format";
import { executeProgram, runStudioProgram } from "./program-vm";
import { studioColor } from "./studio";

const { CONST, LOAD, STORE, INPUT, DUP, ADD, MOD, EQ, ROUND, SIGN, MIN, JMP, JZ, JNZ, HALT, RET_RGBA, RET_HSLA } = Op;

const program = (consts: number[], code: number[], nLocals = 0) => encodeProgram(consts, nLocals, 0, Uint8Array.from(code));

const valid = (bytes: Uint8Array): StudioProgram => {
  const result = validateStudioProgram(bytes);
  if ("error" in result) throw new Error(result.error);
  return result;
};

/** Runs code that leaves one number on the stack: returned as rgba(x, 0, 0, 1). */
function evaluate(consts: number[], code: number[]): number | null {
  const output = executeProgram(valid(program([...consts, 0, 1], [...code, CONST, consts.length, CONST, consts.length, CONST, consts.length + 1, RET_RGBA])), 0, 0, 0);
  return output ? output.values[0] : null;
}

const rel = (offset: number) => [offset & 0xff, (offset >> 8) & 0xff];

describe("validateStudioProgram", () => {
  const good = program([1, 2], [CONST, 0, STORE, 0, LOAD, 0, INPUT, 2, JZ, ...rel(1), HALT, CONST, 1, DUP, DUP, RET_RGBA], 1);

  it("accepts a well-formed program and reads its parts", () => {
    const parsed = valid(good);
    expect([...parsed.consts]).toEqual([1, 2]);
    expect(parsed.nLocals).toBe(1);
    expect(parsed.code.length).toBe(good.length - 14 - 8);
  });

  const patched = (at: number, value: number) => {
    const bytes = good.slice();
    bytes[at] = value;
    return bytes;
  };
  const codeAt = 14 + 8;

  it.each([
    ["a wrong magic", patched(0, 0x41), /RKFX/],
    ["another version", patched(4, 2), /version/],
    ["more than 64 locals", patched(6, 65), /locals/],
    ["a length that disagrees with the header", good.slice(0, good.length - 1), /sizes/],
    ["an unknown opcode", patched(codeAt + 15, 0x07), /Unknown opcode/],
    ["a constant out of range", patched(codeAt + 1, 2), /Constant 2/],
    ["a local out of range", patched(codeAt + 3, 1), /Local 1/],
    ["an input out of range", patched(codeAt + 7, 3), /Input 3/],
    ["a jump into the middle of an instruction", patched(codeAt + 9, 2), /jump/],
    ["a jump past the end", patched(codeAt + 9, 40), /jump/],
    ["a jump before the start", patched(codeAt + 10, 0xff), /jump/],
  ])("rejects %s", (_, bytes, message) => {
    expect(validateStudioProgram(bytes)).toEqual({ error: expect.stringMatching(message) });
  });

  it("rejects an instruction cut off at the end, a short header and an oversized program", () => {
    expect(validateStudioProgram(program([], [CONST]))).toEqual({ error: expect.stringMatching(/cut off/) });
    expect(validateStudioProgram(program([], [JMP, 0]))).toEqual({ error: expect.stringMatching(/cut off/) });
    expect(validateStudioProgram(good.slice(0, 10))).toEqual({ error: expect.stringMatching(/header/) });
    expect(validateStudioProgram(program([], new Array(1011).fill(HALT)))).toEqual({ error: expect.stringMatching(/1024/) });
  });
});

describe("executeProgram", () => {
  it("computes in f32", () => {
    expect(evaluate([16777216, 1], [CONST, 0, CONST, 1, ADD, CONST, 0, EQ])).toBe(1);
    expect(evaluate([0.1], [CONST, 0])).toBe(Math.fround(0.1));
  });

  it("follows JavaScript for %, Math.round, Math.sign and NaN in min", () => {
    expect(evaluate([-5.5, 2], [CONST, 0, CONST, 1, MOD])).toBe(-1.5);
    expect(evaluate([5, 0], [CONST, 0, CONST, 1, MOD])).toBeNaN();
    expect(evaluate([-2.5], [CONST, 0, ROUND])).toBe(-2);
    expect(evaluate([2.5], [CONST, 0, ROUND])).toBe(3);
    expect(evaluate([-0.25], [CONST, 0, SIGN])).toBe(-1);
    expect(evaluate([NaN, 1], [CONST, 0, CONST, 1, MIN])).toBeNaN();
  });

  it("treats NaN and zero as false", () => {
    const branch = (value: number, op: number) => evaluate([value, 7, 9], [CONST, 0, op, ...rel(5), CONST, 1, JMP, ...rel(2), CONST, 2]);
    expect(branch(NaN, JZ)).toBe(9);
    expect(branch(0, JZ)).toBe(9);
    expect(branch(-1, JZ)).toBe(7);
    expect(branch(NaN, JNZ)).toBe(7);
  });

  it("reads the inputs and starts every LED with zeroed locals", () => {
    const bytes = program([1], [LOAD, 0, INPUT, 0, ADD, DUP, STORE, 0, INPUT, 1, INPUT, 2, CONST, 0, RET_RGBA], 1);
    expect(executeProgram(valid(bytes), 3, 4, 5)?.values).toEqual([3, 4, 5, 1]);
    expect(executeProgram(valid(bytes), 3, 4, 5)?.values).toEqual([3, 4, 5, 1]);
  });

  it("leaves the LED unlit on HALT, the end of the code, a stack fault or a spent budget", () => {
    const unlit = (consts: number[], code: number[]) => executeProgram(valid(program(consts, code)), 0, 0, 0);
    expect(unlit([], [HALT])).toBeNull();
    expect(unlit([1], [CONST, 0])).toBeNull();
    expect(unlit([1], [CONST, 0, RET_RGBA])).toBeNull();
    expect(unlit([1], new Array(33).fill([CONST, 0]).flat())).toBeNull();
    expect(unlit([], [JMP, ...rel(-3)])).toBeNull();
    // A countdown loop: 4 instructions a turn, so 1000 turns fit the budget of 4096 and 1100 do not.
    const countdown = (turns: number) =>
      executeProgram(valid(program([turns, 1], [CONST, 0, CONST, 1, Op.SUB, DUP, JNZ, ...rel(-7), DUP, DUP, CONST, 1, RET_RGBA])), 0, 0, 0);
    expect(countdown(1000)?.values).toEqual([0, 0, 0, 1]);
    expect(countdown(1100)).toBeNull();
  });
});

describe("runStudioProgram", () => {
  const rgba = (values: number[], ret: number) => runStudioProgram(program(values, [CONST, 0, CONST, 1, CONST, 2, CONST, 3, ret]), 0, 0, 0);

  it("draws colours over black as Studio reads them", () => {
    expect(rgba([300, -5, 127.5, 0.5], RET_RGBA)).toEqual(studioColor("rgba(300, -5, 127.5, 0.5)"));
    expect(rgba([10, 20, 30, 7], RET_RGBA)).toEqual({ r: 10, g: 20, b: 30 });
    expect(rgba([-120, 150, 50, 1], RET_HSLA)).toEqual(studioColor("hsl(240, 100%, 50%)"));
    expect(rgba([725, 40, 60, 0.8], RET_HSLA)).toEqual(studioColor("hsla(5, 40%, 60%, 0.8)"));
    expect(rgba([10, NaN, 30, 1], RET_RGBA)).toEqual({ r: 0, g: 0, b: 0 });
  });

  it("refuses an invalid program", () => {
    expect(() => runStudioProgram(Uint8Array.of(1, 2, 3), 0, 0, 0)).toThrow(/header/);
  });
});

describe("crc32", () => {
  it("matches zlib, as the keyboard computes it", () => {
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});
