import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type Options = { scale?: number; maxFps?: number };

const KEYS: readonly string[] = ["scale", "maxFps"] satisfies (keyof Options)[];

// Smooth enough for drawing, at about 60% of a CPU core while you drag instead of 150%.
export const DEFAULT_MAX_FPS = 30;

const DEFAULTS: Record<keyof Options, string> = {
  scale: "2 on retina screens, 1 elsewhere",
  maxFps: `${DEFAULT_MAX_FPS}`,
};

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
    options[known(key, `${file} has "${key}"`)] = checked(
      key as keyof Options,
      value,
      `"${key}" in ${file}`,
    );
  }
  return options;
}

// `excalidraw-tui config` with no key lists the settings, with a key prints one, and with a key
// and a value sets it; the value default removes the setting. Returns what to print.
export function configCommand(args: string[], file = configFile()): string {
  const options = readConfig(file);
  const shown = (name: keyof Options) =>
    options[name] === undefined ? `${DEFAULTS[name]} (the default)` : `${options[name]}`;
  const [key, value, ...rest] = args;
  if (rest.length) throw new Error("config takes a key and a value");
  if (key === undefined) {
    const names = KEYS as (keyof Options)[];
    return [`Settings in ${file}:`, ...names.map((k) => `  ${k.padEnd(7)}${shown(k)}`)].join("\n");
  }
  const name = known(key, `"${key}"`);
  if (value === undefined) return `${name}: ${shown(name)}`;
  if (value === "default") {
    delete options[name];
    writeConfig(options, file);
    return `${name} is back to the default, ${DEFAULTS[name]}`;
  }
  options[name] = checked(name, Number(value), key);
  writeConfig(options, file);
  return `${name} set to ${options[name]}`;
}

function known(key: string, where: string): keyof Options {
  if (!KEYS.includes(key))
    throw new Error(`${where} is not a setting; they are ${KEYS.join(" and ")}`);
  return key as keyof Options;
}

// Written to a sibling file and renamed, so a crash never leaves half a file.
function writeConfig(options: Options, file: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(options, null, 2)}\n`, { flag: "wx" });
  renameSync(temporary, file);
}

// maxFps 0 turns the cap off; a scale must be above 0.
export function checked(key: keyof Options, value: unknown, name: string): number {
  const least = key === "maxFps" ? 0 : Number.MIN_VALUE;
  if (typeof value !== "number" || !(value >= least) || !Number.isFinite(value)) {
    throw new Error(`${name} must be ${key === "maxFps" ? "0 or more" : "a positive number"}`);
  }
  return value;
}
