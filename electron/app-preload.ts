// What the dashboard can ask of the desktop app: saving a loadout as an image
// and picking the folder for those images.

import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("sfhelperApp", {
  saveLoadoutImage: (shot: unknown) => ipcRenderer.invoke("image:save", shot),
  imageFolder: () => ipcRenderer.invoke("image:folder"),
  chooseImageFolder: () => ipcRenderer.invoke("image:choose-folder"),
  resetImageFolder: () => ipcRenderer.invoke("image:reset-folder"),
  showImage: (path: string) => ipcRenderer.invoke("image:show", path),
});
