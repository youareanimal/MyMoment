import {PosterSettings} from "./poster-desktop";
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "./components";
import {
  appearanceKey, legacyAppearanceKey, appearanceRanges, layoutRanges, panelBlurRange, defaultAppearance,
  defaultConfig, defaultLayout, defaultMatchSpotlight, defaultMatchSpotlightOpacity, games, isRasterData,
  maxAppearanceBytes, matchSpotlightRange, matchSpotlightOpacityRange, parseAppearance,
  serializeAppearance, wallpaperSource, type AppearanceConfig, type AppearanceGame,
  type AppearanceLayout, type AppearanceProfile,
} from "./appearance-model";

const cssKeys = [
  "--mm-accent", "--mm-accent-rgb", "--mm-bg", "--mm-base-rgb", "--mm-text",
  "--mm-side", "--mm-top", "--mm-space", "--mm-photo-light",
  "--mm-font", "--mm-spacing", "--mm-panel-frost", "--mm-match-spotlight-width", "--mm-match-spotlight-alpha",
] as const;
const labels = { lol: "英雄联盟", val: "无畏契约" };
function rgb(hex: string) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(" ");
}
function applyLook(game: AppearanceGame, c: AppearanceProfile, layout: AppearanceLayout, panelBlur: number) {
  const h = document.documentElement;
  const matchSpotlight = layout.matchSpotlight ?? defaultMatchSpotlight;
  const matchSpotlightOpacity = layout.matchSpotlightOpacity ?? defaultMatchSpotlightOpacity;
  const vars = [
    c.accent, rgb(c.accent), c.base, rgb(c.base), c.ink,
    String(c.sidebarScrim / 100), String(c.headerScrim / 100), String(c.workspaceScrim / 100),
    String(c.brightness / 100), String(layout.font / 100), String(layout.spacing / 100),
    panelBlur ? "blur(" + panelBlur + "px)" : "none", matchSpotlight + "%", String(matchSpotlightOpacity / 100),
  ];
  h.dataset.appearanceGame = game;
  h.dataset.appearanceTypography = layout.typography;
  h.dataset.appearanceItemBorders = layout.itemBorders ? "on" : "off";
  h.dataset.appearanceMatchSpotlight = matchSpotlight > 0 && matchSpotlightOpacity > 0 ? "on" : "off";
  h.classList.toggle("mm-has-wallpaper", c.paper !== "off");
  cssKeys.forEach((key, i) => h.style.setProperty(key, vars[i]));
}
type SavedLook = { config: AppearanceConfig; needsSave: boolean };
function readSaved(game: AppearanceGame): SavedLook | null {
  for (const key of [appearanceKey, legacyAppearanceKey]) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === "classic") {
        const config = defaultConfig();
        for (const g of games) config.profiles[g].paper = "off";
        config.layout.typography = "original";
        return { config, needsSave: true };
      }
      if (raw) {
        const { profiles, layout, panelBlur, migratedLayout } = parseAppearance(raw, game);
        return { config: { profiles, layout, panelBlur }, needsSave: key !== appearanceKey || migratedLayout };
      }
    } catch { /* Try the prior revision if current settings cannot be read. */ }
  }
  return null;
}
async function validatePicture(src: string) {
  if (!isRasterData(src)) throw new Error("仅支持 JPEG、PNG 或 WebP 本地图。");
  const img = new Image();
  img.src = src;
  await img.decode();
  if (img.naturalWidth < 160 || img.naturalHeight < 90 ||
      img.naturalWidth > 8192 || img.naturalHeight > 8192 ||
      img.naturalWidth * img.naturalHeight > 30_000_000)
    throw new Error("本地图尺寸不合适。");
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

export function useAppearance(game: AppearanceGame) {
  const saved = useRef<SavedLook | null | undefined>(undefined);
  if (saved.current === undefined) saved.current = readSaved(game);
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
      const { profiles, layout, panelBlur, migratedLayout, replacedLegacyWallpaper } = parseAppearance(data, game);
      await Promise.all(games.filter((g) => profiles[g].paper === "personal").map((g) => validatePicture(profiles[g].custom)));
      if (seq !== operation.current) return;
      flush();
      const next = { profiles, layout, panelBlur };
      replace(next);
      const status = (replacedLegacyWallpaper
        ? "已读取同目录配置；旧地图预设已换为内置底图。"
        : "已读取随程序保存的外观配置。") + (migratedLayout ? migrationNotice() : "");
      if (explicit || migratedLayout) storeConfig(next, status);
      else setMessage(status);
    } catch {
      if (seq === operation.current && explicit) setMessage("未能读取随程序的外观配置，当前外观没有改动。");
    }
  }
  useEffect(() => {
    if (!saved.current) void openPortable();
    else if (saved.current.needsSave && storeConfig(model.current, migrationNotice()))
      saved.current.needsSave = false;
    const savePending = () => flush();
    addEventListener("pagehide", savePending);
    return () => {
      removeEventListener("pagehide", savePending);
      flush();
      operation.current++;
    };
  }, []);

  const { layout } = config;
  const profile = config.profiles[game];
  useLayoutEffect(() => { applyLook(game, profile, layout, config.panelBlur); }, [game, profile, layout, config.panelBlur]);
  async function importFile(file: File) {
    const seq = ++operation.current;
    try {
      if (file.size > maxAppearanceBytes) throw new Error("配置文件超过 2 MB。");
      const { profiles, layout, panelBlur, migratedLayout, replacedLegacyWallpaper } = parseAppearance(await file.text(), game);
      await Promise.all(games.filter((g) => profiles[g].paper === "personal").map((g) => validatePicture(profiles[g].custom)));
      if (seq !== operation.current) return;
      flush();
      const next = { profiles, layout, panelBlur };
      replace(next);
      storeConfig(next, (replacedLegacyWallpaper
        ? "已导入两款游戏的外观；旧官方地图预设不随公开包分发，已改用内置底图。"
        : "已导入并保存两款游戏的外观配置。") + (migratedLayout ? migrationNotice() : ""));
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
        setMessage(e instanceof Error ? e.message : "未能读取本地图。");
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
    storeConfig(next, "已恢复两款游戏共用的默认排版；配色、底图和遮罩未改动。");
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
  return {
    profile, layout, panelBlur: config.panelBlur, image: wallpaperSource(game, profile), message, tune, tuneLayout, tunePanelBlur, openPortable,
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
const regionSliders = [
  ["sidebarScrim", "左侧栏遮罩"], ["headerScrim", "顶部栏遮罩"], ["workspaceScrim", "工作区遮罩"],
] as const;
const colorFields = [["accent", "强调色"], ["ink", "主文字"]] as const;

export function AppearancePanel({ game, appearance, chooseGame, goToLibrary, openPosterWorkspace }: {
  game: AppearanceGame;
  appearance: ReturnType<typeof useAppearance>;
  chooseGame: (game: AppearanceGame) => void;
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
    <p>配色、底图和遮罩按游戏保存，面板模糊和条目外观两款游戏共用。修改即时生效，只保存在这台电脑。</p>
    <div className="mm-appearance-actions" role="group" aria-label="选择编辑游戏">
      {games.map((g) => <Button key={g} aria-pressed={game === g} onClick={() => chooseGame(g)}>
        {labels[g]}
      </Button>)}
    </div>
    <div className="mm-appearance-grid">
      <fieldset>
        <legend>颜色与底图</legend>
        <div className="mm-appearance-colors">
          {colorFields.map(([key, label]) => <label key={key}>
            {label}<input type="color" value={profile[key]}
              onChange={(e) => appearance.tune(game, { [key]: e.currentTarget.value })} />
          </label>)}
        </div>
        <label htmlFor="appearance-wallpaper">窗口底图</label>
        <select id="appearance-wallpaper" value={profile.paper} onChange={(e) => {
          const paper = e.currentTarget.value;
          if (paper === "off" || paper === "builtin" || (paper === "personal" && profile.custom))
            appearance.tune(game, { paper });
        }}>
          <option value="builtin">内置底图</option><option value="off">无底图</option>
          {profile.custom && <option value="personal">本地图</option>}
        </select>
        <Button onClick={() => imageInput.current?.click()}>选择本地图片</Button>
        <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => {
          const file = fileFrom(e); if (file) void appearance.chooseImage(file, game);
        }} />
        {slider("brightness", "底图亮度")}
      </fieldset>
      <fieldset>
        <legend>区域遮罩与面板模糊</legend>
        {regionSliders.map(([key, name]) => slider(key, name, true))}
        <AppearanceSlider id="appearance-panelBlur" name="面板背景模糊" clear unit="px"
          range={panelBlurRange} value={appearance.panelBlur} onChange={appearance.tunePanelBlur} />
        <small>面板不再叠底色。模糊两款共用，0px 时直接透出清晰背景。文字、图片和录像不受影响。</small>
      </fieldset>
      <fieldset>
        <legend>字体、间距与条目（共用）</legend>
        <small>两款游戏共用无畏契约字体、字号与间距；配色和底图仍可分别设置。</small>
        <label htmlFor="appearance-font-style">字体预设</label>
        <select id="appearance-font-style" value={layout.typography} onChange={(e) =>
          appearance.tuneLayout({ typography: e.currentTarget.value === "original" ? "original" : "official" })}>
          <option value="official">无畏契约字体（两款共用）</option>
          <option value="original">原有字体（两款共用）</option>
        </select>
        {layoutSlider("font", "主要字号")}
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
