// How long writing one frame for kitty takes: as a temporary file (t=t) and in shared memory
// (t=s), alternating, at the rate the editor sends frames of that size, each removed 5 ms later
// as kitty would. Run `node scripts/bench-frames.ts` or `bun scripts/bench-frames.ts`.
import { mkdtempSync, rmSync, unlink, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sharedMemory } from "../src/shm.ts";

const shm = sharedMemory();
if (!shm) throw new Error("This platform has no shared memory for kitty.");
const dir = mkdtempSync(join(tmpdir(), "tty-graphics-protocol-bench-"));
const cases = [
  { name: "drag frame, 0.28 MB", bytes: 281_232, perSecond: 120, count: 600 },
  { name: "help dialog scroll, 9.8 MB", bytes: 9_799_920, perSecond: 30, count: 300 },
  { name: "whole 2394x1560 frame, 15 MB", bytes: 14_938_560, perSecond: 10, count: 60 },
];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const at = (sorted: number[], share: number) =>
  (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0).toFixed(2);

for (const { name, bytes, perSecond, count } of cases) {
  const data = Buffer.alloc(bytes, 0x7f);
  const file: number[] = [];
  const memory: number[] = [];
  for (let i = 0; i < count; i++) {
    const started = performance.now();
    if (i % 2 === 0) {
      const path = join(dir, `${i}.rgba`);
      writeFileSync(path, data);
      file.push(performance.now() - started);
      setTimeout(() => unlink(path, () => {}), 5);
    } else {
      const object = `/excalidraw-bench-${process.pid}-${i}`;
      shm.write(object, data);
      memory.push(performance.now() - started);
      setTimeout(() => shm.unlink(object), 5);
    }
    await sleep(1000 / perSecond);
  }
  await sleep(10);
  for (const [medium, times] of [
    ["temporary file", file],
    ["shared memory ", memory],
  ] as const) {
    times.sort((a, b) => a - b);
    console.log(`${name}, ${medium}: median ${at(times, 0.5)} ms, p99 ${at(times, 0.99)} ms`);
  }
}
rmSync(dir, { recursive: true, force: true });
