import {
  GO60_BLE_PROFILES,
  GO60_KEYS,
  GO60_LEDS_PER_HALF,
  GO60_MORSE_SLOTS,
  GO60_POINTING_DEVICES,
  GO60_WAKE_LAYERS,
  GO60_ZONE,
  go60Position,
} from "../../model/boards/go60";
import { profileById } from "../../model/boards/profiles";
import { addPointingDevice } from "../../model/pointing";
import type { BoardSpec } from "../mock/board";
import { glove80Board } from "../mock/glove80";
import { buildTopology } from "../mock/topology";

const profile = profileById("go60")!;
const keys = GO60_KEYS.map((key) => ({ ...key, ...go60Position(key) }));
const leds = keys.map(({ row, col, x, y, led }) => ({
  id: led, row, col, x, y,
  node: Math.floor(led / GO60_LEDS_PER_HALF),
  physicalIndex: led % GO60_LEDS_PER_HALF,
  zoneIds: [GO60_ZONE.id],
})).sort((a, b) => a.id - b.id);

/** The MoErgo file workspace with the Go60 matrix, LED chain and two pads. */
export const go60Template = {
  ...glove80Board,
  info: {
    ...glove80Board.info,
    product_name: profile.identity.productName,
    vendor_id: profile.identity.vendorId,
    product_id: profile.identity.productId,
  },
  capabilities: {
    ...glove80Board.capabilities,
    num_rows: profile.matrix.rows,
    num_cols: profile.matrix.cols,
    num_ble_profiles: GO60_BLE_PROFILES,
    max_morses: GO60_MORSE_SLOTS,
  },
  layout: {
    default_variant: 0,
    variants: [{
      name: profile.name,
      encoders: [],
      keys: keys.map(({ row, col, x, y, r }) => ({
        row, col, rect: { x, y, w: 1, h: 1 }, r, rect2: undefined, pivot: undefined,
      })),
    }],
  },
  topology: buildTopology(1, [GO60_ZONE], leds),
  layerNames: [],
  lightingControls: { output_toggle_user_action: undefined, wake_layers: GO60_WAKE_LAYERS },
  pointingConfig: GO60_POINTING_DEVICES.reduce(
    (config, device) => addPointingDevice(config, device.id),
    glove80Board.pointingConfig!,
  ),
} satisfies BoardSpec;
