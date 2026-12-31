import { describe, expect, it } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMaps, ReadOnlyMemory } from "../helper/memoryReader";
import { ACK_PHRASE, readConsent, recordConsent, requireConsent } from "../helper/consent";
import { discoverVerifiedAccountId } from "../helper/accountIdLocator";
import { EndpointRefusedError } from "../helper/fetchInventory";
import { apiPausedUntil, noteApiAccepted, noteApiRefused } from "../src/server/apiBackoff";

describe("memory maps parsing", () => {
  const maps = [
    "5566aabb0000-5566aabb1000 r--p 00000000 08:02 131 /games/Soulframe.x64.exe",
    "5566aabb1000-5566aabb2000 rw-p 00001000 08:02 131 [heap]",
    "7f0000000000-7f0000001000 ---p 00000000 00:00 0",
    "7f1111111000-7f1111112000 r-xp 00000000 08:02 99 /usr/lib/libc.so.6",
  ].join("\n");

  it("keeps readable regions and drops non-readable ones", () => {
    const regions = parseMaps(maps);
    expect(regions).toHaveLength(3);
    expect(regions.every((r) => r.perms[0] === "r")).toBe(true);
  });

  it("records the backing path when present", () => {
    const heap = parseMaps(maps).find((r) => r.path === "[heap]");
    expect(heap?.perms).toBe("rw-p");
  });
});

describe("memory scan (Windows-like reads)", () => {
  function fakeMemory(): ReadOnlyMemory {
    const regions: { start: number; end: number; perms: string; path: null; data: Buffer }[] = [];
    let base = 0x10000;
    for (const size of [64 * 1024, 200 * 1024, 3 * 1024 * 1024]) {
      regions.push({ start: base, end: base + size, perms: "rw-p", path: null, data: Buffer.alloc(size, 0x2e) });
      base += size + 0x10000;
    }
    regions[0]!.data.write("accountId=0123456789abcdef01234567", 1000, "latin1");
    const r1 = regions[1]!;
    r1.data.write("accountId=aaaaaaaaaaaaaaaaaaaaaaaa", r1.data.length - 34, "latin1");
    regions[2]!.data.write("accountId=bbbbbbbbbbbbbbbbbbbbbbbb", (1 << 20) - 5, "latin1");
    const backend = {
      pid: 1,
      regions,
      async read(addr: number, len: number) {
        const r = regions.find((x) => addr >= x.start && addr < x.end);
        if (!r || addr + len > r.end) throw new Error("partial copy");
        return Buffer.from(r.data.subarray(addr - r.start, addr - r.start + len));
      },
      async close() {},
    };
    return Object.assign(Object.create(ReadOnlyMemory.prototype), { backend }) as ReadOnlyMemory;
  }

  it("finds needles in small regions, at region ends and across chunk boundaries, with full trailing context", async () => {
    const hits = await fakeMemory().scan(Buffer.from("accountId=", "latin1"), { trailingBytes: 24 });
    expect(hits.map((h) => h.trailing.toString("latin1"))).toEqual([
      "0123456789abcdef01234567",
      "aaaaaaaaaaaaaaaaaaaaaaaa",
      "bbbbbbbbbbbbbbbbbbbbbbbb",
    ]);
  });

  it("matches several needles in one pass over memory", async () => {
    const mem = fakeMemory();
    let reads = 0;
    const backend = (mem as unknown as { backend: { read: (a: number, l: number) => Promise<Buffer> } }).backend;
    const read = backend.read.bind(backend);
    backend.read = (a, l) => ((reads += 1), read(a, l));
    const [ids, keys, none] = await mem.scanMany([
      { needle: Buffer.from("accountId=", "latin1"), trailingBytes: 4 },
      { needle: Buffer.from("Id=", "latin1"), trailingBytes: 4, maxHits: 2 },
      { needle: Buffer.from("absent", "latin1") },
    ]);
    expect(ids?.map((h) => h.trailing.toString("latin1"))).toEqual(["0123", "aaaa", "bbbb"]);
    expect(keys).toHaveLength(2);
    expect(none).toEqual([]);
    expect(reads).toBe(1 + 1 + 3);
  });

  it("reads every chunk into one buffer without finding bytes left from an earlier chunk", async () => {
    const big = Buffer.alloc(1 << 20, 0x2e);
    big.write("accountId=0123456789abcdef01234567", 900_000, "latin1");
    const regions = [
      { start: 0x10000, end: 0x10000 + big.length, perms: "rw-p", path: null, data: big },
      { start: 0x200000, end: 0x200000 + (1 << 20), perms: "rw-p", path: null, data: Buffer.alloc(1 << 20, 0x2e) },
    ];
    const used = new Set<Buffer>();
    const backend = {
      pid: 1,
      regions,
      async read(): Promise<Buffer> {
        throw new Error("read() isn't used when readInto() exists");
      },
      async readInto(buf: Buffer, addr: number, len: number) {
        used.add(buf);
        const r = regions.find((x) => addr >= x.start && addr < x.end)!;
        const n = r === regions[1] ? 100 : len;
        r.data.copy(buf, 0, addr - r.start, addr - r.start + n);
        return n;
      },
      async close() {},
    };
    const mem = Object.assign(Object.create(ReadOnlyMemory.prototype), { backend }) as ReadOnlyMemory;
    const hits = await mem.scan(Buffer.from("accountId=", "latin1"), { trailingBytes: 24 });
    expect(hits.map((h) => [h.address, h.trailing.toString("latin1")])).toEqual([[0x10000 + 900_000, "0123456789abcdef01234567"]]);
    expect(used.size).toBe(1);
  });
});

describe("refusals stop requests", () => {
  it("stops verifying account ids at the first 403", async () => {
    let calls = 0;
    const refuse = (async () => ((calls += 1), new Response("", { status: 403 }))) as typeof fetch;
    await expect(discoverVerifiedAccountId(["a".repeat(24), "b".repeat(24)], refuse)).rejects.toBeInstanceOf(
      EndpointRefusedError,
    );
    expect(calls).toBe(1);
  });

  it("pauses every request after a refusal, longer each time, until one is accepted", () => {
    const t = 1_000_000;
    expect(apiPausedUntil(t)).toBeNull();
    const first = noteApiRefused(t);
    expect(first - t).toBe(15 * 60_000);
    expect(apiPausedUntil(t + 60_000)).toBe(first);
    expect(apiPausedUntil(first)).toBeNull();
    expect(noteApiRefused(first) - first).toBe(30 * 60_000);
    noteApiAccepted();
    expect(apiPausedUntil(first + 1)).toBeNull();
    expect(noteApiRefused(t) - t).toBe(15 * 60_000);
    noteApiAccepted();
  });
});

describe("consent gate", () => {
  async function tmpConsentPath(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "sfhelper-consent-"));
    return join(dir, "consent.json");
  }

  it("refuses to scan with no consent on disk", async () => {
    const path = await tmpConsentPath();
    await expect(requireConsent(path)).rejects.toThrow(/not acknowledged/);
  });

  it("rejects a wrong acknowledgement phrase", async () => {
    const path = await tmpConsentPath();
    await expect(recordConsent(path, "sure whatever")).rejects.toThrow(/does not match/);
    expect(await readConsent(path)).toBeNull();
  });

  it("records and then honors the exact phrase", async () => {
    const path = await tmpConsentPath();
    await recordConsent(path, ACK_PHRASE);
    await expect(requireConsent(path)).resolves.toBeUndefined();
    const raw = JSON.parse(await readFile(path, "utf8")) as { acknowledged: boolean };
    expect(raw.acknowledged).toBe(true);
  });
});
