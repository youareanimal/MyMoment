import { useState, useSyncExternalStore } from "react";
import { ArtworkInspection, useArtReload } from "./artwork-inspection";
import { artworkUrl } from "./online-art";
import { useArtworkEpoch,localOnlyArtwork } from "./game-art";
import type { Game } from "./model";
import { games } from "./model";

const MAX = 128 * 1024;
const key = (game: Game) => "mymoment.local-top-tab-icon." + game;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
function read(game: Game) {
  try {
    const stored = localStorage.getItem(key(game));
    return stored && stored.length <= Math.ceil(MAX / 3) * 4 + 22 &&
      /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(stored) ? stored : null;
  } catch { return null; }
}
function write(game: Game, data?: string) {
  if (data) localStorage.setItem(key(game), data);
  else localStorage.removeItem(key(game));
  for (const listener of listeners) listener();
}
async function readPng(file: File) {
  if (file.size < 33 || file.size > MAX) throw new Error("请选择 128 KB 以内的 PNG。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > MAX || ![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n))
    throw new Error("文件不是有效的 PNG。");
  const header = new DataView(bytes.buffer);
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  if (header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
      width < 1 || height < 1 || width > 512 || height > 512)
    throw new Error("PNG 尺寸须在 1–512 像素之间。");
  const src = "data:image/png;base64," + btoa(Array.from(bytes, (n) => String.fromCharCode(n)).join(""));
  const test = new Image();
  test.src = src;
  await test.decode();
  return src;
}

export function TopTabIcon({ game }: { game: Game }) {
  const custom=useSyncExternalStore(subscribe,()=>read(game),()=>null);
  const [badCustom,setBadCustom]=useState<string>();
  const epoch=useArtworkEpoch(),loader=useArtReload();
  const official="__TAURI_INTERNALS__" in window?artworkUrl("game-icon-"+game,epoch,localOnlyArtwork()):
    "__mymomentPreview" in window?"/brand/"+game+"-official.png":undefined;
  const source=custom&&badCustom!==custom?custom:official;
  const icon=source&&loader.result?.input===source?loader.result.url:source;
  return <span className="mmGameIconSlot">
    {icon&&<img key={icon} src={icon} alt="" aria-hidden="true" draggable={false}
      onError={e=>{e.currentTarget.style.visibility="hidden";if(icon===custom)setBadCustom(icon);}}/>}
    {source&&<ArtworkInspection label={games[game]+"图标"} source={source} shown={icon} loader={loader} fallback={custom&&custom===badCustom?{label:"官方图标",missed:custom}:undefined} external/>}
  </span>;
}

function TabIconSetting({ game }: { game: Game }) {
  const src = useSyncExternalStore(subscribe, () => read(game), () => null);
  const [status, setStatus] = useState("");
  return <div className="settingRow">
    <label className="flex-1">{games[game]} <input type="file" accept="image/png,.png"
      onChange={async (event) => {
        const input = event.currentTarget;
        const f = input.files?.[0];
        input.value = "";
        if (!f) return;
        try {
          write(game, await readPng(f));
          setStatus("已应用");
        } catch (e) { setStatus(e instanceof Error ? e.message : "无法保存图标"); }
      }} /></label>
    {src && <button type="button" onClick={() => {
      try { write(game); setStatus("已恢复默认"); } catch { setStatus("无法恢复默认"); }
    }}>恢复默认</button>}
    <small role="status">{status}</small>
  </div>;
}
export function TabIconSettings() {
  return <section>
    <h2>顶部游戏标签图标</h2>
    <p>可导入你有权使用的 PNG。只显示在本机顶栏，不会随外观配置导出。</p>
    <TabIconSetting game="lol" />
    <TabIconSetting game="val" />
  </section>;
}
