//! Cache only predefined public artwork keys, independently of recordings and accounts.
pub mod queue;
mod tencent;
mod lol_maps;
mod skin_labels;
mod val_portrait_png;

use crate::artwork_status::{failure_reason, Details, Fault, Phase, Reason, Reporter, Source};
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

const MAX_IMAGE: usize = 12_000_000;
const IMAGE_TIMEOUT: Duration = Duration::from_secs(180);
const IMAGE_IDLE_TIMEOUT: Duration = Duration::from_secs(25);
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

// Only checked-in game identities can select a public asset; never interpolate recording values.
#[derive(Deserialize)]
struct ValModeIcon { path: String, size: u32 }
static VAL_MODE_ICONS: LazyLock<HashMap<String, ValModeIcon>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../ui/valorant-mode-icons.json")).expect("checked VAL mode icons")
});
fn val_mode_icon(key: &str) -> Option<&'static ValModeIcon> {
    VAL_MODE_ICONS.get(key.strip_prefix("val-mode-")?)
}
// The draft data does not establish a faction. This is the mode's representative
// portrait, never evidence that the player was blue or on the O team.
const VAL_DRAFT_ROBOT: &str = "val-robot-abilitydraft";
const VAL_DRAFT_ROBOT_PATH: &str = "gamemodes/abilitydraftarena/factions/textures/tx_ui_abilitydraft_portrait_blue-o.png";
fn client_square(key: &str) -> Option<(String, u32)> {
    if key == VAL_DRAFT_ROBOT {
        return Some((format!("{VAL_CDRAGON_HOST}/latest/shootergame/content/{VAL_DRAFT_ROBOT_PATH}"), 128));
    }
    val_mode_icon(key).map(|icon| (icon.url(), icon.size))
}
fn valid_client_square(bytes: &[u8], size: u32) -> bool {
    valid_game_icon(bytes, size) && bytes.ends_with(b"\0\0\0\0IEND\xae\x42\x60\x82")
}
impl ValModeIcon {
    fn url(&self) -> String {
        format!("{VAL_CDRAGON_HOST}/latest/shootergame/content/ui/{}", self.path)
    }

}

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

const VAL_GAME_ICON: &str = "https://cmsassets.rgpub.io/sanity/images/dsfx7636/news/cbf4460132cdfeb2a97fad5f9dd25ba0bc058f76-128x128.png?accountingTag=VAL";

fn game_icon(key: &str) -> Option<(&'static str, u32)> {
    match key {
        "game-icon-lol" => Some((LOL_GAME_ICON, 104)),
        "game-icon-val" => Some((VAL_GAME_ICON, 128)),
        _ => None,
    }
}

fn valid_game_icon(bytes: &[u8], size: u32) -> bool {
    image_mime(bytes) == Some("image/png")
        && bytes.get(16..20) == Some(size.to_be_bytes().as_slice())
        && bytes.get(20..24) == Some(size.to_be_bytes().as_slice())
}

fn artwork_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format().ok()?.into_dimensions().ok()
}

// The new provider only sees exact portrait paths checked in with the application.
fn val_community_agent(key: &str) -> Option<(&'static str, &'static str)> {
    val_community_identity(key.strip_prefix("val-splash-")?)
}

fn val_community_identity(uuid: &str) -> Option<(&'static str, &'static str)> {
    VAL_COMMUNITY.portraits.iter().find_map(|(slug, (id, file))| {
        (uuid == id).then_some((slug.as_str(), file.as_str()))
    })
}

fn tencent_val_avatar(key: &str) -> Option<String> {
    let (slug, _) = val_community_identity(key.strip_prefix("val-portrait-")?)?;
    tencent::val_avatar(slug)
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

fn prefer_val_community_portrait<T: AsRef<[u8]>>(
    key: &str,
    get_png: impl FnOnce(&str) -> Result<Option<T>>,
    fallback: impl FnOnce() -> Result<Option<T>>,
) -> Result<Option<T>> {
    let Some(url) = val_community_url(key) else { return fallback() };
    first_available(
        || {
            let Some(bytes) = get_png(&url)? else { return Ok(None) };
            ensure!(val_portrait_png::valid(bytes.as_ref()), InvalidPayload("invalid CommunityDragon VAL portrait PNG"));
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

pub fn is_accepted(key: &str) -> bool {
    if let Some(code) = key.strip_prefix("lol-centered-") {
        return centered_skin_id(key).is_some()
            || CHAMPION_BASES.values().any(|name| name.eq_ignore_ascii_case(code));
    }
    accepted(key)
}

fn accepted(key: &str) -> bool {
    key.len() < 80
        && (VAL.assets.contains_key(key)
            || val_community_agent(key).is_some()
            || lol_maps::source(key).is_some()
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
            || key == VAL_DRAFT_ROBOT || val_mode_icon(key).is_some()
            || game_icon(key).is_some()
            || tencent_val_avatar(key).is_some()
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
    // Offline lookups never wait on or start a network request.
    fn ready(&self, key: K) -> Option<Arc<T>> {
        self.entries.lock().ok()?.get(&key)?.get()?.as_ref().ok()?.clone()
    }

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

fn with_val_map_source<T>(
    key: &str,
    community: impl FnOnce(&ValMapImage) -> Result<Option<T>>,
    previous: impl FnOnce(&str) -> Result<Option<T>>,
) -> Result<Option<T>> {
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
    images: ureq::Agent,
    lol: Provider,
    val: Provider,
    versions: SharedMetadata<(), String>,
    skins: SharedMetadata<i64, SkinIndex>,
    tencent_skins: SharedMetadata<i64, tencent::SkinIndex>,
    zh_labels: SharedMetadata<i64, HashMap<i64, String>>,
}

impl ArtworkCache {
    pub fn new(home: &Path) -> Self {
        Self {
            root: home.join("artwork-cache"),
            client: ureq::AgentBuilder::new()
                .redirects(0)
                .try_proxy_from_env(true)
                .timeout_connect(Duration::from_secs(12))
                .timeout_read(Duration::from_secs(25))
                .timeout(Duration::from_secs(45))
                .build(),
            images: ureq::AgentBuilder::new().redirects(0).try_proxy_from_env(true)
                .timeout_connect(Duration::from_secs(8)).timeout_read(IMAGE_IDLE_TIMEOUT)
                .timeout_write(IMAGE_IDLE_TIMEOUT).max_idle_connections(0).build(),
            lol: Provider::default(),
            val: Provider::default(),
            versions: SharedMetadata::default(),
            skins: SharedMetadata::default(),
            tencent_skins: SharedMetadata::default(),
            zh_labels: SharedMetadata::default(),
        }
    }

    fn cache_path(&self, key: &str) -> (PathBuf, PathBuf) {
        let folder = self.root.join(if is_val_key(key) { "val" } else { "lol" });
        // Keep the public key stable, but never reuse the old LoL share banner.
        let cache_key = match key {
            "game-icon-lol" => "game-icon-lol-square-v1",
            "game-icon-val" => "game-icon-val-square-v1",
            _ => key,
        };
        let file = folder.join(format!("{cache_key}.img"));
        (folder, file)
    }

    fn cached_artwork(&self, key: &str, folder: &Path, path: &Path) -> Option<Vec<u8>> {
        if let Some((_, size)) = client_square(key) {
            return read_cached(folder, path).filter(|bytes| valid_client_square(bytes, size));
        }
        if let Some((_, size)) = game_icon(key) {
            return read_cached(folder, path).filter(|bytes| valid_game_icon(bytes, size));
        }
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
        self.get_reported(key, online, false, &|_, _, _| {})
    }

    fn get_reported(&self, key: &str, online: bool, force: bool, report: &Reporter<'_>) -> Option<Vec<u8>> {
        self.get_checked_inner(key, online, force, |key| self.download_with_val_maps(key, report), report)
    }

    #[cfg(test)]
    fn get_with(
        &self,
        key: &str,
        online: bool,
        fetch: impl FnOnce(&str) -> Result<Option<Vec<u8>>>,
    ) -> Option<Vec<u8>> {
        self.get_inner(key, online, false, fetch, &|_, _, _| {})
    }

    #[cfg(test)]
    fn get_inner(
        &self,
        key: &str,
        online: bool,
        force: bool,
        fetch: impl FnOnce(&str) -> Result<Option<Vec<u8>>>,
        report: &Reporter<'_>,
    ) -> Option<Vec<u8>> {
        self.get_checked_inner(key, online, force, |key| fetch(key)?.map(DecodedImage::new).transpose(), report)
    }

    fn get_checked_inner(
        &self,
        key: &str,
        online: bool,
        force: bool,
        fetch: impl FnOnce(&str) -> Result<Option<DecodedImage>>,
        report: &Reporter<'_>,
    ) -> Option<Vec<u8>> {
        if !accepted(key) {
            report(Phase::Failed, Some(Reason::Unavailable), Details::default());
            return None;
        }
        let (folder, path) = self.cache_path(key);
        if !force || !online {
            if let Some(bytes) = self.cached_artwork(key, &folder, &path) {
                report(Phase::Ready, None, Details::source(Source::LocalCache));
                return Some(bytes);
            }
        }
        if !online {
            report(Phase::Failed, Some(Reason::OfflineCacheMiss), Details::default());
            return None;
        }
        let provider = if is_val_key(key) { &self.val } else { &self.lol };
        if !force {
            let mut retry = provider.retry.lock().ok()?;
            let now = Instant::now();
            retry.deferred.retain(|_, (until, _)| *until > now);
            if let Some(&(_, cause)) = retry.deferred.get(key) {
                let phase = if matches!(cause, Reason::NotFound | Reason::Forbidden) {
                    Phase::Failed
                } else {
                    Phase::Retry
                };
                report(phase, Some(cause), Details::default());
                return None;
            }
        }
        // One flight per artwork key is admitted by the queue. No game-wide lock owns I/O.
        let (delay, reason) = match fetch(key) {
            Ok(Some(image)) => {
                let bytes = image.into_bytes();
                if let Ok(_write) = provider.disk.lock() {
                    let _ = write_image(&path, &bytes, &folder);
                }
                provider.retry.lock().ok()?.deferred.remove(key);
                report(Phase::Ready, None, Details::default());
                return Some(bytes);
            }
            Ok(None) => (MISSING, Reason::NotFound),
            Err(error) => {
                let reason = failure_reason(&error, if invalid_payload(&error) { Reason::InvalidImage } else { Reason::Unavailable });
                (if matches!(reason, Reason::Forbidden | Reason::NotFound) { MISSING } else { RETRY }, reason)
            }
        };
        provider.retry.lock().ok()?.deferred.insert(key.to_owned(), (Instant::now() + delay, reason));
        report(Phase::Failed, Some(reason), Details::default());
        None
    }

    fn download(&self, key: &str, report: &Reporter<'_>) -> Result<Option<DecodedImage>> {
        if let Some((url, size)) = client_square(key) {
            return self.fetch_image_checked(&url, report, |_, bytes| {
                ensure!(valid_client_square(bytes, size), InvalidPayload("invalid VAL square artwork"));
                Ok(())
            });
        }
        if let Some(hero) = key.strip_prefix("lol-portrait-") {
            return first_available(|| self.download_tencent_avatar_lol(hero, report),
                || self.download_existing(key, report));
        }
        if let Some(url) = tencent_val_avatar(key) {
            return first_available(|| self.fetch_tencent_avatar(&url, report),
                || if VAL.assets.contains_key(key) { self.download_existing(key, report) } else { Ok(None) });
        }
        let previous = || prefer_val_community_portrait(key, |url| self.fetch_image_checked(url, report, |_, bytes| {
            ensure!(val_portrait_png::valid(bytes), InvalidPayload("invalid CommunityDragon VAL portrait PNG"));
            Ok(())
        }), || self.download_existing(key, report));
        let Some(url) = val_community_agent(key).and_then(|(slug, _)| tencent::val_poster(slug)) else {
            return previous();
        };
        first_available(|| self.fetch_image_reported(&url, report), previous)
    }

    fn fetch_tencent_avatar(&self, url: &str, report: &Reporter<'_>) -> Result<Option<DecodedImage>> {
        self.fetch_image_checked(url, report, |_, bytes| {
            ensure!(artwork_dimensions(bytes).is_some_and(|(w,h)| w == h && (16..=2048).contains(&w)),
                InvalidPayload("invalid Tencent square avatar"));
            Ok(())
        })
    }

    fn download_tencent_avatar_lol(&self, hero: &str, report: &Reporter<'_>) -> Result<Option<DecodedImage>> {
        let Some(champion) = CHAMPION_BASES.iter().find(|(_, name)| name.eq_ignore_ascii_case(hero)).map(|(&id, _)| id) else {
            return Ok(None);
        };
        let index = self.tencent_skin_index(champion, report)?;
        let Some(url) = index.avatar() else {
            report(Phase::Metadata, Some(Reason::SkinMetadata), Details::source(Source::Tencent));
            return Err(Fault(Reason::SkinMetadata).into());
        };
        self.fetch_tencent_avatar(url, report)
    }

    fn download_existing(&self, key: &str, report: &Reporter<'_>) -> Result<Option<DecodedImage>> {
        let fetch_image = |url: &str| self.fetch_image_reported(url, report);
        if let Some(entry) = VAL.assets.get(key) {
            let (start, packed, _, _, _) = *entry;
            ensure!((1..=MAX_IMAGE).contains(&packed), "catalog compressed size");
            let end = start
                .checked_add(packed as u64 - 1)
                .context("invalid catalog offset")?;
            ensure!(end < VAL.size, "catalog range outside file");
            let source = Source::Riot;
            report(Phase::Download, None, Details::source(source));
            let result = (|| {
                let part = self.images.get(VAL_CATALOG)
                    .set("Range", &format!("bytes={start}-{end}"))
                    .set("Accept-Encoding", "identity").call()?;
                let expected = format!("bytes {start}-{end}/{}", VAL.size);
                ensure!(part.status() == 206 && part.header("Content-Range") == Some(expected.as_str())
                    && part.header("Content-Encoding").is_none_or(|v| v.eq_ignore_ascii_case("identity")),
                    InvalidPayload("Riot CDN did not return the exact catalog slice"));
                let data = read_image_response(part, packed, source, report)?;
                let bytes = decode_entry(entry, &data).context(InvalidPayload("invalid Riot catalog artwork"))?;
                Ok(Some(DecodedImage::new(bytes)?))
            })();
            report_source_result(&result, source, report);
            return result;
        }

        // The public catalog is updated manually and can lag new agents. Use
        // the official agent page as a bounded fallback so a clean release
        // still shows newer agents (for example Miks, Waylay, and Veto).
        if let Some((url, size)) = game_icon(key) {
            return self.fetch_image_checked(url, report, |_, bytes| {
                ensure!(valid_game_icon(bytes, size), InvalidPayload("invalid Riot game icon PNG"));
                Ok(())
            });
        }
        if let Some(slug) =
            val_agent_slug(key).or_else(|| val_community_agent(key).map(|(slug, _)| slug))
        {
            report(Phase::Metadata, None, Details::source(Source::Riot));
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
            report(Phase::Metadata, None, Details::source(Source::Riot));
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

        if let Some(url) = lol_maps::source(key) {
            return fetch_image(url);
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
        } else if key.starts_with("lol-centered-") {
            return self.download_centered_lol(key, report);
        } else if let Some(hero) = key.strip_prefix("lol-splash-") {
            if let Some((champion, _)) = CHAMPION_BASES
                .iter()
                .find(|(_, code)| code.eq_ignore_ascii_case(hero))
            {
                let base = champion * 1000;
                report(Phase::Metadata, None, Details::default());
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
            report(Phase::Metadata, None, Details::default());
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
            report(Phase::Metadata, None, Details::source(Source::DataDragon));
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

    fn download_with_val_maps(&self, key: &str, report: &Reporter<'_>) -> Result<Option<DecodedImage>> {
        let previous = || with_val_map_source(
            key,
            |image| {
                let url = image.url().context(InvalidPayload("invalid VALORANT map asset path"))?;
                self.fetch_image_checked(&url, report, |content_type, bytes| {
                    ensure!(content_type.and_then(|v| v.split(';').next())
                        .is_some_and(|v| v.trim().eq_ignore_ascii_case("image/png")),
                        InvalidPayload("wrong VALORANT map image content type"));
                    ensure!(image.valid_png(bytes), InvalidPayload("invalid VALORANT map PNG"));
                    Ok(())
                })
            },
            |key| self.download(key, report),
        );
        let Some(url) = VAL_MAP_ART.maps.get(key)
            .and_then(|map| tencent::val_map(&map.asset, map.legacy_key.as_deref())) else {
            return previous();
        };
        first_available(|| self.fetch_image_reported(&url, report), previous)
    }

    fn public_response(&self, url: &str) -> Result<Option<ureq::Response>> {
        match self.client.get(url).call() {
            Ok(response) if response.status() == 200 => Ok(Some(response)),
            Err(ureq::Error::Status(404 | 410, _)) => Ok(None),
            Err(error) => Err(error.into()),
            Ok(_) => anyhow::bail!("unexpected public artwork response"),
        }
    }

    fn fetch_image_reported(&self, url: &str, report: &Reporter<'_>) -> Result<Option<DecodedImage>> {
        self.fetch_image_checked(url, report, |_, _| Ok(()))
    }

    fn fetch_image_checked(&self, url: &str, report: &Reporter<'_>,
        validate: impl FnOnce(Option<&str>, &[u8]) -> Result<()>,
    ) -> Result<Option<DecodedImage>> {
        let source = artwork_source(url);
        report(Phase::Download, None, Details::source(source));
        let result = (|| {
            let response = match self.images.get(url).set("Accept-Encoding", "identity").call() {
                Ok(response) if response.status() == 200 => response,
                Err(ureq::Error::Status(404 | 410, _)) => return Ok(None),
                Err(error) => return Err(error.into()),
                Ok(_) => return Err(Fault(Reason::Upstream).into()),
            };
            let content_type = response.header("Content-Type").map(str::to_owned);
            let bytes = read_image_response(response, MAX_IMAGE, source, report)?;
            validate(content_type.as_deref(), &bytes)?;
            Ok(Some(DecodedImage::new(bytes)?))
        })();
        report_source_result(&result, source, report);
        result
    }

    fn tencent_skin_index(&self, champion: i64, report: &Reporter<'_>)
        -> Result<Arc<tencent::SkinIndex>> {
        let details = Details::source(Source::Tencent);
        report(Phase::Metadata, None, details);
        let result = self.tencent_skins.load(champion, || {
            let response = self.public_response(&tencent::metadata_url(champion))?
                .ok_or(Fault(Reason::SkinMetadata))?;
            Ok(Some(tencent::SkinIndex::parse(&capped(response.into_reader(), 1_000_000)?, champion)?))
        }).map_err(|error| metadata_fault(error, Reason::SkinMetadata))
            .and_then(|index| index.ok_or_else(|| Fault(Reason::SkinMetadata).into()));
        if let Err(error) = &result {
            report(Phase::Metadata, Some(failure_reason(error, Reason::SkinMetadata)), details);
        }
        result
    }

    fn download_centered_lol(&self, key: &str, report: &Reporter<'_>) -> Result<Option<DecodedImage>> {
        let (champion_id, requested) = if let Some(id) = centered_skin_id(key) {
            (id / 1000, Some(id))
        } else {
            let code = key.strip_prefix("lol-centered-").context("invalid centered artwork key")?;
            let id = CHAMPION_BASES.iter().find(|(_, name)| name.eq_ignore_ascii_case(code))
                .map(|(&id, _)| id).context("unknown centered champion")?;
            (id, None)
        };
        let champion = CHAMPION_BASES.get(&champion_id).context("unknown centered champion")?.to_ascii_lowercase();
        let mut uncertain = None;
        let tencent = best_effort(self.tencent_skin_index(champion_id, report).map(Some), &mut uncertain);
        let target = tencent.as_deref().and_then(|index| index.target(requested));
        if let Some((_, Some(url))) = target {
            let image = self.fetch_image_checked(url, report, |_, bytes| {
                ensure!(artwork_dimensions(bytes).is_some_and(|(w,h)| w > h),
                    InvalidPayload("invalid Tencent centered splash"));
                Ok(())
            });
            if let Some(image) = best_effort(image, &mut uncertain) { return Ok(Some(image)); }
        } else if tencent.is_some() {
            report(Phase::Metadata, Some(Reason::SkinMetadata), Details::source(Source::Tencent));
        }
        let details = Details::source(Source::CommunityDragon);
        report(Phase::Metadata, None, details);
        let community = self.skin_index(champion_id);
        if let Err(error) = &community {
            report(Phase::Metadata, Some(failure_reason(error, Reason::SkinMetadata)), details);
        }
        let index = best_effort(community, &mut uncertain);
        let parent = target.map(|(id, _)| id)
            .or_else(|| requested.and_then(|id| index.as_deref()?.bases.get(&id).copied()))
            .or_else(|| requested.is_none().then_some(champion_id * 1000));
        let Some(parent) = parent.filter(|id| id / 1000 == champion_id) else {
            report(Phase::Metadata, Some(Reason::SkinMetadata), details);
            return finish_lookup(None, uncertain.or_else(|| Some(Fault(Reason::SkinMetadata).into())));
        };
        let number = parent - champion_id * 1000;
        let folder = if number == 0 { "base".to_owned() } else { format!("skin{number}") };
        let directory = format!("/plugins/rcp-be-lol-game-data/global/default/assets/characters/{champion}/skins/{folder}/images/");
        let stem = format!("{champion}_splash_centered_{number}");
        let indexed_path = index.as_deref().and_then(|index| index.paths.get(&parent))
            .and_then(|url| cdragon_raw_path(url)).filter(|path| {
                path.strip_prefix(&directory).and_then(|filename| filename.strip_prefix(&stem)).is_some_and(|tail| {
                    tail.starts_with('.') && tail.ends_with(".jpg") &&
                        tail.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_'))
                })
            });
        let path = indexed_path.unwrap_or_else(|| format!("{directory}{stem}.jpg"));
        let image = first_available(
            || self.fetch_image_reported(&format!("{CDRAGON_PBE}{path}"), report),
            || self.fetch_image_reported(&format!("{CDRAGON}{path}"), report),
        );
        let result = best_effort(image, &mut uncertain);
        finish_lookup(result, uncertain)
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

mod decoded_image {
    use super::*;
    use image::{ImageFormat, ImageReader, Limits};

    pub(super) struct DecodedImage(Vec<u8>);
    impl DecodedImage {
        pub(super) fn new(bytes: Vec<u8>) -> Result<Self> {
            ensure!(bytes.len() <= MAX_IMAGE, Fault(Reason::TooLarge));
            let format = match image_mime(&bytes) {
                Some("image/jpeg") => ImageFormat::Jpeg,
                Some("image/png") => ImageFormat::Png,
                Some("image/webp") => ImageFormat::WebP,
                _ => return Err(InvalidPayload("unsupported artwork format").into()),
            };
            let reader = || ImageReader::with_format(std::io::Cursor::new(&bytes), format);
            let (width, height) = reader().into_dimensions().context(InvalidPayload("invalid image dimensions"))?;
            ensure!((1..=8192).contains(&width) && (1..=8192).contains(&height)
                && u64::from(width) * u64::from(height) <= 16_777_216, Fault(Reason::TooLarge));
            let mut reader = reader();
            let mut limits = Limits::default();
            limits.max_image_width = Some(8192);
            limits.max_image_height = Some(8192);
            limits.max_alloc = Some(128 * 1024 * 1024);
            reader.limits(limits);
            reader.decode().context(InvalidPayload("image decoding failed"))?;
            Ok(Self(bytes))
        }
        pub(super) fn into_bytes(self) -> Vec<u8> { self.0 }
    }
    impl AsRef<[u8]> for DecodedImage { fn as_ref(&self) -> &[u8] { &self.0 } }
}
use decoded_image::DecodedImage;

fn artwork_source(url: &str) -> Source {
    let host = url.strip_prefix("https://").and_then(|rest| rest.split('/').next()).unwrap_or_default();
    match host {
        "game.gtimg.cn" | "game.gtimg.com" | "val.qq.com" | "api.val.qq.com" => Source::Tencent,
        "raw.communitydragon.org" | "cdn.communitydragon.org" | "explore.communitydragon.org" => Source::CommunityDragon,
        "ddragon.leagueoflegends.com" => Source::DataDragon,
        _ => Source::Riot,
    }
}

fn report_source_result<T>(result: &Result<Option<T>>, source: Source, report: &Reporter<'_>) {
    let reason = match result {
        Ok(Some(_)) => return,
        Ok(None) => Reason::NotFound,
        Err(error) => failure_reason(error, if invalid_payload(error) { Reason::InvalidImage } else { Reason::Unavailable }),
    };
    report(Phase::Download, Some(reason), Details::source(source));
}

fn read_image_response(response: ureq::Response, limit: usize, source: Source, report: &Reporter<'_>) -> Result<Vec<u8>> {
    let total = (response.header("Transfer-Encoding").is_none()
        && response.header("Content-Encoding").is_none_or(|v| v.eq_ignore_ascii_case("identity")))
        .then(|| response.header("Content-Length").and_then(|v| v.parse::<u64>().ok())).flatten();
    let mut input = response.into_reader();
    ensure!(total.is_none_or(|bytes| bytes <= limit as u64), Fault(Reason::TooLarge));
    let mut bytes = Vec::with_capacity(total.unwrap_or(0) as usize);
    let mut buf = [0; 32 * 1024];
    let started = Instant::now();
    let mut last = started;
    let progress = |received| report(Phase::Download, None, Details {
        source: Some(source), downloaded_bytes: Some(received), total_bytes: total, ..Details::default()
    });
    progress(0);
    loop {
        let found = input.read(&mut buf)?;
        ensure!(started.elapsed() < IMAGE_TIMEOUT, Fault(Reason::Timeout));
        if found == 0 { break; }
        ensure!(bytes.len() + found <= limit, Fault(Reason::TooLarge));
        bytes.extend_from_slice(&buf[..found]);
        if last.elapsed() >= Duration::from_millis(100) {
            progress(bytes.len() as u64);
            last = Instant::now();
        }
    }
    if total.is_some_and(|size| size != bytes.len() as u64) {
        return Err(std::io::Error::from(std::io::ErrorKind::UnexpectedEof).into());
    }
    progress(bytes.len() as u64);
    Ok(bytes)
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

    const JPEG: &[u8] = include_bytes!("artwork/fixtures/test-2px.jpeg.fixture");
    const JETT: &str = "val-portrait-ADD6443A-41BD-E414-F6AD-E58D267F4E95";

    const ABYSS: &str = "val-map-224B0A95-48B9-F703-1BD8-67ACA101A61F";
    const SUMMIT: &str = "val-map-756DA597-416B-C0F2-F47B-AFBDF28670BC";
    const SUNSET: &str = "val-map-92584FBE-486A-B1B2-9FAA-39B0F486B498";

    #[test]
    fn val_mode_icons_only_accept_curated_paths_and_complete_size_matched_pngs() {
        let base = format!("{VAL_CDRAGON_HOST}/latest/shootergame/content/ui/");
        for id in VAL_MODE_ICONS.keys() {
            let key = format!("val-mode-{id}");
            let icon = val_mode_icon(&key).unwrap();
            assert!(is_accepted(&key) && is_val_key(&key));
            let (folder, name) = icon.path.rsplit_once('/').unwrap();
            assert!(matches!(folder, "shared/icons/modes" | "textures/icons/gamemodes"));
            assert!(name.strip_suffix(".png").unwrap().bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'));
            assert!(icon.url().starts_with(&base));
        }
        assert!(val_mode_icon("val-mode-shootingrange").unwrap().path.ends_with("/ui_icon_modes_bot.png"));
        let draft = val_mode_icon("val-mode-abilitydraftarena").unwrap();
        assert!(draft.path.ends_with("/tx_ui_icon_gamemode_abilitydraft.png"));
        assert!(!valid_client_square(JPEG, draft.size));
        let robot = client_square(VAL_DRAFT_ROBOT).unwrap();
        assert_eq!(robot.1, 128);
        assert!(robot.0.ends_with("/shootergame/content/gamemodes/abilitydraftarena/factions/textures/tx_ui_abilitydraft_portrait_blue-o.png"));
        assert!(is_accepted(VAL_DRAFT_ROBOT) && is_val_key(VAL_DRAFT_ROBOT));
        assert!(!is_accepted("val-robot-abilitydraft-blue-x"));
        assert!(client_square("val-robot-../range").is_none());
        for key in ["val-mode-../xxx", "val-mode-unknown", "val-mode-RangeV2", "val-mode-AbilityDraftAgent"] {
            assert!(!is_accepted(key));
        }
        let cache_root = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(cache_root.path());
        let key = "val-mode-abilitydraftarena";
        assert!(cache.get_with(key, false, |_| panic!("unexpected network access in cache-only mode")).is_none());
    }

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
                Ok(None::<Vec<u8>>)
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
        let report = |phase, reason, _| state.set(Some((phase, reason)));
        assert!(cache.get_inner(ABYSS, true, false, |key| {
            with_val_map_source(key, |_| Err(Fault(Reason::Timeout).into()), |_| Err(Fault(Reason::NotFound).into()))
        }, &report).is_none());
        assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::Timeout))));
        assert!(cache.get_inner(ABYSS, true, false, |_| panic!("retried same map immediately"), &report).is_none());
        assert_eq!(state.get(), Some((Phase::Retry, Some(Reason::Timeout))));
        for other in [SUMMIT, JETT] {
            assert_eq!(cache.get_with(other, true, |_| Ok(Some(JPEG.to_vec()))).as_deref(), Some(JPEG));
        }

        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        assert!(cache.get_with(JETT, true, |_| Err(Fault(Reason::Network).into())).is_none());
        assert_eq!(cache.get_with("game-icon-val", true, |_| Ok(Some(JPEG.to_vec()))).as_deref(), Some(JPEG));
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
    fn riot_icons_use_scoped_correctly_sized_cache_only() {
        for (key, size) in [("game-icon-lol", 104), ("game-icon-val", 128)] {
            assert_eq!(game_icon(key).map(|(url, size)| (artwork_source(url), size)), Some((Source::Riot, size)));
            let temp = tempfile::tempdir().unwrap();
            let cache = ArtworkCache::new(temp.path());
            let (folder, path) = cache.cache_path(key);
            fs::create_dir_all(&folder).unwrap();
            let stale = folder.join(format!("{key}.img"));
            fs::write(&stale, JPEG).unwrap();
            assert!(cache.cached(key).is_none());
            fs::write(&path, JPEG).unwrap();
            assert!(cache.cached(key).is_none());
            let mut png = std::io::Cursor::new(Vec::new());
            image::DynamicImage::new_rgba8(size, size).write_to(&mut png, image::ImageFormat::Png).unwrap();
            let png = png.into_inner();
            assert!(valid_game_icon(&png, size));
            assert!(!valid_game_icon(&png, size + 1));
            fs::write(&path, &png).unwrap();
            assert_eq!(cache.cached(key).as_deref(), Some(png.as_slice()));
            assert_eq!(fs::read(&stale).unwrap(), JPEG);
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
        assert_eq!(game_icon("game-icon-lol"), Some((LOL_GAME_ICON, 104)));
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
        let report = |phase, reason, _| state.set(Some((phase, reason)));
        assert!(
            cache.get_inner(HUSH_SPLASH, true, false, |key| {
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
            let report = |phase, reason, _| state.set(Some((phase, reason)));
            assert!(cache.get_inner(HUSH_SPLASH, true, false, |key| {
                prefer_val_community_portrait(key, |_| Err(Fault(primary).into()),
                    || Err(Fault(Reason::NotFound).into()))
            }, &report).is_none());
            assert_eq!(state.get(), Some((Phase::Failed, Some(primary))));
            assert!(cache.get_inner(HUSH_SPLASH, true, false, |_| panic!("retried failed portrait immediately"),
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
        let report = |phase, reason, _| state.set(Some((phase, reason)));
        assert!(cache.get_inner(HUSH_SPLASH, true, false, |key|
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
            .join("artwork-cache/val/game-icon-val-square-v1.img")
            .exists());
        assert!(!icon_home
            .path()
            .join("artwork-cache/lol/game-icon-val-square-v1.img")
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
    fn streamed_byte_totals_and_socket_stalls_are_real() {
        for (body, expected, stall) in [
            ("Content-Length: 3\r\n\r\nabc", Some(3), false),
            ("Connection: close\r\n\r\nabc", None, false),
            ("Content-Length: 5\r\n\r\nabc", Some(5), true),
        ] {
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let addr = listener.local_addr().unwrap();
            let (stop, wait) = std::sync::mpsc::channel();
            let server = std::thread::spawn(move || {
                let (mut peer, _) = listener.accept().unwrap();
                peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut reader = std::io::BufReader::new(&mut peer);
                loop {
                    let mut line = String::new();
                    assert_ne!(std::io::BufRead::read_line(&mut reader, &mut line).unwrap(), 0);
                    if line == "\r\n" { break; }
                }
                write!(peer, "HTTP/1.1 200 OK\r\n{body}").unwrap();
                if stall { wait.recv_timeout(Duration::from_secs(3)).unwrap(); }
            });
            let agent = ureq::AgentBuilder::new().try_proxy_from_env(false)
                .timeout_read(Duration::from_millis(200)).max_idle_connections(0).build();
            let response = agent.get(&format!("http://{addr}/test")).call().unwrap();
            let progress = std::cell::RefCell::new(Vec::new());
            let result = read_image_response(response, MAX_IMAGE, Source::Tencent, &|_, _, details| {
                progress.borrow_mut().push(details);
            });
            if stall {
                stop.send(()).unwrap();
                assert_eq!(failure_reason(&result.unwrap_err(), Reason::Unavailable), Reason::Timeout);
            } else {
                assert_eq!(result.unwrap(), b"abc");
                assert_eq!(progress.borrow().last().unwrap().downloaded_bytes, Some(3));
            }
            assert_eq!(progress.borrow().first().unwrap().total_bytes, expected);
            server.join().unwrap();
        }
    }

    #[test]
    fn invalid_image_cannot_replace_existing_file_and_same_key_can_fall_back() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(dir.path());
        let key = "lol-centered-Yone";
        let bad = b"\xff\xd8\xff42\xff\xd9";
        let preferred = std::env::var_os("MOMENT_TEST_ART_SAMPLE")
            .map(|path| std::fs::read(path).unwrap()).unwrap_or_else(|| JPEG.to_vec());
        let report = |_, _, _| {};
        assert!(cache.get_inner(key, true, false, |_| Ok(Some(bad.to_vec())), &report).is_none());
        assert!(!cache.cache_path(key).1.exists());
        assert_eq!(cache.get_checked_inner(key, true, true, |_| first_available(
            || DecodedImage::new(bad.to_vec()).map(Some),
            || DecodedImage::new(preferred.clone()).map(Some),
        ), &report), Some(preferred.clone()));
        assert!(cache.get_inner(key, true, true, |_| Ok(Some(bad.to_vec())), &report).is_none());
        drop(cache);
        assert_eq!(ArtworkCache::new(dir.path()).get(key, false), Some(preferred));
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
        assert_eq!(cache.get_with("lol-portrait-Annie", true, |_| Ok(Some(JPEG.to_vec()))).as_deref(), Some(JPEG));
    }

    #[test]
    fn malformed_or_oversize_artwork_backoff_is_per_key() {
        for capped_body in [false, true] {
            let home = tempfile::tempdir().unwrap();
            let cache = ArtworkCache::new(home.path());
            let bad_key = "lol-portrait-Syndra";
            let state = std::cell::Cell::new(None);
            let report = |phase, reason, _| state.set(Some((phase, reason)));
            assert!(cache.get_inner(bad_key, true, false, |_| {
                if capped_body {
                    capped(&b"too large"[..], 2).map(Some)
                } else {
                    Ok(Some(b"not an image".to_vec()))
                }
            }, &report).is_none());
            assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::InvalidImage))));
            assert!(cache.get_inner(bad_key, true, false, |_| panic!("bad image was retried immediately"), &report).is_none());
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
        let report = |phase, reason, _| state.set(Some((phase, reason)));
        assert!(cache.get_inner(blocked, true, false, |_| first_available(
            || {
                let response = ureq::Response::new(403, "Forbidden", "must not be exposed").unwrap();
                Err(ureq::Error::Status(403, response).into())
            },
            || Ok(None), // Data source returned 404, which fetch_image represents as None.
        ), &report).is_none());
        assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::Forbidden))));
        assert!(cache.get_inner(blocked, true, false, |_| panic!("403 was not cached per-key"), &report).is_none());
        assert_eq!(state.get(), Some((Phase::Failed, Some(Reason::Forbidden))));
        assert_eq!(cache.get_inner(next, true, false, |_| Ok(Some(JPEG.to_vec())), &report).unwrap(), JPEG);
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
    #[ignore = "requires live Tencent metadata and CDN"]
    fn live_sources_and_offline_restart() {
        let mut checks = Vec::new();
        for (key, size) in [
            ("lol-centered-skin-777044", None),
            ("lol-portrait-Yone", Some((60,60))),
            (JETT, Some((100,100))),
            (ABYSS, Some((1568,882))),
        ] {
            checks.push(std::thread::spawn(move || -> Result<()> {
                let home = tempfile::tempdir()?;
                let cache = ArtworkCache::new(home.path());
                let log = std::cell::RefCell::new(Vec::new());
                let report = |phase, reason, details: Details| {
                    if details.downloaded_bytes.is_none() { log.borrow_mut().push((phase, reason, details.source)); }
                };
                let live = cache.get_reported(key, true, false, &report);
                let log = log.into_inner();
                eprintln!("{key}: {log:?}");
                let live = live.with_context(|| format!("{key} unavailable; {log:?}"))?;
                let source = log.iter().rev().find_map(|&(p, _, s)| (p == Phase::Download).then_some(s).flatten());
                ensure!(source == Some(Source::Tencent), "{key}: wrong successful source: {source:?}");
                if let Some(size) = size {
                    ensure!(artwork_dimensions(&live) == Some(size), "{key}: incorrect dimensions");
                } else {
                    ensure!(image_mime(&live) == Some("image/jpeg")
                        && artwork_dimensions(&live).is_some_and(|(w,h)| w > h), "{key}: not centered JPEG");
                }
                let old = ArtworkCache::new(home.path()).get(key, false).context("offline restart missed own cache")?;
                ensure!(Sha256::digest(live) == Sha256::digest(old), "{key}: offline differs");
                Ok(())
            }));
        }
        let failures: Vec<_> = checks.into_iter().filter_map(|job| job.join().unwrap().err()).collect();
        assert!(failures.is_empty(), "{failures:#?}");
    }
}
