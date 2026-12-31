import { readFile, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { windowsProcesses } from "./backends/windows";

const execFileAsync = promisify(execFile);

const FULL_NAME = "Soulframe.x64.exe";
const COMM_TRUNCATED = FULL_NAME.slice(0, 15);

export interface FoundProcess {
  pid: number;
  matchedOn: "cmdline" | "comm" | "tasklist" | "snapshot";
}

async function readComm(pid: string): Promise<string | null> {
  try {
    return (await readFile(`/proc/${pid}/comm`, "utf8")).trim();
  } catch {
    return null;
  }
}

async function readCmdline(pid: string): Promise<string | null> {
  try {
    return (await readFile(`/proc/${pid}/cmdline`, "utf8")).replace(/\0/g, " ").trim();
  } catch {
    return null;
  }
}

async function checkPid(pid: string): Promise<FoundProcess | null> {
  const cmdline = await readCmdline(pid);
  if (cmdline && cmdline.includes(FULL_NAME)) return { pid: Number(pid), matchedOn: "cmdline" };
  const comm = await readComm(pid);
  return comm === COMM_TRUNCATED || comm === FULL_NAME ? { pid: Number(pid), matchedOn: "comm" } : null;
}

const LINUX_BATCH = 64;

async function findLinux(): Promise<FoundProcess[]> {
  const pids = (await readdir("/proc")).filter((e) => /^\d+$/.test(e));
  const found: FoundProcess[] = [];
  for (let i = 0; i < pids.length; i += LINUX_BATCH) {
    for (const hit of await Promise.all(pids.slice(i, i + LINUX_BATCH).map(checkPid))) if (hit) found.push(hit);
  }
  return found;
}

async function findWithTasklist(): Promise<FoundProcess[]> {
  const { stdout } = await execFileAsync("tasklist", ["/FO", "CSV", "/NH"], {
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  const found: FoundProcess[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.split('","').map((c) => c.replace(/^"|"$/g, ""));
    if (cols.length < 2) continue;
    if (cols[0]?.toLowerCase() === FULL_NAME.toLowerCase()) {
      const pid = Number(cols[1]);
      if (Number.isFinite(pid)) found.push({ pid, matchedOn: "tasklist" });
    }
  }
  return found;
}

async function findWindows(): Promise<FoundProcess[]> {
  try {
    const name = FULL_NAME.toLowerCase();
    return windowsProcesses()
      .filter((p) => p.exe.toLowerCase() === name)
      .map((p) => ({ pid: p.pid, matchedOn: "snapshot" as const }));
  } catch {
    return findWithTasklist();
  }
}

// Several parts of the app ask at about the same time (the importer, the
// dashboard, the game watcher), so one look at the process list answers them all.
const REUSE_MS = 2_000;
let recent: { at: number; found: FoundProcess[] } | null = null;
let pending: Promise<FoundProcess[]> | null = null;

export async function findSoulframe(): Promise<FoundProcess[]> {
  if (recent && Date.now() - recent.at < REUSE_MS) return [...recent.found];
  pending ??= (process.platform === "win32" ? findWindows() : findLinux())
    .then((found) => {
      recent = { at: Date.now(), found };
      return found;
    })
    .finally(() => {
      pending = null;
    });
  return [...(await pending)];
}
