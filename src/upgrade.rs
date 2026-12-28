//! Release discovery and authenticated downloads for the Windows portable build.
use anyhow::{bail, ensure, Context, Result};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{cmp::Ordering, time::Duration};
#[cfg(any(windows, test))]
use {
    sha2::{Digest, Sha256},
    std::{
        io::{Read, Write},
        path::Path,
    },
    url::Url,
};

#[cfg(any(windows, test))]
mod system_proxy;
mod cloudbase;
mod history;
mod rate_limit;

const LATEST: &str = "https://api.github.com/repos/youareanimal/MyMoment/releases/latest";
const RELEASES: &str = "https://api.github.com/repos/youareanimal/MyMoment/releases?per_page=100";
pub const RELEASES_PAGE: &str = "https://github.com/youareanimal/MyMoment/releases";
pub const BUILD_VERSION: &str = match option_env!("MYMOMENT_BUILD_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};
pub(crate) const ZIP_LIMIT: u64 = 100 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Progress {
    pub phase: &'static str,
    pub received: u64,
    pub total: u64,
}
impl Progress {
    pub fn new(phase: &'static str, received: u64, total: u64) -> Self {
        Self { phase, received, total }
    }
}
impl Default for Progress {
    fn default() -> Self {
        Self::new("idle", 0, 0)
    }
}

pub(crate) fn safe_version(tag: &str) -> Option<&str> {
    let v = tag
        .strip_prefix('v')
        .or_else(|| tag.strip_prefix('V'))
        .unwrap_or(tag);
    if v.is_empty()
        || v.len() > 80
        || !v
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
    {
        return None;
    }
    parse_version(v)?;
    Some(v)
}

// Published portable tags use MAJOR.MINOR.PATCH.RUN. Preserve the historical
// numeric run component while applying SemVer 2.0 precedence to the other parts.
fn parse_version(v: &str) -> Option<(Version, u64)> {
    if let Ok(version) = Version::parse(v) {
        return Some((version, 0));
    }
    let end = v.find(['-', '+']).unwrap_or(v.len());
    let core = &v[..end];
    let (prefix, run) = core.rsplit_once('.')?;
    if prefix.bytes().filter(|&b| b == b'.').count() != 2
        || run.is_empty()
        || !run.bytes().all(|b| b.is_ascii_digit())
        || (run.len() > 1 && run.starts_with('0'))
    {
        return None;
    }
    Some((
        Version::parse(&format!("{prefix}{}", &v[end..])).ok()?,
        run.parse().ok()?,
    ))
}

fn compare(left: &str, right: &str) -> Option<Ordering> {
    let (a, ar) = parse_version(safe_version(left)?)?;
    let (b, br) = parse_version(safe_version(right)?)?;
    Some(
        (a.major, a.minor, a.patch, ar)
            .cmp(&(b.major, b.minor, b.patch, br))
            .then_with(|| a.cmp_precedence(&b)),
    )
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    compare(latest, current) == Some(Ordering::Greater)
}

#[derive(Debug, Deserialize)]
struct Asset {
    name: String,
    #[serde(default)]
    state: String,
    browser_download_url: String,
    size: u64,
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    body: Option<String>,
    assets: Vec<Asset>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current: &'static str,
    pub latest: String,
    pub available: bool,
    pub prerelease: bool,
    pub source: &'static str,
    pub install_error: Option<String>,
    pub notes: String,
    pub size: u64,
    #[serde(skip)]
    download_url: String,
    #[serde(skip)]
    digest: Option<String>,
}

pub(crate) fn parse_digest(digest: &str) -> Option<String> {
    let hex = digest.strip_prefix("sha256:")?;
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| hex.to_ascii_lowercase())
}

fn candidate(r: Release) -> Option<UpdateInfo> {
    let latest = safe_version(&r.tag_name)?.to_owned();
    if r.draft {
        return None;
    }
    let asset_name = format!("MyMoment-{latest}-win64-portable.zip");
    let mut assets = r
        .assets
        .into_iter()
        .filter(|a| a.name == asset_name && a.state == "uploaded");
    let a = assets.next()?;
    if assets.next().is_some() {
        return None;
    }
    let download_url = format!("{RELEASES_PAGE}/download/{}/{asset_name}", r.tag_name);
    let valid_url = a.browser_download_url == download_url
        || a.browser_download_url == download_url.replace('+', "%2B");
    let digest = a.digest.as_deref().and_then(parse_digest);
    let install_error = if !valid_url || !(1..=ZIP_LIMIT).contains(&a.size) {
        Some("发布包地址或大小不符合要求，已禁止安装。".to_owned())
    } else if digest.is_none() {
        Some("GitHub 发布接口未提供可信的 SHA-256，已禁止安装。".to_owned())
    } else {
        None
    };
    Some(UpdateInfo {
        current: BUILD_VERSION,
        available: is_newer(&latest, BUILD_VERSION),
        latest,
        prerelease: r.prerelease,
        source: "GitHub Releases",
        install_error,
        notes: history::body(r.body.as_deref().unwrap_or_default()),
        size: a.size,
        download_url: a.browser_download_url,
        digest,
    })
}

fn select(releases: impl IntoIterator<Item = Release>) -> Result<UpdateInfo> {
    ensure!(
        safe_version(BUILD_VERSION).is_some(),
        "当前程序版本号无法识别"
    );
    releases
        .into_iter()
        .filter_map(candidate)
        .max_by(|a, b| compare(&a.latest, &b.latest).expect("validated versions"))
        .context("GitHub Releases 中没有可识别的 Windows x64 便携包")
}

fn agent_builder(timeout: Duration) -> ureq::AgentBuilder {
    ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(45))
        .timeout(timeout)
        .user_agent(concat!("MyMoment/", env!("CARGO_PKG_VERSION")))
}

#[cfg(any(windows, test))]
fn agent_for_route(timeout: Duration, route: system_proxy::Route) -> Result<ureq::Agent> {
    let builder = agent_builder(timeout);
    Ok(match route {
        system_proxy::Route::Environment => builder.try_proxy_from_env(true),
        system_proxy::Route::Direct => builder.try_proxy_from_env(false),
        system_proxy::Route::Proxy(address) => builder.proxy(
            ureq::Proxy::new(address).map_err(|_| anyhow::anyhow!("Windows 系统代理地址无效"))?,
        ),
    }.build())
}

pub(crate) fn agent(timeout: Duration, _url: &str) -> Result<ureq::Agent> {
    #[cfg(windows)]
    { agent_for_route(timeout, system_proxy::current_route(_url)?) }
    #[cfg(not(windows))]
    { Ok(agent_builder(timeout).try_proxy_from_env(true).build()) }
}

// Release metadata is deliberately independent of the ZIP/component download
// agent above. Do not read Windows proxy settings or environment proxies, and
// never switch routes after a failed/limited check.
fn check_agent() -> ureq::Agent {
    agent_builder(Duration::from_secs(25))
        .try_proxy_from_env(false)
        .build()
}

#[derive(Debug)]
struct DirectQueryError(String);
impl std::fmt::Display for DirectQueryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.0) }
}
impl std::error::Error for DirectQueryError {}

fn direct_query_error(reason: impl std::fmt::Display) -> DirectQueryError {
    DirectQueryError(format!(
        "直连 GitHub Releases 失败：{reason}。请检查直连网络，或在手动下载完整便携包中查看 GitHub Releases。"
    ))
}
fn io_reason(kind: std::io::ErrorKind) -> &'static str {
    use std::io::ErrorKind::*;
    match kind {
        TimedOut | WouldBlock => "网络连接或读取超时",
        ConnectionRefused => "网络连接被拒绝",
        ConnectionReset | ConnectionAborted | UnexpectedEof | BrokenPipe => "网络连接中断",
        _ => "网络读写失败",
    }
}
fn transport_reason(error: &ureq::Transport) -> &'static str {
    use ureq::ErrorKind;
    if error.kind() == ErrorKind::Dns { return "DNS 域名解析失败"; }
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        if let Some(io) = cause.downcast_ref::<std::io::Error>() {
            return io_reason(io.kind());
        }
        source = cause.source();
    }
    match error.kind() {
        ErrorKind::ConnectionFailed => "无法建立网络连接（连接或 TLS 握手失败）",
        ErrorKind::Io => "网络读写失败或超时",
        ErrorKind::BadStatus | ErrorKind::BadHeader => "服务端 HTTP 响应格式异常",
        _ => "网络连接或协议错误",
    }
}

fn api<T: serde::de::DeserializeOwned>(client: &ureq::Agent, url: &str) -> Result<Option<T>> {
    api_with_timeout(client, url, None)
}

fn api_with_timeout<T: serde::de::DeserializeOwned>(client: &ureq::Agent, url: &str, timeout: Option<Duration>) -> Result<Option<T>> {
    use std::io::Read;
    let request = client
        .get(url)
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28");
    let request = match timeout { Some(t) => request.timeout(t), None => request };
    let response = match request.call() {
        Ok(r) if r.status() == 200 => r,
        Err(ureq::Error::Status(404, _)) => return Ok(None),
        Err(ureq::Error::Status(code @ (403 | 429), response)) => {
            return Err(rate_limit::explain(code, &response).into());
        },
        Err(ureq::Error::Transport(error)) => return Err(direct_query_error(transport_reason(&error)).into()),
        Err(ureq::Error::Status(code, _)) => return Err(direct_query_error(format!("HTTP {code}")).into()),
        Ok(r) => return Err(direct_query_error(format!("异常 HTTP {}", r.status())).into()),
    };
    const LIMIT: u64 = 8 * 1024 * 1024;
    let mut body = Vec::new();
    response
        .into_reader()
        .take(LIMIT + 1)
        .read_to_end(&mut body)
        .map_err(|error| direct_query_error(io_reason(error.kind())))?;
    ensure!(body.len() as u64 <= LIMIT, "GitHub Releases 返回内容过大");
    Ok(Some(
        serde_json::from_slice(&body).context("无法解析 GitHub Releases 返回内容")?,
    ))
}

// Production endpoints are fixed. Tests can exercise the exact parser using loopback.
fn discover(latest_url: &str, release_list_url: &str, include_preview: bool) -> Result<UpdateInfo> {
    let client = check_agent();
    let mut notes = history::History::default();
    let mut next_page = 1;
    let mut more = true;
    let mut target = if include_preview {
        let releases: Vec<Release> = api(&client, release_list_url)?.context("找不到 GitHub Releases 发行列表")?;
        for r in &releases {
            notes.add(&r.tag_name, r.draft, r.prerelease, r.body.as_deref().unwrap_or(""), BUILD_VERSION);
        }
        more = releases.len() >= history::PER_PAGE;
        next_page = 2;
        select(releases)?
    } else {
        let latest: Release = api(&client, latest_url)?.context("仓库尚无正式版；可启用「包括预览版」后再检查")?;
        ensure!(!latest.draft && !latest.prerelease, "正式渠道未返回正式版");
        select([latest])?
    };
    if !target.available { return Ok(target); }

    // This separate, best-effort phase cannot change the target, its digest,
    // or installability. Reuse preview's first page; bound optional network I/O.
    let started = std::time::Instant::now();
    let mut blocked = None;
    while more && next_page <= history::MAX_PAGES {
        let Some(left) = Duration::from_secs(12).checked_sub(started.elapsed()) else { break };
        if left.is_zero() { break; }
        let url = if next_page == 1 { release_list_url.to_owned() } else {
            let sep = if release_list_url.contains('?') { '&' } else { '?' };
            format!("{release_list_url}{sep}page={next_page}")
        };
        let page = match api_with_timeout::<Vec<Release>>(&client, &url, Some(left)) {
            Ok(Some(page)) => page,
            Ok(None) => break,
            Err(error) => {
                blocked = error.downcast_ref::<rate_limit::Rejection>().map(ToString::to_string)
                    .or_else(|| error.downcast_ref::<DirectQueryError>().map(ToString::to_string));
                break;
            }
        };
        more = page.len() >= history::PER_PAGE;
        for r in page {
            if !is_newer(&r.tag_name, &target.latest) {
                notes.add(&r.tag_name, r.draft, r.prerelease, r.body.as_deref().unwrap_or(""), BUILD_VERSION);
            }
        }
        next_page += 1;
    }
    target.notes = notes.render(&target.latest, target.prerelease, &target.notes, more, blocked.as_deref());
    Ok(target)
}
pub fn check(include_preview: bool) -> Result<UpdateInfo> {
    let mut update = cloudbase::check_sources(
        || cloudbase::discover(cloudbase::INDEX, include_preview),
        || discover(LATEST, RELEASES, include_preview),
    )?;
    if update.available && update.install_error.is_none() {
        update.install_error = crate::portable_update::support_error();
    }
    Ok(update)
}

#[cfg(any(windows, test))]
fn release_redirect(url: &str) -> Option<Url> {
    let url = Url::parse(url).ok()?;
    (url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && matches!(
            url.host_str(),
            Some(
                "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
            )
        ))
    .then_some(url)
}

#[cfg(any(windows, test))]
pub(crate) fn download_verified(info: &UpdateInfo, zip: &Path, progress: &dyn Fn(Progress)) -> Result<()> {
    let mirror = cloudbase::package_url(&info.latest)?;
    download_from_sources(|url| agent(Duration::from_secs(600), url), info, &mirror, zip, progress)
}

#[cfg(any(windows, test))]
fn download_from_sources(client: impl Fn(&str) -> Result<ureq::Agent>, info: &UpdateInfo, mirror: &str, zip: &Path, progress: &dyn Fn(Progress)) -> Result<()> {
    cloudbase::with_fallback(
        || download_one(&client, info, mirror, false, zip, progress),
        || download_one(&client, info, &info.download_url, true, zip, progress),
    )
}
#[cfg(test)]
fn download_with_client(client_for_url: impl Fn(&str) -> Result<ureq::Agent>, info: &UpdateInfo, zip: &Path, progress: &dyn Fn(Progress)) -> Result<()> {
    download_one(&client_for_url, info, &info.download_url, true, zip, progress)
}

#[cfg(any(windows, test))]
fn download_one(client_for_url: &impl Fn(&str) -> Result<ureq::Agent>, info: &UpdateInfo, source: &str, github: bool, zip: &Path, progress: &dyn Fn(Progress)) -> Result<()> {
    ensure!(
        info.available && info.install_error.is_none(),
        "当前发布不可安装"
    );
    let expected = info.digest.as_deref().context("缺少 GitHub 官方 SHA-256")?;
    progress(Progress::new("connecting", 0, info.size));
    let mut url = source.to_owned();
    for _ in 0..4 {
        // Re-evaluate the system proxy and bypass rules for each validated redirect.
        let client = client_for_url(&url)?;
        let r = match client.get(&url).set("Accept-Encoding", "identity").call() {
            Ok(response) => response,
            Err(ureq::Error::Status(code, _)) => bail!("便携包下载失败（HTTP {code}）"),
            Err(ureq::Error::Transport(e)) => bail!("{}", transport_reason(&e)),
        };
        match r.status() {
            200 => {
                ensure!(
                    r.header("Content-Encoding")
                        .is_none_or(|v| v.eq_ignore_ascii_case("identity")),
                    "便携包传输格式不符"
                );
                // Separate staging per attempt: a truncated mirror response must
                // neither occupy the final path nor overwrite another file.
                let mut file = tempfile::NamedTempFile::new_in(zip.parent().context("无效的临时目录")?)
                    .context("无法创建更新临时文件")?;
                let mut hasher = Sha256::new();
                let mut reader = r.into_reader().take(info.size + 1);
                let mut total = 0;
                progress(Progress::new("downloading", 0, info.size));
                let mut buffer = [0u8; 64 * 1024];
                loop {
                    let len = reader.read(&mut buffer).context("便携包下载中断")?;
                    if len == 0 {
                        break;
                    }
                    total += len as u64;
                    ensure!(total <= info.size, "便携包大小不符");
                    hasher.update(&buffer[..len]);
                    file.write_all(&buffer[..len])
                        .context("无法写入更新临时文件")?;
                    progress(Progress::new("downloading", total, info.size));
                }
                progress(Progress::new("verifying", total, info.size));
                ensure!(total == info.size, "便携包下载不完整");
                ensure!(
                    hex::encode(hasher.finalize()) == expected,
                    "便携包 SHA-256 校验失败，未修改程序"
                );
                file.as_file().sync_all().context("无法保存已校验的更新包")?;
                file.persist_noclobber(zip).context("无法保存已校验的更新包")?;
                return Ok(());
            }
            301 | 302 | 303 | 307 | 308 if github => {
                url = r
                    .header("Location")
                    .and_then(release_redirect)
                    .context("便携包跳转到了非 GitHub 发行下载地址")?
                    .to_string();
            }
            _ => bail!("更新源未返回可下载的发布包"),
        }
    }
    bail!("GitHub 下载跳转次数过多")
}

#[cfg(any(windows, test))]
pub(crate) fn expected_digest(info: &UpdateInfo) -> Result<&str> {
    info.digest.as_deref().context("缺少 GitHub 官方 SHA-256")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_and_existing_four_part_tags() {
        assert!(is_newer("v0.2.10", "0.2.9.120"));
        assert!(is_newer("v0.2.9.10", "0.2.9.9"));
        assert!(is_newer("1.2.3-rc.10", "1.2.3-rc.2"));
        assert!(is_newer("1.2.3", "1.2.3-rc.2"));
        assert!(!is_newer("1.2.3+next", "1.2.3+current"));
        assert!(!is_newer("1.2.3.0", "1.2.3"));
        for invalid in [
            "v1.2",
            "v1.2.3.4.5",
            "v01.2.3",
            "v1.2.3.04",
            "../1.2.3",
            "v1.2.3-01",
        ] {
            assert!(safe_version(invalid).is_none(), "{invalid}");
        }
    }

    fn release(
        tag: &str,
        draft: bool,
        prerelease: bool,
        suffix: &str,
        digest: Option<String>,
    ) -> Release {
        let asset = format!("MyMoment-{}-{suffix}.zip", &tag[1..]);
        Release {
            tag_name: tag.to_owned(),
            draft,
            prerelease,
            body: None,
            assets: vec![Asset {
                name: asset.clone(),
                state: "uploaded".into(),
                browser_download_url: format!("{RELEASES_PAGE}/download/{tag}/{asset}"),
                size: 500,
                digest,
            }],
        }
    }
    #[test]
    fn selects_higher_preview_and_only_exact_portable_asset() {
        let digest = || Some(format!("sha256:{}", "d".repeat(64)));
        let chosen = select([
            release("v0.2.9.13", false, false, "win64-portable", digest()),
            release("v0.2.9.18", false, true, "win64-portable", digest()),
            release("v0.2.9.99", true, true, "win64-portable", digest()),
            release("v0.2.9.100", false, true, "arm64-portable", digest()),
        ])
        .unwrap();
        assert_eq!(chosen.latest, "0.2.9.18");
        assert!(chosen.prerelease);
        assert!(chosen.install_error.is_none());
        assert!(!serde_json::to_string(&chosen)
            .unwrap()
            .contains("github.com"));
    }
    #[test]
    fn refuses_unverified_or_foreign_assets() {
        let mut r = release("v1.0.0", false, true, "win64-portable", None);
        assert!(candidate(r).unwrap().install_error.is_some());
        r = release(
            "v1.0.0",
            false,
            true,
            "win64-portable",
            Some(format!("sha256:{}", "a".repeat(64))),
        );
        r.assets[0].browser_download_url =
            "https://github.com/another/repo/releases/download/v1.0.0/asset.zip".into();
        assert!(candidate(r).unwrap().install_error.is_some());
        assert!(parse_digest(&"a".repeat(64)).is_none());
        assert!(parse_digest("sha256:abcd").is_none());
    }

    #[cfg(any(windows, test))]
    #[test]
    fn redirect_is_restricted_to_github_release_asset_hosts() {
        assert!(release_redirect("https://release-assets.githubusercontent.com/github-production-release-asset/123/a?token=1").is_some());
        for url in [
            "http://release-assets.githubusercontent.com/a",
            "https://release-assets.githubusercontent.com.evil.example/a",
            "https://user@objects.githubusercontent.com/a",
            "https://raw.githubusercontent.com/a",
            "https://objects.githubusercontent.com:8443/a",
        ] {
            assert!(release_redirect(url).is_none(), "{url}");
        }
    }
}

#[cfg(test)]
#[path = "../tests/fixtures/portable-release-http.rs"]
mod portable_release_http;
