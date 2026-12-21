import type { LolMap } from "./lol-map-pictures";

export type MatchMapView = {
  lolMap?: LolMap;
  mapUnknown: boolean;
  aramIconOnly: boolean;
  mapBadge?: string;
  inlineMapBadge?: string;
  inlineMapLabel: string;
  mapLabel: string;
};

// Public releases do not bundle game art. These keys are resolved by the
// native artwork cache to the official/local League client source.
const RIFT_BADGE = "lol-badge-rift";
const ARAM_BADGE = "lol-badge-aram";

export function matchMapView(
  game: "lol" | "val",
  map: string | undefined,
  mode: string | undefined,
  linked: boolean,
): MatchMapView {
  const mapKey = map?.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
  const modeKey = mode?.normalize("NFKC").toLowerCase() ?? "";
  const key = mapKey ?? "";
  // "12" (or just the mode) cannot distinguish the three ARAM maps.
  const lolMap: LolMap | undefined = game !== "lol" ? undefined
    : /^(?:11|map11|召唤师峡谷(?:排位|经典)?|召喚(?:師)?峽谷|summonersrift)$/.test(key) ? "rift"
    : /^(?:[嚎嗥]哭深[渊淵]|咆哮深[渊淵]|howlingabyss)$/.test(key) ? "abyss"
    : /^(?:屠夫之[桥橋]|butchersbridge)$/.test(key) ? "butcher"
    : /^(?:[绽綻][灵靈](?:之)?[桥橋]|莲华(?:栈)?桥|蓮華(?:棧)?橋|koeshins?crossing)$/.test(key) ? "koeshin"
    : undefined;
  // The new picture aliases do not change how existing mode badges are chosen.
  const riftMap = /^(?:召唤师峡谷(?:排位)?|summonersrift)$/.test(key);
  const aramBadge = /^(?:[嚎嗥]哭深渊|howlingabyss)$/.test(key) ||
    /^(?:屠夫之桥|butchersbridge|莲华桥|绽灵之桥|koeshincrossing)$/.test(key) ||
    /大乱斗|aram/.test(modeKey);
  const hasConcreteMap = !!key &&
    !/^(?:12|map12|aram|(?:普通|极地|海克斯)?大乱斗|未知|未确认|未识别|未知地图|地图(?:未知|未确认|未识别|未记录)|unknown(?:map)?|mapunknown|unconfirmed|unidentified|na)$/.test(key);
  const mapUnknown = game === "lol" && linked && !hasConcreteMap;
  const aramIconOnly = game === "lol" && aramBadge && !hasConcreteMap;

  return {
    lolMap: linked ? lolMap : undefined,
    mapUnknown,
    aramIconOnly,
    mapBadge: game === "lol"
      ? riftMap ? RIFT_BADGE : aramBadge ? ARAM_BADGE : undefined
      : undefined,
    // Every known LoL map uses the same inline result-column badge position.
    inlineMapBadge: game === "lol"
      ? riftMap ? RIFT_BADGE : aramBadge ? ARAM_BADGE : undefined
      : undefined,
    inlineMapLabel: riftMap ? "召唤师峡谷" : aramBadge ? "大乱斗" : "",
    mapLabel: game === "lol"
      ? aramIconOnly ? "" : mapUnknown ? "地图未识别" : map ?? ""
      : map ?? "",
  };
}
