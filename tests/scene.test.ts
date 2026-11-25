import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseScene, writeScene } from "../src/scene.ts";

describe("scene files", () => {
  it("rejects files that are not Excalidraw drawings", () => {
    expect(() => parseScene("{", "a.excalidraw")).toThrow(/not JSON/);
    expect(() => parseScene('{"type":"tldraw","elements":[]}', "a")).toThrow(/type tldraw/);
    expect(() => parseScene('{"type":"excalidraw"}', "a")).toThrow(/elements/);
  });

  it("writes the whole file and leaves no temporary file behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "scene-"));
    const path = join(dir, "d.excalidraw");
    writeScene(path, '{"type":"excalidraw","elements":[]}');
    expect(readFileSync(path, "utf8")).toBe('{"type":"excalidraw","elements":[]}\n');
    expect(readdirSync(dir)).toEqual(["d.excalidraw"]);
  });

  it("does not write through a symlink planted at its temporary file", () => {
    const dir = mkdtempSync(join(tmpdir(), "scene-"));
    const victim = join(dir, "victim");
    writeFileSync(victim, "keep");
    const path = join(dir, "d.excalidraw");
    symlinkSync(victim, `${path}.tmp-${process.pid}`);
    expect(() => writeScene(path, '{"type":"excalidraw","elements":[]}')).toThrow(/EEXIST/);
    expect(readFileSync(victim, "utf8")).toBe("keep");
  });
});
