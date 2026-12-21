import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error The local preview middleware is plain Node JavaScript without a declaration file.
import { previewLibrary } from "./scripts/preview-library.mjs";

const publicReleaseFiles = [
  "brand/mymoment-vault-c-192.png",
  "default-art/lol-default.webp",
  "default-art/val-default.webp",
  "default-art/val-red-ribbon.png",
  "default-art/val-red-streaks.png",
] as const;

function publicReleaseArtwork(): Plugin {
  return {
    name: "public-release-allowlist",
    apply: "build",
    generateBundle() {
      for (const relative of publicReleaseFiles) {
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
    previewLibrary(),
    ...(mode === "public-release" ? [publicReleaseArtwork()] : []),
  ],
  // Release builds emit only the three explicit files above. Every game asset
  // is fetched through the native artwork cache instead of being bundled.
  publicDir: mode === "public-release" ? false : "public",
  clearScreen: false,
}));

