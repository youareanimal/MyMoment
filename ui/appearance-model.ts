export type AppearanceGame = "lol" | "val";
export type Wallpaper = "off" | "builtin" | "personal";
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
export const games = ["lol", "val"] as const;
export const appearanceRanges = {
  // Retained in revision-5 JSON for older clients. It no longer paints panels here.
  panelOpacity: [0, 100],
  sidebarScrim: [0, 100],
  headerScrim: [0, 100],
  workspaceScrim: [0, 100],
  brightness: [45, 125],
} as const;
export const layoutRanges = {
  font: [85, 118],
  spacing: [75, 140],
} as const;

type NumberKey = keyof typeof appearanceRanges;
export type AppearanceLayout = Record<keyof typeof layoutRanges, number> & {
  typography: "official" | "original";
  // Optional in revision 5; older appearance exports default to no item borders.
  itemBorders?: boolean;
  // One percentage of row width for both games; absent means the original default.
  matchSpotlight?: number;
  // 100 means the original softly lit highlight, not an opaque overlay.
  matchSpotlightOpacity?: number;
};
export type AppearanceProfile = Record<NumberKey, number> & {
  accent: string;
  base: string;
  ink: string;
  paper: Wallpaper;
  custom: string;
};
export type AppearancePair = Record<AppearanceGame, AppearanceProfile>;
export type AppearanceConfig = { profiles: AppearancePair; layout: AppearanceLayout; panelBlur: number };
const palettes = {
  lol: { accent: "#d2ae72", base: "#07131d", ink: "#f3e7d0" },
  val: { accent: "#f04d61", base: "#0e151a", ink: "#f0edef" },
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
  val: "/default-art/val-default.webp",
} as const;

export function defaultAppearance(game: AppearanceGame): AppearanceProfile {
  return {
    ...palettes[game],
    paper: "builtin",
    panelOpacity: 100,
    sidebarScrim: 81,
    headerScrim: 84,
    workspaceScrim: 64,
    brightness: 94,
    custom: "",
  };
}

export function defaultPair(): AppearancePair {
  return { lol: defaultAppearance("lol"), val: defaultAppearance("val") };
}

export function defaultLayout(): AppearanceLayout {
  return { typography: "official", font: 118, spacing: 100, itemBorders: true };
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
  if (obj.custom && !isRasterData(obj.custom))
    throw new Error("配置包含不支持的本地图。");
  if (isRasterData(obj.custom)) out.custom = obj.custom;
  if (obj.paper === "personal" && !out.custom)
    throw new Error("配置没有包含所选本地图。");
  if (obj.paper === "off" || obj.paper === "personal") out.paper = obj.paper;
  return out;
}

function normalizeLayout(obj: Record<string, unknown>): AppearanceLayout {
  const defaults = defaultLayout();
  const { matchSpotlight, matchSpotlightOpacity } = obj;
  return {
    typography: obj.typography === "original" ? "original" : defaults.typography,
    font: bounded(obj.font, layoutRanges.font, defaults.font),
    spacing: bounded(obj.spacing, layoutRanges.spacing, defaults.spacing),
    ...(typeof obj.itemBorders === "boolean" ? { itemBorders: obj.itemBorders } : {}),
    ...(typeof matchSpotlight === "number" && Number.isFinite(matchSpotlight)
      ? { matchSpotlight: bounded(matchSpotlight, matchSpotlightRange, defaultMatchSpotlight) } : {}),
    ...(typeof matchSpotlightOpacity === "number" && Number.isFinite(matchSpotlightOpacity)
      ? { matchSpotlightOpacity: bounded(matchSpotlightOpacity, matchSpotlightOpacityRange, defaultMatchSpotlightOpacity) } : {}),
  };
}

export function parseAppearance(raw: string, legacyLayoutGame: AppearanceGame = "lol"):
AppearanceConfig & { replacedLegacyWallpaper: boolean; migratedLayout: boolean } {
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
  return {
    profiles: { lol: normalize("lol", lol), val: normalize("val", val) },
    layout: normalizeLayout(layout),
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
  return artworkFiles[game];
}
