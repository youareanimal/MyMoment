import { useCallback, useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "./components";
import { call } from "./model";

type UpdateInfo = {
  current: string;
  latest: string;
  available: boolean;
  prerelease: boolean;
  installError: string | null;
  notes: string;
  size: number;
};

type LastResult = { success: boolean; message: string };
type UpdateStatus = { current: string; lastResult: LastResult | null };

const autoCheckPref = "mymoment.portable-auto-check";
const releases = "https://github.com/youareanimal/MyMoment/releases";
const isDesktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function readAutoCheck() {
  try { return localStorage.getItem(autoCheckPref) !== "0"; }
  catch { return true; }
}

function errorText(error: unknown) {
  return typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
}

// The controller belongs to the app, not the settings tab. Checking is the
// only automatic operation. The native installer requires a selected release.
export function useUpdates(notify: (message: string) => void) {
  const native = isDesktop();
  const [autoCheck, setAutoCheck] = useState(readAutoCheck);
  const [info, setInfo] = useState<UpdateInfo>();
  const [status, setStatus] = useState<UpdateStatus>();
  const [busy, setBusy] = useState<"" | "check" | "install" | "restart">("");
  const [message, setMessage] = useState("");
  const pending = useRef(false);
  const notified = useRef("");

  const check = useCallback(async (automatic = false) => {
    if (!native || pending.current) return;
    pending.current = true;
    setBusy("check");
    setMessage("");
    try {
      const result = await call<UpdateInfo>("updateCheck");
      setInfo(result);
      if (!result.available) setMessage("已是最新版本。");
      else if (automatic && notified.current !== result.latest) {
        notified.current = result.latest;
        notify("发现 MyMoment " + (result.prerelease ? "预览版 " : "新版本 ") + "v" + result.latest + "，可在「更新与关于」查看。");
      }
    } catch (error) {
      setInfo(undefined);
      setMessage("检查更新失败：" + errorText(error));
    } finally {
      pending.current = false;
      setBusy("");
    }
  }, [native, notify]);

  useEffect(() => {
    if (!native) return;
    // Give a concurrently finishing helper time to record its outcome.
    const timer = window.setTimeout(() => {
      void call<UpdateStatus>("updateStatus").then(setStatus).catch(() => {});
    }, 1_250);
    return () => window.clearTimeout(timer);
  }, [native]);

  useEffect(() => {
    if (!native || !autoCheck) return;
    const first = window.setTimeout(() => void check(true), 3_000);
    const next = window.setInterval(() => void check(true), 12 * 60 * 60 * 1_000);
    return () => { window.clearTimeout(first); window.clearInterval(next); };
  }, [native, autoCheck, check]);

  function toggleAutoCheck(value: boolean) {
    setAutoCheck(value);
    try { localStorage.setItem(autoCheckPref, value ? "1" : "0"); } catch {}
  }

  async function install() {
    if (pending.current || !info?.available || info.installError) return;
    pending.current = true;
    setBusy("install");
    setMessage("");
    try {
      const result = await call<{ message: string }>("updateInstall", [], info.latest);
      setBusy("restart");
      setMessage(result.message);
      // The backend closes the app only after the helper acknowledges it is ready.
    } catch (error) {
      pending.current = false;
      setBusy("");
      setMessage("未安装更新：" + errorText(error));
    }
  }
  return { native, autoCheck, toggleAutoCheck, info, status, busy, message, check, install };
}

export function UpdatePanel({ updates }: { updates: ReturnType<typeof useUpdates> }) {
  const { native, autoCheck, toggleAutoCheck, info, status, busy, message, check, install } = updates;
  const version = info?.current ?? status?.current;
  const lastResult = status?.lastResult;
  return (
    <section aria-labelledby="online-update">
      <h2 id="online-update">软件更新</h2>
      <p>
        更新只来自 <a href={releases} target="_blank" rel="noreferrer">GitHub Releases</a>。
        {native ? "更新时会校验安装包，只替换程序文件，不删除录像或配置。" : "在线安装仅支持 Windows x64 便携版。"}
      </p>
      {native && <>
        <label className="settingRow">
          <span className="flex-1">自动检查更新<small>启动时检查；不会自动下载或重启。</small></span>
          <input type="checkbox" checked={autoCheck}
            onChange={(event) => toggleAutoCheck(event.currentTarget.checked)} />
        </label>
        <div className="settingRow">
          <span className="flex-1 truncate">
            {version ? "当前 v" + version : "Windows x64 便携版"}
            {info ? " · 最新 v" + info.latest + (info.prerelease ? "（预览版）" : "") : ""}
          </span>
          <Button variant="solid" disabled={!!busy} onClick={() => void check()}>
            <RefreshCw />
            {busy === "check" ? "正在检查…" : "检查更新"}
          </Button>
        </div>
        {lastResult && !busy && !message && <p role="status">上次更新：{lastResult.message}</p>}
        {message && <p role="status">{message}</p>}
        {info?.available && (
          <>
            <p>
              发现{info.prerelease ? "预览版" : "新版本"} v{info.latest}
              {info.size ? " · " + (info.size / 1024 / 1024).toFixed(1) + " MiB" : ""}
            </p>
            {info.notes && (
              <details>
                <summary>更新说明</summary>
                <p style={{ whiteSpace: "pre-wrap" }}>{info.notes}</p>
              </details>
            )}
            {info.installError ? <p role="status">{info.installError}</p> : (
              <div className="settingRow">
                <span className="flex-1" />
                <Button variant="solid" disabled={!!busy} onClick={() => void install()}>
                  <Download />
                  {busy === "install" ? "正在下载和校验…" : busy === "restart" ? "正在重启…" : "下载并重启更新"}
                </Button>
              </div>
            )}
          </>
        )}
      </>}
    </section>
  );
}
