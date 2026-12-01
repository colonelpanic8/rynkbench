// The RGB Studio tab's working state: the pasted effect and its settings, the
// effect drawn over time in a worker, how long it takes to repeat, and the
// lights a layer would get from it. Putting them on a layer is one
// set_layer_lights operation, so it goes through Guard, the draft and Undo.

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
import { renderInWorker } from "../lighting/studioRunner";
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

export type StudioMode = "breathe" | "still";

export function useStudio() {
  const { bundle, state, io } = useWorkbench();
  const source = useSyncExternalStore(effectSetting.subscribe, effectSetting.get, effectSetting.get);
  const parsed = useMemo(() => parseStudioEffect(source), [source]);
  const effect = "error" in parsed ? null : parsed;
  const [params, setParams] = useState<StudioParams>(() => (effect ? defaultParams(effect) : {}));
  const keys = useMemo(() => studioKeys(bundle.model), [bundle.model]);

  const [mode, setMode] = useState<StudioMode>("breathe");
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

  const lights: StudioLights | null = useMemo(() => {
    if (mode === "still") {
      const frame = sample?.[Math.min(sample.length - 1, Math.round(stillAtMs / SAMPLE_MS))];
      return frame ? stillLights(keys, frame) : null;
    }
    return loop ? breathingLights(keys, loop, periodMs) : null;
  }, [mode, sample, loop, keys, stillAtMs, periodMs]);

  return {
    source,
    setSource: (text: string) => effectSetting.set(text),
    reset: () => effectSetting.set(STARTER_EFFECT),
    effect,
    problem: "error" in parsed ? parsed.error : error,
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
    periodFound: periodOverride === null && detectedMs !== null,
    setPeriodMs: setPeriodOverride,
    lights,
    put: () => io.apply("set_layer_lights", { layer, cells: lights?.cells ?? [] }),
  };
}

export type Studio = ReturnType<typeof useStudio>;
