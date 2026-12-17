import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "./components";
import {
  appearanceKey, appearanceRanges, defaultAppearance, defaultPair, games, isRasterData,
  maxAppearanceBytes, parseAppearance, serializeAppearance, wallpaperSource,
  type AppearanceGame, type AppearancePair, type AppearanceProfile,
} from "./appearance-model";

const cssKeys = [
  "--mm-accent", "--mm-accent-rgb", "--mm-bg", "--mm-base-rgb", "--mm-text",
  "--mm-side", "--mm-top", "--mm-space", "--mm-surface-fill", "--mm-photo-light",
  "--mm-font", "--mm-spacing",
] as const;
const labels = { lol: "英雄联盟", val: "无畏契约" };
function rgb(hex: string) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(" ");
}
function applyLook(game: AppearanceGame, c: AppearanceProfile) {
  const h = document.documentElement;
  const vars = [
    c.accent, rgb(c.accent), c.base, rgb(c.base), c.ink,
    String(c.sidebarScrim / 100), String(c.headerScrim / 100), String(c.workspaceScrim / 100),
    c.panelOpacity + "%", String(c.brightness / 100), String(c.font / 100), String(c.spacing / 100),
  ];
  h.dataset.appearanceGame = game;
  h.dataset.appearanceTypography = c.typography;
  h.classList.toggle("mm-has-wallpaper", c.paper !== "off");
  cssKeys.forEach((key, i) => h.style.setProperty(key, vars[i]));
}
function readSaved() {
  try {
    const raw = localStorage.getItem(appearanceKey);
    if (raw === "classic") {
      const profiles = defaultPair();
      for (const g of games)
        profiles[g] = { ...profiles[g], paper: "off", typography: "original" };
      return profiles;
    }
    if (raw) return parseAppearance(raw).profiles;
  } catch { /* A damaged old preferences file cannot stop the app from opening. */ }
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
  const saved = useRef<AppearancePair | null | undefined>(undefined);
  if (saved.current === undefined) saved.current = readSaved();
  const [pair, setPair] = useState<AppearancePair>(() => saved.current ?? defaultPair());
  const [message, setMessage] = useState("");
  const model = useRef(pair);
  const operation = useRef(0);
  const pendingEdit = useRef<ReturnType<typeof setTimeout> | null>(null);
  function replace(profiles: AppearancePair) {
    model.current = profiles;
    setPair(profiles);
  }
  function storeProfiles(profiles: AppearancePair, success = "") {
    try {
      localStorage.setItem(appearanceKey, serializeAppearance(profiles));
      if (success) setMessage(success);
    } catch {
      setMessage("外观已预览，但没能写入本机设置。请导出 JSON 备份。");
    }
  }
  function flush() {
    if (pendingEdit.current === null) return;
    clearTimeout(pendingEdit.current);
    pendingEdit.current = null;
    storeProfiles(model.current);
  }
  function tune(target: AppearanceGame, patch: Partial<AppearanceProfile>) {
    operation.current++;
    const next = { ...model.current, [target]: { ...model.current[target], ...patch } };
    replace(next);
    if (pendingEdit.current !== null) clearTimeout(pendingEdit.current);
    pendingEdit.current = setTimeout(flush, 120);
  }
  async function openPortable(explicit = false) {
    const seq = ++operation.current;
    try {
      const data = await invoke<string | null>("appearance_config");
      if (!data) {
        if (explicit && seq === operation.current) setMessage("程序旁没有 MyMoment-appearance.json，可直接导入浏览器 JSON。");
        return;
      }
      const { profiles, replacedLegacyWallpaper } = parseAppearance(data);
      await Promise.all(games.filter((g) => profiles[g].paper === "personal").map((g) => validatePicture(profiles[g].custom)));
      if (seq !== operation.current) return;
      flush();
      replace(profiles);
      if (explicit) storeProfiles(profiles, replacedLegacyWallpaper
        ? "已应用同目录配置；旧地图预设已换为内置底图。"
        : "已应用同目录保存的外观配置。");
      else setMessage(replacedLegacyWallpaper ? "已读取同目录配置；旧地图预设已换为内置底图。" : "已读取随程序保存的外观配置。");
    } catch {
      if (seq === operation.current && explicit) setMessage("未能读取随程序的外观配置，当前外观没有改动。");
    }
  }
  useEffect(() => {
    if (!saved.current) void openPortable();
    const savePending = () => flush();
    addEventListener("pagehide", savePending);
    return () => {
      removeEventListener("pagehide", savePending);
      flush();
      operation.current++;
    };
  }, []);

  const profile = pair[game];
  useLayoutEffect(() => { applyLook(game, profile); }, [game, profile]);
  async function importFile(file: File) {
    const seq = ++operation.current;
    try {
      if (file.size > maxAppearanceBytes) throw new Error("配置文件超过 2 MB。");
      const { profiles, replacedLegacyWallpaper } = parseAppearance(await file.text());
      await Promise.all(games.filter((g) => profiles[g].paper === "personal").map((g) => validatePicture(profiles[g].custom)));
      if (seq !== operation.current) return;
      flush();
      replace(profiles);
      storeProfiles(profiles, replacedLegacyWallpaper
        ? "已导入两款游戏的外观；旧官方地图预设不随公开包分发，已改用内置底图。"
        : "已导入并保存两款游戏的外观配置。");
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
    const next = { ...model.current, [target]: defaultAppearance(target) };
    replace(next);
    storeProfiles(next, "已恢复 " + labels[target] + " 的默认外观。");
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
  return { profile, image: wallpaperSource(game, profile), message, tune, openPortable, importFile, chooseImage, reset, exportProfiles };
}

type Control = keyof typeof appearanceRanges;
const regionSliders = [
  ["sidebarScrim", "左侧栏遮罩"], ["headerScrim", "顶部栏遮罩"], ["workspaceScrim", "工作区遮罩"],
] as const;
const colorFields = [["accent", "强调色"], ["base", "面板底色"], ["ink", "主文字"]] as const;

export function AppearancePanel({ game, appearance, chooseGame, goToLibrary }: {
  game: AppearanceGame;
  appearance: ReturnType<typeof useAppearance>;
  chooseGame: (game: AppearanceGame) => void;
  goToLibrary: () => void;
}) {
  const importInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const profile = appearance.profile;
  const slider = (key: Control, name: string, clear = false) => (
    <div className="mm-appearance-row" key={key}>
      <label htmlFor={"appearance-" + key}>
        {name} <output htmlFor={"appearance-" + key}>{profile[key]}%</output>
      </label>
      <div className="mm-appearance-range">
        <input type="range" id={"appearance-" + key} min={appearanceRanges[key][0]}
          max={appearanceRanges[key][1]} value={profile[key]}
          aria-valuetext={profile[key] === 0 ? "全透明，0%" : profile[key] + "%"}
          onChange={(e) => appearance.tune(game, { [key]: e.currentTarget.valueAsNumber })} />
        {clear && <Button aria-label={name + "：全透明"} aria-pressed={profile[key] === 0}
          onClick={() => appearance.tune(game, { [key]: 0 })}>全透明</Button>}
      </div>
    </div>
  );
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
    <p>两款游戏独立配置，修改即时生效并保存在这台电脑。底图和配置不会上传。</p>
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
        <legend>遮罩与面板底色</legend>
        {regionSliders.map(([key, name]) => slider(key, name, true))}
        {slider("panelOpacity", "面板底色不透明度", true)}
        <small>启用底图时可看到区域遮罩。全透明只改变底色，不影响文字、边框、英雄图和录像。</small>
      </fieldset>
      <fieldset>
        <legend>字体与间距</legend>
        <label htmlFor="appearance-font-style">字体预设</label>
        <select id="appearance-font-style" value={profile.typography} onChange={(e) =>
          appearance.tune(game, { typography: e.currentTarget.value === "original" ? "original" : "official" })}>
          <option value="official">官网风格（本机字体）</option>
          <option value="original">原有字体</option>
        </select>
        {slider("font", "主要字号")}
        {slider("spacing", "卡片间距")}
      </fieldset>
    </div>
    <div className="mm-appearance-actions">
      <Button variant="solid" onClick={() => importInput.current?.click()}>导入浏览器 JSON</Button>
      <input ref={importInput} type="file" accept=".json,application/json" hidden onChange={(e) => {
        const file = fileFrom(e); if (file) void appearance.importFile(file);
      }} />
      <Button onClick={appearance.exportProfiles}>导出 JSON</Button>
      <Button onClick={() => void appearance.openPortable(true)}>使用同目录配置</Button>
      <Button onClick={() => appearance.reset(game)}>恢复当前游戏默认</Button>
    </div>
    {appearance.message && <p className="mm-appearance-status" role="status">{appearance.message}</p>}
  </section>;
}
