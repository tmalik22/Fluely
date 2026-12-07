import type { Bridge } from "../../shared/ipc.js";

declare global {
  interface Window {
    bridge: Bridge;
  }
}

export const bridge: Bridge = window.bridge;
