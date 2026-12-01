// Layout properties' RGB Studio tab on the simulated Glove80, whose firmware
// runs effect programs: the pasted effect's own settings, compiled and ready
// to run on the keyboard.

import { describe, expect, it } from "vitest";
import { mockProvider } from "../../session/mock/board";
import { glove80Board } from "../../session/mock/glove80";
import { renderInWorkbench } from "../../test/workbench";
import { openBundle } from "../bundle";
import { initialWorkbenchState } from "../../workbench";
import { StudioSection } from "./StudioSection";

describe("RGB Studio", () => {
  it("shows the effect's settings and offers to run it compiled on the keyboard", async () => {
    const session = await mockProvider(glove80Board).connect();
    try {
      const bundle = await openBundle(session);
      const html = renderInWorkbench(<StudioSection />, { bundle, state: initialWorkbenchState(bundle) });
      expect(html).toContain("Sweep");
      for (const name of ["speed", "width", "hue"]) expect(html).toContain(`title="${name}"`);
      expect(html).toContain(">Run on keyboard<");
      expect(html).toMatch(/<button type="button"[^>]*>Run on the keyboard<\/button>/);
      expect(html).not.toContain('aria-disabled="true"');
    } finally {
      await session.close();
    }
  });
});
