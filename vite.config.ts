// @ts-expect-error The Vite configuration runs in Node; the app has no Node type dependency.
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const publicReleaseWallpapers = ["lol-default.webp", "val-default.webp"] as const;

function publicReleaseArtwork(): Plugin {
  return {
    name: "public-release-wallpaper-allowlist",
    apply: "build",
    generateBundle() {
      for (const file of publicReleaseWallpapers) {
        const relative = "default-art/" + file;
        this.emitFile({
          type: "asset",
          fileName: relative,
          source: readFileSync(new URL("./public/" + relative, import.meta.url)),
        });
      }
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    tailwindcss(),
    ...(mode === "public-release" ? [publicReleaseArtwork()] : []),
  ],
  publicDir: mode === "public-release" ? false : "public",
  clearScreen: false,
}));
