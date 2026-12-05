import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { runsApi } from "./server-plugin.ts";

export default defineConfig({
  plugins: [react(), runsApi()],
  server: { port: 5173 },
});
