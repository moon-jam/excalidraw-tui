import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configCommand, readConfig } from "../src/config.ts";

const file = (text: string) => {
  const path = join(mkdtempSync(join(tmpdir(), "config-")), "config.json");
  writeFileSync(path, text);
  return path;
};

describe("readConfig", () => {
  it("reads the options it knows", () => {
    expect(readConfig(file('{"maxFps": 60, "scale": 2}'))).toEqual({ maxFps: 60, scale: 2 });
    expect(readConfig(file('{"maxFps": 0}'))).toEqual({ maxFps: 0 });
  });

  it("gives no options when the file is missing", () => {
    expect(readConfig(join(tmpdir(), "no-such-dir", "config.json"))).toEqual({});
  });

  it("names the file and the problem when the file is wrong", () => {
    expect(() => readConfig(file("{maxFps: 60}"))).toThrow(/is not JSON/);
    expect(() => readConfig(file("[60]"))).toThrow(/must hold a JSON object/);
    expect(() => readConfig(file('{"fps": 60}'))).toThrow(
      /has "fps" is not a setting; they are scale and maxFps/,
    );
    expect(() => readConfig(file('{"maxFps": -1}'))).toThrow(/"maxFps" in .* must be 0 or more/);
    expect(() => readConfig(file('{"scale": 0}'))).toThrow(/"scale" in .* must be a positive/);
    expect(() => readConfig(file('{"maxFps": "60"}'))).toThrow(/must be 0 or more/);
  });
});

describe("excalidraw-tui config", () => {
  const fresh = () => join(mkdtempSync(join(tmpdir(), "config-")), "excalidraw-tui", "config.json");

  it("sets, prints, lists, and resets settings in the file", () => {
    const path = fresh();
    expect(configCommand(["maxFps"], path)).toBe("maxFps: 30 (the default)");
    expect(configCommand(["maxFps", "60"], path)).toBe("maxFps set to 60");
    expect(configCommand(["scale", "1.5"], path)).toBe("scale set to 1.5");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ maxFps: 60, scale: 1.5 });
    expect(configCommand(["maxFps"], path)).toBe("maxFps: 60");
    expect(configCommand([], path)).toBe(`Settings in ${path}:\n  scale  1.5\n  maxFps 60`);
    expect(configCommand(["maxFps", "default"], path)).toBe("maxFps is back to the default, 30");
    expect(readConfig(path)).toEqual({ scale: 1.5 });
  });

  it("writes nothing for an unknown key or a wrong value", () => {
    const path = fresh();
    expect(() => configCommand(["fps", "60"], path)).toThrow(/"fps" is not a setting/);
    expect(() => configCommand(["maxFps", "fast"], path)).toThrow(/must be 0 or more/);
    expect(() => configCommand(["scale", "0"], path)).toThrow(/must be a positive/);
    expect(() => configCommand(["maxFps", "60", "extra"], path)).toThrow(/a key and a value/);
    expect(existsSync(path)).toBe(false);
    expect(configCommand([], path)).toBe(
      `Settings in ${path}:\n  scale  2 on retina screens, 1 elsewhere (the default)\n  maxFps 30 (the default)`,
    );
  });
});
