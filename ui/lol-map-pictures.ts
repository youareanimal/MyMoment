/** Local, per-map choices for the recording's small image slot. */
export const lolMapPictureCatalog = {
  rift: {
    label: "召唤师峡谷",
    choices: [
      { key: "lol-map-11", label: "俯视小地图" },
      { key: "lol-map-picture-rift-scene", label: "客户端峡谷远景" },
      { key: "lol-map-picture-rift-north", label: "峡谷俯视图（北侧高亮）" },
      { key: "lol-map-picture-rift-south", label: "峡谷俯视图（南侧高亮）" },
    ],
    fallback: ["lol-map-11"],
  },
  abyss: {
    label: "嚎哭深渊",
    choices: [
      { key: "lol-map-12", label: "俯视小地图" },
      { key: "lol-map-picture-abyss-scene", label: "客户端冰谷背景" },
    ],
    fallback: ["lol-map-12"],
  },
  butcher: {
    label: "屠夫之桥",
    choices: [
      { key: "lol-map-picture-butcher-minimap", label: "海盗风手绘小地图" },
      { key: "lol-map-picture-butcher-scene", label: "官方游戏实景" },
    ],
    fallback: ["lol-map-picture-butcher-minimap", "lol-map-picture-butcher-scene"],
  },
  koeshin: {
    label: "绽灵桥",
    choices: [
      { key: "lol-map-picture-koeshin-minimap", label: "绽灵手绘小地图" },
      { key: "lol-map-picture-koeshin-scene", label: "官方游戏实景" },
    ],
    fallback: ["lol-map-picture-koeshin-minimap", "lol-map-picture-koeshin-scene"],
  },
} as const;

export type LolMap = keyof typeof lolMapPictureCatalog;
export type LolMapPictures = Partial<Record<LolMap, string>>;
export const lolMapIds = Object.keys(lolMapPictureCatalog) as LolMap[];
export const lolMapPictureStorageKey = "mymoment.lol-map-pictures.v1";

const mapPictureKeys = new Set<string>(lolMapIds.flatMap(id =>
  lolMapPictureCatalog[id].choices.map(choice => choice.key),
));
export const isLolMapPictureKey = (key: string) => mapPictureKeys.has(key);

const validChoice = (id: LolMap, key: unknown): key is string =>
  lolMapPictureCatalog[id].choices.some(choice => choice.key === key);

export function parseLolMapPictures(raw: string | null): LolMapPictures {
  let parsed: unknown;
  try { parsed = raw === null ? null : JSON.parse(raw); } catch { return {}; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const values = parsed as Record<string, unknown>;
  const prefs: LolMapPictures = {};
  for (const id of lolMapIds) {
    const key = values[id];
    if (validChoice(id, key)) prefs[id] = key;
  }
  return prefs;
}

export function changeLolMapPicture(
  prefs: LolMapPictures, id: LolMap, key: string,
): LolMapPictures {
  if (key && !validChoice(id, key)) return prefs;
  const next = { ...prefs };
  if (key) next[id] = key;
  else delete next[id];
  return next;
}

/** No override leaves the existing image and its shared visibility unchanged. */
export function selectedLolMapPictureKeys(prefs: LolMapPictures, map?: LolMap): string[] {
  if (!map) return [];
  const key = prefs[map];
  if (!validChoice(map, key)) return [];
  return [...new Set([key, ...lolMapPictureCatalog[map].fallback])];
}
