import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageFileName, shotOf, writeNew } from "../electron/imageFiles";
import { getSettings, updateSettings } from "../src/server/settings";

describe("loadout image files", () => {
  it("names the file after the loadout, without characters Windows or Linux refuse", () => {
    expect(imageFileName("Sirin - Archer", "png")).toBe("Sirin - Archer.png");
    expect(imageFileName("Duelo", "jpeg")).toBe("Duelo.jpg");
    expect(imageFileName('Bow/Spear: "best"?', "png")).toBe("Bow Spear best.png");
    expect(imageFileName("..hidden..", "png")).toBe("hidden.png");
    expect(imageFileName("  ", "png")).toBe("Loadout.png");
    expect(imageFileName("CON", "png")).toBe("CON loadout.png");
    expect(imageFileName("x".repeat(300), "png")).toBe(`${"x".repeat(80)}.png`);
  });

  it("keeps earlier images instead of writing over them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sfh-images-"));
    expect(await writeNew(dir, "Duelo.png", Buffer.from("one"))).toBe(join(dir, "Duelo.png"));
    expect(await writeNew(dir, "Duelo.png", Buffer.from("two"))).toBe(join(dir, "Duelo (2).png"));
    expect((await readdir(dir)).sort()).toEqual(["Duelo (2).png", "Duelo.png"]);
    expect(await readFile(join(dir, "Duelo.png"), "utf8")).toBe("one");
  });

  it("takes only a complete card from the page", () => {
    const shot = { name: "Duelo", css: "body{}", rootStyle: "", rootClass: "", html: "<div></div>" };
    expect(shotOf(shot)).toEqual(shot);
    expect(shotOf({ ...shot, html: 5 })).toBeNull();
    expect(shotOf({ ...shot, name: "x".repeat(201) })).toBeNull();
    expect(shotOf(null)).toBeNull();
  });
});

describe("loadout image settings", () => {
  let home: string | undefined;
  beforeEach(async () => {
    home = process.env.SFHELPER_HOME;
    process.env.SFHELPER_HOME = await mkdtemp(join(tmpdir(), "sfh-imageset-"));
  });
  afterEach(() => {
    if (home === undefined) delete process.env.SFHELPER_HOME;
    else process.env.SFHELPER_HOME = home;
  });

  it("are PNG in the default folder until changed", async () => {
    expect(await getSettings()).toMatchObject({ imageFormat: "png", imageFolder: null });
    await updateSettings({ imageFormat: "jpeg" });
    expect((await getSettings()).imageFormat).toBe("jpeg");
    await updateSettings({ imageFormat: "gif" });
    expect((await getSettings()).imageFormat).toBe("jpeg");
  });

  it("take a folder only from the app's own folder picker", async () => {
    const dir = join(tmpdir(), "Loadout images");
    await updateSettings({ imageFolder: dir });
    expect((await getSettings()).imageFolder).toBeNull();
    await updateSettings({ imageFolder: dir }, true);
    expect((await getSettings()).imageFolder).toBe(dir);
    await updateSettings({ imageFolder: "relative/folder" }, true);
    expect((await getSettings()).imageFolder).toBe(dir);
    await updateSettings({ imageFolder: null });
    expect((await getSettings()).imageFolder).toBeNull();
  });
});
