import { readFile } from "node:fs/promises";
import { appFile } from "./paths";
import { writeFileAtomic } from "./files";

const ACCOUNT_ID_RE = /^[0-9a-f]{24}$/i;
const configPath = () => appFile("config.json");

export interface DiscoveredAccount {
  accountId: string;
  source: "config";
}

async function fromConfig(): Promise<string | null> {
  try {
    const parsed = JSON.parse(await readFile(configPath(), "utf8")) as { accountId?: unknown };
    return typeof parsed.accountId === "string" && ACCOUNT_ID_RE.test(parsed.accountId)
      ? parsed.accountId
      : null;
  } catch {
    return null;
  }
}

export async function discoverAccountId(): Promise<DiscoveredAccount | null> {
  const saved = await fromConfig();
  return saved ? { accountId: saved, source: "config" } : null;
}

export async function rememberAccountId(accountId: string): Promise<void> {
  if (!ACCOUNT_ID_RE.test(accountId)) throw new Error("account id must be 24 hex characters");
  const path = configPath();
  await writeFileAtomic(path, `${JSON.stringify({ accountId }, null, 2)}\n`);
}
