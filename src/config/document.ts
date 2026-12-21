// Configuration documents: the seam between a file on disk and live device
// state.
//
// Both supported formats — native MoErgo TOML and the MoErgo Layout Editor's
// JSON backup — are parsed, validated and rendered by the same Rust
// code the `moergo-control` CLI runs, compiled to wasm. Nothing here reimplements
// the formats; this module only assembles the arguments that code needs and
// restates its results in the workbench's own vocabulary.

import wasmInit, {
  detect_config_format,
  parse_config_document,
  render_config_as,
} from "../vendor/moergo-config-wasm/moergo_config_wasm";
import type {
  ConfigFormat,
  EffectParamSet,
  ExtensionCatalog,
  ImportNote,
  KeyTopologyInput,
  ParsedConfig,
  RuntimeSnapshot,
} from "../vendor/moergo-config-wasm/moergo_config_wasm";
import { boardForMatrixCells } from "../model/boards/transfer";
import type { LightingTopology, RynkSession } from "../session/types";
import { ruleToWire } from "../session/lighting-rules";
import { normalizePointingConfig } from "../model/pointing";
import { withBlinkDuties } from "../model/lighting/effect";
import type { WorkbenchState } from "../model/workbench-state";
import { initWasm as initRynkWasm } from "../session/wasm";

export type { ConfigFormat, ExtensionCatalog, ImportNote, ParsedConfig, RuntimeSnapshot };

let wasmReady: Promise<unknown> | null = null;

/** One-shot loader for the vendored document module, mirroring the session's
 *  own wasm loader: a failed init is retryable on the next attempt. */
export function initConfigWasm(): Promise<unknown> {
  wasmReady ??= Promise.all([wasmInit(), initRynkWasm()]).catch((error: unknown) => {
    wasmReady = null;
    throw error;
  });
  return wasmReady;
}

/** What the connected keyboard advertises, which is what lets a file's effect,
 *  palette and parameter *names* resolve to the indices the protocol uses.
 *
 *  Reading every effect's parameter list costs one request per effect, so this
 *  is built on demand rather than during connect. Firmware predating the
 *  parameter surface rejects the request outright. Once the extension is
 *  advertised, a failed parameter read makes an export incomplete and must be
 *  reported rather than silently represented as an effect with no parameters. */
export async function loadCatalog(
  session: RynkSession,
  state: WorkbenchState,
  effectNames: string[],
  paletteNames: string[],
): Promise<ExtensionCatalog> {
  if (state.lightingExtension === null) return { effects: [], palettes: [], params: [] };
  const params: EffectParamSet[] = [];
  for (let effect = 0; effect < effectNames.length; effect += 1) {
    const items = await session.lighting.extensionParams(effect);
    if (items.length > 0) params.push({ effect, name: effectNames[effect], params: items });
  }
  return { effects: effectNames, palettes: paletteNames, params };
}

/** Live state as a snapshot, which is what an export renders and what an
 *  imported document is compared against.
 *
 *  Lighting is present only when the device has the durable surfaces a file
 *  describes. A device without them still exports a keymap, which is the whole
 *  of a MoErgo document anyway. */
export function snapshotFromState(
  state: WorkbenchState,
  bluetoothName?: string,
  catalog?: ExtensionCatalog,
): RuntimeSnapshot {
  const layerSize = state.layers[0]?.length;
  const board = layerSize === undefined ? undefined : boardForMatrixCells(layerSize);
  if (board === undefined || state.layers.some((layer) => layer.length !== layerSize)) {
    throw new Error(`Cannot export unsupported or inconsistent matrix size ${layerSize ?? 0}.`);
  }
  const lightingState = state.lightingState;
  const wakeMask = state.lightingOutputMode?.wake_layers ?? state.lightingControls.wake_layers;
  // A file holds each blink at the duty it runs at (a stored 128 is 100).
  const lighting =
    lightingState === null || state.scenePolicy === null
      ? undefined
      : withBlinkDuties({
          brightness: lightingState.output_brightness,
          output_mode: state.lightingOutputMode?.mode ?? "AlwaysOn",
          wake_layers: state.layers.flatMap((_, layer) =>
            ((wakeMask >>> layer) & 1) === 1 ? [layer] : [],
          ),
          scene_policy: state.scenePolicy,
          background: lightingState.background,
          effects: state.lightingExtension?.state,
          overlay: state.lightingExtensionLayers?.overlay,
          // Save also reads effects whose controls have never been opened.
          effect_params: !state.lightingExtension || !catalog ? [] : catalog.params.flatMap(({ effect, params }) =>
            params.flatMap((param, index) => {
              const value = state.extensionParams[effect]?.[index]?.value ?? param.value;
              return value === param.default ? [] : [{ effect, index, value }];
            }),
          ),
          scenes: state.scenes,
          // Distinguish "no such table in this firmware" from an empty one; a
          // file naming rules conflicts with the former and not the latter.
          conditional_scenes: state.runtimeConditionalScenes.map(ruleToWire),
        });
  return {
    // The device reports no BLE advertising name and the renderer does not fall
    // back to the file being replaced, so a round-trip only keeps one a caller
    // carries over from the document it parsed.
    bluetooth_name: bluetoothName,
    rows: board.rows,
    cols: board.cols,
    default_layer: state.defaultLayer,
    layers: state.layers,
    // Firmware without the metadata endpoints reads as `undefined`, which
    // leaves an export taking its layer labels from the file being replaced.
    layer_names: state.layerMetadata ?? undefined,
    lighting,
    pointing: state.pointingConfig ? normalizePointingConfig(state.pointingConfig) : undefined,
    // Live state always describes all three, so an export never renders a file
    // that would read as "leave them alone" when it meant to record them.
    behaviors: {
      config: state.behavior ?? undefined,
      options: state.behaviorOptions ?? undefined,
      morse_profiles: structuredClone(state.morseProfiles),
      hold_trigger_positions:
        state.morseHoldTriggerPositionCapacity === null
          ? undefined
          : state.morseHoldTriggerPositions,
      auto_mouse_layers: state.autoMouseLayers,
      morses: state.morse,
      combos: state.combos,
      forks: state.forks,
      macros: [...state.macroOps],
    },
  };
}

export function detectFormat(text: string): ConfigFormat {
  return detect_config_format(text);
}

/** The advertised topology in the shape the parser reads it in. A document that
 *  addresses lighting by `key`, by zone, or with `all` can only be lowered to
 *  emitter ids against the board that has them, so every parse that can reach a
 *  keyboard passes this; a device with no lighting advertises no LEDs, and
 *  omitting it there keeps the parser's own "no topology" wording. */
export function topologyInput(topology: LightingTopology): KeyTopologyInput | undefined {
  if (topology.leds.length === 0) return undefined;
  return {
    revision: topology.revision,
    keys: topology.keys,
    leds: topology.leds.map(({ id, key, zone_start, zone_len }) => ({
      id,
      key,
      zone_start,
      zone_len,
    })),
    zones: topology.zones,
    zone_memberships: topology.zoneMemberships,
  };
}

/** Parse and fully validate a document before anything is written. A document
 *  that cannot be represented fails here, naming the exact layer and key, so a
 *  bad file never leaves the keyboard half-written. */
export function parseDocument(
  text: string,
  catalog: ExtensionCatalog,
  topology?: LightingTopology,
): ParsedConfig {
  return parse_config_document(text, catalog, topology && topologyInput(topology));
}

/** Render live state as a document. `previous` is the file being replaced: it
 *  carries the layer ids, and the labels for slots the firmware reports vacant
 *  or does not store; for MoErgo output it is also the template that preserves
 *  the editor-owned sections — macros, combos, custom behaviors, the
 *  document's identity — that Rynk never sees. */
export function renderDocument(
  snapshot: RuntimeSnapshot,
  catalog: ExtensionCatalog,
  format: ConfigFormat,
  previous?: string,
): string {
  return render_config_as(snapshot, catalog, format, previous);
}

export const FORMAT_LABEL: Record<ConfigFormat, string> = {
  toml: "TOML",
  "moergo-json": "MoErgo JSON",
};

export const FORMAT_EXTENSION: Record<ConfigFormat, string> = {
  toml: "toml",
  "moergo-json": "json",
};
