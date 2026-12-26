import {parseTiming,type BannerTiming} from "./banner-timeline.ts";
export const papers = {
  parallax: "视差淡入淡出",
  reveal: "软边滑动揭幕",
} as const;
export const cards = {
  blinds: "百叶窗",
  rise: "逐条上浮",
  slide: "横向滑入",
  scale: "缩放淡入",
  fly: "左侧飞入",
} as const;
export type GameSwitchOptions = {
  enabled: boolean;
  paper: keyof typeof papers;
  card: keyof typeof cards;
  timing: BannerTiming;
};
export const preferenceKey = "mymoment.game-switch-motion.v1";
export function parseOptions(raw: string | null): GameSwitchOptions {
  let input: Partial<GameSwitchOptions> = {};
  try {
    input = JSON.parse(raw ?? "{}") ?? {};
  } catch {
    /* older/malformed settings */
  }
  return {
    enabled: input.enabled !== false,
    paper:
      input.paper && Object.hasOwn(papers, input.paper)
        ? input.paper
        : "parallax",
    card:
      input.card && Object.hasOwn(cards, input.card) ? input.card : "blinds",
    timing:parseTiming(input.timing),
  };
}
export function readOptions() {
  try {
    return parseOptions(localStorage.getItem(preferenceKey));
  } catch {
    return parseOptions(null);
  }
}
