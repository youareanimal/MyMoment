export type MatchMapView = {
  mapUnknown: boolean;
  aramIconOnly: boolean;
  mapBadge?: string;
  inlineMapBadge?: string;
  inlineMapLabel: string;
  mapLabel: string;
};

const RIFT_BADGE = "/game-art/lol/maps/summoners-rift-logo.png";
const ARAM_BADGE = "/game-art/lol/maps/howling-abyss-logo.png";

export function matchMapView(
  game: "lol" | "val",
  map: string | undefined,
  mode: string | undefined,
  linked: boolean,
): MatchMapView {
  const mapKey = map?.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
  const modeKey = mode?.normalize("NFKC").toLowerCase() ?? "";
  const riftMap = /^(?:召唤师峡谷(?:排位)?|summonersrift)$/.test(mapKey ?? "");
  const aramBadge = /^(?:[嚎嗥]哭深渊|howlingabyss)$/.test(mapKey ?? "") ||
    /^(?:屠夫之桥|butchersbridge|莲华桥|绽灵之桥|koeshincrossing)$/.test(mapKey ?? "") ||
    /大乱斗|aram/.test(modeKey);
  const hasConcreteMap = !!mapKey && !/^(?:未知|未确认|未识别|未知地图|地图(?:未知|未确认|未识别|未记录)|unknown(?:map)?|mapunknown|unconfirmed|unidentified|na)$/.test(mapKey);
  const mapUnknown = game === "lol" && linked && !hasConcreteMap;
  const aramIconOnly = game === "lol" && aramBadge && !hasConcreteMap;

  return {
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
