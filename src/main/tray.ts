import { Menu, Tray, nativeImage, type NativeImage } from "electron";

/** Draws the tray glyph in code (a ring with a centre dot) so there are no binary assets. */
function makeTrayIcon(): NativeImage {
  const size = 32; // rendered at scaleFactor 2 => 16pt
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const isMac = process.platform === "darwin";
  const shade = isMac ? 0 : 255; // mac: template image (alpha only); others: white glyph
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const ring = d >= 10.5 && d <= 14.5;
      const dot = d <= 5;
      const i = (y * size + x) * 4;
      if (ring || dot) {
        buf[i] = shade; // B
        buf[i + 1] = shade; // G
        buf[i + 2] = shade; // R
        buf[i + 3] = 255; // A
      }
    }
  }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: 2 });
  if (isMac) img.setTemplateImage(true);
  return img;
}

export type TrayActions = {
  openDashboard: () => void;
  toggleChat: () => void;
  quit: () => void;
};

export class TrayController {
  private tray: Tray | null = null;
  constructor(private readonly actions: TrayActions) {}

  setVisible(visible: boolean): void {
    if (visible && !this.tray) {
      this.tray = new Tray(makeTrayIcon());
      this.tray.setToolTip("Fluely");
      this.tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "Open dashboard", click: () => this.actions.openDashboard() },
          { label: "Show / hide chat", click: () => this.actions.toggleChat() },
          { type: "separator" },
          { label: "Quit Fluely", click: () => this.actions.quit() },
        ]),
      );
    } else if (!visible && this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }

  get isVisible(): boolean {
    return this.tray !== null;
  }
}
