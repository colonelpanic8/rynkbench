import type { ExtensionCatalog, RuntimeSnapshot } from "../../config/document";
import { parseOfflineDocument } from "../../config/offline";
import { boardForSnapshot } from "../../model/boards/transfer";
import type { RynkSession } from "../types";
import { memorySession, type BoardSpec } from "../mock/board";
import { glove80Board } from "../mock/glove80";
import { go60Template } from "./go60";
import { ruleFromWire } from "../lighting-rules";
import { bleProfiles } from "../../model/connection";

const NEW_CONFIG_LAYERS = 6;

function defaultLayers(): RuntimeSnapshot["layers"] {
  const base = structuredClone(glove80Board.defaultLayers[0]);
  const transparent = structuredClone(glove80Board.defaultLayers[1]);
  return [base, ...Array.from({ length: NEW_CONFIG_LAYERS - 1 }, () => structuredClone(transparent))];
}

const templates = { glove80: glove80Board, go60: go60Template };

/** Both MoErgo firmware builds use the same PaletteFX pack. */
export function offlineCatalog(): ExtensionCatalog {
  const pack = glove80Board.extensionEffects;
  if (!pack) return { effects: [], palettes: [], params: [] };
  return {
    effects: [...pack.effects],
    palettes: [...pack.palettes],
    params: Object.entries(pack.params ?? {}).map(([effect, params]) => ({
      effect: Number(effect),
      name: pack.effects[Number(effect)],
      params: params.map((param) => ({ ...param, value: param.default })),
    })),
  };
}

export function openOfflineDocument(text: string) {
  const parsed = parseOfflineDocument(text, offlineCatalog(), {
    glove80: glove80Board.topology,
    go60: go60Template.topology,
  });
  return { parsed, session: openOfflineBoard(parsed.snapshot) };
}

/** A new layout starts on the Glove80. An opened layout keeps its own board. */
export function offlineBoard(snapshot?: RuntimeSnapshot): BoardSpec {
  const template = snapshot ? templates[boardForSnapshot(snapshot).id] : glove80Board;
  const layers = structuredClone(snapshot?.layers ?? defaultLayers());
  const behaviors = snapshot?.behaviors;
  const lighting = snapshot?.lighting;
  const wakeLayers = lighting?.wake_layers?.reduce(
    (mask, layer) => mask + 2 ** layer,
    0,
  ) ?? template.lightingControls?.wake_layers ?? 0;
  const extensionEffects = structuredClone(template.extensionEffects!);
  for (const write of lighting?.effect_params ?? []) {
    const param = extensionEffects.params?.[write.effect]?.[write.index];
    if (param) param.initial = write.value;
  }

  return {
    ...template,
    title: `${template.info.product_name} configuration`,
    description: "Local configuration workspace — no keyboard connection.",
    info: {
      ...template.info,
      serial_number: "OFFLINE",
    },
    build: { label: "Offline configuration workspace" },
    capabilities: {
      ...template.capabilities,
      num_layers: layers.length,
    },
    connection: {
      usb: "Disabled",
      ble: bleProfiles(template.capabilities.num_ble_profiles, 0),
      selected: 0,
      preferred: "Usb",
    },
    defaultLayers: layers,
    pointingConfig: structuredClone(snapshot?.pointing ?? template.pointingConfig),
    // A parsed document names its own layers; only a document that says
    // nothing falls back to the board's stock labels.
    layerNames: layers.map(
      (_, layer) =>
        snapshot?.layer_names?.[layer]?.name ||
        template.layerNames?.[layer] ||
        `Layer ${layer}`,
    ),
    defaultEncoders: Array.from({ length: layers.length }, () => []),
    initialDefaultLayer: snapshot?.default_layer ?? 0,
    initialActiveLayers: [snapshot?.default_layer ?? 0],
    battery: "Unavailable",
    peripheralBattery: "Unavailable",
    brightness: lighting?.brightness ?? 255,
    background:
      structuredClone(lighting?.background) ?? {
        enabled: false,
        hue: 0,
        saturation: 0,
        value: 0,
        speed: 128,
        mode: "Solid",
      },
    behavior: structuredClone(behaviors?.config ?? template.behavior),
    behaviorOptions: structuredClone(behaviors?.options ?? template.behaviorOptions),
    morseProfileCount: Math.max(
      16,
      ...(behaviors?.morse_profiles ?? []).map((entry) => entry.index + 1),
    ),
    seedMorseProfiles: structuredClone(behaviors?.morse_profiles ?? []),
    holdTriggerPositionCapacity: Math.max(64, behaviors?.hold_trigger_positions?.length ?? 0),
    seedHoldTriggerPositions: structuredClone(behaviors?.hold_trigger_positions ?? []),
    autoMouseLayerCapacity: Math.max(16, behaviors?.auto_mouse_layers?.length ?? 0),
    seedAutoMouseLayers: structuredClone(behaviors?.auto_mouse_layers ?? []),
    seedCombos: structuredClone(behaviors?.combos ?? []),
    seedMorse: structuredClone(behaviors?.morses ?? []),
    seedForks: structuredClone(behaviors?.forks ?? []),
    seedMacros: structuredClone(behaviors?.macros ?? []),
    seedScenes: structuredClone(lighting?.scenes ?? []),
    sceneCapacity: Math.max(256, lighting?.scenes.length ?? 0),
    compiledScenes: [],
    compiledScenePolicy: "EffectiveOnly",
    initialLayerPolicy: lighting?.scene_policy ?? "EffectiveOnly",
    conditionalScenes: [],
    lightingControls: { output_toggle_user_action: undefined, wake_layers: wakeLayers },
    runtimeConditionalCapacity: Math.max(64, lighting?.conditional_scenes?.length ?? 0),
    runtimeConditionalPredicates: true,
    seedRuntimeConditionalScenes: structuredClone(
      lighting?.conditional_scenes?.map(ruleFromWire) ?? [],
    ),
    lightingOutputMode: {
      ...structuredClone(template.lightingOutputMode!),
      mode: lighting?.output_mode ?? "PoweredOnly",
      powered: false,
      wake_active: false,
      effective_enabled: true,
      wake_layers: wakeLayers,
    },
    extensionEffects: {
      ...extensionEffects,
      initial: structuredClone(lighting?.effects ?? extensionEffects.initial),
      // Tri-state: `undefined` would claim the workspace cannot layer at all.
      overlay: lighting?.overlay ?? null,
    },
  };
}

export function openOfflineBoard(snapshot?: RuntimeSnapshot): RynkSession {
  return memorySession(offlineBoard(snapshot), "offline");
}
