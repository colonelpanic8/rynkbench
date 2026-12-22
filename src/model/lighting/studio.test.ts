import { describe, expect, it } from "vitest";
import {
  breathingLights,
  defaultParams,
  lightAt,
  loopPeriodMs,
  parseStudioEffect,
  renderStudio,
  stillLights,
  studioColor,
  type StudioEffect,
  type StudioKey,
} from "./studio";

const WAVE = `// LABEL: Wave
/*CONFIG
{"speed": {"type": "slider", "min": 1, "max": 10, "value": 2}, "color": {"type": "color", "value": "#0066cc"}}
CONFIG*/
let wave = Math.sin(nx * 6.283 - t * params.speed * 3.1416);
let hex = params.color.replace('#','');
let r = parseInt(hex.substring(0,2), 16), g = parseInt(hex.substring(2,4), 16), b = parseInt(hex.substring(4,6), 16);
return \`rgba(\${r}, \${g}, \${b}, \${(wave + 1.0) / 2.0})\`;`;

const keys: StudioKey[] = [0, 0.25, 0.5, 0.75].map((nx, led) => ({ led, nx, ny: 0.5 }));

function wave(): StudioEffect {
  const effect = parseStudioEffect(WAVE);
  if ("error" in effect) throw new Error(effect.error);
  return effect;
}

describe("parseStudioEffect", () => {
  it("reads the label, the settings and the code", () => {
    const effect = wave();
    expect(effect.label).toBe("Wave");
    expect(defaultParams(effect)).toEqual({ speed: 2, color: "#0066cc" });
    expect(effect.body).not.toContain("CONFIG");
  });

  it("turns away reactive effects and text that is no effect", () => {
    expect(parseStudioEffect("const r = reactive.nearest; return 'red';")).toHaveProperty("error");
    expect(parseStudioEffect("hello")).toHaveProperty("error");
    expect(parseStudioEffect("/*CONFIG null CONFIG*/ return 'red';")).toHaveProperty("error");
    expect(parseStudioEffect("/*CONFIG {oops CONFIG*/ return 'red';")).toHaveProperty("error");
  });
});

describe("studioColor", () => {
  it("reads Studio's colours over an unlit LED", () => {
    expect(studioColor("#ff8000")).toEqual({ r: 255, g: 128, b: 0 });
    expect(studioColor("rgba(255, 0, 0, 0.5)")).toEqual({ r: 128, g: 0, b: 0 });
    expect(studioColor("hsl(120, 100%, 50%)")).toEqual({ r: 0, g: 255, b: 0 });
    expect(studioColor("rgb(0 0 255 / 50%)")).toEqual({ r: 0, g: 0, b: 128 });
    expect(studioColor("white")).toEqual({ r: 255, g: 255, b: 255 });
    expect(studioColor("transparent")).toEqual({ r: 0, g: 0, b: 0 });
    expect(studioColor(null)).toEqual({ r: 0, g: 0, b: 0 });
  });
});

describe("turning an effect into stored lights", () => {
  const effect = wave();
  const params = defaultParams(effect);
  // speed 2 → one cycle per second.
  const frameMs = 50;
  const frames = renderStudio(effect, params, keys, Array.from({ length: 80 }, (_, i) => (i * frameMs) / 1000));

  it("finds how long the effect takes to repeat", () => {
    expect(loopPeriodMs(frames, frameMs)).toBe(1000);
  });

  it("has no loop for an effect that never comes back", () => {
    const drifting = renderStudio({ label: null, controls: {}, body: "return `hsl(0, 0%, ${Math.min(100, t * 50)}%)`;" }, {}, keys, Array.from({ length: 40 }, (_, i) => i * 0.05));
    expect(loopPeriodMs(drifting, frameMs)).toBeNull();
  });

  it("lets each key breathe with its peak where the wave's is, close to the effect", () => {
    const loop = frames.slice(0, 20);
    const { cells, fidelity } = breathingLights(keys, loop, 1000);
    expect(cells).toHaveLength(4);
    const phases = cells.map((cell) => ("Breathe" in cell.effect ? cell.effect.Breathe.phase_ms : -1));
    // The wave moves right: a key a quarter of the board along peaks a quarter
    // of a loop later, so its phase is a quarter of a loop smaller.
    expect((phases[0] - phases[1] + 1000) % 1000).toBeCloseTo(250, -1.5);
    expect(fidelity).toBeGreaterThan(0.9);
    const peak = cells[0].effect;
    const brightest = Math.max(...loop.map((_, i) => lightAt(peak, i * 50).b));
    expect(brightest).toBeGreaterThan(190);
  });

  it("stores a still frame as solid colours, leaving dark keys unlit", () => {
    const still = stillLights(keys, [{ r: 10, g: 20, b: 30 }, { r: 0, g: 0, b: 2 }, { r: 255, g: 0, b: 0 }, { r: 0, g: 0, b: 0 }]);
    expect(still.cells.map((cell) => cell.led)).toEqual([0, 2]);
    expect(still.fidelity).toBeGreaterThan(0.99);
  });
});
