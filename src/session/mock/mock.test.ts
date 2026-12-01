import { readFileSync } from "node:fs";
import { initSync } from "../../vendor/moergo-config-wasm/moergo_config_wasm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type {
  ComboDefinition,
  LightingConditionalSceneCell,
  LightingAdvancedConditionalSceneCell,
  Morse,
  TopicEvent,
} from "../../vendor/rynk-wasm/rynk_wasm";
import type { RynkSession } from "../types";
import { buildKeyboardModel } from "../../model/keyboard";
import { enrichmentFor } from "../../model/boards";
import { mockProviders } from "./index";
import { glove80Board } from "./glove80";
import { ortho60Board } from "./ortho60";
import { emptyMorseProfile } from "../../model/slots";
import { isUnsupportedError } from "../unsupported";
import { mockProvider, type BoardSpec } from "./board";
import { stub48Board } from "./stub48";
import { plain36Board } from "./plain36";

beforeAll(() => initSync({ module: readFileSync("src/vendor/moergo-config-wasm/moergo_config_wasm_bg.wasm") }));

const boards: Array<[string, BoardSpec]> = [
  ["Glove80", glove80Board],
  ["Ortho 60", ortho60Board],
  ["Dev stub 48", stub48Board],
];

async function withSession(
  spec: BoardSpec,
  run: (session: RynkSession) => Promise<void>,
): Promise<void> {
  const session = await mockProvider(spec).connect();
  try {
    await run(session);
  } finally {
    await session.close();
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.each(boards)("%s topology", (_name, spec) => {
  const { topology, capabilities, layout } = spec;

  it("keeps every LED zone span inside the membership table, over known zones", () => {
    const zoneIds = new Set(topology.zones.map((zone) => zone.id));
    for (const led of topology.leds) {
      expect(led.zone_start + led.zone_len).toBeLessThanOrEqual(topology.zoneMemberships.length);
      for (const member of topology.zoneMemberships.slice(led.zone_start, led.zone_start + led.zone_len)) {
        expect(zoneIds.has(member)).toBe(true);
      }
    }
  });

  it("routes every LED exactly once, with unique wiring per node/output", () => {
    const ledIds = new Set(topology.leds.map((led) => led.id));
    expect(new Set(topology.routes.map((route) => route.led_id)).size).toBe(topology.routes.length);
    const wiring = new Set<string>();
    for (const route of topology.routes) {
      expect(ledIds.has(route.led_id)).toBe(true);
      const slot = `${route.node}/${route.output}/${route.physical_index}`;
      expect(wiring.has(slot)).toBe(false);
      wiring.add(slot);
    }
  });

  it("keeps matrix positions within capabilities dims", () => {
    const check = (row: number, col: number) => {
      expect(row).toBeGreaterThanOrEqual(0);
      expect(row).toBeLessThan(capabilities.num_rows);
      expect(col).toBeGreaterThanOrEqual(0);
      expect(col).toBeLessThan(capabilities.num_cols);
    };
    for (const led of topology.leds) {
      expect(led.key).toBeDefined();
      check(led.key!.row, led.key!.col);
    }
    for (const physical of topology.physicalKeys) check(physical.matrix.row, physical.matrix.col);
  });

  it("gives every layout key a unique matrix position, backed by an LED", () => {
    const variant = layout.variants[layout.default_variant];
    const seen = new Set<string>();
    const ledAt = new Set(topology.leds.map((led) => `${led.key!.row},${led.key!.col}`));
    for (const key of variant.keys) {
      const at = `${key.row},${key.col}`;
      expect(seen.has(at)).toBe(false);
      seen.add(at);
      expect(ledAt.has(at)).toBe(true);
    }
    expect(variant.keys.length).toBe(topology.leds.length);
  });

  it("reports lighting capabilities consistent with the topology", async () => {
    await withSession(spec, async (session) => {
      const caps = await session.lighting.capabilities();
      expect(caps.led_count).toBe(topology.leds.length);
      expect(caps.route_count).toBe(topology.routes.length);
      expect(caps.zone_count).toBe(topology.zones.length);
      expect(caps.zone_membership_count).toBe(topology.zoneMemberships.length);
      expect(caps.topology_revision).toBe(topology.revision);
    });
  });
});

describe("keymap", () => {
  it("round-trips setKey through readAll", async () => {
    await withSession(glove80Board, async (session) => {
      const caps = await session.device.capabilities();
      const before = await session.keymap.readAll();
      expect(before).toHaveLength(caps.num_layers);
      for (const layer of before) expect(layer.actions).toHaveLength(caps.num_rows * caps.num_cols);
      expect(before[0].actions[2 * caps.num_cols + 1]).toEqual({ Single: { Key: { Hid: "Q" } } });
      expect(before[1].actions[2 * caps.num_cols + 1]).toBe("Transparent");

      await session.keymap.setKey(0, 2, 1, { Single: { Key: { Hid: "X" } } });
      const after = await session.keymap.readAll();
      expect(after[0].actions[2 * caps.num_cols + 1]).toEqual({ Single: { Key: { Hid: "X" } } });
      // Other layers untouched.
      expect(after[1].actions[2 * caps.num_cols + 1]).toBe("Transparent");
    });
  });

  it("rejects out-of-range writes", async () => {
    await withSession(ortho60Board, async (session) => {
      await expect(session.keymap.setKey(0, 5, 0, "No")).rejects.toThrow(/out of range/);
      await expect(session.keymap.setKey(9, 0, 0, "No")).rejects.toThrow(/out of range/);
    });
  });

  it("round-trips encoder actions on the Ortho 60", async () => {
    await withSession(ortho60Board, async (session) => {
      const initial = await session.keymap.getEncoder(0, 0);
      expect(initial.clockwise).toEqual({ Single: { Key: { Hid: "AudioVolUp" } } });
      const next = { clockwise: { Single: { Key: { Hid: "BrightnessUp" } } }, counter_clockwise: { Single: { Key: { Hid: "BrightnessDown" } } } } as const;
      await session.keymap.setEncoder(0, 0, next);
      expect(await session.keymap.getEncoder(0, 0)).toEqual(next);
      // The Glove80 has none.
      const glove = await mockProvider(glove80Board).connect();
      await expect(glove.keymap.getEncoder(0, 0)).rejects.toThrow(/out of range/);
      await glove.close();
    });
  });

  it("pushes LayerChange when the default layer changes", async () => {
    await withSession(ortho60Board, async (session) => {
      const events: TopicEvent[] = [];
      session.onTopic((event) => events.push(event));
      expect(await session.keymap.defaultLayer()).toBe(0);
      await session.keymap.setDefaultLayer(1);
      expect(await session.keymap.defaultLayer()).toBe(1);
      expect(await session.keymap.currentLayer()).toBe(1);
      expect(await session.keymap.layerState()).toEqual({
        defaultLayer: 1,
        activeLayers: [1],
        complete: true,
      });
      expect(events).toContainEqual({ LayerChange: 1 });
    });
  });
});

describe("lighting overlay", () => {
  const cellFor = (led_id: number, ttl_ms?: number) => ({
    led_id,
    effect: { Solid: { color: { r: 255, g: 64, b: 0 } } },
    ttl_ms,
  });

  it("round-trips replace/read/clear with revision bumps and pushes", async () => {
    await withSession(glove80Board, async (session) => {
      const events: TopicEvent[] = [];
      session.onTopic((event) => events.push(event));

      const initial = await session.lighting.state();
      expect(initial.overlay_len).toBe(0);
      expect(initial.background.enabled).toBe(false);

      const replaced = await session.lighting.replaceOverlay([cellFor(0), cellFor(41)]);
      expect(replaced.overlay_len).toBe(2);
      expect(replaced.revision).toBeGreaterThan(initial.revision);

      const readBack = await session.lighting.readOverlay();
      expect(readBack.map((cell) => cell.led_id).sort((a, b) => a - b)).toEqual([0, 41]);
      expect(readBack[0].effect).toEqual(cellFor(0).effect);

      const cleared = await session.lighting.clearOverlay();
      expect(cleared.overlay_len).toBe(0);
      expect(cleared.revision).toBeGreaterThan(replaced.revision);
      expect(await session.lighting.readOverlay()).toEqual([]);

      expect(events.filter((event) => "LightingChange" in event).length).toBe(2);
    });
  });

  it("rejects unknown LEDs and zero TTLs", async () => {
    await withSession(ortho60Board, async (session) => {
      await expect(session.lighting.replaceOverlay([cellFor(999)])).rejects.toThrow(/unknown LED/);
      await expect(session.lighting.replaceOverlay([cellFor(0, 0)])).rejects.toThrow(/TTL/);
    });
  });

  it("expires TTL cells and announces the change", async () => {
    await withSession(ortho60Board, async (session) => {
      const events: TopicEvent[] = [];
      session.onTopic((event) => events.push(event));
      const replaced = await session.lighting.replaceOverlay([cellFor(3, 30), cellFor(4)]);
      expect(replaced.overlay_len).toBe(2);
      await sleep(120);
      const remaining = await session.lighting.readOverlay();
      expect(remaining.map((cell) => cell.led_id)).toEqual([4]);
      expect((await session.lighting.state()).overlay_len).toBe(1);
      expect(events.filter((event) => "LightingChange" in event).length).toBe(2);
    });
  });
});

describe("lighting scenes", () => {
  const sceneCell = (layer: number, led_id: number) => ({
    layer,
    led_id,
    effect: { Solid: { color: { r: 0, g: 128, b: 255 } } },
  });

  it("reports status and the seeded number-row scene on the Glove80", async () => {
    await withSession(glove80Board, async (session) => {
      const status = await session.lighting.scenes.sceneStatus();
      expect(status.capacity).toBe(256);
      expect(status.policy).toBe("EffectiveOnly");
      expect(status.chunk_capacity).toBeGreaterThan(0);
      const cells = await session.lighting.scenes.readScenes();
      expect(cells).toHaveLength(status.scene_len);
      expect(cells.length).toBe(10);
      expect(cells.every((cell) => cell.layer === 1)).toBe(true);
      // Advertised via the LAYER_SCENES feature bit too.
      expect((await session.lighting.capabilities()).features & (1 << 6)).not.toBe(0);
    });
  });

  it("reports immutable compiled defaults separately from runtime scenes", async () => {
    await withSession(glove80Board, async (session) => {
      const status = await session.lighting.scenes.compiledStatus();
      const cells = await session.lighting.scenes.readCompiledScenes();
      expect(status.topology_revision).toBe(glove80Board.topology.revision);
      expect(status.scene_len).toBe(cells.length);
      expect(status.policy).toBe("EffectiveOnly");
      expect(cells).toContainEqual({
        layer: 0,
        led_id: 0,
        effect: { Solid: { color: { r: 0, g: 0, b: 255 } } },
      });
      expect((await session.lighting.capabilities()).features & (1 << 8)).not.toBe(0);
      expect((await session.lighting.scenes.readScenes()).some((cell) => cell.led_id === 0)).toBe(
        false,
      );
    });
  });

  it("round-trips replaceScenes with a revision bump and a LightingChange push", async () => {
    await withSession(glove80Board, async (session) => {
      const events: TopicEvent[] = [];
      session.onTopic((event) => events.push(event));
      const before = await session.lighting.scenes.sceneStatus();
      const next = [sceneCell(0, 0), sceneCell(2, 41)];
      const state = await session.lighting.scenes.replaceScenes(next);
      expect(state.revision).toBeGreaterThan(before.revision);
      const readBack = await session.lighting.scenes.readScenes();
      expect(readBack).toHaveLength(2);
      expect(readBack).toContainEqual(next[0]);
      expect(readBack).toContainEqual(next[1]);
      expect((await session.lighting.scenes.sceneStatus()).scene_len).toBe(2);
      expect(events.filter((event) => "LightingChange" in event).length).toBe(1);
    });
  });

  it("round-trips the layer policy with a revision bump", async () => {
    await withSession(glove80Board, async (session) => {
      const before = await session.lighting.scenes.sceneStatus();
      const state = await session.lighting.scenes.setLayerPolicy("ActiveStack");
      expect(state.revision).toBeGreaterThan(before.revision);
      expect((await session.lighting.scenes.sceneStatus()).policy).toBe("ActiveStack");
    });
  });

  it("rejects unknown layers, unknown LEDs, and over-capacity tables untouched", async () => {
    await withSession(glove80Board, async (session) => {
      const caps = await session.device.capabilities();
      await expect(
        session.lighting.scenes.replaceScenes([sceneCell(caps.num_layers, 0)]),
      ).rejects.toThrow(/layer .* out of range/);
      await expect(session.lighting.scenes.replaceScenes([sceneCell(0, 999)])).rejects.toThrow(
        /unknown LED/,
      );
      const status = await session.lighting.scenes.sceneStatus();
      const tooMany = Array.from({ length: status.capacity + 1 }, () => sceneCell(0, 0));
      await expect(session.lighting.scenes.replaceScenes(tooMany)).rejects.toThrow(/capacity/);
      // Failed writes leave the seeded table intact.
      expect((await session.lighting.scenes.readScenes()).length).toBe(10);
    });
  });

  it("rejects every scene op on the pre-scene Ortho 60", async () => {
    await withSession(ortho60Board, async (session) => {
      expect((await session.lighting.capabilities()).features & (1 << 6)).toBe(0);
      await expect(session.lighting.scenes.sceneStatus()).rejects.toThrow(/does not support/);
      await expect(session.lighting.scenes.readScenes()).rejects.toThrow(/does not support/);
      await expect(session.lighting.scenes.replaceScenes([])).rejects.toThrow(/does not support/);
      await expect(session.lighting.scenes.setLayerPolicy("ActiveStack")).rejects.toThrow(
        /does not support/,
      );
      await expect(session.lighting.scenes.compiledStatus()).rejects.toThrow(/does not support/);
      await expect(session.lighting.scenes.readCompiledScenes()).rejects.toThrow(/does not support/);
    });
  });
});

describe("compiled firmware lighting", () => {
  it("exposes keyboard.toml conditional rules and feature flags", async () => {
    await withSession(glove80Board, async (session) => {
      const magic = (await session.keymap.readAll())[2].actions;
      expect(magic[3 * 14 + 2]).toEqual({ Single: { User: 13 } });
      expect(magic[3 * 14 + 3]).toEqual({ Single: { User: 13 } });
      const status = await session.lighting.scenes.conditionalStatus();
      const cells = await session.lighting.scenes.readConditionalScenes();
      expect(cells.length).toBeGreaterThan(10);
      expect(cells.some((cell) => cell.conditions.battery?.node === 0)).toBe(true);
      expect(cells.some((cell) => cell.conditions.battery?.node === 1)).toBe(true);
      expect(cells.some((cell) => cell.conditions.layer?.layer === 3)).toBe(true);
      expect(status.controls).toEqual({
        output_toggle_user_action: undefined,
        wake_layers: 1 << 2,
      });
      expect((await session.lighting.capabilities()).features & (1 << 9)).not.toBe(0);
      expect(await session.lighting.outputMode()).toMatchObject({
        mode: "PoweredOnly",
        powered_only_scope: "Local",
        cycle_user_action: 13,
        wake_layers: 1 << 2,
      });
      expect((await session.lighting.capabilities()).features & (1 << 10)).not.toBe(0);
    });
  });

  it("durably designates ordinary layers as Magic through the wake-layer policy", async () => {
    await withSession(glove80Board, async (session) => {
      const layers = 2 ** 1 + 2 ** 2;
      await expect(session.lighting.setWakeLayers(layers)).resolves.toMatchObject({
        wake_layers: layers,
      });
      await expect(session.lighting.outputMode()).resolves.toMatchObject({ wake_layers: layers });
      await expect(session.lighting.scenes.conditionalStatus()).resolves.toMatchObject({
        controls: { wake_layers: layers },
      });

      expect((await session.lighting.scenes.readScenes()).length).toBe(10);
    });
  });
});

describe("runtime conditional scenes", () => {
  const rule = (
    led_id: number,
    over: Partial<LightingConditionalSceneCell["conditions"]> = {},
  ): LightingAdvancedConditionalSceneCell => ({
    cell: {
      conditions: {
        layer: undefined,
        battery: undefined,
        output_mode: undefined,
        ...over,
      },
      led_id,
      effect: { Solid: { color: { r: 1, g: 2, b: 3 } } },
    },
    connection: undefined,
    effects: undefined,
    layers: undefined,
    indicators: undefined,
  });

  it("advertises RUNTIME_CONDITIONAL_SCENES and serves the seeded ordered table", async () => {
    await withSession(glove80Board, async (session) => {
      expect((await session.lighting.capabilities()).features & (1 << 12)).not.toBe(0);
      const status = await session.lighting.conditionalScenes.status();
      const cells = await session.lighting.conditionalScenes.read();
      expect(status.capacity).toBe(glove80Board.runtimeConditionalCapacity);
      expect(status.cell_len).toBe(cells.length);
      // The mutable table tracks the lighting state revision.
      expect(status.revision).toBe((await session.lighting.state()).revision);
      expect(cells).toEqual(glove80Board.seedRuntimeConditionalScenes);
      // Two rules deliberately claim the same LED; the later one wins, so
      // duplicates must survive the round trip in order.
      const shared = cells.filter((entry) => entry.cell.led_id === cells[0].cell.led_id);
      expect(shared.length).toBeGreaterThan(1);
    });
  });

  it("round-trips replace with the exact order given, bumping the revision", async () => {
    await withSession(glove80Board, async (session) => {
      const pushes: TopicEvent[] = [];
      session.onTopic((event) => pushes.push(event));
      const before = await session.lighting.state();
      const table = [rule(0), rule(1, { layer: { layer: 2, active: false } }), rule(0)];
      const state = await session.lighting.conditionalScenes.replace(table);
      expect(state.revision).toBeGreaterThan(before.revision);
      expect(await session.lighting.conditionalScenes.read()).toEqual(table);
      // A permutation is a different table, and replacing installs it verbatim.
      const reordered = [table[2], table[0], table[1]];
      await session.lighting.conditionalScenes.replace(reordered);
      expect(await session.lighting.conditionalScenes.read()).toEqual(reordered);
      expect(pushes).toContainEqual({ LightingChange: undefined });
    });
  });

  it("replaces with an empty table without losing support", async () => {
    await withSession(glove80Board, async (session) => {
      await session.lighting.conditionalScenes.replace([]);
      expect(await session.lighting.conditionalScenes.read()).toEqual([]);
      expect((await session.lighting.conditionalScenes.status()).cell_len).toBe(0);
      expect((await session.lighting.capabilities()).features & (1 << 12)).not.toBe(0);
    });
  });

  it("advertises the extended cell and round-trips connection and effects predicates", async () => {
    await withSession(glove80Board, async (session) => {
      // RUNTIME_CONNECTION_CONDITIONS | RUNTIME_EFFECTS_CONDITIONS.
      const features = (await session.lighting.capabilities()).features;
      expect(features & (1 << 14)).not.toBe(0);
      expect(features & (1 << 15)).not.toBe(0);
      const gated = {
        ...rule(0),
        connection: {
          transport: "Ble" as const,
          profile: 2,
          ble_state: "Connected" as const,
          bonded: { slot: 1, bonded: true },
          usb_connected: false,
        },
        effects: { enabled: true },
        layers: undefined,
        indicators: undefined,
      };
      await session.lighting.conditionalScenes.replace([gated]);
      // The predicates must survive the round trip verbatim: reading a table
      // and writing it back is exactly how a host silently strips them.
      expect(await session.lighting.conditionalScenes.read()).toEqual([gated]);
    });
  });

  it("refuses predicates on firmware that cannot store them", async () => {
    // Firmware without the extended cell cannot hold the seeded predicate
    // rules either, so the fixture drops them alongside the capability.
    const legacy = {
      ...glove80Board,
      runtimeConditionalPredicates: false,
      seedRuntimeConditionalScenes: glove80Board.seedRuntimeConditionalScenes?.filter(
        (entry) => entry.connection === undefined && entry.effects === undefined,
      ),
    };
    await withSession(legacy, async (session) => {
      expect((await session.lighting.capabilities()).features & (1 << 15)).toBe(0);
      await expect(
        session.lighting.conditionalScenes.replace([{ ...rule(0), effects: { enabled: true } }]),
      ).rejects.toThrow(/cannot store/);
    });
  });

  it("rejects bad cells and over-capacity tables, leaving the table untouched", async () => {
    await withSession(glove80Board, async (session) => {
      const caps = await session.device.capabilities();
      const seeded = await session.lighting.conditionalScenes.read();
      await expect(session.lighting.conditionalScenes.replace([rule(999)])).rejects.toThrow(
        /unknown LED/,
      );
      await expect(
        session.lighting.conditionalScenes.replace([
          rule(0, { layer: { layer: caps.num_layers, active: true } }),
        ]),
      ).rejects.toThrow(/layer .* out of range/);
      await expect(
        session.lighting.conditionalScenes.replace([
          rule(0, { battery: { node: 9, min_level: undefined, max_level: undefined, charge: "Any" } }),
        ]),
      ).rejects.toThrow(/unknown lighting node/);
      await expect(
        session.lighting.conditionalScenes.replace([
          rule(0, { battery: { node: 0, min_level: undefined, max_level: 101, charge: "Any" } }),
        ]),
      ).rejects.toThrow(/not a percentage/);
      await expect(
        session.lighting.conditionalScenes.replace([
          rule(0, { battery: { node: 0, min_level: 80, max_level: 20, charge: "Any" } }),
        ]),
      ).rejects.toThrow(/inverted/);
      const status = await session.lighting.conditionalScenes.status();
      await expect(
        session.lighting.conditionalScenes.replace(
          Array.from({ length: status.capacity + 1 }, () => rule(0)),
        ),
      ).rejects.toThrow(/capacity/);
      expect(await session.lighting.conditionalScenes.read()).toEqual(seeded);
    });
  });

  it("reports no table at all on the Ortho 60", async () => {
    await withSession(ortho60Board, async (session) => {
      expect((await session.lighting.capabilities()).features & (1 << 12)).toBe(0);
      await expect(session.lighting.conditionalScenes.status()).rejects.toThrow(
        /does not support/,
      );
      await expect(session.lighting.conditionalScenes.read()).rejects.toThrow(/does not support/);
      await expect(session.lighting.conditionalScenes.replace([])).rejects.toThrow(
        /does not support/,
      );
    });
  });
});

describe("lighting extension effects", () => {
  it("advertises EXTENSION_EFFECTS and serves discovery plus both name lists", async () => {
    await withSession(glove80Board, async (session) => {
      expect((await session.lighting.capabilities()).features & (1 << 11)).not.toBe(0);
      const extension = await session.lighting.extension();
      const pack = glove80Board.extensionEffects!;
      expect(extension.effect_count).toBe(pack.effects.length);
      expect(extension.palette_count).toBe(pack.palettes.length);
      expect(extension.state).toEqual(pack.initial);
      expect(extension.revision).toBe((await session.lighting.state()).revision);
      expect(await session.lighting.extensionNames("Effects")).toEqual([
        "Gradient",
        "Flow",
        "Vortex",
        "Sparkle",
        "Ripple",
        "Rain",
        "Reactive",
        "Crosshair",
        "Tracer",
        "Keyfall",
        "Shockwave",
        "Comet",
        "Custom",
      ]);
      const palettes = await session.lighting.extensionNames("Palettes");
      expect(palettes).toHaveLength(16);
      expect(palettes).toContain("Bad Wolf");
      expect(palettes).toContain("Rose Gold");
      expect(palettes).toContain("Viridis");
    });
  });

  it("round-trips setExtensionState with a revision bump and a LightingChange push", async () => {
    await withSession(glove80Board, async (session) => {
      const events: TopicEvent[] = [];
      session.onTopic((event) => events.push(event));
      const before = await session.lighting.extension();
      const next = { effect: 2, palette: 5, value: 200, speed: 64 };
      const state = await session.lighting.setExtensionState(next);
      expect(state.revision).toBeGreaterThan(before.revision);
      const after = await session.lighting.extension();
      expect(after.state).toEqual(next);
      expect(after.revision).toBe(state.revision);
      expect(events.filter((event) => "LightingChange" in event).length).toBe(1);
    });
  });

  it("round-trips an arbitrary overlay from the same effect list", async () => {
    await withSession(glove80Board, async (session) => {
      expect((await session.lighting.capabilities()).features & (1 << 13)).not.toBe(0);
      const before = await session.lighting.extensionLayers();
      expect(before.overlay).toBe(6);

      const state = await session.lighting.setExtensionLayers(2);
      expect(state.revision).toBeGreaterThan(before.revision);
      expect(await session.lighting.extensionLayers()).toEqual({
        revision: state.revision,
        overlay: 2,
      });

      const cleared = await session.lighting.setExtensionLayers(undefined);
      expect(await session.lighting.extensionLayers()).toEqual({
        revision: cleared.revision,
        overlay: undefined,
      });
      await expect(
        session.lighting.setExtensionLayers(glove80Board.extensionEffects!.effects.length),
      ).rejects.toThrow(/out of range/);
    });
  });

  it("rejects out-of-range effect and palette selections untouched", async () => {
    await withSession(glove80Board, async (session) => {
      const pack = glove80Board.extensionEffects!;
      await expect(
        session.lighting.setExtensionState({
          effect: pack.effects.length,
          palette: 0,
          value: 0,
          speed: 0,
        }),
      ).rejects.toThrow(/effect .* out of range/);
      await expect(
        session.lighting.setExtensionState({
          effect: 0,
          palette: pack.palettes.length,
          value: 0,
          speed: 0,
        }),
      ).rejects.toThrow(/palette .* out of range/);
      expect((await session.lighting.extension()).state).toEqual(pack.initial);
    });
  });

  it("retries once when the pinned extension revision goes stale mid-flight", async () => {
    await withSession(glove80Board, async (session) => {
      const random = vi.spyOn(Math, "random").mockReturnValue(0);
      const next = {
        effect: 1,
        palette: 1,
        value: 10,
        speed: 10,
      };
      try {
        // Both first reads land together. The extension handshake registers
        // first and pins the old revision; setState then moves it before the
        // guarded write, forcing the live-compatible retry path.
        const apply = session.lighting.setExtensionState(next);
        await session.lighting.setState({
          output_enabled: true,
          output_brightness: 99,
          background: glove80Board.background,
        });
        await expect(apply).resolves.toMatchObject({ output_brightness: 99 });
      } finally {
        random.mockRestore();
      }
      expect((await session.lighting.extension()).state).toEqual(next);
    });
  });

  it.each([
    ["value", -1],
    ["value", 256],
    ["value", 1.5],
    ["speed", -1],
    ["speed", 256],
    ["speed", 1.5],
  ] as const)("rejects non-u8 extension %s values", async (field, invalid) => {
    await withSession(glove80Board, async (session) => {
      const before = await session.lighting.extension();
      await expect(
        session.lighting.setExtensionState({
          ...before.state,
          [field]: invalid,
        }),
      ).rejects.toThrow(/is not a u8/);
      expect((await session.lighting.extension()).state).toEqual(before.state);
    });
  });

  it("rejects every extension op on the extension-less Ortho 60", async () => {
    await withSession(ortho60Board, async (session) => {
      expect((await session.lighting.capabilities()).features & (1 << 11)).toBe(0);
      await expect(session.lighting.extension()).rejects.toThrow(/does not support/);
      await expect(session.lighting.extensionLayers()).rejects.toThrow(/does not support/);
      await expect(session.lighting.extensionNames("Effects")).rejects.toThrow(/does not support/);
      await expect(session.lighting.extensionNames("Palettes")).rejects.toThrow(/does not support/);
      await expect(
        session.lighting.setExtensionState({ effect: 0, palette: 0, value: 0, speed: 0 }),
      ).rejects.toThrow(/does not support/);
      await expect(session.lighting.setExtensionLayers(0)).rejects.toThrow(/does not support/);
      await expect(session.lighting.extensionParams(0)).rejects.toThrow(/does not support/);
      await expect(session.lighting.setExtensionParam(0, 0, 1)).rejects.toThrow(/does not support/);
    });
  });
});

describe("lighting extension parameters", () => {
  const pack = glove80Board.extensionEffects!;
  /** The first effect the board declares parameters for, and its descriptors. */
  const withParams = Number(Object.keys(pack.params!)[0]);
  const specs = pack.params![withParams];

  it("serves an effect's declared parameters seeded at their defaults", async () => {
    await withSession(glove80Board, async (session) => {
      const params = await session.lighting.extensionParams(withParams);
      expect(params).toEqual(
        specs.map((spec) => ({
          name: spec.name,
          min: spec.min,
          max: spec.max,
          default: spec.default,
          value: spec.default,
        })),
      );
    });
  });

  it("reports an empty list for effects that declare no parameters", async () => {
    await withSession(glove80Board, async (session) => {
      const bare = pack.effects.findIndex((_name, index) => pack.params![index] === undefined);
      expect(bare).toBeGreaterThanOrEqual(0);
      expect(await session.lighting.extensionParams(bare)).toEqual([]);
    });
  });

  it("serves parameters of an effect that is not the active one", async () => {
    await withSession(glove80Board, async (session) => {
      const current = await session.lighting.extension();
      await session.lighting.setExtensionState({ ...current.state, effect: 1 });
      expect((await session.lighting.extension()).state.effect).not.toBe(withParams);
      expect(await session.lighting.extensionParams(withParams)).toHaveLength(specs.length);
    });
  });

  it("round-trips setExtensionParam with a revision bump and a LightingChange push", async () => {
    await withSession(glove80Board, async (session) => {
      const events: TopicEvent[] = [];
      session.onTopic((event) => events.push(event));
      const before = await session.lighting.state();
      const state = await session.lighting.setExtensionParam(withParams, 1, specs[1].max);
      expect(state.revision).toBeGreaterThan(before.revision);
      const params = await session.lighting.extensionParams(withParams);
      expect(params[1].value).toBe(specs[1].max);
      expect(params[1].default).toBe(specs[1].default);
      // Other ordinals and other effects keep their own values.
      expect(params[0].value).toBe(specs[0].default);
      expect(events.filter((event) => "LightingChange" in event).length).toBe(1);
    });
  });

  it("rejects out-of-bounds and non-integer parameter values untouched", async () => {
    await withSession(glove80Board, async (session) => {
      for (const invalid of [specs[0].min - 1, specs[0].max + 1, specs[0].min + 0.5]) {
        await expect(session.lighting.setExtensionParam(withParams, 0, invalid)).rejects.toThrow(
          /outside/,
        );
      }
      await expect(
        session.lighting.setExtensionParam(withParams, specs.length, specs[0].min),
      ).rejects.toThrow(/has no parameter/);
      await expect(
        session.lighting.setExtensionParam(pack.effects.length, 0, 0),
      ).rejects.toThrow(/out of range/);
      expect((await session.lighting.extensionParams(withParams))[0].value).toBe(specs[0].default);
    });
  });

  it("rejects parameter reads on an effect pack that predates the surface", async () => {
    const legacy: BoardSpec = {
      ...glove80Board,
      extensionEffects: { ...pack, params: undefined },
    };
    await withSession(legacy, async (session) => {
      // The pack itself still works; only the parameter surface is missing,
      // which is exactly the feature-detect case the UI must tolerate.
      expect((await session.lighting.capabilities()).features & (1 << 11)).not.toBe(0);
      expect(await session.lighting.extensionNames("Effects")).toEqual(pack.effects);
      await expect(session.lighting.extensionParams(0)).rejects.toThrow(
        /does not support extension effect parameters/,
      );
      await expect(session.lighting.setExtensionParam(0, 0, 1)).rejects.toThrow(/does not support/);
    });
  });
});

describe("lighting state", () => {
  it("applies setState with a revision bump and a LightingChange push", async () => {
    await withSession(glove80Board, async (session) => {
      const events: TopicEvent[] = [];
      session.onTopic((event) => events.push(event));
      const before = await session.lighting.state();
      const next = {
        output_enabled: false,
        output_brightness: 42,
        background: { enabled: false, hue: 10, saturation: 20, value: 30, speed: 5, mode: "Breathe" },
      } as const;
      const applied = await session.lighting.setState(next);
      expect(applied.revision).toBeGreaterThan(before.revision);
      expect(applied.output_enabled).toBe(false);
      expect(applied.output_brightness).toBe(42);
      expect(applied.background).toEqual(next.background);
      expect(await session.lighting.state()).toEqual(applied);
      expect(events.filter((event) => "LightingChange" in event).length).toBe(1);
    });
  });
});

describe("combo slots", () => {
  it("sizes the table from capabilities, seeds J+K → Escape, leaves the rest empty", async () => {
    await withSession(glove80Board, async (session) => {
      const caps = await session.device.capabilities();
      const combos = await session.combos.readAll();
      expect(combos).toHaveLength(caps.max_combos);
      expect(combos[0]).toEqual({
        Actions: {
          actions: [{ Single: { Key: { Hid: "J" } } }, { Single: { Key: { Hid: "K" } } }],
          output: { Single: { Key: { Hid: "Escape" } } },
          layers: 0xffffffff,
        },
      });
      for (const combo of combos.slice(1)) {
        expect(combo).toEqual({ Actions: { actions: [], output: "No", layers: 0xffffffff } });
      }
    });
  });

  it("round-trips a slot write and enforces slot/key bounds", async () => {
    await withSession(ortho60Board, async (session) => {
      const caps = await session.device.capabilities();
      expect(
        (await session.combos.readAll()).every(
          (combo) => "Actions" in combo && combo.Actions.output === "No",
        ),
      ).toBe(true);
      const combo: ComboDefinition = {
        Actions: {
          actions: [{ Single: { Key: { Hid: "D" } } }, { Single: { Key: { Hid: "F" } } }],
          output: { Single: { Key: { Hid: "Tab" } } },
          layers: 1,
        },
      };
      await session.combos.set(1, combo);
      expect((await session.combos.readAll())[1]).toEqual(combo);
      await expect(session.combos.set(caps.max_combos, combo)).rejects.toThrow(/out of range/);
      await expect(session.combos.set(-1, combo)).rejects.toThrow(/out of range/);
      const tooWide = {
        Actions: {
          ...combo.Actions,
          actions: Array.from({ length: caps.max_combo_keys + 1 }, () => "No" as const),
        },
      };
      await expect(session.combos.set(0, tooWide)).rejects.toThrow(/max/);
    });
  });
});

describe("morse slots", () => {
  it("seeds one Glove80 slot and reports the rest with empty action lists", async () => {
    await withSession(glove80Board, async (session) => {
      const caps = await session.device.capabilities();
      const morse = await session.morse.readAll();
      expect(morse).toHaveLength(caps.max_morses);
      expect(morse[0].actions).toEqual([
        [0b10, { Key: { Hid: "Escape" } }],
        [0b11, { LayerOn: 1 }],
      ]);
      expect(morse[0].profile.mode).toBe("Normal");
      for (const slot of morse.slice(1)) expect(slot.actions).toEqual([]);
    });
  });

  it("round-trips a slot write and enforces slot/pattern bounds", async () => {
    await withSession(ortho60Board, async (session) => {
      const caps = await session.device.capabilities();
      for (const slot of await session.morse.readAll()) expect(slot.actions).toEqual([]);
      const morse: Morse = {
        profile: {
          unilateral_tap: true,
          opposite_hand_hold: undefined,
          enable_flow_tap: undefined,
          mode: "PermissiveHold",
          hold_timeout_ms: 180,
          gap_timeout_ms: undefined,
          quick_tap_timeout_ms: undefined,
          retro_tap: true,
          prior_idle_time_ms: 120,
          hold_trigger_on_release: undefined,
        },
        actions: [[0b10, { Key: { Hid: "A" } }]],
      };
      await session.morse.set(2, morse);
      expect((await session.morse.readAll())[2]).toEqual(morse);
      await expect(session.morse.set(caps.max_morses, morse)).rejects.toThrow(/out of range/);
      const tooMany = {
        ...morse,
        actions: Array.from(
          { length: caps.max_patterns_per_key + 1 },
          (_, i): [number, "No"] => [0b10 + i, "No"],
        ),
      };
      await expect(session.morse.set(0, tooMany)).rejects.toThrow(/max/);
    });
  });
});

describe("fork slots", () => {
  it("seeds the shifted-Dot fork on the Glove80, empty triggers elsewhere", async () => {
    await withSession(glove80Board, async (session) => {
      const caps = await session.device.capabilities();
      const forks = await session.forks.readAll();
      expect(forks).toHaveLength(caps.max_forks);
      expect(forks[0].trigger).toEqual({ Single: { Key: { Hid: "Dot" } } });
      expect(forks[0].positive_output).toEqual({ Single: { Key: { Hid: "Semicolon" } } });
      expect(forks[0].match_any.modifiers.left_shift).toBe(true);
      for (const fork of forks.slice(1)) expect(fork.trigger).toBe("No");
    });
  });

  it("round-trips a slot write and enforces slot bounds", async () => {
    await withSession(ortho60Board, async (session) => {
      const caps = await session.device.capabilities();
      const [empty] = await session.forks.readAll();
      expect(empty.trigger).toBe("No");
      const fork = {
        ...empty,
        trigger: { Single: { Key: { Hid: "Comma" } } },
        negative_output: { Single: { Key: { Hid: "Comma" } } },
        positive_output: { Single: { Key: { Hid: "Grave" } } },
      } as const;
      await session.forks.set(3, fork);
      expect((await session.forks.readAll())[3]).toEqual(fork);
      await expect(session.forks.set(caps.max_forks, fork)).rejects.toThrow(/out of range/);
    });
  });
});

describe("macros", () => {
  it("preserves empty slots and replaces a longer table", async () => {
    await withSession(glove80Board, async (session) => {
      expect(await session.macros.read()).toEqual([]);
      await session.macros.write([[{ Char: 65 }], [], ["PauseForRelease"]]);
      expect(await session.macros.read()).toEqual([[{ Char: 65 }], [], ["PauseForRelease"]]);
      await session.macros.write([[{ Delay: 100 }]]);
      expect(await session.macros.read()).toEqual([[{ Delay: 100 }]]);
    });
  });
  it("enforces both slot and encoded storage capacity", async () => {
    await withSession(ortho60Board, async (session) => {
      const caps = await session.device.capabilities();
      await expect(session.macros.write(Array.from({ length: caps.max_macros + 1 }, () => []))).rejects.toThrow(/capacity/);
      await expect(session.macros.write([Array.from({ length: caps.macro_space_size }, () => ({ Char: 65 }))])).rejects.toThrow(/capacity/);
      await session.macros.write([[{ Delay: 65535 }]]);
      expect(await session.macros.read()).toEqual([[{ Delay: 65535 }]]);
    });
  });
});

describe("behavior", () => {
  it("serves defaults and round-trips a set", async () => {
    await withSession(glove80Board, async (session) => {
      expect(await session.behavior.get()).toEqual({
        combo_timeout_ms: 50,
        oneshot_timeout_ms: 1000,
        tap_interval_ms: 200,
        tap_capslock_interval_ms: 350,
        morse_default_profile: emptyMorseProfile(),
        morse_prior_idle_time_ms: 0,
      });
      const next = {
        combo_timeout_ms: 75,
        oneshot_timeout_ms: 1500,
        tap_interval_ms: 190,
        tap_capslock_interval_ms: 400,
        morse_default_profile: { ...emptyMorseProfile(), hold_timeout_ms: 210 },
        morse_prior_idle_time_ms: 120,
      };
      await session.behavior.set(next);
      expect(await session.behavior.get()).toEqual(next);
    });
  });

  it("reads and writes runtime morse profiles and behavior options", async () => {
    await withSession(glove80Board, async (session) => {
      expect(await session.behavior.profiles()).toEqual({ capacity: 8, total: 0, entries: [] });
      const entry = {
        index: 2,
        name: "home-row",
        profile: { ...emptyMorseProfile(), hold_timeout_ms: 172, mode: "PermissiveHold" as const },
      };
      await session.behavior.setProfile(entry);
      expect(await session.behavior.profiles()).toEqual({ capacity: 8, total: 1, entries: [entry] });
      await session.behavior.deleteProfile(2);
      expect((await session.behavior.profiles()).entries).toEqual([]);

      const options = await session.behavior.options();
      const next = { ...options, combo_prior_idle_ms: 85, oneshot_quick_release: true };
      await session.behavior.setOptions(next);
      expect(await session.behavior.options()).toEqual(next);
    });
  });

  it("reads and atomically replaces positional hold triggers", async () => {
    await withSession(glove80Board, async (session) => {
      expect(await session.behavior.holdTriggerPositions()).toEqual({
        capacity: 32,
        positions: [
          { profile: 255, row: 3, col: 8 },
          { profile: 255, row: 3, col: 9 },
        ],
      });
      const positions = [
        { profile: 255, row: 2, col: 8 },
        { profile: 3, row: 2, col: 1 },
      ];
      await session.behavior.setHoldTriggerPositions(positions);
      expect((await session.behavior.holdTriggerPositions()).positions).toEqual(positions);
    });
  });

  it("rejects unsupported, oversized, and out-of-range position tables", async () => {
    await withSession(ortho60Board, async (session) => {
      await expect(session.behavior.holdTriggerPositions()).rejects.toThrow(
        /does not support runtime hold trigger positions/,
      );
    });
    await withSession(glove80Board, async (session) => {
      const oversized = Array.from({ length: 33 }, () => ({ profile: 255, row: 0, col: 0 }));
      await expect(session.behavior.setHoldTriggerPositions(oversized)).rejects.toThrow(/capacity/);
      await expect(
        session.behavior.setHoldTriggerPositions([{ profile: 255, row: 99, col: 0 }]),
      ).rejects.toThrow(/out of range/);
    });
  });
});

describe.each(boards)("%s device status", (_name, spec) => {
  it("sizes the matrix bitmap to rows × ceil(cols/8) bytes", async () => {
    await withSession(spec, async (session) => {
      const caps = await session.device.capabilities();
      const state = await session.device.matrixState();
      expect(state.pressed_bitmap).toHaveLength(caps.num_rows * Math.ceil(caps.num_cols / 8));
    });
  });

  it("reports an LED indicator", async () => {
    await withSession(spec, async (session) => {
      const indicator = await session.device.ledIndicator();
      expect(typeof indicator.caps_lock).toBe("boolean");
      expect(typeof indicator.num_lock).toBe("boolean");
    });
  });

  it("reports resolved modifiers", async () => {
    await withSession(spec, async (session) => {
      const modifiers = await session.device.modifierState();
      expect(modifiers.left_shift).toBe(false);
      expect(modifiers.right_shift).toBe(false);
    });
  });
});

describe("BLE and peripherals", () => {
  it("reads, overrides, and restores the Glove80 split latency policy", async () => {
    await withSession(glove80Board, async (session) => {
      expect(await session.device.splitCentralLatency()).toEqual({
        policy: { powered: 0, battery: 1, override_latency: undefined },
        powered: false,
        effective: 1,
      });
      expect(
        await session.device.setSplitCentralLatency({
          powered: 2,
          battery: 4,
          override_latency: 9,
        }),
      ).toMatchObject({ effective: 9 });
      expect(
        await session.device.setSplitCentralLatency({
          powered: 2,
          battery: 4,
          override_latency: undefined,
        }),
      ).toMatchObject({ effective: 4 });
      await expect(
        session.device.setSplitCentralLatency({
          powered: 0,
          battery: 500,
          override_latency: undefined,
        }),
      ).rejects.toThrow(/0 to 499/);
    });
  });

  it("rejects split latency policy reads on a non-split board", async () => {
    await withSession(ortho60Board, async (session) => {
      await expect(session.device.splitCentralLatency()).rejects.toThrow(
        /does not support split central latency/,
      );
    });
  });

  it("validates profile slots against num_ble_profiles", async () => {
    await withSession(glove80Board, async (session) => {
      const caps = await session.device.capabilities();
      expect(caps.ble_enabled).toBe(true);
      const status = await session.device.connectionStatus();
      expect(status.selected).toBe(0);
      expect(status.ble).toHaveLength(caps.num_ble_profiles);
      expect(status.ble[0]).toEqual({ state: "Connected", bonded: true });
      await session.device.clearBleProfile(caps.num_ble_profiles - 1);
      await session.device.clearAllBleProfiles();
      await expect(session.device.clearBleProfile(caps.num_ble_profiles)).rejects.toThrow(/out of range/);
      await expect(session.device.clearBleProfile(-1)).rejects.toThrow(/out of range/);
    });
  });

  it("rejects every profile slot on the wired-only Ortho 60", async () => {
    await withSession(ortho60Board, async (session) => {
      expect((await session.device.capabilities()).ble_enabled).toBe(false);
      await expect(session.device.clearBleProfile(0)).rejects.toThrow(/out of range/);
      await expect(session.device.clearAllBleProfiles()).rejects.toThrow(/out of range/);
    });
  });

  it("reports the Glove80's right half and rejects unknown peripherals", async () => {
    await withSession(glove80Board, async (session) => {
      const status = await session.device.peripheralStatus(0);
      expect(status.connected).toBe(true);
      expect(status.battery).not.toBe("Unavailable");
      await expect(session.device.peripheralStatus(1)).rejects.toThrow(/out of range/);
    });
  });

  it("has no peripherals on the Ortho 60", async () => {
    await withSession(ortho60Board, async (session) => {
      await expect(session.device.peripheralStatus(0)).rejects.toThrow(/out of range/);
    });
  });
});

describe("keyboard model assembly", () => {
  it("builds an enriched Glove80 model", async () => {
    await withSession(glove80Board, async (session) => {
      const [layout, topology, info] = await Promise.all([
        session.device.layout(),
        session.lighting.topology(),
        session.device.info(),
      ]);
      const model = buildKeyboardModel(layout, topology, { enrichment: enrichmentFor(info) });
      expect(model.name).toBe("Glove80");
      expect(model.keys).toHaveLength(80);
      expect(model.zones.map((zone) => zone.name)).toEqual(["left-half", "right-half", "thumbs"]);
      for (const key of model.keys) {
        expect(key.ledId).toBeDefined();
        expect(key.zoneIds.length).toBeGreaterThan(0);
        expect(key.label).toBeDefined();
        expect(key.address).toBeDefined();
      }
      const q = model.keys.find((key) => key.row === 2 && key.col === 1);
      expect(q?.label).toBe("Q");
      expect(q?.address).toBe("LH-C5R3");
      const thumbZones = model.keys.find((key) => key.row === 0 && key.col === 6)?.zoneIds;
      expect(thumbZones).toContain(2);
      expect(model.keys.find((key) => key.row === 0 && key.col === 6)?.address).toBe("LH-T1");
      const reportedThumb = layout.variants[0].keys.find((key) => key.row === 0 && key.col === 6);
      const renderedThumb = model.keys.find((key) => key.row === 0 && key.col === 6);
      expect(renderedThumb?.shape).toEqual(reportedThumb);
    });
  });

  it("builds the Ortho 60 model from device data alone", async () => {
    await withSession(ortho60Board, async (session) => {
      const [layout, topology, info] = await Promise.all([
        session.device.layout(),
        session.lighting.topology(),
        session.device.info(),
      ]);
      expect(enrichmentFor(info)).toBeUndefined();
      const model = buildKeyboardModel(layout, topology, { enrichment: enrichmentFor(info) });
      expect(model.name).toBe("Ortho 60");
      expect(model.keys).toHaveLength(60);
      expect(model.keys.every((key) => key.address === undefined)).toBe(true);
      expect(model.encoders).toHaveLength(1);
      expect(model.bounds.maxX - model.bounds.minX).toBe(12);
      for (const key of model.keys) expect(key.ledId).toBeDefined();
    });
  });
});

describe("seeded firmware lighting tables", () => {
  // A cell the simulated firmware ships with is not exempt from the bounds a
  // host write is held to: seeding one the keymap cannot address is how the
  // demo board ends up refusing every layer edit.
  it("accepts every compiled and conditional seed through the write path", async () => {
    await withSession(glove80Board, async (session) => {
      const compiled = glove80Board.compiledScenes!;
      const conditional = glove80Board.conditionalScenes!.map(
        (cell): LightingAdvancedConditionalSceneCell => ({
          cell,
          connection: undefined,
          effects: undefined,
          layers: undefined,
          indicators: undefined,
        }),
      );
      expect(compiled.length).toBeGreaterThan(0);
      expect(conditional.length).toBeGreaterThan(0);
      await session.lighting.scenes.replaceScenes(compiled);
      await session.lighting.conditionalScenes.replace(conditional);
      expect(await session.lighting.conditionalScenes.read()).toEqual(conditional);
    });
  });

  it("refuses a compiled conditional seed naming a layer the keymap lacks", async () => {
    const spec: BoardSpec = {
      ...glove80Board,
      conditionalScenes: [
        {
          conditions: {
            layer: { layer: glove80Board.capabilities.num_layers, active: true },
            battery: undefined,
            output_mode: undefined,
          },
          led_id: 0,
          effect: { Solid: { color: { r: 1, g: 2, b: 3 } } },
        },
      ],
    };
    await expect(mockProvider(spec).connect()).rejects.toThrow(/layer 4 out of range/);
  });

  it("boots with only the default layer active, so layer edits are not blocked", async () => {
    await withSession(glove80Board, async (session) => {
      const state = await session.keymap.layerState();
      expect(state.activeLayers).toEqual([state.defaultLayer]);
    });
  });
});

describe("firmware without the optional surfaces", () => {
  // Each of these is a surface the UI must feature-gate. A rejection the UI
  // cannot recognize as "this firmware lacks it" is reported to the user as a
  // failure instead, so what matters is `isUnsupportedError`, not the wording.
  const rejections: Array<[string, (session: RynkSession) => Promise<unknown>]> = [
    ["lighting.outputMode", (session) => session.lighting.outputMode()],
    ["lighting.setWakeLayers", (session) => session.lighting.setWakeLayers(1)],
    ["lighting.extension", (session) => session.lighting.extension()],
    ["lighting.extensionLayers", (session) => session.lighting.extensionLayers()],
    ["lighting.scenes.sceneStatus", (session) => session.lighting.scenes.sceneStatus()],
    ["lighting.conditionalScenes.status", (session) => session.lighting.conditionalScenes.status()],
    ["behavior.holdTriggerPositions", (session) => session.behavior.holdTriggerPositions()],
    ["pointing.get", (session) => session.pointing.get()],
    ["device.splitCentralLatency", (session) => session.device.splitCentralLatency()],
  ];

  it("advertises no lighting features at all", async () => {
    await withSession(stub48Board, async (session) => {
      expect((await session.lighting.capabilities()).features).toBe(0);
    });
  });

  it.each(rejections)("rejects %s as unsupported", async (_name, call) => {
    await withSession(stub48Board, async (session) => {
      const error = await call(session).then(
        () => null,
        (reason: unknown) => reason,
      );
      expect(error).not.toBeNull();
      expect(isUnsupportedError(error)).toBe(true);
    });
  });
});

describe("firmware built without lighting or Bluetooth", () => {
  const lightingCalls: Array<[string, (session: RynkSession) => Promise<unknown>]> = [
    ["lighting.capabilities", (session) => session.lighting.capabilities()],
    ["lighting.state", (session) => session.lighting.state()],
    ["lighting.topology", (session) => session.lighting.topology()],
    ["lighting.clearOverlay", (session) => session.lighting.clearOverlay()],
    ["lighting.scenes.sceneStatus", (session) => session.lighting.scenes.sceneStatus()],
    ["lighting.conditionalScenes.status", (session) => session.lighting.conditionalScenes.status()],
  ];

  it("reports neither, nor encoders, split or a battery", async () => {
    await withSession(plain36Board, async (session) => {
      const caps = await session.device.capabilities();
      expect(caps.lighting_enabled).toBe(false);
      expect(caps.ble_enabled).toBe(false);
      expect(caps.num_ble_profiles).toBe(0);
      expect(caps.num_encoders).toBe(0);
      expect(caps.is_split).toBe(false);
      expect(await session.device.battery()).toBe("Unavailable");
    });
  });

  it("lays out a key for every matrix position, with no lights", () => {
    const { capabilities, layout, topology, defaultLayers } = plain36Board;
    expect(layout.variants[0].keys).toHaveLength(capabilities.num_rows * capabilities.num_cols);
    expect(topology.leds).toEqual([]);
    for (const layer of defaultLayers) expect(layer).toHaveLength(capabilities.num_rows * capabilities.num_cols);
  });

  it.each(lightingCalls)("rejects %s as unsupported", async (_name, call) => {
    await withSession(plain36Board, async (session) => {
      const error = await call(session).then(
        () => null,
        (reason: unknown) => reason,
      );
      expect(isUnsupportedError(error)).toBe(true);
    });
  });
});

describe("providers", () => {
  it("surfaces every demo board as an available mock provider", async () => {
    expect(mockProviders).toHaveLength(4);
    for (const provider of mockProviders) {
      expect(provider.kind).toBe("mock");
      expect(provider.available()).toBe(true);
    }
    const session = await mockProviders[0].connect();
    expect(session.kind).toBe("mock");
    expect(session.label).toBe("Glove80");
    await session.close();
  });

  it("gives each connection independent state", async () => {
    const first = await mockProviders[1].connect();
    const second = await mockProviders[1].connect();
    try {
      await first.keymap.setKey(0, 0, 0, "No");
      const untouched = await second.keymap.readAll();
      expect(untouched[0].actions[0]).toEqual({ Single: { Key: { Hid: "Grave" } } });
      // Advanced-config tables are per-connection too.
      await first.combos.set(0, {
        Actions: {
          actions: [],
          output: { Single: { Key: { Hid: "A" } } },
          layers: 0xffffffff,
        },
      });
      await first.macros.write([[{ Char: 9 }]]);
      expect((await second.combos.readAll())[0]).toEqual({
        Actions: { actions: [], output: "No", layers: 0xffffffff },
      });
      expect(await second.macros.read()).toEqual([]);
    } finally {
      await first.close();
      await second.close();
    }
  });
});

describe("mock BLE connection state", () => {
  it("reports profile switches through both reads and topics without changing the board defaults", async () => {
    const initial = structuredClone(glove80Board.connection);
    await withSession(glove80Board, async (session) => {
      const topics: TopicEvent[] = [];
      session.onTopic((event) => topics.push(event));
      await session.device.switchBleProfile(1);
      const connection = await session.device.connectionStatus();
      expect(connection.selected).toBe(1);
      expect(connection.ble.slice(0, 2)).toEqual([
        { state: "Inactive", bonded: true },
        { state: "Advertising", bonded: false },
      ]);
      expect(topics).toContainEqual({ ConnectionChange: connection });
      connection.selected = 2;
      connection.ble[1].state = "Connected";
      const again = await session.device.connectionStatus();
      expect(again.selected).toBe(1);
      expect(again.ble[1].state).toBe("Advertising");
    });
    expect(glove80Board.connection).toEqual(initial);
  });
});

describe("storage reset", () => {
  it("restores simulated firmware defaults before disconnecting", async () => {
    const session = await mockProvider(glove80Board).connect();
    const readState = async () => ({
      layers: await session.keymap.readAll(),
      layerMetadata: await Promise.all(
        glove80Board.defaultLayers.map((_, layer) => session.keymap.getLayerMetadata(layer)),
      ),
      defaultLayer: await session.keymap.defaultLayer(),
      lighting: await session.lighting.state(),
      outputMode: await session.lighting.outputMode(),
      scenes: await session.lighting.scenes.readScenes(),
      conditionalScenes: await session.lighting.conditionalScenes.read(),
      extension: await session.lighting.extension(),
      extensionLayers: await session.lighting.extensionLayers(),
      extensionParams: await session.lighting.extensionParams(5),
      combos: await session.combos.readAll(),
      macros: await session.macros.read(),
      behavior: await session.behavior.get(),
      behaviorOptions: await session.behavior.options(),
      profiles: await session.behavior.profiles(),
      holdTriggerPositions: await session.behavior.holdTriggerPositions(),
      pointing: await session.pointing.get(),
      connection: await session.device.connectionStatus(),
      splitLatency: await session.device.splitCentralLatency(),
    });
    const defaults = await readState();
    const disconnected = vi.fn();
    let stateAtDisconnect: ReturnType<typeof readState> | undefined;
    session.onDisconnect(() => {
      disconnected();
      stateAtDisconnect = readState();
    });

    await session.keymap.setKey(0, 2, 1, { Single: { Key: { Hid: "X" } } });
    await session.keymap.setLayerMetadata(0, { occupied: true, name: "Changed" });
    await session.keymap.setDefaultLayer(0);
    await session.lighting.setState({
      output_enabled: false,
      output_brightness: 1,
      background: { enabled: true, hue: 2, saturation: 3, value: 4, speed: 5, mode: "Breathe" },
    });
    await session.lighting.setWakeLayers(0);
    await session.lighting.replaceOverlay([
      { led_id: glove80Board.topology.leds[0].id, effect: { Solid: { color: { r: 1, g: 2, b: 3 } } }, ttl_ms: undefined },
    ]);
    await session.lighting.scenes.replaceScenes([]);
    await session.lighting.conditionalScenes.replace([]);
    await session.lighting.setExtensionState({ effect: 4, palette: 1, value: 2, speed: 3 });
    await session.lighting.setExtensionLayers(undefined);
    await session.lighting.setExtensionParam(5, 0, 7);
    await session.combos.set(0, {
      Actions: { actions: [], output: { Single: { Key: { Hid: "Z" } } }, layers: 0xffffffff },
    });
    await session.macros.write([[{ Char: 9 }]]);
    await session.behavior.set({ ...defaults.behavior, combo_timeout_ms: 99 });
    await session.behavior.setOptions({
      ...defaults.behaviorOptions,
      oneshot_quick_release: !defaults.behaviorOptions.oneshot_quick_release,
    });
    await session.behavior.setProfile({
      index: 2,
      name: "changed",
      profile: emptyMorseProfile(),
    });
    await session.behavior.setHoldTriggerPositions([]);
    await session.pointing.set(defaults.pointing);
    await session.device.switchBleProfile(1);
    await session.device.setSplitCentralLatency({
      powered: 2,
      battery: 4,
      override_latency: 9,
    });

    await session.device.resetStorage();

    expect(disconnected).toHaveBeenCalledOnce();
    expect(stateAtDisconnect).toBeDefined();
    expect(await stateAtDisconnect!).toEqual(defaults);
  });
});
