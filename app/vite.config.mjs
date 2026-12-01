import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/* The dev API listens on 5002 unless dev-all was told otherwise; it exports the
   choice here so the proxy, the catalogue and live sync always agree. */
const apiPort = Number(process.env.DEV_API_PORT) || 5002;
const api = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  plugins: [react()],
  // @excalidraw/excalidraw reads this at build time.
  define: { "process.env.IS_PREACT": JSON.stringify("false") },
  build: {
    outDir: "dist",
    sourcemap: false,
    chunkSizeWarningLimit: 6000,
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
