import { describe, expect, it } from "vitest";
import { compileStudioProgram } from "./program-compile";
import { PROGRAM_HEADER, validateStudioProgram } from "./program-format";
import { runStudioProgram } from "./program-vm";
import { defaultParams, parseStudioEffect, renderStudio, studioColor, type StudioEffect, type StudioParams } from "./studio";

const effect = (source: string): StudioEffect => {
  const parsed = parseStudioEffect(source);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed;
};

const compile = (source: string, params?: StudioParams) => {
  const parsed = effect(source);
  return compileStudioProgram(parsed, params ?? defaultParams(parsed), { loopMs: 0 });
};

const errorOf = (source: string) => {
  const result = compile(source);
  return "error" in result ? result.error : "compiled";
};

// Points that avoid the exact edges where f32 and f64 may fall on different sides.
const POINTS = Array.from({ length: 9 * 5 * 7 }, (_, i) => ({ nx: ((i % 9) + 0.31) / 9, ny: ((Math.floor(i / 9) % 5) + 0.43) / 5, t: Math.floor(i / 45) * 1.37 + 0.05 }));

/** Worst difference in any channel between Studio and the compiled program over the points. */
function worst(source: string, params?: StudioParams): number {
  const parsed = effect(source);
  const values = params ?? defaultParams(parsed);
  const compiled = compileStudioProgram(parsed, values, { loopMs: 0 });
  if ("error" in compiled) throw new Error(compiled.error);
  let max = 0;
  for (const { nx, ny, t } of POINTS) {
    const want = renderStudio(parsed, values, [{ led: 0, nx, ny }], [t])[0][0];
    const got = runStudioProgram(compiled.bytes, nx, ny, t);
    max = Math.max(max, Math.abs(want.r - got.r), Math.abs(want.g - got.g), Math.abs(want.b - got.b));
  }
  return max;
}

const CASES: Record<string, string> = {
  declarations: `
    let a = nx * 2, b = ny; const c = a + b;
    var d = .5; d *= 1e-1 * 10; d += 0.25; d -= 0.1; d /= 2; d = d % 0.3 + d;
    let e; e = c > 1 ? 1 : c;
    return \`rgb(\${a * 100}, \${e * 255}, \${d * 400})\`;`,
  branches: `
    let r = 0, g = 0, b = 0;
    if (nx < 0.25) { r = 255; } else if (nx <= 0.5) { g = 255; if (ny >= 0.5) { b = 128; } }
    else if (!(ny > 0.6)) b = 255; else { r = 90; g = 90; }
    if (nx * 4 == 1 || ny === 0.5) r = 1;
    if (nx != ny && nx !== -ny) g += 10;
    return 'rgb(' + r + ', ' + g + ', ' + (-b + +255) + ')';`,
  logic: `
    const k = ny && nx;
    const w = (nx > 0.5 && ny) || 0.25;
    const z = (nx < 0.3 || 0) && 0.9;
    return \`rgb(\${k * 255}, \${w * 255}, \${(z ? 1 : 0) * 200})\`;`,
  ternaries: `
    if (nx > 0.8) return ny > 0.5 ? 'white' : (ny > 0.25 ? '#336699' : 'transparent');
    if (nx > 0.6) return ny < 0.3 ? 'rgba(0,0,0,1)' : 'orange';
    const h = nx < 0.3 ? 30 : nx < 0.45 ? 120 : 240;
    return ny > 0.5 ? \`hsl(\${h}, 80%, \${ny * 60}%)\` : 'hsl(300, 100%, 25%)';`,
  loops: `
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      if (i == 3) continue;
      if (i > 7) break;
      sum += Math.sin(nx * i + t) * 0.1;
    }
    let j = 0;
    while (j < 5) { sum += ny * 0.05; j = j + 1; }
    let n = 0;
    do { n++; } while (n < 3 && sum > -10);
    return \`hsl(\${sum * 180 + n * 10}, 100%, 50%)\`;`,
  functions: `
    const lift = level(nx);
    function tri(x) { if (x < 0.5) return x * 2; return 2 - x * 2; }
    function level(x) { let v = smooth(0.1, 0.9, x); return v * tri(ny); }
    function smooth(e0, e1, x) { let v = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return v * v * (3 - 2 * v); }
    function hue(a) { return \`hsl(\${a * 360}, 90%, \${lift * 70}%)\`; }
    function nothing() {}
    nothing();
    return hue(tri(fmod(nx + t * 0.1, 1)));`,
  math: `
    const a = Math.sin(nx * Math.PI) + Math.cos(ny) + Math.tan(nx * 0.5) + Math.atan(ny - 0.5) + Math.atan2(ny - 0.5, nx - 0.5);
    const b = Math.asin(nx * 0.9) + Math.acos(ny * 0.9) + Math.sqrt(nx) + Math.pow(ny, 1.5) + Math.exp(-nx) + Math.log(ny + 0.1) + Math.E * 0.1;
    const c = Math.floor(nx * 7.3) + Math.ceil(ny * 3.1) + Math.round(nx * 5 - 2.4) + Math.trunc(-ny * 2.7) + Math.sign(nx - 0.5) + Math.abs(-ny);
    const d = Math.min(nx, ny, 0.6) + Math.max(0.1, nx * ny) + Math.min(ny) + fmod(-nx * 3, 1) + (ny * 7) % 2 + nx ** 2;
    return \`rgb(\${a * 60 + 60}, \${b * 40}, \${(c + d) * 20})\`;`,
  settings: `/*CONFIG
{"speed": {"type": "slider", "min": 0.1, "max": 4, "value": 1.5, "step": 0.1},
 "tint": {"type": "color", "value": "#1e90c8"},
 "mode": {"type": "select", "options": {"Glow": "glow", "Bands": "bands"}, "value": "bands"},
 "bands": {"type": "select", "options": {"Three": 3, "Five": 5}, "value": 5}}
CONFIG*/
    const hex = params.tint.replace('#', '');
    const r = parseInt(hex.substring(0, 2), 16), g = parseInt(hex.substring(2, 4), 16), b = parseInt(hex.slice(4), 16);
    let level = (Math.sin(nx * 6 - t * params['speed']) + 1) / 2;
    if (params.mode == 'bands') level = Math.floor(level * params.bands) / (params.bands - 1);
    return \`rgba(\${r}, \${g}, \${b}, \${level})\`;`,
  colourForms: `
    t = t * 0.5;
    const a = fmod(t, 1);
    if (nx < 0.2) return \`rgb(\${nx * 900} \${ny * 255} 40 / \${a * 100}%)\`;
    if (nx < 0.4) return \`hsla(\${ny * 360}, \${a * 100}%, 50%, \${a})\`;
    if (nx < 0.6) return \`rgb(\${ny * 255}, 10, \${a * 255}, \${ny})\`;
    if (nx < 0.8) return \`RGBA( \${ny * 255} , 128 , 64 , .5 )\`;
    return \`hsl(\${-nx * 400}, \${ny * 140}%, \${a * 120 - 10}%)\`;`,
};

describe("compileStudioProgram", () => {
  it.each(Object.entries(CASES))("draws %s as Studio does", (_, body) => {
    expect(worst(body)).toBeLessThanOrEqual(1);
  });

  it("bakes settings in: other values give another program with Studio's colours", () => {
    const source = CASES.settings;
    const glow = { speed: 3, tint: "#ff8000", mode: "glow", bands: 3 };
    expect(worst(source, glow)).toBeLessThanOrEqual(1);
    const a = compile(source);
    const b = compile(source, glow);
    expect("bytes" in a && "bytes" in b && a.bytes.length !== b.bytes.length).toBe(true);
  });

  it("folds what the settings decide into constants", () => {
    const compiled = compile(`/*CONFIG {"hue": {"type": "slider", "min": 0, "max": 360, "value": 90}} CONFIG*/
      const h = params.hue * 2 + 10; const unused = Math.sqrt(h);
      return \`hsl(\${h}, 100%, 50%)\`;`);
    if ("error" in compiled) throw new Error(compiled.error);
    // The whole colour is known: four constants and RET_RGBA.
    const { r, g, b } = studioColor("hsl(190, 100%, 50%)");
    expect(compiled.consts).toEqual([r, g, b, 1]);
    expect(compiled.bytes.length).toBe(PROGRAM_HEADER + 4 * 4 + 9);
  });

  it("writes the loop length into the header", () => {
    const compiled = compileStudioProgram(effect("return 'red';"), {}, { loopMs: 2500 });
    if ("error" in compiled) throw new Error(compiled.error);
    const program = validateStudioProgram(compiled.bytes);
    expect("loopMs" in program && program.loopMs).toBe(2500);
    expect(runStudioProgram(compiled.bytes, 0.5, 0.5, 0)).toEqual({ r: 255, g: 0, b: 0 });
  });

  it.each([
    ["Math.random", "return `hsl(${Math.random() * 360}, 100%, 50%)`;", /Math\.random/],
    ["an array", "const a = [1, 2]; return 'red';", /arrays/],
    ["switch", "switch (nx) { case 1: return 'red'; } return 'blue';", /switch/],
    ["recursion", "function f(x) { return x < 1 ? f(x + 1) : x; } return `rgb(${f(nx)}, 0, 0)`;", /recursion/],
    ["an arrow function", "const f = (x) => x * 2; return 'red';", /arrow/],
    ["a regular expression", "const s = 'a'.replace(/a/, 'b'); return 'red';", /regular expressions/],
    ["an unknown name", "return `rgb(${foo}, 0, 0)`;", /foo is not defined/],
    ["a missing setting", "return `rgb(${params.missing}, 0, 0)`;", /params\.missing/],
    ["a string method at runtime", "const s = `${nx}`.length; return 'red';", /\.length/],
    ["a number returned", "return nx * 255;", /returns a number/],
    ["a hex colour built at runtime", "return `#${nx}`;", /#hex/],
    ["true/false in a colour", "return `rgb(${nx > 0.5}, 0, 0)`;", /true or false/],
    ["text that changes", "let s = 'red'; if (nx > 0.5) s = 'blue'; return s;", /holds text/],
    ["text chosen at runtime outside return", "const c = nx > 0.5 ? 'red' : 'blue'; return c;", /text/],
    ["a const assigned", "const a = 1; a = 2; return 'red';", /const/],
    ["break outside a loop", "break; return 'red';", /outside a loop/],
    ["a number that turns into true/false", "let a = 0; if (nx > 0.5) a = ny > 0.5; return `rgb(${a}, 0, 0)`;", /changes between/],
    ["digits run into a value", "return `rgb(1${nx}, 0, 0)`;", /runs into/],
  ])("explains why it cannot compile %s", (_, body, message) => {
    expect(errorOf(body)).toMatch(message);
  });

  it("stays within the keyboard's limits", () => {
    const many = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
    expect(errorOf(`let x = nx;\n${many(300, () => "x = Math.sin(x);")}\nreturn \`rgb(\${x}, 0, 0)\`;`)).toMatch(/1024/);
    expect(errorOf(`let x = nx;\n${many(260, (i) => `x = x + ${i + 0.5};`)}\nreturn \`rgb(\${x}, 0, 0)\`;`)).toMatch(/different numbers/);
    expect(errorOf(`${many(70, (i) => `const v${i} = nx * ${i};`)}\nreturn \`rgb(\${v0 + v69}, 0, 0)\`;`)).toMatch(/variables/);
    const nested = `${"(nx + ".repeat(40)}ny${")".repeat(40)}`;
    expect(errorOf(`return \`rgb(\${${nested}}, 0, 0)\`;`)).toMatch(/stack/);
  });
});
