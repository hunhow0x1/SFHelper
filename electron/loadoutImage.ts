// Loadout images: the dashboard sends an opened loadout card along with its own
// styles and theme; it's drawn in a hidden window from the local server (so the
// bundled fonts and game icons load) and saved as PNG or JPEG in the folder
// chosen in Settings.

import { app, BrowserWindow, dialog, ipcMain, shell, type WebContents } from "electron";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { getSettings, updateSettings, type ImageFormat } from "../src/server/settings";
import { imageFileName, shotOf, writeNew, type LoadoutShot, type SavedImage } from "./imageFiles";

// The page draws the card 1,496 px wide (index.html `.lo-shot`), the width a
// loadout has in the default window.
const SHOT_WIDTH = 1496;
const RENDER_TIMEOUT_MS = 20_000;
const JPEG_QUALITY = 92;

export const defaultImageFolder = (): string => join(app.getPath("pictures"), "SFHelper");

// Run in the hidden page: the card's size, and putting the card in (waiting for
// its fonts and icons) before measuring it.
const MEASURE = `(() => {
  const box = document.body.firstElementChild.getBoundingClientRect();
  return { width: Math.ceil(box.width), height: Math.ceil(box.height) };
})()`;
const FILL_PAGE = `async (shot) => {
  const style = document.createElement("style");
  style.textContent = shot.css;
  document.head.append(style);
  const root = document.documentElement;
  root.setAttribute("style", shot.rootStyle);
  root.className = shot.rootClass;
  document.body.className = "loshot";
  document.body.innerHTML = shot.html;
  document.body.offsetHeight;
  await document.fonts.ready;
  await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
  return ${MEASURE};
}`;

export async function renderShot(pageUrl: string, shot: LoadoutShot, format: ImageFormat): Promise<Buffer> {
  const win = new BrowserWindow({
    show: false,
    width: SHOT_WIDTH,
    height: 900,
    useContentSize: true,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Drawing the image took too long.")), RENDER_TIMEOUT_MS);
  });
  const draw = async (): Promise<Buffer> => {
    await win.loadURL(pageUrl);
    let size = (await win.webContents.executeJavaScript(`(${FILL_PAGE})(${JSON.stringify(shot)})`)) as { width: number; height: number };
    // The card can still change height while late fonts settle, so fit the
    // window to it until its size holds.
    for (let tries = 0; tries < 5; tries += 1) {
      if (!(size.width > 0 && size.height > 0)) throw new Error("The loadout came out empty.");
      win.setContentSize(size.width, size.height);
      await win.webContents.executeJavaScript("new Promise((done) => setTimeout(done, 150))");
      const now = (await win.webContents.executeJavaScript(MEASURE)) as { width: number; height: number };
      if (now.width === size.width && now.height === size.height) break;
      size = now;
    }
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: size.width, height: size.height });
    if (image.isEmpty()) throw new Error("The image came out empty.");
    return format === "jpeg" ? image.toJPEG(JPEG_QUALITY) : image.toPNG();
  };
  try {
    return await Promise.race([draw(), timeout]);
  } finally {
    clearTimeout(timer);
    win.destroy();
  }
}

export interface ImageIpcOptions {
  // The blank page the card is drawn on, served by the local server.
  pageUrl: () => string | null;
  // Only this window's page may save images or change the folder.
  owner: () => BrowserWindow | null;
  log: (msg: string) => void;
}

export function handleLoadoutImages(o: ImageIpcOptions): void {
  const saved = new Set<string>();
  const fromOwner = (wc: WebContents): boolean => {
    const win = o.owner();
    return !!win && !win.isDestroyed() && win.webContents === wc;
  };
  const folderInfo = async () => {
    const folder = (await getSettings()).imageFolder;
    return { folder: folder ?? defaultImageFolder(), custom: folder !== null };
  };

  ipcMain.handle("image:folder", (e) => (fromOwner(e.sender) ? folderInfo() : null));
  ipcMain.handle("image:choose-folder", async (e) => {
    const win = o.owner();
    if (!win || !fromOwner(e.sender)) return null;
    const picked = await dialog.showOpenDialog(win, {
      title: "Where to save loadout images",
      defaultPath: (await folderInfo()).folder,
      buttonLabel: "Choose folder",
      properties: ["openDirectory", "createDirectory"],
    });
    const dir = picked.filePaths[0];
    if (!picked.canceled && dir) await updateSettings({ imageFolder: dir }, true);
    return folderInfo();
  });
  ipcMain.handle("image:reset-folder", async (e) => {
    if (!fromOwner(e.sender)) return null;
    await updateSettings({ imageFolder: null });
    return folderInfo();
  });
  ipcMain.handle("image:save", async (e, raw: unknown): Promise<SavedImage | { error: string }> => {
    if (!fromOwner(e.sender)) return { error: "Not allowed." };
    const shot = shotOf(raw);
    const url = o.pageUrl();
    if (!shot || !url) return { error: "Couldn't read this loadout." };
    try {
      const { imageFormat, imageFolder } = await getSettings();
      const data = await renderShot(url, shot, imageFormat);
      const dir = imageFolder ?? defaultImageFolder();
      await mkdir(dir, { recursive: true });
      const path = await writeNew(dir, imageFileName(shot.name, imageFormat), data);
      saved.add(path);
      return { path, file: basename(path) };
    } catch (err) {
      o.log(`Couldn't save a loadout image: ${(err as Error).message}`);
      return { error: (err as Error).message };
    }
  });
  ipcMain.handle("image:show", (e, path: unknown) => {
    if (fromOwner(e.sender) && typeof path === "string" && saved.has(path)) shell.showItemInFolder(path);
  });
}
