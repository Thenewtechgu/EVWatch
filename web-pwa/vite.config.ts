import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "push-sw.js"],
      workbox: {
        importScripts: ["push-sw.js"],
      },
      manifest: {
        name: "BatterySafe",
        short_name: "BatterySafe",
        description: "Giám sát an toàn pin xe điện thời gian thực",
        theme_color: "#0f172a",
        background_color: "#090d16",
        display: "standalone",
        orientation: "portrait",
        start_url: "/",
        icons: [
          {
            src: "icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any maskable",
          },
        ],
      },
    }),
  ],
});
