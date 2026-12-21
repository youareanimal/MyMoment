//! Cache only predefined public artwork keys, independently of recordings and accounts.
use anyhow::{ensure, Context, Result};
use flate2::read::DeflateDecoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock, Mutex,
    },
    time::{Duration, Instant, SystemTime},
};

const MAX_IMAGE: usize = 12_000_000;
/// Total artwork cache budget per game directory. Oldest cached images are evicted first.
const MAX_CACHE_BYTES: u64 = 512 * 1024 * 1024;
const DDRAGON: &str = "https://ddragon.leagueoflegends.com";
const CDRAGON: &str = "https://raw.communitydragon.org/latest";
const CDRAGON_PBE: &str = "https://raw.communitydragon.org/pbe";
const VAL_CATALOG: &str =
    "https://valorant.dyn.riotcdn.net/x/content-catalog/PublicContentCatalog-release-08.09.zip";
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

const LOL_GAME_ICON: &str = "https://cmsassets.rgpub.io/sanity/images/dsfx7636/content_organization_live/fe7ae6c859e8c5a66324d6eea597f23bdc1f354a-104x104.png?accountingTag=LoL";

fn game_icon_page(key: &str) -> Option<&'static str> {
    match key {
        "game-icon-val" => Some("https://playvalorant.com/en-us/"),
        _ => None,
    }
}

fn accepted(key: &str) -> bool {
    key.len() < 80
        && (VAL.assets.contains_key(key)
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
            || key == "game-icon-lol"
            || game_icon_page(key).is_some()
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

fn capped<R: Read>(input: R, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    input.take((limit + 1) as u64).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit, "artwork exceeds size limit");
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
    Ok(())
}

fn trim_cache(root: &Path, incoming: u64, destination: &Path) -> Result<()> {
    trim_cache_with_limit(root, incoming, destination, MAX_CACHE_BYTES)
}

fn write_image(path: &Path, bytes: &[u8], cache_root: &Path) -> Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let folder = path.parent().context("art cache directory")?;
    trim_cache(cache_root, bytes.len() as u64, path)?;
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
struct Provider {
    cooldown: Option<Instant>,
    missing: HashMap<String, Instant>,
    lol_version: Option<String>,
    skin_bases: HashMap<i64, Option<i64>>,
    skin_paths: HashMap<i64, String>,
}

pub struct ArtworkCache {
    root: PathBuf,
    client: ureq::Agent,
    lol: Mutex<Provider>,
    val: Mutex<Provider>,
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
            lol: Mutex::new(Provider::default()),
            val: Mutex::new(Provider::default()),
        }
    }

    pub fn get(&self, key: &str, online: bool) -> Option<Vec<u8>> {
        self.get_with(key, online, |key, provider| self.download(key, provider))
    }

    fn get_with(
        &self,
        key: &str,
        online: bool,
        fetch: impl FnOnce(&str, &mut Provider) -> Result<Option<Vec<u8>>>,
    ) -> Option<Vec<u8>> {
        if !accepted(key) {
            return None;
        }
        let val = key.starts_with("val-") || key == "game-icon-val";
        let folder = self.root.join(if val { "val" } else { "lol" });
        // Keep the public key stable, but never reuse the old LoL share banner.
        let cache_key = if key == "game-icon-lol" { "game-icon-lol-square-v1" } else { key };
        let path = folder.join(format!("{cache_key}.img"));
        let cached = || {
            crate::safe_directory(&folder)
                .then(|| image_file(&path))
                .flatten()
        };
        if let Some(bytes) = cached() {
            return Some(bytes);
        }
        if !online {
            return None;
        }
        // One request per provider at a time, so duplicate misses collapse to one.
        let mut provider = if val { &self.val } else { &self.lol }.lock().ok()?;
        if let Some(bytes) = cached() {
            return Some(bytes);
        }
        let now = Instant::now();
        if provider.cooldown.is_some_and(|until| now < until)
            || provider.missing.get(key).is_some_and(|until| now < *until)
        {
            return None;
        }
        match fetch(key, &mut provider) {
            Ok(Some(bytes)) if bytes.len() <= MAX_IMAGE && image_mime(&bytes).is_some() => {
                provider.missing.remove(key);
                let _ = write_image(&path, &bytes, &folder);
                Some(bytes)
            }
            Ok(_) => {
                provider
                    .missing
                    .insert(key.to_owned(), Instant::now() + MISSING);
                None
            }
            Err(_) => {
                provider.cooldown = Some(Instant::now() + RETRY);
                None
            }
        }
    }

    fn download(&self, key: &str, provider: &mut Provider) -> Result<Option<Vec<u8>>> {
        if let Some(entry) = VAL.assets.get(key) {
            let (start, packed, _, _, _) = *entry;
            ensure!((1..=MAX_IMAGE).contains(&packed), "catalog compressed size");
            let end = start
                .checked_add(packed as u64 - 1)
                .context("invalid catalog offset")?;
            ensure!(end < VAL.size, "catalog range outside file");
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
                "Riot CDN did not return the exact catalog slice"
            );
            let data = capped(part.into_reader(), packed)?;
            return Ok(Some(decode_entry(entry, &data)?));
        }

        // The public catalog is updated manually and can lag new agents. Use
        // the official agent page as a bounded fallback so a clean release
        // still shows newer agents (for example Miks, Waylay, and Veto).
        if key == "game-icon-lol" {
            return self.fetch_image(LOL_GAME_ICON);
        }
        if let Some(page) = game_icon_page(key) {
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
            let image = official_val_page_image(&html).context("official game logo missing")?;
            return self.fetch_image(&image);
        }
        if let Some(slug) = val_agent_slug(key) {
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
            let image = official_val_page_image(&html)
                .context("official VALORANT agent image missing")?;
            return self.fetch_image(&image);
        }
        if let Some(slug) = val_map_slug(key) {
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
            let image = official_val_page_image(&html)
                .context("official VALORANT map image missing")?;
            return self.fetch_image(&image);
        }

        // Center IMG is selected from Tencent's authoritative hero JSON. A skin
        // must resolve its own center image before the base champion image.
        // Exact client badges mirrored by CommunityDragon, never bundled with the app.
        let badge = match key {
            "lol-badge-rift" => Some("classic_sru"),
            "lol-badge-aram" => Some("aram"),
            _ => None,
        };
        let url = if let Some(mode) = badge {
            format!("https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/content/src/leagueclient/gamemodeassets/{mode}/img/game-select-icon-active.png")
        } else if let Some(code) = key.strip_prefix("lol-centered-") {
            let (champion, skin_number, parent_path) = if let Some(id) = code.strip_prefix("skin-") {
                let skin_id = id.parse::<i64>().context("invalid centered skin id")?;
                let champion_id = skin_id / 1000;
                let champion = CHAMPION_BASES.get(&champion_id)
                    .context("unknown centered skin champion")?;
                // CommunityDragon marks chromas in the public champion JSON. Resolve
                // their parent skin before constructing the centered RAW filename.
                let parent_id = self.skin_base(provider, champion_id, skin_id)?.unwrap_or(skin_id);
                (champion.as_str(), parent_id - champion_id * 1000, provider.skin_paths.get(&parent_id).and_then(|url| cdragon_raw_path(url)))
            } else {
                {
                    let champion_id = CHAMPION_BASES.iter().find(|(_, name)| name.eq_ignore_ascii_case(code)).map(|(id, _)| *id).context("unknown centered champion")?;
                    let base_id = champion_id * 1000;
                    let _ = self.skin_base(provider, champion_id, base_id);
                    (code, 0, provider.skin_paths.get(&base_id).and_then(|url| cdragon_raw_path(url)))
                }
            };
            let folder = if skin_number == 0 { "base".to_owned() } else { format!("skin{skin_number}") };
            let file = format!("{champion}_splash_centered_{skin_number}.jpg");
            let path = parent_path.unwrap_or_else(|| format!("/plugins/rcp-be-lol-game-data/global/default/assets/characters/{champion}/skins/{folder}/images/{file}"));
            let pbe = format!("{CDRAGON_PBE}{path}");
            if let Some(bytes) = self.fetch_image(&pbe).unwrap_or(None) {
                return Ok(Some(bytes));
            }
            format!("{CDRAGON}{path}")
        } else if let Some(hero) = key.strip_prefix("lol-splash-") {
            if let Some((champion, _)) = CHAMPION_BASES
                .iter()
                .find(|(_, code)| code.eq_ignore_ascii_case(hero))
            {
                let base = champion * 1000;
                if let Some(url) = self.skin_splash(provider, base, base)? {
                    if let Some(bytes) = self.fetch_image(&url)? {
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
            if let Some(url) = self.skin_splash(provider, champion, skin_id)? {
                if let Some(bytes) = self.fetch_image(&url)? {
                    return Ok(Some(bytes));
                }
            }
            let number = skin_id - champion * 1000;
            let direct =
                format!("{DDRAGON}/cdn/img/champion/splash/{code}_{number}.jpg");
            if let Some(bytes) = self.fetch_image(&direct)? {
                return Ok(Some(bytes));
            }
            let Some(base) = self.skin_base(provider, champion, skin_id)? else {
                return Ok(None);
            };
            if base == skin_id {
                return Ok(None);
            }
            let number = base - champion * 1000;
            if !(0..1000).contains(&number) {
                return Ok(None);
            }
            format!("{DDRAGON}/cdn/img/champion/splash/{code}_{number}.jpg")
        } else {
            if provider.lol_version.is_none() {
                let list = self
                    .client
                    .get(&format!("{DDRAGON}/api/versions.json"))
                    .call()?;
                ensure!(list.status() == 200, "Data Dragon versions response");
                let versions: Vec<String> =
                    serde_json::from_slice(&capped(list.into_reader(), 64_000)?)?;
                provider.lol_version = Some(
                    versions
                        .into_iter()
                        .find(|s| version(s))
                        .context("invalid Data Dragon version")?,
                );
            }
            let version = provider.lol_version.as_deref().unwrap();
            if let Some(hero) = key.strip_prefix("lol-portrait-") {
                format!("{DDRAGON}/cdn/{version}/img/champion/{hero}.png")
            } else {
                let map = key.strip_prefix("lol-map-").context("unknown key")?;
                format!("{DDRAGON}/cdn/{version}/img/map/map{map}.png")
            }
        };
        self.fetch_image(&url)
    }

    fn skin_splash(
        &self,
        provider: &mut Provider,
        champion: i64,
        skin_id: i64,
    ) -> Result<Option<String>> {
        if !provider.skin_bases.contains_key(&skin_id) {
            self.skin_base(provider, champion, skin_id)?;
        }
        let Some(base) = provider.skin_bases.get(&skin_id).copied().flatten() else {
            return Ok(None);
        };
        Ok(provider
            .skin_paths
            .get(&skin_id)
            .or_else(|| provider.skin_paths.get(&base))
            .cloned())
    }

    fn fetch_image(&self, url: &str) -> Result<Option<Vec<u8>>> {
        match self.client.get(url).call() {
            Ok(response) if response.status() == 200 => {
                Ok(Some(capped(response.into_reader(), MAX_IMAGE)?))
            }
            Err(ureq::Error::Status(403 | 404 | 410, _)) => Ok(None),
            Err(error) => Err(error.into()),
            Ok(_) => anyhow::bail!("unexpected public artwork response"),
        }
    }

    fn skin_base(
        &self,
        provider: &mut Provider,
        champion: i64,
        skin_id: i64,
    ) -> Result<Option<i64>> {
        if let Some(value) = provider.skin_bases.get(&skin_id) {
            return Ok(*value);
        }
        let url = format!(
            "{CDRAGON}/plugins/rcp-be-lol-game-data/global/default/v1/champions/{champion}.json"
        );
        let pbe_url = url.replace(CDRAGON, CDRAGON_PBE);
        let response = match self.client.get(&url).call() {
            Ok(response) if response.status() == 200 => response,
            _ => match self.client.get(&pbe_url).call() {
                Ok(response) if response.status() == 200 => response,
                _ => {
                    provider.skin_bases.insert(skin_id, None);
                    return Ok(None);
                }
            },
        };
        let metadata: serde_json::Value =
            serde_json::from_slice(&capped(response.into_reader(), 1_000_000)?)?;
        let skins = metadata["skins"].as_array().context("missing LoL skins")?;
        for skin in skins {
            let Some(base) = skin["id"].as_i64() else {
                continue;
            };
            provider.skin_bases.insert(base, Some(base));
            let splash = skin["splashPath"]
                .as_str()
                .or_else(|| skin["uncenteredSplashPath"].as_str())
                .or_else(|| skin["loadScreenPath"].as_str())
                .and_then(|path| path.strip_prefix("/lol-game-data/assets/"))
                .map(|path| {
                    format!(
                        "{CDRAGON}/plugins/rcp-be-lol-game-data/global/default/assets/{}",
                        path
                    )
                });
            if let Some(url) = splash.clone() {
                provider.skin_paths.insert(base, url);
            }
            if let Some(chromas) = skin["chromas"].as_array() {
                for chroma in chromas {
                    if let Some(id) = chroma["id"].as_i64() {
                        provider.skin_bases.insert(id, Some(base));
                        if let Some(url) = &splash {
                            provider.skin_paths.insert(id, url.clone());
                        }
                    }
                }
            }
        }
        let resolved = provider.skin_bases.get(&skin_id).copied().flatten();
        if resolved.is_none() {
            provider.skin_bases.insert(skin_id, None);
        }
        Ok(resolved)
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
        assert!(cache.get_with("game-icon-lol", false, |_, _| unreachable!()).is_none());
        assert!(cache.get_with("game-icon-lol", true, |_, _| Ok(Some(JPEG.to_vec()))).is_some());
        assert!(folder.join("game-icon-lol-square-v1.img").exists());
        assert_eq!(fs::read(stale).unwrap(), JPEG);
        assert!(game_icon_page("game-icon-lol").is_none());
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
            .get_with(key, false, |_, _| panic!("offline invoked network"))
            .is_none());
        assert_eq!(
            cache
                .get_with(key, true, |_, _| Ok(Some(JPEG.to_vec())))
                .unwrap(),
            JPEG
        );
        let next_launch = ArtworkCache::new(home.path());
        assert_eq!(
            next_launch
                .get_with(key, false, |_, _| panic!("cached request used network"))
                .unwrap(),
            JPEG
        );
        let icon_home = tempfile::tempdir().unwrap();
        let icon_cache = ArtworkCache::new(icon_home.path());
        assert_eq!(
            icon_cache
                .get_with("game-icon-val", true, |_, _| Ok(Some(JPEG.to_vec())))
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
        assert!(cache.get_with(key, true, |_, _| Ok(None)).is_none());
        assert!(cache
            .get_with(key, true, |_, _| panic!("404 retried immediately"))
            .is_none());
        assert!(cache
            .get_with("lol-splash-Syndra", true, |_, _| anyhow::bail!("offline"))
            .is_none());
        assert!(cache
            .get_with("lol-portrait-Annie", true, |_, _| panic!(
                "provider not in cooldown"
            ))
            .is_none());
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
