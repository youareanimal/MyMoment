import { isMaskColor, parseMaskColors } from "./mask-color.ts";
import { parseFontSettings, type FontSettings } from "./typography-model.ts";

export type AppearanceGame = "lol" | "val";
export type Wallpaper = "off" | "builtin" | "val-legacy" | "val-ribbon" | "personal";
// Write the new format separately so earlier builds can still open their original preferences.
export const legacyAppearanceKey = "mymoment.desktop-appearance.v1";
export const appearanceKey = "mymoment.desktop-appearance.v2";
export const appearanceFormat = "mymoment-appearance-editor-v1";
export const appearanceRevision = 5;
export const maxAppearanceBytes = 2_000_000;
export const panelBlurRange = [0, 24] as const;
export const matchSpotlightRange = [0, 200] as const;
export const defaultMatchSpotlight = 184;
export const matchSpotlightOpacityRange = [0, 100] as const;
export const defaultMatchSpotlightOpacity = 35;
export const gameTabSpotlightRange = [0, 200] as const;
export const defaultGameTabSpotlight = defaultMatchSpotlight;
export const gameTabSpotlightOpacityRange = [0, 100] as const;
export const gameTabPressBoostBounds = [0, 100] as const;
export const gameTabPressDefaults = { gameTabPressRangeBoost: 20, gameTabPressOpacityBoost: 20 } as const;
export const gameTabBottomGlowRange = [0, 100] as const;
export const gameTabBottomGlowDefaults = {
  gameTabBottomGlowOpacity: 56,
  gameTabBottomGlowWidth: 100,
  gameTabBottomGlowHeight: 16,
} as const;
// Distinguish previously saved legacy palette edits using the defaults of that format.
const legacyGameTabBottomGlowDefaults = {
  gameTabBottomGlowOpacity: 100,
  gameTabBottomGlowWidth: 80,
  gameTabBottomGlowHeight: 65,
} as const;
export const gameTabBottomGlowKeys = [
  "gameTabBottomGlowOpacity", "gameTabBottomGlowWidth", "gameTabBottomGlowHeight",
] as const;
export type GameTabBottomGlowKey = (typeof gameTabBottomGlowKeys)[number];
export const defaultGameTabSpotlightOpacity = defaultMatchSpotlightOpacity;
export const games = ["lol", "val"] as const;
export const appearanceRanges = {
  // Retained in revision-5 JSON for older clients. It no longer paints panels here.
  panelOpacity: [0, 100],
  sidebarScrim: [0, 100],
  headerScrim: [0, 100],
  workspaceScrim: [0, 100],
  menuScrim: [0, 100],
  brightness: [45, 125],
} as const;
export const layoutRanges = {
  font: [85, 118],
  spacing: [75, 140],
} as const;

type NumberKey = keyof typeof appearanceRanges;
export type AppearanceLayout = Record<keyof typeof layoutRanges, number> & {
  typography: "official" | "original";
  chineseTypography?: "original" | "sourcehan";
  fontSettings?: FontSettings;
  // Absent in old settings (and on reset): use the original player layout.
  playerLayout?: "classic" | "dossier";
  // Optional in revision 5; older appearance exports default to no item borders.
  itemBorders?: boolean;
  // One percentage of row width for both games; absent means the original default.
  matchSpotlight?: number;
  // 100 means the original softly lit highlight, not an opaque overlay.
  matchSpotlightOpacity?: number;
  // Shared top game button highlight, separate from recording strips.
  gameTabSpotlight?: number;
  gameTabSpotlightOpacity?: number;
  // A separate shared range and strength for the button-centred pressed light.
  gameTabPressRangeBoost?: number;
  gameTabPressOpacityBoost?: number;
} & Partial<Record<GameTabBottomGlowKey, number>>;
export type AppearanceProfile = Record<NumberKey, number> & {
  accent: string;
  accentSource: "wallpaper" | "manual";
  textAccent?: string;
  base: string;
  ink: string;
  paper: Wallpaper;
  custom: string;
  maskColor?: string;
};
export type AppearancePair = Record<AppearanceGame, AppearanceProfile>;
export type AppearanceConfig = { profiles: AppearancePair; layout: AppearanceLayout; panelBlur: number };
export const defaultTextAccent = {lol:"#d2ae72",val:"#ffffff"} as const;
// Pre-manual-default factory hues remain the legacy migration and wallpaper
// sampling fallbacks. Never compare old preferences to new factory colors.
export const wallpaperFallbackAccent = {lol:"#d2ae72",val:"#f04d61"} as const;
const palettes = {
  lol: { accent: "#c2a46b", base: "#07131d", ink: "#f3e7d0" },
  val: { accent: "#cd3c3c", base: "#0e151a", ink: "#f0edef" },
};
const object = (x: unknown): Record<string, unknown> | undefined =>
  x !== null && typeof x === "object" && !Array.isArray(x)
    ? (x as Record<string, unknown>)
    : undefined;
const bounded = (x: unknown, [lo, hi]: readonly [number, number], fallback: number): number =>
  typeof x === "number" && Number.isFinite(x)
    ? Math.round(Math.min(hi, Math.max(lo, x))) : fallback;
export const artworkFiles = {
  lol: "/default-art/lol-default.webp",
  val: "/default-art/val-red-streaks.png",
} as const;

function readBottomGlow(source: unknown): Partial<Record<GameTabBottomGlowKey, number>> {
  const row = object(source);
  const glow: Partial<Record<GameTabBottomGlowKey, number>> = {};
  for (const key of gameTabBottomGlowKeys) {
    const v = row?.[key];
    if (typeof v === "number" && Number.isFinite(v))
      glow[key] = bounded(v, gameTabBottomGlowRange, gameTabBottomGlowDefaults[key]);
  }
  return glow;
}

// The prior preview used absolute 100% range / 60% strength. Convert its
// neutral values to +20%/+20%; keep an explicit off and the direction of edits.
export function gameTabPressBoosts(source: unknown) {
  const s = object(source);
  const oldRange = s?.gameTabPressRange;
  const oldStrength = s?.gameTabPressStrength;
  const oldOff = oldRange === 0 || oldStrength === 0;
  function fromLegacy(value: unknown, baseline: number, max: number) {
    if (oldOff) return 0;
    if (typeof value !== "number" || !Number.isFinite(value)) return 20;
    const boost = value <= baseline ? value / baseline * 20 : 20 + (value - baseline) / (max - baseline) * 80;
    return bounded(boost, gameTabPressBoostBounds, 20);
  }
  return {
    gameTabPressRangeBoost: bounded(s?.gameTabPressRangeBoost, gameTabPressBoostBounds, fromLegacy(oldRange,100,200)),
    gameTabPressOpacityBoost: bounded(s?.gameTabPressOpacityBoost, gameTabPressBoostBounds, fromLegacy(oldStrength,60,100)),
  };
}

export function gameTabBottomGlow(layout: AppearanceLayout): Record<GameTabBottomGlowKey, number> {
  return { ...gameTabBottomGlowDefaults, ...readBottomGlow(layout) };
}

function mergeLegacyBottomGlow(layout: AppearanceLayout, profiles: Record<AppearanceGame, unknown>, preferred: AppearanceGame) {
  const selected = readBottomGlow(profiles[preferred]);
  const alternate = readBottomGlow(profiles[preferred === "lol" ? "val" : "lol"]);
  const has = (x: typeof selected) => gameTabBottomGlowKeys.some(key => x[key] !== undefined);
  const tuned = (x: typeof selected) => gameTabBottomGlowKeys.some(key =>
    x[key] !== undefined && x[key] !== legacyGameTabBottomGlowDefaults[key]);
  const migrated = has(selected) || has(alternate);
  if (!migrated) return { layout, migrated };
  // Use the viewed palette if both were customized. If only one palette
  // differs from the defaults, preserve that edit rather than resetting it.
  const legacy = !has(selected) || (!tuned(selected) && tuned(alternate)) ? alternate : selected;
  return { layout: { ...layout, ...legacy, ...readBottomGlow(layout) }, migrated };
}

// Vite can keep a mounted editor's in-memory state over a source update.
export function migrateLiveBottomGlow(config: AppearanceConfig, preferred: AppearanceGame) {
  const { layout, migrated } = mergeLegacyBottomGlow(config.layout, config.profiles, preferred);
  if (!migrated) return { config, migrated };
  const clean = (profile: AppearanceProfile): AppearanceProfile => {
    const row = { ...profile } as AppearanceProfile & Partial<Record<GameTabBottomGlowKey, number>>;
    for (const key of gameTabBottomGlowKeys) delete row[key];
    return row;
  };
  return { config: { ...config, layout, profiles: { lol: clean(config.profiles.lol), val: clean(config.profiles.val) } }, migrated };
}

export function defaultAppearance(game: AppearanceGame): AppearanceProfile {
  return {
    ...palettes[game],
    accentSource:"manual",
    paper: "builtin",
    panelOpacity: 100,
    sidebarScrim: 81,
    headerScrim: 84,
    workspaceScrim: 64,
    menuScrim: 0,
    brightness: 94,
    custom: "",
  };
}

export function defaultPair(): AppearancePair {
  return { lol: defaultAppearance("lol"), val: defaultAppearance("val") };
}

export function defaultLayout(): AppearanceLayout {
  return { typography: "official", font: 118, spacing: 100, itemBorders: true, ...gameTabBottomGlowDefaults, ...gameTabPressDefaults };
}

export function defaultConfig(): AppearanceConfig {
  return { profiles: defaultPair(), layout: defaultLayout(), panelBlur: 12 };
}

export function isRasterData(x: unknown): x is string {
  return typeof x === "string" && x.length <= 850_000 &&
    /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(x);
}

function normalize(game: AppearanceGame, obj: Record<string, unknown>): AppearanceProfile {
  const out = defaultAppearance(game);
  if (typeof obj.shade === "number" && Number.isFinite(obj.shade)) {
    const v = Math.min(84, Math.max(25, obj.shade));
    out.sidebarScrim = Math.min(100, Math.round(49 + v * .57));
    out.headerScrim = Math.min(100, Math.round(49 + v * .625));
    out.workspaceScrim = Math.min(100, Math.round(15 + v * .875));
  }
  for (const key of ["accent", "base", "ink"] as const) {
    const value = obj[key];
    if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value))
      out[key] = value.toLowerCase();
  }
  for (const key of Object.keys(appearanceRanges) as NumberKey[])
    out[key] = bounded(obj[key], appearanceRanges[key], out[key]);
  // Pre-source profiles inferred "custom" only from a valid color different
  // from the factory hue at that time. Explicit current choices always win.
  const savedAccent = isMaskColor(obj.accent) ? obj.accent.toLowerCase() : undefined;
  out.accentSource = obj.accentSource === "manual" || obj.accentSource === "wallpaper"
    ? obj.accentSource : savedAccent && savedAccent !== wallpaperFallbackAccent[game] ? "manual" : "wallpaper";
  // Legacy region opacities remain importable for older clients; the
  // unified mask deliberately uses the previous menu value (default 0).
  if (isMaskColor(obj.textAccent)) out.textAccent = obj.textAccent.toLowerCase();
  const legacyColor = parseMaskColors(obj.maskColors)?.menuScrim;
  if (isMaskColor(obj.maskColor)) out.maskColor = obj.maskColor.toLowerCase();
  else if (legacyColor) out.maskColor = legacyColor;
  if (obj.custom && !isRasterData(obj.custom))
    throw new Error("配置包含不支持的本地背景图。");
  if (isRasterData(obj.custom)) out.custom = obj.custom;
  if (obj.paper === "personal" && !out.custom)
    throw new Error("配置没有包含所选本地背景图。");
  if (obj.paper === "off" || obj.paper === "personal" || (game === "val" && (obj.paper === "val-legacy" || obj.paper === "val-ribbon"))) out.paper = obj.paper;
  return out;
}

function normalizeLayout(obj: Record<string, unknown>): AppearanceLayout {
  const defaults = defaultLayout();
  const { matchSpotlight, matchSpotlightOpacity, gameTabSpotlight, gameTabSpotlightOpacity } = obj;
  const fontSettings = parseFontSettings(obj.fontSettings);
  return {
    typography: obj.typography === "original" ? "original" : defaults.typography,
    chineseTypography: obj.chineseTypography === "sourcehan" ? "sourcehan" : "original",
    font: bounded(obj.font, layoutRanges.font, defaults.font),
    spacing: bounded(obj.spacing, layoutRanges.spacing, defaults.spacing),
    ...(obj.playerLayout === "classic" || obj.playerLayout === "dossier" ? { playerLayout: obj.playerLayout } : {}),
    ...(typeof obj.itemBorders === "boolean" ? { itemBorders: obj.itemBorders } : {}),
    ...(typeof matchSpotlight === "number" && Number.isFinite(matchSpotlight)
      ? { matchSpotlight: bounded(matchSpotlight, matchSpotlightRange, defaultMatchSpotlight) } : {}),
    ...(typeof matchSpotlightOpacity === "number" && Number.isFinite(matchSpotlightOpacity)
      ? { matchSpotlightOpacity: bounded(matchSpotlightOpacity, matchSpotlightOpacityRange, defaultMatchSpotlightOpacity) } : {}),
    ...(typeof gameTabSpotlight === "number" && Number.isFinite(gameTabSpotlight)
      ? { gameTabSpotlight: bounded(gameTabSpotlight, gameTabSpotlightRange, defaultGameTabSpotlight) } : {}),
    ...(typeof gameTabSpotlightOpacity === "number" && Number.isFinite(gameTabSpotlightOpacity)
      ? { gameTabSpotlightOpacity: bounded(gameTabSpotlightOpacity, gameTabSpotlightOpacityRange, defaultGameTabSpotlightOpacity) } : {}),
    ...gameTabPressBoosts(obj),
    ...readBottomGlow(obj),
    ...(fontSettings ? { fontSettings } : {}),
  };
}

export function parseAppearance(raw: string, legacyLayoutGame: AppearanceGame = "lol", glowGame = legacyLayoutGame):
AppearanceConfig & { replacedLegacyWallpaper: boolean; migratedLayout: boolean; migratedBottomGlow: boolean } {
  if (raw.length > maxAppearanceBytes || new TextEncoder().encode(raw).length > maxAppearanceBytes)
    throw new Error("配置文件超过 2 MB。");
  const saved = object(JSON.parse(raw.replace(/^\uFEFF/, "")));
  const rows = object(saved?.games);
  const lol = object(rows?.lol);
  const val = object(rows?.val);
  if (saved?.format !== appearanceFormat || !lol || !val)
    throw new Error("请选择包含两款游戏的 MyMoment 外观配置。");
  if (typeof saved.revision === "number" && saved.revision > appearanceRevision)
    throw new Error("此配置来自更新的外观编辑器。");
  const migratedLayout = saved.revision !== appearanceRevision;
  const layout = migratedLayout ? (legacyLayoutGame === "val" ? val : lol) : object(saved.layout);
  if (!layout) throw new Error("配置缺少两款游戏共用的字体与间距。");
  const glow = mergeLegacyBottomGlow(normalizeLayout(layout), { lol, val }, glowGame);
  return {
    profiles: { lol: normalize("lol", lol), val: normalize("val", val) },
    layout: glow.layout,
    migratedBottomGlow: glow.migrated,
    // An optional shared field keeps revision-5 configurations compatible.
    panelBlur: bounded(saved.panelBlur, panelBlurRange, 0),
    migratedLayout,
    replacedLegacyWallpaper: [lol, val].some((c) => c.paper === "A" || c.paper === "B" || c.paper === "C"),
  };
}

export function serializeAppearance({profiles, layout, panelBlur}: AppearanceConfig): string {
  return JSON.stringify({ format: appearanceFormat, revision: appearanceRevision, layout, panelBlur, games: profiles });
}

export function wallpaperSource(game: AppearanceGame, profile: AppearanceProfile): string {
  if (profile.paper === "off") return "";
  if (profile.paper === "personal") return profile.custom;
  if (game === "val" && profile.paper === "val-legacy") return "/default-art/val-default.webp";
  if (game === "val" && profile.paper === "val-ribbon") return "/default-art/val-red-ribbon.png";
  return artworkFiles[game];
}
