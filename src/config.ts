import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Options = { scale?: number; maxFps?: number };

const KEYS: readonly string[] = ["scale", "maxFps"] satisfies (keyof Options)[];

export function configFile(): string {
  return join(
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "excalidraw-tui",
    "config.json",
  );
}

// The options to use when the command line leaves them out, such as {"maxFps": 60}.
export function readConfig(file = configFile()): Options {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not JSON: ${(error as Error).message}`);
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new Error(`${file} must hold a JSON object, such as {"maxFps": 60}`);
  }
  const options: Options = {};
  for (const [key, value] of Object.entries(config)) {
    if (!KEYS.includes(key)) {
      throw new Error(`${file} has "${key}"; it takes ${KEYS.join(" and ")}`);
    }
    options[key as keyof Options] = checked(key as keyof Options, value, `"${key}" in ${file}`);
  }
  return options;
}

// maxFps 0 turns the cap off; a scale must be above 0.
export function checked(key: keyof Options, value: unknown, name: string): number {
  const least = key === "maxFps" ? 0 : Number.MIN_VALUE;
  if (typeof value !== "number" || !(value >= least) || !Number.isFinite(value)) {
    throw new Error(`${name} must be ${key === "maxFps" ? "0 or more" : "a positive number"}`);
  }
  return value;
}
