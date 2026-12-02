import { describe, expect, it } from "vitest";
import { appendFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gameInWorld, gameRefusals, loggedAgari, loggedBlessed, loggedCollector, loggedInventorySave, loggedMastery, loggedTradeOpened, logTrades } from "../src/server/gameLog";

const HEADER = "0.043 Sys [Diag]: Current time: Sat Oct 31 13:00:03 2026 [UTC: Sat Oct 31 17:00:03 2026]\n";
const START = Date.UTC(2026, 9, 31, 17, 0, 3);

describe("reading the game log as it grows", () => {
  it("picks up new lines, waits for an unfinished one, and starts over for a new session", async () => {
    const log = join(await mkdtemp(join(tmpdir(), "sfh-log-")), "EE.log");
    await writeFile(log, `${HEADER}10.000 Sys [Info]: Player has 195400 (item based) XP\n`);
    expect(await loggedMastery(log)).toBeNull();

    await appendFile(log, "11.000 Sys [Info]: Total calculated MissionProgressXP is 180000\n12.000 Script [Info]: SubBossEncounter.lua: [Hint0-StoneHengeA] Spawning sub-boss\n12.001 AI [Info]: OnAgentCreated /Npc/RangedHunterBowSub");
    expect(await loggedMastery(log)).toEqual({ other: 180000, items: 195400 });
    expect(await loggedAgari(log)).toEqual({});

    await appendFile(log, "BossAgent52 Live 24\n");
    expect(await loggedAgari(log)).toEqual({ StoneHengeA: "RangedHunterBowSubBossAgent" });

    await writeFile(log, `${HEADER.replace("13:00:03", "14:00:03").replace("17:00:03", "18:00:03")}1.000 Sys [Info]: nothing yet\n`);
    expect(await loggedMastery(log)).toBeNull();
    expect(await loggedAgari(log)).toEqual({});
  });

  it("finds a trade spread over several lines", async () => {
    const log = join(await mkdtemp(join(tmpdir(), "sfh-log-")), "EE.log");
    await writeFile(
      log,
      [
        HEADER.trimEnd(),
        "95.250 Sys [Info]: Created /SF/Interface/Trade.swf",
        "98.100 Input [Info]: Subscribing for /SF/Interface/Trade.swf with input filter /EE/Types/Input/MenuInputFilter",
        "100.000 Script [Info]: Dialog::Create: You are offering:",
        "Rhapsodic Chordstone x2",
        "and will receive from Envoy1 the following:",
        "Faer Lampyrite x50, leftItem=",
        "101.500 Script [Info]: Dialog::Create: description=The trade was successful!",
        "102.000 Net [Info]: HTTP/1.1 429 Too Many Requests",
        "",
      ].join("\n"),
    );
    expect(await logTrades(log)).toEqual([
      { at: START + 101_500, partner: "Envoy1", offered: ["Rhapsodic Chordstone x2"], received: ["Faer Lampyrite x50"] },
    ]);
    expect(await gameRefusals(log)).toEqual({ count: 1, first: START + 102_000, last: START + 102_000, loginRefused: false });
    expect(await loggedTradeOpened(log)).toBe(START + 98_100);
  });

  it("keeps just the item name when the game marks up a Totem's rank", async () => {
    const log = join(await mkdtemp(join(tmpdir(), "sfh-log-")), "EE.log");
    const stars = "\u200b<RANK_STAR_ICON><RANK_STAR_ICON><RANK_STAR_ICON>";
    await writeFile(
      log,
      [
        HEADER.trimEnd(),
        "100.000 Script [Info]: Dialog::Create: You are offering:",
        "Rhapsodic Chordstone x14",
        "and will receive from Envoy1 the following:",
        `Hare Harms ${stars}`,
        `Quick Drey ${stars}, leftItem=`,
        "101.500 Script [Info]: Dialog::Create: description=The trade was successful!",
        "",
      ].join("\n"),
    );
    expect(await logTrades(log)).toEqual([
      { at: START + 101_500, partner: "Envoy1", offered: ["Rhapsodic Chordstone x14"], received: ["Hare Harms", "Quick Drey"] },
    ]);
  });

  it("notes when the game last saved the inventory to the servers", async () => {
    const log = join(await mkdtemp(join(tmpdir(), "sfh-log-")), "EE.log");
    await writeFile(log, `${HEADER}449.662 Sys [Info]: CommitInventoryCheckpointToDB(0, 0, 0, )\n449.662 Sys [Info]: Checkpoint source: /SF/Scripts/NightFold.lua::NightfoldActivate(0)\n`);
    expect(await loggedInventorySave(log)).toBe(START + 449_662);
    await appendFile(log, "449.798 Sys [Info]: SyncInventoryFromDB\n");
    expect(await loggedInventorySave(log)).toBe(START + 449_798);
  });

  it("knows when a character is loaded: after login or a level entry, not at the menu, after a disconnect or a shutdown", async () => {
    const log = join(await mkdtemp(join(tmpdir(), "sfh-log-")), "EE.log");
    const step = async (line: string) => {
      await appendFile(log, `${line}\n`);
      return gameInWorld(log);
    };
    await writeFile(log, HEADER);
    expect(await step("21.635 Script [Info]: MainMenu.lua: MainMenu::SetCurrentState(0)")).toBe(false);
    expect(await step("32.886 Script [Info]: MainMenu.lua: MainMenu::LoginDone result=true")).toBe(true);
    expect(await step("33.513 Script [Info]: MainMenu.lua: MainMenu::SetCurrentState(5)")).toBe(true);
    expect(await step("900.000 Game [Info]: ClientImpl::Disconnect")).toBe(false);
    expect(await step("905.000 Script [Info]: ProcLevelSetup.lua: STATS ENTER_LEVEL /SF/Levels/Procs/MidrathProc")).toBe(true);
    expect(await step("2154.859 Sys [Info]: Main Shutdown Initiated.")).toBe(false);
  });

  it("leaves out Agari, the Collector and Blessed Meetings in someone else's world", async () => {
    const agari = (t: number, spot: string, agent: string) => [
      `${t}.000 Script [Info]: SubBossEncounter.lua: [CombatEncounterHint0-${spot}] Spawning sub-boss`,
      `${t}.001 AI [Info]: OnAgentCreated /Npc/${agent}12 Live 24`,
    ];
    const collector = (t: number) => `${t}.000 AI [Info]: ENCMGR: PrimeMissionOnHint [/Layer0/Layer181/CollectorEncounterHint18] at pos [(880.326, -54.9589, -28.7015, 0)] missionTag MT_COLLECTOR`;
    const blessed = (t: number) => `${t}.000 AI [Info]: ENCMGR: Encounter /SF/Types/Game/Encounters/Ambient/Dynamic/DynamicGodsAndGhostEncounter started at /DynamicRandomEncounterHint2485 at pos [(673.222, -71.3, -731.801, 0)]`;
    const write = async (lines: string[]) => {
      const log = join(await mkdtemp(join(tmpdir(), "sfh-log-")), "EE.log");
      await writeFile(log, `${HEADER}${lines.join("\n")}\n`);
      return log;
    };

    const own = ["7.206 Sys [Info]: Client::Connect - localhost:4960", ...agari(100, "StoneHengeA", "RangedHunterBowSubBossAgent")];
    const away = ["3901.212 Sys [Info]: Client::Connect - 203.0.113.7:4960", ...agari(3920, "PSStoneMockery", "StoneMockerySubBossAgent"), collector(3930), blessed(3940)];
    const visiting = await write([...own, ...away]);
    expect(await loggedAgari(visiting)).toEqual({ StoneHengeA: "RangedHunterBowSubBossAgent" });
    expect(await loggedCollector(visiting)).toBeNull();
    expect(await loggedBlessed(visiting)).toBeNull();

    const leftOwn = await write([...own, collector(200), blessed(210), ...away]);
    expect(await loggedCollector(leftOwn)).toBeNull();
    expect(await loggedBlessed(leftOwn)).toBeNull();

    const back = await write([...own, ...away, "3974.835 Sys [Info]: Client::Connect - localhost:4960", collector(4000), blessed(4010)]);
    expect(await loggedCollector(back)).toMatchObject({ at: START + 4_000_000, started: null, ended: null });
    expect(await loggedBlessed(back)).toMatchObject({ at: START + 4_010_000, ended: null });
  });
});
