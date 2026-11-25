import { describe, expect, it } from "vitest";
import { viewportFor } from "../src/app.ts";
import { editFile, placeFile } from "../src/kitty.ts";

describe("graphics protocol", () => {
  it("sends the temporary file path base64 encoded", () => {
    const path = "/tmp/tty-graphics-protocol-x.rgba";
    expect(placeFile(2, path, 80, 23, { width: 8, height: 6 })).toBe(
      `\x1b_Ga=T,f=32,s=8,v=6,t=t,i=2,c=80,r=23,z=0,q=2,C=1;${Buffer.from(path).toString("base64")}\x1b\\`,
    );
  });

  it("gives the pixel size of a raw RGBA frame", () => {
    expect(
      placeFile(1, "/tmp/tty-graphics-protocol-x.rgba", 80, 23, { width: 800, height: 600 }),
    ).toContain("\x1b_Ga=T,f=32,s=800,v=600,t=t,i=1,c=80,r=23,z=0,q=2,C=1;");
  });

  it("overwrites a rectangle of an image's first frame without blending", () => {
    const rect = { x: 10, y: 5, width: 8, height: 6 };
    expect(editFile(1, "/tmp/tty-graphics-protocol-x.rgba", rect)).toContain(
      "\x1b_Ga=f,r=1,f=32,X=1,t=t,i=1,x=10,y=5,s=8,v=6,q=2;",
    );
  });
});

describe("viewport", () => {
  it("leaves the last row for the status line and renders retina cells at scale 2", () => {
    const capabilities = {
      graphics: true,
      textArea: { width: 2400, height: 1600 },
      cell: { width: 18, height: 40 },
    };
    expect(viewportFor(capabilities, 40, undefined)).toEqual({
      width: 1200,
      height: 780,
      scale: 2,
    });
  });

  it("uses the scale the user asked for", () => {
    const capabilities = {
      graphics: true,
      textArea: { width: 1200, height: 800 },
      cell: { width: 9, height: 20 },
    };
    expect(viewportFor(capabilities, 40, 1).scale).toBe(1);
  });

  it("refuses a terminal that did not report pixel sizes", () => {
    expect(() => viewportFor({ graphics: true }, 40)).toThrow(/pixels/);
  });
});
