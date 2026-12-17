import { useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "./components";
import { call } from "./model";

type UpdateInfo = {
  current: string;
  latest: string;
  available: boolean;
  notes: string;
  page: string;
  asset: string;
  size: number;
  publishedAt: string;
  downloadUrl: string;
  checksumUrl: string;
  digest: string;
};

function errorText(error: unknown) {
  return typeof error === "string"
    ? error
    : error instanceof Error
      ? error.message
      : String(error);
}

export function UpdatePanel() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  async function check() {
    setBusy("check");
    setMessage("");
    try {
      const result = await call<UpdateInfo>("updateCheck");
      setInfo(result);
      if (!result.available)
        setMessage("已是最新版本（v" + result.latest + "）");
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy("");
    }
  }

  async function install() {
    setBusy("install");
    setMessage("");
    try {
      const result = await call<{ message: string }>("updateInstall");
      setMessage(result.message || "更新包已准备好，正在重启完成安装");
      window.setTimeout(() => {
        void invoke("quit_for_update").catch(() => {});
      }, 800);
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy("");
    }
  }

  return (
    <section aria-labelledby="online-update">
      <h2 id="online-update">在线升级</h2>
      <p>
        从 GitHub Release 检查新版本。下载后先做 SHA-256
        校验，再解压并在退出后自动安装。
      </p>
      <div className="settingRow">
        <span className="flex-1 truncate">
          {info
            ? "当前 v" + info.current + " · 最新 v" + info.latest
            : "更新渠道：GitHub Releases"}
        </span>
        <Button variant="solid" disabled={!!busy} onClick={check}>
          <RefreshCw />
          {busy === "check" ? "正在检查…" : "检查更新"}
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
      {info?.available && (
        <>
          <p>
            发现新版本 v{info.latest}（当前 v{info.current}）
            {info.size
              ? " · " + (info.size / 1024 / 1024).toFixed(1) + " MB"
              : ""}
          </p>
          {info.notes && (
            <details>
              <summary>更新说明</summary>
              <p style={{ whiteSpace: "pre-wrap" }}>{info.notes}</p>
            </details>
          )}
          <div className="settingRow">
            <span className="flex-1" />
            <Button variant="solid" disabled={!!busy} onClick={install}>
              <Download />
              {busy === "install" ? "正在下载并安装…" : "下载并安装"}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
