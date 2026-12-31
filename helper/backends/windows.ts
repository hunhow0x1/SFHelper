import { createRequire } from "node:module";
import type { MemBackend, MemoryRegion } from "./types";

const nodeRequire = createRequire(import.meta.url);

const PROCESS_QUERY_INFORMATION = 0x0400;
const PROCESS_VM_READ = 0x0010;
const MEM_COMMIT = 0x1000;
const MEM_PRIVATE = 0x20000;
const PAGE_GUARD = 0x100;
const PAGE_NOACCESS = 0x01;
const PAGE_NOCACHE = 0x200;
const PAGE_WRITECOMBINE = 0x400;
const READABLE = new Set([0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80]);
const WRITABLE = new Set([0x04, 0x08, 0x40, 0x80]);

const MAX_USER_ADDR = 0x7fffffff0000;

interface K32 {
  OpenProcess: (access: number, inherit: boolean, pid: number) => unknown;
  ReadProcessMemory: (h: unknown, addr: number, buf: Buffer, size: number, read: number[]) => boolean;
  VirtualQueryEx: (h: unknown, addr: number, mbi: Record<string, number>, len: number) => number;
  CloseHandle: (h: unknown) => boolean;
  mbiSize: number;
}

let cached: K32 | null = null;

function loadKernel32(): K32 {
  if (cached) return cached;
  const koffi = nodeRequire("koffi") as typeof import("koffi");
  const k32 = koffi.load("kernel32.dll");
  const MBI = koffi.struct("MEMORY_BASIC_INFORMATION", {
    BaseAddress: "size_t",
    AllocationBase: "size_t",
    AllocationProtect: "uint32",
    PartitionId: "uint16",
    __pad: "uint16",
    RegionSize: "size_t",
    State: "uint32",
    Protect: "uint32",
    Type: "uint32",
    __pad2: "uint32",
  });
  cached = {
    OpenProcess: k32.func("void *OpenProcess(uint32, bool, uint32)") as K32["OpenProcess"],
    ReadProcessMemory: k32.func(
      "bool ReadProcessMemory(void *, size_t, _Out_ void *, size_t, _Out_ size_t *)",
    ) as K32["ReadProcessMemory"],
    VirtualQueryEx: k32.func(
      `size_t VirtualQueryEx(void *, size_t, _Out_ MEMORY_BASIC_INFORMATION *, size_t)`,
    ) as K32["VirtualQueryEx"],
    CloseHandle: k32.func("bool CloseHandle(void *)") as K32["CloseHandle"],
    mbiSize: koffi.sizeof(MBI),
  };
  return cached;
}

class WindowsBackend implements MemBackend {
  constructor(
    readonly pid: number,
    private readonly handle: unknown,
    readonly regions: MemoryRegion[],
    private readonly k32: K32,
  ) {}

  async read(address: number, length: number): Promise<Buffer> {
    const buf = Buffer.alloc(length);
    const n = await this.readInto(buf, address, length);
    return n > 0 && n < length ? buf.subarray(0, n) : buf;
  }

  async readInto(buf: Buffer, address: number, length: number): Promise<number> {
    const read = [0];
    const ok = this.k32.ReadProcessMemory(this.handle, address, buf, length, read);
    const n = Number(read[0] ?? 0);
    if (!ok && n === 0) throw new Error(`ReadProcessMemory failed at 0x${address.toString(16)}`);
    return n;
  }

  async close(): Promise<void> {
    this.k32.CloseHandle(this.handle);
  }
}

function enumerateRegions(k32: K32, handle: unknown): MemoryRegion[] {
  const regions: MemoryRegion[] = [];
  let addr = 0;
  while (addr < MAX_USER_ADDR) {
    const mbi: Record<string, number> = {};
    const n = k32.VirtualQueryEx(handle, addr, mbi, k32.mbiSize);
    if (!n) break;
    const base = Number(mbi.BaseAddress ?? 0);
    const size = Number(mbi.RegionSize ?? 0);
    if (!size) break;
    const protectFull = mbi.Protect ?? 0;
    const protect = protectFull & 0xff;
    const guarded = (protectFull & PAGE_GUARD) !== 0 || protect === PAGE_NOACCESS;
    const device = (protectFull & (PAGE_NOCACHE | PAGE_WRITECOMBINE)) !== 0;
    if (mbi.State === MEM_COMMIT && !guarded && !device && READABLE.has(protect)) {
      const w = WRITABLE.has(protect);
      const priv = mbi.Type === MEM_PRIVATE;
      regions.push({
        start: base,
        end: base + size,
        perms: `r${w ? "w" : "-"}-${priv ? "p" : "s"}`,
        path: priv ? null : "mapped",
      });
    }
    addr = base + size;
  }
  return regions;
}

const TH32CS_SNAPPROCESS = 0x2;
const INVALID_HANDLE = -1;

interface Toolhelp {
  snapshot: () => number;
  first: (h: number, entry: Record<string, unknown>) => boolean;
  next: (h: number, entry: Record<string, unknown>) => boolean;
  close: (h: number) => boolean;
  entrySize: number;
}

let toolhelp: Toolhelp | null = null;

function loadToolhelp(): Toolhelp {
  if (toolhelp) return toolhelp;
  const koffi = nodeRequire("koffi") as typeof import("koffi");
  const k32 = koffi.load("kernel32.dll");
  const ENTRY = koffi.struct("PROCESSENTRY32W", {
    dwSize: "uint32",
    cntUsage: "uint32",
    th32ProcessID: "uint32",
    th32DefaultHeapID: "uintptr_t",
    th32ModuleID: "uint32",
    cntThreads: "uint32",
    th32ParentProcessID: "uint32",
    pcPriClassBase: "int32",
    dwFlags: "uint32",
    szExeFile: koffi.array("char16_t", 260, "String"),
  });
  const create = k32.func("intptr_t CreateToolhelp32Snapshot(uint32, uint32)") as (flags: number, pid: number) => number;
  toolhelp = {
    snapshot: () => create(TH32CS_SNAPPROCESS, 0),
    first: k32.func("bool Process32FirstW(intptr_t, _Inout_ PROCESSENTRY32W *)") as Toolhelp["first"],
    next: k32.func("bool Process32NextW(intptr_t, _Inout_ PROCESSENTRY32W *)") as Toolhelp["next"],
    close: k32.func("bool CloseHandle(intptr_t)") as Toolhelp["close"],
    entrySize: koffi.sizeof(ENTRY),
  };
  return toolhelp;
}

// Running processes from one Toolhelp snapshot, without starting another program.
export function windowsProcesses(): { pid: number; exe: string }[] {
  const th = loadToolhelp();
  const h = Number(th.snapshot());
  if (h === INVALID_HANDLE || h === 0) throw new Error("CreateToolhelp32Snapshot failed");
  try {
    const out: { pid: number; exe: string }[] = [];
    const entry: Record<string, unknown> = { dwSize: th.entrySize };
    for (let ok = th.first(h, entry); ok; ok = th.next(h, entry)) {
      out.push({ pid: Number(entry.th32ProcessID), exe: String(entry.szExeFile ?? "") });
      entry.dwSize = th.entrySize;
    }
    return out;
  } finally {
    th.close(h);
  }
}

export async function openWindows(pid: number): Promise<MemBackend> {
  const k32 = loadKernel32();
  const handle = k32.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, pid);
  if (!handle) throw new Error(`OpenProcess(${pid}) failed (run as the same user / as admin)`);
  try {
    return new WindowsBackend(pid, handle, enumerateRegions(k32, handle), k32);
  } catch (err) {
    k32.CloseHandle(handle);
    throw err;
  }
}
