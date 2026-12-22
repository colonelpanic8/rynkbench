import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { addPointingDevice, defaultPointingMode, setPointingOverride } from "../../model/pointing";
import { testWorkbench } from "../../test/workbench";
import { WorkbenchContext } from "../state";
import { termFor } from "../terms";
import type { WorkbenchState } from "../../workbench";
import { KeymapInspector } from "./SideInspector";

const UNSUPPORTED = "does not expose runtime pointing configuration";

function markup(state: Partial<WorkbenchState>): string {
  const value = testWorkbench({
    bundle: {
      model: { pointingDevices: [{ id: 0, label: "Left trackpad" }] },
    },
    state: {
      selection: { type: "pointing", id: 0 },
      uiLayer: 0,
      layerMetadata: null,
      pointingConfig: null,
      pointingDraft: null,
      pointingBusy: false,
      pointingError: null,
      ...state,
    },
    dispatch: () => {},
    io: { reloadPointingConfig: async () => ({ ok: true as const }) },
  });

  return renderToStaticMarkup(
    <WorkbenchContext value={value}>
      <KeymapInspector />
    </WorkbenchContext>,
  );
}

it("shows the speed keys only when the selected pad moves the cursor on this layer", () => {
  const left = addPointingDevice({ revision: 1, device_count: 0, devices: [], override_count: 0, overrides: [] }, 0);
  const both = addPointingDevice(left, 1);
  const pointingConfig = setPointingOverride(both, 1, 0, defaultPointingMode("Scroll"));
  const state = { pointingConfig, pointingDraft: pointingConfig };
  const hint = termFor("pad.speedKeys", "technical");
  expect(markup({ ...state, uiLayer: 0 })).toContain(hint);
  expect(markup({ ...state, uiLayer: 1 })).not.toContain(hint);
  expect(markup({ ...state, uiLayer: 1, selection: { type: "pointing", id: 1 } })).toContain(hint);
});

describe("trackpad inspector without a pointing config", () => {
  it("reports the read failure and offers a retry", () => {
    const html = markup({ pointingError: "io error: Other" });

    expect(html).toContain("io error: Other");
    expect(html).toContain("Retry read");
    expect(html).not.toContain(UNSUPPORTED);
  });

  it("blames the firmware only when the read did not fail", () => {
    const html = markup({});

    expect(html).toContain(UNSUPPORTED);
    expect(html).not.toContain("Retry read");
  });
});
