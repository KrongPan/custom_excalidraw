import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  // Served by the boards app at /drawdb/, with its own static mount and a
  // history fallback so /drawdb/editor/diagrams/<id> reloads work.
  base: "/drawdb/",
});
