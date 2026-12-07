import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// One renderer bundle; every window loads it at https://app.localhost/#/<route>.
export default defineConfig({
  root: "src/renderer",
  base: "/",
  plugins: [react()],
  build: {
    outDir: "../../dist/renderer",
    emptyOutDir: true,
    target: "chrome130",
  },
});
