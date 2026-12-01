// Layout properties' RGB Studio tab on the simulated Glove80: the pasted
// effect's own settings, and no layer write before the effect has been drawn.

import { describe, expect, it } from "vitest";
import { mockProvider } from "../../session/mock/board";
import { glove80Board } from "../../session/mock/glove80";
import { renderInWorkbench } from "../../test/workbench";
import { openBundle } from "../bundle";
import { initialWorkbenchState } from "../../workbench";
import { StudioSection } from "./StudioSection";

describe("RGB Studio", () => {
  it("shows the effect's settings and waits for it to be drawn before putting it on a layer", async () => {
    const session = await mockProvider(glove80Board).connect();
    try {
      const bundle = await openBundle(session);
      const html = renderInWorkbench(<StudioSection />, { bundle, state: initialWorkbenchState(bundle) });
      expect(html).toContain("Sweep");
      for (const name of ["speed", "width", "hue"]) expect(html).toContain(`title="${name}"`);
      expect(html).toMatch(/aria-disabled="true"[^>]*title="The effect has not been drawn yet\."[^>]*>Put on /);
    } finally {
      await session.close();
    }
  });
});
