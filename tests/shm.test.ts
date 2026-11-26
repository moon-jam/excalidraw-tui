import { describe, expect, it } from "vitest";
import { sharedMemory } from "../src/shm.ts";

const shm = sharedMemory();

describe.skipIf(!shm)("shared memory on this machine", () => {
  it("creates an object only when none by that name exists, so a planted one is refused", () => {
    if (!shm) return;
    const name = `/excalidraw-test-${process.pid}`;
    shm.write(name, Buffer.from("rgba"));
    try {
      expect(() => shm.write(name, Buffer.from("rgba"))).toThrow();
    } finally {
      shm.unlink(name);
    }
    shm.write(name, Buffer.from("rgba"));
    shm.unlink(name);
  });
});
