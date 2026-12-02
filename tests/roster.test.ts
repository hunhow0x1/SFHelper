import { describe, expect, it } from "vitest";
import { buildRoster } from "../src/server/roster";

describe("the Mastery roster", () => {
  const game = (name: string, slot: string, grip: string | null) => ({ name, slot, style: null, damage: null, grip });
  const arsenal = {
    weapons: {
      a: game("Loksprik", "Primary", "Short Blade"),
      b: game("Marrow's Bane", "Primary", "Long Blade"),
      c: game("Orst-III", "Primary", "Heavy"),
      d: game("Goody's Edge", "Sidearm", "Short Blade"),
      e: game("Odd One", "Primary", null),
    },
    pacts: { p: "Ode Tempest", q: "Ode Shrike" },
  };

  it("lists the game's weapons, classed by the grip the game gives them", () => {
    const roster = buildRoster(arsenal);
    expect(roster.weapons).toEqual({
      "Goody's Edge": { class: "Short Blade", slot: "Sidearm" },
      Loksprik: { class: "Short Blade", slot: "Primary" },
      "Marrow's Bane": { class: "Long Blade", slot: "Primary" },
      "Odd One": { class: "Other", slot: "Primary" },
      "Orst-III": { class: "Heavy", slot: "Primary" },
    });
    expect(Object.keys(roster.pacts)).toEqual(["Ode Shrike", "Ode Tempest"]);
  });

  it("passes on the Damage each Craftwork adds, when the game data has it", () => {
    const roster = buildRoster({
      weapons: {
        a: { ...game("Farilwyd", "Primary", "Polearm"), craftDamage: [4, 8, 12, 16, 20] },
        b: { ...game("Unsula", "Primary", "Short Blade"), craftDamage: [2, 4, 6, 8, 10] },
        c: { ...game("Broken", "Primary", "Heavy"), craftDamage: [4, 8] },
      },
    });
    expect(roster.weapons).toEqual({
      Broken: { class: "Heavy", slot: "Primary" },
      Farilwyd: { class: "Polearm", slot: "Primary", craftDamage: [4, 8, 12, 16, 20] },
      Unsula: { class: "Short Blade", slot: "Primary", craftDamage: [2, 4, 6, 8, 10] },
    });
  });

  it("is empty without game data", () => {
    expect(buildRoster(null)).toEqual({ weapons: {}, pacts: {} });
  });
});
