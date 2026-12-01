// The mock backend's engine: a BoardSpec is one simulated device (static
// identity, geometry, topology, defaults); MockSession drives its mutable
// in-memory state behind the RynkSession seam. Every op resolves through a
// small random latency so the UI's loading states are exercised honestly,
// and topic pushes arrive on timers like a real device's.

import { macroTableSize } from "../../model/macros";
import type {
  Action,
  AutoMouseLayerConfig,
  AutoMouseLayerConfigState,
  BatteryStatus,
  BehaviorConfig,
  BehaviorOptions,
  BuildInfo,
  ComboDefinition,
  ConnectionStatus,
  DeviceCapabilities,
  DeviceInfo,
  EncoderAction,
  Fork,
  HidKeyCode,
  KeyAction,
  LayoutInfo,
  LedIndicator,
  LightingBackgroundState,
  LightingCapabilities,
  LightingCompiledSceneStatus,
  LightingConditionalSceneCell,
  LightingConditionalSceneStatus,
  LightingControls,
  LightingExtension,
  LightingExtensionLayers,
  LightingExtensionParam,
  LightingExtensionState,
  LightingLayerPolicy,
  LightingLedId,
  LightingOverlayCell,
  LightingOutputModeState,
  LightingRuntimeConditionalSceneStatus,
  LightingSceneCell,
  LightingSceneStatus,
  LightingState,
  MacroOp,
  Morse,
  MorseHoldTriggerPosition,
  MorseHoldTriggerPositionState,
  MorseProfileEntry,
  PointingCapabilities,
  PointingConfig,
  ProtocolVersion,
  SplitCentralLatencyPolicy,
  SplitCentralLatencyState,
  SplitTransportState,
  StateBits,
  TopicEvent,
  LightingProgramStatus,
} from "../../vendor/rynk-wasm/rynk_wasm";
import type {
  BehaviorOps,
  ComboOps,
  DeviceOps,
  ForkOps,
  KeymapOps,
  LightingOps,
  LayerMetadata,
  MacroOps,
  MorseOps,
  PointingOps,
  RynkSession,
  SessionKind,
  SessionProvider,
  LightingTopology,
  RuntimeLightingRule,
} from "../types";
import {
  COMPILED_CONDITIONAL_SCENES,
  COMPILED_LAYER_SCENES,
  EXTENSION_EFFECTS,
  EXTENSION_LAYERING,
  LAYER_SCENES,
  OUTPUT_MODE,
  RUNTIME_CONDITIONAL_SCENES,
  RUNTIME_CONNECTION_CONDITIONS,
  RUNTIME_EFFECTS_CONDITIONS,
  RUNTIME_LAYER_INDICATOR_CONDITIONS,
  RULES,
} from "../lighting-features";
import { keymapSegments } from "../flash-writes";
import { unsupported } from "../unsupported";
import { crc32, PROGRAM_MAX, validateStudioProgram } from "../../model/lighting/program-format";
import { emptyCombo, emptyFork, emptyMorse, emptyMorseProfile, noModifiers } from "../../model/slots";
import { absentSurface } from "./absent";

export interface BoardSpec {
  title: string;
  description: string;
  info: DeviceInfo;
  capabilities: DeviceCapabilities;
  protocol: ProtocolVersion;
  build: BuildInfo;
  connection: ConnectionStatus;
  layout: LayoutInfo;
  topology: LightingTopology;
  /** Layer-major, row-major defaults; num_layers × (num_rows × num_cols). */
  defaultLayers: KeyAction[][];
  /** Occupied logical layer names. Remaining fixed-capacity slots are vacant. */
  layerNames?: string[];
  /** Initial authoritative layer state. The default layer is always added to
   * the active set. */
  initialDefaultLayer?: number;
  initialActiveLayers?: number[];
  /** Per-layer encoder defaults; [layer][encoderId]. */
  defaultEncoders: EncoderAction[][];
  battery: BatteryStatus;
  brightness: number;
  background: LightingBackgroundState;
  behavior: BehaviorConfig;
  behaviorOptions?: BehaviorOptions;
  /** Runtime tap-hold profile capacity. Defaults to eight slots. */
  morseProfileCount?: number;
  seedMorseProfiles?: MorseProfileEntry[];
  /** Total entries across the default and all profile-specific position lists.
   *  Omit to simulate firmware predating this runtime surface. */
  holdTriggerPositionCapacity?: number;
  seedHoldTriggerPositions?: MorseHoldTriggerPosition[];
  autoMouseLayerCapacity?: number;
  seedAutoMouseLayers?: AutoMouseLayerConfig[];
  ledIndicator: LedIndicator;
  /** Battery each split peripheral reports; wired halves say `"Unavailable"`. */
  peripheralBattery?: BatteryStatus;
  /** Pre-programmed slots, filling the table from slot 0. */
  seedCombos?: ComboDefinition[];
  seedMorse?: Morse[];
  seedForks?: Fork[];
  /** Initial macro operations by slot. */
  seedMacros?: MacroOp[][];
  /** Max stored layer-scene cells; 0/absent simulates pre-scene firmware. */
  sceneCapacity?: number;
  /** Scene cells stored "in flash" when the session opens. */
  seedScenes?: LightingSceneCell[];
  /** Immutable board defaults compiled into the simulated firmware. Omit to
   *  simulate firmware predating compiled-scene readback; [] is supported. */
  compiledScenes?: LightingSceneCell[];
  compiledScenePolicy?: LightingLayerPolicy;
  /** Mutable runtime layer policy when the session opens. */
  initialLayerPolicy?: LightingLayerPolicy;
  /** Immutable conditional rules and controls compiled from keyboard.toml. */
  conditionalScenes?: LightingConditionalSceneCell[];
  lightingControls?: LightingControls;
  /** Max cells in the mutable ordered conditional table; 0/absent simulates
   *  firmware without RUNTIME_CONDITIONAL_SCENES. */
  runtimeConditionalCapacity?: number;
  /** Runtime conditional cells stored "in flash" when the session opens, in
   *  composition order. */
  seedRuntimeConditionalScenes?: RuntimeLightingRule[];
  /** Advertise the extended conditional cell, so rules may carry connection
   *  and effects predicates. Firmware without it stores the base cell only. */
  runtimeConditionalPredicates?: boolean;
  /** Three-state output policy readback. Omit for older simulated firmware. */
  lightingOutputMode?: LightingOutputModeState;
  /** Omit to simulate firmware without runtime pointing configuration. */
  pointingConfig?: PointingConfig;
  /** Host-selectable extension effect pack (static name lists plus the boot
   *  selection). Omit to simulate firmware without EXTENSION_EFFECTS. */
  extensionEffects?: {
    effects: string[];
    palettes: string[];
    initial: LightingExtensionState;
    /** Omit to simulate pre-layering firmware; null enables layering with no
     * overlay, and a number selects that effect initially. */
    overlay?: number | null;
    /** Generic per-effect parameters, keyed by effect index. Effects absent
     *  from the map advertise none. Omit the whole map to simulate firmware
     *  with an effect pack but no parameter surface. */
    params?: Record<number, ExtensionParamSpec[]>;
  };
  /** Effect programs for the extension's Custom effect, as the MoErgo
   *  firmware's `custom-effects` feature serves them. */
  effectPrograms?: boolean;
  /** Runtime split-link policy; defaults to 0/1/automatic on split BLE boards. */
  splitCentralLatency?: SplitCentralLatencyState;
  splitTransport?: SplitTransportState;
}

/** A firmware-declared parameter: a name, its bounds, and its reset value.
 *  The live value lives on the board, seeded from `default`. */
export interface ExtensionParamSpec {
  name: string;
  min: number;
  max: number;
  default: number;
}

export function hid(code: HidKeyCode): KeyAction {
  return { Single: { Key: { Hid: code } } };
}

export function layerOn(layer: number): KeyAction {
  return { Single: { LayerOn: layer } };
}

// Slot values cross the session boundary in both directions, so every read
// and write clones — callers can never alias the mock's internal state.
const cloneStateBits = (bits: StateBits): StateBits => ({
  modifiers: { ...bits.modifiers },
  leds: { ...bits.leds },
  mouse: { ...bits.mouse },
});

const cloneCombo = (combo: ComboDefinition): ComboDefinition => structuredClone(combo);

const cloneMorse = (morse: Morse): Morse => ({
  profile: { ...morse.profile },
  actions: morse.actions.map(([pattern, action]): [number, Action] => [pattern, action]),
});

const cloneFork = (fork: Fork): Fork => ({
  ...fork,
  match_any: cloneStateBits(fork.match_any),
  match_none: cloneStateBits(fork.match_none),
  kept_modifiers: { ...fork.kept_modifiers },
});

function buildSlots<T>(count: number, empty: () => T, clone: (value: T) => T, seeds?: T[]): T[] {
  const slots = Array.from({ length: count }, empty);
  seeds?.forEach((seed, index) => {
    if (index < count) slots[index] = clone(seed);
  });
  return slots;
}

function layerMetadataDefaults(spec: BoardSpec): LayerMetadata[] {
  const names = spec.layerNames ?? spec.defaultLayers.map((_, layer) => `Layer ${layer}`);
  if (names.length > spec.defaultLayers.length) {
    throw new Error(
      `layer names cover ${names.length} layers, capacity ${spec.defaultLayers.length}`,
    );
  }
  return spec.defaultLayers.map((_, layer) =>
    layer < names.length
      ? { occupied: true, name: names[layer] }
      : { occupied: false, name: "" },
  );
}

function behaviorOptionsDefaults(spec: BoardSpec): BehaviorOptions {
  return structuredClone(
    spec.behaviorOptions ?? {
      tri_layer: undefined,
      combo_prior_idle_ms: undefined,
      oneshot_activate_on_keypress: false,
      oneshot_quick_release: false,
      morse_enable_flow_tap: false,
      morse_prior_idle_ms: 120,
      morse_default_profile: emptyMorseProfile(),
    },
  );
}

function splitLatencyDefaults(spec: BoardSpec): SplitCentralLatencyState | null {
  if (spec.splitCentralLatency) return structuredClone(spec.splitCentralLatency);
  if (!spec.capabilities.is_split || !spec.capabilities.ble_enabled) return null;
  const powered = spec.connection.usb === "Configured";
  return {
    policy: { powered: 0, battery: 1, override_latency: undefined },
    powered,
    effective: powered ? 0 : 1,
  };
}

const SCENE_CHUNK_CAPACITY = 16;
// Conditional cells are much wider on the wire than scene cells, so the
// firmware pages them far more coarsely (LIGHTING_CONDITIONAL_SCENE_CHUNK_SIZE).
const CONDITIONAL_CHUNK_CAPACITY = 8;

const sceneKey = (cell: { layer: number; led_id: LightingLedId }): string =>
  `${cell.layer}:${cell.led_id}`;

const cloneScene = (cell: LightingSceneCell): LightingSceneCell => structuredClone(cell);

const BATTERY_PUSH_MS = 30_000;
// While the matrix tester polls, a few random keys toggle every couple of
// seconds; the simulation stops itself once polling goes quiet.
const MATRIX_SIM_MS = 2_000;
const MATRIX_IDLE_MS = 5_000;

/** Resolve `work`'s result after 5–15 ms, rejecting if it throws. */
function latency<T>(work: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(work());
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    }, 5 + Math.random() * 10);
  });
}

interface OverlayEntry {
  cell: LightingOverlayCell;
  /** Clock timestamp at which the cell expires; null = no TTL. */
  expiresAt: number | null;
}

class MockSession implements RynkSession {
  readonly kind: SessionKind;
  readonly label: string;

  private readonly spec: BoardSpec;
  private readonly layers: KeyAction[][];
  private readonly encoders: EncoderAction[][];
  private readonly layerMetadata: LayerMetadata[];
  private readonly knownLeds: Set<LightingLedId>;
  private base = 0;
  private current = 0;
  private activeLayers = new Set<number>([0]);
  private battery: BatteryStatus;
  private revision = 1;
  private outputEnabled = true;
  private outputModeState: LightingOutputModeState | null;
  private brightness: number;
  private background: LightingBackgroundState;
  private overlay = new Map<LightingLedId, OverlayEntry>();
  private extensionState: LightingExtensionState | null = null;
  private extensionOverlay: number | undefined;
  /** Live parameter values keyed `${effect}:${index}`, seeded from defaults. */
  private readonly extensionParamValues = new Map<string, number>();
  /** Durable scene table keyed `${layer}:${led_id}`, insertion-ordered. */
  private readonly sceneTable = new Map<string, LightingSceneCell>();
  /** Mutable conditional table. A list, not a map: rules compose in table
   *  order, later rules win shared slots, and duplicates are legitimate. */
  private runtimeConditional: RuntimeLightingRule[] = [];
  private layerPolicy: LightingLayerPolicy;
  private readonly comboTable: ComboDefinition[];
  private readonly morseTable: Morse[];
  private readonly forkTable: Fork[];
  private macroOps: MacroOp[][];
  private behaviorConfig: BehaviorConfig;
  private behaviorOptions: BehaviorOptions;
  private morseProfiles: MorseProfileEntry[];
  private holdTriggerPositions: MorseHoldTriggerPosition[];
  private autoMouseLayers: AutoMouseLayerConfig[];
  private pointingConfig: PointingConfig | null;
  private readonly indicator: LedIndicator;
  private connection: ConnectionStatus;
  private readonly matrixBitmap: Uint8Array;
  private readonly modifiers = noModifiers();
  private splitLatency: SplitCentralLatencyState | null;
  private autoSwitch = false;
  private matrixTimer: ReturnType<typeof setInterval> | null = null;
  private lastMatrixPoll = 0;
  private topicHandler: ((event: TopicEvent) => void) | null = null;
  private disconnectHandler: (() => void) | null = null;
  private batteryTimer: ReturnType<typeof setInterval>;
  private ttlTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(spec: BoardSpec, kind: SessionKind = "mock") {
    this.kind = kind;
    this.spec = spec;
    this.label = spec.info.product_name;
    // Firmware built without lighting answers every lighting call "unsupported".
    if (!spec.capabilities.lighting_enabled) this.lighting = absentSurface(this.lighting, "lighting");
    this.layers = structuredClone(spec.defaultLayers);
    this.layerMetadata = layerMetadataDefaults(spec);
    this.base = this.checkLayer(spec.initialDefaultLayer ?? 0);
    this.activeLayers = new Set((spec.initialActiveLayers ?? [this.base]).map((layer) => this.checkLayer(layer)));
    this.activeLayers.add(this.base);
    this.current = Math.max(...this.activeLayers);
    this.encoders = spec.defaultEncoders.map((perLayer) => perLayer.map((action) => ({ ...action })));
    this.knownLeds = new Set(spec.topology.leds.map((led) => led.id));
    for (const cell of spec.seedScenes ?? []) {
      this.checkSceneCell(cell);
      this.sceneTable.set(sceneKey(cell), cloneScene(cell));
    }
    for (const cell of spec.compiledScenes ?? []) this.checkSceneCell(cell);
    for (const cell of spec.conditionalScenes ?? []) this.checkConditionalCell(cell);
    this.runtimeConditional = (spec.seedRuntimeConditionalScenes ?? []).map((cell, index) => {
      this.checkExtendedConditionalCell(cell, index);
      return structuredClone(cell);
    });
    this.battery = spec.battery;
    this.outputModeState = spec.lightingOutputMode
      ? structuredClone(spec.lightingOutputMode)
      : null;
    this.brightness = spec.brightness;
    this.background = { ...spec.background };
    this.extensionState = spec.extensionEffects ? { ...spec.extensionEffects.initial } : null;
    this.extensionOverlay = spec.extensionEffects?.overlay ?? undefined;
    for (const [effect, params] of Object.entries(spec.extensionEffects?.params ?? {})) {
      params.forEach((param, index) =>
        this.extensionParamValues.set(`${effect}:${index}`, param.default),
      );
    }
    const caps = spec.capabilities;
    this.comboTable = buildSlots(caps.max_combos, emptyCombo, cloneCombo, spec.seedCombos);
    this.morseTable = buildSlots(caps.max_morses, emptyMorse, cloneMorse, spec.seedMorse);
    this.forkTable = buildSlots(caps.max_forks, emptyFork, cloneFork, spec.seedForks);
    this.macroOps = structuredClone(spec.seedMacros ?? []);
    this.layerPolicy = spec.initialLayerPolicy ?? "EffectiveOnly";
    this.behaviorConfig = { ...spec.behavior };
    this.behaviorOptions = behaviorOptionsDefaults(spec);
    this.morseProfiles = structuredClone(spec.seedMorseProfiles ?? []);
    this.holdTriggerPositions = structuredClone(spec.seedHoldTriggerPositions ?? []);
    this.checkHoldTriggerPositions(this.holdTriggerPositions);
    this.autoMouseLayers = structuredClone(spec.seedAutoMouseLayers ?? []);
    this.pointingConfig = spec.pointingConfig ? structuredClone(spec.pointingConfig) : null;
    this.indicator = { ...spec.ledIndicator };
    this.connection = structuredClone(spec.connection);
    this.matrixBitmap = new Uint8Array(caps.num_rows * Math.ceil(caps.num_cols / 8));
    this.splitLatency = splitLatencyDefaults(spec);
    this.batteryTimer = setInterval(() => this.pushBattery(), BATTERY_PUSH_MS);
  }

  readonly device: DeviceOps = {
    info: () => latency(() => this.spec.info),
    capabilities: () => latency(() => this.spec.capabilities),
    protocolVersion: () => latency(() => this.spec.protocol),
    buildInfo: () => latency(() => this.spec.build),
    layout: () => latency(() => this.spec.layout),
    battery: () => latency(() => this.battery),
    connectionStatus: () => latency(() => this.connectionStatus()),
    // Bootloader entry drops the link, same as the real device would.
    rebootToBootloader: (target = { kind: "central" }) =>
      latency(() => {
        if (target.kind === "central") {
          this.endForReboot();
        } else if (target.slot < 0 || target.slot >= this.spec.capabilities.num_split_peripherals) {
          throw new Error(`peripheral ${target.slot} out of range`);
        }
      }),
    resetStorage: () =>
      latency(() => {
        this.restoreSpecDefaults();
        this.endForReboot();
      }),
    clearBleProfile: (slot) =>
      latency(() => {
        this.checkBleProfile(slot);
      }),
    clearAllBleProfiles: () =>
      latency(() => {
        this.checkBleProfile(0);
      }),
    switchBleProfile: (slot) =>
      latency(() => {
        this.checkBleProfile(slot);
        // Selecting a slot drops any live link and re-advertises on it.
        const { ble, selected } = this.connection;
        if (ble[selected]) ble[selected].state = "Inactive";
        if (ble[slot]) ble[slot].state = "Advertising";
        this.connection.selected = slot;
        this.emit({ ConnectionChange: this.connectionStatus() });
      }),
    peripheralStatus: (slot) =>
      latency(() => {
        const { num_split_peripherals } = this.spec.capabilities;
        if (!Number.isInteger(slot) || slot < 0 || slot >= num_split_peripherals) {
          throw new Error(`peripheral ${slot} out of range`);
        }
        return { connected: true, battery: this.spec.peripheralBattery ?? "Unavailable" };
      }),
    matrixState: () =>
      latency(() => {
        this.lastMatrixPoll = Date.now();
        this.ensureMatrixSim();
        return { pressed_bitmap: [...this.matrixBitmap] };
      }),
    modifierState: () => latency(() => ({ ...this.modifiers })),
    ledIndicator: () => latency(() => ({ ...this.indicator })),
    splitCentralLatency: () => latency(() => this.readSplitLatency()),
    setSplitCentralLatency: (policy) => latency(() => this.writeSplitLatency(policy)),
    maintenanceMode: () => latency(() => ({ enabled: true, default_enabled: true })),
    splitTransport: () =>
      latency(() =>
        structuredClone(
          this.spec.splitTransport ?? {
            auto: false,
            forced: "Auto",
            cable_detected: false,
            wired_active: false,
          },
        ),
      ),
    autoSwitchTransport: () => latency(() => this.autoSwitch),
    setAutoSwitchTransport: (enabled) =>
      latency(() => {
        this.autoSwitch = enabled;
      }),
  };

  /** Keymap flash items stored so far, as RMK stores them: every row segment a
   *  write touches is stored whole, changed or not. */
  storedSegments = 0;

  readonly keymap: KeymapOps = {
    readAll: () =>
      latency(() => this.layers.map((actions, layer) => ({ layer, actions: [...actions] }))),
    replaceAll: (layers) =>
      latency(() => {
        if (layers.length !== this.layers.length) throw new Error("incomplete keymap rewrite");
        for (let layer = 0; layer < layers.length; layer += 1) {
          if (layers[layer].layer !== layer || layers[layer].actions.length !== this.layers[layer].length) {
            throw new Error(`malformed keymap layer ${layer}`);
          }
        }
        for (let layer = 0; layer < layers.length; layer += 1) {
          this.layers[layer] = structuredClone(layers[layer].actions);
          this.storedSegments += keymapSegments(0, layers[layer].actions.length, this.spec.capabilities.num_cols);
        }
      }),
    setKey: (layer, row, col, action) =>
      latency(() => {
        this.layers[this.checkLayer(layer)][this.keyIndex(row, col)] = action;
        this.storedSegments += 1;
      }),
    setRows: (layer, startRow, actions) =>
      latency(() => {
        const cells = this.layers[this.checkLayer(layer)];
        const start = this.keyIndex(startRow, 0);
        if (start + actions.length > cells.length) throw new Error(`row write leaves layer ${layer}`);
        cells.splice(start, actions.length, ...structuredClone(actions));
        this.storedSegments += keymapSegments(start, actions.length, this.spec.capabilities.num_cols);
      }),
    getEncoder: (encoderId, layer) =>
      latency(() => this.encoders[this.checkLayer(layer)][this.checkEncoder(encoderId)]),
    setEncoder: (encoderId, layer, action) =>
      latency(() => {
        this.encoders[this.checkLayer(layer)][this.checkEncoder(encoderId)] = action;
      }),
    currentLayer: () => latency(() => this.current),
    defaultLayer: () => latency(() => this.base),
    layerState: () =>
      latency(() => ({
        defaultLayer: this.base,
        activeLayers: [...this.activeLayers].sort((a, b) => a - b),
        complete: true,
      })),
    setDefaultLayer: (layer) =>
      latency(() => {
        this.base = this.checkLayer(layer);
        this.activeLayers = new Set([this.base]);
        this.current = layer;
        this.emit({ LayerChange: layer });
      }),
    getLayerMetadata: (layer) =>
      latency(() => structuredClone(this.layerMetadata[this.checkLayer(layer)])),
    setLayerMetadata: (layer, metadata) =>
      latency(() => {
        this.checkLayer(layer);
        if (metadata.occupied === (metadata.name.length === 0)) {
          throw new Error("occupied layers must have a name and vacant layers must not");
        }
        this.layerMetadata[layer] = structuredClone(metadata);
      }),
  };

  readonly lighting: LightingOps = {
    capabilities: () => latency(() => this.lightingCapabilities()),
    state: () => latency(() => this.lightingState()),
    outputMode: () =>
      latency(() => {
        if (this.outputModeState === null) {
          throw unsupported("lighting output-mode readback");
        }
        return structuredClone(this.outputModeState);
      }),
    setWakeLayers: (layers) =>
      latency(() => {
        if (this.outputModeState === null) {
          throw unsupported("lighting wake-layer configuration");
        }
        const maxMask = 2 ** this.spec.capabilities.num_layers;
        if (!Number.isSafeInteger(layers) || layers < 0 || layers >= maxMask) {
          throw new Error(`wake-layer mask ${layers} is outside this keyboard's layers`);
        }
        const wakeActive = [...this.activeLayers].some(
          (layer) => Math.floor(layers / 2 ** layer) % 2 === 1,
        );
        this.outputModeState = {
          ...this.outputModeState,
          wake_layers: layers,
          wake_active: wakeActive,
          effective_enabled:
            wakeActive ||
            this.outputModeState.mode === "AlwaysOn" ||
            (this.outputModeState.mode === "PoweredOnly" && this.outputModeState.powered),
        };
        this.touchLighting();
        return structuredClone(this.outputModeState);
      }),
    topology: () => latency(() => this.spec.topology),
    replaceOverlay: (cells) =>
      latency(() => {
        const now = Date.now();
        const next = new Map<LightingLedId, OverlayEntry>();
        for (const cell of cells) {
          if (!this.knownLeds.has(cell.led_id)) throw new Error(`unknown LED ${cell.led_id}`);
          if (cell.ttl_ms !== undefined && cell.ttl_ms <= 0) throw new Error("invalid TTL");
          next.set(cell.led_id, {
            cell,
            expiresAt: cell.ttl_ms === undefined ? null : now + cell.ttl_ms,
          });
        }
        this.overlay = next;
        return this.touchLighting();
      }),
    clearOverlay: () =>
      latency(() => {
        this.overlay.clear();
        return this.touchLighting();
      }),
    readOverlay: () =>
      latency(() => {
        this.pruneExpired();
        const now = Date.now();
        return [...this.overlay.values()].map(({ cell, expiresAt }) => ({
          ...cell,
          ttl_ms: expiresAt === null ? undefined : Math.max(1, expiresAt - now),
        }));
      }),
    setState: (state) =>
      latency(() => {
        this.outputEnabled = state.output_enabled;
        this.brightness = state.output_brightness;
        this.background = { ...state.background };
        return this.touchLighting();
      }),
    extension: () => latency(() => this.readExtension()),
    extensionLayers: () => latency(() => this.readExtensionLayers()),
    extensionNames: (kind) =>
      latency(() => {
        const pack = this.requireExtensionEffects();
        return [...(kind === "Effects" ? pack.effects : pack.palettes)];
      }),
    setExtensionState: (state) => this.setExtensionSelection(state),
    setExtensionLayers: (overlay) => this.setExtensionLayerSelection(overlay),
    extensionParams: (effect) => latency(() => this.readExtensionParams(effect)),
    setExtensionParam: (effect, index, value) => this.setExtensionParamValue(effect, index, value),
    programStatus: () => latency(() => this.programStatus()),
    writeProgram: (bytes) =>
      latency(() => {
        this.programStatus();
        const checked = bytes.length === 0 ? null : validateStudioProgram(bytes);
        if (checked && "error" in checked) throw new Error(`the keyboard refused the program: ${checked.error}`);
        this.program = bytes.slice();
        return this.programStatus();
      }),
    scenes: {
      sceneStatus: () => latency(() => this.sceneStatus()),
      readScenes: () =>
        latency(() => {
          this.requireScenes();
          return [...this.sceneTable.values()].map(cloneScene);
        }),
      replaceScenes: (cells) =>
        latency(() => {
          this.requireScenes();
          const capacity = this.spec.sceneCapacity!;
          if (cells.length > capacity) {
            throw new Error(`scene table full: ${cells.length} cells, capacity ${capacity}`);
          }
          // Validate the whole batch before mutating, like the transactional
          // commit on real firmware: a bad cell leaves the table untouched.
          const next = new Map<string, LightingSceneCell>();
          for (const cell of cells) {
            this.checkSceneCell(cell);
            next.set(sceneKey(cell), cloneScene(cell));
          }
          this.sceneTable.clear();
          for (const [key, cell] of next) this.sceneTable.set(key, cell);
          return this.touchLighting();
        }),
      setLayerPolicy: (policy) =>
        latency(() => {
          this.requireScenes();
          this.layerPolicy = policy;
          return this.touchLighting();
        }),
      compiledStatus: () => latency(() => this.compiledSceneStatus()),
      readCompiledScenes: () =>
        latency(() => {
          this.requireCompiledScenes();
          return this.spec.compiledScenes!.map(cloneScene);
        }),
      conditionalStatus: () => latency(() => this.conditionalSceneStatus()),
      readConditionalScenes: () =>
        latency(() => {
          this.requireConditionalScenes();
          return structuredClone(this.spec.conditionalScenes ?? []);
        }),
    },
    conditionalScenes: {
      status: () => latency(() => this.runtimeConditionalStatus()),
      read: () =>
        latency(() => {
          this.requireRuntimeConditional();
          return structuredClone(this.runtimeConditional);
        }),
      replace: (cells) =>
        latency(() => {
          this.requireRuntimeConditional();
          const capacity = this.spec.runtimeConditionalCapacity!;
          if (cells.length > capacity) {
            throw new Error(
              `ConditionalSceneFull: ${cells.length} cells, capacity ${capacity}`,
            );
          }
          // Validate the whole batch before mutating, like the transactional
          // commit on real firmware: a bad cell leaves the table untouched.
          const next = cells.map((cell, index) => {
            this.checkExtendedConditionalCell(cell, index);
            return structuredClone(cell);
          });
          // Order is the meaning — the batch is stored exactly as given.
          this.runtimeConditional = next;
          return this.touchLighting();
        }),
    },
  };

  readonly combos: ComboOps = {
    readAll: () => latency(() => this.comboTable.map(cloneCombo)),
    set: (index, combo) =>
      latency(() => {
        const slot = this.checkSlot(index, this.comboTable.length, "combo");
        const count = "Actions" in combo
          ? combo.Actions.actions.length
          : combo.Positions.positions.length;
        if (count > this.spec.capabilities.max_combo_keys) {
          throw new Error(`combo has ${count} keys, max ${this.spec.capabilities.max_combo_keys}`);
        }
        this.comboTable[slot] = cloneCombo(combo);
      }),
  };

  readonly morse: MorseOps = {
    readAll: () => latency(() => this.morseTable.map(cloneMorse)),
    set: (index, morse) =>
      latency(() => {
        const slot = this.checkSlot(index, this.morseTable.length, "morse");
        if (morse.actions.length > this.spec.capabilities.max_patterns_per_key) {
          throw new Error(`morse has ${morse.actions.length} patterns, max ${this.spec.capabilities.max_patterns_per_key}`);
        }
        this.morseTable[slot] = cloneMorse(morse);
      }),
  };

  readonly forks: ForkOps = {
    readAll: () => latency(() => this.forkTable.map(cloneFork)),
    set: (index, fork) =>
      latency(() => {
        this.forkTable[this.checkSlot(index, this.forkTable.length, "fork")] = cloneFork(fork);
      }),
  };

  readonly macros: MacroOps = {
    read: () => latency(() => structuredClone(this.macroOps)),
    write: (data) => latency(() => {
      const caps = this.spec.capabilities;
      if (!caps.macros_writable) throw new Error("device macros are read-only");
      if (data.length > caps.max_macros || macroTableSize(data, caps.max_macros) > caps.macro_space_size) {
        throw new Error("macro capacity exceeded");
      }
      this.macroOps = structuredClone(data);
    }),
  };

  readonly behavior: BehaviorOps = {
    get: () => latency(() => ({ ...this.behaviorConfig })),
    set: (config) =>
      latency(() => {
        this.behaviorConfig = { ...config };
      }),
    options: () => latency(() => structuredClone(this.behaviorOptions)),
    setOptions: (options) =>
      latency(() => {
        this.behaviorOptions = structuredClone(options);
      }),
    profiles: () =>
      latency(() => ({
        capacity: this.spec.morseProfileCount ?? 8,
        total: this.morseProfiles.length,
        entries: structuredClone(this.morseProfiles),
      })),
    setProfile: (entry) =>
      latency(() => {
        this.checkSlot(entry.index, this.spec.morseProfileCount ?? 8, "morse profile");
        if (this.morseProfiles.some((item) => item.index !== entry.index && item.name === entry.name)) {
          throw new Error("duplicate morse profile name");
        }
        this.morseProfiles = this.morseProfiles
          .filter((item) => item.index !== entry.index)
          .concat(structuredClone(entry))
          .sort((a, b) => a.index - b.index);
      }),
    deleteProfile: (index) =>
      latency(() => {
        this.checkSlot(index, this.spec.morseProfileCount ?? 8, "morse profile");
        this.morseProfiles = this.morseProfiles.filter((entry) => entry.index !== index);
        this.holdTriggerPositions = this.holdTriggerPositions.filter(
          (position) => position.profile !== index,
        );
      }),
    holdTriggerPositions: () =>
      latency(
        (): MorseHoldTriggerPositionState => {
          if (this.spec.holdTriggerPositionCapacity === undefined) {
            throw unsupported("runtime hold trigger positions");
          }
          return {
            capacity: this.spec.holdTriggerPositionCapacity,
            positions: structuredClone(this.holdTriggerPositions),
          };
        },
      ),
    setHoldTriggerPositions: (positions) =>
      latency(() => {
        if (this.spec.holdTriggerPositionCapacity === undefined) {
          throw unsupported("runtime hold trigger positions");
        }
        this.checkHoldTriggerPositions(positions);
        this.holdTriggerPositions = structuredClone(positions);
      }),
    autoMouseLayers: () =>
      latency(
        (): AutoMouseLayerConfigState => ({
          capacity: this.spec.autoMouseLayerCapacity ?? 0,
          configs: structuredClone(this.autoMouseLayers),
        }),
      ),
    setAutoMouseLayers: (configs) =>
      latency(() => {
        const capacity = this.spec.autoMouseLayerCapacity ?? 0;
        if (configs.length > capacity) {
          throw new Error(`auto mouse has ${configs.length} layers, capacity ${capacity}`);
        }
        this.autoMouseLayers = structuredClone(configs);
      }),
  };

  readonly pointing: PointingOps = {
    capabilities: () =>
      latency(
        (): PointingCapabilities => ({ mode_flags: this.pointingConfig === null ? 0 : 1 }),
      ),
    get: () =>
      latency(() => {
        if (this.pointingConfig === null) {
          throw unsupported("runtime pointing configuration");
        }
        return structuredClone(this.pointingConfig);
      }),
    set: (config) =>
      latency(() => {
        if (this.pointingConfig === null) {
          throw unsupported("runtime pointing configuration");
        }
        if (config.revision !== this.pointingConfig.revision) {
          throw new Error("pointing configuration revision changed");
        }
        this.pointingConfig = { ...structuredClone(config), revision: config.revision + 1 };
        return structuredClone(this.pointingConfig);
      }),
  };

  onTopic(handler: (event: TopicEvent) => void): void {
    this.topicHandler = handler;
  }

  onDisconnect(handler: () => void): void {
    this.disconnectHandler = handler;
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.batteryTimer);
    if (this.ttlTimer !== null) clearTimeout(this.ttlTimer);
    this.ttlTimer = null;
    if (this.matrixTimer !== null) clearInterval(this.matrixTimer);
    this.matrixTimer = null;
  }

  private endForReboot(): void {
    const handler = this.disconnectHandler;
    void this.close();
    handler?.();
  }

  private restoreSpecDefaults(): void {
    this.layers.splice(0, this.layers.length, ...structuredClone(this.spec.defaultLayers));
    this.encoders.splice(0, this.encoders.length, ...structuredClone(this.spec.defaultEncoders));
    this.layerMetadata.splice(
      0,
      this.layerMetadata.length,
      ...layerMetadataDefaults(this.spec),
    );
    this.base = this.checkLayer(this.spec.initialDefaultLayer ?? 0);
    this.activeLayers = new Set(
      (this.spec.initialActiveLayers ?? [this.base]).map((layer) => this.checkLayer(layer)),
    );
    this.activeLayers.add(this.base);
    this.current = Math.max(...this.activeLayers);

    this.revision = 1;
    this.outputEnabled = true;
    this.outputModeState = this.spec.lightingOutputMode
      ? structuredClone(this.spec.lightingOutputMode)
      : null;
    this.brightness = this.spec.brightness;
    this.background = { ...this.spec.background };
    this.overlay.clear();
    this.extensionState = this.spec.extensionEffects
      ? { ...this.spec.extensionEffects.initial }
      : null;
    this.extensionOverlay = this.spec.extensionEffects?.overlay ?? undefined;
    this.extensionParamValues.clear();
    for (const [effect, params] of Object.entries(this.spec.extensionEffects?.params ?? {})) {
      params.forEach((param, index) =>
        this.extensionParamValues.set(`${effect}:${index}`, param.default),
      );
    }
    this.sceneTable.clear();
    for (const cell of this.spec.seedScenes ?? []) {
      this.sceneTable.set(sceneKey(cell), cloneScene(cell));
    }
    this.runtimeConditional = structuredClone(this.spec.seedRuntimeConditionalScenes ?? []);
    this.layerPolicy = this.spec.initialLayerPolicy ?? "EffectiveOnly";

    const combos = buildSlots(this.spec.capabilities.max_combos, emptyCombo, cloneCombo, this.spec.seedCombos);
    this.comboTable.splice(0, this.comboTable.length, ...combos);
    const morses = buildSlots(this.spec.capabilities.max_morses, emptyMorse, cloneMorse, this.spec.seedMorse);
    this.morseTable.splice(0, this.morseTable.length, ...morses);
    const forks = buildSlots(this.spec.capabilities.max_forks, emptyFork, cloneFork, this.spec.seedForks);
    this.forkTable.splice(0, this.forkTable.length, ...forks);
    this.macroOps = structuredClone(this.spec.seedMacros ?? []);
    this.behaviorConfig = { ...this.spec.behavior };
    this.behaviorOptions = behaviorOptionsDefaults(this.spec);
    this.morseProfiles = structuredClone(this.spec.seedMorseProfiles ?? []);
    this.holdTriggerPositions = structuredClone(this.spec.seedHoldTriggerPositions ?? []);
    this.autoMouseLayers = structuredClone(this.spec.seedAutoMouseLayers ?? []);
    this.pointingConfig = this.spec.pointingConfig
      ? structuredClone(this.spec.pointingConfig)
      : null;
    this.connection = structuredClone(this.spec.connection);
    this.splitLatency = splitLatencyDefaults(this.spec);
    this.matrixBitmap.fill(0);
  }

  private connectionStatus(): ConnectionStatus {
    return structuredClone(this.connection);
  }

  private emit(event: TopicEvent): void {
    if (!this.closed) this.topicHandler?.(event);
  }

  private checkLayer(layer: number): number {
    if (!Number.isInteger(layer) || layer < 0 || layer >= this.layers.length) {
      throw new Error(`layer ${layer} out of range`);
    }
    return layer;
  }

  private checkHoldTriggerPositions(positions: MorseHoldTriggerPosition[]): void {
    const capacity = this.spec.holdTriggerPositionCapacity ?? 0;
    if (positions.length > capacity) {
      throw new Error(`hold trigger positions has ${positions.length} entries, capacity ${capacity}`);
    }
    for (const position of positions) {
      if (position.profile !== 255) {
        this.checkSlot(position.profile, this.spec.morseProfileCount ?? 8, "morse profile");
      }
      if (
        !Number.isInteger(position.row) ||
        !Number.isInteger(position.col) ||
        position.row < 0 ||
        position.row >= this.spec.capabilities.num_rows ||
        position.col < 0 ||
        position.col >= this.spec.capabilities.num_cols
      ) {
        throw new Error(`hold trigger position ${position.row},${position.col} out of range`);
      }
    }
  }

  private checkEncoder(encoderId: number): number {
    if (!Number.isInteger(encoderId) || encoderId < 0 || encoderId >= this.spec.capabilities.num_encoders) {
      throw new Error(`encoder ${encoderId} out of range`);
    }
    return encoderId;
  }

  private checkSlot(index: number, count: number, what: string): number {
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new Error(`${what} slot ${index} out of range`);
    }
    return index;
  }

  private keyIndex(row: number, col: number): number {
    const { num_rows, num_cols } = this.spec.capabilities;
    if (row < 0 || row >= num_rows || col < 0 || col >= num_cols) {
      throw new Error(`key (${row},${col}) out of range`);
    }
    return row * num_cols + col;
  }

  private lightingState(): LightingState {
    return {
      revision: this.revision,
      output_enabled: this.outputEnabled,
      output_brightness: this.brightness,
      background: { ...this.background },
      overlay_len: this.overlay.size,
    };
  }

  private lightingCapabilities(): LightingCapabilities {
    const topology = this.spec.topology;
    const outputs = new Set(topology.routes.map((route) => `${route.node}/${route.output}`));
    return {
      topology_revision: topology.revision,
      logical_key_count: topology.keys.length,
      physical_key_count: topology.physicalKeys.length,
      led_count: topology.leds.length,
      zone_count: topology.zones.length,
      zone_membership_count: topology.zoneMemberships.length,
      output_count: outputs.size,
      route_count: topology.routes.length,
      overlay_capacity: topology.leds.length,
      page_capacity: 32,
      overlay_chunk_capacity: 16,
      features:
        ((this.spec.sceneCapacity ?? 0) > 0 ? LAYER_SCENES : 0) |
        (this.spec.compiledScenes !== undefined ? COMPILED_LAYER_SCENES : 0) |
        (this.spec.conditionalScenes !== undefined || this.spec.lightingControls !== undefined
          ? COMPILED_CONDITIONAL_SCENES
          : 0) |
        (this.spec.lightingOutputMode !== undefined ? OUTPUT_MODE : 0) |
        (this.spec.extensionEffects !== undefined ? EXTENSION_EFFECTS : 0) |
        (this.spec.extensionEffects?.overlay !== undefined ? EXTENSION_LAYERING : 0) |
        ((this.spec.runtimeConditionalCapacity ?? 0) > 0 ? RUNTIME_CONDITIONAL_SCENES : 0) |
        ((this.spec.runtimeConditionalCapacity ?? 0) > 0 && this.spec.runtimeConditionalPredicates
          ? RUNTIME_CONNECTION_CONDITIONS |
            RUNTIME_EFFECTS_CONDITIONS |
            RUNTIME_LAYER_INDICATOR_CONDITIONS |
            RULES
          : 0),
      effects: 0b111, // solid | blink | breathe
    };
  }

  private requireExtensionEffects(): NonNullable<BoardSpec["extensionEffects"]> {
    const pack = this.spec.extensionEffects;
    if (pack === undefined) {
      throw unsupported("extension effects");
    }
    return pack;
  }

  private program = new Uint8Array();

  private programStatus(): LightingProgramStatus {
    if (!this.spec.effectPrograms) throw unsupported("effect programs");
    return { capacity: PROGRAM_MAX, len: this.program.length, crc: this.program.length ? crc32(this.program) : 0 };
  }

  private readExtension(): LightingExtension {
    const pack = this.requireExtensionEffects();
    return {
      revision: this.revision,
      effect_count: pack.effects.length,
      palette_count: pack.palettes.length,
      state: { ...this.extensionState! },
    };
  }

  private readExtensionLayers(): LightingExtensionLayers {
    const pack = this.requireExtensionEffects();
    if (pack.overlay === undefined) {
      throw unsupported("extension effect layering");
    }
    return { revision: this.revision, overlay: this.extensionOverlay };
  }

  /** The declared parameters of one effect, or [] when it declares none.
   *  Rejects when this simulated firmware has no parameter surface at all. */
  private effectParamSpecs(effect: number): ExtensionParamSpec[] {
    const pack = this.requireExtensionEffects();
    if (pack.params === undefined) {
      throw unsupported("extension effect parameters");
    }
    if (!Number.isInteger(effect) || effect < 0 || effect >= pack.effects.length) {
      throw new Error(`extension effect ${effect} out of range`);
    }
    return pack.params[effect] ?? [];
  }

  private readExtensionParams(effect: number): LightingExtensionParam[] {
    return this.effectParamSpecs(effect).map((spec, index) => ({
      name: spec.name,
      min: spec.min,
      max: spec.max,
      default: spec.default,
      value: this.extensionParamValues.get(`${effect}:${index}`) ?? spec.default,
    }));
  }

  /** Match the live backend: discover the current revision, perform a guarded
   *  write, and retry that handshake once if another lighting mutation wins the
   *  race. `prepare` validates the request and returns the mutation to commit,
   *  so an invalid request is rejected on its own terms rather than as a
   *  conflict. */
  private async guardedLightingWrite(
    what: string,
    prepare: () => () => void,
  ): Promise<LightingState> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = await latency(() => this.revision);
      try {
        return await latency(() => {
          const commit = prepare();
          if (this.revision !== current) {
            throw new Error(
              `StateRevisionConflict: lighting revision moved ` +
                `(expected ${current}, now ${this.revision})`,
            );
          }
          commit();
          return this.touchLighting();
        });
      } catch (error) {
        if (attempt !== 0 || !String(error).includes("RevisionConflict")) throw error;
      }
    }
    throw new Error(`${what} revision retry exhausted`);
  }

  private setExtensionParamValue(
    effect: number,
    index: number,
    value: number,
  ): Promise<LightingState> {
    return this.guardedLightingWrite("extension parameter", () => {
      const spec = this.effectParamSpecs(effect)[index];
      if (spec === undefined) {
        throw new Error(`extension effect ${effect} has no parameter ${index}`);
      }
      if (!Number.isInteger(value) || value < spec.min || value > spec.max) {
        throw new Error(
          `extension parameter ${spec.name} ${value} is outside ${spec.min}..=${spec.max}`,
        );
      }
      return () => this.extensionParamValues.set(`${effect}:${index}`, value);
    });
  }

  private setExtensionSelection(state: LightingExtensionState): Promise<LightingState> {
    return this.guardedLightingWrite("extension", () => {
      this.checkExtensionState(this.requireExtensionEffects(), state);
      return () => {
        this.extensionState = { ...state };
      };
    });
  }

  private setExtensionLayerSelection(overlay: number | undefined): Promise<LightingState> {
    return this.guardedLightingWrite("extension layering", () => {
      this.readExtensionLayers(); // rejects when this firmware cannot layer
      const pack = this.requireExtensionEffects();
      if (
        overlay !== undefined &&
        (!Number.isInteger(overlay) || overlay < 0 || overlay >= pack.effects.length)
      ) {
        throw new Error(`extension overlay effect ${overlay} out of range`);
      }
      return () => {
        this.extensionOverlay = overlay;
      };
    });
  }

  private checkExtensionState(
    pack: NonNullable<BoardSpec["extensionEffects"]>,
    state: LightingExtensionState,
  ): void {
    if (!Number.isInteger(state.effect) || state.effect < 0 || state.effect >= pack.effects.length) {
      throw new Error(`extension effect ${state.effect} out of range`);
    }
    if (
      !Number.isInteger(state.palette) ||
      state.palette < 0 ||
      state.palette >= pack.palettes.length
    ) {
      throw new Error(`extension palette ${state.palette} out of range`);
    }
    for (const [name, value] of [
      ["value", state.value],
      ["speed", state.speed],
    ] as const) {
      if (!Number.isInteger(value) || value < 0 || value > 255) {
        throw new Error(`extension ${name} ${value} is not a u8`);
      }
    }
  }

  private requireScenes(): void {
    if ((this.spec.sceneCapacity ?? 0) === 0) {
      throw unsupported("on-device layer scenes");
    }
  }

  private sceneStatus(): LightingSceneStatus {
    this.requireScenes();
    return {
      revision: this.revision,
      capacity: this.spec.sceneCapacity!,
      scene_len: this.sceneTable.size,
      policy: this.layerPolicy,
      chunk_capacity: SCENE_CHUNK_CAPACITY,
    };
  }

  private requireCompiledScenes(): void {
    if (this.spec.compiledScenes === undefined) {
      throw unsupported("compiled layer-scene readback");
    }
  }

  private compiledSceneStatus(): LightingCompiledSceneStatus {
    this.requireCompiledScenes();
    return {
      topology_revision: this.spec.topology.revision,
      scene_len: this.spec.compiledScenes!.length,
      policy: this.spec.compiledScenePolicy ?? "EffectiveOnly",
      chunk_capacity: SCENE_CHUNK_CAPACITY,
    };
  }

  private requireConditionalScenes(): void {
    if (this.spec.conditionalScenes === undefined && this.spec.lightingControls === undefined) {
      throw unsupported("conditional-scene readback");
    }
  }

  private conditionalSceneStatus(): LightingConditionalSceneStatus {
    this.requireConditionalScenes();
    const controls = structuredClone(
      this.spec.lightingControls ?? {
        output_toggle_user_action: undefined,
        wake_layers: 0,
      },
    );
    if (this.outputModeState !== null) controls.wake_layers = this.outputModeState.wake_layers;
    return {
      topology_revision: this.spec.topology.revision,
      cell_len: this.spec.conditionalScenes?.length ?? 0,
      chunk_capacity: SCENE_CHUNK_CAPACITY,
      controls,
    };
  }

  private requireRuntimeConditional(): void {
    if ((this.spec.runtimeConditionalCapacity ?? 0) === 0) {
      throw unsupported("runtime conditional scenes");
    }
  }

  private runtimeConditionalStatus(): LightingRuntimeConditionalSceneStatus {
    this.requireRuntimeConditional();
    return {
      // Unlike the compiled table, this one participates in the lighting
      // state revision — it is mutable.
      revision: this.revision,
      capacity: this.spec.runtimeConditionalCapacity!,
      cell_len: this.runtimeConditional.length,
      chunk_capacity: CONDITIONAL_CHUNK_CAPACITY,
    };
  }

  /** The extended cell's own bounds, on top of the base cell's. Firmware that
   *  does not advertise the extended encoding cannot store these predicates,
   *  and silently dropping them would leave the rule matching unconditionally,
   *  so this rejects instead — with the live backend's wording, since this is a
   *  document the user can fix rather than a missing command. */
  private checkExtendedConditionalCell(
    cell: RuntimeLightingRule,
    index: number,
  ): void {
    this.checkConditionalCell(cell.cell);
    const gated =
      cell.connection !== undefined ||
      cell.effects !== undefined ||
      cell.layers !== undefined ||
      cell.indicators !== undefined ||
      cell.maintenance !== undefined ||
      cell.split_transport !== undefined ||
      (cell.unknown_predicates?.length ?? 0) > 0;
    if (gated && !this.spec.runtimeConditionalPredicates) {
      throw new Error(
        `rule ${index + 1} names a tagged condition, ` +
          `which this firmware cannot store; update the firmware or remove the condition`,
      );
    }
    if (cell.layers !== undefined && layersOverlap(cell.layers.active, cell.layers.inactive)) {
      throw new Error(`rule ${index + 1} wants a layer both active and inactive`);
    }
    const { connection } = cell;
    if (connection === undefined) return;
    for (const [label, slot] of [
      ["profile", connection.profile],
      ["bonded slot", connection.bonded?.slot],
    ] as const) {
      if (slot !== undefined && (!Number.isInteger(slot) || slot < 0)) {
        throw new Error(`${label} ${slot} is not a slot number`);
      }
    }
  }

  private checkBleProfile(slot: number): void {
    const { num_ble_profiles } = this.spec.capabilities;
    if (!Number.isInteger(slot) || slot < 0 || slot >= num_ble_profiles) {
      throw new Error(`BLE profile ${slot} out of range`);
    }
  }

  /** The firmware's per-cell bounds (handlers/lighting.rs): a real LED, a layer
   *  inside the keymap, a battery node that some output actually reports for,
   *  and sane percentage bounds. */
  private checkConditionalCell(cell: LightingConditionalSceneCell): void {
    if (!this.knownLeds.has(cell.led_id)) throw new Error(`unknown LED ${cell.led_id}`);
    const { layer, battery } = cell.conditions;
    if (layer !== undefined) {
      const { num_layers } = this.spec.capabilities;
      if (!Number.isInteger(layer.layer) || layer.layer < 0 || layer.layer >= num_layers) {
        throw new Error(`layer ${layer.layer} out of range`);
      }
    }
    if (battery !== undefined) {
      const nodes = new Set(this.spec.topology.routes.map((route) => route.node));
      if (!nodes.has(battery.node)) throw new Error(`unknown lighting node ${battery.node}`);
      for (const level of [battery.min_level, battery.max_level]) {
        if (level !== undefined && (!Number.isInteger(level) || level < 0 || level > 100)) {
          throw new Error(`battery level ${level} is not a percentage`);
        }
      }
      if (
        battery.min_level !== undefined &&
        battery.max_level !== undefined &&
        battery.min_level > battery.max_level
      ) {
        throw new Error(
          `battery range ${battery.min_level}..${battery.max_level} is inverted`,
        );
      }
    }
  }

  private readSplitLatency(): SplitCentralLatencyState {
    if (!this.splitLatency) throw unsupported("split central latency policy");
    return structuredClone(this.splitLatency);
  }

  private writeSplitLatency(policy: SplitCentralLatencyPolicy): SplitCentralLatencyState {
    if (!this.splitLatency) throw unsupported("split central latency policy");
    for (const value of [policy.powered, policy.battery, policy.override_latency]) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 499)) {
        throw new Error("split central latency values must be integers from 0 to 499");
      }
    }
    this.splitLatency = {
      ...this.splitLatency,
      policy: { ...policy },
      effective:
        policy.override_latency ??
        (this.splitLatency.powered ? policy.powered : policy.battery),
    };
    return this.readSplitLatency();
  }

  private checkSceneCell(cell: LightingSceneCell): void {
    const { num_layers } = this.spec.capabilities;
    if (!Number.isInteger(cell.layer) || cell.layer < 0 || cell.layer >= num_layers) {
      throw new Error(`layer ${cell.layer} out of range`);
    }
    if (!this.knownLeds.has(cell.led_id)) throw new Error(`unknown LED ${cell.led_id}`);
  }

  /** After any overlay mutation: bump revision, rearm TTL expiry, notify. */
  private touchLighting(): LightingState {
    this.revision += 1;
    this.scheduleExpiry();
    this.emit({ LightingChange: undefined });
    return this.lightingState();
  }

  private pruneExpired(): boolean {
    const now = Date.now();
    let pruned = false;
    for (const [id, entry] of this.overlay) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        this.overlay.delete(id);
        pruned = true;
      }
    }
    return pruned;
  }

  private scheduleExpiry(): void {
    if (this.ttlTimer !== null) {
      clearTimeout(this.ttlTimer);
      this.ttlTimer = null;
    }
    if (this.closed) return;
    let next = Infinity;
    for (const { expiresAt } of this.overlay.values()) {
      if (expiresAt !== null) next = Math.min(next, expiresAt);
    }
    if (next === Infinity) return;
    this.ttlTimer = setTimeout(() => {
      this.ttlTimer = null;
      if (this.pruneExpired()) {
        this.revision += 1;
        this.emit({ LightingChange: undefined });
      }
      this.scheduleExpiry();
    }, Math.max(0, next - Date.now()));
  }

  /** Lazily start the press simulation; it winds down once polling stops. */
  private ensureMatrixSim(): void {
    if (this.matrixTimer !== null || this.closed) return;
    this.matrixTimer = setInterval(() => {
      if (Date.now() - this.lastMatrixPoll > MATRIX_IDLE_MS) {
        clearInterval(this.matrixTimer!);
        this.matrixTimer = null;
        this.matrixBitmap.fill(0);
        return;
      }
      this.matrixBitmap.fill(0);
      // Hold down a few real keys (never matrix holes) until the next tick.
      const keys = this.spec.topology.keys;
      const bytesPerRow = Math.ceil(this.spec.capabilities.num_cols / 8);
      const presses = 1 + Math.floor(Math.random() * 3);
      for (let press = 0; press < presses; press++) {
        const { row, col } = keys[Math.floor(Math.random() * keys.length)];
        this.matrixBitmap[row * bytesPerRow + (col >> 3)] |= 1 << (col & 7);
      }
    }, MATRIX_SIM_MS);
  }

  private pushBattery(): void {
    if (this.battery !== "Unavailable" && this.battery.Available.charge_state === "Discharging") {
      const level = this.battery.Available.level;
      if (level !== undefined && level > 5) {
        this.battery = { Available: { charge_state: "Discharging", level: level - 1 } };
      }
    }
    this.emit({ BatteryStatusChange: this.battery });
  }
}

/** Keymap flash items a simulated board has stored so far (for tests of how much a write costs). */
export function storedSegmentsOf(session: RynkSession): number {
  if (!(session instanceof MockSession)) throw new Error("only a simulated board counts stored segments");
  return session.storedSegments;
}

export function mockProvider(spec: BoardSpec): SessionProvider {
  const open = () => latency<RynkSession>(() => new MockSession(spec));
  return {
    kind: "mock",
    title: spec.title,
    description: spec.description,
    available: () => true,
    connect: open,
    reconnect: open,
  };
}

/** Open the same mutable in-memory engine without presenting it as a demo. */
export function memorySession(spec: BoardSpec, kind: SessionKind = "offline"): RynkSession {
  return new MockSession(spec, kind);
}

/** Whether two layer masks share a bit; masks are numbers, like `wake_layers`. */
function layersOverlap(active: number, inactive: number): boolean {
  for (let layer = 0; layer < 32; layer++) {
    if (Math.floor(active / 2 ** layer) % 2 === 1 && Math.floor(inactive / 2 ** layer) % 2 === 1) {
      return true;
    }
  }
  return false;
}
