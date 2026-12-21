//! Cache only predefined public artwork keys, independently of recordings and accounts.
pub mod queue;
mod val_portrait_png;

use crate::artwork_status::{failure_reason, Fault, Phase, Reason};
use anyhow::{ensure, Context, Result};
use flate2::read::DeflateDecoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap},
    fmt,
    fs::{self, File, OpenOptions},
    hash::Hash,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, LazyLock, Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime},
};

mod lol_maps;

const MAX_IMAGE: usize = 12_000_000;
/// Total artwork cache budget per game directory. Oldest cached images are evicted first.
const MAX_CACHE_BYTES: u64 = 512 * 1024 * 1024;
const DDRAGON: &str = "https://ddragon.leagueoflegends.com";
const CDRAGON: &str = "https://raw.communitydragon.org/latest";
const CDRAGON_PBE: &str = "https://raw.communitydragon.org/pbe";
const VAL_CATALOG: &str =
    "https://valorant.dyn.riotcdn.net/x/content-catalog/PublicContentCatalog-release-08.09.zip";
const VAL_CDRAGON_HOST: &str = "https://explore.communitydragon.org/val";
const VAL_CDRAGON_PORTRAITS: &str =
    "shootergame/content/ui/shared/icons/character/full_portraits";
const RETRY: Duration = Duration::from_secs(60);
const MISSING: Duration = Duration::from_secs(30 * 60);

#[derive(Deserialize)]
struct ValCatalog {
    version: String,
    size: u64,
    // ZIP entry's payload offset, compressed bytes, plain bytes, method, plain SHA-256.
    assets: HashMap<String, (u64, usize, usize, u16, String)>,
}
static VAL: LazyLock<ValCatalog> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../ui/valorant-online.json"))
        .expect("checked Riot catalog index")
});
#[derive(Deserialize)]
struct ValCommunityIndex {
    patch: String,
    // Agent website slug -> (Riot agent UUID, exact default portrait filename).
    portraits: HashMap<String, (String, String)>,
}

static VAL_COMMUNITY: LazyLock<ValCommunityIndex> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../ui/valorant-communitydragon.json"))
        .expect("checked CommunityDragon VAL portraits")
});

static CHAMPIONS: LazyLock<BTreeSet<String>> = LazyLock::new(|| {
    let metadata: serde_json::Value =
        serde_json::from_str(include_str!("../ui/lol-art.json")).expect("checked LoL alias index");
    metadata["portrait"]
        .as_object()
        .expect("LoL portrait map")
        .values()
        .filter_map(|v| {
            let name = v
                .as_str()?
                .strip_prefix("/game-art/lol/portraits/")?
                .strip_suffix(".webp")?;
            (!name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric()))
                .then(|| name.to_owned())
        })
        .collect()
});
static CHAMPION_BASES: LazyLock<HashMap<i64, String>> = LazyLock::new(|| {
    let metadata: serde_json::Value =
        serde_json::from_str(include_str!("../ui/lol-client-centered.json"))
            .expect("checked LoL champion IDs");
    metadata
        .as_object()
        .expect("LoL champion ID map")
        .iter()
        .filter_map(|(code, value)| {
            let base = value
                .as_str()
                .and_then(|text| text.parse::<i64>().ok())
                .or_else(|| value.as_i64())?;
            (base >= 1000 && base % 1000 == 0).then(|| (base / 1000, code.clone()))
        })
        .collect()
});

fn skin_id(key: &str) -> Option<i64> {
    let value = key.strip_prefix("lol-skin-")?;
    let id = value.parse::<i64>().ok()?;
    (value == id.to_string()
        && (1000..1_000_000_000).contains(&id)
        && CHAMPION_BASES.contains_key(&(id / 1000)))
    .then_some(id)
}

fn centered_skin_id(key: &str) -> Option<i64> {
    let value = key.strip_prefix("lol-centered-skin-")?;
    let id = value.parse::<i64>().ok()?;
    (value == id.to_string()
        && (1000..1_000_000_000).contains(&id)
        && CHAMPION_BASES.contains_key(&(id / 1000)))
    .then_some(id)
}

fn val_slug<'a>(key: &'a str, prefix: &str) -> Option<&'a str> {
    let slug = key.strip_prefix(prefix)?;
    (!slug.is_empty()
        && slug.len() <= 40
        && slug.as_bytes().iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
        && !slug.starts_with('-')
        && !slug.ends_with('-'))
        .then_some(slug)
}

fn val_agent_slug(key: &str) -> Option<&str> {
    val_slug(key, "val-agent-")
}

fn val_map_slug(key: &str) -> Option<&str> {
    val_slug(key, "val-map-page-")
}

// Loading landscapes and Riot map identities verified together in a pinned export.
// These files are never chosen using a user-provided URL or filename.
#[derive(Deserialize)]
struct ValMapArtwork {
    version: String,
    maps: HashMap<String, ValMapAsset>,
    images: HashMap<String, ValMapImage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ValMapAsset {
    asset: String,
    legacy_key: Option<String>,
}

#[derive(Deserialize)]
struct ValMapImage {
    path: String,
    width: u32,
    height: u32,
}

static VAL_MAP_ART: LazyLock<ValMapArtwork> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../ui/valorant-map-online.json"))
        .expect("checked VALORANT map artwork index")
});

fn val_map_image(key: &str) -> Option<&'static ValMapImage> {
    key.strip_prefix("val-map-")?;
    VAL_MAP_ART.images.get(&VAL_MAP_ART.maps.get(key)?.asset)
}

fn legacy_val_map_key(key: &str) -> Option<&'static str> {
    key.strip_prefix("val-map-")?;
    let legacy = VAL_MAP_ART.maps.get(key)?.legacy_key.as_deref()?;
    val_map_slug(legacy)?;
    Some(legacy)
}

impl ValMapImage {
    fn url(&self) -> Option<String> {
        let stem = self.path.strip_suffix(".png")?;
        if !stem.split('/').all(|part| {
            !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        }) {
            return None;
        }
        Some(format!(
            "https://explore.communitydragon.org/val/{}/shootergame/content/{}",
            VAL_MAP_ART.version, self.path
        ))
    }

    fn valid_png(&self, bytes: &[u8]) -> bool {
        image_mime(bytes) == Some("image/png")
            && bytes.get(16..20) == Some(self.width.to_be_bytes().as_slice())
            && bytes.get(20..24) == Some(self.height.to_be_bytes().as_slice())
            && bytes.ends_with(b"\0\0\0\0IEND\xae\x42\x60\x82")
    }
}

const LOL_GAME_ICON: &str = "https://cmsassets.rgpub.io/sanity/images/dsfx7636/content_organization_live/fe7ae6c859e8c5a66324d6eea597f23bdc1f354a-104x104.png?accountingTag=LoL";

fn game_icon_page(key: &str) -> Option<&'static str> {
    match key {
        "game-icon-val" => Some("https://playvalorant.com/en-us/"),
        _ => None,
    }
}

// The new provider only sees exact portrait paths checked in with the application.
fn val_community_agent(key: &str) -> Option<(&'static str, &'static str)> {
    let uuid = key.strip_prefix("val-splash-")?;
    VAL_COMMUNITY.portraits.iter().find_map(|(slug, (id, file))| {
        (uuid == id).then_some((slug.as_str(), file.as_str()))
    })
}

fn val_community_url(key: &str) -> Option<String> {
    let (_, filename) = val_community_agent(key)?;
    let patch = &VAL_COMMUNITY.patch;
    let stem = filename.strip_suffix(".png")?;
    if patch.split('.').count() != 4
        || !patch.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    if stem.is_empty() || !stem.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_') {
        return None;
    }
    Some(format!("{VAL_CDRAGON_HOST}/{patch}/{VAL_CDRAGON_PORTRAITS}/{filename}"))
}

fn prefer_val_community_portrait(
    key: &str,
    get_png: impl FnOnce(&str) -> Result<Option<Vec<u8>>>,
    fallback: impl FnOnce() -> Result<Option<Vec<u8>>>,
) -> Result<Option<Vec<u8>>> {
    let Some(url) = val_community_url(key) else { return fallback() };
    first_available(
        || {
            let Some(bytes) = get_png(&url)? else { return Ok(None) };
            ensure!(val_portrait_png::valid(&bytes), InvalidPayload("invalid CommunityDragon VAL portrait PNG"));
            Ok(Some(bytes))
        },
        || match fallback() {
            // A confirmed Riot miss does not turn an unreachable or invalid
            // primary response into an incorrect "no image" result.
            Err(error) if failure_reason(&error, Reason::Unavailable) == Reason::NotFound => Ok(None),
            outcome => outcome,
        },
    )
}

fn accepted(key: &str) -> bool {
    key.len() < 80
        && (VAL.assets.contains_key(key)
            || val_community_agent(key).is_some()
            || matches!(key, "lol-map-11" | "lol-map-12" | "lol-badge-rift" | "lol-badge-aram")
            || key
                .strip_prefix("lol-centered-")
                .or_else(|| key.strip_prefix("lol-centered-skin-"))
                .is_some_and(|hero| !hero.is_empty() && hero.bytes().all(|b| b.is_ascii_alphanumeric()))
            || key
                .strip_prefix("lol-portrait-")
                .or_else(|| key.strip_prefix("lol-splash-"))
                .is_some_and(|hero| CHAMPIONS.contains(hero))
            || key
                .strip_prefix("lol-centered-")
                .is_some_and(|hero| CHAMPIONS.contains(hero))
            || centered_skin_id(key).is_some()
            || val_agent_slug(key).is_some()
            || val_map_slug(key).is_some()
            || val_map_image(key).is_some()
            || key == "game-icon-lol"
            || game_icon_page(key).is_some()
            || lol_maps::source(key).is_some()
            || skin_id(key).is_some())
}

pub fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        let width = u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?);
        let height = u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?);
        (bytes.get(12..16)? == b"IHDR"
            && (1..=8192).contains(&width)
            && (1..=8192).contains(&height))
        .then_some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9") {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

#[derive(Debug)]
struct InvalidPayload(&'static str);

impl fmt::Display for InvalidPayload {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(self.0)
    }
}

impl std::error::Error for InvalidPayload {}

fn invalid_payload(error: &anyhow::Error) -> bool {
    error.is::<InvalidPayload>() || error.chain().any(|cause| cause.is::<InvalidPayload>())
}

fn capped<R: Read>(input: R, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    input.take((limit + 1) as u64).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit, InvalidPayload("artwork exceeds size limit"));
    Ok(bytes)
}

fn official_val_page_image(html: &str) -> Option<String> {
    for marker in [
        "property=\"og:image\"",
        "property='og:image'",
        "name=\"twitter:image\"",
        "name='twitter:image'",
    ] {
        let Some(start) = html.find(marker) else { continue };
        let tail = &html[start..html.len().min(start + 4096)];
        for attribute in ["content=\"", "content='"] {
            let Some(value_start) = tail.find(attribute) else { continue };
            let value = &tail[value_start + attribute.len()..];
            let quote = attribute.as_bytes()[attribute.len() - 1] as char;
            let Some(end) = value.find(quote) else { continue };
            let url = value[..end].replace("&amp;", "&");
            if url.starts_with("https://cmsassets.rgpub.io/")
                || url.starts_with("https://images.contentstack.io/")
                || url.starts_with("https://valorant.dyn.riotcdn.net/")
                || url.starts_with("https://playvalorant.com/")
                || url.starts_with("https://lolstatic-a.akamaihd.net/")
            {
                return Some(url);
            }
        }
    }
    None
}

fn cdragon_raw_path(url: &str) -> Option<String> {
    const ROOT: &str = "/plugins/rcp-be-lol-game-data/global/default/assets/";
    let (_, relative) = url.split_once(ROOT)?;
    // The client path has a virtual ASSETS/ prefix that RAW does not expose.
    let relative = relative.to_ascii_lowercase();
    let relative = relative.strip_prefix("assets/").unwrap_or(&relative);
    Some(format!("{ROOT}{relative}"))
}

fn image_file(path: &Path) -> Option<Vec<u8>> {
    if !crate::regular(path) || path.metadata().ok()?.len() > MAX_IMAGE as u64 {
        return None;
    }
    let bytes = capped(File::open(path).ok()?, MAX_IMAGE).ok()?;
    image_mime(&bytes)?;
    Some(bytes)
}

fn read_cached(folder: &Path, path: &Path) -> Option<Vec<u8>> {
    if !crate::safe_directory(folder) {
        return None;
    }
    image_file(path).or_else(|| {
        // Preserve valid cache files from the old map-page route,
        // including in offline-only mode. No migration or deletion.
        let legacy = legacy_val_map_key(path.file_stem()?.to_str()?)?;
        image_file(&folder.join(format!("{legacy}.img")))
    })
}

fn trim_cache_with_limit(root: &Path, incoming: u64, destination: &Path, limit: u64) -> Result<()> {
    fs::create_dir_all(root)?;
    let mut entries = Vec::new();
    let mut total = 0u64;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        let metadata = entry.metadata()?;
        if !metadata.is_file() || path == destination || path.extension().and_then(|v| v.to_str()) != Some("img") { continue; }
        let size = metadata.len();
        total = total.saturating_add(size);
        entries.push((metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH), size, path));
    }
    if total.saturating_add(incoming) <= limit { return Ok(()); }
    entries.sort_by_key(|(modified, _, _)| *modified);
    for (_, size, path) in entries {
        if total.saturating_add(incoming) <= limit { break; }
        if fs::remove_file(path).is_ok() { total = total.saturating_sub(size); }
    }
    ensure!(total.saturating_add(incoming) <= limit, "artwork cache budget");
    Ok(())
}

fn trim_cache(root: &Path, incoming: u64, destination: &Path) -> Result<()> {
    trim_cache_with_limit(root, incoming, destination, MAX_CACHE_BYTES)
}

fn write_image(path: &Path, bytes: &[u8], cache_root: &Path) -> Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let folder = path.parent().context("art cache directory")?;
    let ancestor = folder
        .ancestors()
        .find(|p| p.symlink_metadata().is_ok())
        .context("art cache has no existing ancestor")?;
    ensure!(
        crate::safe_directory(ancestor),
        "art cache parent is not a regular local directory"
    );
    fs::create_dir_all(folder)?;
    ensure!(
        crate::safe_directory(folder),
        "art cache is not a regular local directory"
    );
    trim_cache(cache_root, bytes.len() as u64, path)?;
    let temp = folder.join(format!(
        ".part-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)?;
    let write = output.write_all(bytes);
    drop(output);
    let moved = write.and_then(|_| fs::rename(&temp, path));
    if moved.is_err() {
        let _ = fs::remove_file(temp);
        // On Windows the destination can already exist if another instance won the race.
        if image_file(path).is_none() {
            moved?;
        }
    }
    Ok(())
}

#[derive(Default)]
struct RetryState {
    cooldown: Option<(Instant, Reason)>,
    deferred: HashMap<String, (Instant, Reason)>,
}

#[derive(Default)]
struct Provider {
    retry: Mutex<RetryState>,
    // Serialize trimming and atomic publication per game, not downloads or readers.
    disk: Mutex<()>,
}

#[derive(Clone, Debug)]
struct MetadataFailure(Arc<anyhow::Error>);

impl fmt::Display for MetadataFailure {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "{:#}", self.0)
    }
}

impl std::error::Error for MetadataFailure {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(self.0.as_ref().as_ref())
    }
}

type MetadataFlight<T> = Arc<OnceLock<std::result::Result<Option<Arc<T>>, MetadataFailure>>>;

struct SharedMetadata<K, T> {
    entries: Mutex<HashMap<K, MetadataFlight<T>>>,
}

impl<K, T> Default for SharedMetadata<K, T> {
    fn default() -> Self {
        Self { entries: Mutex::new(HashMap::new()) }
    }
}

impl<K: Copy + Eq + Hash, T> SharedMetadata<K, T> {
    fn load(&self, key: K, fetch: impl FnOnce() -> Result<Option<T>>) -> Result<Option<Arc<T>>> {
        let slot = self.entries.lock().expect("metadata index").entry(key).or_default().clone();
        // The index lock is gone before doing I/O; only callers for this metadata key wait.
        let result = slot.get_or_init(|| fetch().map(|entry| entry.map(Arc::new)).map_err(|err| MetadataFailure(Arc::new(err))));
        if !matches!(result, Ok(Some(_))) {
            let mut entries = self.entries.lock().expect("metadata index");
            if entries.get(&key).is_some_and(|entry| Arc::ptr_eq(entry, &slot)) {
                // Never memoize missing metadata or a network failure for the session.
                entries.remove(&key);
            }
        }
        result.as_ref().map(|value| value.clone()).map_err(|err| anyhow::Error::new(err.clone()))
    }
}

#[derive(Default)]
struct SkinIndex {
    bases: HashMap<i64, i64>,
    paths: HashMap<i64, String>,
}

impl SkinIndex {
    fn splash(&self, skin: i64) -> Option<&str> {
        let parent = self.bases.get(&skin)?;
        self.paths.get(&skin).or_else(|| self.paths.get(parent)).map(String::as_str)
    }
}

pub fn is_val_key(key: &str) -> bool {
    key.starts_with("val-") || key == "game-icon-val"
}

// Do not mark the key missing when a higher-priority source couldn't be reached.
fn first_available<T>(
    first: impl FnOnce() -> Result<Option<T>>,
    second: impl FnOnce() -> Result<Option<T>>,
) -> Result<Option<T>> {
    match first() {
        Ok(Some(value)) => Ok(Some(value)),
        primary => match second()? {
            Some(value) => Ok(Some(value)),
            None => primary,
        },
    }
}

fn with_val_map_source(
    key: &str,
    community: impl FnOnce(&ValMapImage) -> Result<Option<Vec<u8>>>,
    previous: impl FnOnce(&str) -> Result<Option<Vec<u8>>>,
) -> Result<Option<Vec<u8>>> {
    let Some(image) = val_map_image(key) else { return previous(key) };
    first_available(
        || community(image),
        || {
            let source = if VAL.assets.contains_key(key) { Some(key) } else { legacy_val_map_key(key) };
            let Some(source) = source else { return Ok(None) };
            match previous(source) {
                // Retain any uncertainty from the preferred endpoint instead
                // of treating a 404 from an older source as a definite miss.
                Err(error) if failure_reason(&error, Reason::Unavailable) == Reason::NotFound => Ok(None),
                outcome => outcome,
            }
        },
    )
}

// 404s or decode errors for a manifest are not evidence that an artwork file
// itself is absent. Keep the actual network causes and original typed payload.
fn metadata_fault(error: anyhow::Error, scope: Reason) -> anyhow::Error {
    let reason = match failure_reason(&error, scope) {
        cause @ (Reason::Dns | Reason::Timeout | Reason::Network | Reason::Forbidden) => cause,
        _ => scope,
    };
    error.context(Fault(reason))
}

fn best_effort<T>(value: Result<Option<T>>, uncertain: &mut Option<anyhow::Error>) -> Option<T> {
    match value {
        Ok(value) => value,
        Err(err) => {
            *uncertain = Some(err);
            None
        }
    }
}

// A forbidden response used to be treated like a missing image. Preserve its
// reason without skipping the previously supported next artwork provider.
fn continue_after_forbidden<T>(
    value: Result<Option<T>>, uncertain: &mut Option<anyhow::Error>,
) -> Result<Option<T>> {
    match value {
        Err(error) if failure_reason(&error, Reason::Unavailable) == Reason::Forbidden => {
            *uncertain = Some(error);
            Ok(None)
        }
        value => value,
    }
}

fn finish_lookup<T>(value: Option<T>, uncertain: Option<anyhow::Error>) -> Result<Option<T>> {
    match (value, uncertain) {
        (None, Some(err)) => Err(err),
        (value, _) => Ok(value),
    }
}

pub struct ArtworkCache {
    root: PathBuf,
    client: ureq::Agent,
    lol: Provider,
    val: Provider,
    versions: SharedMetadata<(), String>,
    skins: SharedMetadata<i64, SkinIndex>,
}

impl ArtworkCache {
    pub fn new(home: &Path) -> Self {
        Self {
            root: home.join("artwork-cache"),
            client: ureq::AgentBuilder::new()
                .redirects(0)
                .try_proxy_from_env(true)
                .timeout_connect(Duration::from_secs(5))
                .timeout_read(Duration::from_secs(10))
                .timeout(Duration::from_secs(16))
                .build(),
            lol: Provider::default(),
            val: Provider::default(),
            versions: SharedMetadata::default(),
            skins: SharedMetadata::default(),
        }
    }

    fn cache_path(&self, key: &str) -> (PathBuf, PathBuf) {
        let folder = self.root.join(if is_val_key(key) { "val" } else { "lol" });
        // Keep the public key stable, but never reuse the old LoL share banner.
        let cache_key = if key == "game-icon-lol" { "game-icon-lol-square-v1" } else { key };
        let file = folder.join(format!("{cache_key}.img"));
        (folder, file)
    }

    fn cached_artwork(&self, key: &str, folder: &Path, path: &Path) -> Option<Vec<u8>> {
        read_cached(folder, path).or_else(|| {
            // If a newer agent previously used the website fallback for its
            // poster, keep that cached image available without changing the
            // avatar's key or overwriting its file.
            if VAL.assets.contains_key(key) {
                return None;
            }
            let (slug, _) = val_community_agent(key)?;
            read_cached(folder, &folder.join(format!("val-agent-{slug}.img")))
        })
    }

    fn cached(&self, key: &str) -> Option<Vec<u8>> {
        if !accepted(key) {
            return None;
        }
        let (folder, path) = self.cache_path(key);
        self.cached_artwork(key, &folder, &path)
    }

    pub fn get(&self, key: &str, online: bool) -> Option<Vec<u8>> {
        self.get_reported(key, online, &|_, _| {})
    }

    fn get_reported(&self, key: &str, online: bool, report: &dyn Fn(Phase, Option<Reason>)) -> Option<Vec<u8>> {
        self.get_inner(key, online, |key| self.download_with_val_maps(key, report), report)
    }

    #[cfg(test)]
    fn get_with(
        &self,
        key: &str,
        online: bool,
        fetch: impl FnOnce(&str) -> Result<Option<Vec<u8>>>,
    ) -> Option<Vec<u8>> {
        self.get_inner(key, online, fetch, &|_, _| {})
    }

    fn get_inner(
        &self,
        key: &str,
        online: bool,
        fetch: impl FnOnce(&str) -> Result<Option<Vec<u8>>>,
        report: &dyn Fn(Phase, Option<Reason>),
    ) -> Option<Vec<u8>> {
        if !accepted(key) {
            report(Phase::Failed, Some(Reason::Unavailable));
            return None;
        }
        let (folder, path) = self.cache_path(key);
        if let Some(bytes) = self.cached_artwork(key, &folder, &path) {
            report(Phase::Ready, None);
            return Some(bytes);
        }
        if !online {
            report(Phase::Failed, Some(Reason::OfflineCacheMiss));
            return None;
        }
        let provider = if is_val_key(key) { &self.val } else { &self.lol };
        let has_val_map_source = val_map_image(key).is_some();
        {
            let mut retry = provider.retry.lock().ok()?;
            let now = Instant::now();
            retry.deferred.retain(|_, (until, _)| *until > now);
            if let Some(&(_, cause)) = retry.deferred.get(key) {
                let phase = if matches!(cause, Reason::NotFound | Reason::Forbidden) {
                    Phase::Failed
                } else {
                    Phase::Retry
                };
                report(phase, Some(cause));
                return None;
            }
            // A Riot outage should not block the independent map mirror.
            if let Some((_, cause)) = retry.cooldown.filter(|(until, _)| !has_val_map_source && now < *until) {
                report(Phase::Retry, Some(cause));
                return None;
            }
        }
        // One flight per artwork key is admitted by the queue. No game-wide lock owns I/O.
        let (delay, reason) = match fetch(key) {
            Ok(Some(bytes)) if bytes.len() <= MAX_IMAGE && image_mime(&bytes).is_some() => {
                if let Ok(_write) = provider.disk.lock() {
                    let _ = write_image(&path, &bytes, &folder);
                }
                provider.retry.lock().ok()?.deferred.remove(key);
                report(Phase::Ready, None);
                return Some(bytes);
            }
            Ok(None) => (MISSING, Reason::NotFound),
            // A bad response body is not evidence that the game CDN is offline.
            Ok(Some(_)) => (RETRY, Reason::InvalidImage),
            Err(error) if invalid_payload(&error) => (RETRY, failure_reason(&error, Reason::InvalidImage)),
            Err(error) if val_community_agent(key).is_some() => {
                // The two-source portrait route carries its actual failure,
                // without throttling unrelated VAL keys or the Riot-only route.
                let reason = failure_reason(&error, Reason::Unavailable);
                (if reason == Reason::Forbidden { MISSING } else { RETRY }, reason)
            }
            Err(error) => {
                let reason = failure_reason(&error, Reason::Unavailable);
                if reason == Reason::Forbidden {
                    // 403 used to be handled like a missing public image. Keep
                    // it scoped to this key even when a later fallback is 404.
                    provider.retry.lock().ok()?.deferred.insert(key.to_owned(), (Instant::now() + MISSING, reason));
                    report(Phase::Failed, Some(reason));
                    return None;
                }
                if has_val_map_source
                    || matches!(reason, Reason::Metadata | Reason::SkinMetadata | Reason::VersionMetadata)
                {
                    // A map-specific endpoint or malformed metadata must not
                    // make unrelated assets look temporarily unavailable.
                    provider.retry.lock().ok()?.deferred.insert(key.to_owned(), (Instant::now() + RETRY, reason));
                    report(Phase::Failed, Some(reason));
                    return None;
                }
                if lol_maps::source(key).is_some() {
                    // Failure of an optional map image cannot stall its
                    // same-map fallback or unrelated champion art.
                    provider.retry.lock().ok()?.deferred.insert(key.to_owned(), (Instant::now() + RETRY, reason));
                    report(Phase::Retry, Some(reason));
                    return None;
                }
                provider.retry.lock().ok()?.cooldown = Some((Instant::now() + RETRY, reason));
                report(Phase::Failed, Some(reason));
                return None;
            }
        };
        provider.retry.lock().ok()?.deferred.insert(key.to_owned(), (Instant::now() + delay, reason));
        report(Phase::Failed, Some(reason));
        None
    }

    fn download(&self, key: &str, report: &dyn Fn(Phase, Option<Reason>)) -> Result<Option<Vec<u8>>> {
        prefer_val_community_portrait(
            key,
            |url| {
                report(Phase::Download, None);
                // Keep an optional extra provider from holding the existing
                // Riot fallback up when CommunityDragon is unavailable.
                match self.client.get(url).timeout(Duration::from_secs(5)).call() {
                    Ok(response) if response.status() == 200 => capped(response.into_reader(), MAX_IMAGE).map(Some),
                    Err(ureq::Error::Status(404 | 410, _)) => Ok(None),
                    Err(error) => Err(error.into()),
                    Ok(_) => Err(InvalidPayload("unexpected CommunityDragon VAL portrait response").into()),
                }
            },
            || self.download_existing(key, report),
        )
    }

    fn download_existing(&self, key: &str, report: &dyn Fn(Phase, Option<Reason>)) -> Result<Option<Vec<u8>>> {
        let fetch_image = |url: &str| {
            report(Phase::Download, None);
            self.fetch_image(url)
        };
        if let Some(entry) = VAL.assets.get(key) {
            let (start, packed, _, _, _) = *entry;
            ensure!((1..=MAX_IMAGE).contains(&packed), "catalog compressed size");
            let end = start
                .checked_add(packed as u64 - 1)
                .context("invalid catalog offset")?;
            ensure!(end < VAL.size, "catalog range outside file");
            report(Phase::Download, None);
            let part = self
                .client
                .get(VAL_CATALOG)
                .set("Range", &format!("bytes={start}-{end}"))
                .set("Accept-Encoding", "identity")
                .call()?;
            let expected = format!("bytes {start}-{end}/{}", VAL.size);
            ensure!(
                part.status() == 206
                    && part.header("Content-Range") == Some(expected.as_str())
                    && part
                        .header("Content-Encoding")
                        .is_none_or(|v| v.eq_ignore_ascii_case("identity")),
                InvalidPayload("Riot CDN did not return the exact catalog slice")
            );
            let data = capped(part.into_reader(), packed)?;
            return Ok(Some(decode_entry(entry, &data)
                .context(InvalidPayload("invalid Riot catalog artwork"))?));
        }

        // The public catalog is updated manually and can lag new agents. Use
        // the official agent page as a bounded fallback so a clean release
        // still shows newer agents (for example Miks, Waylay, and Veto).
        if key == "game-icon-lol" {
            return fetch_image(LOL_GAME_ICON);
        }
        if let Some(page) = game_icon_page(key) {
            report(Phase::Metadata, None);
            let mut response = self.client.get(page).call()?;
            if matches!(response.status(), 301 | 302 | 307 | 308) {
                let location = response
                    .header("Location")
                    .context("official game page redirect missing location")?;
                let official_host = if page.contains("leagueoflegends.com") {
                    "https://www.leagueoflegends.com/"
                } else {
                    "https://playvalorant.com/"
                };
                ensure!(
                    location.starts_with(official_host),
                    "official game page redirected off host"
                );
                response = self.client.get(location).call()?;
            }
            ensure!(response.status() == 200, "official game page");
            let html = String::from_utf8(capped(response.into_reader(), 8_000_000)?)?;
            let image = official_val_page_image(&html).ok_or(Fault(Reason::Metadata))?;
            return fetch_image(&image);
        }
        if let Some(slug) =
            val_agent_slug(key).or_else(|| val_community_agent(key).map(|(slug, _)| slug))
        {
            report(Phase::Metadata, None);
            let page = format!("https://playvalorant.com/en-us/agents/{slug}/");
            let mut response = self.client.get(&page).call()?;
            if matches!(response.status(), 301 | 302 | 307 | 308) {
                let location = response
                    .header("Location")
                    .context("VALORANT agent page redirect missing location")?;
                ensure!(
                    location.starts_with("https://playvalorant.com/"),
                    "VALORANT agent page redirected off official host"
                );
                response = self.client.get(location).call()?;
            }
            ensure!(response.status() == 200, "VALORANT official agent page");
            let html = String::from_utf8(capped(response.into_reader(), 8_000_000)?)?;
            let image = official_val_page_image(&html).ok_or(Fault(Reason::Metadata))?;
            return fetch_image(&image);
        }
        if let Some(slug) = val_map_slug(key) {
            report(Phase::Metadata, None);
            let page = format!("https://playvalorant.com/en-us/maps/{slug}/");
            let mut response = self.client.get(&page).call()?;
            if matches!(response.status(), 301 | 302 | 307 | 308) {
                let location = response
                    .header("Location")
                    .context("VALORANT map page redirect missing location")?;
                ensure!(
                    location.starts_with("https://playvalorant.com/"),
                    "VALORANT map page redirected off official host"
                );
                response = self.client.get(location).call()?;
            }
            ensure!(response.status() == 200, "VALORANT official map page");
            let html = String::from_utf8(capped(response.into_reader(), 8_000_000)?)?;
            let image = official_val_page_image(&html).ok_or(Fault(Reason::Metadata))?;
            return fetch_image(&image);
        }

        if let Some(src) = lol_maps::source(key) {
            return fetch_image(src);
        }

        // Centered artwork uses CommunityDragon's parent skin mapping, including chromas.
        // Exact client badges mirrored by CommunityDragon, never bundled with the app.
        let badge = match key {
            "lol-badge-rift" => Some("classic_sru"),
            "lol-badge-aram" => Some("aram"),
            _ => None,
        };
        let mut uncertain = None;
        let url = if let Some(mode) = badge {
            format!("https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/content/src/leagueclient/gamemodeassets/{mode}/img/game-select-icon-active.png")
        } else if let Some(code) = key.strip_prefix("lol-centered-") {
            let (champion, champion_id, skin_id) = if let Some(id) = code.strip_prefix("skin-") {
                let skin_id = id.parse::<i64>().context("invalid centered skin id")?;
                let champion_id = skin_id / 1000;
                let champion = CHAMPION_BASES.get(&champion_id)
                    .context("unknown centered skin champion")?;
                (champion.as_str(), champion_id, skin_id)
            } else {
                let champion_id = CHAMPION_BASES.iter().find(|(_, name)| name.eq_ignore_ascii_case(code))
                    .map(|(id, _)| *id).context("unknown centered champion")?;
                (code, champion_id, champion_id * 1000)
            };
            report(Phase::Metadata, None);
            let index = best_effort(self.skin_index(champion_id), &mut uncertain);
            let parent = index.as_deref().and_then(|entry| entry.bases.get(&skin_id)).copied().unwrap_or(skin_id);
            let skin_number = parent - champion_id * 1000;
            let parent_path = index.as_deref().and_then(|entry| entry.splash(parent)).and_then(cdragon_raw_path);
            let folder = if skin_number == 0 { "base".to_owned() } else { format!("skin{skin_number}") };
            let file = format!("{champion}_splash_centered_{skin_number}.jpg");
            let path = parent_path.unwrap_or_else(|| format!("/plugins/rcp-be-lol-game-data/global/default/assets/characters/{champion}/skins/{folder}/images/{file}"));
            let image = first_available(
                || fetch_image(&format!("{CDRAGON_PBE}{path}")),
                || fetch_image(&format!("{CDRAGON}{path}")),
            )?;
            return finish_lookup(image, uncertain);
        } else if let Some(hero) = key.strip_prefix("lol-splash-") {
            if let Some((champion, _)) = CHAMPION_BASES
                .iter()
                .find(|(_, code)| code.eq_ignore_ascii_case(hero))
            {
                let base = champion * 1000;
                report(Phase::Metadata, None);
                let index = best_effort(self.skin_index(base), &mut uncertain);
                if let Some(url) = index.as_deref().and_then(|entry| entry.splash(base)) {
                    if let Some(bytes) = continue_after_forbidden(fetch_image(url), &mut uncertain)? {
                        return Ok(Some(bytes));
                    }
                }
            }
            format!("{DDRAGON}/cdn/img/champion/splash/{hero}_0.jpg")
        } else if let Some(skin_id) = skin_id(key) {
            let champion = skin_id / 1000;
            let code = CHAMPION_BASES
                .get(&champion)
                .context("unknown LoL skin champion")?;
            report(Phase::Metadata, None);
            let index = best_effort(self.skin_index(champion), &mut uncertain);
            if let Some(url) = index.as_deref().and_then(|entry| entry.splash(skin_id)) {
                if let Some(bytes) = continue_after_forbidden(fetch_image(url), &mut uncertain)? {
                    return Ok(Some(bytes));
                }
            }
            let number = skin_id - champion * 1000;
            let direct = format!("{DDRAGON}/cdn/img/champion/splash/{code}_{number}.jpg");
            if let Some(bytes) = continue_after_forbidden(fetch_image(&direct), &mut uncertain)? {
                return Ok(Some(bytes));
            }
            let Some(base) = index.as_deref().and_then(|entry| entry.bases.get(&skin_id)).copied() else {
                return finish_lookup(None, uncertain);
            };
            if base == skin_id {
                return finish_lookup(None, uncertain);
            }
            let number = base - champion * 1000;
            if !(0..1000).contains(&number) {
                return finish_lookup(None, uncertain);
            }
            format!("{DDRAGON}/cdn/img/champion/splash/{code}_{number}.jpg")
        } else {
            report(Phase::Metadata, None);
            let version = self.versions.load((), || {
                let list = self.client.get(&format!("{DDRAGON}/api/versions.json")).call()?;
                ensure!(list.status() == 200, "Data Dragon versions response");
                let versions: Vec<String> = serde_json::from_slice(&capped(list.into_reader(), 64_000)?)?;
                versions.into_iter().find(|s| version(s)).map(Some).context("invalid Data Dragon version")
            }).map_err(|error| metadata_fault(error, Reason::VersionMetadata))?.ok_or(Fault(Reason::VersionMetadata))?;
            if let Some(hero) = key.strip_prefix("lol-portrait-") {
                format!("{DDRAGON}/cdn/{version}/img/champion/{hero}.png")
            } else {
                let map = key.strip_prefix("lol-map-").context("unknown key")?;
                format!("{DDRAGON}/cdn/{version}/img/map/map{map}.png")
            }
        };
        finish_lookup(fetch_image(&url)?, uncertain)
    }

    fn download_with_val_maps(&self, key: &str, report: &dyn Fn(Phase, Option<Reason>)) -> Result<Option<Vec<u8>>> {
        with_val_map_source(
            key,
            |image| {
                report(Phase::Download, None);
                let url = image.url().context(InvalidPayload("invalid VALORANT map asset path"))?;
                let Some(response) = self.public_response(&url)? else { return Ok(None) };
                ensure!(
                    response.header("Content-Type").and_then(|v| v.split(';').next())
                        .is_some_and(|v| v.trim().eq_ignore_ascii_case("image/png")),
                    InvalidPayload("wrong VALORANT map image content type")
                );
                let bytes = capped(response.into_reader(), MAX_IMAGE)?;
                ensure!(image.valid_png(&bytes), InvalidPayload("invalid VALORANT map PNG"));
                Ok(Some(bytes))
            },
            |key| self.download(key, report),
        )
    }

    fn public_response(&self, url: &str) -> Result<Option<ureq::Response>> {
        match self.client.get(url).call() {
            Ok(response) if response.status() == 200 => Ok(Some(response)),
            Err(ureq::Error::Status(404 | 410, _)) => Ok(None),
            Err(error) => Err(error.into()),
            Ok(_) => anyhow::bail!("unexpected public artwork response"),
        }
    }

    fn fetch_image(&self, url: &str) -> Result<Option<Vec<u8>>> {
        self.public_response(url)?
            .map(|response| capped(response.into_reader(), MAX_IMAGE))
            .transpose()
    }

    fn skin_index(&self, champion: i64) -> Result<Option<Arc<SkinIndex>>> {
        self.skins.load(champion, || {
            let path = format!("/plugins/rcp-be-lol-game-data/global/default/v1/champions/{champion}.json");
            let Some(response) = first_available(
                || self.public_response(&format!("{CDRAGON}{path}")),
                || self.public_response(&format!("{CDRAGON_PBE}{path}")),
            )? else {
                return Err(Fault(Reason::SkinMetadata).into());
            };
            let metadata: serde_json::Value = serde_json::from_slice(&capped(response.into_reader(), 1_000_000)?)?;
            let skins = metadata["skins"].as_array().context("missing LoL skins")?;
            let mut index = SkinIndex::default();
            for skin in skins {
                let Some(base) = skin["id"].as_i64() else {
                    continue;
                };
                index.bases.insert(base, base);
                let splash = skin["splashPath"]
                    .as_str()
                    .or_else(|| skin["uncenteredSplashPath"].as_str())
                    .or_else(|| skin["loadScreenPath"].as_str())
                    .and_then(|path| path.strip_prefix("/lol-game-data/assets/"))
                    .map(|path| format!("{CDRAGON}/plugins/rcp-be-lol-game-data/global/default/assets/{path}"));
                if let Some(url) = splash {
                    index.paths.insert(base, url);
                }
                if let Some(chromas) = skin["chromas"].as_array() {
                    for chroma in chromas {
                        if let Some(id) = chroma["id"].as_i64() {
                            index.bases.insert(id, base);
                        }
                    }
                }
            }
            Ok(Some(index))
        }).map_err(|error| metadata_fault(error, Reason::SkinMetadata))
    }
}

fn version(value: &str) -> bool {
    value.len() <= 18
        && value.split('.').count() == 3
        && value
            .split('.')
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

fn decode_entry(entry: &(u64, usize, usize, u16, String), data: &[u8]) -> Result<Vec<u8>> {
    let (_, packed, plain, method, digest) = entry;
    ensure!(
        data.len() == *packed && (1..=MAX_IMAGE).contains(plain),
        "invalid catalog entry size"
    );
    let bytes = match method {
        0 => data.to_vec(),
        8 => capped(DeflateDecoder::new(data), *plain)?,
        _ => anyhow::bail!("unsupported catalog entry compression"),
    };
    ensure!(
        bytes.len() == *plain && image_mime(&bytes) == Some("image/png"),
        "invalid catalog PNG"
    );
    ensure!(
        hex::encode(Sha256::digest(&bytes)) == *digest,
        "catalog artwork hash mismatch"
    );
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const JPEG: &[u8] = b"\xff\xd8\xffdummy\xff\xd9";
    const JETT: &str = "val-portrait-ADD6443A-41BD-E414-F6AD-E58D267F4E95";

    const ABYSS: &str = "val-map-224B0A95-48B9-F703-1BD8-67ACA101A61F";
    const SUMMIT: &str = "val-map-756DA597-416B-C0F2-F47B-AFBDF28670BC";
    const SUNSET: &str = "val-map-92584FBE-486A-B1B2-9FAA-39B0F486B498";

    #[test]
    fn val_map_assets_are_allowlisted_and_checked_as_complete_pngs() {
        let base = "https://explore.communitydragon.org/val/13.10.00.5893614/shootergame/content/";
        assert_eq!(VAL_MAP_ART.maps.len(), 27);
        assert_eq!(VAL_MAP_ART.images.len(), 22);
        for key in VAL_MAP_ART.maps.keys() {
            assert!(accepted(key));
            assert!(is_val_key(key));
            assert!(val_map_image(key).unwrap().url().unwrap().starts_with(base));
        }
        for (key, path, size) in [
            (ABYSS, "ui/outofgame/transitions/assets/valorant_loading_abyss.png", (1920, 1080)),
            (SUMMIT, "ui/outofgame/transitions/assets/valorant_loading_summit.png", (3840, 2160)),
            (SUNSET, "maps/juliett/loading_juliett.png", (1920, 1080)),
        ] {
            let image = val_map_image(key).unwrap();
            assert_eq!(image.url().unwrap(), format!("{base}{path}"));
            assert_eq!((image.width, image.height), size);
        }
        assert!(val_map_image(JETT).is_none());
        assert!(!accepted("val-map-FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF"));
        let png = hex::decode("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63606060000000040001f61738550000000049454e44ae426082").unwrap();
        let fixture = ValMapImage { path: "../not-a-map.png".into(), width: 1, height: 1 };
        assert!(fixture.valid_png(&png));
        assert!(!fixture.valid_png(JPEG));
        assert!(!fixture.valid_png(&png[..64]));
        assert!(!val_map_image(ABYSS).unwrap().valid_png(&png));
        assert!(fixture.url().is_none());
    }

    #[test]
    fn val_map_sources_prefer_cdragon_then_only_the_previous_riot_route() {
        let primary = with_val_map_source(ABYSS, |image| {
            assert!(image.path.ends_with("/valorant_loading_abyss.png"));
            Ok(Some(vec![1]))
        }, |_| panic!("used Riot despite a verified primary image")).unwrap();
        assert_eq!(primary, Some(vec![1]));
        for (key, previous_key) in [(ABYSS, "val-map-page-abyss"), (SUMMIT, "val-map-page-summit"), (SUNSET, SUNSET)] {
            for invalid in [false, true] {
                let result = with_val_map_source(key, |_| {
                    if invalid { Err(InvalidPayload("invalid image").into()) } else { Ok(None) }
                }, |fallback| {
                    assert_eq!(fallback, previous_key);
                    Ok(Some(JPEG.to_vec()))
                }).unwrap();
                assert_eq!(result.as_deref(), Some(JPEG));
            }
        }
        for key in [JETT, "game-icon-val", "lol-map-11", "val-map-page-future"] {
            with_val_map_source(key, |_| panic!("changed a non-map source"), |original| {
                assert_eq!(original, key);
                Ok(None)
            }).unwrap();
        }
    }

    #[test]
    fn verified_val_maps_reuse_legacy_and_canonical_cache_files() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let (folder, canonical) = cache.cache_path(SUNSET);
        fs::create_dir_all(&folder).unwrap();
        let old = folder.join("val-map-page-abyss.img");
        fs::write(&old, JPEG).unwrap();
        fs::write(&canonical, JPEG).unwrap();
        for key in [ABYSS, SUNSET] {
            assert_eq!(cache.cached(key).as_deref(), Some(JPEG));
            assert_eq!(cache.get_with(key, false, |_| panic!("offline used network")).as_deref(), Some(JPEG));
            assert_eq!(cache.get_with(key, true, |_| panic!("cached map used network")).as_deref(), Some(JPEG));
        }
        assert!(old.is_file());
        assert!(!cache.cache_path(ABYSS).1.exists());
    }

    #[test]
    fn a_val_map_source_failure_preserves_the_reason_without_throttling_other_assets() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let state = std::cell::Cell::new(None);
        let report = |phase, reason| state.set(Some((phase, reason)));
        assert!(cache.get_inner(ABYSS, true, |key| {
            with_val_map_source(key, |_| Err(Fault(Reason::Timeout).into()), |_| Err(Fault(Reason::NotFound).into()))
        }, &report).is_none());
        assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::Timeout))));
        assert!(cache.get_inner(ABYSS, true, |_| panic!("retried same map immediately"), &report).is_none());
        assert_eq!(state.get(), Some((Phase::Retry, Some(Reason::Timeout))));
        for other in [SUMMIT, JETT] {
            assert_eq!(cache.get_with(other, true, |_| Ok(Some(JPEG.to_vec()))).as_deref(), Some(JPEG));
        }

        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        assert!(cache.get_with(JETT, true, |_| Err(Fault(Reason::Network).into())).is_none());
        assert!(cache.get_with("game-icon-val", true, |_| panic!("old Riot cooldown not retained")).is_none());
        assert_eq!(cache.get_with(SUMMIT, true, |_| Ok(Some(JPEG.to_vec()))).as_deref(), Some(JPEG));
    }

    #[test]
    fn centered_raw_normalizes_client_base_and_chroma_parent_paths() {
        let root = "/plugins/rcp-be-lol-game-data/global/default/assets/";
        for (client_path, raw_path) in [
            ("ASSETS/Characters/Yasuo/Skins/Base/Images/yasuo_splash_centered_0.jpg",
             "characters/yasuo/skins/base/images/yasuo_splash_centered_0.jpg"),
            ("ASSETS/Characters/Yone/Skins/Skin35/Images/yone_splash_centered_35.jpg",
             "characters/yone/skins/skin35/images/yone_splash_centered_35.jpg"),
            ("characters/yone/skins/skin35/images/yone_splash_centered_35.jpg",
             "characters/yone/skins/skin35/images/yone_splash_centered_35.jpg"),
        ] {
            assert_eq!(
                cdragon_raw_path(&format!("{CDRAGON}{root}{client_path}")).unwrap(),
                format!("{root}{raw_path}")
            );
        }
    }

    #[test]
    fn lol_game_icon_does_not_reuse_old_share_banner() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let folder = home.path().join("artwork-cache/lol");
        fs::create_dir_all(&folder).unwrap();
        let stale = folder.join("game-icon-lol.img");
        fs::write(&stale, JPEG).unwrap();
        assert!(cache.get_with("game-icon-lol", false, |_| unreachable!()).is_none());
        assert!(cache.get_with("game-icon-lol", true, |_| Ok(Some(JPEG.to_vec()))).is_some());
        assert!(folder.join("game-icon-lol-square-v1.img").exists());
        assert_eq!(fs::read(stale).unwrap(), JPEG);
        assert!(game_icon_page("game-icon-lol").is_none());
    }

    const JETT_SPLASH: &str = "val-splash-ADD6443A-41BD-E414-F6AD-E58D267F4E95";
    const HUSH_SPLASH: &str = "val-splash-DDD5A15C-4FBE-42FA-3789-11A55CA5EE04";
    const VETO_SPLASH: &str = "val-splash-92EEEF5D-43B5-1D4A-8D03-B3927A09034B";
    const MIKS_SPLASH: &str = "val-splash-7C8A4701-4DE6-9355-B254-E09BC2A34B72";
    fn rgba_png_fixture() -> Vec<u8> {
        hex::decode(val_portrait_png::FIXTURE_RGBA).unwrap()
    }

    #[test]
    fn val_community_paths_are_pinned_and_only_for_known_splash_keys() {
        assert_eq!(VAL_COMMUNITY.portraits.len(), 30);
        assert_eq!(
            val_community_url(JETT_SPLASH).unwrap(),
            "https://explore.communitydragon.org/val/13.10.00.5893614/shootergame/content/ui/shared/icons/character/full_portraits/tx_character_fullportrait_wushu2.png"
        );
        assert_eq!(
            val_community_agent(HUSH_SPLASH),
            Some(("hush", "tx_character_fullportrait_hush.png"))
        );
        assert_eq!(
            val_community_agent(VETO_SPLASH),
            Some(("veto", "tx_character_fullportrait_pine.png"))
        );
        for (uuid, _) in VAL_COMMUNITY.portraits.values() {
            let key = format!("val-splash-{uuid}");
            assert!(accepted(&key) && val_community_url(&key).is_some(), "{uuid}");
        }
        for key in [
            JETT, "val-agent-miks", "val-map-page-abyss", "game-icon-val",
            "val-splash-FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
            "val-splash-../../characters.png", "lol-centered-Syndra",
        ] {
            assert!(val_community_url(key).is_none(), "{key}");
        }
    }

    #[test]
    fn val_community_poster_uses_existing_provider_on_error_or_invalid_image() {
        let png = rgba_png_fixture();
        assert_eq!(
            prefer_val_community_portrait(
                JETT_SPLASH,
                |_| Ok(Some(png.clone())),
                || panic!("verified PNG should prevent fallback"),
            ).unwrap().unwrap(),
            png,
        );
        for input in [
            Ok(Some(b"not an image".to_vec())),
            Ok(Some(png[..26].to_vec())), // Previous 26-byte RGBA header false positive.
            Ok(Some(png[..png.len() - 1].to_vec())),
            Ok(None),
            Err(Fault(Reason::Timeout).into()),
        ] {
            assert_eq!(
                prefer_val_community_portrait(HUSH_SPLASH, |_| input, || Ok(Some(JPEG.to_vec())))
                    .unwrap().unwrap(),
                JPEG,
            );
        }
        assert_eq!(
            prefer_val_community_portrait(JETT, |_| panic!("square avatar used CommunityDragon"),
                || Ok(Some(JPEG.to_vec()))).unwrap().unwrap(),
            JPEG,
        );
    }

    #[test]
    fn truncated_community_portrait_does_not_poison_the_cache() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let truncated = rgba_png_fixture()[..26].to_vec();
        assert_eq!(image_mime(&truncated), Some("image/png"));
        let state = std::cell::Cell::new(None);
        let report = |phase, reason| state.set(Some((phase, reason)));
        assert!(
            cache.get_inner(HUSH_SPLASH, true, |key| {
                prefer_val_community_portrait(key, |_| Ok(Some(truncated.clone())), || Ok(None))
            }, &report).is_none()
        );
        assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::InvalidImage))));
        assert!(!cache.cache_path(HUSH_SPLASH).1.exists());
        let served = cache.get_with(VETO_SPLASH, true, |key| {
            prefer_val_community_portrait(key, |_| Ok(Some(truncated)), || Ok(Some(JPEG.to_vec())))
        }).unwrap();
        assert_eq!(served, JPEG);
        assert_eq!(cache.get(VETO_SPLASH, false).unwrap(), JPEG);
    }

    #[test]
    fn community_portrait_retry_keeps_primary_failure_and_is_per_key() {
        for primary in [Reason::Dns, Reason::Timeout] {
            let home = tempfile::tempdir().unwrap();
            let cache = ArtworkCache::new(home.path());
            let state = std::cell::Cell::new(None);
            let report = |phase, reason| state.set(Some((phase, reason)));
            assert!(cache.get_inner(HUSH_SPLASH, true, |key| {
                prefer_val_community_portrait(key, |_| Err(Fault(primary).into()),
                    || Err(Fault(Reason::NotFound).into()))
            }, &report).is_none());
            assert_eq!(state.get(), Some((Phase::Failed, Some(primary))));
            assert!(cache.get_inner(HUSH_SPLASH, true, |_| panic!("retried failed portrait immediately"),
                &report).is_none());
            assert_eq!(state.get(), Some((Phase::Retry, Some(primary))));
            assert!(!cache.cache_path(HUSH_SPLASH).1.exists());

            let png = rgba_png_fixture();
            assert_eq!(cache.get_with(VETO_SPLASH, true, |key| {
                prefer_val_community_portrait(key, |_| Ok(Some(png.clone())), || unreachable!())
            }).unwrap(), png);
            assert_eq!(cache.get_with(JETT, true, |_| Ok(Some(JPEG.to_vec()))).unwrap(), JPEG);
        }

        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let state = std::cell::Cell::new(None);
        let report = |phase, reason| state.set(Some((phase, reason)));
        assert!(cache.get_inner(HUSH_SPLASH, true, |key|
            prefer_val_community_portrait(key, |_| Ok(None), || Err(Fault(Reason::NotFound).into())),
            &report).is_none());
        assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::NotFound))));
    }

    #[test]
    fn val_poster_switch_keeps_existing_and_legacy_offline_cache() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        assert!(cache.get_with(JETT_SPLASH, true, |_| Ok(Some(JPEG.to_vec()))).is_some());
        assert_eq!(cache.get(JETT_SPLASH, false).unwrap(), JPEG);
        assert!(cache.get_with("val-agent-miks", true, |_| Ok(Some(JPEG.to_vec()))).is_some());
        assert_eq!(cache.cached(MIKS_SPLASH).unwrap(), JPEG);
        assert_eq!(cache.get(MIKS_SPLASH, false).unwrap(), JPEG);
        assert_eq!(cache.get_with(MIKS_SPLASH, true, |_| panic!("legacy cache hit used network")).unwrap(), JPEG);
        assert!(!cache.cache_path(MIKS_SPLASH).1.exists(), "do not migrate or overwrite cache on read");
    }

    #[test]
    fn only_known_public_asset_keys() {
        assert!(accepted("lol-portrait-Syndra"));
        assert!(accepted("lol-centered-Syndra"));
        assert!(accepted("lol-centered-skin-134006"));
        assert!(accepted("lol-skin-134006"));
        assert!(accepted("lol-skin-777044"));
        assert!(accepted(JETT));
        assert!(accepted("val-agent-miks"));
        assert!(accepted("val-map-page-abyss"));
        assert!(accepted("game-icon-lol"));
        assert!(accepted("game-icon-val"));
        assert!(accepted("lol-badge-rift"));
        assert!(accepted("lol-badge-aram"));
        for invalid in [
            "lol-portrait-AnimalPC",
            "lol-map-03",
            "lol-badge-unknown",
            "val-map-../../foo",
            "lol-portrait-../Syndra",
            "https://example.com/picture",
            "lol-portrait-Syndra.png",
            "lol-skin-0",
            "lol-skin-0134006",
            "lol-skin-135006",
            "lol-skin-../../Syndra",
            "val-agent-../miks",
            "val-agent-Miks",
            "val-map-page-../abyss",
            "game-icon-unknown",
        ] {
            assert!(!accepted(invalid), "{invalid}");
        }
        assert_eq!(skin_id("lol-skin-134006"), Some(134006));
        assert_eq!(skin_id("lol-skin-777044"), Some(777044));
        assert_eq!(val_agent_slug("val-agent-miks"), Some("miks"));
        assert_eq!(val_map_slug("val-map-page-abyss"), Some("abyss"));
        assert_eq!(
            official_val_page_image(
                r#"<meta property="og:image" content="https://cmsassets.rgpub.io/sanity/images/a.png">"#
            ),
            Some("https://cmsassets.rgpub.io/sanity/images/a.png".to_owned())
        );
        assert!(!version("1.2./3"));
        assert!(version("16.23.1"));
        assert_eq!(image_mime(b"RIFFxxxxWEBP"), Some("image/webp"));
    }

    #[test]
    fn persistent_cache_and_offline_miss() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let key = "lol-badge-aram";
        assert!(cache
            .get_with(key, false, |_| panic!("offline invoked network"))
            .is_none());
        assert_eq!(
            cache
                .get_with(key, true, |_| Ok(Some(JPEG.to_vec())))
                .unwrap(),
            JPEG
        );
        let next_launch = ArtworkCache::new(home.path());
        assert_eq!(
            next_launch
                .get_with(key, false, |_| panic!("cached request used network"))
                .unwrap(),
            JPEG
        );
        let icon_home = tempfile::tempdir().unwrap();
        let icon_cache = ArtworkCache::new(icon_home.path());
        assert_eq!(
            icon_cache
                .get_with("game-icon-val", true, |_| Ok(Some(JPEG.to_vec())))
                .unwrap(),
            JPEG
        );
        assert!(icon_home
            .path()
            .join("artwork-cache/val/game-icon-val.img")
            .exists());
        assert!(!icon_home
            .path()
            .join("artwork-cache/lol/game-icon-val.img")
            .exists());
    }

    #[test]
    fn cache_eviction_respects_each_game_budget() {
        let dir = tempfile::tempdir().unwrap();
        let lol = dir.path().join("lol");
        let val = dir.path().join("val");
        std::fs::create_dir_all(&lol).unwrap();
        std::fs::create_dir_all(&val).unwrap();
        let old = lol.join("old.img");
        let new = lol.join("new.img");
        let val_file = val.join("kept.img");
        std::fs::write(&old, b"old").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&new, b"new").unwrap();
        std::fs::write(&val_file, b"val").unwrap();
        trim_cache_with_limit(&lol, 1, &lol.join("incoming.img"), 5).unwrap();
        assert!(!old.exists());
        assert!(new.exists());
        assert!(val_file.exists());
    }

    #[test]
    fn misses_are_deduplicated_and_network_errors_back_off() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let key = "lol-portrait-Syndra";
        assert!(cache.get_with(key, true, |_| Ok(None)).is_none());
        assert!(cache
            .get_with(key, true, |_| panic!("404 retried immediately"))
            .is_none());
        assert!(cache
            .get_with("lol-splash-Syndra", true, |_| anyhow::bail!("offline"))
            .is_none());
        assert!(cache
            .get_with("lol-portrait-Annie", true, |_| panic!(
                "provider not in cooldown"
            ))
            .is_none());
    }

    #[test]
    fn malformed_or_oversize_artwork_backoff_is_per_key() {
        for capped_body in [false, true] {
            let home = tempfile::tempdir().unwrap();
            let cache = ArtworkCache::new(home.path());
            let bad_key = "lol-portrait-Syndra";
            let state = std::cell::Cell::new(None);
            let report = |phase, reason| state.set(Some((phase, reason)));
            assert!(cache.get_inner(bad_key, true, |_| {
                if capped_body {
                    capped(&b"too large"[..], 2).map(Some)
                } else {
                    Ok(Some(b"not an image".to_vec()))
                }
            }, &report).is_none());
            assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::InvalidImage))));
            assert!(cache.get_inner(bad_key, true, |_| panic!("bad image was retried immediately"), &report).is_none());
            assert_eq!(state.get(), Some((Phase::Retry, Some(Reason::InvalidImage))));
            assert_eq!(cache.get_with("lol-portrait-Leona", true, |_| Ok(Some(JPEG.to_vec()))).unwrap(), JPEG);
        }
    }

    #[test]
    fn manifest_404_is_not_reported_as_a_missing_image() {
        let response = ureq::Response::new(404, "Not Found", "must never be exposed").unwrap();
        let error: anyhow::Error = ureq::Error::Status(404, response).into();
        assert_eq!(failure_reason(&error, Reason::Unavailable), Reason::NotFound);
        let error = metadata_fault(error, Reason::SkinMetadata);
        assert_eq!(failure_reason(&error, Reason::Unavailable), Reason::SkinMetadata);
        let error = metadata_fault(anyhow::anyhow!("bad version metadata"), Reason::VersionMetadata);
        assert_eq!(failure_reason(&error, Reason::Unavailable), Reason::VersionMetadata);
    }

    #[test]
    fn forbidden_pbe_artwork_with_missing_live_fallback_does_not_back_off_another_key() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let blocked = "lol-centered-skin-134006";
        let next = "lol-portrait-Leona";
        let state = std::cell::Cell::new(None);
        let report = |phase, reason| state.set(Some((phase, reason)));
        assert!(cache.get_inner(blocked, true, |_| first_available(
            || {
                let response = ureq::Response::new(403, "Forbidden", "must not be exposed").unwrap();
                Err(ureq::Error::Status(403, response).into())
            },
            || Ok(None), // Data source returned 404, which fetch_image represents as None.
        ), &report).is_none());
        assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::Forbidden))));
        assert!(cache.get_inner(blocked, true, |_| panic!("403 was not cached per-key"), &report).is_none());
        assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::Forbidden))));
        assert_eq!(cache.get_inner(next, true, |_| Ok(Some(JPEG.to_vec())), &report).unwrap(), JPEG);
        assert_eq!(state.get(), Some((Phase::Ready, None)));
    }

    #[test]
    fn a_forbidden_legacy_source_does_not_skip_a_working_later_provider() {
        let forbidden = || {
            let response = ureq::Response::new(403, "Forbidden", "never expose body").unwrap();
            ureq::Error::Status(403, response).into()
        };
        let mut previous = None;
        assert!(continue_after_forbidden::<Vec<u8>>(Err(forbidden()), &mut previous).unwrap().is_none());
        assert_eq!(finish_lookup(Some(JPEG), previous).unwrap().unwrap(), JPEG);
        let mut previous = None;
        assert!(continue_after_forbidden::<Vec<u8>>(Err(forbidden()), &mut previous).unwrap().is_none());
        assert_eq!(failure_reason(&finish_lookup::<&[u8]>(None, previous).unwrap_err(), Reason::Unavailable), Reason::Forbidden);
    }

    #[test]
    fn concurrent_metadata_is_shared_by_key_and_failed_reads_are_retryable() {
        use std::sync::mpsc;

        let shared = Arc::new(SharedMetadata::<i64, i64>::default());
        let (started, active) = mpsc::channel();
        let (release, blocked) = mpsc::channel();
        let wait = Duration::from_secs(5);
        let loader = shared.clone();
        let first = std::thread::spawn(move || {
            loader.load(238, || {
                started.send(()).unwrap();
                blocked.recv_timeout(wait).unwrap();
                Ok(Some(238031))
            }).unwrap().unwrap()
        });
        active.recv_timeout(wait).unwrap();

        let loader = shared.clone();
        let same = std::thread::spawn(move || loader.load(238, || panic!("duplicate champion fetch")).unwrap().unwrap());
        let (other_done, other_result) = mpsc::channel();
        let loader = shared.clone();
        let other = std::thread::spawn(move || {
            other_done.send(loader.load(804, || Ok(Some(804001))).unwrap().unwrap()).unwrap();
        });
        assert_eq!(*other_result.recv_timeout(wait).unwrap(), 804001);
        release.send(()).unwrap();
        other.join().unwrap();
        let (left, right) = (first.join().unwrap(), same.join().unwrap());
        assert!(Arc::ptr_eq(&left, &right));

        assert!(shared.load(60, || anyhow::bail!("temporary DNS failure")).is_err());
        let cap = shared.load(60, || capped(&b"metadata"[..], 2).map(|_| Some(60034))).unwrap_err();
        assert!(invalid_payload(&cap));
        assert!(shared.load(60, || Ok(None)).unwrap().is_none());
        assert_eq!(*shared.load(60, || Ok(Some(60034))).unwrap().unwrap(), 60034);
    }

    #[test]
    fn prioritized_artwork_fallback_does_not_negative_cache_transport_failure() {
        assert_eq!(first_available(
            || Ok(Some(JPEG.to_vec())),
            || panic!("stable artwork fetched before successful PBE"),
        ).unwrap().unwrap(), JPEG);
        assert_eq!(first_available(
            || Ok(None),
            || Ok(Some(JPEG.to_vec())),
        ).unwrap().unwrap(), JPEG);
        assert!(first_available::<Vec<u8>>(
            || anyhow::bail!("PBE timeout"),
            || Ok(None),
        ).is_err());
        assert!(first_available::<Vec<u8>>(|| Ok(None), || Ok(None)).unwrap().is_none());
    }

    #[test]
    fn catalog_payload_must_match_size_type_and_hash() {
        let mut fake = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
        fake.extend_from_slice(b"\0\0\0\x02\0\0\0\x02");
        let size = fake.len();
        let entry = (0, size, size, 0, hex::encode(Sha256::digest(&fake)));
        assert!(decode_entry(&entry, &fake).is_ok());
        fake[19] = 3;
        assert!(decode_entry(&entry, &fake).is_err());
        assert!(decode_entry(&entry, &fake[..size - 1]).is_err());
    }

    #[test]
    #[ignore = "makes requests to two official Riot CDNs"]
    fn live_sources_and_offline_restart() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        for (key, mime) in [
            ("lol-portrait-Syndra", "image/png"),
            ("lol-splash-Syndra", "image/jpeg"),
            (JETT, "image/png"),
            ("val-map-7EAECC1B-4337-BBF6-6AB9-04B8F06B3319", "image/png"),
        ] {
            assert_eq!(
                cache.get(key, true).as_deref().and_then(image_mime),
                Some(mime),
                "{key}"
            );
            assert_eq!(
                ArtworkCache::new(home.path())
                    .get(key, false)
                    .as_deref()
                    .and_then(image_mime),
                Some(mime),
                "{key} after restart"
            );
        }
    }
}
