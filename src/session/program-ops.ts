// Effect programs over a Rynk link: the loaded program's status, and an
// upload staged page by page then loaded. The keyboard checks the CRC, so a
// lost page refuses the load rather than running a torn program.

import type {
  CommitLightingProgramRequest,
  LightingProgramStatus,
  PutLightingProgramChunkRequest,
} from "../vendor/rynk-wasm/rynk_wasm";
import { crc32 } from "../model/lighting/program-format";
import type { LightingOps } from "./types";

interface ProgramClient {
  get_lighting_program_status(): Promise<LightingProgramStatus>;
  put_lighting_program_chunk(request: PutLightingProgramChunkRequest): Promise<void>;
  commit_lighting_program(request: CommitLightingProgramRequest): Promise<LightingProgramStatus>;
}

/** The most program bytes one write carries (the protocol's page). */
const PROGRAM_CHUNK = 128;

export function programOps(
  client: ProgramClient,
  run: <T>(operation: () => Promise<T>) => Promise<T>,
): Pick<LightingOps, "programStatus" | "writeProgram"> {
  return {
    programStatus: () => run(() => client.get_lighting_program_status()),
    writeProgram: (bytes) =>
      run(async () => {
        for (let offset = 0; offset < bytes.length; offset += PROGRAM_CHUNK) {
          const page = Array.from(bytes.subarray(offset, offset + PROGRAM_CHUNK));
          await client.put_lighting_program_chunk({ offset, bytes: page });
        }
        return client.commit_lighting_program({ len: bytes.length, crc: crc32(bytes) });
      }),
  };
}
