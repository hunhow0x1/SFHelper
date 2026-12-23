// Turns the installed game's own files into the JSON the dashboard reads.
// Three inputs: the language dictionary (text key -> string), the type tree
// (type path -> parent) and the package texts (one property-text record per type,
// in the order of the type table, but without the type's path). Most of the work
// is matching a record to its type: by TypeName in store items, by LocalizeTag +
// Icon pairs, or by the order records appear in a folder. Each match is checked,
// and a builder returns nothing rather than guess when the check fails.

import { matchArmourStem } from "./armour";
import type { Dict, TypeTree } from "./formats";
import { isGear } from "../server/upgradeItems";

// Keeps entries the current game no longer has, so history recorded under
// old types (retired enemies, removed items) still gets a name.
export function withRetired(fresh: Record<string, string>, previous: Record<string, string> | undefined): Record<string, string> {
  if (!previous) return fresh;
  const out = { ...fresh };
  for (const [key, value] of Object.entries(previous)) if (!(key in out)) out[key] = value;
  return out;
}

export interface NameData {
  items: Record<string, string>;
  factions: Record<string, string>;
  factionTokens: Record<string, string>;
  currencies: Record<string, string>;
  pets: PetText;
  crafting: Record<string, string>;
  founders: string[];
}

// Weapons and Pacts sold only in the Founder packs (store packages marked
// "founders"); the Hide Founder's items switch uses this list.
export function buildFounderItems(texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts) {
    if (!/^MarketSubcategoryOverride=founders$/m.test(t)) continue;
    const parts = t.split(/^PackageComponents=\{$/m)[1];
    if (!parts) continue;
    for (const [, type] of parts.matchAll(/^TypeName=(\S+)$/gm)) {
      if (type!.startsWith("/SF/StoreItems/")) out.add(type!.replace("/SF/StoreItems/", "/SF/"));
    }
  }
  return [...out].sort();
}

export function factionIconPaths(texts: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of texts) {
    const stem = /^SyndicateName=\/SF\/Language\/Syndicates\/(\w+)Name$/m.exec(t)?.[1];
    const icon = /^IconTexture=(\S+\.png)$/m.exec(t)?.[1];
    const tag = stem ? `${stem}Syndicate` : null;
    if (tag && icon && FACTION_TAGS.includes(tag) && !out[tag]) out[tag] = icon;
  }
  return sortedKeys(out);
}

const CRAFTING_LABELS: Record<string, string> = {
  readyToClaim: "Foundry_ReadyToClaimHeader",
  inProgress: "Foundry_InProgressHeader",
  nothingToClaim: "NothingToClaim",
  curingTime: "Foundry_CuringTimeTitle",
  temperStruck: "AspectCrafted",
  chooseTemper: "Foundry_CraftSelectAspectTitle",
  temperLearned: "AspectLearned",
  temperNotLearned: "AspectNotLearned",
};

export function buildCraftingText(dict: Dict): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [label, key] of Object.entries(CRAFTING_LABELS)) {
    const text = dict[`/SF/Language/Crafting/${key}`];
    if (usable(text)) out[label] = text.trim();
  }
  return out;
}

export interface PetText {
  names: Record<string, string>;
  temperaments: Record<string, string>;
  stats: Record<string, string>;
  labels: Record<string, string>;
  // restPerHour and summonAt are shares of the pup's full Energy (0.2 = 20%).
  limits: { training: number; skill: number; meals: number; snacks: number; energy: number; restPerHour?: number; summonAt?: number } | null;
}

const PET_LABELS: Record<string, string> = {
  temperament: "PetStat_Temperament",
  training: "PetStat_Maturity",
  trainingComplete: "PetStat_MaxMaturity",
  bond: "PetStat_Bond",
  energy: "PetStat_Energy",
};

export function buildPetText(dict: Dict, texts: string[]): PetText {
  const pick = (key: string) => (usable(dict[key]) ? dict[key]!.trim() : undefined);
  const names: Record<string, string> = {};
  const temperaments: Record<string, string> = {};
  const stats: Record<string, string> = {};
  const labels: Record<string, string> = {};
  let limits: PetText["limits"] = null;
  for (const t of texts) {
    const defaults = /^DefaultPetStats=\{\n([\s\S]*?)\n\}/m.exec(t)?.[1];
    const tag = defaults ? field(defaults, "Name") : undefined;
    const name = tag ? pick(tag) : undefined;
    if (tag && name) names[tag] = name;
    const training = Number(field(t, "MaxMaturity"));
    if (!limits && training > 0) {
      const skill = Math.max(...["Guard", "Speed", "Stamina", "Search", "Support"].map((s) => Number(field(t, `Max${s}Skill`)) || 0));
      limits = {
        training,
        skill,
        meals: Number(field(t, "MaxMealsToBeOverfed")) || 0,
        snacks: Number(field(t, "SnackOverfed")) || 0,
        energy: Number(field(t, "MaxEnergy")) || 0,
      };
      const share = (key: string) => Number(Number(field(t, key)).toFixed(4)) || 0;
      const restPerHour = share("RestingEnergyRatePercentPerHour");
      const summonAt = share("EnergyNeedsRestThresholdPercent");
      if (restPerHour > 0) limits.restPerHour = restPerHour;
      if (summonAt > 0) limits.summonAt = summonAt;
    }
  }
  for (const key of Object.keys(dict)) {
    const temper = /^\/SF\/Language\/Pets\/PetTemperment_(\w+)$/.exec(key)?.[1];
    if (temper && pick(key)) temperaments[`TEMPERMENT_${temper.toUpperCase()}`] = pick(key)!;
    const stat = /^\/SF\/Language\/Pets\/PetStat_(Guard|Speed|Stamina|Search|Support)$/.exec(key)?.[1];
    if (stat && pick(key)) stats[stat] = pick(key)!;
  }
  for (const [label, key] of Object.entries(PET_LABELS)) {
    const text = pick(`/SF/Language/Pets/${key}`);
    if (text) labels[label] = text;
  }
  return { names: sortedKeys(names), temperaments: sortedKeys(temperaments), stats, labels, limits };
}

const usable = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && !v.startsWith("[PH]") && v !== "???";
const leafOf = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
const field = (t: string, key: string): string | undefined => new RegExp(`^${key}=(.*)$`, "m").exec(t)?.[1];
export const sortedKeys = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

const FACTION_TAGS = ["ChampionSyndicate", "FeySyndicate", "OdeSyndicate", "SilentRoseSyndicate"];
const CURRENCY_FIELDS: Record<string, string> = {
  RegularCredits: "/SF/Language/Currency/CurrencyName",
  PremiumCredits: "/SF/Language/Currency/PremiumCurrencyName",
  PremiumCreditsFree: "/SF/Language/Currency/PremiumCurrencyName",
  FusionPoints: "/SF/Language/Currency/CurrencyMoteDustName",
};

function weaponAliases(stem: string): Set<string> {
  const out = new Set<string>();
  if (stem.endsWith("RangedMelee")) out.add(stem + "Weapon");
  if (stem.endsWith("Weapon") && !stem.endsWith("MeleeWeapon")) {
    const base = stem.slice(0, -"Weapon".length);
    out.add(base + "MeleeWeapon");
    out.add(base + "RangedMeleeWeapon");
  }
  if (stem.includes("Sword")) out.add(stem.replaceAll("Sword", "Swords"));
  return out;
}

const ANCESTOR_RE = /^\/SF\/Types\/Npcs\/BoonNPC\/(\w+)BoonNpc$/;
const NPC_NAME_RE = /^_npcName=(\S+)$/m;

function ancestorName(dict: Dict, texts: string[], stem: string): string | undefined {
  const own = dict[`/SF/Language/Characters/${stem}`];
  if (own) return own;
  const key = texts.find((t) => t.includes(`\n_npcTag=${stem}Npc\n`) || t.endsWith(`\n_npcTag=${stem}Npc`))?.match(NPC_NAME_RE)?.[1];
  return key ? dict[key] : undefined;
}

// Item display names, keyed by type leaf (runes by full type path). Text keys
// mostly follow "<Leaf>Name"; weapons, Pacts and armour need aliases because
// their type names drift from their text keys.
export function buildNames(dict: Dict, tree: TypeTree, texts: string[] = []): NameData {
  const factions: Record<string, string> = {};
  const factionTokens: Record<string, string> = {};
  for (const tag of FACTION_TAGS) {
    const name = dict[`/SF/Language/Syndicates/${tag.replace(/Syndicate$/, "")}Name`];
    if (name) factions[tag] = name;
    const token = dict[`/SF/Language/Syndicates/${tag}RepTokenName`];
    if (token) factionTokens[tag] = token;
  }
  const currencies: Record<string, string> = {};
  for (const [f, key] of Object.entries(CURRENCY_FIELDS)) {
    if (dict[key]) currencies[f] = dict[key];
  }
  const overrides: Record<string, string | undefined> = {
    FennJotarSwordMeleeWeapon: dict["/SF/Language/Weapons/FennJotarMeleeWeaponName"],
    WolfSoul: dict["/SF/Language/Pacts/OrengalName"],
    StagSoul: dict["/SF/Language/Pacts/GarrenName"],
    SecondaryOdeSawDaggerMeleeWeapon: dict["/SF/Language/Weapons/OdeSecondarySawSwordMeleeWeaponName"],
    HealRip: dict["/SF/Language/Motes/HealAoeRipName"],
    IronIngot: dict["/SF/Language/Materials/IronIgotName"],
  };

  const items: Record<string, string> = {};
  const setAlias = (key: string, value: string | undefined) => {
    if (key && value !== undefined && !(key in items)) items[key] = value;
  };
  const named = Object.entries(dict).filter(([k, v]) => typeof v === "string" && k.endsWith("Name") && v !== "" && !v.startsWith("[PH]"));
  for (const [key, value] of named) {
    const stem = key.slice(key.lastIndexOf("/") + 1, -"Name".length);
    if (stem && !(stem in items)) items[stem] = value;
  }
  for (const [key, value] of named) {
    const stem = key.slice(key.lastIndexOf("/") + 1, -"Name".length);
    if (key.startsWith("/SF/Language/Weapons/")) {
      for (const alias of weaponAliases(stem)) setAlias(alias, value);
    } else if (key.startsWith("/SF/Language/Pacts/")) {
      setAlias(stem + "Soul", value);
    }
  }

  // Armour store records link the piece's type to its text key directly, which
  // beats guessing from word stems (WovenMaskHelmet is named by WovenMaskName).
  for (const t of texts) {
    const leaf = /^\/SF\/Upgrades\/Skins\/(?:Helmets|Body|Legs)\/(\w+)$/.exec(field(t, "TypeName") ?? "")?.[1];
    if (leaf && field(t, "ProductCategory") === "WeaponSkins") setAlias(leaf, localized(dict, field(t, "LocalizeTag")) ?? undefined);
  }
  const armourStems = Object.keys(dict)
    .filter((k) => k.startsWith("/SF/Language/Armour/") && k.endsWith("Name"))
    .map((k) => k.slice("/SF/Language/Armour/".length, -"Name".length));
  for (const path of tree.keys()) {
    const m = /^\/SF\/Upgrades\/Skins\/(Helmets|Body|Legs)\/(\w+)$/.exec(path);
    if (!m || m[2]! in items) continue;
    const stem = matchArmourStem(m[2]!, m[1]!, armourStems);
    const name = stem ? dict[`/SF/Language/Armour/${stem}Name`] : undefined;
    if (name && !name.startsWith("[PH]")) setAlias(m[2]!, name);
  }
  for (const path of tree.keys()) {
    const leaf = /^\/SF\/Upgrades\/Skins\/Helmets\/(Hair\d+AHelmet)$/.exec(path)?.[1];
    if (leaf) setAlias(leaf, dict["/SF/Language/Armour/NoHelmetName"]);
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value) items[key] = value;
  }
  for (const path of tree.keys()) {
    const stem = ANCESTOR_RE.exec(path)?.[1];
    if (stem) setAlias(`${stem}BoonNpc`, ancestorName(dict, texts, stem));
  }
  const arsenal = buildArsenal(dict, texts);
  for (const [type, w] of Object.entries(arsenal.weapons)) items[leafOf(type)] = w.name;
  for (const [type, name] of Object.entries(arsenal.pacts)) items[leafOf(type)] = name;
  for (const t of texts) {
    const type = field(t, "TypeName");
    const name = type?.startsWith("/SF/Upgrades/Runes/Weapon/") && field(t, "ProductCategory") === "Upgrades" ? localized(dict, field(t, "LocalizeTag")) : null;
    if (type && name && !(type in items)) items[type] = name;
  }
  // Last, any other store record that names its type, for items whose type and
  // text key don't share a stem (SproutFolkFondResource is "Sproutfolk Frond").
  for (const t of texts) {
    const leaf = /^\/SF\/Types\/(?:PickUps|Items|Recipes)\/[\w/]*?(\w+)$/.exec(field(t, "TypeName") ?? "")?.[1];
    if (leaf) setAlias(leaf, localized(dict, field(t, "LocalizeTag")) ?? undefined);
  }
  return { items, factions, factionTokens, currencies, pets: buildPetText(dict, texts), crafting: buildCraftingText(dict), founders: buildFounderItems(texts) };
}

export interface EnemyData {
  names: Record<string, string>;
  parents: Record<string, string>;
}

// Enemies whose own record shows a different name than the codex text named
// after the type. Found by lining their records up with their types by hand;
// the game shows the record's LocTag. MeleeHeavyNight's record has no name at
// all, so it takes "Sinecure Knight" like the other knights (the wiki agrees).
const ENEMY_RECORD_NAMES: Record<string, string> = {
  MiniGhostKnightAvatar: "WanderingGhostKnightAvatarName",
  WanderingGhostSoldierAvatar: "WanderingGhostKnightAvatarName",
  MockeryWoodWomanAvatar: "MockeryWoodWomanCasterAvatarName",
  MeleeHeavyNightAvatar: "SinecureKnightAvatarName",
  SinecureHunterBowAvatar: "RangedHunterAvatarName",
  SinecureHunterBowAvatarElite: "RangedHunterEliteAvatarName",
  SinecureHunterBowAvatarSubBossProc: "RangedHunterSubbossAvatarName",
  SinecureHunterBowAvatarSubBossSiege: "RangedHunterSubBossSiegeAvatarName",
  SinecureHunterBowAvatarDisguised: "RangedHunterDisguisedAvatarName",
  SinecureHunterLocksuitAvatar: "MeleeHunterLocksuitAvatarName",
  FaiderFowlSubBossAvatar: "/SF/Language/Characters/FaiderFowl",
};

// Enemy types from earlier builds that profiles still report kills for. They
// are gone from the game files, so they take the name of the enemy that
// replaced them (the wiki lists those types in the same dungeons).
const RETIRED_ENEMIES: Record<string, string> = {
  UCGruntAvatar: "MeleeGruntAvatar",
  UCDualGruntAvatar: "MeleeGruntDualAvatar",
  EliteUCGruntAvatar: "MeleeGruntEliteAvatar",
  MeleeGruntGateGuardAvatar: "MeleeGruntAvatar",
  MeleeLongSwordGruntGladesAvatar: "MeleeGruntAvatar",
  MeleeAxeGruntGladesAvatar: "MeleeGruntAxeEliteAvatar",
  MeleeDualAxeGruntGladesAvatar: "MeleeGruntDualAxeEliteAvatar",
  MeleeSpikedMaceGruntGladesAvatar: "MeleeGruntSpikedMaceEliteAvatar",
  RangedHunterGladesDaggerAvatar: "MeleeHunterDaggerEliteAvatar",
  BaliqShrimpGladesAvatar: "BaliqShrimpAvatar",
  DaggerHunterDisguisedAvatar: "MeleeHunterDaggerDisguisedAvatar",
};

// Names for enemy avatar types: the codex "<Leaf>Name" text first, then the
// quoted name in a kill title, then a character name. Types without one inherit
// their parent's name at lookup time (server/enemies.ts).
export function buildEnemies(dict: Dict, tree: TypeTree): EnemyData {
  const parentOf = new Map<string, string>();
  for (const [path, parent] of tree) if (parent) parentOf.set(path, parent);
  if (parentOf.size === 0) throw new Error("no type tree in Packages.bin");

  const parents: Record<string, string> = {};
  for (const path of parentOf.keys()) {
    if (!path.startsWith("/SF/Types/Enemies/")) continue;
    for (let p = path, hops = 0; parentOf.has(p) && hops < 20; p = parentOf.get(p)!, hops += 1) {
      const leaf = leafOf(p);
      if (!(leaf in parents)) parents[leaf] = leafOf(parentOf.get(p)!);
    }
  }

  const names: Record<string, string> = {};
  const byWords = new Map<string, string | null>();
  const add = (leaf: string, value: unknown) => {
    const k = leaf.toLowerCase();
    if (!usable(value) || k in names) return;
    names[k] = value.trim();
    const w = wordKey(leaf);
    byWords.set(w, byWords.has(w) && byWords.get(w) !== names[k] ? null : names[k]);
  };
  const CODEX = "/SF/Language/Codex/";
  const TITLES = "/SF/Language/Titles/";
  const CHARACTERS = "/SF/Language/Characters/";
  for (const [leaf, key] of Object.entries(ENEMY_RECORD_NAMES)) add(leaf, dict[key.startsWith("/") ? key : CODEX + key]);
  for (const [k, v] of Object.entries(dict)) {
    if (k.startsWith(CODEX) && /Avatar\w*Name$/.test(k)) add(k.slice(CODEX.length, -"Name".length), v);
  }
  for (const [k, v] of Object.entries(dict)) {
    if (!k.startsWith(TITLES) || !k.endsWith("AvatarKillTitle_Req")) continue;
    const quoted = /"([^"]+)"/.exec(v);
    if (quoted) add(k.slice(TITLES.length, -"KillTitle_Req".length), quoted[1]);
  }
  const enemyLeaves = new Set(Object.keys(parents).map((l) => l.toLowerCase()));
  for (const [k, v] of Object.entries(dict)) {
    if (!k.startsWith(CHARACTERS)) continue;
    const leaf = k.slice(CHARACTERS.length) + "Avatar";
    if (enemyLeaves.has(leaf.toLowerCase())) add(leaf, v);
  }
  for (const leaf of Object.keys(parents)) {
    if (!leaf.includes("Avatar") || leaf.toLowerCase() in names) continue;
    const name = byWords.get(wordKey(leaf));
    if (name) names[leaf.toLowerCase()] = name;
  }
  const nameVia = (leaf: string): string | undefined => {
    for (let l: string | undefined = leaf, hops = 0; l && hops < 20; l = parents[l], hops += 1) {
      const name = names[l.toLowerCase()];
      if (name) return name;
    }
    return undefined;
  };
  for (const [old, now] of Object.entries(RETIRED_ENEMIES)) {
    const name = old in parents ? undefined : nameVia(now);
    if (name && !(old.toLowerCase() in names)) names[old.toLowerCase()] = name;
  }
  return { names: sortedKeys(names), parents: sortedKeys(parents) };
}

// The same words in any order and casing: 17.5 writes SinecureKnightGreatswordAvatarSubBossProc
// in the types and SinecureKnightGreatSwordSubBossProcAvatar in the texts.
const wordKey = (leaf: string): string =>
  (leaf.replace(/SubBoss/g, "Subboss").replace(/GreatSword/g, "Greatsword").match(/[A-Z][a-z0-9]*|[a-z0-9]+/g) ?? []).map((w) => w.toLowerCase()).sort().join(" ");

export interface LocationDef {
  name: string;
  memories: number;
  map: boolean;
  region?: string;
  dungeon?: string;
}

// Which region each History place is in. The game files don't say, so this was
// taken once from a community map. Region names come from
// the game's RegionName01..07 texts.
const PLACE_REGIONS: Record<number, string[]> = {
  1: ["AuldPrioriLocation", "ChampionHubLocation", "CurlailTowerLocation", "FeyHubLocation", "FortCurlailCamp", "GladeEntranceCamp", "HamletCamp", "HewsVillageLocation", "LuminnsVillageLocation", "MinesCamp", "OomullLocation", "SilentRoseHubLocation", "SproutCaveLocation", "TowerCamp", "VillageCamp", "WishingWellLocation"],
  2: ["BirdiesBogLocation", "BrackenBraeLocation", "FonnishFortLocation", "HeedowayTowerLocation", "KearnholdVillageLocation", "RoodsLocation", "SawneyWayLocation", "SidaesStakeLocation", "StroaicLocation", "TurretJotarLocation"],
  3: ["FallenSkycastleDungeon", "KearnholdCastleLocation", "NewVisciiLocation"],
  4: ["KairnessLocation", "KearnholdFortLocation", "RorasHyneLocation"],
  5: ["CreedanceHighTowerLocation", "MirifuirLocation", "MoonsWatchTowerLocation", "MorayVillageLocation", "NellynochLocation", "SkelfiesLocation", "WyndounLocation"],
  6: ["CombersLeveLocation", "SkycastleLocation", "TaughslaneLocation", "VertonnlLocation", "WazzardAreaLocation", "WevetwoodLocation"],
};
const REGION_OF = new Map<string, number>(Object.entries(PLACE_REGIONS).flatMap(([n, keys]) => keys.map((k): [string, number] => [`${k}LoreFragment`, Number(n)])));

export function placeArea(dict: Dict, key: string, dungeons: Record<string, string>): Pick<LocationDef, "region" | "dungeon"> {
  const n = REGION_OF.get(key);
  const region = n ? dict[`/SF/Language/Locations/RegionName${String(n).padStart(2, "0")}`]?.trim() : undefined;
  if (region && !region.startsWith("[PH]")) return { region };
  const stem = Object.keys(dungeons).find((d) => key.startsWith(d));
  return stem ? { dungeon: dungeons[stem]! } : {};
}

const LORE_DIR = "/SF/Types/Quests/LocationLoreQuests/";

export function buildDungeons(dict: Dict): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(dict)) {
    const stem = /^\/SF\/Language\/Locations\/(\w+)DungeonMapName$/.exec(key)?.[1];
    const name = typeof value === "string" ? value.trim() : "";
    if (stem && name && !name.startsWith("[PH]")) out[stem] = name;
  }
  return sortedKeys(out);
}

export function buildLocations(dict: Dict, tree: TypeTree, texts: string[]): { locations: Record<string, LocationDef>; skipped: string[] } {
  const dungeons = buildDungeons(dict);
  const types = [...tree.keys()].filter((p) => p.startsWith(LORE_DIR) && !p.slice(LORE_DIR.length).includes("/"));
  const stem = (s: string) => s.replace(/(Location)?(Map)?LoreFragment$/, "").replace(/Name$/, "").toLowerCase();
  const nameKey = (t: string) => /^Name=(\/SF\/Language\/Locations\/\S+)$/m.exec(t)?.[1];

  const votes = new Map<number, number>();
  const typesByStem = new Map<string, number[]>();
  types.forEach((p, j) => typesByStem.set(stem(leafOf(p)), [...(typesByStem.get(stem(leafOf(p))) ?? []), j]));
  texts.forEach((t, f) => {
    const key = nameKey(t);
    for (const j of key ? (typesByStem.get(stem(leafOf(key))) ?? []) : []) votes.set(f - j, (votes.get(f - j) ?? 0) + 1);
  });
  const [offset = 0, agree = 0] = [...votes.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  if (agree < types.length / 4) throw new Error(`only ${agree} of ${types.length} location types line up with their texts by name`);

  const locations: Record<string, LocationDef> = {};
  const skipped: string[] = [];
  for (const [j, path] of types.entries()) {
    const text = texts[j + offset] ?? "";
    const key = nameKey(text);
    const name = key ? dict[key]?.trim() : undefined;
    if (!name || name.startsWith("[PH]")) {
      if (key) skipped.push(leafOf(path));
      continue;
    }
    const memories = (/^Memories=\{\n([\s\S]*?)\n\}/m.exec(text)?.[1] ?? "").split("\n").filter((l) => l.trim()).length;
    const map = /MapLoreFragment$/.test(leafOf(path));
    locations[leafOf(path)] = { name, memories, map, ...(map ? {} : placeArea(dict, leafOf(path), dungeons)) };
  }
  return { locations, skipped };
}

export interface PactArtStat {
  n: number;
  unit: string;
  sign: boolean;
  label: string;
}

const WORDING: Record<string, { scale?: number; unit?: string; sign?: boolean; label: string }> = {
  PREVENT_DEATH_SKILL_CHANCE: { scale: 100, unit: "%", label: "chance to survive a killing blow" },
  PREVENT_DEATH_SKILL_HEAL: { label: "Health restored when it saves you" },
  PREVENT_STABILITY_BREAK_SKILL_CHANCE: { scale: 100, unit: "%", label: "chance to resist being knocked down" },
  AVATAR_HEALTH_MAX: { sign: true, label: "max Health" },
  AVATAR_STABILITY_MAX: { sign: true, label: "max Stability" },
  AVATAR_RESPAWN_TIME: { sign: true, scale: 100, unit: "%", label: "time before you're revived at a Revive Shrine" },
  GAMEPLAY_GEAR_ITEM_MAXSTACK: { sign: true, label: "Life Elixir capacity" },
  GAMEPLAY_POWER_COOLDOWN: { sign: true, scale: 100, unit: "%", label: "ability cooldown" },
};

export function buildPactArtValues(dict: Dict, texts: string[], arts: Record<string, { name: string; virtue?: unknown }>): Record<string, PactArtStat[]> {
  const statsByName = new Map<string, PactArtStat[]>();
  for (const t of texts) {
    const tag = /^LocalizeTag=(\/SF\/Language\/Pacts\/\S+)$/m.exec(t)?.[1];
    if (!tag || !/^FusionLimit=/m.test(t) || !/^Upgrades=\{/m.test(t)) continue;
    const name = dict[tag]?.trim();
    if (!name) continue;
    const stats: PactArtStat[] = [];
    for (const [, type, value, filter] of t.matchAll(/UpgradeType=(\S+)\nOperationType=\S+\nValue=(\S+)[\s\S]*?SymbolFilter=(\S*)/g)) {
      const stat = filter && filter !== '""' ? filter : type!;
      const w = WORDING[stat];
      if (!w) continue;
      const n = Number((Number(value) * (w.scale ?? 1)).toFixed(4));
      stats.push({ n: w.sign ? n : Math.abs(n), unit: w.unit ?? "", sign: !!w.sign, label: w.label });
    }
    if (stats.length) statsByName.set(name, stats);
  }
  const out: Record<string, PactArtStat[]> = {};
  for (const [key, def] of Object.entries(arts)) {
    if (def.virtue) continue;
    const stats = statsByName.get(def.name);
    if (stats) out[key] = stats;
  }
  return out;
}

export interface TradeTax {
  taxes: Record<string, number>;
  rarity: Record<string, string>;
}

const DEFAULT_RARITY = "COMMON";

// Scutage per item received: the game's TradingRarityTaxes (COMMON 200,
// UNCOMMON 400, RARE 800) plus the hub's HubTradeTax (10%) gives 220/440/880
// Dracs. Items without a Rarity count as COMMON. This matched recorded trades
// to the Dracs (1 Uncommon weapon = 440; 95 Rare Lampyrite = 83,600).
export function buildTradeTax(texts: string[]): TradeTax {
  const tables = texts.map((t) => /^TradingRarityTaxes=\{\n([\s\S]*?)\n\}$/m.exec(t)?.[1]).filter((b): b is string => b !== undefined);
  const hubs = texts.map((t) => field(t, "HubTradeTax")).filter((v): v is string => v !== undefined);
  if (tables.length !== 1 || hubs.length !== 1) throw new Error(`expected one trade tax table and one hub tax, found ${tables.length} and ${hubs.length}`);
  const rate = 1 + Number(hubs[0]) / 100;
  const taxes = Object.fromEntries([...tables[0]!.matchAll(/^(\w+)=(\d+)$/gm)].map(([, k, v]) => [k!, Math.round(Number(v) * rate)]));
  if (!(DEFAULT_RARITY in taxes)) throw new Error("trade tax table has no COMMON rate");
  const rarity: Record<string, string> = {};
  for (const t of texts) {
    if (field(t, "Tradeable") !== "1") continue;
    const type = [...t.matchAll(/^TypeName=(\S+)$/gm)].map((m) => m[1]!).find((x) => !x.startsWith("/SF/StoreItems/"));
    const r = field(t, "Rarity") ?? DEFAULT_RARITY;
    if (type && r !== DEFAULT_RARITY && r in taxes && !(type in rarity)) rarity[type] = r;
  }
  return { taxes, rarity: sortedKeys(rarity) };
}

export interface AvakotItem {
  storeItem: string;
  name: string;
  group: string;
  kind: "always" | "weekly" | "rotating";
  currency: "Dracs" | "Arcs" | null;
  price: [number, number] | null;
  hours: [number, number] | null;
  weight: number;
  limit: number | null;
  icon: string | null;
  gives?: { item: string; count: number };
}

export interface AvakotPool {
  vendor: string;
  slots: number | null;
  items: AvakotItem[];
}

export const AVAKOT_VENDOR = "/SF/Types/Game/AvakotVendorManifest";
const AVAKOT_GROUPS: [RegExp, string][] = [
  [/\/Consumables\/Tackle\//, "Lures"],
  [/\/Resources\/Bundles\/Catalysts\//, "Lampyrite"],
  [/\/Kintsugi\//, "Joineries"],
  [/\/Recipes\/Pacts\//, "Pact Fragments"],
  [/\/PickUps\/Resources\//, "Materials"],
  [/\/Consumables\//, "Supplies"],
];

const pair = (s: string | undefined): [number, number] | null => {
  const m = /^\{(-?[\d.]+),(-?[\d.]+)\}$/.exec(s ?? "");
  return m ? [Number(m[1]), Number(m[2])] : null;
};

// Avakot's whole pool from his vendor manifest: price ranges, how long each
// offer stays, and the weekly / always-stocked flags. Bundles also record what
// they give (PackageComponents), so the tab can show how much of it you hold.
export function buildAvakot(dict: Dict, texts: string[], names: Record<string, string>): AvakotPool {
  const manifests = texts.filter((t) => t.includes("ItemManifest={") && t.includes("NumItemsAvailable=") && t.includes("/Consumables/Tackle/"));
  if (manifests.length !== 1) throw new Error(`expected one Avakot vendor manifest, found ${manifests.length}`);
  const manifest = manifests[0]!;

  const tagOf = new Map<string, string>();
  for (const t of texts) {
    const type = /^TypeName=(\S+)$/m.exec(t)?.[1];
    const tag = /^LocalizeTag=(\S+)$/m.exec(t)?.[1];
    if (type && tag && !tagOf.has(type)) tagOf.set(type, tag);
  }
  const nameOf = (storeItem: string): string => {
    const type = storeItem.replace("/SF/StoreItems/", "/SF/");
    const tag = tagOf.get(type);
    const fromTag = tag ? dict[tag] : undefined;
    if (usable(fromTag)) return fromTag.trim();
    const leaf = leafOf(storeItem);
    return names[type] ?? names[leaf] ?? leaf.replace(/([a-z])([A-Z])/g, "$1 $2");
  };

  const packages = new Map<string, { item: string; count: number }>();
  for (const t of texts) {
    if (field(t, "ProductCategory") !== "Packages") continue;
    const tag = field(t, "LocalizeTag");
    const parts = [...t.matchAll(/^TypeName=(\S+)\nPurchaseQuantity=(\d+)$/gm)];
    if (tag && parts.length === 1) packages.set(tag, { item: parts[0]![1]!.replace("/SF/StoreItems/", "/SF/"), count: Number(parts[0]![2]) });
  }
  const givesOf = (storeItem: string, name: string): AvakotItem["gives"] => {
    const suffix = `/${leafOf(storeItem)}Name`;
    const hits = [...packages].filter(([tag]) => tag.endsWith(suffix) && dict[tag]?.trim() === name);
    return hits.length === 1 ? hits[0]![1] : undefined;
  };

  const items: AvakotItem[] = [];
  for (const [, storeItem, block] of manifest.matchAll(/\{\nStoreItem=([^\n]+)\n([\s\S]*?)\nIncreasePerNegativeRank=[^\n]*\n\}/g)) {
    const regular = pair(field(block!, "RegularPrice"));
    const premium = pair(field(block!, "PremiumPrice"));
    const [currency, price]: [AvakotItem["currency"], AvakotItem["price"]] =
      regular && regular[1] > 0 ? ["Dracs", regular] : premium && premium[1] > 0 ? ["Arcs", premium] : [null, null];
    const limit = Number(field(block!, "PurchaseQuantityLimit"));
    const name = nameOf(storeItem!);
    const gives = givesOf(storeItem!, name);
    items.push({
      storeItem: storeItem!,
      name,
      group: AVAKOT_GROUPS.find(([re]) => re.test(storeItem!))?.[1] ?? "Other",
      kind: field(block!, "AlwaysOffered") === "1" ? "always" : field(block!, "RotatedWeekly") === "1" ? "weekly" : "rotating",
      currency,
      price,
      hours: pair(field(block!, "DurationAvailable")),
      weight: Number(Number(field(block!, "AppearanceFrequency")).toFixed(3)),
      limit: limit > 0 ? limit : null,
      icon: null,
      ...(gives ? { gives } : {}),
    });
  }
  if (items.length < 10) throw new Error(`Avakot manifest: only ${items.length} items parsed`);
  const slots = pair(field(manifest, "NumItemsAvailable"));
  return { vendor: AVAKOT_VENDOR, slots: slots ? slots[1] : null, items };
}

export interface RuneEntry {
  name: string;
  desc: string | null;
  text: string | null;
  vals: Record<string, string[]> | null;
  art: string | null;
  slot: string | null;
  icon: string | null;
}

export interface JoineryEntry {
  name: string;
  family: string | null;
  desc: string | null;
  rarity: string | null;
  icon: string;
  pips?: { virtue: string; count: number };
}

const KINTSUGI = "/SF/Types/Items/Kintsugi/";
// WEAPON_ATTUNEMENT_<Virtue> ADD_BASE 5 / 10 / 15 is 1 / 2 / 3 pips in game.
const ATTUNEMENT_PER_PIP = 5;

// Joinery item texts and their definition texts appear in the same order, so
// they are paired by position and checked by LocalizeTag + Icon. A lookup by
// name alone fails because two Joineries share one name tag.
export function kintsugiDefs(texts: string[]): Map<string, string> {
  const items = texts.filter((t) => field(t, "TypeName")?.startsWith(KINTSUGI) && field(t, "ProductCategory") === "Upgrades");
  const defs = texts.filter((t) => !field(t, "TypeName") && field(t, "LocalizeTag")?.startsWith("/SF/Language/Materials/Kintsugi") && /^UpgradeType=/m.test(t));
  if (!items.length || items.length !== defs.length) return new Map();
  const key = (t: string) => `${field(t, "LocalizeTag")}|${field(t, "Icon") ?? ""}`;
  if (items.some((t, i) => key(t) !== key(defs[i]!))) return new Map();
  return new Map(items.map((t, i) => [field(t, "TypeName")!, defs[i]!]));
}

function joineryPips(dict: Dict, def: string | undefined): JoineryEntry["pips"] | undefined {
  const u = upgradesIn(def ?? "").find((x) => /^WEAPON_ATTUNEMENT_(COURAGE|SPIRIT|GRACE)$/.test(x.type));
  if (!u || u.value <= 0 || u.value % ATTUNEMENT_PER_PIP) return undefined;
  const v = u.type.slice("WEAPON_ATTUNEMENT_".length);
  const virtue = dict[`/SF/Language/Upgrades/AVATAR_ATTRIBUTE_PRIMARY_${v}`]?.trim() || v[0] + v.slice(1).toLowerCase();
  return { virtue, count: u.value / ATTUNEMENT_PER_PIP };
}

export interface GearEntry {
  name: string;
  desc: string | null;
  kind: "Fishing" | "Companion" | "Supplies";
  icon: string | null;
  virtue?: string;
  habitat?: string[];
  natures?: string[];
  stats?: string[];
}

interface RawUpgrade {
  type: string;
  op: string;
  value: number;
  damage: string;
  symbol: string;
}

const upgradesIn = (t: string): RawUpgrade[] =>
  [...t.matchAll(/UpgradeType=(\w+)\nOperationType=(\w+)\nValue=(\S+)\nDamageType=(\w+)\n(?:.*\n){0,4}?SymbolFilter=(.*)/g)].map((m) => ({
    type: m[1]!,
    op: m[2]!,
    value: Number(m[3]),
    damage: m[4]!,
    symbol: m[5]!.replace(/"/g, ""),
  }));

const scriptParams = (t: string): Record<string, string> => {
  const block = /^(?:Script|ScriptInstance)=\{\n([\s\S]*?)\n\}$/m.exec(t)?.[1] ?? "";
  return Object.fromEntries([...block.matchAll(/^(_\w+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));
};

const plain = (v: number): string => String(Number(v.toFixed(3)));
const signed = (text: string, v: number): string => (v < 0 ? `-${text.replace(/^-/, "")}` : `+${text}`);
const percent = (v: number): string => `${plain(v * 100)}%`;

// Booster records (Virtue Elixirs, Life Elixir) line up one-to-one with their
// types in folder order; the names are checked before trusting the order.
export function boosterRecords(texts: string[], tree: TypeTree): Map<string, string> {
  const types = [...tree].filter(([p, parent]) => parent === "/SF/Types/Game/SFBoosterUpgrade" && p.startsWith("/SF/Types/Game/")).map(([p]) => p);
  const bodies = texts.filter((t) => /^LocalizeTag=\/SF\/Language\/Boosters\/\w+BoosterName$/m.test(t) && /^DurationOverride=/m.test(t));
  if (!types.length || types.length !== bodies.length) return new Map();
  const out = new Map<string, string>();
  for (const [i, body] of bodies.entries()) {
    const name = /\/Boosters\/(\w+)BoosterName$/m.exec(body)?.[1] ?? "";
    if (!leafOf(types[i]!).includes(name)) return new Map();
    out.set(types[i]!, body);
  }
  return out;
}

function lastsFor(seconds: number): string {
  if (seconds % 3600 === 0) return `Lasts ${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  return `Lasts ${plain(seconds / 60)} min`;
}

// Only numbers the files state plainly (Virtue +10 for an hour, heal 30% of
// Maximum Life). Anything ambiguous is left out rather than guessed.
function gearStats(dict: Dict, def: string | undefined, boosters: Map<string, string>): string[] {
  if (!def) return [];
  const p = scriptParams(def);
  const label = (type: string): string | null => (usable(dict[`/SF/Language/Upgrades/${type}`]) ? dict[`/SF/Language/Upgrades/${type}`]!.trim() : null);
  const out: string[] = [];
  const booster = p._boostersRes ? boosters.get(p._boostersRes) : undefined;
  if (booster) {
    for (const u of upgradesIn(booster)) {
      const name = label(u.type);
      if (name && u.op === "ADD" && u.value) out.push(`${name} ${signed(plain(u.value), u.value)}`);
    }
    if (out.length && Number(p._duration) > 0) out.push(lastsFor(Number(p._duration)));
  }
  if (Number(p._chunkHealPrc) > 0 && p._DoChugHeal === "1") out.push(`Heals ${percent(Number(p._chunkHealPrc))} of ${label("AVATAR_HEALTH_MAX") ?? "Maximum Life"}`);
  return out;
}

const FISH_NATURES = [
  "SFF_SURFACE_FEEDER",
  "SFF_AMBUSH_FEEDER",
  "SFF_BOTTOM_FEEDER",
  "SFF_MORNING_FEEDER",
  "SFF_DAY_FEEDER",
  "SFF_EVENING_FEEDER",
  "SFF_NIGHT_FEEDER",
  "SFF_RAIN_DWELLER",
  "SFF_OVERCAST_DWELLER",
  "SFF_WINDY_DWELLER",
  "SFF_LIGHTNING_DWELLER",
];
const listField = (t: string | undefined, key: string): string[] =>
  (new RegExp(`^${key}=\\{\\n([\\s\\S]*?)\\n\\}`, "m").exec(t ?? "")?.[1] ?? "").split("\n").map((x) => x.replace(/,$/, "").trim()).filter(Boolean);

export interface UpgradeData {
  runes: Record<string, RuneEntry>;
  joineries: Record<string, JoineryEntry>;
  gear: Record<string, GearEntry>;
}

const JOINERY_FAMILIES = ["Verite", "Quicksilver", "Feybalt", "Gildaur"];
const COMPANION_GEAR = /\/PetConsumeables\/|PetFood/;
const localized = (dict: Dict, tag: string | undefined): string | null => (tag && usable(dict[tag]) ? dict[tag]!.trim().replace(/\s+/g, " ") : null);

export interface ArsenalWeapon {
  name: string;
  slot: "Primary" | "Sidearm";
  style: string | null;
  damage: string | null;
  grip: string | null;
  // Damage Craftwork adds in all, Military to Legendary.
  craftDamage?: number[];
}

export interface ArsenalData {
  patch?: string;
  weapons: Record<string, ArsenalWeapon>;
  pacts: Record<string, string>;
}

export function gamePatch(dict: Dict): string | null {
  const n = /\bPreludes\s+(\d+(?:\.\d+)?)/i.exec(dict["/SF/Language/Updates/TitleText"] ?? "")?.[1];
  return n ? `P${n}` : null;
}

const WEAPON_SLOTS: Record<string, ArsenalWeapon["slot"]> = { Melee: "Primary", LongGuns: "Sidearm", Pistols: "Sidearm" };

// Bows and polearms inherit their skill tree from these base types, whose records
// name no item, so they can't be found the way a weapon's own record is.
const BASE_SKILL_TREES: Record<string, string> = {
  "/SF/Types/Game/SFRangedMeleeWeapon": "/SF/Upgrades/Techniques/ArcherySkillTree",
  "/SF/Weapons/Melee/TwoHandPolearmMeleeWeapon": "/SF/Upgrades/Techniques/PolearmSkillTree",
};

// Each Craftwork above Stock adds base Damage: one block per Craftwork in the
// type's QualityUpgrades, and a weapon gets the blocks up to its own Craftwork.
const CRAFT_STEPS = ["MILITARY", "OFFICER", "NOBLE", "MASTERWORK", "LEGENDARY"] as const;
const CRAFT_DAMAGE_RE = /^UpgradeType=WEAPON_MELEE_DAMAGE\nOperationType=ADD_BASE\nValue=(-?[\d.]+)$/gm;

export function craftDamage(t: string): number[] | null {
  const at = t.search(/^QualityUpgrades=\{$/m);
  if (at < 0) return null;
  let end = -1;
  for (let i = t.indexOf("{", at), depth = 0; i < t.length; i++) {
    if (t[i] === "{") depth++;
    else if (t[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const parts = t.slice(t.indexOf("{", at) + 1, end).split(new RegExp(`^(${CRAFT_STEPS.join("|")})=`, "m"));
  const own = new Map<string, string>();
  for (let i = 1; i < parts.length; i += 2) own.set(parts[i]!, parts[i + 1]!);
  let total = 0;
  return CRAFT_STEPS.map((step) => {
    for (const m of (own.get(step) ?? "").matchAll(CRAFT_DAMAGE_RE)) total += Number(m[1]);
    return total;
  });
}

// Most weapons inherit Craftwork from base types whose records name no item:
// the melee root, known by its category name, and the bases in
// /SF/Weapons/Melee/, whose records follow that folder's type order (paired
// weapons get less there). The polearm base, the only one with a skill tree of
// its own, shows where that run of records starts.
const MELEE_ROOT = "/SF/Types/Game/SFMeleeWeapon";
const MELEE_BASES = "/SF/Weapons/Melee/";
const POLEARM_BASE = "/SF/Weapons/Melee/TwoHandPolearmMeleeWeapon";

function meleeBaseCraft(texts: string[], tree: TypeTree): { bases: Map<string, number[]>; aligned: boolean } {
  const bases = new Map<string, number[]>();
  const unnamed = (t: string | undefined): boolean => t !== undefined && !field(t, "TypeName") && !field(t, "LocalizeTag");
  const root = texts.find((t) => !field(t, "TypeName") && field(t, "LocalizeTag") === "/Lotus/Language/Items/MeleeCategoryName");
  const rootCraft = root ? craftDamage(root) : null;
  if (!rootCraft) return { bases, aligned: false };
  bases.set(MELEE_ROOT, rootCraft);
  const folder = [...tree.keys()].filter((p) => p.startsWith(MELEE_BASES) && !p.slice(MELEE_BASES.length).includes("/"));
  const anchors = texts.flatMap((t, i) => (unnamed(t) && field(t, "SkillTree") === BASE_SKILL_TREES[POLEARM_BASE] ? [i] : []));
  const first = anchors.length === 1 ? anchors[0]! - folder.indexOf(POLEARM_BASE) : -1;
  const run = folder.map((_, k) => texts[first + k]);
  if (!folder.includes(POLEARM_BASE) || first < 0 || !run.every(unnamed)) return { bases, aligned: false };
  for (const [k, type] of folder.entries()) {
    const own = craftDamage(run[k]!);
    if (own) bases.set(type, own);
  }
  return { bases, aligned: true };
}

export function buildArsenal(dict: Dict, texts: string[], tree: TypeTree = new Map()): ArsenalData {
  const weapons: Record<string, ArsenalWeapon> = {};
  const pacts: Record<string, string> = {};
  const ownCraft = new Map<string, number[]>();
  for (const t of texts) {
    const k = field(t, "TypeName") ? null : defKey(t);
    const c = k && !ownCraft.has(k) ? craftDamage(t) : null;
    if (c) ownCraft.set(k!, c);
  }
  const { bases, aligned } = meleeBaseCraft(texts, tree);
  const inheritedCraft = (type: string): number[] | null => {
    for (let p = tree.get(type) ?? null, hops = 0; p && hops < 12; p = tree.get(p) ?? null, hops++) {
      const c = bases.get(p);
      if (c) return c;
      if (p.startsWith(MELEE_BASES) && !aligned) return null;
    }
    return null;
  };
  // A type can have several records under one name and icon; any of them may hold its skill tree.
  const ownTree = new Map<string, string>();
  for (const t of texts) {
    const k = field(t, "TypeName") ? null : defKey(t);
    const st = k ? field(t, "SkillTree") : undefined;
    if (k && st && !ownTree.has(k)) ownTree.set(k, st);
  }
  const inherited = (type: string): string | undefined => {
    for (let p = tree.get(type) ?? null, hops = 0; p && hops < 12; p = tree.get(p) ?? null, hops++) if (BASE_SKILL_TREES[p]) return BASE_SKILL_TREES[p];
    return undefined;
  };
  // A weapon's grip is its skill tree, named by that tree's store item ("Long Blade").
  const gripNames = new Map<string, string>();
  for (const t of texts) {
    const type = field(t, "TypeName");
    const name = localized(dict, field(t, "LocalizeTag"));
    if (type && name && /^\/SF\/Upgrades\/Techniques\/\w+SkillTree$/.test(type)) gripNames.set(type, name);
  }
  for (const t of texts) {
    const type = field(t, "TypeName");
    const cat = field(t, "ProductCategory");
    const name = localized(dict, field(t, "LocalizeTag"));
    if (!type || !cat || !name || field(t, "ExcludeFromCodex") === "1" || type in weapons || type in pacts) continue;
    const slot = WEAPON_SLOTS[cat];
    if (slot && type.startsWith("/SF/Weapons/")) {
      const tags = /^SearchTags=\{\n([\s\S]*?)\n\}/m.exec(t)?.[1] ?? "";
      const key = defKey(t);
      const skills = (key ? ownTree.get(key) : undefined) ?? inherited(type);
      const craft = (key ? ownCraft.get(key) : undefined) ?? inheritedCraft(type);
      weapons[type] = {
        name,
        slot,
        style: field(t, "MeleeStyle") ?? null,
        damage: /\/DT_([A-Z]+)/.exec(tags)?.[1] ?? null,
        grip: (skills && gripNames.get(skills)) ?? null,
        ...(craft ? { craftDamage: craft } : {}),
      };
    } else if (cat === "Suits" && type.startsWith("/SF/Souls/")) {
      pacts[type] = name;
    }
  }
  const patch = gamePatch(dict);
  return { ...(patch ? { patch } : {}), weapons: sortedKeys(weapons), pacts: sortedKeys(pacts) };
}

const RUNE_SLOTS: Record<string, string> = { AP_ATTACK: "Courage", AP_DEFENSE: "Spirit", AP_TACTIC: "Grace" };
// A rune description's |PLACEHOLDERS|, filled from the game's own numbers.
export function runeTemplateValues(template: string | null, game: Record<string, string[]> | null): Record<string, string[]> | null {
  if (!template || !game) return null;
  const out: Record<string, string[]> = {};
  for (const name of new Set([...template.matchAll(/\|(\w+)\|/g)].map((m) => m[1]!))) {
    const v = game[name];
    if (!v) return null;
    out[name] = v;
  }
  return Object.keys(out).length ? out : null;
}

const defKey = (t: string): string | null => {
  const tag = field(t, "LocalizeTag");
  return tag ? `${tag}|${field(t, "Icon") ?? ""}` : null;
};

// A type's own record (it has no TypeName line), keyed by LocalizeTag + Icon so
// it can be joined to the store item that does name the type.
function definitions(texts: string[]): Map<string, string> {
  const defs = new Map<string, string>();
  for (const t of texts) {
    if (field(t, "TypeName")) continue;
    const k = defKey(t);
    if (k && !defs.has(k)) defs.set(k, t);
  }
  return defs;
}

export function typeIcons(texts: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of texts) {
    const type = field(t, "TypeName");
    const icon = field(t, "Icon");
    if (type && icon && !out.has(type)) out.set(type, icon);
  }
  return out;
}

const ICON_CATEGORIES = ["MiscItems", "Consumables", "Melee", "LongGuns", "Pistols", "Suits", "Upgrades", "WeaponSkins"];

export function itemIconPaths(dict: Dict, texts: string[]): Map<string, string> {
  const ranked: [number, string, string][] = [];
  for (const t of texts) {
    const cat = field(t, "ProductCategory") ?? "";
    const rank = ICON_CATEGORIES.indexOf(cat);
    const type = field(t, "TypeName");
    const name = localized(dict, field(t, "LocalizeTag"));
    const icon = field(t, "Icon");
    if (cat === "WeaponSkins" && !/\/Skins\/(Helmets|Body|Legs|Totem)\//.test(type ?? "")) continue;
    if (rank >= 0 && name && icon && type) ranked.push([rank, name, icon]);
  }
  const out = new Map<string, string>();
  for (const [, name, icon] of ranked.sort((a, b) => a[0] - b[0])) if (!out.has(name)) out.set(name, icon);
  return out;
}

export async function buildUpgrades(
  dict: Dict,
  texts: string[],
  previous: UpgradeData | null,
  icon: (path: string | null) => Promise<string | null>,
  gameValues: GameValues = async () => null,
  boosters: Map<string, string> = new Map(),
  joineryDefs: Map<string, string> = new Map(),
): Promise<UpgradeData> {
  const loc = (tag: string | undefined) => localized(dict, tag);
  const searchTags = (t: string) =>
    (/^SearchTags=\{\n([\s\S]*?)\n\}/m.exec(t)?.[1] ?? "").split("\n").map((x) => loc(x.replace(/,$/, ""))).filter((x): x is string => !!x);
  const defs = definitions(texts);

  const items = new Map<string, { t: string; cat: string; name: string }>();
  for (const t of texts) {
    const type = field(t, "TypeName");
    const cat = field(t, "ProductCategory");
    const name = loc(field(t, "LocalizeTag"));
    if (!type || !cat || !name || items.has(type)) continue;
    items.set(type, { t, cat, name });
  }

  const runes: Record<string, RuneEntry> = {};
  for (const [type, { t, cat, name }] of items) {
    if (cat !== "Upgrades" || !type.startsWith("/SF/Upgrades/Runes/Weapon/")) continue;
    const prev = previous?.runes[type];
    const key = defKey(t);
    const def = key ? defs.get(key) : undefined;
    const text = def ? loc(field(def, "EnhancementTag")) : null;
    runes[type] = {
      name,
      desc: loc(field(t, "LocalizeDescTag")),
      text,
      vals: runeTemplateValues(text, def ? await gameValues(type, def) : null),
      art: searchTags(t)[0] ?? null,
      slot: RUNE_SLOTS[/^BonusArtifactSlots=\{\n(\w+)/m.exec(def ?? "")?.[1] ?? ""] ?? null,
      icon: (await icon(field(t, "Icon") ?? null)) ?? prev?.icon ?? null,
    };
  }

  const joineries: Record<string, JoineryEntry> = {};
  for (const [type, { t, cat, name }] of items) {
    if (cat !== "Upgrades" || !type.startsWith(KINTSUGI)) continue;
    const family = JOINERY_FAMILIES.find((f) => name.startsWith(`${f}:`)) ?? null;
    const pips = joineryPips(dict, joineryDefs.get(type));
    joineries[type] = {
      name,
      family,
      desc: loc(field(t, "LocalizeDescTag")),
      rarity: field(t, "Rarity") ?? null,
      icon: `img/game/joinery${family ? `-${family.toLowerCase()}` : ""}.png`,
      ...(pips ? { pips } : {}),
    };
  }

  const gear: Record<string, GearEntry> = {};
  for (const [type, { t, cat, name }] of items) {
    if (cat !== "Consumables" || !type.startsWith("/SF/Types/Items/Consumables/") || !isGear(type)) continue;
    const desc = loc(field(t, "LocalizeDescTag"));
    if (!desc || field(t, "ShowInInventory") === "0") continue;
    const key = defKey(t);
    const def = key ? defs.get(key) : undefined;
    const virtue = /^_boostersRes=\/SF\/Types\/Game\/(Courage|Spirit|Grace)PotionBooster$/m.exec(def ?? "")?.[1];
    const habitat = listField(def, "TargetLocationTags").map((tag) => loc(`/SF/Language/Fish/FishBiome${tag}`)).filter((x): x is string => !!x);
    const natures = listField(def, "TargetFamilies")
      .map((f) => FISH_NATURES.indexOf(f))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b)
      .map((i) => loc(`/SF/Language/Fish/FishingFamily${i + 1}`))
      .filter((x): x is string => !!x);
    const stats = gearStats(dict, def, boosters);
    gear[type] = {
      name,
      desc,
      kind: type.includes("/Tackle/") || type.includes("FishingSpool") ? "Fishing" : COMPANION_GEAR.test(type) ? "Companion" : "Supplies",
      icon: (await icon(field(t, "Icon") ?? null)) ?? previous?.gear[type]?.icon ?? null,
      ...(virtue ? { virtue } : {}),
      ...(habitat.length ? { habitat } : {}),
      ...(natures.length ? { natures } : {}),
      ...(stats.length ? { stats } : {}),
    };
  }

  return { runes: sortedKeys(runes), joineries: sortedKeys(joineries), gear: sortedKeys(gear) };
}

export interface TalismanEntry {
  name: string;
  Courage: number;
  Spirit: number;
  Grace: number;
}

const VIRTUES: Record<string, "Courage" | "Spirit" | "Grace"> = { COURAGE: "Courage", SPIRIT: "Spirit", GRACE: "Grace" };

export function buildTalismans(dict: Dict, texts: string[]): Record<string, TalismanEntry> {
  const defs = definitions(texts);
  const out: Record<string, TalismanEntry> = {};
  for (const t of texts) {
    const type = field(t, "TypeName");
    const name = localized(dict, field(t, "LocalizeTag"));
    const key = defKey(t);
    if (!type?.startsWith("/SF/Upgrades/Skins/Totem/") || !name || !key || out[leafOf(type)]) continue;
    const def = defs.get(key) ?? "";
    const entry: TalismanEntry = { name, Courage: 0, Spirit: 0, Grace: 0 };
    let found = false;
    for (const m of def.matchAll(/^UpgradeType=AVATAR_ATTRIBUTE_PRIMARY_(\w+)\nOperationType=ADD_BASE\nValue=([\d.]+)$/gm)) {
      const virtue = VIRTUES[m[1]!];
      if (!virtue) continue;
      entry[virtue] += Number(m[2]);
      found = true;
    }
    if (found) out[leafOf(type)] = entry;
  }
  return sortedKeys(out);
}

export interface ArmourEntry {
  slot: "Helm" | "Cuirass" | "Leggings";
  set: string | null;
  rarity: string;
  physical: number;
  magick: number;
  stability: number;
  requires: Record<string, number>;
  // How strongly each stat grows with each Virtue (the game's 1-3 marks per Virtue).
  attunements: Record<"physical" | "magick" | "stability", Record<string, number>>;
}

const ARMOUR_SLOTS: Record<string, ArmourEntry["slot"]> = { Helmets: "Helm", Body: "Cuirass", Legs: "Leggings" };
const AT_VIRTUES: Record<string, string> = { AT_COURAGE: "Courage", AT_SPIRIT: "Spirit", AT_GRACE: "Grace" };
const armourStem = (type: string): string => leafOf(type).replace(/(?:Closed|Open|Melee|Alt)*(?:Helmet|Helm|Body|Torso|Legs)$/, "");
const setWords = (name: string): string[] => name.replace(/'s\b/g, "").split(/\s+/).filter(Boolean);

export function buildArmour(dict: Dict, texts: string[], previous: Record<string, ArmourEntry> | null): Record<string, ArmourEntry> {
  const defs = definitions(texts);
  const pieces: { type: string; name: string; entry: ArmourEntry }[] = [];
  const seen = new Set<string>();
  for (const t of texts) {
    const type = field(t, "TypeName");
    const slot = ARMOUR_SLOTS[/^\/SF\/Upgrades\/Skins\/(\w+)\//.exec(type ?? "")?.[1] ?? ""];
    const name = localized(dict, field(t, "LocalizeTag"));
    const key = defKey(t);
    if (!type || !slot || !name || !key || seen.has(name)) continue;
    const def = defs.get(key) ?? "";
    const stats = /^Armour=\{\n([^}]*)\}/m.exec(def)?.[1];
    if (!stats) continue;
    seen.add(name);
    const stat = (k: string) => Number(new RegExp(`^${k}=([\\d.]+)$`, "m").exec(stats)?.[1] ?? 0);
    const attuned = blockLines(def, "Attunements").join("\n");
    const grades = (stat: string): Record<string, number> => virtueTotals(attuned, stat);
    const rarity = (field(def, "Rarity") ?? "COMMON").toLowerCase();
    pieces.push({
      type,
      name,
      entry: {
        slot,
        set: null,
        rarity: rarity.charAt(0).toUpperCase() + rarity.slice(1),
        physical: stat("Physical"),
        magick: stat("Magick"),
        stability: stat("Stability"),
        requires: virtueTotals(def, "Requirements"),
        attunements: { physical: grades("Physical"), magick: grades("Magick"), stability: grades("Stability") },
      },
    });
  }
  const byStem = new Map<string, string[]>();
  for (const p of pieces) byStem.set(armourStem(p.type), [...(byStem.get(armourStem(p.type)) ?? []), p.name]);
  // Pieces kept from the previous file (empty slots like "Helmless") may be in the
  // older shape, with one requirement or none and no Attunements.
  const none = { physical: {}, magick: {}, stability: {} };
  const older = (e: ArmourEntry): ArmourEntry => {
    const req = e.requires as unknown as { virtue?: string; value?: number } | Record<string, number> | null;
    const requires = !req ? {} : typeof req.virtue === "string" ? { [req.virtue]: Number(req.value) } : (req as Record<string, number>);
    return { ...e, requires, attunements: e.attunements ?? none };
  };
  // A piece the game has renamed would otherwise stay listed under both names.
  const texted = new Set(Object.values(dict).map((v) => (typeof v === "string" ? v.trim() : "")));
  const out: Record<string, ArmourEntry> = Object.fromEntries(Object.entries(previous ?? {}).filter(([k]) => texted.has(k)).map(([k, e]) => [k, older(e)]));
  for (const p of pieces) {
    const group = byStem.get(armourStem(p.type)) ?? [];
    const common = group.length > 1 ? setWords(group[0]!).filter((w) => !["of", "The", "Mask"].includes(w) && group.every((n) => setWords(n).includes(w))) : [];
    out[p.name] = { ...p.entry, set: previous?.[p.name]?.set ?? (common.length ? common.join(" ") : null) };
  }
  return sortedKeys(out);
}

// Each faction's titles list the standing a rank starts and ends at (minXP,
// maxXP). The standing needed for each rank, from rank 0 up, is the gap between
// thresholds: 5,000 to reach title 1, then 5,000, 20,000, 20,000, 30,000, 30,000.
export function buildFactionRanks(texts: string[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const t of texts) {
    const tag = /^SyndicateName=\/SF\/Language\/Syndicates\/(\w+)Name$/m.exec(t)?.[1];
    if (!tag || !/^Titles=\{/m.test(t)) continue;
    const titles = [...t.matchAll(/^level=(\d+)\n[\s\S]*?^minXP=(\d+)\nmaxXP=(\d+)$/gm)]
      .map((m) => ({ level: Number(m[1]), min: Number(m[2]), max: Number(m[3]) }))
      .filter((x) => x.level > 0)
      .sort((a, b) => a.level - b.level);
    if (!titles.length || titles.some((x, i) => x.level !== i + 1)) continue;
    out[`${tag}Syndicate`] = [titles[0]!.min, ...titles.map((x) => x.max - x.min)];
  }
  return sortedKeys(out);
}

export interface RecipeIngredient {
  type: string;
  name: string;
  count: number;
  alt?: string[];
}

export interface RecipeDef {
  name: string;
  station: "Blacksmith" | "Brewing";
  kind: string;
  result: string;
  rarity: string | null;
  fragments: number;
  consumed: boolean;
  gives: number;
  dracs: number;
  seconds: number;
  ingredients: RecipeIngredient[];
  desc: string | null;
  icon: string | null;
  slot?: string;
  scaling?: string[];
  requires?: Record<string, number>;
}

const RECIPES = "/SF/Types/Recipes/";
const VIRTUE_NAMES: Record<string, string> = { AT_COURAGE: "Courage", AT_SPIRIT: "Spirit", AT_GRACE: "Grace" };

function blockLines(t: string, name: string): string[] {
  const lines = t.split("\n");
  const at = lines.indexOf(`${name}={`);
  if (at < 0) return [];
  const out: string[] = [];
  for (let i = at + 1, depth = 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.endsWith("{")) depth++;
    else if (l === "}" || l === "},") depth--;
    if (depth === 0) break;
    out.push(l);
  }
  return out;
}

function virtueTotals(t: string, name: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of blockLines(t, name)) {
    const m = /^(AT_\w+)=(\d+(?:\.\d+)?)$/.exec(l);
    const v = m ? VIRTUE_NAMES[m[1]!] : undefined;
    if (v) out[v] = (out[v] ?? 0) + Number(m![2]);
  }
  return out;
}
const NOT_CRAFTS = /^(WeaponQuality|WeaponAspectManipulation|WeaponTitles)(\/|$)|ReforgeBlueprint$/;

export function recipeKind(type: string, name: string): [RecipeDef["station"], string] | null {
  const folder = type.slice(RECIPES.length, type.lastIndexOf("/"));
  if (NOT_CRAFTS.test(folder) || /ReforgeBlueprint$/.test(type)) return null;
  const top = folder.split("/")[0];
  if (top === "Elixers") return ["Brewing", "Elixirs"];
  if (top === "ColorPalettes") return ["Brewing", "Palettes"];
  if (top === "Consumeables") return ["Brewing", "Pup Treats"];
  if ((top === "Ingots" || top === "Quests") && /Chordstone/.test(name)) return ["Blacksmith", "Chordstones"];
  if (top === "Weapons") return ["Blacksmith", "Weapons"];
  if (top === "Armor") return ["Blacksmith", "Armour"];
  // Tuvalkane forges Pacts from Pact Fragments ("Seek Tuvalkane to forge life anew").
  if (top === "Pacts") return ["Blacksmith", "Pacts"];
  return null;
}

export function buildRecipes(dict: Dict, texts: string[], names: Record<string, string>): Record<string, RecipeDef> {
  const tagOf = new Map<string, string>();
  const descOf = new Map<string, string>();
  for (const t of texts) {
    const type = /^TypeName=(\S+)$/m.exec(t)?.[1];
    const tag = /^LocalizeTag=(\S+)$/m.exec(t)?.[1];
    const desc = /^LocalizeDescTag=(\S+)$/m.exec(t)?.[1];
    if (type && tag && !tagOf.has(type)) tagOf.set(type, tag);
    if (type && desc && !descOf.has(type)) descOf.set(type, desc);
  }
  const text = (tag: string | undefined): string | null => (tag && usable(dict[tag]) ? dict[tag]!.replace(/\r\n?/g, "\n").trim() : null);
  const itemName = (type: string): string => {
    const tag = tagOf.get(type);
    const own = tag ? dict[tag] : undefined;
    if (usable(own)) return own.trim();
    const leaf = leafOf(type);
    for (const k of [type, leaf, leaf.replace(/Item$/, ""), leaf.replace(/(Resource)?(Item)?$/, "")]) if (names[k]) return names[k]!;
    return leaf.replace(/(Resource)?(Item)?$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
  };

  const typeText = new Map<string, string>();
  for (const t of texts) {
    const type = field(t, "TypeName");
    if (type && !typeText.has(type)) typeText.set(type, t);
  }
  const gear = (kind: string, made: string): Pick<RecipeDef, "slot" | "scaling" | "requires"> => {
    const own = typeText.get(made);
    if (!own || (kind !== "Weapons" && kind !== "Armour")) return {};
    const slot = kind === "Weapons" ? WEAPON_SLOTS[field(own, "ProductCategory") ?? ""] : ARMOUR_SLOTS[/\/Skins\/(Helmets|Body|Legs)\//.exec(made)?.[1] ?? ""];
    const attunes = virtueTotals(own, "Attunements");
    const scaling = Object.keys(attunes).sort((a, b) => attunes[b]! - attunes[a]!);
    const requires = virtueTotals(own, "Requirements");
    return { ...(slot ? { slot } : {}), ...(scaling.length ? { scaling } : {}), ...(Object.keys(requires).length ? { requires } : {}) };
  };

  const out: Record<string, RecipeDef> = {};
  for (const t of texts) {
    const type = field(t, "TypeName");
    if (!type?.startsWith(RECIPES) || type in out) continue;
    const result = field(t, "ResultItem");
    if (!result) continue;
    const tag = field(t, "OverrideLocalizeTag") ?? field(t, "LocalizeTag");
    const name = (tag && usable(dict[tag]) ? dict[tag]!.trim() : null) ?? itemName(result.replace("/SF/StoreItems/", "/SF/"));
    const kind = recipeKind(type, name);
    if (!kind) continue;
    // The Pacts folder also holds a base template and an unnamed placeholder that
    // makes the default Pact; only Pacts with their own name are real recipes.
    if (kind[1] === "Pacts" && !(tag && usable(dict[tag]))) continue;
    const ingredients: RecipeIngredient[] = [];
    for (const [, ing, alts, count] of t.matchAll(/\{\nItemType=(\S+)\nAlternativeItemTypes=\{([^}]*)\}\nItemCount=(\d+)/g)) {
      const alt = alts!.split(/[\n,]+/).map((a) => a.trim()).filter((a) => a.startsWith("/"));
      ingredients.push({ type: ing!, name: itemName(ing!), count: Number(count), ...(alt.length ? { alt } : {}) });
    }
    if (!ingredients.length) continue;
    const made = result.replace("/SF/StoreItems/", "/SF/");
    const gives = Math.max(1, Number(field(t, "NumToGive") ?? 1));
    out[type] = {
      name,
      station: kind[0],
      kind: kind[1],
      result: made,
      rarity: field(t, "Rarity") ?? null,
      fragments: Math.max(1, Number(field(t, "NumRequired") ?? 1)),
      consumed: field(t, "ConsumeOnUse") !== "0",
      gives,
      dracs: Number(field(t, "BuildPrice") ?? 0),
      seconds: Number(field(t, "BuildTime") ?? 0),
      ingredients,
      desc: (text(field(t, "LocalizeDescTag")) ?? text(descOf.get(made)))?.replaceAll("|AMOUNT|", String(gives)) ?? null,
      icon: null,
      ...gear(kind[1], made),
    };
  }
  return sortedKeys(out);
}

export interface CraftDef {
  name: string;
  kind: string | null;
  result: string;
  seconds: number;
  icon: string | null;
  slot?: string;
}

const OTHER_CRAFT_KINDS: Record<string, string> = { Pacts: "Pacts", Totems: "Talismans" };

export function buildOtherCrafts(dict: Dict, texts: string[], names: Record<string, string>, recipes: Record<string, RecipeDef>): Record<string, CraftDef> {
  const tagOf = new Map<string, string>();
  for (const t of texts) {
    const type = /^TypeName=(\S+)$/m.exec(t)?.[1];
    const tag = /^LocalizeTag=(\S+)$/m.exec(t)?.[1];
    if (type && tag && !tagOf.has(type)) tagOf.set(type, tag);
  }
  const out: Record<string, CraftDef> = {};
  for (const t of texts) {
    const type = field(t, "TypeName");
    if (!type?.startsWith(RECIPES) || type in recipes || type in out) continue;
    const result = field(t, "ResultItem");
    const seconds = Number(field(t, "BuildTime") ?? 0);
    if (!result || !(seconds > 0)) continue;
    const made = result.replace("/SF/StoreItems/", "/SF/");
    const tag = field(t, "OverrideLocalizeTag") ?? field(t, "LocalizeTag") ?? tagOf.get(made);
    const leaf = leafOf(made);
    const name = (tag && usable(dict[tag]) ? dict[tag]!.trim() : null) ?? names[made] ?? names[leaf] ?? null;
    if (!name) continue;
    const top = type.slice(RECIPES.length).split("/")[0] ?? "";
    out[type] = { name, kind: OTHER_CRAFT_KINDS[top] ?? null, result: made, seconds, icon: null };
  }
  return sortedKeys(out);
}



export interface TemperVariant {
  stats: string[];
  weapons: string[];
}

export interface TemperEntry {
  name: string;
  effect: string;
  origin?: string;
  icon?: string;
  weapons?: string[];
  stats?: TemperVariant[];
}

export interface ManifestEntry {
  tag: string;
  icon: string | null;
  origin: string;
  faction: string;
  body: string;
}

const MANIFESTS = "/SF/Types/Items/Aspects/";
const ASPECT_UPGRADES = "/SF/Types/Items/Aspects/Upgrades/";
const ORIGINS = ["Cassid", "Dendrit", "Fey", "Mendicant", "Ode"];

// Each weapon type's Temper manifest: the Tempers that can roll on it, their
// Origin and their stat upgrades. Manifest records are paired with manifest
// types by order and checked against the name in their LocalizeTag.
export function aspectManifests(texts: string[], tree: TypeTree): Map<string, ManifestEntry[]> {
  const paths = [...tree.keys()].filter((p) => p.startsWith(MANIFESTS) && p.endsWith("AspectManifest") && !p.endsWith("/BaseAspectManifest"));
  const bodies = texts.filter((t) => /^UpgradeEntries=\{/m.test(t) && /^ItemCompatibility=/m.test(t) && /Origin\w+$|AspectManifest"?$/.test(field(t, "LocalizeTag") ?? ""));
  if (!paths.length || paths.length !== bodies.length) return new Map();
  const out = new Map<string, ManifestEntry[]>();
  for (const [i, body] of bodies.entries()) {
    const path = paths[i]!;
    const leaf = path.slice(path.lastIndexOf("/") + 1);
    const tag = field(body, "LocalizeTag") ?? "";
    const named = /(\w+AspectManifest)"?$/.exec(tag)?.[1];
    const origin = /Origin(\w+)$/.exec(tag)?.[1] ?? ORIGINS.find((o) => leaf.startsWith(o));
    if (named ? named !== leaf : !origin || !leaf.startsWith(origin)) return new Map();
    const chunks = body.split(/^(?=Tag=\w+\nIcon=)/m).slice(1);
    out.set(
      path,
      chunks.map((c) => {
        const [, entryTag = "", entryIcon = ""] = /^Tag=(\w+)\nIcon=(\S*)$/m.exec(c) ?? [];
        return { tag: entryTag, icon: entryIcon.startsWith("/") ? entryIcon : null, origin: origin ?? "", faction: (field(c, "Faction") ?? "").replace(/"/g, ""), body: c };
      }),
    );
  }
  return out;
}

// Some Tempers keep their numbers in a separate upgrade record. Those records
// are matched to their types by folder order, using the offset most records
// agree on.
export function aspectUpgrades(texts: string[], tree: TypeTree): Map<string, string> {
  const leaves = [...tree.keys()].filter((p) => p.startsWith(ASPECT_UPGRADES) && !p.slice(ASPECT_UPGRADES.length).includes("/")).map(leafOf);
  const label = (t: string) => /^LocalizeTag="\[HC\] ?(\w+)"$/m.exec(t)?.[1];
  const votes = new Map<number, number>();
  texts.forEach((t, i) => {
    const j = leaves.indexOf(label(t) ?? "");
    if (j >= 0) votes.set(i - j, (votes.get(i - j) ?? 0) + 1);
  });
  const [offset, agree = 0] = [...votes.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  const out = new Map<string, string>();
  if (offset === undefined || agree < leaves.length / 2) return out;
  for (const [j, leaf] of leaves.entries()) {
    const t = texts[j + offset];
    if (!t || !/^ItemCompatibility=\/SF\/Types\/Game\/SFArtifactUpgrade$/m.test(t)) continue;
    const named = label(t);
    if (named && named !== leaf) continue;
    out.set(leaf, t);
  }
  return out;
}

const OWN_STAT_LABELS: Record<string, string> = {
  WEAPON_PROJECTILE_DEFLECTION_DAMAGE_MULTI: "Deflected Damage",
  AVATAR_REGAIN_HEALTH_DECAY_DELAY: "Regain decay delay",
  WEAPON_REGAIN_HEALTH_MULTI: "Regain",
  WEAPON_FIRE_ITERATIONS: "Second cast chance",
  WEAPON_KNOCKDOWN_ON_PROC_CHANCE: "Knockdown chance",
  WEAPON_PARRY_COUNTER_WINDOW: "Parry window",
  WEAPON_STABILITY_DAMAGE_LEGSHOT: "Leg shot Stagger",
  WEAPON_STABILITY_CRIT_CHANCE: "Doubled Stagger chance",
  WEAPON_PROJECTILE_SPEED: "Projectile speed",
  AVATAR_HEAL_RATE: "Life per second",
};
const CHANCE_STATS = new Set(["WEAPON_CRIT_CHANCE", "WEAPON_FORCED_PROC_CHANCE", "WEAPON_KNOCKDOWN_ON_PROC_CHANCE", "WEAPON_FIRE_ITERATIONS", "WEAPON_STABILITY_CRIT_CHANCE"]);
const SYMBOL_QUALIFIERS: Record<string, string> = { CC_AIR_HEAVY: "Aerial Heavy Attacks" };
const SECOND_STATS = new Set(["WEAPON_PARRY_COUNTER_WINDOW", "AVATAR_REGAIN_HEALTH_DECAY_DELAY"]);
const STATUS_EFFECTS: Record<string, [string, string]> = {
  DT_POISON: ["", "Poison"],
  DT_FIRE: ["", "Flame"],
  DT_RADIANT: ["/SF/Language/Menu/DT_RADIANT", "Arcanic"],
  DT_SLASH: ["/SF/Language/Motes/MoteUpgrade_Bleed", "Bleed"],
  DT_PUNCTURE: ["", "Weakness"],
  DT_ELECTRICITY: ["/SF/Language/Menu/DT_ELECTRICITY", "Voltaic"],
};

// Turns an upgrade (type, operation, value) into a short stat line using the
// game's own label for the stat where it has one.
function temperStatText(dict: Dict) {
  const loc = (tag: string, fallback: string): string => {
    const v = dict[tag];
    return usable(v) && !v.includes("|") ? v.trim() : fallback;
  };
  const stagger = loc("/SF/Language/Menu/StabilityDamage", "Stagger");
  const damage = loc("/SF/Language/Upgrades/WEAPON_MELEE_DAMAGE", "Damage");
  const label = (u: RawUpgrade): string | null => {
    if (u.type === "WEAPON_STABILITY_DAMAGE") return stagger;
    if (u.type === "WEAPON_VICTIM_DAMAGE_AMOUNT") return damage;
    if (u.type === "WEAPON_TECHNIQUE_SKILL_UNLOCK") {
      if (u.symbol === "FOCUSED_SKILL_IGNORE_DODGE_COUNT") return "Dodges while Grounded";
      if (u.symbol === "ARROW_SHATTER_STABILITY_DAMAGE") return `${loc("/SF/Language/Skills/ShatterName", "Splinter")} ${stagger}`;
      if (u.symbol === "ARROW_SHATTER_DAMAGE") return `${loc("/SF/Language/Skills/ShatterName", "Splinter")} ${damage}`;
      return null;
    }
    return OWN_STAT_LABELS[u.type] ?? (loc(`/SF/Language/Upgrades/${u.type}`, "") || null);
  };
  const chanceTo = (chance: number, effect: string): string => {
    const game = dict["/SF/Language/Motes/MoteUpgrade_ForcedProcChance"];
    const tpl = usable(game) && game.includes("|CHANCE|") && game.includes("|EFFECT|") ? game : "|CHANCE|% chance to apply |EFFECT|";
    return tpl.replace("|CHANCE|", plain(chance * 100)).replace("|EFFECT|", effect).trim();
  };
  const lines = (ups: RawUpgrade[]): string[] => {
    const out: string[] = [];
    const status = ups.find((u) => u.type === "WEAPON_ELEMENTAL_FX" && STATUS_EFFECTS[u.damage]);
    const named = new Set<string>();
    for (const u of ups) {
      if (u.type === "NONE" || u.type === "WEAPON_ELEMENTAL_FX" || u.op === "SET_BASE") continue;
      if (u.type === "WEAPON_FORCED_PROC_CHANCE" && status) {
        const [tag, fallback] = STATUS_EFFECTS[status.damage]!;
        out.push(chanceTo(u.value, tag ? loc(tag, fallback) : fallback));
        continue;
      }
      const name = label(u);
      if (!name || !Number.isFinite(u.value) || u.value === 0) continue;
      const shown = /MULTIPLY/.test(u.op) || CHANCE_STATS.has(u.type) ? percent(u.value) : SECOND_STATS.has(u.type) ? `${plain(u.value)}s` : plain(u.value);
      const on = named.has(name) && SYMBOL_QUALIFIERS[u.symbol] ? ` on ${SYMBOL_QUALIFIERS[u.symbol]}` : "";
      named.add(name);
      out.push(`${name} ${CHANCE_STATS.has(u.type) ? shown : signed(shown, u.value)}${on}`);
    }
    return out;
  };
  const sub = (t: string): string[] => {
    const out = lines(upgradesIn(t.split(/^ConditionalUpgrades=/m)[0]!.split(/^(?:Script|UnappliedScript)=\{$/m)[0]!));
    const stacks = Number(field(t, "MaxConditionalStacks"));
    const lasts = Number(field(t, "UpgradeDuration"));
    const p = scriptParams(t);
    const n = (k: string): number => Number(p[k]);
    if (p._upgradeDamage && n("_upgradeDamage")) out.push(`${damage} ${signed(plain(n("_upgradeDamage")), n("_upgradeDamage"))}`);
    if (p._upgradeStaggerDamage && n("_upgradeStaggerDamage")) out.push(`${stagger} ${signed(plain(n("_upgradeStaggerDamage")), n("_upgradeStaggerDamage"))}`);
    if (p._spillDamagePct) {
      const text = dict[field(t, "EnhancementTag") ?? ""] ?? "";
      const holes = [...new Set([...text.matchAll(/\|(\w+)\|/g)].map((m) => m[1]))];
      out.push(holes.length === 1 ? text.replace(`|${holes[0]}|`, plain(n("_spillDamagePct") * 100)).trim() : `${percent(n("_spillDamagePct"))} ${damage}`);
    }
    if (p._fearChance) out.push(chanceTo(n("_fearChance"), "Fear"));
    if (p._fearDuration) out.push(`Fear duration ${plain(n("_fearDuration"))}s`);
    if (p._armorReduction) out.push(`${loc("/SF/Language/Upgrades/AVATAR_ARMOUR", "Armour")} -${plain(n("_armorReduction"))}`);
    if (out.length && stacks > 1) out[out.length - 1] += `, up to ${stacks} times`;
    if (out.length && lasts > 0) out[out.length - 1] += ` for ${plain(lasts)}s`;
    return out;
  };
  return { lines, sub };
}

// One entry per Temper: in-game name and description, Origin, the weapons it
// can roll on, and its stat lines. Where values differ by weapon type the
// variants are grouped by the weapons they apply to.
export function buildTempers(
  dict: Dict,
  texts: string[],
  manifests: Map<string, ManifestEntry[]> = new Map(),
  weaponNames: Record<string, string> = {},
  subUpgrades: Map<string, string> = new Map(),
): Record<string, TemperEntry> {
  const icons = new Map<string, string>();
  const weapons = new Map<string, Set<string>>();
  const onManifest = new Map<string, Set<string>>();
  for (const entries of manifests.values()) for (const e of entries) if (e.icon && !icons.has(e.tag)) icons.set(e.tag, e.icon);
  for (const t of texts) {
    const type = field(t, "TypeName");
    const manifest = field(t, "AspectManifest");
    const name = type ? weaponNames[type] : undefined;
    if (!name || !manifest) continue;
    (onManifest.get(manifest) ?? onManifest.set(manifest, new Set()).get(manifest)!).add(name);
    for (const e of manifests.get(manifest) ?? []) (weapons.get(e.tag) ?? weapons.set(e.tag, new Set()).get(e.tag)!).add(name);
  }
  const text = temperStatText(dict);
  const variants = new Map<string, Map<string, Set<string>>>();
  const origins = new Map<string, Set<string>>();
  for (const [path, entries] of manifests) {
    const held = onManifest.get(path);
    for (const e of entries) {
      if (e.faction) (origins.get(e.tag) ?? origins.set(e.tag, new Set()).get(e.tag)!).add(e.origin);
      if (!held?.size) continue;
      const own = text.lines(upgradesIn(e.body.split(/^SubUpgrades=/m)[0]!));
      const subLeaf = /^SubUpgrades=\{\n"?([\w/]+)"?\n\}/m.exec(e.body)?.[1];
      const subText = subLeaf ? subUpgrades.get(leafOf(subLeaf)) : undefined;
      const fromSub = subText ? text.sub(subText) : [];
      const stats = fromSub.length ? fromSub : own;
      if (!stats.length) continue;
      const byStats = variants.get(e.tag) ?? variants.set(e.tag, new Map()).get(e.tag)!;
      const key = JSON.stringify(stats);
      const set = byStats.get(key) ?? byStats.set(key, new Set()).get(key)!;
      for (const w of held) set.add(w);
    }
  }
  const out: Record<string, TemperEntry> = {};
  for (const t of texts) {
    const type = field(t, "TypeName");
    if (!type?.startsWith("/SF/Types/Items/Aspects/Tempers/")) continue;
    const key = type.slice(type.lastIndexOf("/") + 1);
    const name = localized(dict, field(t, "LocalizeTag"));
    const effect = localized(dict, field(t, "LocalizeDescTag"));
    if (!name || !effect) continue;
    const on = [...(weapons.get(key) ?? [])].sort((a, b) => a.localeCompare(b));
    const from = [...(origins.get(key) ?? [])];
    const origin = from.length === 1 ? localized(dict, `/SF/Language/Menu/Origin_${from[0]!.toUpperCase()}`) : null;
    const stats = [...(variants.get(key) ?? new Map<string, Set<string>>())]
      .map(([k, ws]) => ({ stats: JSON.parse(k) as string[], weapons: [...ws].sort((a, b) => a.localeCompare(b)) }))
      .sort((a, b) => b.weapons.length - a.weapons.length || a.stats.join().localeCompare(b.stats.join()));
    out[key] = {
      name,
      effect,
      ...(origin ? { origin } : {}),
      ...(icons.has(key) ? { icon: icons.get(key)! } : {}),
      ...(on.length ? { weapons: on } : {}),
      ...(stats.length ? { stats: stats.length === 1 ? [{ stats: stats[0]!.stats, weapons: [] }] : stats } : {}),
    };
  }
  return sortedKeys(out);
}

export interface TotemEntry {
  types: string[];
  animal: string;
  enhances: string;
  description: string;
  effect: string;
  base: string[][];
  grip: string[][];
}

// What sets a Totem off, from the condition in its record. Only for Totems the
// previous list has no trigger for: the condition doesn't tell per-Rune-Charge
// bonuses from Pull Smite effects, so the known ones keep theirs.
function totemTrigger(def: string): string {
  const condition = /ConditionalUpgrades=\{\s*\S*\/(\w+)/.exec(def)?.[1];
  if (!condition) return "Runes (Passive)";
  if (/Soul(Collect|Steal)/.test(condition)) return "Pull Smite";
  if (/RuneSuccess/.test(condition)) return "Rune Activation";
  if (/^OnSmite/.test(condition)) return "Smite Proc";
  return "";
}

export type GameValues = (type: string, def: string, variant?: number) => Promise<Record<string, string[]> | null>;

export async function buildTotemData(dict: Dict, texts: string[], previous: Record<string, TotemEntry> | null, values: GameValues): Promise<Record<string, TotemEntry>> {
  const defs = definitions(texts);
  const out: Record<string, TotemEntry> = {};
  for (const t of texts) {
    const type = field(t, "TypeName");
    if (!type?.startsWith("/SF/Upgrades/Totems/")) continue;
    const name = localized(dict, field(t, "LocalizeTag"));
    const key = defKey(t);
    const def = key ? defs.get(key) : undefined;
    const text = def ? localized(dict, field(def, "EnhancementTag")) : null;
    if (name && out[name] && !out[name]!.types.includes(type)) out[name]!.types.push(type);
    if (!name || !def || !text || out[name]) continue;
    const order = [...new Set([...text.matchAll(/\|(\w+)\|/g)].map((m) => m[1]!))];
    const base = order.length ? await values(type, def) : null;
    const grip = order.length ? await values(type, def, 1) : null;
    const prev = previous?.[name];
    out[name] = {
      types: [type],
      animal: prev?.animal ?? /\/Animals\/(\w+?)(?:Spirit)?\.png$/.exec(field(t, "Icon") ?? "")?.[1] ?? "",
      enhances: prev?.enhances || totemTrigger(def),
      description: localized(dict, field(t, "LocalizeDescTag")) ?? "",
      effect: text.replace(/\|(\w+)\|/g, (_m, k: string) => `$${order.indexOf(k) + 1}`),
      base: order.map((k) => base?.[k] ?? []),
      grip: order.map((k) => grip?.[k] ?? base?.[k] ?? []),
    };
  }
  return sortedKeys(out);
}

export function buildPactArtTexts(dict: Dict, texts: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of texts) {
    const tag = /^LocalizeTag=(\/SF\/Language\/Pacts\/\S+)$/m.exec(t)?.[1];
    if (!tag || !/^FusionLimit=/m.test(t)) continue;
    const name = localized(dict, tag);
    const desc = localized(dict, field(t, "LocalizeDescTag"));
    if (name && desc && !out[name]) out[name] = desc;
  }
  return sortedKeys(out);
}
