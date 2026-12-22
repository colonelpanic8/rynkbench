// Runs an RGB Studio effect's code away from the page: pasted code cannot
// reach the keyboard link or the app, and one that never returns is ended.

import { renderStudio, type StudioEffect, type StudioKey, type StudioParams } from "../../model/lighting/studio";

export interface StudioJob {
  effect: StudioEffect;
  params: StudioParams;
  keys: StudioKey[];
  times: number[];
}

const reply = (message: unknown) => (self as unknown as { postMessage(message: unknown): void }).postMessage(message);

self.onmessage = (event: MessageEvent<StudioJob>) => {
  const { effect, params, keys, times } = event.data;
  try {
    reply({ frames: renderStudio(effect, params, keys, times) });
  } catch (error) {
    reply({ error: error instanceof Error ? error.message : String(error) });
  }
};
