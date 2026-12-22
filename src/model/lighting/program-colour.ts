// The colour an effect returns, compiled to a return instruction. Text known
// while compiling is read by studioColor itself; text with runtime numbers is
// read the way studioColor would read it once the numbers are written in.

import { konst, op, type Instr } from "./program-assemble";
import { Op } from "./program-format";
import { fail } from "./program-lex";
import { isPure, type Hole, type TextPart } from "./program-values";
import { studioColor } from "./studio";

const MARK = "\uE000";
const ITEM = /\uE000|-?\d*\.?\d+(?:e[-+]?\d+)?/g;
const TAIL = /^\s*(?:(\uE000)|([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?))/;

type Slot = { value: number } | { hole: number; percent?: boolean };

function constantColour(text: string): Instr[] {
  const { r, g, b } = studioColor(text);
  return r || g || b ? [konst(r), konst(g), konst(b), konst(1), op(Op.RET_RGBA)] : [op(Op.HALT)];
}

/** Code that ends the program with the colour the parts spell. */
export function compileColour(parts: readonly TextPart[], line: number): Instr[] {
  const holes: Hole[] = [];
  const silent: Instr[] = [];
  let text = "";
  for (const part of parts) {
    if (typeof part === "string") {
      if (part.includes(MARK)) fail(line, "the returned colour contains a private-use character.");
      text += part;
    } else if (part.silent) {
      // Code that only computes what later holes read: it runs first, which
      // changes nothing unless an earlier hole writes a variable.
      if (!holes.every((hole) => isPure(hole.code))) fail(line, "the returned colour mixes assignments with function calls; compute them before the return.");
      silent.push(...part.code);
    } else {
      holes.push(part);
      text += MARK;
    }
  }
  if (holes.length === 0) return [...silent, ...constantColour(text)];

  text = text.trimStart().toLowerCase();
  if (text.startsWith("#")) fail(line, "a #hex colour built from runtime values is not supported; return rgb(…) or hsl(…).");
  const model = text.startsWith("rgb") ? Op.RET_RGBA : text.startsWith("hsl") ? Op.RET_HSLA : null;
  if (model === null) fail(line, "the effect returns text with ${…} values that is not an rgb(…) or hsl(…) colour.");
  for (let i = text.indexOf(MARK); i >= 0; i = text.indexOf(MARK, i + 1)) {
    if (/[0-9.eE+\-\uE000]/.test(text[i - 1] ?? "") || /[0-9.eE\uE000]/.test(text[i + 1] ?? "")) {
      fail(line, "a ${…} in the returned colour runs into other digits; separate the colour's numbers with commas or spaces.");
    }
  }

  const slash = text.indexOf("/");
  const body = slash >= 0 ? text.slice(0, slash) : text;
  let next = 0;
  const nums: Slot[] = [...body.matchAll(ITEM)].map((match) => (match[0] === MARK ? { hole: next++ } : { value: Number(match[0]) }));
  if (nums.length < 3) return [...silent, op(Op.HALT)];
  let alpha: Slot | null = nums.length > 3 ? nums[3] : { value: 1 };
  if (slash >= 0) {
    const tail = text.slice(slash + 1);
    const match = tail.match(TAIL);
    if (!match) alpha = null;
    else if (match[1]) alpha = { hole: next, percent: tail.includes("%") };
    else alpha = { value: parseFloat(match[2]) / (tail.includes("%") ? 100 : 1) };
  }
  if (alpha === null) return [...silent, op(Op.HALT)];

  const code = [...silent];
  let emitted = 0;
  for (const slot of [nums[0], nums[1], nums[2], alpha]) {
    if ("value" in slot) {
      code.push(konst(slot.value));
      continue;
    }
    // Holes Studio skips still run when they assign something a later one reads.
    for (; emitted < slot.hole; emitted++) {
      if (!isPure(holes[emitted].code)) code.push(...holes[emitted].code, op(Op.POP));
    }
    const hole = holes[slot.hole];
    if (hole.kind !== "num") fail(line, "a ${…} in the returned colour must be a number, not true or false.");
    code.push(...hole.code);
    if (slot.percent) code.push(konst(100), op(Op.DIV));
    emitted = slot.hole + 1;
  }
  code.push(op(model as number));
  return code;
}
