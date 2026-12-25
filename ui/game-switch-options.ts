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
  };
}
export function readOptions() {
  try {
    return parseOptions(localStorage.getItem(preferenceKey));
  } catch {
    return parseOptions(null);
  }
}
export function bannerDelay(index: number, count: number) {
  const slots = Math.max(0, count - 1);
  if (!slots || index <= 0) return 0;
  if (index >= slots) return slots * 95;
  const cubic = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (cubic(mid, 0.33, 0.67) < index / slots) lo = mid;
    else hi = mid;
  }
  return slots * 95 * cubic((lo + hi) / 2, 0.4, 0.721);
}
