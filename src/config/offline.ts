import { parse } from "smol-toml";
import { GLOVE80_COLS, GLOVE80_ROWS } from "../model/boards/glove80";
import { boardForMatrix, type MoErgoBoard } from "../model/boards/transfer";
import type { LightingTopology } from "../session/types";
import { detectFormat, parseDocument, type ExtensionCatalog } from "./document";

/** TOML lighting selectors need the board's LEDs during parsing. MoErgo
 *  JSON has no such selectors and the converter already knows its board. */
export function parseOfflineDocument(
  text: string,
  catalog: ExtensionCatalog,
  topology: Record<MoErgoBoard, LightingTopology>,
) {
  if (detectFormat(text) === "moergo-json") return parseDocument(text, catalog);
  const { rows = GLOVE80_ROWS, cols = GLOVE80_COLS } = parse(text);
  const board = boardForMatrix(Number(rows), Number(cols));
  return parseDocument(text, catalog, topology[board.id]);
}
