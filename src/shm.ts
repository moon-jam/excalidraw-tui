// POSIX shared memory, which kitty reads frames from with t=s. Writing a frame there takes about
// a quarter of the time writeFileSync takes, without its stalls of tens of milliseconds on large
// frames; docs/architecture.md has the numbers. Linux keeps these objects as files in /dev/shm.
// macOS has no such directory, so shm_open() is called through koffi's prebuilt native module.
import { unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

export type SharedMemory = {
  // Creates the object, failing if one by that name exists. Only this user can open it.
  write(name: string, data: Uint8Array): void;
  // Whether there was an object to remove.
  unlink(name: string): boolean;
};

export function sharedMemory(): SharedMemory | undefined {
  if (process.platform === "linux") return devShm;
  if (process.platform !== "darwin") return undefined;
  try {
    return posix();
  } catch {
    return undefined;
  }
}

// "wx" is O_CREAT | O_EXCL, which also refuses a symlink planted at the name in the shared
// /dev/shm instead of following it.
const devShm: SharedMemory = {
  write: (name, data) => writeFileSync(`/dev/shm${name}`, data, { flag: "wx", mode: 0o600 }),
  unlink: (name) => {
    try {
      unlinkSync(`/dev/shm${name}`);
      return true;
    } catch {
      return false;
    }
  },
};

type Koffi = {
  load(path: string): { func(signature: string): (...args: unknown[]) => unknown };
  view(pointer: unknown, length: number): ArrayBuffer;
  address(pointer: unknown): bigint;
  errno(): number;
};

// Flag values from macOS's <fcntl.h> and <sys/mman.h>.
const O_RDWR = 0x2;
const O_CREAT = 0x200;
const O_EXCL = 0x800;
const PROT_READ_WRITE = 0x3;
const MAP_SHARED = 0x1;
const MAP_FAILED = 0xffffffffffffffffn;

function posix(): SharedMemory {
  // koffi's package only picks this platform package and wraps it in deprecation shims; the
  // platform package alone is 1.2 MB and is not installed on Linux.
  const koffi = createRequire(import.meta.url)(`@koromix/koffi-darwin-${process.arch}`) as Koffi;
  const libc = koffi.load("libSystem.B.dylib");
  const shmOpen = libc.func("int shm_open(const char *name, int oflag, ...)");
  const shmUnlink = libc.func("int shm_unlink(const char *name)");
  const ftruncate = libc.func("int ftruncate(int fd, int64_t length)");
  const mmap = libc.func(
    "void *mmap(void *addr, size_t len, int prot, int flags, int fd, int64_t off)",
  );
  const munmap = libc.func("int munmap(void *addr, size_t len)");
  const close = libc.func("int close(int fd)");
  const fail = (call: string) => new Error(`${call} failed with errno ${koffi.errno()}`);
  return {
    write(name, data) {
      const fd = shmOpen(name, O_CREAT | O_EXCL | O_RDWR, "int", 0o600) as number;
      if (fd < 0) throw fail("shm_open");
      try {
        if (ftruncate(fd, data.length) !== 0) throw fail("ftruncate");
        const pointer = mmap(null, data.length, PROT_READ_WRITE, MAP_SHARED, fd, 0);
        if (koffi.address(pointer) === MAP_FAILED) throw fail("mmap");
        new Uint8Array(koffi.view(pointer, data.length)).set(data);
        munmap(pointer, data.length);
      } catch (error) {
        shmUnlink(name);
        throw error;
      } finally {
        close(fd);
      }
    },
    unlink: (name) => shmUnlink(name) === 0,
  };
}
