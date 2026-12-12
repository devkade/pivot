// The console is built into `dist/`, which the host serves as its static allowlist (packages/host/src/server/assets.ts):
// fixed names, including the on-demand diagram renderer, so no requested path is joined without an exact allowlist.
// `pnpm --filter @pivot/console run dev` serves the source with hot reload and proxies the API to a running Pivot (PIVOT_URL).
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { devApi } from "./dev-proxy.ts";

const HOST = process.env.PIVOT_URL ?? "http://127.0.0.1:4780";

export default defineConfig({
  plugins: [react(), tailwindcss(), devApi(HOST)],
  build: {
    outDir: "dist",
    // dist/ holds a tracked .gitkeep (the release archive needs the directory to exist), which an emptied outDir would delete.
    emptyOutDir: false,
    assetsDir: "",
    // The page is one script and one stylesheet under fixed names. The host serves them with `no-cache` and an ETag
    // (server/index.ts), so a browser revalidates each load and a changed build shows at once.
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        // One on-demand chunk keeps diagrams off the startup path without widening the host to arbitrary asset paths.
        chunkFileNames: "[name].js",
        entryFileNames: "app.js",
        assetFileNames: (asset) => (asset.names.some((name) => name.endsWith(".css")) ? "app.css" : "[name][extname]"),
      },
    },
  },
  // Loopback only: the dev server has no door of its own, and `/api` through it reaches a running Pivot (dev-proxy.ts).
  server: { host: "127.0.0.1" },
});
