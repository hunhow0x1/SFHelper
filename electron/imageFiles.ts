// What a saved loadout image needs that doesn't involve Electron: checking what
// the page sent, naming the file, and writing it without replacing another.

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ImageFormat } from "../src/server/settings";

export interface LoadoutShot {
  name: string;
  css: string;
  rootStyle: string;
  rootClass: string;
  html: string;
}

export interface SavedImage {
  path: string;
  file: string;
}

const MAX_TEXT = 4 * 1024 * 1024;

export function shotOf(v: unknown): LoadoutShot | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const text = (k: string, max: number): string | null => {
    const s = o[k];
    return typeof s === "string" && s.length <= max ? s : null;
  };
  const shot = { name: text("name", 200), css: text("css", MAX_TEXT), rootStyle: text("rootStyle", 20_000), rootClass: text("rootClass", 500), html: text("html", MAX_TEXT) };
  return Object.values(shot).every((s) => s !== null) ? (shot as LoadoutShot) : null;
}

// The loadout's name as a file name that Windows and Linux both accept.
export function imageFileName(name: string, format: ImageFormat): string {
  let base = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|[.\s]+$/g, "")
    .slice(0, 80)
    .trim();
  if (!base) base = "Loadout";
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base = `${base} loadout`;
  return `${base}.${format === "jpeg" ? "jpg" : "png"}`;
}

// Writes next to any earlier image of the same loadout instead of over it:
// "Name.png", "Name (2).png", …
export async function writeNew(dir: string, file: string, data: Buffer): Promise<string> {
  const dot = file.lastIndexOf(".");
  for (let n = 1; n < 1000; n += 1) {
    const path = join(dir, n === 1 ? file : `${file.slice(0, dot)} (${n})${file.slice(dot)}`);
    try {
      await writeFile(path, data, { flag: "wx" });
      return path;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new Error("There are already 999 images with this loadout's name.");
}
