export type AppearanceGame = "lol" | "val";
export type Wallpaper = "off" | "builtin" | "personal";
export const appearanceKey = "mymoment.desktop-appearance.v1";
export const appearanceFormat = "mymoment-appearance-editor-v1";
export const maxAppearanceBytes = 2_000_000;
export const games = ["lol", "val"] as const;
export const appearanceRanges = {
  panelOpacity: [0, 100],
  sidebarScrim: [0, 100],
  headerScrim: [0, 100],
  workspaceScrim: [0, 100],
  brightness: [45, 125],
  font: [85, 118],
  spacing: [75, 140],
} as const;

type NumberKey = keyof typeof appearanceRanges;
export type AppearanceProfile = Record<NumberKey, number> & {
  accent: string;
  base: string;
  ink: string;
  paper: Wallpaper;
  typography: "official" | "original";
  custom: string;
};
export type AppearancePair = Record<AppearanceGame, AppearanceProfile>;
const palettes = {
  lol: { accent: "#d2ae72", base: "#07131d", ink: "#f3e7d0" },
  val: { accent: "#f04d61", base: "#0e151a", ink: "#f0edef" },
};
const object = (x: unknown): Record<string, unknown> | undefined =>
  x !== null && typeof x === "object" && !Array.isArray(x)
    ? (x as Record<string, unknown>)
    : undefined;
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
    font: 100,
    spacing: 100,
    typography: "official",
    custom: "",
  };
}

export function defaultPair(): AppearancePair {
  return { lol: defaultAppearance("lol"), val: defaultAppearance("val") };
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
  for (const key of Object.keys(appearanceRanges) as NumberKey[]) {
    const value = obj[key];
    const [lo, hi] = appearanceRanges[key];
    if (typeof value === "number" && Number.isFinite(value))
      out[key] = Math.round(Math.min(hi, Math.max(lo, value)));
  }
  if (obj.typography === "original") out.typography = "original";
  if (obj.custom && !isRasterData(obj.custom))
    throw new Error("配置包含不支持的本地图。");
  if (isRasterData(obj.custom)) out.custom = obj.custom;
  if (obj.paper === "personal" && !out.custom)
    throw new Error("配置没有包含所选本地图。");
  if (obj.paper === "off" || obj.paper === "personal") out.paper = obj.paper;
  return out;
}

export function parseAppearance(raw: string): { profiles: AppearancePair; replacedLegacyWallpaper: boolean } {
  if (raw.length > maxAppearanceBytes || new TextEncoder().encode(raw).length > maxAppearanceBytes)
    throw new Error("配置文件超过 2 MB。");
  const saved = object(JSON.parse(raw.replace(/^\uFEFF/, "")));
  const rows = object(saved?.games);
  const lol = object(rows?.lol);
  const val = object(rows?.val);
  if (saved?.format !== appearanceFormat || !lol || !val)
    throw new Error("请选择包含两款游戏的 MyMoment 外观配置。");
  if (typeof saved.revision === "number" && saved.revision > 4)
    throw new Error("此配置来自更新的外观编辑器。");
  return {
    profiles: { lol: normalize("lol", lol), val: normalize("val", val) },
    replacedLegacyWallpaper: [lol, val].some((c) => c.paper === "A" || c.paper === "B" || c.paper === "C"),
  };
}

export function serializeAppearance(profiles: AppearancePair): string {
  return JSON.stringify({ format: appearanceFormat, revision: 4, games: profiles });
}

export function wallpaperSource(game: AppearanceGame, profile: AppearanceProfile): string {
  if (profile.paper === "off") return "";
  if (profile.paper === "personal") return profile.custom;
  return artworkFiles[game];
}
