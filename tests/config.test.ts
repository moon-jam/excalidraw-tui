import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config.ts";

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
    expect(() => readConfig(file('{"fps": 60}'))).toThrow(/has "fps"; it takes scale and maxFps/);
    expect(() => readConfig(file('{"maxFps": -1}'))).toThrow(/"maxFps" in .* must be 0 or more/);
    expect(() => readConfig(file('{"scale": 0}'))).toThrow(/"scale" in .* must be a positive/);
    expect(() => readConfig(file('{"maxFps": "60"}'))).toThrow(/must be 0 or more/);
  });
});
