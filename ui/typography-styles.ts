import { effectiveFonts, fontAreas, fontBaseline, fontScripts, sameFontPair, sameScriptFont,
  type FontArea, type FontBaseline, type FontName, type FontScript, type FontSettings, type ScriptFont,
  type ScriptFontPair } from "./typography-model";

// Keep Latin (including digits) and CJK genuinely separate, even in a single
// unsegmented text node: choose faces, scale glyph metrics, and opt into bold.
const ranges = {
  zh: "U+2E80-303F,U+3100-312F,U+31A0-31BF,U+31C0-31EF,U+3200-33FF,U+3400-4DBF,U+4E00-9FFF,U+F900-FAFF,U+FE30-FE4F,U+FF01-FF0F,U+FF1A-FF20,U+FF3B-FF40,U+FF5B-FF65,U+20000-323AF",
  latin: "U+0020-036F,U+1D00-1DBF,U+1E00-1EFF,U+2000-206F,U+20A0-20CF,U+2100-214F,U+2212,U+FF10-FF19,U+FF21-FF3A,U+FF41-FF5A",
} as const;
type FaceSource = { regular: string; bold: string };
const local = (...names: string[]) => names.map(name => "local(" + JSON.stringify(name) + ")").join(",");
const fixed = (r: string[], b: string[]): FaceSource => ({ regular: local(...r), bold: local(...b) });
const yahei = fixed(["Microsoft YaHei", "MicrosoftYaHei", "PingFang SC Regular", "Noto Sans CJK SC"],
  ["Microsoft YaHei Bold", "MicrosoftYaHei-Bold", "PingFang SC Semibold", "Noto Sans CJK SC Bold"]);
const seg = fixed(["Segoe UI", "SegoeUI", "Helvetica", "DejaVu Sans"], ["Segoe UI Bold", "SegoeUI-Bold", "Helvetica Bold", "DejaVu Sans Bold"]);
const zhSans: FaceSource = {
  regular: local("Noto Sans SC Regular", "NotoSansSC-Regular", "Noto Sans SC", "Noto Sans CJK SC Regular") + "," + yahei.regular,
  bold: local("Noto Sans SC Bold", "NotoSansSC-Bold", "Noto Sans CJK SC Bold") + "," + yahei.bold + "," + local("Noto Sans SC", "Noto Sans CJK SC"),
};
const roman: FaceSource = {
  regular: local("Bahnschrift", "Bahnschrift Regular") + "," + seg.regular,
  bold: local("Bahnschrift Bold", "Bahnschrift-Bold", "Bahnschrift") + "," + seg.bold,
};
const sourceHan: FaceSource = {
  regular: local("Source Han Sans SC Regular", "SourceHanSansSC-Regular")
    + ',url("/preview-fonts/SourceHanSansCN-Regular.otf") format("opentype"),' + zhSans.regular,
  bold: local("Source Han Sans SC Bold", "SourceHanSansSC-Bold")
    + ',url("/preview-fonts/SourceHanSansCN-Bold.otf") format("opentype"),' + zhSans.bold,
};
// The two addresses are the already-used VAL preview fonts. No new third-party
// font origin or bundled font is added, and local faces remain the fallback.
const dinRoot = "https://lolstatic-a.akamaihd.net/webfonts/live/fonts/dinnext/";
const din: FaceSource = {
  regular: local("DIN Next W1G", "DINNextW1G", "DIN Next LT Pro Regular")
    + ',url("' + dinRoot + 'a077222b-f869-4748-8eda-79372b7c40a1.woff2") format("woff2"),' + roman.regular,
  bold: local("DIN Next W1G Bold", "DINNextW1G-Bold", "DIN Next LT Pro Bold")
    + ',url("' + dinRoot + 'f855f545-9ff1-433c-912f-c58bd2d71d28.woff2") format("woff2"),' + roman.bold,
};
const sources: Record<FontScript, Partial<Record<FontName, FaceSource>>> = {
  zh: { original: zhSans, sourcehan: sourceHan, yahei,
    deng: fixed(["DengXian", "等线", "DengXian Regular", "Microsoft YaHei"], ["DengXian Bold", "等线 Bold", "DengXian-Bold", "Microsoft YaHei Bold"]),
    jheng: fixed(["Microsoft JhengHei", "MicrosoftJhengHeiRegular", "Microsoft YaHei"], ["Microsoft JhengHei Bold", "MicrosoftJhengHeiBold", "Microsoft YaHei Bold"]),
    notoSans: zhSans,
    notoSerif: fixed(["Noto Serif SC Regular", "NotoSerifSC-Regular", "Noto Serif SC", "Noto Serif CJK SC", "SimSun"],
      ["Noto Serif SC Bold", "NotoSerifSC-Bold", "Noto Serif SC", "Noto Serif CJK SC Bold", "Microsoft YaHei Bold"]) },
  latin: { original: roman, official: din, segoe: seg,
    arial: fixed(["Arial", "ArialMT", "Liberation Sans", "Helvetica"], ["Arial Bold", "Arial-BoldMT", "Liberation Sans Bold", "Helvetica Bold"]),
    georgia: fixed(["Georgia", "Liberation Serif", "Times New Roman"], ["Georgia Bold", "Georgia-Bold", "Liberation Serif Bold", "Times New Roman Bold"]),
    times: fixed(["Times New Roman", "TimesNewRomanPSMT", "Liberation Serif"], ["Times New Roman Bold", "TimesNewRomanPS-BoldMT", "Liberation Serif Bold"]),
    consolas: fixed(["Consolas", "Liberation Mono", "Menlo", "Courier New"], ["Consolas Bold", "Consolas-Bold", "Liberation Mono Bold", "Menlo Bold", "Courier New Bold"]) },
};
const selectors: Record<FontArea, string[]> = {
  top: [".shell > .workspace > header .gameTabs"],
  sidebar: [".shell > aside"],
  toolbar: [".shell .pageTitle", ".shell .toolbar", ".shell .activeVideoFilters", ".shell .videoFilters", ".shell .libraryAccountMenu"],
  hero: [".shell .stripe .heroInfo > strong"],
  kda: [".shell .stripe .heroInfo > span"],
  outcome: [".shell .stripe .resultText strong"],
  mode: [".shell .stripe .resultText span"],
  time: [".shell .stripe .matchStamp > strong"],
  count: [".shell .stripe .matchStamp > span"],
  map: [".shell .stripe .mapStripe > b"],
  clips: [".shell .card"],
  player: [".shell .mm-playerWindow"],
  settings: [".shell .settingsLayout", ".shell .stage > main:has(> .settingsLayout) > .pageTitle", ".mm-tab-glow-popover"],
};
const textMetrics: Partial<Record<FontArea, string>> = {
  top: ".shell .gameTabs .mm-top-game-label",
  hero: ".shell .stripe .heroInfo > strong",
  kda: ".shell .stripe .heroInfo > span",
  outcome: ".shell .stripe .resultText strong",
  mode: ".shell .stripe .resultText span",
  time: ".shell .stripe .matchStamp > strong, .shell .stripe .matchStamp .matchStampDate",
  count: ".shell .stripe .matchStamp > span",
  map: ".shell .stripe .mapStripe .matchMapName",
  clips: ".shell .card .caption :is(h3,p,small,span)",
  player: ".shell .mm-playerHeading :is(h2,span)",
};
const typeAttribute = "data-mm-script-fonts";
const styleId = "mymoment-script-font-style";
let prior = "";
export function buildTypography(baseline: FontBaseline, settings: FontSettings | undefined): string {
  if (!settings) return "";
  const base = fontBaseline(baseline);
  const global = effectiveFonts(baseline, settings, "all");
  const faces = new Map<string, string>();
  const vars = (fonts: ScriptFontPair) => {
    const aliases: string[] = [];
    for (const script of fontScripts) {
      const look: ScriptFont = fonts[script];
      if (sameScriptFont(look, base[script])) continue;
      const face = sources[script][look.font] ?? sources[script][base[script].font];
      if (!face) continue;
      const family = "MMScript-" + script + "-" + look.font + "-" + look.size + (look.bold ? "-bold" : "");
      aliases.push(family);
      if (faces.has(family)) continue;
      const scale = (look.size * 100 / baseline.font).toFixed(3);
      const rule = (source: string, weight: string) => '@font-face{font-family:"' + family + '";src:' + source
        + ';font-weight:' + weight + ';font-style:normal;font-display:swap;size-adjust:' + scale
        + '%;unicode-range:' + ranges[script] + ';}';
      faces.set(family, look.bold ? rule(face.bold, "700")
        : rule(face.regular, "100 549") + rule(face.bold, "550 900"));
    }
    const growth = Math.max(1, fonts.zh.size / baseline.font, fonts.latin.size / baseline.font).toFixed(3);
    return '--mm-user-type-face:' + [...aliases.map(name => JSON.stringify(name)), "var(--mm-font-body)"].join(",")
      + ';--mm-user-type-growth:' + growth + ';';
  };
  const page = 'html[' + typeAttribute + ']';
  const allPairs = fontAreas.map(([area]) => [area, effectiveFonts(baseline, settings, area)] as const);
  if (sameFontPair(global, base) && allPairs.every(([, pair]) => sameFontPair(pair, base))) return "";
  const rules: string[] = [page + '{' + vars(global) + '}'];
  const metrics = '{line-height:calc(1.12 * var(--mm-user-type-growth,1));}';
  const grow = (pair: ScriptFontPair) => Math.max(pair.zh.size,pair.latin.size) > baseline.font;
  rules.push(page + ' [data-mm-type-preview="all"]{' + vars(global) + '}');
  for (const [area, pair] of allPairs) {
    const preview = '[data-mm-type-preview="' + area + '"]';
    const targets = sameFontPair(pair, global) ? [preview] : [...selectors[area], preview];
    rules.push(targets.map(selector => page + " " + selector).join(",") + "{" + vars(pair) + "}");
    if (grow(pair)) {
      const viewTargets = textMetrics[area]?.split(", .shell") ?? [];
      rules.push([preview,...viewTargets.map((selector, i) => i ? ".shell" + selector : selector)]
        .map(selector => page + " " + selector).join(",") + metrics);
      if (area === "top") rules.push(page + " .shell .gameTabs .mm-top-game-label{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}");
    }
  }
  if (grow(global)) rules.push(page + ' [data-mm-type-preview="all"]' + metrics);
  return [...faces.values(), ...rules].join("\n");
}
export function applyTypography(root: HTMLElement, baseline: FontBaseline, settings?: FontSettings) {
  const key = JSON.stringify([baseline.font, baseline.typography, baseline.chineseTypography, settings]);
  if (key === prior) return;
  prior = key;
  const css = buildTypography(baseline, settings);
  let style = document.getElementById(styleId);
  if (!css) {
    style?.remove();
    root.removeAttribute(typeAttribute);
    return;
  }
  if (!style) {
    style = document.createElement("style");
    style.id = styleId;
    document.head.append(style);
  }
  style.textContent = css;
  root.setAttribute(typeAttribute, "");
}
