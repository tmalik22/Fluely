// Sandboxed preload (CommonJS). Exposes exactly { on, send, invoke } plus the platform.
// Origin checks live in main; this bridge stays deliberately thin.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

contextBridge.exposeInMainWorld("bridge", {
  platform: process.platform,
  on(channel: string, listener: (...args: unknown[]) => void) {
    const wrapped = (_event: IpcRendererEvent, ...args: unknown[]) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  send(channel: string, ...args: unknown[]) {
    ipcRenderer.send(channel, ...args);
  },
  invoke(channel: string, ...args: unknown[]) {
    return ipcRenderer.invoke(channel, ...args);
  },
});
