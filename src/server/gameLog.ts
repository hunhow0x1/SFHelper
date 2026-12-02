// Reads Soulframe's EE.log as it grows (only new bytes; a new session starts over)
// for things the game reports nowhere else: when weapons were picked up, trades
// and partners, inventory saves, Agari spawns, the Collector, Blessed Meetings,
// party size, and requests the game itself had refused.

import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

const ICON_AFTER_OWNER_S = 4;
const SKEW_MS = 60_000;
const MAX_SYNC_LAG_MS = 6 * 3600_000;

const LOG_TAIL = join("pfx", "drive_c", "users", "steamuser", "AppData", "Local", "Soulframe", "EE.log");

async function steamLibraries(): Promise<string[]> {
  const home = homedir();
  const roots = [
    join(home, ".local", "share", "Steam"),
    join(home, ".steam", "steam"),
    join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"),
  ];
  const libs = new Set<string>(roots);
  for (const root of roots) {
    try {
      const vdf = await readFile(join(root, "steamapps", "libraryfolders.vdf"), "utf8");
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1]!.replace(/\\\\/g, "\\"));
    } catch {
    }
  }
  return [...libs];
}

const FIND_TTL_MS = 30_000;
let found: { at: number; path: string | null } | null = null;

async function findLog(): Promise<string | null> {
  if (found && Date.now() - found.at < FIND_TTL_MS) return found.path;
  found = { at: Date.now(), path: await locateLog() };
  return found.path;
}

async function locateLog(): Promise<string | null> {
  const candidates: string[] = [];
  if (process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, "Soulframe", "EE.log"));
  for (const lib of await steamLibraries()) {
    const compat = join(lib, "steamapps", "compatdata");
    try {
      for (const id of await readdir(compat)) candidates.push(join(compat, id, LOG_TAIL));
    } catch {
    }
  }
  let best: { path: string; mtime: number } | null = null;
  for (const path of candidates) {
    try {
      const s = await stat(path);
      if (!best || s.mtimeMs > best.mtime) best = { path, mtime: s.mtimeMs };
    } catch {
    }
  }
  return best?.path ?? null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseUtc(s: string): number | null {
  const m = /^\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const mon = MONTHS.indexOf(m[1]!);
  if (mon < 0) return null;
  return Date.UTC(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
}

export interface LoggedTrade {
  at: number;
  partner: string | null;
  offered: string[];
  received: string[];
}

export interface GameRefusals {
  count: number;
  first: number;
  last: number;
  loginRefused: boolean;
}

export interface RefusalDetail {
  at: number;
  status: string;
  server: string | null;
  before: string;
  after: string | null;
}

interface OpenRefusal {
  logAt: number;
  at: number | null;
  status: string;
  server: string | null;
  before: string;
  lines: number;
}

export interface LoggedCollector {
  at: number;
  x: number | null;
  z: number | null;
  started: number | null;
  ended: number | null;
  logAt: number;
}

export interface PartyState {
  squad: number | null;
  players: number | null;
}

export interface PartyAround {
  atRefusal: PartyState;
  most: PartyState;
}

interface PartyChange extends PartyState {
  at: number;
}

export interface LoggedBlessed {
  at: number;
  ended: number | null;
  ancestor: string | null;
  x: number | null;
  z: number | null;
  logAt: number;
}

// A stretch inside one of the game's procedural levels (a dungeon), from the log's
// "STATS ENTER_LEVEL" lines: it starts when one is entered and ends at the next
// level change or when the game shuts down.
export interface LoggedRun {
  folder: string;
  level: string;
  start: number;
  end: number | null;
}

// A Totem an animal gave the player, from the log's "PetAnimal.lua: giving mote"
// line, with the same roll fields the inventory keeps in its fingerprint.
export interface LoggedTotem {
  at: number;
  type: string;
  pol: string | null;
  compat: string | null;
  lvl: number | null;
}

export interface LoggedSession {
  start: number;
  lastAt: number;
  loginAt: number | null;
  ended: boolean;
  runs: LoggedRun[];
  savedAt: number | null;
  totems: LoggedTotem[];
}

export interface LoggedMastery {
  other: number;
  items: number | null;
}

const OWNER_RE = /^(\d+\.\d+) .*Set owner called multiple times on item (\S+)/;
const ICON_RE = /^(\d+\.\d+) .*ResourceLoader \S+ \(\/SF\/Interface\/Graphics\/StoreItems\/Weapons\//;
const START_RE = /Current time: .*\[UTC: (.+)\]/;
const CONFIRM_RE = /You are offering:\n([\s\S]*?)\n*and will receive from (.+?) the following:\n?([\s\S]*?), leftItem=/;
const INVITE_RE = /description=(.+?) wants to trade with you/;
const TRADE_WINDOW_RE = /(?:Created|Subscribing for) \/SF\/Interface\/Trade\.swf/;
const TIME_RE = /^(\d+\.\d+) /;
const STILL_REFUSED_MS = 5 * 60_000;
const REFUSED_RE = /^(\d+\.\d+) .*HTTP\/1\.[01] (?:403|429)\b/;
const LOGIN_DONE_RE = /MainMenu::LoginDone result=(true|false)/;
const AKAMAI_RE = /akamai/i;
const HTTP_DATE_RE = /Date: (\w{3}, \d{1,2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT)/;
const HTTP_STATUS_RE = /HTTP\/1\.[01] (\d{3}[^\r\n]*)/;
const HTTP_HEADER_RE = /^\d+\.\d+ \w+ \[\w+\]: [A-Za-z][\w-]*: /;
const HTTP_SERVER_RE = /: Server: (.+)$/;
const LOG_MESSAGE_RE = /^\d+\.\d+ \w+ \[\w+\]: (.*)$/;
const MAX_HEADER_LINES = 12;
const MAX_REFUSAL_DETAILS = 50;
const MAX_CONTEXT_CHARS = 160;
const AGARI_SPAWN_RE = /SubBossEncounter\.lua: \[[^\]-]*-([^\]]+)\] Spawning sub-boss/;
const AGARI_CREATED_RE = /SubBossEncounter\.lua: \[[^\]-]*-([^\]]+)\] Created agent at/;
const AGENT_RE = /OnAgentCreated \/Npc\/(\w+?Agent)\d*\s/;
const AGENT_WITHIN = 5;
const CREATED_WITHIN = 1;
const LOCATION_RE = /SetCurrentLocation: ([\w-]+)/;
const ENTER_LEVEL_RE = /STATS ENTER_LEVEL \/SF\/Levels\/Procs\/(\w+)(\/)?/;
const PROC_LEVEL_RE = /STATS ENTER_LEVEL \/SF\/Levels\/Procs\/(\w+)(?:\/(\w+))?/;
const MAX_RUNS = 200;
const MAX_TOTEMS = 300;
const PET_TOTEM_RE = /PetAnimal\.lua: giving mote (\/SF\/Upgrades\/Totems\/\w+) to (\w+)(?: (\{.*\}))?/;
const LOCAL_ENVOY_RE = /Using (EnvoyAvatar\d+) as Envoy/;
const OTHER_XP_RE = /Total calculated MissionProgressXP is (\d+)/;
const ITEM_XP_RE = /Player has (\d+) \(item based\) XP/;
const COLLECTOR_GONE = [
  "OnPrimed: hint was unprimed and never activated",
  "OnPrimed: Players left the area",
  "Collector encounter ending",
  "playing collectorCinLeaving",
  "Shutdown due to streaming",
  "Shutdown collector",
  "Collector encounter ended",
  "Collector shutdown complete",
];
const COLLECTOR_RE = /^(\d+\.\d+) .*PrimeMissionOnHint\b[^[]*\[[^\]]*\] at pos \[\((-?[\d.]+), (-?[\d.]+), (-?[\d.]+).*missionTag MT_COLLECTOR/;
const COLLECTOR_SAME_ARRIVAL_MS = 5_000;
const BLESSED_START_RE = /ENCMGR: Encounter \S*GodsAndGhosts?Encounter started at /;
const BLESSED_END_RE = /ENCMGR: Encounter \[\S*GodsAndGhosts?Encounter\] (?:has completed|was abandoned)/;
const BLESSED_FAILED_WITHIN_MS = 1_000;
const BLESSED_POS_RE = /at pos \[\((-?[\d.]+), (-?[\d.]+), (-?[\d.]+)/;
const BOON_NPC_RE = /\/SF\/Types\/Npcs\/BoonNPC\/(\w+BoonNpc)\b/;
const BOON_NPC_WITHIN_MS = 10_000;
const SQUAD_RE = /squadCount=(\d+)/;
const PLAYERS_RE = /(\d+) player\(s\) on the list|(\d+) players joined, all avatars spawned/;
const MAX_PARTY_CHANGES = 200;
const BUILD_RE = /Build Label: (\S+)/;
const CACHE_DIR_RE = /Scanning (.+?) for cache blocks/;
const PUBLIC_ADDRESS_RE = /public address \[?([0-9A-Fa-f:.]+?)\]?:\d+/;
const HEAD_BYTES = 256;
const CHUNK_BYTES = 1 << 20;

// The game marks up some item names in its dialogs, e.g. a Totem's rank as
// "Hare Harms \u200b<RANK_STAR_ICON><RANK_STAR_ICON><RANK_STAR_ICON>" (three stars
// for Rank 4). Keep just the name, so it matches the inventory's item.
export const cleanItemName = (s: string): string => s.replace(/<[A-Z0-9_]+>/g, "").replace(/[\u200b-\u200d\ufeff]/g, "").trim();
const itemLines = (s: string) => s.split("\n").map(cleanItemName).filter(Boolean);
const playerName = (s: string) => s.replace(/[\uE000-\uF8FF]/g, "").trim();

interface Scan {
  path: string;
  head: string;
  offset: number;
  mtime: number;
  rest: string;
  decoder: StringDecoder;
  start: number | null;
  game: { build: string | null; cacheDir: string | null; publicAddress: string | null };
  collector: Omit<LoggedCollector, "logAt"> | null;
  blessed: { last: Omit<LoggedBlessed, "logAt"> | null; failedAt: number | null };
  party: PartyState & { changes: PartyChange[] };
  refusals: {
    count: number;
    first: number;
    last: number;
    open: OpenRefusal | null;
    before: string;
    details: RefusalDetail[];
    loggingIn: boolean;
    loginBlocked: boolean;
    loginRefused: boolean;
    loginOkAt: number | null;
  };
  agari: {
    spawned: Record<string, string>;
    spot: string | null;
    since: number;
    agent: string | null;
    agentAt: string | null;
    agentSince: number;
    location: string | null;
    dungeon: string | null;
  };
  mastery: { other: number | null; items: number | null };
  play: { lastAt: number | null; ended: boolean; runs: LoggedRun[]; me: string | null; totems: LoggedTotem[] };
  world: { inAt: number | null; outAt: number | null; away: boolean };
  inventory: { savedAt: number | null };
  trades: { out: LoggedTrade[]; collecting: string[] | null; confirm: Omit<LoggedTrade, "at"> | null; invitedBy: string | null; openedAt: number | null };
  events: { acquired: Map<string, number[]>; owner: Map<string, number[]>; lastOwner: { t: number; leaf: string } | null };
}

function newScan(path: string, head: string): Scan {
  return {
    path,
    head,
    offset: 0,
    mtime: 0,
    rest: "",
    decoder: new StringDecoder("utf8"),
    start: null,
    game: { build: null, cacheDir: null, publicAddress: null },
    collector: null,
    blessed: { last: null, failedAt: null },
    party: { squad: null, players: null, changes: [] },
    refusals: { count: 0, first: 0, last: 0, open: null, before: "", details: [], loggingIn: false, loginBlocked: false, loginRefused: false, loginOkAt: null },
    agari: { spawned: {}, spot: null, since: 0, agent: null, agentAt: null, agentSince: 0, location: null, dungeon: null },
    mastery: { other: null, items: null },
    play: { lastAt: null, ended: false, runs: [], me: null, totems: [] },
    world: { inAt: null, outAt: null, away: false },
    inventory: { savedAt: null },
    trades: { out: [], collecting: null, confirm: null, invitedBy: null, openedAt: null },
    events: { acquired: new Map(), owner: new Map(), lastOwner: null },
  };
}

function learnAgari(a: Scan["agari"], spot: string, agent: string): void {
  if (a.dungeon && a.location) a.spawned[`Dungeon-${a.location}`] = `${a.dungeon}/${agent}`;
  else a.spawned[spot] = agent;
}

function feedAgari(a: Scan["agari"], line: string, away: boolean): void {
  const created = line.includes("OnAgentCreated") ? AGENT_RE.exec(line) : null;
  if (created) {
    a.agent = created[1]!;
    a.agentAt = TIME_RE.exec(line)?.[1] ?? null;
    a.agentSince = 0;
  } else if (a.agent !== null && ++a.agentSince > CREATED_WITHIN) {
    a.agent = null;
  }
  if (a.spot !== null) {
    if (created) {
      learnAgari(a, a.spot, created[1]!);
      a.spot = null;
      return;
    }
    if (++a.since > AGENT_WITHIN) a.spot = null;
  }
  if (line.includes("SetCurrentLocation: ")) {
    a.location = LOCATION_RE.exec(line)?.[1] ?? a.location;
  } else if (line.includes("STATS ENTER_LEVEL ")) {
    const m = ENTER_LEVEL_RE.exec(line);
    a.dungeon = m?.[2] ? m[1]! : null;
  } else if (away) {
    return;
  } else if (line.includes("Created agent at")) {
    const m = a.agent && a.agentAt === TIME_RE.exec(line)?.[1] ? AGARI_CREATED_RE.exec(line) : null;
    if (m) learnAgari(a, m[1]!, a.agent!);
  } else if (line.includes("Spawning sub-boss")) {
    const m = AGARI_SPAWN_RE.exec(line);
    if (m) {
      a.spot = m[1]!;
      a.since = 0;
    }
  }
}

// The game keeps pickups on the client and only writes them to DE's servers at
// "checkpoints" (Nightfold, Votives, area changes, a timer). It also reloads its
// own inventory from the servers after server-side changes. Either line means
// the server copy of the inventory may have changed since SFHelper last read it.
const INVENTORY_SAVE_RE = /CommitInventoryCheckpointToDB\(|SyncInventoryFromDB/;

function feedInventorySaves(x: Scan["inventory"], line: string, start: number): void {
  if (!line.includes("Inventory") || !INVENTORY_SAVE_RE.test(line)) return;
  const t = TIME_RE.exec(line);
  if (t) x.savedAt = start + Math.round(Number(t[1]) * 1000);
}

function feedMastery(x: Scan["mastery"], line: string): void {
  if (!line.includes("XP")) return;
  const o = OTHER_XP_RE.exec(line);
  if (o) {
    x.other = Number(o[1]);
    return;
  }
  const it = ITEM_XP_RE.exec(line);
  if (it && Number(it[1]) > 0) x.items = Number(it[1]);
}

// Whether a character is loaded: a login or any level entry puts the player in
// the world; dropping the online session, the main menu's first state (the login
// screen) or shutting down takes them out. A level entry after a disconnect (a
// squad or instance change) puts them back.
const WORLD_IN_RE = /MainMenu::LoginDone result=true|STATS ENTER_LEVEL /;
const WORLD_OUT_RE = /ClientImpl::Disconnect|MainMenu::SetCurrentState\(0\)|MainMenu::LoginDone result=false|Main Shutdown Initiated/;

function feedWorld(w: Scan["world"], line: string, start: number): void {
  const inside = WORLD_IN_RE.test(line);
  if (!inside && !WORLD_OUT_RE.test(line)) return;
  const t = TIME_RE.exec(line);
  if (!t) return;
  const at = start + Math.round(Number(t[1]) * 1000);
  if (inside) w.inAt = at;
  else w.outAt = at;
}

// Soulframe runs your own world on your own computer: the game connects to
// localhost for it, and to the host's address when you join someone else's
// world. Agari, the Collector and Blessed Meetings seen there belong to the
// host's world, not yours, so they're left out until you're back in your own.
// Moving to another world also drops what was going on in the last one.
const CONNECT_RE = /Client::Connect - (\S+)/;
const OWN_SERVER_RE = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d+$/;

function feedConnect(s: Scan, line: string): void {
  if (!line.includes("Client::Connect - ")) return;
  const server = CONNECT_RE.exec(line)?.[1];
  if (!server) return;
  s.world.away = !OWN_SERVER_RE.test(server);
  s.collector = null;
  s.blessed = { last: null, failedAt: null };
  s.agari.spot = null;
}

function feedPlay(p: Scan["play"], line: string, start: number): void {
  const t = TIME_RE.exec(line);
  if (!t) return;
  const at = start + Math.round(Number(t[1]) * 1000);
  p.lastAt = at;
  if (line.includes(" as Envoy")) {
    // The first Envoy the log names is the player's own; squadmates come later.
    p.me ??= LOCAL_ENVOY_RE.exec(line)?.[1] ?? null;
    return;
  }
  if (line.includes("giving mote ")) {
    const g = PET_TOTEM_RE.exec(line);
    if (g && (!p.me || g[2] === p.me)) {
      let fp: { pol?: unknown; compat?: unknown; lvl?: unknown } = {};
      try {
        if (g[3]) fp = JSON.parse(g[3]) as typeof fp;
      } catch {
      }
      p.totems.push({
        at,
        type: g[1]!,
        pol: typeof fp.pol === "string" ? fp.pol : null,
        compat: typeof fp.compat === "string" ? fp.compat : null,
        lvl: typeof fp.lvl === "number" ? fp.lvl : null,
      });
      if (p.totems.length > MAX_TOTEMS) p.totems.shift();
    }
    return;
  }
  const enter = line.includes("STATS ENTER_LEVEL ");
  if (!enter && !line.includes("Main Shutdown Complete")) return;
  const last = p.runs[p.runs.length - 1];
  const inside = last && last.end === null ? last : null;
  const m = enter ? PROC_LEVEL_RE.exec(line) : null;
  if (m?.[2] && inside?.folder === m[1]) return;
  if (inside) inside.end = at;
  if (!enter) p.ended = true;
  else if (m?.[2]) {
    p.runs.push({ folder: m[1]!, level: m[2], start: at, end: null });
    if (p.runs.length > MAX_RUNS) p.runs.shift();
  }
}

function noteRefusal(r: Scan["refusals"], t: number): void {
  r.count += 1;
  if (!r.first) r.first = t;
  r.last = Math.max(r.last, t);
}

const EMAIL_RE = /[^\s@"'<>]+@[^\s@"'<>]+\.[A-Za-z]{2,}/g;
const logMessage = (line: string): string => (LOG_MESSAGE_RE.exec(line)?.[1] ?? line).replace(EMAIL_RE, "[email]").trim().slice(0, MAX_CONTEXT_CHARS);

function closeRefusal(r: Scan["refusals"], after: string | null): void {
  const o = r.open!;
  r.open = null;
  const at = o.at ?? o.logAt;
  noteRefusal(r, at);
  if (r.loggingIn && o.server && AKAMAI_RE.test(o.server)) r.loginBlocked = true;
  if (r.details.length < MAX_REFUSAL_DETAILS) r.details.push({ at, status: o.status, server: o.server, before: o.before, after });
}

function feedRefusals(r: Scan["refusals"], line: string, start: number): void {
  const http = line.includes("HTTP/1.");
  if (r.open) {
    if (!http && HTTP_HEADER_RE.test(line) && ++r.open.lines <= MAX_HEADER_LINES) {
      const d = line.includes("Date: ") ? HTTP_DATE_RE.exec(line) : null;
      if (d) r.open.at = Date.parse(d[1]!);
      const server = line.includes("Server: ") ? HTTP_SERVER_RE.exec(line) : null;
      if (server) r.open.server = server[1]!.trim().slice(0, MAX_CONTEXT_CHARS);
      return;
    }
    closeRefusal(r, http || !line.trim() ? null : logMessage(line));
  }
  const m = http ? REFUSED_RE.exec(line) : null;
  if (m) {
    const status = HTTP_STATUS_RE.exec(line)?.[1]?.trim() ?? "";
    r.open = { logAt: start + Math.round(Number(m[1]) * 1000), at: null, status, server: null, before: r.before, lines: 0 };
    r.before = logMessage(line);
    return;
  }
  if (line.trim() && !HTTP_HEADER_RE.test(line)) r.before = logMessage(line);
}

function feedLogin(r: Scan["refusals"], line: string, start: number): void {
  if (line.includes("Logging in as")) {
    r.loggingIn = true;
    r.loginBlocked = false;
    return;
  }
  const done = line.includes("LoginDone result=") ? LOGIN_DONE_RE.exec(line) : null;
  if (!done) return;
  r.loginRefused = done[1] === "false" && r.loggingIn && r.loginBlocked;
  r.loggingIn = false;
  const t = TIME_RE.exec(line);
  if (done[1] === "true" && t) r.loginOkAt = start + Math.round(Number(t[1]) * 1000);
}

function feedTrades(x: Scan["trades"], line: string, start: number): void {
  if (x.collecting) {
    x.collecting.push(line);
    if (!line.includes(", leftItem=") && x.collecting.length < 200) return;
    const m = CONFIRM_RE.exec(x.collecting.join("\n"));
    x.collecting = null;
    if (m) x.confirm = { partner: playerName(m[2]!), offered: itemLines(m[1]!), received: itemLines(m[3]!) };
    return;
  }
  if (line.includes("/SF/Interface/Trade.swf") && TRADE_WINDOW_RE.test(line)) {
    const t = TIME_RE.exec(line);
    if (t) x.openedAt = start + Math.round(Number(t[1]) * 1000);
    return;
  }
  if (!line.includes("Dialog::Create")) return;
  if (line.includes("You are offering:")) {
    x.collecting = [line.slice(line.indexOf("You are offering:"))];
  } else if (line.includes("description=The trade was successful!")) {
    const t = TIME_RE.exec(line);
    if (t) x.out.push({ at: start + Math.round(Number(t[1]) * 1000), ...(x.confirm ?? { partner: x.invitedBy, offered: [], received: [] }) });
    x.confirm = null;
    x.invitedBy = null;
  } else {
    const inv = INVITE_RE.exec(line);
    if (inv) x.invitedBy = playerName(inv[1]!);
  }
}

function pushTime(m: Map<string, number[]>, k: string, v: number): void {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}

function feedEvents(e: Scan["events"], line: string, start: number): void {
  if (line.includes("Set owner called")) {
    const m = OWNER_RE.exec(line);
    if (!m) return;
    const t = start + Math.round(Number(m[1]) * 1000);
    e.lastOwner = { t, leaf: m[2]! };
    pushTime(e.owner, m[2]!, t);
  } else if (line.includes("StoreItems/Weapons/") && line.includes("ResourceLoader")) {
    const m = ICON_RE.exec(line);
    if (!m || !e.lastOwner) return;
    const t = start + Math.round(Number(m[1]) * 1000);
    if (t - e.lastOwner.t <= ICON_AFTER_OWNER_S * 1000) {
      pushTime(e.acquired, e.lastOwner.leaf, t);
      e.lastOwner = null;
    }
  }
}

function feedGame(g: Scan["game"], line: string): void {
  if (g.build === null && line.includes("Build Label: ")) g.build = BUILD_RE.exec(line)?.[1] ?? null;
  else if (g.cacheDir === null && line.includes(" for cache blocks")) g.cacheDir = CACHE_DIR_RE.exec(line)?.[1] ?? null;
}

function feedCollector(s: Scan, line: string, start: number): void {
  const objective = line.includes("CollectorShipObjective.lua: ");
  if (!objective && !line.includes("MT_COLLECTOR")) return;
  const t = TIME_RE.exec(line);
  if (!t) return;
  const at = start + Math.round(Number(t[1]) * 1000);
  const c = s.collector;
  const sameArrival = !!c && c.ended === null && c.started === null && Math.abs(at - c.at) <= COLLECTOR_SAME_ARRIVAL_MS;
  if (!objective) {
    const m = COLLECTOR_RE.exec(line);
    if (!m) return;
    if (sameArrival && c!.x === null) {
      c!.x = Number(m[2]);
      c!.z = Number(m[4]);
    } else {
      s.collector = { at, x: Number(m[2]), z: Number(m[4]), started: null, ended: null };
    }
    return;
  }
  if (line.includes("OnPrimed: Collector primed")) {
    if (!sameArrival) s.collector = { at, x: null, z: null, started: null, ended: null };
    return;
  }
  if (!c) return;
  if (line.includes("Collector encounter started")) c.started ??= at;
  else if (COLLECTOR_GONE.some((text) => line.includes(text))) c.ended ??= at;
}

function feedBlessed(b: Scan["blessed"], line: string, start: number): void {
  const boon = line.includes("/BoonNPC/") ? BOON_NPC_RE.exec(line) : null;
  if (!boon && !line.includes("GodsAndGhost")) return;
  const t = TIME_RE.exec(line);
  const at = t ? start + Math.round(Number(t[1]) * 1000) : null;
  if (at === null) return;
  if (boon) {
    if (b.last && b.last.ancestor === null && at - b.last.at <= BOON_NPC_WITHIN_MS) b.last.ancestor = boon[1]!;
    return;
  }
  if (line.includes("GodsAndGhostENC: ")) {
    b.failedAt = at;
    if (b.last && b.last.ended === null) b.last.ended = at;
    return;
  }
  if (BLESSED_START_RE.test(line)) {
    const failed = b.failedAt !== null && at - b.failedAt <= BLESSED_FAILED_WITHIN_MS;
    const pos = BLESSED_POS_RE.exec(line);
    b.last = { at, ended: failed ? at : null, ancestor: null, x: pos ? Number(pos[1]) : null, z: pos ? Number(pos[3]) : null };
    return;
  }
  if (b.last && b.last.ended === null && BLESSED_END_RE.test(line)) b.last.ended = at;
}

function feedParty(p: Scan["party"], line: string, start: number): void {
  const sq = line.includes("squadCount=") ? SQUAD_RE.exec(line) : null;
  const pl = !sq && line.includes(" player") ? PLAYERS_RE.exec(line) : null;
  if (!sq && !pl) return;
  const t = TIME_RE.exec(line);
  if (!t) return;
  const squad = sq ? Number(sq[1]) : p.squad;
  const players = pl ? Number(pl[1] ?? pl[2]) : p.players;
  if (squad === p.squad && players === p.players) return;
  p.squad = squad;
  p.players = players;
  p.changes.push({ at: start + Math.round(Number(t[1]) * 1000), squad, players });
  if (p.changes.length > MAX_PARTY_CHANGES) p.changes.shift();
}

function feed(s: Scan, line: string): void {
  if (s.game.cacheDir === null) feedGame(s.game, line);
  if (line.includes("public address ")) s.game.publicAddress = PUBLIC_ADDRESS_RE.exec(line)?.[1] ?? s.game.publicAddress;
  feedConnect(s, line);
  feedAgari(s.agari, line, s.world.away);
  feedMastery(s.mastery, line);
  if (s.start === null) {
    const h = START_RE.exec(line);
    if (h) s.start = parseUtc(h[1]!);
    return;
  }
  feedRefusals(s.refusals, line, s.start);
  feedLogin(s.refusals, line, s.start);
  feedTrades(s.trades, line, s.start);
  feedInventorySaves(s.inventory, line, s.start);
  feedEvents(s.events, line, s.start);
  if (!s.world.away) {
    feedCollector(s, line, s.start);
    feedBlessed(s.blessed, line, s.start);
  }
  feedParty(s.party, line, s.start);
  feedPlay(s.play, line, s.start);
  feedWorld(s.world, line, s.start);
}

let scan: Scan | null = null;
let scanning: Promise<unknown> = Promise.resolve();

async function readNew(path: string): Promise<Scan | null> {
  let fh;
  try {
    fh = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const { size, mtimeMs } = await fh.stat();
    const headBuf = Buffer.alloc(Math.min(size, HEAD_BYTES));
    if (headBuf.length) await fh.read(headBuf, 0, headBuf.length, 0);
    const head = headBuf.toString("latin1");
    if (!scan || scan.path !== path || size < scan.offset || !head.startsWith(scan.head)) {
      const prev = scan;
      scan = newScan(path, head);
      if (prev?.path === path && prev.refusals.loginRefused) carryLoginRefusal(prev.refusals, scan.refusals);
    }
    const s = scan;
    s.mtime = mtimeMs;
    const buf = Buffer.allocUnsafe(Math.max(1, Math.min(CHUNK_BYTES, size - s.offset)));
    while (s.offset < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - s.offset), s.offset);
      if (!bytesRead) break;
      s.offset += bytesRead;
      const lines = (s.rest + s.decoder.write(buf.subarray(0, bytesRead))).split("\n");
      s.rest = lines.pop()!;
      for (const line of lines) feed(s, line.endsWith("\r") ? line.slice(0, -1) : line);
    }
    return s;
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

function scanLog(path: string): Promise<Scan | null> {
  const run = scanning.then(() => readNew(path));
  scanning = run.catch(() => undefined);
  return run;
}

async function currentScan(path?: string): Promise<Scan | null> {
  const log = path ?? (await findLog());
  return log ? scanLog(log) : null;
}

function totals(r: Scan["refusals"]): GameRefusals | null {
  let { count, first, last } = r;
  if (r.open) {
    const at = r.open.at ?? r.open.logAt;
    count += 1;
    if (!first) first = at;
    last = Math.max(last, at);
  }
  return count ? { count, first, last, loginRefused: r.loginRefused } : null;
}

function carryLoginRefusal(from: Scan["refusals"], to: Scan["refusals"]): void {
  const t = totals(from);
  if (!t) return;
  to.count = t.count;
  to.first = t.first;
  to.last = t.last;
  to.loginRefused = true;
}

export async function gameLoggedInAt(path?: string): Promise<number | null> {
  const s = await currentScan(path);
  return s?.refusals.loginOkAt ?? null;
}

export async function partyAround(at: number, windowMs: number, path?: string): Promise<PartyAround | null> {
  const s = await currentScan(path);
  if (!s) return null;
  let state: PartyState = { squad: null, players: null };
  const most: PartyState = { squad: null, players: null };
  const bump = (p: PartyState) => {
    if (p.squad !== null) most.squad = Math.max(most.squad ?? 0, p.squad);
    if (p.players !== null) most.players = Math.max(most.players ?? 0, p.players);
  };
  let inWindow = false;
  for (const c of s.party.changes) {
    if (c.at > at) break;
    if (c.at >= at - windowMs) {
      if (!inWindow) bump(state);
      inWindow = true;
      bump(c);
    }
    state = { squad: c.squad, players: c.players };
  }
  bump(state);
  return { atRefusal: state, most };
}

export async function gameRefusals(path?: string): Promise<GameRefusals | null> {
  const s = await currentScan(path);
  return s ? totals(s.refusals) : null;
}

export async function refusalDetails(path?: string): Promise<RefusalDetail[]> {
  const s = await currentScan(path);
  return s ? [...s.refusals.details] : [];
}

export async function gameBeingRefused(now = Date.now(), path?: string): Promise<GameRefusals | null> {
  const r = await gameRefusals(path);
  return r && (r.loginRefused || now - r.last < STILL_REFUSED_MS) ? r : null;
}

export function gameRefusedMessage(r: GameRefusals): string {
  const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return r.loginRefused
    ? `Soulframe's servers refused your game's login (last try at ${clock(r.last)}), so SFHelper is waiting until the game logs in.`
    : `Soulframe's servers are refusing your game's requests (since ${clock(r.first)}), so SFHelper is waiting.`;
}

export async function loggedAgari(path?: string): Promise<Record<string, string>> {
  const s = await currentScan(path);
  return s ? { ...s.agari.spawned } : {};
}

export interface LoggedGame {
  log: string;
  build: string | null;
  cacheDir: string | null;
  publicAddress: string | null;
}

export async function loggedGame(path?: string): Promise<LoggedGame | null> {
  const s = await currentScan(path);
  return s ? { log: s.path, build: s.game.build, cacheDir: s.game.cacheDir, publicAddress: s.game.publicAddress } : null;
}

export async function loggedCollector(path?: string): Promise<LoggedCollector | null> {
  const s = await currentScan(path);
  return s?.collector ? { ...s.collector, logAt: s.mtime } : null;
}

export async function loggedBlessed(path?: string): Promise<LoggedBlessed | null> {
  const s = await currentScan(path);
  return s?.blessed.last ? { ...s.blessed.last, logAt: s.mtime } : null;
}

export async function loggedMastery(path?: string): Promise<LoggedMastery | null> {
  const s = await currentScan(path);
  return s && s.mastery.other !== null ? { other: s.mastery.other, items: s.mastery.items } : null;
}

// The game run this log belongs to: when it started, when it last wrote a line,
// whether it has shut down, the dungeons entered so far, when the game last
// saved the inventory and the Totems animals gave the player.
// Whether the player has a character loaded in the current game run: true or
// false from the game's log, null when there is no log to tell.
export async function gameInWorld(path?: string): Promise<boolean | null> {
  const s = await currentScan(path);
  if (!s || s.start === null) return null;
  const { inAt, outAt } = s.world;
  return inAt !== null && (outAt === null || inAt >= outAt);
}

export async function loggedSession(path?: string): Promise<LoggedSession | null> {
  const s = await currentScan(path);
  if (!s || s.start === null) return null;
  return {
    start: s.start,
    lastAt: s.play.lastAt ?? s.start,
    loginAt: s.refusals.loginOkAt,
    ended: s.play.ended,
    runs: s.play.runs.map((r) => ({ ...r })),
    savedAt: s.inventory.savedAt,
    totems: s.play.totems.map((t) => ({ ...t })),
  };
}

export async function logTrades(path?: string): Promise<LoggedTrade[]> {
  const s = await currentScan(path);
  return s ? [...s.trades.out] : [];
}

// When the game last saved (or reloaded) the inventory on DE's servers, as epoch ms.
export async function loggedInventorySave(path?: string): Promise<number | null> {
  const s = await currentScan(path);
  return s?.inventory.savedAt ?? null;
}

export async function loggedTradeOpened(path?: string): Promise<number | null> {
  const s = await currentScan(path);
  return s?.trades.openedAt ?? null;
}

export function objectIdTime(id: string | null | undefined): number | null {
  if (!id || !/^[0-9a-f]{24}$/i.test(id)) return null;
  const secs = parseInt(id.slice(0, 8), 16);
  return secs > 0 ? secs * 1000 : null;
}

export interface TimedWeapon {
  id: string;
  key: string;
}

export async function logPickupTimes(
  weapons: TimedWeapon[],
  taken: Map<string, Set<number>> = new Map(),
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const wanted = weapons
    .map((w) => ({ ...w, leaf: w.key.split("/").pop()!, synced: objectIdTime(w.id) }))
    .filter((w): w is typeof w & { synced: number } => w.synced !== null)
    .sort((a, b) => a.synced - b.synced);
  if (!wanted.length) return out;

  const s = await currentScan();
  if (!s || s.start === null) return out;
  const ev = { start: s.start, acquired: s.events.acquired, owner: s.events.owner };

  const used = (leaf: string) => {
    let s = taken.get(leaf);
    if (!s) taken.set(leaf, (s = new Set()));
    return s;
  };
  const pick = (times: number[] | undefined, leaf: string, synced: number): number | null => {
    if (!times) return null;
    const u = used(leaf);
    for (let i = times.length - 1; i >= 0; i--) {
      const t = times[i]!;
      if (t > synced + SKEW_MS) continue;
      if (t < synced - MAX_SYNC_LAG_MS) break;
      if (!u.has(t) && ![...u].some((x) => x >= t && x - t <= ICON_AFTER_OWNER_S * 1000)) return t;
    }
    return null;
  };

  for (const w of wanted) {
    if (w.synced + SKEW_MS < ev.start) continue;
    const t = pick(ev.acquired.get(w.leaf), w.leaf, w.synced) ?? pick(ev.owner.get(w.leaf), w.leaf, w.synced);
    if (t === null) continue;
    used(w.leaf).add(t);
    out.set(w.id, t);
  }
  return out;
}
