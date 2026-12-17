//! Online upgrade through the repository's GitHub Releases.
//!
//! Only a Release asset named `MyMoment-<version>-win64-portable.zip` and its
//! `*.sha256` companion are accepted. The downloaded archive is checked before
//! it is extracted, then a small PowerShell helper replaces the current files
//! after this process exits and starts the new executable.

use anyhow::{bail, ensure, Context, Result};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

pub const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/youareanimal/MyMoment-source/releases/latest";
pub const RELEASES_PAGE: &str = "https://github.com/youareanimal/MyMoment-source/releases";

// CI stamps the running executable with the same version as its Release tag.
const BUILD_VERSION: &str = match option_env!("MYMOMENT_BUILD_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub available: bool,
    pub notes: String,
    pub page: String,
    pub asset: String,
    pub size: u64,
    pub published_at: String,
    pub download_url: String,
    pub checksum_url: String,
    pub digest: String,
}

fn clean_tag(tag: &str) -> &str {
    tag.trim().trim_start_matches(|c| c == 'v' || c == 'V')
}

fn version_tuple(version: &str) -> Option<(u64, u64, u64, u64)> {
    let core = clean_tag(version).split(['-', '+']).next()?;
    let mut parts = core.split('.');
    Some((
        parts.next()?.parse().ok()?,
        parts.next().unwrap_or("0").parse().ok()?,
        parts.next().unwrap_or("0").parse().ok()?,
        parts.next().unwrap_or("0").parse().ok()?,
    ))
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    matches!(
        (version_tuple(latest), version_tuple(current)),
        (Some(a), Some(b)) if a > b
    )
}

pub fn parse_release(body: &str, current: &str) -> Result<UpdateInfo> {
    let value: Value = serde_json::from_str(body).context("GitHub Release 返回的 JSON 无法解析")?;
    let tag = value["tag_name"]
        .as_str()
        .context("GitHub Release 缺少 tag_name")?;
    let latest = clean_tag(tag).to_string();
    let assets = value["assets"]
        .as_array()
        .context("GitHub Release 缺少 assets")?;
    let asset_name = format!("MyMoment-{latest}-win64-portable.zip");
    let asset = assets
        .iter()
        .find(|a| a["name"].as_str() == Some(asset_name.as_str()))
        .with_context(|| format!("GitHub Release 缺少 Windows 便携包 {asset_name}"))?;
    let download_url = asset["browser_download_url"]
        .as_str()
        .context("升级包缺少下载地址")?
        .to_string();
    let checksum_name = format!("{asset_name}.sha256");
    let checksum_url = assets
        .iter()
        .find(|a| a["name"].as_str() == Some(checksum_name.as_str()))
        .and_then(|a| a["browser_download_url"].as_str())
        .unwrap_or("")
        .to_string();
    let digest = asset["digest"].as_str().unwrap_or("").to_string();
    let notes: String = value["body"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(4000)
        .collect();
    let page = value["html_url"]
        .as_str()
        .unwrap_or(RELEASES_PAGE)
        .to_string();
    let published_at = value["published_at"].as_str().unwrap_or("").to_string();
    Ok(UpdateInfo {
        current: current.to_string(),
        available: is_newer(&latest, current),
        latest,
        notes,
        page,
        asset: asset_name,
        size: asset["size"].as_u64().unwrap_or(0),
        published_at,
        download_url,
        checksum_url,
        digest,
    })
}

fn api_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .user_agent(concat!("MyMoment/", env!("CARGO_PKG_VERSION")))
        .build()
}

fn download_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout(Duration::from_secs(600))
        .user_agent(concat!("MyMoment/", env!("CARGO_PKG_VERSION")))
        .build()
}

/// Query the latest non-prerelease GitHub Release for this repository.
pub fn check() -> Result<UpdateInfo> {
    let url = std::env::var("MYMOMENT_UPDATE_API").unwrap_or_else(|_| LATEST_RELEASE_API.into());
    let response = api_agent()
        .get(&url)
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28")
        .call()
        .map_err(|error| anyhow::anyhow!("检查更新失败：{error}"))?;
    let body = response
        .into_string()
        .context("读取 GitHub Release 返回失败")?;
    parse_release(&body, BUILD_VERSION)
}

pub fn parse_checksum(text: &str) -> Option<String> {
    text.split_whitespace()
        .next()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|s| s.to_ascii_lowercase())
}

pub fn sha256_file(path: &Path) -> Result<String> {
    let mut file = File::open(path).with_context(|| format!("无法打开 {}", path.display()))?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).context("读取升级包失败")?;
    Ok(hex::encode(hasher.finalize()))
}

fn download_to(url: &str, path: &Path, size: u64) -> Result<()> {
    ensure!(
        url.starts_with("https://github.com/youareanimal/MyMoment-source/releases/download/"),
        "升级包地址不属于本仓库的 GitHub Release"
    );
    let response = download_agent()
        .get(url)
        .call()
        .map_err(|error| anyhow::anyhow!("下载升级包失败：{error}"))?;
    let part = path.with_extension("part");
    let mut file = File::create(&part).context("无法创建升级包临时文件")?;
    let received = std::io::copy(&mut response.into_reader(), &mut file).context("下载升级包失败")?;
    file.flush().context("写入升级包失败")?;
    drop(file);
    if size > 0 && received != size {
        let _ = std::fs::remove_file(&part);
        bail!("升级包下载不完整（{received} / {size} 字节）");
    }
    let _ = std::fs::remove_file(path);
    std::fs::rename(&part, path).context("保存升级包失败")?;
    Ok(())
}

/// Download the release zip and verify its SHA-256 before anything is extracted.
pub fn download_verified(home: &Path, info: &UpdateInfo) -> Result<PathBuf> {
    let dir = home.join("updates");
    std::fs::create_dir_all(&dir).context("无法创建更新目录")?;
    let zip = dir.join(&info.asset);
    download_to(&info.download_url, &zip, info.size)?;
    let expected = if !info.checksum_url.is_empty() {
        let response = api_agent()
            .get(&info.checksum_url)
            .call()
            .map_err(|error| anyhow::anyhow!("下载 SHA-256 校验文件失败：{error}"))?;
        let text = response.into_string().context("读取校验文件失败")?;
        parse_checksum(&text).context("SHA-256 校验文件格式不正确")?
    } else if !info.digest.is_empty() {
        info.digest
            .trim_start_matches("sha256:")
            .to_ascii_lowercase()
    } else {
        bail!("该 GitHub Release 没有提供 SHA-256 校验值，已中止升级");
    };
    let actual = sha256_file(&zip)?;
    ensure!(
        actual.eq_ignore_ascii_case(&expected),
        "升级包 SHA-256 校验失败（期望 {expected}，实际 {actual}）"
    );
    Ok(zip)
}

fn ps_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

fn find_exe(root: &Path) -> Option<PathBuf> {
    walkdir::WalkDir::new(root)
        .max_depth(3)
        .into_iter()
        .filter_map(Result::ok)
        .find(|entry| {
            entry.file_type().is_file()
                && entry
                    .file_name()
                    .to_string_lossy()
                    .eq_ignore_ascii_case("MyMoment.exe")
        })
        .map(|entry| entry.path().to_path_buf())
}

/// Expand the verified zip into a fresh staging directory and return the
/// directory that holds the new `MyMoment.exe`.
pub fn extract_zip(home: &Path, zip: &Path, version: &str) -> Result<PathBuf> {
    let dir = home.join("updates").join(format!("staged-{version}"));
    if dir.exists() {
        std::fs::remove_dir_all(&dir).context("无法清理旧的更新目录")?;
    }
    std::fs::create_dir_all(&dir).context("无法创建更新目录")?;
    let script = format!(
        "$ProgressPreference = 'SilentlyContinue'; Expand-Archive -LiteralPath {} -DestinationPath {} -Force",
        ps_quote(&zip.to_string_lossy()),
        ps_quote(&dir.to_string_lossy())
    );
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .context("无法运行 PowerShell 解压升级包")?;
    ensure!(
        output.status.success(),
        "解压升级包失败：{}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    let exe = find_exe(&dir).context("升级包中找不到 MyMoment.exe")?;
    exe.parent()
        .map(Path::to_path_buf)
        .context("升级包目录不可用")
}

#[cfg(windows)]
fn detached(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    command.creation_flags(0x0000_0008 | 0x0000_0200 | 0x0800_0000);
}

#[cfg(not(windows))]
fn detached(_command: &mut Command) {}

/// Spawn a helper that waits for this process to exit, copies the staged
/// files over the current install directory, then starts the new executable.
pub fn spawn_apply(home: &Path, staged: &Path, install_dir: &Path) -> Result<()> {
    let dir = home.join("updates");
    let script = dir.join("apply-update.ps1");
    let log = dir.join("apply-update.log");
    let pid = std::process::id();
    let text = format!(
        "$ErrorActionPreference = 'Stop'\r\n\
         $ProgressPreference = 'SilentlyContinue'\r\n\
         $log = {log}\r\n\
         try {{\r\n\
           $waitPid = {pid}\r\n\
           $deadline = (Get-Date).AddSeconds(90)\r\n\
           while ((Get-Process -Id $waitPid -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) {{ Start-Sleep -Milliseconds 250 }}\r\n\
           Start-Sleep -Milliseconds 500\r\n\
           Get-ChildItem -LiteralPath {staged} -Force | Copy-Item -Destination {install} -Recurse -Force\r\n\
           Start-Process -FilePath (Join-Path {install} 'MyMoment.exe') -WorkingDirectory {install} | Out-Null\r\n\
           'ok' | Set-Content -LiteralPath $log -Encoding ascii\r\n\
         }} catch {{\r\n\
           $_ | Out-File -LiteralPath $log -Append -Encoding utf8\r\n\
           exit 1\r\n\
         }}\r\n",
        log = ps_quote(&log.to_string_lossy()),
        pid = pid,
        staged = ps_quote(&staged.to_string_lossy()),
        install = ps_quote(&install_dir.to_string_lossy()),
    );
    std::fs::write(&script, text).context("无法写入升级脚本")?;
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script.to_string_lossy(),
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    detached(&mut command);
    command.spawn().context("无法启动升级安装进程")?;
    Ok(())
}

/// Download, verify, extract and queue installation of the latest release.
pub fn install(home: &Path, info: &UpdateInfo) -> Result<String> {
    ensure!(info.available, "已经是最新版本");
    let zip = download_verified(home, info)?;
    let staged = extract_zip(home, &zip, &info.latest)?;
    let install_dir = std::env::current_exe()?
        .parent()
        .context("当前程序目录不可用")?
        .to_path_buf();
    spawn_apply(home, &staged, &install_dir)?;
    Ok(format!("已下载并校验 v{}，正在重启完成安装", info.latest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_compare() {
        assert!(is_newer("v0.3.0", "0.2.7"));
        assert!(is_newer("0.2.10", "0.2.7"));
        assert!(is_newer("0.2.7.1", "0.2.7"));
        assert!(is_newer("0.2.7.12", "0.2.7.2"));
        assert!(!is_newer("0.2.7.0", "0.2.7"));
        assert!(!is_newer("v0.2.7", "0.2.7"));
        assert!(!is_newer("v0.2.6", "0.2.7"));
        assert!(version_tuple("v1.2.3-beta.1") == Some((1, 2, 3, 0)));
        assert!(version_tuple("nope").is_none());
    }

    #[test]
    fn release_build_does_not_offer_its_own_tag() {
        assert!(version_tuple(BUILD_VERSION).is_some());
        assert!(!is_newer(&format!("v{BUILD_VERSION}"), BUILD_VERSION));
        assert!(!is_newer("v0.2.7.2", "0.2.7.2"));
        assert!(is_newer("v0.2.7.3", "0.2.7.2"));
        assert!(!is_newer("v0.2.7.2", "0.2.7.3"));
        assert!(is_newer("v0.2.7.3", "0.2.7"));
    }
    #[test]
    fn release_payload() {
        let body = serde_json::json!({
            "tag_name": "v0.2.8",
            "html_url": "https://github.com/youareanimal/MyMoment-source/releases/tag/v0.2.8",
            "body": "更新说明",
            "published_at": "2026-12-18T00:00:00Z",
            "assets": [
                {"name": "MyMoment-0.2.8-win64-portable.zip",
                 "browser_download_url": "https://github.com/youareanimal/MyMoment-source/releases/download/v0.2.8/MyMoment-0.2.8-win64-portable.zip",
                 "size": 123, "digest": "sha256:abcd"},
                {"name": "MyMoment-0.2.8-win64-portable.zip.sha256",
                 "browser_download_url": "https://github.com/youareanimal/MyMoment-source/releases/download/v0.2.8/MyMoment-0.2.8-win64-portable.zip.sha256",
                 "size": 80}
            ]
        })
        .to_string();
        let info = parse_release(&body, "0.2.7").unwrap();
        assert!(info.available);
        assert_eq!(info.latest, "0.2.8");
        assert_eq!(info.asset, "MyMoment-0.2.8-win64-portable.zip");
        assert_eq!(info.size, 123);
        assert_eq!(info.notes, "更新说明");
        assert!(!info.checksum_url.is_empty());
    }

    #[test]
    fn checksum_line() {
        let hash = "a".repeat(64);
        assert_eq!(
            parse_checksum(&format!("{hash}  MyMoment-0.2.8-win64-portable.zip\r\n")),
            Some(hash)
        );
        assert_eq!(parse_checksum("not-a-hash"), None);
    }
}
