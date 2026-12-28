//! Read-only public mirror. No credentials or configurable network origins
//! are linked into the desktop app. Release metadata keeps GitHub's asset
//! identity and digest; only transport is selected here.
use super::*;
use std::io::Read;

const ROOT: &str = "https://mcp-d8g7q8ars1c8af365.api.tcloudbasegateway.com/v1/storages/object/public/mymoment-updates";
pub(super) const INDEX: &str = concat!("https://mcp-d8g7q8ars1c8af365.api.tcloudbasegateway.com",
    "/v1/storages/object/public/mymoment-updates/releases.json");

#[cfg(any(windows, test))]
pub(super) fn package_url(version: &str) -> Result<String> {
    ensure!(safe_version(version) == Some(version), "无效的版本号");
    Ok(format!("{ROOT}/v{version}/MyMoment-{version}-win64-portable.zip"))
}

pub(super) fn with_fallback<T>(primary: impl FnOnce() -> Result<T>, fallback: impl FnOnce() -> Result<T>) -> Result<T> {
    primary().or_else(|first| fallback().map_err(|second|
        anyhow::anyhow!("CloudBase：{first}；GitHub Releases：{second}")
    ))
}

/// An old but readable mirror must not permanently hide newer GitHub releases
/// after a failed publishing job. A failed recheck never discards a valid mirror.
pub(super) fn check_sources(primary: impl FnOnce() -> Result<(UpdateInfo, bool)>, github: impl FnOnce() -> Result<UpdateInfo>) -> Result<UpdateInfo> {
    match primary() {
        Ok((mirror, false)) => Ok(mirror),
        Ok((mirror, true)) => match github() {
            Ok(next) if next.install_error.is_none() && is_newer(&next.latest, &mirror.latest) => Ok(next),
            _ => Ok(mirror),
        },
        Err(first) => github().map_err(|second| anyhow::anyhow!("CloudBase：{first}；GitHub Releases：{second}")),
    }
}

pub(super) fn discover(url: &str, preview: bool) -> Result<(UpdateInfo,bool)> {
    let response = check_agent().get(url).timeout(Duration::from_secs(8))
        .set("Accept", "application/json").call().map_err(|e| match e {
            ureq::Error::Status(status, _) => anyhow::anyhow!("HTTP {status}"),
            ureq::Error::Transport(e) => anyhow::anyhow!("{}", transport_reason(&e)),
        })?;
    ensure!(response.status() == 200, "清单响应异常：HTTP {}", response.status());
    let modified = response.header("Last-Modified")
        .and_then(|v| chrono::DateTime::parse_from_rfc2822(v).ok()).map(|v| v.timestamp());
    const MAX_BYTES: u64 = 8 * 1024 * 1024;
    let mut bytes = Vec::new();
    response.into_reader().take(MAX_BYTES + 1).read_to_end(&mut bytes)
        .map_err(|e| anyhow::anyhow!("{}", io_reason(e.kind())))?;
    ensure!(bytes.len() as u64 <= MAX_BYTES, "更新清单过大");
    #[derive(Deserialize)]
    struct Row {
        #[serde(flatten)]
        release: Release,
        published_at: Option<String>,
    }
    let entries: Vec<Row> = serde_json::from_slice(&bytes).context("更新清单格式不符")?;
    let latest_publication = entries.iter().filter(|v| !v.release.draft)
        .filter_map(|v| chrono::DateTime::parse_from_rfc3339(v.published_at.as_deref()?).ok())
        .map(|v| v.timestamp()).max();
    let now = chrono::Utc::now().timestamp();
    let stale = modified.or(latest_publication).is_none_or(|t| t > now + 300 || now-t > 86400);
    let rows: Vec<_> = entries.into_iter().map(|entry| entry.release).collect();
    let mut notes = history::History::default();
    for r in &rows {
        notes.add(&r.tag_name, r.draft, r.prerelease, r.body.as_deref().unwrap_or(""), BUILD_VERSION);
    }
    let mut chosen = select(rows.into_iter().filter(|r| preview || !r.prerelease))
        .context("清单中没有此渠道的可用版本")?;
    ensure!(chosen.install_error.is_none(), "清单缺少有效的包地址、大小或校验值");
    chosen.source = "CloudBase";
    if chosen.available {
        chosen.notes = notes.render(&chosen.latest, chosen.prerelease, &chosen.notes, false, None);
    }
    Ok((chosen,stale))
}
