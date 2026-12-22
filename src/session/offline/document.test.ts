import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { loadCatalog, parseDocument } from "../../config/document";
import { exportDocument } from "../../config/transfer";
import { openBundle } from "../../ui/bundle";
import { initSync as initConfig } from "../../vendor/moergo-config-wasm/moergo_config_wasm";
import { initSync as initRynk } from "../../vendor/rynk-wasm/rynk_wasm";
import { initialWorkbenchState } from "../../workbench/initial-state";
import { openOfflineDocument } from "./board";

beforeAll(() => {
  initConfig({ module: readFileSync("src/vendor/moergo-config-wasm/moergo_config_wasm_bg.wasm") });
  initRynk({ module: readFileSync("src/vendor/rynk-wasm/rynk_wasm_bg.wasm") });
});

const GO60 = `rows = 5
default_layer = 0

[[layer]]
id = "base"
name = "Base"
keys = """
KC_ACL0 KC_ACL1 KC_ACL2 KC_D KC_E KC_F KC_G KC_H KC_I KC_J KC_K KC_L KC_M KC_N
KC_A KC_B KC_C KC_D KC_E KC_F KC_G KC_H KC_I KC_J KC_K KC_L KC_M KC_N
KC_A KC_B KC_C KC_D KC_E KC_F KC_G KC_H KC_I KC_J KC_K KC_L KC_M KC_N
KC_A KC_B KC_C KC_D KC_E KC_F -- -- KC_I KC_J KC_K KC_L KC_M KC_N
-- -- KC_C KC_D KC_E -- -- -- -- KC_J KC_K KC_L -- --
"""

[[pointing.device]]
device_id = 0
mode = "scroll"

[[pointing.device]]
device_id = 1
mode = "cursor"
multiplier_x = 2
multiplier_y = 2

[[pointing.override]]
device_id = 1
layer = 0
mode = "press"
holds = 3

[lighting]
brightness = 255
output_mode = "powered-only"
scene_policy = "active-stack"
conditional_scene = [{ key = [0, 5], color = "#ff2000", indicators = { caps_lock = true } }]

[lighting.background]
enabled = false
hue = 0
saturation = 0
value = 0
speed = 128
mode = "solid"

[lighting.effects]
effect = "Keyfall"
palette = "Dracula"
value = 255
speed = 73

[lighting.effects.params.Keyfall]
Gravity = 1

[bluetooth_names]
abc123 = "Travel"
`;

describe("offline layout files", () => {
  it("keeps Go60 speed keys, pad modes, per-key lights and device names through Save", async () => {
    const { parsed, session } = openOfflineDocument(GO60);
    try {
      const bundle = await openBundle(session);
      expect(bundle.boardProfile?.id).toBe("go60");
      expect(bundle.model.keys).toHaveLength(60);
      expect(bundle.model.pointingDevices.map((pad) => pad.id)).toEqual([0, 1]);
      expect(bundle.topology.leds).toHaveLength(60);
      expect(parsed.snapshot.lighting?.conditional_scenes).toMatchObject([{ led_id: 3 }]);
      const state = initialWorkbenchState(bundle);
      const catalog = await loadCatalog(session, state, bundle.extensionEffectNames, bundle.extensionPaletteNames);
      const saved = exportDocument(state, catalog, "toml", GO60, bundle.incompleteReads, bundle.topology);
      expect(saved).toContain("KC_ACL0 KC_ACL1 KC_ACL2");
      expect(saved).toContain('abc123 = "Travel"');
      const { snapshot } = parseDocument(saved, catalog, bundle.topology);
      expect(snapshot.pointing).toEqual(parsed.snapshot.pointing);
      expect(snapshot.lighting?.effect_params).toEqual([{ effect: 9, index: 0, value: 1 }]);
    } finally {
      await session.close();
    }
  });

  it("keeps the Glove80 matrix for a MoErgo JSON backup", async () => {
    const { session } = openOfflineDocument(JSON.stringify({
      keyboard: "glove80",
      layer_names: ["Base"],
      layers: [Array.from({ length: 80 }, () => ({ value: "&trans" }))],
    }));
    try {
      expect(await session.device.capabilities()).toMatchObject({ num_rows: 6, num_cols: 14 });
      expect((await session.device.layout()).variants[0].keys).toHaveLength(80);
    } finally {
      await session.close();
    }
  });
});
