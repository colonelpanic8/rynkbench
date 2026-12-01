// The RGB Studio tab's working state: the pasted effect and its settings, the
// effect drawn over time in a worker, how long it takes to repeat, and the
// lights a layer would get from it. Putting them on a layer is one
// set_layer_lights operation, so it goes through Guard, the draft and Undo.
// Where the keyboard runs effect programs, the effect can instead be compiled
// and run there as it is (io.runProgram, ADR 0025).

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  breathingLights,
  defaultParams,
  loopPeriodMs,
  parseStudioEffect,
  stillLights,
  studioKeys,
  type StudioFrame,
  type StudioLights,
  type StudioParams,
  STARTER_EFFECT,
} from "../../model/lighting/studio";
import { compileStudioProgram } from "../../model/lighting/program-compile";
import { runStudioProgram } from "../../model/lighting/program-vm";
import { renderInWorker } from "../lighting/studioRunner";
import { useCapability } from "../use-capabilities";
import { createSetting, SETTING_KEYS } from "../settings";
import { useWorkbench } from "../state";

const effectSetting = createSetting(SETTING_KEYS.studioEffect, (raw) => raw ?? STARTER_EFFECT);

/** Frames sampled to find the loop: 50 ms apart over 12 s, so loops up to 6 s are found. */
const SAMPLE_MS = 50;
const SAMPLE_TIMES = Array.from({ length: 240 }, (_, i) => (i * SAMPLE_MS) / 1000);
/** Frames over one loop for the breathing fit. */
const LOOP_FRAMES = 60;
/** The loop used when the effect has none of its own. */
const FALLBACK_PERIOD_MS = 3000;

export type StudioMode = "breathe" | "still" | "program";

/** How alike two runs of the effect are, 0–1. */
function likeness(a: readonly StudioFrame[], b: readonly StudioFrame[]): number {
  let error = 0;
  let count = 0;
  a.forEach((frame, i) =>
    frame.forEach((c, k) => {
      const d = b[i]?.[k] ?? { r: 0, g: 0, b: 0 };
      error += Math.abs(c.r - d.r) + Math.abs(c.g - d.g) + Math.abs(c.b - d.b);
      count += 3;
    }),
  );
  return count ? 1 - error / (count * 255) : 1;
}

export function useStudio() {
  const { bundle, state, io } = useWorkbench();
  const source = useSyncExternalStore(effectSetting.subscribe, effectSetting.get, effectSetting.get);
  const parsed = useMemo(() => parseStudioEffect(source), [source]);
  const effect = "error" in parsed ? null : parsed;
  const [params, setParams] = useState<StudioParams>(() => (effect ? defaultParams(effect) : {}));
  const keys = useMemo(() => studioKeys(bundle.model), [bundle.model]);

  const programCapability = useCapability("lighting.program");
  const customEffect = bundle.extensionEffectNames.indexOf("Custom");
  const canRun = programCapability !== undefined && customEffect >= 0;
  const [mode, setMode] = useState<StudioMode>(canRun ? "program" : "breathe");
  const [layer, setLayer] = useState(state.uiLayer);
  const [stillAtMs, setStillAtMs] = useState(0);
  const [periodOverride, setPeriodOverride] = useState<number | null>(null);
  const [sample, setSample] = useState<StudioFrame[] | null>(null);
  const [loop, setLoop] = useState<StudioFrame[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A new effect starts from its own settings.
  useEffect(() => {
    if (effect) setParams(defaultParams(effect));
    setPeriodOverride(null);
  }, [effect]);

  useEffect(() => {
    if (!effect || keys.length === 0) return;
    let live = true;
    const timer = setTimeout(() => {
      renderInWorker({ effect, params, keys, times: SAMPLE_TIMES }).then(
        (frames) => live && (setSample(frames), setError(null)),
        (failure: Error) => live && (setSample(null), setError(failure.message)),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [effect, params, keys]);

  const detectedMs = useMemo(() => (sample ? loopPeriodMs(sample, SAMPLE_MS) : null), [sample]);
  const periodMs = periodOverride ?? detectedMs ?? FALLBACK_PERIOD_MS;

  useEffect(() => {
    if (!effect || mode !== "breathe" || keys.length === 0) return;
    let live = true;
    const times = Array.from({ length: LOOP_FRAMES }, (_, i) => (i * periodMs) / LOOP_FRAMES / 1000);
    renderInWorker({ effect, params, keys, times }).then(
      (frames) => live && setLoop(frames),
      (failure: Error) => live && (setLoop(null), setError(failure.message)),
    );
    return () => {
      live = false;
    };
  }, [effect, params, keys, mode, periodMs]);

  const periodFound = periodOverride === null && detectedMs !== null;
  const compiled = useMemo(
    () => (mode === "program" && effect ? compileStudioProgram(effect, params, { loopMs: periodFound ? periodMs : 0 }) : null),
    [mode, effect, params, periodFound, periodMs],
  );
  const program = compiled && "bytes" in compiled ? compiled.bytes : null;
  // What the keyboard will draw: the compiled program at every other sampled moment.
  const programFrames = useMemo(
    () =>
      program && sample
        ? SAMPLE_TIMES.filter((_, i) => i % 2 === 0).map((t) => keys.map((key) => runStudioProgram(program, key.nx, key.ny, t)))
        : null,
    [program, sample, keys],
  );

  const lights: StudioLights | null = useMemo(() => {
    if (mode === "program") {
      return programFrames && sample ? { cells: [], fidelity: likeness(programFrames, sample.filter((_, i) => i % 2 === 0)) } : null;
    }
    if (mode === "still") {
      const frame = sample?.[Math.min(sample.length - 1, Math.round(stillAtMs / SAMPLE_MS))];
      return frame ? stillLights(keys, frame) : null;
    }
    return loop ? breathingLights(keys, loop, periodMs) : null;
  }, [mode, sample, loop, keys, stillAtMs, periodMs, programFrames]);

  return {
    source,
    setSource: (text: string) => effectSetting.set(text),
    reset: () => effectSetting.set(STARTER_EFFECT),
    effect,
    problem: "error" in parsed ? parsed.error : compiled && "error" in compiled ? compiled.error : error,
    params,
    setParam: (name: string, value: number | string) => setParams((current) => ({ ...current, [name]: value })),
    keys,
    sample,
    sampleMs: SAMPLE_MS,
    mode,
    setMode,
    layer,
    setLayer,
    layers: bundle.caps.num_layers,
    stillAtMs,
    setStillAtMs,
    periodMs,
    /** Whether the loop length came from the effect itself. */
    periodFound,
    setPeriodMs: setPeriodOverride,
    lights,
    put: () => io.apply("set_layer_lights", { layer, cells: lights?.cells ?? [] }),
    /** The keyboard runs effect programs and has the effect that runs them. */
    canRun,
    program,
    programCapacity: programCapability?.bytes ?? 0,
    /** The compiled program as the keyboard draws it, frames twice `sampleMs` apart. */
    programFrames,
    run: () => (program ? io.runProgram(program, customEffect) : Promise.resolve({ ok: false as const, message: "Nothing to run." })),
  };
}

export type Studio = ReturnType<typeof useStudio>;
