/** Font settings are stored beside the legacy look. A missing field inherits the
 * applicable global value; the old knob stays as the unmodified layout baseline. */
export const fontSizeRange = [60, 200] as const;
export const preferredCjk = {
  original: "原字体",
  sourcehan: "思源黑体 · 无畏契约国服",
  yahei: "微软雅黑",
  deng: "等线",
  jheng: "微軟正黑體",
  notoSans: "Noto Sans SC",
  notoSerif: "Noto Serif SC",
} as const;
export const preferredLatin = {
  official: "无畏契约 · DIN Next",
  original: "原字体 · Bahnschrift",
  segoe: "Segoe UI",
  arial: "Arial",
  georgia: "Georgia",
  times: "Times New Roman",
  consolas: "Consolas",
} as const;
export type FontScript = "zh" | "latin";
export const fontScripts = ["zh", "latin"] as const;
export const fontAreas = [
  ["top", "顶部游戏按钮"],
  ["sidebar", "左侧栏与存储空间"],
  ["toolbar", "顶部工具栏与筛选"],
  ["hero", "横幅 · 英雄称号"],
  ["kda", "横幅 · 战绩"],
  ["outcome", "横幅 · 胜负与比分"],
  ["mode", "横幅 · 对局模式"],
  ["time", "横幅 · 日期和时间"],
  ["count", "横幅 · 录像数量"],
  ["map", "横幅 · 地图名称"],
  ["clips", "录像卡片"],
  ["player", "录像预览"],
  ["settings", "设置页面"],
] as const;
export type FontArea = (typeof fontAreas)[number][0];
export type FontScope = "all" | FontArea;
export type FontName = keyof typeof preferredCjk | keyof typeof preferredLatin;
export type ScriptFont = { font: FontName; size: number; bold: boolean };
export type ScriptFontPair = Record<FontScript, ScriptFont>;
export type ScriptFontPatch = Partial<ScriptFont>;
type ScriptPairPatch = Partial<Record<FontScript, ScriptFontPatch>>;
export type FontAreaOverride = ScriptPairPatch & { enabled: boolean };
export type FontSettings = {
  all?: ScriptPairPatch;
  areas?: Partial<Record<FontArea, FontAreaOverride>>;
};
export type FontBaseline = {
  font: number;
  typography: "official" | "original";
  chineseTypography?: "original" | "sourcehan";
};
const row = (x: unknown): Record<string, unknown> | undefined =>
  x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : undefined;
const fontAllowed = (script: FontScript, value: unknown): value is FontName =>
  typeof value === "string" && Object.hasOwn(script === "zh" ? preferredCjk : preferredLatin, value);
export function fontSize(value: number): number {
  return Math.round(Math.min(fontSizeRange[1], Math.max(fontSizeRange[0], value)));
}
function parseScript(script: FontScript, data: unknown): ScriptFontPatch | undefined {
  const x = row(data);
  if (!x) return;
  const out: ScriptFontPatch = {};
  if (fontAllowed(script, x.font)) out.font = x.font;
  if (typeof x.size === "number" && Number.isFinite(x.size)) out.size = fontSize(x.size);
  if (typeof x.bold === "boolean") out.bold = x.bold;
  return Object.keys(out).length ? out : undefined;
}
function parsePair(data: unknown): ScriptPairPatch {
  const pair: ScriptPairPatch = {};
  const source = row(data);
  for (const script of fontScripts) {
    const config = parseScript(script, source?.[script]);
    if (config) pair[script] = config;
  }
  return pair;
}
export function parseFontSettings(raw: unknown): FontSettings | undefined {
  const data = row(raw);
  if (!data) return;
  const all = parsePair(data.all);
  const areas: Partial<Record<FontArea, FontAreaOverride>> = {};
  const rawAreas = row(data.areas);
  for (const [name] of fontAreas) {
    const item = row(rawAreas?.[name]);
    if (item && typeof item.enabled === "boolean")
      areas[name] = { enabled: item.enabled, ...parsePair(item) };
  }
  return Object.keys(all).length || Object.keys(areas).length ? { all, areas } : undefined;
}
export const fontBaseline = (layout: FontBaseline): ScriptFontPair => ({
  zh: { font: layout.chineseTypography ?? "original", size: layout.font, bold: false },
  latin: { font: layout.typography, size: layout.font, bold: false },
});
export function effectiveFonts(layout: FontBaseline, settings: FontSettings | undefined, area: FontScope): ScriptFontPair {
  const base = fontBaseline(layout);
  const custom = area === "all" ? undefined : settings?.areas?.[area];
  return {
    zh: { ...base.zh, ...settings?.all?.zh, ...(custom?.enabled ? custom.zh : {}) },
    latin: { ...base.latin, ...settings?.all?.latin, ...(custom?.enabled ? custom.latin : {}) },
  };
}
export const sameScriptFont = (a: ScriptFont, b: ScriptFont) => a.font === b.font && a.size === b.size && a.bold === b.bold;
export const sameFontPair = (a: ScriptFontPair, b: ScriptFontPair) => sameScriptFont(a.zh, b.zh) && sameScriptFont(a.latin, b.latin);
export function editScriptFont(settings: FontSettings, scope: FontScope, script: FontScript, patch?: ScriptFontPatch): FontSettings {
  if (scope === "all") {
    const { [script]: old, ...other } = settings.all ?? {};
    return { ...settings, all: patch === undefined ? other : { ...other, [script]: { ...old, ...patch } } };
  }
  const area = settings.areas?.[scope] ?? { enabled: true };
  const { [script]: old, ...other } = area;
  return { ...settings, areas: { ...settings.areas, [scope]: patch === undefined
    ? other : { ...other, [script]: { ...old, ...patch } } } };
}
