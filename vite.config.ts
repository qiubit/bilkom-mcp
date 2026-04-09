import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const currentFilePath = fileURLToPath(import.meta.url);
const rootDir = dirname(currentFilePath);
const appEntry = process.env.APP_ENTRY === "purchase-handoff" ? "purchase-handoff" : "connections";
const appEntryFile = resolve(rootDir, "src", "apps", `${appEntry}.html`);

export default defineConfig({
  root: resolve(rootDir, "src", "apps"),
  plugins: [viteSingleFile()],
  build: {
    outDir: resolve(rootDir, "src", "apps", "dist"),
    emptyOutDir: appEntry === "connections",
    rollupOptions: {
      input: appEntryFile
    }
  }
});
