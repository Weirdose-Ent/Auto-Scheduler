import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The phone site (view-only). Build: npm run mobile:build -> mobile/dist
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react()],
  server: { port: 1430 },
  build: { outDir: "dist", emptyOutDir: true },
});
