// RGB Studio effects (moosylog/rgb_studio) on this board: reading an effect's
// source, each key's place in Studio's coordinates, running the effect over
// time, and turning what it draws into lights a layer stores. A layer can
// hold one still frame, or each key breathing in its own colour and phase,
// which the keyboard plays on its own. Only ambient effects: a reactive one
// needs key presses and runs in Studio alone. Pure, apart from compiling the
// effect's code; screens run that in a worker (ui/lighting/studioRunner.ts).

import type { LightingEffect, LightingRgb8 } from "../lighting-types";
import type { KeyboardModel } from "../keyboard";
import { DEFAULT_TIMING } from "./effect";

export type StudioControl =
  | { type: "slider"; min: number; max: number; step: number; value: number }
  | { type: "color"; value: string }
  | { type: "select"; options: Record<string, number | string>; value: number | string };

export interface StudioEffect {
  label: string | null;
  controls: Record<string, StudioControl>;
  /** The code with its settings block taken out: a function of (nx, ny, t, params). */
  body: string;
}

export type StudioParams = Record<string, number | string>;

/** A first effect to start from, until one is pasted. */
export const STARTER_EFFECT = `// LABEL: Sweep
/*CONFIG
{
  "speed": { "type": "slider", "min": 0.1, "max": 2, "value": 0.5, "step": 0.1 },
  "width": { "type": "slider", "min": 0.1, "max": 1, "value": 0.35, "step": 0.05 },
  "hue": { "type": "slider", "min": 0, "max": 360, "value": 190 }
}
CONFIG*/
const head = fmod(t * params.speed, 1.0) * (1.0 + params.width);
const d = head - nx;
const glow = d < 0.0 || d > params.width ? 0.0 : 1.0 - d / params.width;
return \`hsl(\${params.hue}, 100%, \${glow * 50.0}%)\`;`;


/** A key's LED and its place on the board, 0–1 across and down, as Studio measures it. */
export interface StudioKey {
  led: number;
  nx: number;
  ny: number;
}

/** One rendered moment: a colour for each key, in `StudioKey` order. */
export type StudioFrame = LightingRgb8[];

const CONFIG = /\/\*CONFIG([\s\S]*?)CONFIG\*\//;

function control(raw: unknown): StudioControl | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  if (entry.type === "slider") {
    const min = Number(entry.min ?? 0);
    const max = Number(entry.max ?? 1);
    const value = Number(entry.value ?? min);
    if (![min, max, value].every(Number.isFinite)) return null;
    const step = Number(entry.step ?? 1);
    return { type: "slider", min, max, step: Number.isFinite(step) && step > 0 ? step : 1, value };
  }
  if (entry.type === "color" && typeof entry.value === "string") return { type: "color", value: entry.value };
  if (entry.type === "select" && entry.options && typeof entry.options === "object") {
    const options = entry.options as Record<string, number | string>;
    const values = Object.values(options);
    if (values.length === 0) return null;
    const value = values.includes(entry.value as number | string) ? (entry.value as number | string) : values[0];
    return { type: "select", options, value };
  }
  return null;
}

/** An effect as copied from Studio's code editor, or why it cannot run here. */
export function parseStudioEffect(source: string): StudioEffect | { error: string } {
  const label = source.match(/^\s*\/\/\s*LABEL:\s*(.+?)\s*$/m)?.[1] ?? null;
  const controls: Record<string, StudioControl> = {};
  const block = source.match(CONFIG);
  if (block) {
    let config: unknown;
    try {
      config = JSON.parse(block[1]);
    } catch {
      return { error: "Its settings block (/*CONFIG … CONFIG*/) is not valid JSON." };
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      return { error: "The settings block must contain a JSON object." };
    }
    for (const [name, raw] of Object.entries(config)) {
      const parsed = control(raw);
      if (parsed) controls[name] = parsed;
    }
  }
  const body = source.replace(new RegExp(CONFIG.source, "g"), "");
  const code = body.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  if (!/\breturn\b/.test(code)) return { error: "There is no effect here: Studio's code returns each key's colour." };
  if (/\breactive\b/.test(code)) return { error: "Reactive effects answer key presses, so they run in Studio only. Pick an ambient one." };
  return { label, controls, body };
}

export function defaultParams(effect: StudioEffect): StudioParams {
  return Object.fromEntries(Object.entries(effect.controls).map(([name, entry]) => [name, entry.value]));
}

/** The board's lit keys in Studio's coordinates: the key's corner over the board's width and height. */
export function studioKeys(model: KeyboardModel): StudioKey[] {
  const { minX, minY, maxX, maxY } = model.bounds;
  const width = Math.max(maxX - minX, 1e-6);
  const height = Math.max(maxY - minY, 1e-6);
  return model.keys
    .filter((key) => key.ledId !== undefined)
    .map((key) => ({
      led: key.ledId as number,
      nx: (key.shape.rect.x - key.shape.rect.w / 2 - minX) / width,
      ny: (key.shape.rect.y - key.shape.rect.h / 2 - minY) / height,
    }));
}

const NAMED: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  lime: [0, 255, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  cyan: [0, 255, 255],
  aqua: [0, 255, 255],
  magenta: [255, 0, 255],
  fuchsia: [255, 0, 255],
  orange: [255, 165, 0],
  purple: [128, 0, 128],
  pink: [255, 192, 203],
  gold: [255, 215, 0],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Studio's HSL reading: hue in degrees, wrapped; saturation and lightness in percent, clamped. */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const light = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  const [r, g, b] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

/** The colour a key shows for what the effect returned: a CSS colour over an
 *  unlit LED, so transparency dims it. Anything unreadable is unlit, as in Studio. */
export function studioColor(value: unknown): LightingRgb8 {
  const off = { r: 0, g: 0, b: 0 };
  if (typeof value !== "string") return off;
  const text = value.trim().toLowerCase();
  let rgb: [number, number, number] | null = null;
  let alpha = 1;
  if (text.startsWith("#")) {
    let hex = text.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(hex)) return off;
    const n = parseInt(hex.slice(0, 6), 16);
    rgb = [n >> 16, (n >> 8) & 255, n & 255];
    if (hex.length === 8) alpha = parseInt(hex.slice(6), 16) / 255;
  } else if (text.startsWith("rgb") || text.startsWith("hsl")) {
    const slash = text.indexOf("/");
    const body = slash >= 0 ? text.slice(0, slash) : text;
    const nums = (body.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? []).map(Number);
    if (nums.length < 3 || nums.slice(0, 3).some(Number.isNaN)) return off;
    if (slash >= 0) {
      const tail = text.slice(slash + 1);
      alpha = parseFloat(tail) / (tail.includes("%") ? 100 : 1);
    } else if (nums.length > 3) {
      alpha = nums[3];
    }
    rgb = text.startsWith("rgb") ? [nums[0], nums[1], nums[2]] : hslToRgb(nums[0], nums[1], nums[2]);
  } else {
    rgb = NAMED[text] ?? null;
  }
  if (!rgb || Number.isNaN(alpha)) return off;
  const a = clamp(alpha, 0, 1);
  const [r, g, b] = rgb.map((channel) => Math.round(clamp(channel, 0, 255) * a));
  return { r, g, b };
}

type ShaderFn = (nx: number, ny: number, t: number, params: StudioParams) => unknown;

/** Runs the effect at each time (in seconds) for every key. Throws what the effect's code throws. */
export function renderStudio(effect: StudioEffect, params: StudioParams, keys: readonly StudioKey[], times: readonly number[]): StudioFrame[] {
  const shader = new Function("nx", "ny", "t", "params", `const fmod = (a, b) => a % b;\n${effect.body}`) as ShaderFn;
  return times.map((t) => keys.map((key) => studioColor(shader(key.nx, key.ny, t, params))));
}

const luma = ({ r, g, b }: LightingRgb8) => 0.299 * r + 0.587 * g + 0.114 * b;

function frameDistance(a: StudioFrame, b: StudioFrame): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i].r - b[i].r) + Math.abs(a[i].g - b[i].g) + Math.abs(a[i].b - b[i].b);
  return sum / Math.max(1, a.length * 3);
}

/** The shortest time after which the effect repeats, from frames `frameMs`
 *  apart that cover at least twice the longest loop considered; null when no
 *  lag up to half the frames brings it back near where it was. */
export function loopPeriodMs(frames: readonly StudioFrame[], frameMs: number, minMs = 200): number | null {
  const maxLag = Math.floor(frames.length / 2);
  const minLag = Math.max(1, Math.round(minMs / frameMs));
  const mismatch: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < frames.length; i++) sum += frameDistance(frames[i], frames[i + lag]);
    mismatch.push(sum / (frames.length - lag));
  }
  if (mismatch.length === 0) return null;
  const best = Math.min(...mismatch);
  const worst = Math.max(...mismatch);
  // A repeat is a dip: frames a short lag apart always look alike when the
  // effect moves slowly, so a lag counts only where the mismatch falls back
  // well below how far the effect strays. The first is the loop itself rather
  // than a multiple of it.
  const first = mismatch.findIndex(
    (value, i) =>
      value <= best + 2 &&
      value <= Math.min(6, worst * 0.3) &&
      i > 0 &&
      value <= mismatch[i - 1] &&
      (i + 1 >= mismatch.length || value <= mismatch[i + 1]),
  );
  return first < 0 ? null : (first + minLag) * frameMs;
}

/** A breathe's level (0–255) at `tMs`, as the firmware draws it, without its step rounding. */
export function breatheLevel(periodMs: number, phaseMs: number, tMs: number): number {
  const local = (((tMs % periodMs) + (phaseMs % periodMs)) % periodMs + periodMs) % periodMs;
  const half = periodMs / 2;
  return local < half ? (local * 255) / half : ((periodMs - local) * 255) / (periodMs - half);
}

/** What a stored light shows at `tMs`. */
export function lightAt(effect: LightingEffect | null, tMs: number): LightingRgb8 {
  if (!effect) return { r: 0, g: 0, b: 0 };
  if ("Solid" in effect) return effect.Solid.color;
  if ("Blink" in effect) {
    const { color, period_ms, phase_ms, duty } = effect.Blink;
    return ((tMs + phase_ms) % period_ms) < (period_ms * Math.min(duty, 100)) / 100 ? color : { r: 0, g: 0, b: 0 };
  }
  const { color, period_ms, phase_ms } = effect.Breathe;
  const level = breatheLevel(period_ms, phase_ms, tMs);
  return { r: Math.floor((color.r * level) / 255), g: Math.floor((color.g * level) / 255), b: Math.floor((color.b * level) / 255) };
}

/** Darker than this at its brightest, a key is left unlit. */
const DARK = 8;

export interface StudioLights {
  /** Each lit key's light, by LED; unlit keys are left out. */
  cells: Array<{ led: number; effect: LightingEffect }>;
  /** How close the keyboard comes to the effect, 0–1. */
  fidelity: number;
}

function fidelityOf(keys: readonly StudioKey[], frames: readonly StudioFrame[], lights: Map<number, LightingEffect>, frameMs: number): number {
  if (frames.length === 0 || keys.length === 0) return 1;
  let error = 0;
  frames.forEach((frame, index) => {
    keys.forEach((key, k) => {
      const shown = lightAt(lights.get(key.led) ?? null, index * frameMs);
      error += Math.abs(shown.r - frame[k].r) + Math.abs(shown.g - frame[k].g) + Math.abs(shown.b - frame[k].b);
    });
  });
  return Math.max(0, 1 - error / (frames.length * keys.length * 3 * 255));
}

function result(keys: readonly StudioKey[], frames: readonly StudioFrame[], lights: Map<number, LightingEffect>, frameMs: number): StudioLights {
  return {
    cells: keys.filter((key) => lights.has(key.led)).map((key) => ({ led: key.led, effect: lights.get(key.led) as LightingEffect })),
    fidelity: fidelityOf(keys, frames, lights, frameMs),
  };
}

/** One frame as solid colours. */
export function stillLights(keys: readonly StudioKey[], frame: StudioFrame): StudioLights {
  const lights = new Map<number, LightingEffect>();
  keys.forEach((key, k) => {
    if (luma(frame[k]) >= DARK) lights.set(key.led, { Solid: { color: frame[k] } });
  });
  return result(keys, [frame], lights, 0);
}

/** One loop of the effect, `frames` evenly spread over `periodMs`, as each key
 *  breathing in its brightest colour with its peak where the effect's is. A key
 *  that hardly changes stays solid. */
export function breathingLights(keys: readonly StudioKey[], frames: readonly StudioFrame[], periodMs: number): StudioLights {
  const period = Math.max(100, Math.round(periodMs));
  const frameMs = period / Math.max(1, frames.length);
  const lights = new Map<number, LightingEffect>();
  keys.forEach((key, k) => {
    const series = frames.map((frame) => frame[k]);
    const levels = series.map(luma);
    const top = Math.max(...levels);
    if (top < DARK) return;
    const brightest = series[levels.indexOf(top)];
    if (top - Math.min(...levels) < top * 0.15) {
      const mean = (channel: "r" | "g" | "b") => Math.round(series.reduce((sum, c) => sum + c[channel], 0) / series.length);
      lights.set(key.led, { Solid: { color: { r: mean("r"), g: mean("g"), b: mean("b") } } });
      return;
    }
    // The peak's place in the loop from the first harmonic, steadier than the brightest frame.
    let re = 0;
    let im = 0;
    levels.forEach((level, i) => {
      const angle = (2 * Math.PI * i) / levels.length;
      re += level * Math.cos(angle);
      im += level * Math.sin(angle);
    });
    const peakMs = ((Math.atan2(im, re) / (2 * Math.PI)) * period + period) % period;
    const phase = Math.round((period / 2 - peakMs + period) % period);
    lights.set(key.led, {
      Breathe: { color: brightest, period_ms: period, phase_ms: phase, step_ms: DEFAULT_TIMING.stepMs },
    });
  });
  return result(keys, frames, lights, frameMs);
}
