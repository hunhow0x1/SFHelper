import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeJoinery, fableVirtues, parseBuilds, virtuePoints } from "../src/server/loadouts";
import { matchArmourStem } from "../src/gamedata/armour";

const K = "/SF/Types/Items/Kintsugi/Weapons/";

describe("Joinery tiers", () => {
  it("decodes Blessed, Twice and Thrice Blessed per Joinery family", () => {
    const d = (code: string) => {
      const j = decodeJoinery(K + code)!;
      return [j.name, j.tier, j.virtue, j.pips];
    };
    expect(d("KintsugiUpgradeMeleeC")).toEqual(["Verite", "Blessed", "Courage", 1]);
    expect(d("KintsugiUpgradeDefenseUC")).toEqual(["Gildaur", "Blessed", "Spirit", 1]);
    expect(d("KintsugiUpgradeMeleeR")).toEqual(["Verite", "Blessed", "Grace", 1]);
    expect(d("KintsugiUpgradeMeleeSRG")).toEqual(["Verite", "Twice Blessed", "Grace", 2]);
    expect(d("KintsugiUpgradeRangedSRCTwo")).toEqual(["Quicksilver", "Twice Blessed", "Courage", 2]);
    expect(d("KintsugiUpgradeRangedSRC")).toEqual(["Quicksilver", "Thrice Blessed", "Courage", 3]);
    expect(d("KintsugiWeaponUpgradeCasterFeySRS")).toEqual(["Feybalt", "Thrice Blessed", "Spirit", 3]);
    expect(d("KintsugiUpgradeDefenseSRG")).toEqual(["Gildaur", "Thrice Blessed", "Grace", 3]);
  });

  it("leaves obsolete reforges without a tier", () => {
    const j = decodeJoinery("/SF/Types/Items/Kintsugi/KintsugiUpgradeD")!;
    expect([j.name, j.tier, j.virtue]).toEqual([null, null, null]);
    expect(decodeJoinery(undefined)).toBeNull();
  });
});

describe("loadout Virtues", () => {
  it("splits 16 + Envoy Rank points by the preset's shares, rounded as the Arsenal does", () => {
    expect(virtuePoints(0.25882354, 0.21960784, 17)).toEqual({ Courage: 18, Spirit: 8, Grace: 7 });
    expect(virtuePoints(0.21568628, 0, 17)).toEqual({ Courage: 25, Spirit: 7, Grace: 1 });
    expect(virtuePoints(0.7647059, 0.10196079, 17)).toEqual({ Courage: 5, Spirit: 24, Grace: 4 });
    expect(virtuePoints(0.16862746, 0.16862746, 17)).toEqual({ Courage: 21, Spirit: 6, Grace: 6 });
    expect(virtuePoints(0.44313726, 0.10980392, 17)).toEqual({ Courage: 15, Spirit: 14, Grace: 4 });
    expect(virtuePoints(0.16078432, 0.4627451, 17)).toEqual({ Courage: 12, Spirit: 5, Grace: 16 });
    expect(virtuePoints(0.16862746, 0.66666669, 17)).toEqual({ Courage: 5, Spirit: 6, Grace: 22 });
    expect(virtuePoints(0, 1, 0)).toEqual({ Courage: 1, Spirit: 1, Grace: 14 });
    expect(virtuePoints(1, 0, 0)).toEqual({ Courage: 1, Spirit: 14, Grace: 1 });
    expect(virtuePoints(0, 0, 0)).toEqual({ Courage: 14, Spirit: 1, Grace: 1 });
  });

  it("is null without a stored allocation", () => {
    expect(virtuePoints(undefined, undefined, 17)).toBeNull();
    expect(virtuePoints(0.3, 0.3, undefined)).toBeNull();
  });

  it("counts Fable choices", () => {
    expect(
      fableVirtues({ BonusAttributes: [{ key: "OrengallQuest", value: "AT_COURAGE" }, { key: "BromiusQuest", value: "AT_COURAGE" }] }),
    ).toEqual({ Courage: 2, Spirit: 0, Grace: 0 });
  });
});

describe("loadout weapons", () => {
  it("keeps each rune's level next to it, and each Totem's Virtue and grip", () => {
    const oid = (n: number) => ({ $oid: n.toString(16).padStart(24, "0") });
    const id = (n: number) => oid(n).$oid;
    const raw = {
      Upgrades: [
        { ItemType: "/SF/Upgrades/Runes/Weapon/Magiks/CasterHealingProjectileRune", ItemId: oid(1), UpgradeFingerprint: '{"lvl":2}' },
        { ItemType: "/SF/Upgrades/Totems/Bear/BearTotem", ItemId: oid(2), UpgradeFingerprint: '{"lvl":3,"pol":"AP_SPIRIT","compat":"/SF/Upgrades/Techniques/PolearmSkillTree"}' },
      ],
      Melee: [{ ItemType: "/SF/Weapons/Melee/OneHand/OdeStaffCaster/OdeStaffCasterRangedMeleeWeapon", ItemId: oid(10), Configs: [{ Upgrades: [id(1), id(2)] }] }],
      LoadOutPresets: { NORMAL: [{ n: "Oscelda", m: { ItemId: oid(10), mod: 0 } }] },
    };
    const [b] = parseBuilds(raw);
    expect(b!.melee).toMatchObject({
      runes: ["/SF/Upgrades/Runes/Weapon/Magiks/CasterHealingProjectileRune"],
      runeLevels: [2],
      totems: [{ type: "/SF/Upgrades/Totems/Bear/BearTotem", rank: 4, slot: 1, virtue: "Spirit", grip: "Polearm" }],
    });
  });
});

describe("Pact Arts", () => {
  it("names each Pact's skill tree, so its own passives show before any are unlocked", () => {
    const oid = (n: number) => ({ $oid: n.toString(16).padStart(24, "0") });
    const raw = {
      Suits: [
        { ItemType: "/SF/Souls/OdeHunter/OdeHunterSoul", ItemId: oid(1) },
        { ItemType: "/SF/Souls/Default/PothiaSoul", ItemId: oid(2) },
      ],
      SkillTrees: [{
        ItemType: "/SF/Upgrades/Techniques/Pacts/OdeHunter/OdeHunterPactSkillTree",
        Skills: [{ ItemType: "/SF/Upgrades/Techniques/Pacts/Fey/CourageVirtueUpgradeSkill", Level: 0 }],
      }],
      LoadOutPresets: { NORMAL: [{ n: "Shrike", s: { ItemId: oid(1) } }, { n: "Pothia", s: { ItemId: oid(2) } }] },
    };
    const [shrike, pothia] = parseBuilds(raw);
    expect(shrike!.soul).toMatchObject({ artTree: "OdeHunterPactSkillTree", arts: { "Fey/CourageVirtueUpgradeSkill": 0 } });
    expect(pothia!.soul).toMatchObject({ artTree: "FeyChampionPactSkillTree", arts: null });
  });

  it("gives every Pact tree in the Pact Arts data one passive of each kind", () => {
    const arts = JSON.parse(readFileSync(join(__dirname, "../src/server/public/pactarts.json"), "utf8")) as Record<string, { slot: string; tree?: string }>;
    const byTree = new Map<string, string[]>();
    for (const a of Object.values(arts)) {
      if (!a.slot.startsWith("passive")) continue;
      expect(a.tree).toBeTruthy();
      byTree.set(a.tree!, [...(byTree.get(a.tree!) ?? []), a.slot].sort());
    }
    expect(byTree.get("OdeHunterPactSkillTree")).toEqual(["passiveA", "passiveB"]);
    for (const slots of byTree.values()) expect(slots).toEqual(["passiveA", "passiveB"]);
  });

  it("calls every Pact Art what the game calls it", () => {
    const read = (name: string) => JSON.parse(readFileSync(join(__dirname, "../src/server/public", name), "utf8")) as Record<string, { name: string }>;
    const texts = read("pactarttext.json");
    expect(Object.values(read("pactarts.json")).map((a) => a.name).filter((n) => !(n in texts))).toEqual([]);
  });
});

describe("loadout armour", () => {
  it("reads each loadout's Helm, Cuirass, Leggings and Talisman from its Pact's appearance", () => {
    const oid = (n: number) => ({ $oid: n.toString(16).padStart(24, "0") });
    const id = (n: number) => oid(n).$oid;
    const raw = {
      WeaponSkins: [
        { ItemType: "/SF/Upgrades/Skins/Helmets/MendicantKingHelmet", ItemId: oid(1) },
        { ItemType: "/SF/Upgrades/Skins/Body/MendicantKingBody", ItemId: oid(2) },
        { ItemType: "/SF/Upgrades/Skins/Totem/PrimordialTotem", ItemId: oid(3) },
      ],
      Suits: [{
        ItemType: "/SF/Souls/Fencer/FencerSoul",
        ItemId: oid(10),
        Configs: [{ Skins: [] }, { Skins: [id(1), "", id(2), "/SF/Upgrades/Skins/Legs/StarterLegs", "/SF/Upgrades/Skins/Hair/FemaleShortHairA", id(3)] }],
      }],
      LoadOutPresets: { NORMAL: [{ n: "Duelo", s: { ItemId: oid(10), mod: 0, cus: 1 } }] },
    };
    const [b] = parseBuilds(raw);
    expect(b!.armour).toEqual({
      helm: "/SF/Upgrades/Skins/Helmets/MendicantKingHelmet",
      cuirass: "/SF/Upgrades/Skins/Body/MendicantKingBody",
      leggings: "/SF/Upgrades/Skins/Legs/StarterLegs",
    });
    expect(b!.talisman).toBe("/SF/Upgrades/Skins/Totem/PrimordialTotem");
  });


  it("matches armour leaves to their names despite DE's naming differences", () => {
    const stems = ["ForgetFireBody", "ForgetFireBodyAlt", "CircadeHelm", "TuvalkaneLegs", "TuvalkanetBody", "ThawTideSinecureHelmet", "BromiusHelmet", "NoHelmet", "WazzardBody"];
    expect(matchArmourStem("ForgetFireAltBody", "Body", stems)).toBe("ForgetFireBodyAlt");
    expect(matchArmourStem("CircadeHelmet", "Helmets", stems)).toBe("CircadeHelm");
    expect(matchArmourStem("TuvalkanelLegs", "Legs", stems)).toBe("TuvalkaneLegs");
    expect(matchArmourStem("TuvalkaneBody", "Body", stems)).toBe("TuvalkanetBody");
    expect(matchArmourStem("ThawtideHelmet", "Helmets", stems)).toBe("ThawTideSinecureHelmet");
    expect(matchArmourStem("BromiusClosedHelmet", "Helmets", stems)).toBe("BromiusHelmet");
    expect(matchArmourStem("BaseHelmetVisionNoHair", "Helmets", stems)).toBeNull();
    expect(matchArmourStem("GrandfatherBody", "Body", stems)).toBeNull();
  });
});
