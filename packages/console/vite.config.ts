// The console is built into `dist/`, which the host serves as its static allowlist (packages/host/src/server/assets.ts):
// three files with fixed names, so the allowlist stays three exact names and no hashed name has to be matched.
// `npm run dev -w @pivot/console` serves the source with hot reload and proxies the API to a running Pivot (PIVOT_URL).
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const HOST = process.env.PIVOT_URL ?? "http://127.0.0.1:4780";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist",
    // dist/ holds a tracked .gitkeep (the release archive needs the directory to exist), which an emptied outDir would delete.
    emptyOutDir: false,
    assetsDir: "",
    // The page is one script and one stylesheet; the host sends no cache headers, so a fixed name never goes stale.
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        entryFileNames: "app.js",
        assetFileNames: (asset) => (asset.names.some((name) => name.endsWith(".css")) ? "app.css" : "[name][extname]"),
      },
    },
  },
  server: {
    proxy: {
      // The host admits a write only when its Origin is the host's own address, so the proxy says it is the host.
      "/api": {
        target: HOST,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (request) => request.setHeader("origin", HOST));
        },
      },
    },
  },
});
