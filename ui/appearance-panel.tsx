import { autoMaskColor, contextMaskInk, contextHoverInk, dominantWallpaperColor, visibleWallpaperTone, wallpaperAccent } from "./mask-color";
import {PosterSettings} from "./poster-desktop";
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "./components";
import { TopGameGlowEditor } from "./top-game-glow-editor";
import { TypographySettings } from "./typography-settings";
import { applyTypography } from "./typography-styles";
import {
  appearanceKey, legacyAppearanceKey, wallpaperFallbackAccent, appearanceRanges, layoutRanges, panelBlurRange, defaultAppearance,
  defaultConfig, defaultLayout, defaultMatchSpotlight, defaultTextAccent, defaultMatchSpotlightOpacity, games, isRasterData,
  maxAppearanceBytes, matchSpotlightRange, matchSpotlightOpacityRange, parseAppearance,
  defaultGameTabSpotlight, defaultGameTabSpotlightOpacity, gameTabSpotlightRange, gameTabSpotlightOpacityRange,
  gameTabBottomGlow, gameTabBottomGlowKeys, gameTabBottomGlowRange, migrateLiveBottomGlow,
  gameTabPressBoosts, gameTabPressBoostBounds,
  serializeAppearance, wallpaperSource, type AppearanceConfig, type AppearanceGame,
  type AppearanceLayout, type AppearanceProfile,
} from "./appearance-model";

const cssKeys = [
  "--mm-accent", "--mm-accent-rgb", "--mm-bg", "--mm-base-rgb", "--mm-text", "--mm-text-accent", "--mm-tab-label-ink",
  "--mm-mask-opacity", "--mm-photo-light",
  "--mm-font", "--mm-spacing", "--mm-panel-frost", "--mm-match-spotlight-width", "--mm-match-spotlight-alpha",
  "--mm-lol-tab-rgb", "--mm-val-tab-rgb", "--mm-game-tab-glow-width", "--mm-game-tab-glow-alpha",
  "--mm-tab-bottom-width", "--mm-tab-bottom-height", "--mm-tab-bottom-alpha",
  "--mm-tab-press-width-multiplier", "--mm-tab-press-opacity-multiplier",
  "--mm-mask-rgb", "--mm-context-ink", "--mm-context-hover-ink", "--mm-context-heading-ink",
] as const;
const labels = { lol: "英雄联盟", val: "无畏契约" };
function rgb(hex: string) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(" ");
}
function maskColor(profile: AppearanceProfile, tone?: string) {
  return profile.maskColor ?? autoMaskColor(tone, profile.base, profile.ink);
}
function applyLook(game: AppearanceGame, profiles: AppearanceConfig["profiles"], layout: AppearanceLayout, panelBlur: number, themes: Record<AppearanceGame,string>, wallpaperTone: string | undefined) {
  const h = document.documentElement;
  const c = profiles[game];
  const matchSpotlight = layout.matchSpotlight ?? defaultMatchSpotlight;
  const matchSpotlightOpacity = layout.matchSpotlightOpacity ?? defaultMatchSpotlightOpacity;
  const tabRange = layout.gameTabSpotlight ?? defaultGameTabSpotlight;
  const tabOpacity = layout.gameTabSpotlightOpacity ?? defaultGameTabSpotlightOpacity;
  const { gameTabBottomGlowWidth: width, gameTabBottomGlowHeight: height, gameTabBottomGlowOpacity: alpha } = gameTabBottomGlow(layout);
  const pressBoosts = gameTabPressBoosts(layout);
  const mask = maskColor(c, wallpaperTone);
  const backdrop = visibleWallpaperTone(wallpaperTone,c.base,c.brightness);
  const textAccent = c.textAccent ?? defaultTextAccent[game];
  const vars = [
    themes[game], rgb(themes[game]), c.base, rgb(c.base), c.ink, textAccent, textAccent,
    String(c.menuScrim / 100),
    String(c.brightness / 100), String(layout.font / 100), String(layout.spacing / 100),
    panelBlur ? "blur(" + panelBlur + "px)" : "none", matchSpotlight + "%", String(matchSpotlightOpacity / 100),
    rgb(themes.lol), rgb(themes.val), tabRange + "%", String(tabRange ? tabOpacity / 100 : 0),
    width + "%", height + "%", String(width && height ? alpha / 100 : 0),
    String(1 + pressBoosts.gameTabPressRangeBoost / 100),
    String(1 + pressBoosts.gameTabPressOpacityBoost / 100),
    rgb(mask),
    contextMaskInk(mask,c.menuScrim,backdrop,c.ink),
    contextHoverInk(mask,c.menuScrim,backdrop,themes[game],c.ink),
    contextMaskInk(mask,c.menuScrim,backdrop,textAccent),
  ];
  h.dataset.appearanceGame = game;
  h.dataset.appearanceTypography = layout.typography;
  h.dataset.appearanceChineseTypography = layout.chineseTypography ?? "original";
  h.dataset.appearanceItemBorders = layout.itemBorders ? "on" : "off";
  h.dataset.appearanceMatchSpotlight = matchSpotlight > 0 && matchSpotlightOpacity > 0 ? "on" : "off";
  h.classList.toggle("mm-has-wallpaper", c.paper !== "off");
  h.toggleAttribute("data-mm-mask-visible",c.menuScrim>0);
  h.toggleAttribute("data-mm-mask-opaque",c.menuScrim===100);
  cssKeys.forEach((key, i) => h.style.setProperty(key, vars[i]));
  applyTypography(h, layout, layout.fontSettings);
}
type SavedLook = { config: AppearanceConfig; needsSave: boolean; migrationNote?: string };
const bottomGlowMigrationNote = "已把旧的底部高光设置合为两款游戏共用。";
function readSaved(game: AppearanceGame, editorGame: AppearanceGame): SavedLook | null {
  for (const key of [appearanceKey, legacyAppearanceKey]) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === "classic") {
        const config = defaultConfig();
        for (const g of games) Object.assign(config.profiles[g], {
          paper: "off", accentSource:"wallpaper", accent:wallpaperFallbackAccent[g],
        });
        config.layout.typography = "original";
        return { config, needsSave: true };
      }
      if (raw) {
        const { profiles, layout, panelBlur, migratedLayout, migratedBottomGlow } = parseAppearance(raw, game, editorGame);
        return { config: { profiles, layout, panelBlur }, needsSave: key !== appearanceKey || migratedLayout || migratedBottomGlow,
          migrationNote: (migratedLayout ? "已将旧字号与间距合为共用。" : "") + (migratedBottomGlow ? bottomGlowMigrationNote : "") };
      }
    } catch { /* Try the prior revision if current settings cannot be read. */ }
  }
  return null;
}
async function validatePicture(src: string) {
  if (!isRasterData(src)) throw new Error("仅支持 JPEG、PNG 或 WebP 本地背景图。");
  const img = new Image();
  img.src = src;
  await img.decode();
  if (img.naturalWidth < 160 || img.naturalHeight < 90 ||
      img.naturalWidth > 8192 || img.naturalHeight > 8192 ||
      img.naturalWidth * img.naturalHeight > 30_000_000)
    throw new Error("本地背景图尺寸不合适。");
}
async function readPicture(file: File) {
  if (file.size > 8 * 1024 * 1024) throw new Error("图片不能超过 8 MB。");
  const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const at = (start: number, tag: string) =>
    [...tag].every((letter, i) => signature[start + i] === letter.charCodeAt(0));
  if (!(signature[0] === 0xff && signature[1] === 0xd8 ||
      signature[0] === 137 && at(1, "PNG") ||
      at(0, "RIFF") && at(8, "WEBP")))
    throw new Error("请选择 JPEG、PNG 或 WebP 图片。");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 160 || bitmap.height < 90 || bitmap.width > 8192 ||
        bitmap.height > 8192 || bitmap.width * bitmap.height > 30_000_000)
      throw new Error("图片尺寸不合适。");
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("无法读取图片。");
    for (const [limit, quality] of [[1920, .83], [1620, .76], [1220, .70]]) {
      const ratio = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.round(bitmap.width * ratio);
      canvas.height = Math.round(bitmap.height * ratio);
      context.fillStyle = "#101820";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/webp", quality);
      if (isRasterData(data)) return data;
    }
  } finally { bitmap.close(); }
  throw new Error("压缩后的图片仍过大，请换一张。");
}

function useWallpaperTone(source: string, base: string) {
  const [sample,setSample]=useState<{source:string;base:string;tone?:string;accent?:string}>();
  useEffect(()=>{
    if(!source)return;
    const picture=new Image();
    let canceled=false;
    picture.onload=()=>{
      if(canceled)return;
      try{
        const canvas=document.createElement("canvas");
        canvas.width=48;canvas.height=27;
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        if(!ctx)return;
        ctx.drawImage(picture,0,0,canvas.width,canvas.height);
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        setSample({source,base,tone:dominantWallpaperColor(pixels),accent:wallpaperAccent(pixels,base)});
      }catch{/* No usable pixels: the normal game palette supplies the color. */}
    };
    picture.src=source;
    return()=>{canceled=true;picture.onload=null;};
  },[source,base]);
  return sample?.source===source&&sample.base===base?sample:undefined;
}

export function useAppearance(game: AppearanceGame, editorGame: AppearanceGame = game) {
  const saved = useRef<SavedLook | null | undefined>(undefined);
  if (saved.current === undefined) saved.current = readSaved(game, editorGame);
  const [config, setConfig] = useState<AppearanceConfig>(() => saved.current?.config ?? defaultConfig());
  const [message, setMessage] = useState("");
  const model = useRef(config);
  const operation = useRef(0);
  const pendingEdit = useRef<ReturnType<typeof setTimeout> | null>(null);
  function replace(next: AppearanceConfig) {
    model.current = next;
    setConfig(next);
  }
  function storeConfig(next: AppearanceConfig, success = "") {
    try {
      localStorage.setItem(appearanceKey, serializeAppearance(next));
      if (success) setMessage(success);
      return true;
    } catch {
      setMessage("外观已预览，但没能写入本机设置。请导出 JSON 备份。");
      return false;
    }
  }
  function flush() {
    if (pendingEdit.current === null) return;
    clearTimeout(pendingEdit.current);
    pendingEdit.current = null;
    storeConfig(model.current);
  }
  function edit(next: AppearanceConfig) {
    operation.current++;
    replace(next);
    if (pendingEdit.current !== null) clearTimeout(pendingEdit.current);
    pendingEdit.current = setTimeout(flush, 120);
  }
  function tune(target: AppearanceGame, patch: Partial<AppearanceProfile>) {
    const { profiles } = model.current;
    edit({ ...model.current, profiles: { ...profiles, [target]: { ...profiles[target], ...patch } } });
  }
  function tuneLayout(patch: Partial<AppearanceLayout>) {
    edit({ ...model.current, layout: { ...model.current.layout, ...patch } });
  }
  const tunePanelBlur = (value: number) => edit({ ...model.current, panelBlur: value });
  function migrationNotice() {
    return "已沿用" + labels[game] + "的字号与间距，并同步到两款游戏。";
  }
  async function openPortable(explicit = false) {
    const seq = ++operation.current;
    try {
      const data = await invoke<string | null>("appearance_config");
      if (!data) {
        if (explicit && seq === operation.current) setMessage("程序旁没有 MyMoment-appearance.json，可直接导入浏览器 JSON。");
        return;
      }
      const { profiles, layout, panelBlur, migratedLayout, migratedBottomGlow, replacedLegacyWallpaper } = parseAppearance(data, game, editorGame);
      await Promise.all(games.filter((g) => profiles[g].paper === "personal").map((g) => validatePicture(profiles[g].custom)));
      if (seq !== operation.current) return;
      flush();
      const next = { profiles, layout, panelBlur };
      replace(next);
      const status = (replacedLegacyWallpaper
        ? "已读取同目录配置；旧背景图预设已换为内置背景图。"
        : "已读取随程序保存的外观配置。") + (migratedLayout ? migrationNotice() : "") +
        (migratedBottomGlow ? bottomGlowMigrationNote : "");
      if (explicit || migratedLayout || migratedBottomGlow) storeConfig(next, status);
      else setMessage(status);
    } catch {
      if (seq === operation.current && explicit) setMessage("未能读取随程序的外观配置，当前外观没有改动。");
    }
  }
  useEffect(() => {
    if (!saved.current) void openPortable();
    else if (saved.current.needsSave && storeConfig(model.current, saved.current.migrationNote))
      saved.current.needsSave = false;
    const savePending = () => flush();
    addEventListener("pagehide", savePending);
    return () => {
      removeEventListener("pagehide", savePending);
      flush();
      operation.current++;
    };
  }, []);

  const { layout, profiles } = config;
  const profile = profiles[editorGame];
  const lolSample=useWallpaperTone(wallpaperSource("lol",profiles.lol),profiles.lol.base);
  const valSample=useWallpaperTone(wallpaperSource("val",profiles.val),profiles.val.base);
  const sample={lol:lolSample,val:valSample};
  const resolvedAccent=(g:AppearanceGame)=>profiles[g].accentSource==="manual"?profiles[g].accent:
    sample[g]?.accent ?? wallpaperFallbackAccent[g];
  const themes={lol:resolvedAccent("lol"),val:resolvedAccent("val")};
  const autoEditorMask=autoMaskColor(sample[editorGame]?.tone,profile.base,profile.ink);
  const liveGlow = migrateLiveBottomGlow(config, editorGame);
  useLayoutEffect(() => {
    if (liveGlow.migrated) {
      replace(liveGlow.config);
      storeConfig(liveGlow.config, bottomGlowMigrationNote);
    }
    applyLook(game, liveGlow.config.profiles, liveGlow.config.layout, config.panelBlur, themes, sample[game]?.tone);
  }, [game, profiles, layout, config.panelBlur, editorGame, lolSample, valSample]);
  async function importFile(file: File) {
    const seq = ++operation.current;
    try {
      if (file.size > maxAppearanceBytes) throw new Error("配置文件超过 2 MB。");
      const { profiles, layout, panelBlur, migratedLayout, migratedBottomGlow, replacedLegacyWallpaper } = parseAppearance(await file.text(), game, editorGame);
      await Promise.all(games.filter((g) => profiles[g].paper === "personal").map((g) => validatePicture(profiles[g].custom)));
      if (seq !== operation.current) return;
      flush();
      const next = { profiles, layout, panelBlur };
      replace(next);
      storeConfig(next, (replacedLegacyWallpaper
        ? "已导入两款游戏的外观；旧官方背景图预设不随公开包分发，已改用内置背景图。"
        : "已导入并保存两款游戏的外观配置。") + (migratedLayout ? migrationNotice() : "") +
        (migratedBottomGlow ? bottomGlowMigrationNote : ""));
    } catch (e) {
      if (seq === operation.current)
        setMessage(e instanceof SyntaxError ? "JSON 无法读取，请选择编辑器导出的配置。" : e instanceof Error ? e.message : "未能导入配置。");
    }
  }
  async function chooseImage(file: File, target: AppearanceGame) {
    const seq = ++operation.current;
    try {
      const custom = await readPicture(file);
      if (seq !== operation.current) return;
      tune(target, { custom, paper: "personal" });
      flush();
    } catch (e) {
      if (seq === operation.current)
        setMessage(e instanceof Error ? e.message : "未能读取本地背景图。");
    }
  }
  function reset(target: AppearanceGame) {
    operation.current++;
    flush();
    const next = {
      ...model.current,
      profiles: { ...model.current.profiles, [target]: defaultAppearance(target) },
    };
    replace(next);
    storeConfig(next, "已恢复" + labels[target] + "的独立外观；共用排版未改动。");
  }
  function resetLayout() {
    operation.current++;
    flush();
    const next = { ...model.current, layout: defaultLayout() };
    replace(next);
    storeConfig(next, "已恢复两款游戏共用的默认排版；配色、背景图和遮罩未改动。");
  }
  function exportProfiles() {
    flush();
    const url = URL.createObjectURL(new Blob([serializeAppearance(model.current)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "MyMoment-外观配置.json";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  // A clip may belong to a different game than the manually selected app theme.
  const maskStyleFor = (target: AppearanceGame) => ({
    "--mm-mask-rgb": rgb(maskColor(profiles[target], sample[target]?.tone)),
    "--mm-mask-opacity": String(profiles[target].menuScrim / 100),
  } as CSSProperties);
  return {
    maskStyleFor, profile, autoEditorMask, editorThemeAccent: themes[editorGame], layout: liveGlow.config.layout, panelBlur: config.panelBlur, image: wallpaperSource(game, profiles[game]), message, tune, tuneLayout, tunePanelBlur, openPortable,
    importFile, chooseImage, reset, resetLayout, exportProfiles,
  };
}

type Control = keyof typeof appearanceRanges;
type LayoutControl = keyof typeof layoutRanges;
function AppearanceSlider({ id, name, range, value, clear, unit = "%", zeroLabel, onChange }: {
  id: string;
  name: string;
  range: readonly [number, number];
  value: number;
  clear?: boolean;
  unit?: "%" | "px";
  zeroLabel?: string;
  onChange: (value: number) => void;
}) {
  const atZero = zeroLabel ?? (unit === "px" ? "关闭模糊" : "全透明");
  return <div className="mm-appearance-row">
    <label htmlFor={id}>{name} <output htmlFor={id}>{value}{unit}</output></label>
    <div className="mm-appearance-range">
      <input type="range" id={id} min={range[0]} max={range[1]} value={value}
        aria-valuetext={value === 0 ? atZero + (unit === "px" ? "，0 像素" : "，0%") : value + unit}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
      {clear && <Button aria-label={name + "：" + atZero} aria-pressed={value === 0}
        onClick={() => onChange(0)}>{atZero}</Button>}
    </div>
  </div>;
}
const colorFields = [["ink", "主文字"]] as const;
const bottomGlowLabels = {
  gameTabBottomGlowOpacity: "底部高光不透明度",
  gameTabBottomGlowWidth: "底部高光宽度",
  gameTabBottomGlowHeight: "底部高光高度",
} as const;

function GameTabBottomGlowControls({ idPrefix, layout, tuneLayout }: {
  idPrefix: string;
  layout: AppearanceLayout;
  tuneLayout: (patch: Partial<AppearanceLayout>) => void;
}) {
  const values = gameTabBottomGlow(layout);
  return <>{gameTabBottomGlowKeys.map(key => (
    <AppearanceSlider key={key} id={idPrefix + "-" + key} name={bottomGlowLabels[key]}
      value={values[key]} range={gameTabBottomGlowRange} zeroLabel="关闭底部高光"
      onChange={value => tuneLayout({ [key]: value })} />
  ))}</>;
}

export function AppearancePanel({ game, appearance, chooseGame, themeBinding, goToLibrary, openPosterWorkspace }: {
  game: AppearanceGame;
  appearance: ReturnType<typeof useAppearance>;
  chooseGame: (game: AppearanceGame) => void;
  themeBinding: {
    followsGame: boolean;
    activeTheme: AppearanceGame;
    setFollow: (follow: boolean, trigger: HTMLElement) => void;
    chooseTheme: (game: AppearanceGame, trigger: HTMLElement) => void;
  };
  goToLibrary: () => void;
  openPosterWorkspace?: () => void;
}) {
  const importInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const { profile, layout } = appearance;
  const slider = (key: Control, name: string, clear = false) =>
    <AppearanceSlider key={key} id={"appearance-" + key} name={name} clear={clear}
      range={appearanceRanges[key]} value={profile[key]}
      onChange={(value) => appearance.tune(game, { [key]: value })} />;
  const layoutSlider = (key: LayoutControl, name: string) =>
    <AppearanceSlider id={"appearance-" + key} name={name}
      range={layoutRanges[key]} value={layout[key]}
      onChange={(value) => appearance.tuneLayout({ [key]: value })} />;
  const fileFrom = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    return file;
  };
  return <section className="mm-appearance-editor" aria-labelledby="native-appearance">
    <div className="sourceHead">
      <h2 id="native-appearance">外观配置</h2>
      <Button onClick={goToLibrary}>查看录像页效果</Button>
    </div>
    <p>配色、背景图、遮罩和英雄海报按游戏保存；地图、文字、面板模糊和条目布局两款共用。修改即时生效，只保存在这台电脑。</p>
    <div className="mm-appearance-actions">
      <label className="settingRow mm-item-border-toggle" htmlFor="appearance-theme-follows-game">
        <span>主题跟随游戏<small>开启后，切换录像游戏时自动切换界面主题。</small></span>
        <input type="checkbox" id="appearance-theme-follows-game" aria-label="主题跟随游戏"
          checked={themeBinding.followsGame}
          onChange={event => themeBinding.setFollow(event.currentTarget.checked, event.currentTarget)} />
      </label>
    </div>
    {!themeBinding.followsGame && (
      <div className="mm-appearance-actions" role="group" aria-labelledby="appearance-manual-theme-label">
        <span id="appearance-manual-theme-label">手动选择主题</span>
        {games.map(g => (
          <Button key={g} aria-pressed={themeBinding.activeTheme === g}
            onClick={event => themeBinding.chooseTheme(g, event.currentTarget)}>{labels[g]}</Button>
        ))}
      </div>
    )}
    <div className="mm-appearance-actions" role="group" aria-label="录像预览布局（两款游戏共用）">
      <span>录像预览布局（共用）</span>
      {([["classic", "方案 1 · 原版"], ["dossier", "方案 2 · 英雄海报"]] as const).map(([value, label]) =>
        <Button key={value} aria-pressed={(layout.playerLayout ?? "classic") === value}
          onClick={() => appearance.tuneLayout({ playerLayout: value })}>{label}</Button>)}
    </div>
    <small>下面选择要编辑的游戏。单独设置的配色和海报只影响所选游戏，不会切换录像页或主题。</small>
    <div className="mm-appearance-actions" role="group" aria-label="选择编辑游戏">
      {games.map((g) => <Button key={g} aria-pressed={game === g} onClick={() => chooseGame(g)}>
        {labels[g]}
      </Button>)}
    </div>
    <div className="mm-appearance-grid">
      <fieldset>
        <legend>颜色与背景图</legend>
        <div className="mm-appearance-colors">
          {colorFields.map(([key, label]) => <label key={key}>
            {label}<input type="color" value={profile[key]}
              onChange={(e) => appearance.tune(game, { [key]: e.currentTarget.value })} />
          </label>)}
        </div>
        <div className="mm-mask-color-row">
          <label htmlFor="appearance-theme-accent">主题色</label>
          <input type="color" id="appearance-theme-accent" value={appearance.editorThemeAccent}
            onChange={e=>appearance.tune(game,{accent:e.currentTarget.value,accentSource:"manual"})}/>
          <Button type="button" aria-pressed={profile.accentSource==="wallpaper"}
            onClick={()=>appearance.tune(game,{accentSource:"wallpaper"})}>跟随背景图</Button>
          <Button type="button" aria-pressed={profile.accentSource==="manual"}
            onClick={()=>appearance.tune(game,{accentSource:"manual"})}>自选</Button>
        </div>
        <div className="mm-mask-color-row">
          <label htmlFor="appearance-text-accent">文字强调色</label>
          <input type="color" id="appearance-text-accent" value={profile.textAccent ?? defaultTextAccent[game]}
            onChange={e=>appearance.tune(game,{textAccent:e.currentTarget.value})}/>
          <Button type="button" aria-label="文字强调色恢复默认" aria-pressed={!profile.textAccent}
            onClick={()=>appearance.tune(game,{textAccent:undefined})}>恢复默认</Button>
        </div>
        <small>主题色默认使用各游戏的固定配色，也可选择「跟随背景图」。文字强调色独立，恢复默认时英雄联盟为金色，无畏契约为白色。</small>
        <label htmlFor="appearance-wallpaper">窗口背景图</label>
        <select id="appearance-wallpaper" value={profile.paper} onChange={(e) => {
          const paper = e.currentTarget.value;
          if (paper === "off" || paper === "builtin" || (game === "val" && (paper === "val-legacy" || paper === "val-ribbon")) || (paper === "personal" && profile.custom))
            appearance.tune(game, { paper });
        }}>
          <option value="builtin">内置背景图</option><option value="off">无背景图</option>
          {game === "val" && <option value="val-ribbon">原默认背景图</option>}
          {game === "val" && <option value="val-legacy">原版内置背景图</option>}
          {profile.custom && <option value="personal">本地背景图</option>}
        </select>
        <Button onClick={() => imageInput.current?.click()}>选择本地背景图片</Button>
        <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => {
          const file = fileFrom(e); if (file) void appearance.chooseImage(file, game);
        }} />
        {slider("brightness", "背景图亮度")}
      </fieldset>
      <fieldset>
        <legend>游戏遮罩与面板模糊</legend>
        {slider("menuScrim","遮罩不透明度",true)}
        <div className="mm-mask-color-row">
          <label htmlFor="mask-color">遮罩颜色</label>
          <input type="color" id="mask-color" value={profile.maskColor ?? appearance.autoEditorMask}
            onChange={event=>appearance.tune(game,{maskColor:event.currentTarget.value})}/>
          <Button type="button" aria-pressed={!profile.maskColor}
            onClick={()=>appearance.tune(game,{maskColor:undefined})}>自动取色</Button>
        </div>
        <AppearanceSlider id="appearance-panelBlur" name="面板背景模糊" clear unit="px"
          range={panelBlurRange} value={appearance.panelBlur} onChange={appearance.tunePanelBlur} />
        <small>每款游戏各自保存。侧栏、顶部、工作区、菜单和录像预览共用此遮罩；旧配置以原菜单遮罩为准。自动从背景图取色，无背景时用主题底色。面板模糊仍为两款共用。</small>
      </fieldset>
      <TypographySettings layout={layout} change={fontSettings => appearance.tuneLayout({ fontSettings })} />
      <fieldset>
        <legend>间距与条目（共用）</legend>
        {layoutSlider("spacing", "卡片间距")}
        <AppearanceSlider id="appearance-match-spotlight" name="战绩条高光范围" zeroLabel="关闭高光"
          range={matchSpotlightRange} value={layout.matchSpotlight ?? defaultMatchSpotlight}
          onChange={(matchSpotlight) => appearance.tuneLayout({ matchSpotlight })} />
        <AppearanceSlider id="appearance-match-spotlight-opacity" name="战绩条高光不透明度" zeroLabel="关闭高光"
          range={matchSpotlightOpacityRange} value={layout.matchSpotlightOpacity ?? defaultMatchSpotlightOpacity}
          onChange={(matchSpotlightOpacity) => appearance.tuneLayout({ matchSpotlightOpacity })} />
        <small>两款游戏共用。范围默认 70%，超过横幅会自动裁切。不透明度 100% 保留原亮度；任一设为 0% 即关闭高光。</small>
        <label className="settingRow mm-item-border-toggle" htmlFor="appearance-item-borders">
          <span>条目边框<small>仅控制两款游戏的对局条目外框。</small></span>
          <input type="checkbox" role="switch" id="appearance-item-borders" aria-label="条目边框"
            checked={layout.itemBorders ?? false}
            onChange={(e) => appearance.tuneLayout({ itemBorders: e.currentTarget.checked })} />
        </label>
        <Button onClick={appearance.resetLayout}>恢复共用排版默认</Button>
      </fieldset>
      <fieldset>
        <legend>顶部游戏按钮高光</legend>
        <AppearanceSlider id="appearance-game-tab-spotlight" name="按钮高光范围" zeroLabel="关闭高光"
          range={gameTabSpotlightRange} value={layout.gameTabSpotlight ?? defaultGameTabSpotlight}
          onChange={(gameTabSpotlight) => appearance.tuneLayout({ gameTabSpotlight })} />
        <AppearanceSlider id="appearance-game-tab-spotlight-opacity" name="按钮高光不透明度" zeroLabel="关闭高光"
          range={gameTabSpotlightOpacityRange} value={layout.gameTabSpotlightOpacity ?? defaultGameTabSpotlightOpacity}
          onChange={(gameTabSpotlightOpacity) => appearance.tuneLayout({ gameTabSpotlightOpacity })} />
        <small>悬浮高光跟随鼠标，两款游戏共用范围和不透明度。任一设为 0% 即关闭悬浮高光，下方的选中高光不受影响。</small>
      </fieldset>
      <fieldset>
        <legend>点击时增强悬浮高光（共用）</legend>
        <AppearanceSlider id="appearance-game-tab-press-opacity-boost" name="点击不透明度增幅" zeroLabel="不增强不透明度"
          range={gameTabPressBoostBounds} value={gameTabPressBoosts(layout).gameTabPressOpacityBoost}
          onChange={(gameTabPressOpacityBoost) => appearance.tuneLayout({ ...gameTabPressBoosts(layout), gameTabPressOpacityBoost })} />
        <AppearanceSlider id="appearance-game-tab-press-range-boost" name="点击范围增幅" zeroLabel="不扩大范围"
          range={gameTabPressBoostBounds} value={gameTabPressBoosts(layout).gameTabPressRangeBoost}
          onChange={(gameTabPressRangeBoost) => appearance.tuneLayout({ ...gameTabPressBoosts(layout), gameTabPressRangeBoost })} />
        <small>沿悬浮点淡入增强，松开后淡回原效果。0% 表示该项不增强；关闭悬浮高光后也不增强。</small>
      </fieldset>
      <fieldset>
        <legend>选中按钮底部高光（共用）</legend>
        <GameTabBottomGlowControls idPrefix="appearance" layout={layout} tuneLayout={appearance.tuneLayout} />
        <TopGameGlowEditor>
          <GameTabBottomGlowControls idPrefix="appearance-float" layout={layout} tuneLayout={appearance.tuneLayout} />
        </TopGameGlowEditor>
        <small>两款游戏共用大小和不透明度，颜色仍使用各自的强调色。任一项为 0% 即关闭底部高光，悬浮和文字发光不受影响。</small>
      </fieldset>
      <PosterSettings game={game} onLive={openPosterWorkspace} />
    </div>
    <div className="mm-appearance-actions">
      <Button variant="solid" onClick={() => importInput.current?.click()}>导入浏览器 JSON</Button>
      <input ref={importInput} type="file" accept=".json,application/json" hidden onChange={(e) => {
        const file = fileFrom(e); if (file) void appearance.importFile(file);
      }} />
      <Button onClick={appearance.exportProfiles}>导出 JSON</Button>
      <Button onClick={() => void appearance.openPortable(true)}>使用同目录配置</Button>
      <Button onClick={() => appearance.reset(game)}>恢复当前游戏外观</Button>
    </div>
    {appearance.message && <p className="mm-appearance-status" role="status">{appearance.message}</p>}
  </section>;
}
