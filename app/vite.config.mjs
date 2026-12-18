import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/* The dev API listens on 5002 unless dev-all was told otherwise; it exports the
   choice here so the proxy, the catalogue and live sync always agree. */
const apiPort = Number(process.env.DEV_API_PORT) || 5002;
const api = `http://127.0.0.1:${apiPort}`;

/* Everything an editor page needs on first paint (React and Excalidraw's eager
   code) goes into one `vendor` chunk, so a deploy that only touches app/src
   leaves its hashed filename alone. Excalidraw also lazy-loads its locales,
   CodeMirror and the font subsetter; those stay out because only modules
   reachable from an entry through static imports qualify. */
function loadedUpFront(id, getModuleInfo, seen = new Map()) {
  if (seen.has(id)) return seen.get(id);
  seen.set(id, false); // cuts import cycles
  const info = getModuleInfo(id);
  const up = Boolean(info) && (info.isEntry || info.importers.some((parent) => loadedUpFront(parent, getModuleInfo, seen)));
  seen.set(id, up);
  return up;
}

export default defineConfig({
  plugins: [react()],
  // @excalidraw/excalidraw reads this at build time.
  define: { "process.env.IS_PREACT": JSON.stringify("false") },
  build: {
    outDir: "dist",
    sourcemap: false,
    chunkSizeWarningLimit: 6000,
    rollupOptions: {
      output: {
        manualChunks(id, { getModuleInfo }) {
          if (!id.includes("/node_modules/") || /\.css(\?|$)/.test(id)) return undefined;
          return loadedUpFront(id, getModuleInfo) ? "vendor" : undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": api,
      "/scenes": api,
      // The catalogue page, its thumbnails/logo and the scene copies are
      // rendered by the API; without this the gallery on :5173 404s.
      "/gallery": api,
      // Live sync is a WebSocket on the API. ws:true keeps the upgrade, which
      // is the difference between collaboration and a silent retry loop.
      "/ws": { target: api.replace("http://", "ws://"), ws: true },
    },
  },
});
