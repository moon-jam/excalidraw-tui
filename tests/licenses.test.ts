import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// dist/THIRD_PARTY_LICENSES, which scripts/build.ts writes; needs `npm run build` first.
describe("third-party licenses", () => {
  const text = () => readFileSync("dist/THIRD_PARTY_LICENSES", "utf8");

  it("give the license of every package bundled into dist", () => {
    for (const name of [
      "react 19.3.1",
      "react-dom 19.3.1",
      "@excalidraw/excalidraw 0.18.1",
      "roughjs",
    ]) {
      expect(text()).toContain(name);
    }
    // Excalidraw's package ships no license file, so its repository's LICENSE stands in.
    expect(text()).toContain("Copyright (c) 2020 Excalidraw");
  });

  it("give the copyright and license of every shipped font, read from the font files", () => {
    for (const folder of readdirSync("dist/web/fonts")) {
      expect(text()).toContain(`(dist/web/fonts/${folder}/)`);
    }
    expect(text()).toContain(
      "Copyright in the font: Copyright (c) 2024 by Excalidraw. All rights reserved.",
    );
    expect(text()).toContain("Copyright in the font: Copyright © 2020 LXGW");
    // Liberation Sans 1.05 is under Red Hat's GPL v2 license with font exceptions.
    expect(text()).toContain("GNU GENERAL PUBLIC LICENSE");
  });
});
