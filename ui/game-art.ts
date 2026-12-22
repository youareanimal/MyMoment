/// <reference types="vite/client" />
import { useSyncExternalStore } from "react";
import type { Game } from "./model";
import { verifiedValMapKey } from "./val-map-art";
import lolIndex from "./lol-art.json";
import valIndex from "./val-art.json";
import { aliases as catalogAliases } from "./valorant-online.json";
import { portraits as communityPortraits } from "./valorant-communitydragon.json";
import { artKey as keyFor, artworkUrl, uniqueArtAliases, lolMapId, lolPortraitCode } from "./online-art";

type Index = {
  portrait: Record<string, string>;
  backdrop: Record<string, string>;
  splash?: Record<string, string>;
};

const manifests: Record<string, Index> = import.meta.glob<Index>("./*-art.json", {
  eager: true,
  import: "default",
});
export const hasLocalArtwork = Object.keys(manifests).length > 0;
// The public release does not embed game art. Keep static assets for the
// local Vite preview, but force the desktop release through native cache URLs.
const useBundledArtwork = import.meta.env.MODE !== "public-release";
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
    splashes: table(data?.splash),
    maps: table(data?.backdrop),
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
    useBundledArtwork && game === "lol" && heroEn ? table?.portraits.get(keyFor(heroEn)) : undefined;
  const online = fetchArtwork(game, hero, map, heroEn);
  const localPortrait = useBundledArtwork && hero ? table?.portraits.get(keyFor(hero)) : undefined;
  const localSplash =
    useBundledArtwork && hero ? table?.splashes.get(keyFor(hero)) : undefined;
  const localSplashEn = useBundledArtwork && heroEn ? table?.splashes.get(keyFor(heroEn)) : undefined;
  const splashFallback = game === "val" ? (localSplash ?? localPortrait) : localPortrait;
  return {
    portrait: byCode ?? localPortrait ?? (useBundledArtwork && hero ? table?.portraits.get(keyFor(hero)) : undefined) ?? online.portrait,
    backdrop: (useBundledArtwork && map ? table?.maps.get(keyFor(map)) : undefined) ?? online.backdrop,
    // Newer VAL agents can have a local pose before the public catalog gains a
    // matching wide splash. Keep the recording visible with that verified
    // bundled pose instead of leaving an empty poster slot.
    splash: online.splash ?? (localSplashEn ?? splashFallback),
    splashFallback,
  };
}

const usingDesktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const localOnlyPref = "mymoment.artwork-local-only";
const readLocalOnly = () => {
  try { return localStorage.getItem(localOnlyPref) === "1"; }
  catch { return false; }
};
let localOnly = readLocalOnly();
let artworkEpoch = 0;
let retryBudget = 2;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let failed = false;
const listeners = new Set<() => void>();
const changed = () => {
  artworkEpoch++;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function useArtworkEpoch() {
  return useSyncExternalStore(subscribe, () => artworkEpoch, () => 0);
}
export function setLocalOnlyArtwork(enabled: boolean) {
  localOnly = enabled;
  try { localStorage.setItem(localOnlyPref, enabled ? "1" : "0"); } catch {}
  retryBudget = 2;
  resetRetryTimer();
  changed();
}
export const localOnlyArtwork = () => localOnly;

function resetRetryTimer() {
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  retryTimer = undefined;
  failed = false;
}
if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    if (failed && !localOnly) {
      retryBudget = 2;
      resetRetryTimer();
      changed();
    }
  });
}
export function artworkFailed(src: string) {
  if (localOnly || !src.startsWith("http://moment.localhost/art/")) return;
  failed = true;
  if (retryBudget <= 0 || retryTimer !== undefined || navigator.onLine === false) return;
  // The native cache handles provider cooldown; retry all visible errors at once.
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    if (!failed || localOnly || navigator.onLine === false) return;
    retryBudget--;
    failed = false;
    changed();
  }, 75_000);
}

const lolCodes = uniqueArtAliases(lolIndex.portrait, lolPortraitCode);
const lolMaps = uniqueArtAliases(lolIndex.backdrop, lolMapId);
const valLookup = (local: Record<string, string>, catalog: Record<string, string>, kind: "agent" | "map") => {
  const byName = uniqueArtAliases(catalog, (val) => val);
  const byLocalPath = uniqueArtAliases(Object.fromEntries(Object.entries(local).flatMap(([label, path]) => {
    const canonical = path.split("/").at(-1)?.match(new RegExp("^" + (kind === "map" ? "(?:map|scene)" : kind) + "-([a-z0-9-]+)\\.webp$"))?.[1];
    // Also retain the existing localized labels when the official catalog supports the same asset.
    const key = canonical ? byName.get(keyFor(canonical)) : undefined;
    return key ? [[label, key]] : [];
  })), (val) => val);
  return (name?: string) => name ? byName.get(keyFor(name)) ?? byLocalPath.get(keyFor(name)) : undefined;
};
const valCommunityAliases = (kind: "portrait" | "splash") =>
  Object.fromEntries(Object.entries(communityPortraits).flatMap(([slug, [id]]) => {
    const key = "val-" + kind + "-" + id;
    return [[slug, key], [id, key]];
  }));
const valPortrait = valLookup(valIndex.portrait, { ...valCommunityAliases("portrait"), ...catalogAliases.portrait }, "agent");
const valSplash = valLookup(valIndex.portrait, { ...valCommunityAliases("splash"), ...catalogAliases.splash }, "agent");
const valMap = valLookup(valIndex.backdrop, catalogAliases.map, "map");
const valAgentFallback = (value?: string) => {
  const slug = value?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug && /^[a-z0-9-]{1,40}$/.test(slug) ? "val-agent-" + slug : undefined;
};
const valMapFallback = (value?: string) => {
  // Never turn an unrecognized Chinese map name into a partial English slug.
  if (value && /\p{Script=Han}/u.test(value)) return undefined;
  const slug = value?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug && /^[a-z0-9-]{1,40}$/.test(slug) ? "val-map-page-" + slug : undefined;
};
function fetchArtwork(game: Game, hero?: string, map?: string, heroEn?: string) {
  if (!usingDesktop()) return {};
  const url = (key?: string) => artworkUrl(key, artworkEpoch, localOnly);
  if (game === "val") return {
    portrait: url(valPortrait(hero) ?? valPortrait(heroEn) ?? valAgentFallback(heroEn ?? hero)),
    backdrop: url(verifiedValMapKey(map) ?? valMap(map) ?? valMapFallback(map)),
    splash: url(valSplash(hero) ?? valSplash(heroEn) ?? valAgentFallback(heroEn ?? hero)),
  };
  const code = (heroEn && lolCodes.get(keyFor(heroEn))) || (hero && lolCodes.get(keyFor(hero)));
  const mapId = map && lolMaps.get(keyFor(map));
  return {
    portrait: url(code ? "lol-portrait-" + code : undefined),
    backdrop: url(mapId ? "lol-map-" + mapId : undefined),
    splash: url(code ? "lol-splash-" + code : undefined),
  };
}

// Swap artwork only in match banners of the private, real-library preview.
// The normal web build, video preview and desktop routes keep their own existing art.
export function matchBannerArtwork(...args: Parameters<typeof matchArtwork>) {
  const result = matchArtwork(...args);
  if (args[0] !== "val" || !result.splash || typeof window === "undefined"
      || window.location.origin !== "http://127.0.0.1:43139"
      || !("__mymomentPreview" in window)) return result;
  const original = /^\/game-art\/val\/match-splash\/(Riot-[a-z0-9-]{1,24}\.webp)$/.exec(result.splash);
  return original ? { ...result, splash: "/__val-portrait/" + original[1] } : result;
}
