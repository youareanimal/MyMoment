/// <reference types="vite/client" />
import type { Game } from "./model";

type Index = {
  portrait: Record<string, string>;
  backdrop: Record<string, string>;
  splash?: Record<string, string>;
};

const manifests: Record<string, Index> = import.meta.env.MODE === "public-release" ? {} : import.meta.glob<Index>("./*-art.json", {
  eager: true,
  import: "default",
});
export const hasLocalArtwork = Object.keys(manifests).length > 0;
const keyFor = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{Z}\s]/gu, "");
const tables = (["lol", "val"] as const).map((game) => {
  const data = manifests["./" + game + "-art.json"];
  const table = (values: Record<string, string> = {}) => {
    const output = new Map<string, string>();
    const conflicted = new Set<string>();
    for (const [label, path] of Object.entries(values)) {
      const key = keyFor(label);
      if (
        !key ||
        !path.startsWith("/game-art/" + game + "/") ||
        conflicted.has(key)
      )
        continue;
      if (output.has(key) && output.get(key) !== path) {
        output.delete(key);
        conflicted.add(key);
      } else output.set(key, path);
    }
    return output;
  };
  return {
    game,
    portraits: table(data?.portrait),
    maps: table(data?.backdrop),
    splashes: table(Object.fromEntries(Object.entries(data?.splash ?? {}).filter(([, path]) =>
      path.startsWith("/game-art/" + game + "/match-splash/") &&
      /^[a-z0-9_-]+\.(?:webp|png|jpe?g)$/i.test(path.split("/").at(-1) ?? "") &&
      !path.includes("..")
    ))),
  };
});

export function matchArtwork(
  game: Game,
  hero?: string,
  map?: string,
  heroEn?: string,
) {
  const table = tables.find((entry) => entry.game === game);
  // iCreate can send a localized epithet plus name; the champion code is stable.
  const byCode =
    game === "lol" && heroEn ? table?.portraits.get(keyFor(heroEn)) : undefined;
  return {
    portrait: byCode ?? (hero ? table?.portraits.get(keyFor(hero)) : undefined),
    backdrop: map ? table?.maps.get(keyFor(map)) : undefined,
    splash: (heroEn ? table?.splashes.get(keyFor(heroEn)) : undefined) ??
      (hero ? table?.splashes.get(keyFor(hero)) : undefined),
  };
}
