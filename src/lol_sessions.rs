//! Read-only facts from League's local plaintext GameLogs. The account and
//! GameID identify the match; the clock only establishes a complete interval
//! for the separate, conservative whole-recording association.
use crate::{is_reparse, local_path, lol_skins, regular, safe_directory, stamp, Environment};
use chrono::{Datelike, Local, NaiveDateTime, TimeZone};
use regex::Regex;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

const SECOND: i64 = 1000;
const MAX_SESSION: i64 = 3 * 60 * 60 * SECOND;
const MAX_LINE_BYTES: usize = 16 * 1024;
const MAX_LOG_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
const MAX_DIRS: usize = 4096;
const MAX_ENTRIES_PER_ROOT: usize = 8192;

static UUID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$").unwrap());
static PUUID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bPUUID\(([a-zA-Z0-9_-]{8,128})\)").unwrap());
static CHAMPION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bChampion\(([a-z0-9_]{1,40})\)").unwrap());
static SKIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bSkinID\((\d{1,7})\)").unwrap());
static GAME_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bGameID[=(](\d{5,18})").unwrap());
static TIMER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\d{1,6})\.(\d{3})\|").unwrap());
static CLOSED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^LCU Game End Status: GAMEFLOW_EVENT\.\w+ Result: 200: SUCCESS$").unwrap()
});

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Session {
    pub account: String,
    pub mid: String,
    /// Canonical English champion alias, consistent with the bundled map.
    pub hero: Option<String>,
    /// Full skin ID; some logs do not report it.
    pub skin: Option<i64>,
    /// Unix milliseconds. Both are zero unless the complete interval is proven.
    pub start: i64,
    pub end: i64,
    pub reconnected: bool,
    pub closed: bool,
}

pub(crate) fn account_key(value: &str) -> Option<String> {
    UUID.is_match(value).then(|| value.to_ascii_lowercase())
}
pub(crate) fn game_key(value: &str) -> Option<String> {
    if !(5..=18).contains(&value.len()) || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n = value.trim_start_matches('0');
    (n.len() >= 5).then(|| n.to_owned())
}

/// Refuse ambiguous local clock times (DST), noncanonical date strings and
/// dates outside the supported log era rather than rounding or normalizing.
pub(crate) fn local_time(text: &str, format: &str) -> Option<i64> {
    let naive = NaiveDateTime::parse_from_str(text, format).ok()?;
    if !(2000..=2199).contains(&naive.year()) || naive.format(format).to_string() != text {
        return None;
    }
    Some(
        Local
            .from_local_datetime(&naive)
            .single()?
            .timestamp_millis(),
    )
}

const LOG_DATE_FORMAT: &str = "%Y-%m-%dT%H-%M-%S";

fn one<T: PartialEq>(slot: &mut Option<T>, value: T) -> Option<()> {
    if slot.as_ref().is_some_and(|old| *old != value) {
        return None;
    }
    *slot = Some(value);
    Some(())
}

fn parse_log(text: &str, folder: &str, filename: &str, mtime: i64) -> Option<Session> {
    if filename != format!("{folder}_r3dlog.txt") {
        return None;
    }
    let folder_start = local_time(folder, LOG_DATE_FORMAT)?;
    let (mut owner, mut mid, mut hero, mut skin) = (None, None, None, None);
    let mut raw_hero = None;
    let (mut elapsed, mut joined, mut reconnected, mut closed) = (0, false, false, false);

    for line in text.lines() {
        if line.len() > MAX_LINE_BYTES {
            // An overlong identity-bearing line cannot be safely interpreted.
            if line.contains("**LOCAL**") || line.contains("GameID") {
                return None;
            }
            continue;
        }
        let Some(timer) = TIMER.captures(line) else {
            continue;
        };
        elapsed =
            elapsed.max(timer[1].parse::<i64>().ok()? * SECOND + timer[2].parse::<i64>().ok()?);
        let mut fields = line.split('|');
        let Some(tag) = fields.nth(2).map(str::trim) else {
            continue;
        };
        let message = fields.next().unwrap_or("").trim();
        if tag == "FLOW" {
            joined |= line.contains("Received Game Start Packet.");
            closed |= CLOSED.is_match(message);
        }
        if tag == "CONN" && message == "Local Player has received reconnection confirmation." {
            reconnected = true;
        }
        if tag == "ROST" && line.contains("CONNECTION READY") && line.contains("**LOCAL**") {
            let (before, tail) = line.split_once("**LOCAL**")?;
            // Require an independent local-player marker, not a substring or
            // a remote roster entry; do not assume relative order of fields.
            let delimiter = |c: char| c.is_whitespace() || c == '|';
            if tail.contains("**LOCAL**")
                || line.contains("**REMOTE**")
                || !before.ends_with(delimiter)
                || !tail.starts_with(delimiter)
            {
                return None;
            }
            let mut accounts = PUUID.captures_iter(line);
            let account = account_key(accounts.next()?.get(1)?.as_str())?;
            if accounts.next().is_some() || line.matches("PUUID(").count() != 1 {
                return None;
            }
            one(&mut owner, account)?;
            let mut champion = None;
            let mut labels = 0;
            for capture in CHAMPION.captures_iter(line) {
                labels += 1;
                let token = capture.get(1)?.as_str().to_ascii_lowercase();
                let known = lol_skins::champion_identity(&token);
                let canonical = known
                    .as_ref()
                    .map(|(code, _)| code.to_ascii_lowercase())
                    .unwrap_or(token);
                one(&mut raw_hero, canonical)?;
                if let Some((code, base)) = known {
                    one(&mut hero, code)?;
                    one(&mut champion, base)?;
                }
            }
            if line.to_ascii_lowercase().matches("champion(").count() != labels {
                return None;
            }
            if let Some(base) = champion {
                let mut labels = 0;
                for capture in SKIN.captures_iter(line) {
                    labels += 1;
                    let raw = capture.get(1)?.as_str().parse::<i64>().ok()?;
                    let value = if raw < 1000 { base + raw } else { raw };
                    if !(base..base + 1000).contains(&value) {
                        return None;
                    }
                    one(&mut skin, value)?;
                }
                if line.matches("SkinID(").count() != labels {
                    return None;
                }
            }
        }
        if matches!(tag, "CFG" | "GSD" | "CONN" | "GameStartData")
            || tag.starts_with("GameStartData::GameID=")
        {
            for capture in GAME_ID.captures_iter(line) {
                let id = capture.get(1)?;
                if line
                    .as_bytes()
                    .get(id.end())
                    .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
                {
                    return None;
                }
                one(&mut mid, game_key(id.as_str())?)?;
            }
        }
    }
    let account = owner?;
    let mid = mid?;
    // The last log timestamp and the file mtime must agree before exposing a
    // session interval. Identity-only facts remain useful even without timing.
    let duration = mtime.checked_sub(folder_start)?;
    let timing = joined
        && duration > 0
        && duration <= MAX_SESSION
        && (duration - elapsed).abs() <= 60 * SECOND;
    Some(Session {
        account,
        mid,
        hero,
        skin,
        start: if timing { folder_start } else { 0 },
        end: if timing { mtime } else { 0 },
        reconnected: timing && reconnected,
        closed: timing && closed,
    })
}

/// Reuse the installation discovery and explicit log directory override used
/// by existing skin enrichment; no recursive drive walks or protected sources.
pub(crate) fn default_log_roots(env: &Environment) -> Vec<PathBuf> {
    lol_skins::log_roots(env)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Fingerprint {
    len: u64,
    modified: i64,
    identity: String,
}
#[derive(Clone)]
struct CachedLog {
    fingerprint: Fingerprint,
    session: Option<Session>,
}
static CACHE: LazyLock<Mutex<HashMap<PathBuf, CachedLog>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn fingerprint(file: &File) -> Option<Fingerprint> {
    let meta = file.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    #[cfg(windows)]
    let identity = {
        use std::os::windows::fs::MetadataExt;
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if meta.file_attributes() & 0x400 != 0
            || unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        {
            return None;
        }
        format!(
            "{:x}:{:08x}{:08x}",
            info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
        )
    };
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!(
            "{}:{}:{}:{}",
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec()
        )
    };
    Some(Fingerprint {
        len: meta.len(),
        modified: stamp(&meta),
        identity,
    })
}

fn open_log(path: &Path) -> Option<File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.open(path).ok()
}

fn read_log(
    path: &Path,
    folder: &str,
    remaining: &mut u64,
    cache: &HashMap<PathBuf, CachedLog>,
) -> Option<CachedLog> {
    if !local_path(path) || !regular(path) || path.ancestors().any(is_reparse) {
        return None;
    }
    let name = path.file_name()?.to_str()?;
    if name != format!("{folder}_r3dlog.txt") {
        return None;
    }
    let initial = fs::symlink_metadata(path).ok()?;
    let length = initial.len();
    if length == 0 || length > MAX_LOG_BYTES {
        return None;
    }
    let mut file = open_log(path)?;
    let before = fingerprint(&file)?;
    if before.len != length || before.modified != stamp(&initial) {
        return None;
    }
    // Each pass reopens and verifies the exact file. Changed or unavailable
    // entries are not carried forward; parsed text itself is never cached.
    if let Some(old) = cache.get(path).filter(|old| old.fingerprint == before) {
        if !path.ancestors().any(is_reparse) && fingerprint(&open_log(path)?)? == before {
            return Some(old.clone());
        }
        return None;
    }
    if length > *remaining {
        return None;
    }
    let mut bytes = Vec::with_capacity(length as usize);
    // Budget any attempted read, not only successful parses.
    *remaining -= length;
    (&mut file).take(length + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 != length
        || fingerprint(&file)? != before
        || path.ancestors().any(is_reparse)
        || fingerprint(&open_log(path)?)? != before
    {
        return None;
    }
    // Riot's log may include user display names, but only the ASCII fields
    // above are parsed; neither raw text nor the path is persisted to disk.
    let session = parse_log(
        &String::from_utf8_lossy(&bytes),
        folder,
        name,
        before.modified / 1_000_000,
    );
    Some(CachedLog {
        fingerprint: before,
        session,
    })
}

pub(crate) fn load_sessions(log_roots: &[PathBuf]) -> Vec<Session> {
    let mut directories = Vec::new();
    for root in log_roots {
        if !safe_directory(root) {
            continue;
        }
        let Ok(entries) = root.read_dir() else {
            continue;
        };
        for e in entries.take(MAX_ENTRIES_PER_ROOT).flatten() {
            if !e.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let name = e.file_name();
            let Some(name) = name.to_str() else { continue };
            if local_time(name, LOG_DATE_FORMAT).is_some() {
                directories.push((name.to_owned(), e.path()));
            }
        }
    }
    directories.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    directories.dedup();
    let mut cache = CACHE.lock().unwrap_or_else(|err| err.into_inner());
    let mut next = HashMap::new();
    let mut remaining = MAX_TOTAL_BYTES;
    let mut sessions = HashSet::new();
    for (folder, dir) in directories.into_iter().take(MAX_DIRS) {
        if !safe_directory(&dir) {
            continue;
        }
        let path = dir.join(format!("{folder}_r3dlog.txt"));
        if let Some(entry) = read_log(&path, &folder, &mut remaining, &cache) {
            if let Some(session) = &entry.session {
                sessions.insert(session.clone());
            }
            next.insert(path, entry);
        }
    }
    *cache = next;
    drop(cache);
    // A reconnect can legitimately repeat one champion/skin across distinct
    // intervals. Conflicting facts for the same exact account and GameID must
    // not be silently resolved by whichever installation is scanned first.
    type Fields = (Option<String>, Option<i64>);
    let mut facts: HashMap<(String, String), Fields> = HashMap::new();
    let mut conflicts = HashSet::new();
    for s in &sessions {
        let key = (s.account.clone(), s.mid.clone());
        let fields = facts.entry(key.clone()).or_default();
        if s.hero
            .as_ref()
            .is_some_and(|hero| one(&mut fields.0, hero.clone()).is_none())
            || s.skin
                .is_some_and(|skin| one(&mut fields.1, skin).is_none())
        {
            conflicts.insert(key);
        }
    }
    let unique: HashSet<_> = sessions
        .into_iter()
        .filter_map(|mut s| {
            let key = (s.account.clone(), s.mid.clone());
            if conflicts.contains(&key) {
                return None;
            }
            // A copy with omitted optional fields is not a second session.
            if let Some((hero, skin)) = facts.get(&key) {
                s.hero = s.hero.or_else(|| hero.clone());
                s.skin = s.skin.or(*skin);
            }
            Some(s)
        })
        .collect();
    let mut out: Vec<_> = unique.into_iter().collect();
    out.sort_by(|a, b| {
        a.account
            .cmp(&b.account)
            .then(a.mid.cmp(&b.mid))
            .then(a.start.cmp(&b.start))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER: &str = "11111111-2222-3333-4444-555555555555";
    const OTHER: &str = "61111111-2222-3333-4444-555555555555";
    const MID: &str = "123456789012";
    const FOLDER: &str = "2032-03-04T21-17-30";
    fn stamp_end() -> i64 {
        local_time(FOLDER, LOG_DATE_FORMAT).unwrap() + 570 * SECOND
    }
    fn roster(owner: &str, hero: &str, skin: &str) -> String {
        format!("000002.002| ALWAYS| ROST| CONNECTION READY | **LOCAL** Champion({hero}) {skin} PUUID({owner})")
    }
    fn fixture(owner: &str) -> String {
        [
            format!("000000.771| ALWAYS| GSD| GameID({MID})"),
            roster(owner, "Aatrox", "SkinID(1)"),
            format!("000002.002| ALWAYS| ROST| CONNECTION READY | Other Champion(Ahri) SkinID(2) PUUID({OTHER})"),
            "000004.986| ALWAYS| FLOW| Received Game Start Packet.".to_owned(),
            "000004.987| ALWAYS| CONN| Local Player has received reconnection confirmation.".to_owned(),
            "000570.001| ALWAYS| FLOW| LCU Game End Status: GAMEFLOW_EVENT.GAME_EXIT_EARLY Result: 200: SUCCESS".to_owned(),
        ].join("\n")
    }
    fn parse(s: &str, end: i64) -> Option<Session> {
        parse_log(s, FOLDER, &format!("{FOLDER}_r3dlog.txt"), end)
    }

    #[test]
    fn local_account_game_hero_skin_and_reconnect_are_explicit() {
        let f = parse(&fixture(OWNER), stamp_end()).unwrap();
        assert_eq!(f.account, OWNER);
        assert_eq!(f.mid, MID);
        assert_eq!(f.hero.as_deref(), Some("Aatrox"));
        assert_eq!(f.skin, Some(266001));
        assert_eq!(f.start, stamp_end() - 570 * SECOND);
        assert_eq!(f.end, stamp_end());
        assert!(f.reconnected && f.closed);
        let other = parse(&fixture(OTHER), stamp_end()).unwrap();
        assert_eq!(other.account, OTHER);
    }

    #[test]
    fn missing_skin_and_interval_still_allow_exact_metadata() {
        let text = fixture(OWNER).replace("SkinID(1)", "");
        let f = parse(&text, stamp_end()).unwrap();
        assert_eq!(f.hero.as_deref(), Some("Aatrox"));
        assert_eq!(f.skin, None);
        let f = parse(&text, stamp_end() + 61 * SECOND).unwrap();
        assert_eq!((f.start, f.end), (0, 0));
        assert!(!f.reconnected && !f.closed);
        let f = parse(
            &text.replace("Received Game Start Packet.", "Startup only"),
            stamp_end(),
        )
        .unwrap();
        assert_eq!((f.start, f.end), (0, 0));
    }

    #[test]
    fn contradictory_or_unidentified_logs_are_not_evidence() {
        let s = fixture(OWNER);
        for conflict in [
            "000571.123| ALWAYS| GSD| GameID=123456789013".into(),
            roster(OTHER, "Aatrox", "SkinID(1)"),
            roster(OWNER, "Ahri", ""),
            roster(OWNER, "Aatrox", "SkinID(2)"),
        ] {
            assert!(parse(&format!("{s}\n{conflict}"), stamp_end()).is_none());
        }
        assert!(parse(&s.replace("**LOCAL**", "REMOTE"), stamp_end()).is_none());
        assert!(parse(&s.replace("**LOCAL**", "'**LOCAL**'"), stamp_end()).is_none());
        assert!(parse(&s.replace("**LOCAL**", "**LOCAL** **REMOTE**"), stamp_end()).is_none());
        assert!(parse(&s.replace(OWNER, "not-an-account"), stamp_end()).is_none());
        assert!(parse(&s.replace("SkinID(1)", "SkinID(103001)"), stamp_end()).is_none());
        assert!(parse_log(&s, FOLDER, "unrelated_r3dlog.txt", stamp_end()).is_none());
    }

    #[test]
    fn duplicate_canonical_aliases_and_full_skin_ids_agree() {
        let s = fixture(OWNER) + "\n" + &roster(OWNER, "266", "SkinID(266001)");
        assert_eq!(parse(&s, stamp_end()).unwrap().skin, Some(266001));
    }

    #[test]
    fn root_loader_reads_only_exact_plaintext_r3d_filename_and_deduplicates() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join(FOLDER);
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join(format!("{FOLDER}_r3dlog.txt")), fixture(OWNER)).unwrap();
        fs::write(sub.join("extra_r3dlog.txt"), fixture(OTHER)).unwrap();
        let roots = vec![dir.path().to_path_buf(), dir.path().to_path_buf()];
        let data = load_sessions(&roots);
        assert_eq!(data.len(), 1);
        assert_eq!(data[0].account, OWNER);
        let next = dir.path().join("2033-01-01T00-00-00");
        fs::create_dir(&next).unwrap();
        fs::write(
            next.join("2033-01-01T00-00-00_r3dlog.txt"),
            fixture(OWNER).replace("Champion(Aatrox)", "Champion(Ahri)"),
        )
        .unwrap();
        assert!(load_sessions(&roots).is_empty());
    }

    #[test]
    fn exact_game_start_data_tag_is_supported() {
        let s = fixture(OWNER).replace(
            &format!("GSD| GameID({MID})"),
            &format!("GameStartData::GameID={MID}| ok"),
        );
        assert_eq!(parse(&s, stamp_end()).unwrap().mid, MID);
    }

    #[test]
    fn cached_fact_is_invalidated_on_replacement_change_and_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join(FOLDER);
        fs::create_dir(&sub).unwrap();
        let path = sub.join(format!("{FOLDER}_r3dlog.txt"));
        fs::write(&path, fixture(OWNER)).unwrap();
        let roots = vec![dir.path().to_path_buf()];
        assert_eq!(load_sessions(&roots)[0].account, OWNER);
        assert_eq!(load_sessions(&roots)[0].account, OWNER);
        fs::write(&path, fixture(OTHER)).unwrap();
        assert_eq!(load_sessions(&roots)[0].account, OTHER);
        fs::write(&path, "incomplete").unwrap();
        assert!(load_sessions(&roots).is_empty());
        assert!(load_sessions(&roots).is_empty());
        fs::remove_file(&path).unwrap();
        assert!(load_sessions(&roots).is_empty());
        fs::write(&path, fixture(OWNER)).unwrap();
        assert_eq!(load_sessions(&roots)[0].account, OWNER);
        assert!(load_sessions(&[]).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_logs_and_directories() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join(FOLDER);
        fs::create_dir(&sub).unwrap();
        let file = dir.path().join("other.txt");
        fs::write(&file, fixture(OWNER)).unwrap();
        std::os::unix::fs::symlink(file, sub.join(format!("{FOLDER}_r3dlog.txt"))).unwrap();
        assert!(load_sessions(&[dir.path().to_path_buf()]).is_empty());
    }
}
