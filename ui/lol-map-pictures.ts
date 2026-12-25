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
    label: "莲华栈桥（绽灵桥）",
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

/** Map 12 and a generic ARAM mode cannot distinguish the three ARAM maps.
 * Match only an explicit map identity; never infer it from neighbouring rows. */
export function identifiedLolMap(game: "lol" | "val", map: string | undefined, linked: boolean): LolMap | undefined {
  if (game !== "lol" || !linked || !map) return;
  const key = map.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
  if (/^(?:11|map11|召唤师峡谷(?:排位|经典)?|召喚(?:師)?峽谷|summonersrift)$/.test(key)) return "rift";
  if (/^(?:[嚎嗥]哭深[渊淵]|咆哮深[渊淵]|howlingabyss)$/.test(key)) return "abyss";
  if (/^(?:屠夫之[桥橋]|butchersbridge)$/.test(key)) return "butcher";
  if (/^(?:[绽綻][灵靈](?:之)?[桥橋]|莲华(?:栈)?桥|蓮華(?:棧)?橋|koeshins?crossing)$/.test(key)) return "koeshin";
}

/** A successful explicit reload wins over previous candidate failures. A
 * failed reload must retain any still-renderable same-map fallback. */
export function selectedMapPresentation(sources: readonly string[], failed: ReadonlySet<string>,
  result?: { input: string; url: string }) {
  const preferred = sources[0];
  const recovered = result && result.input === preferred && !failed.has(result.url) ? result.url : undefined;
  const shown = recovered ?? sources.find(src => !failed.has(src));
  const fallback = shown && !recovered && shown !== preferred
    ? {label: "同地图备用图片", missed: preferred} : undefined;
  return { preferred, shown, fallback };
}
