//! Read-only association of equipped LoL skins from bounded, plaintext local
//! game logs. MyMoment never opens a game process, client configuration,
//! protected data or any writable handle to the game installation.
use crate::{is_reparse, regular, safe_directory, Environment};
use regex::Regex;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
};

const MAX_DIRS: usize = 4096;
const MAX_FILES_PER_DIR: usize = 100;
const MAX_LOG_BYTES: usize = 192 * 1024;
const MAX_LINE_BYTES: usize = 16 * 1024;

static CHAMPIONS: LazyLock<HashMap<String, (String, i64)>> = LazyLock::new(|| {
    let data: Value =
        serde_json::from_str(include_str!("../ui/lol-client-centered.json")).expect("LoL index");
    let mut out = HashMap::new();
    for (code, value) in data.as_object().expect("LoL champion map") {
        let base = value
            .as_str()
            .and_then(|s| s.parse::<i64>().ok())
            .or_else(|| value.as_i64());
        let Some(base) = base.filter(|v| *v >= 1000 && *v % 1000 == 0) else {
            continue;
        };
        let champion = (code.clone(), base);
        out.insert(code.to_ascii_lowercase(), champion.clone());
        out.insert((base / 1000).to_string(), champion);
    }
    out
});
static UUID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$").unwrap()
});
static CHAMPION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bChampion\(([a-z0-9_]{1,40})\)").unwrap());
static SKIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bSkinID\((\d{1,7})\)").unwrap());
static PUUID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bPUUID\(([a-z0-9_-]{8,128})\)").unwrap());
static GAME_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bGameID[=(](\d{5,18})").unwrap());
static RIOT_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"'([^'#\p{Cc}\p{Cf}]{1,48})#([A-Za-z0-9]{3,8})'").unwrap()
});

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SkinFact {
    pub account: String,
    pub game: String,
    pub code: String,
    pub skin_id: i64,
    pub riot_id: Option<String>,
}

pub(crate) type Facts = HashMap<(String, String), Option<SkinFact>>;

fn normalize_account(value: &str) -> String {
    if UUID.is_match(value) {
        value.to_ascii_lowercase()
    } else {
        value.to_owned()
    }
}

fn normalize_game(value: &str) -> Option<String> {
    let value = value.trim_start_matches('0');
    (value.len() >= 5 && value.len() <= 18 && value.bytes().all(|b| b.is_ascii_digit()))
        .then(|| value.to_owned())
}

fn token<'a>(regex: &Regex, line: &'a str) -> Option<&'a str> {
    regex.captures(line)?.get(1).map(|m| m.as_str())
}

fn parse_log(text: &str) -> Option<SkinFact> {
    let mut game = String::new();
    let mut local: Option<SkinFact> = None;
    let mut riot_ids = std::collections::BTreeSet::new();
    for line in text.lines() {
        if line.len() > MAX_LINE_BYTES {
            continue;
        }
        let Some(tag) = line.split('|').nth(2).map(str::trim) else {
            continue;
        };
        if tag == "ROST" && line.contains("CONNECTION READY") && line.contains("**LOCAL**") {
            for capture in RIOT_ID.captures_iter(line) {
                let name = capture.get(1)?.as_str().trim();
                if !name.is_empty() {
                    riot_ids.insert(format!("{}#{}", name, capture.get(2)?.as_str()));
                }
            }
        }
        if tag == "ROST" && line.contains("CONNECTION READY") && line.contains("**LOCAL**") {
            let champion = token(&CHAMPION, line)
                .and_then(|name| CHAMPIONS.get(&name.to_ascii_lowercase()))
                .cloned();
            let (code, base) = champion?;
            let raw = token(&SKIN, line)?.parse::<i64>().ok()?;
            let account = token(&PUUID, line).map(normalize_account)?;
            if account.is_empty() || account.len() > 128 {
                return None;
            }
            let skin_id = if raw < 1000 { base + raw } else { raw };
            if !(base..base + 1000).contains(&skin_id) {
                return None;
            }
            let value = SkinFact {
                account,
                game: String::new(),
                code,
                skin_id,
                riot_id: None,
            };
            if local
                .as_ref()
                .is_some_and(|old| old.account != value.account || old.skin_id != value.skin_id)
            {
                return None;
            }
            local = Some(value);
        } else if matches!(tag, "CFG" | "GSD" | "CONN" | "GameStartData") {
            for capture in GAME_ID.captures_iter(line) {
                let matched = capture.get(1)?;
                if line
                    .as_bytes()
                    .get(matched.end())
                    .is_some_and(u8::is_ascii_digit)
                {
                    continue;
                }
                let value = normalize_game(matched.as_str())?;
                if !game.is_empty() && game != value {
                    return None;
                }
                game = value;
            }
        }
    }
    let mut fact = local?;
    if riot_ids.len() == 1 {
        fact.riot_id = riot_ids.into_iter().next();
    }
    if game.is_empty() {
        return None;
    }
    fact.game = game;
    Some(fact)
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn registry_install() -> Option<PathBuf> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
    };

    let subkey = wide(r"SOFTWARE\Tencent\LOL");
    let value_name = wide("InstallPath");
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        for view in [KEY_WOW64_32KEY, KEY_WOW64_64KEY] {
            let mut key: HKEY = null_mut();
            let opened = unsafe {
                RegOpenKeyExW(hive, subkey.as_ptr(), 0, KEY_READ | view, &mut key)
            };
            if opened != 0 {
                continue;
            }
            let mut kind = 0u32;
            let mut bytes = 0u32;
            let sized = unsafe {
                RegQueryValueExW(
                    key,
                    value_name.as_ptr(),
                    null(),
                    &mut kind,
                    null_mut(),
                    &mut bytes,
                )
            };
            let mut data = Vec::<u16>::new();
            if sized == 0 && kind == 1 && bytes >= 2 && bytes <= 32_768 {
                data.resize((bytes as usize).div_ceil(2), 0);
                let mut actual = bytes;
                let read = unsafe {
                    RegQueryValueExW(
                        key,
                        value_name.as_ptr(),
                        null(),
                        &mut kind,
                        data.as_mut_ptr().cast(),
                        &mut actual,
                    )
                };
                if read != 0 {
                    data.clear();
                }
            }
            unsafe {
                RegCloseKey(key);
            }
            if !data.is_empty() {
                while data.last() == Some(&0) {
                    data.pop();
                }
                let text = String::from_utf16_lossy(&data);
                let path = PathBuf::from(text);
                if path.is_absolute() {
                    return Some(path);
                }
            }
        }
    }
    None
}

#[cfg(not(windows))]
fn registry_install() -> Option<PathBuf> {
    None
}

fn install_paths(env: &Environment) -> Vec<PathBuf> {
    let mut installs = Vec::new();
    if let Some(path) = registry_install() {
        installs.push(path);
    }
    for drive in &env.drives {
        for base in [
            drive.join("Program Files (x86)"),
            drive.join("Program Files"),
            drive.join("WeGameApps/rail_apps"),
        ] {
            let Ok(entries) = base.read_dir() else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if name.starts_with("英雄联盟(") || name.starts_with("league of legends") {
                    let path = entry.path();
                    if safe_directory(&path) {
                        installs.push(path);
                    }
                }
            }
        }
    }
    installs.sort_by_key(|p| p.to_string_lossy().to_ascii_lowercase());
    installs.dedup_by(|a, b| {
        a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
    });
    installs
}

fn log_roots(env: &Environment) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(path) = std::env::var_os("MYMOMENT_LOL_LOG_DIR") {
        roots.push(PathBuf::from(path));
    }
    for install in install_paths(env) {
        roots.push(install.join("Game/Logs/GameLogs"));
        roots.push(install.join("Logs/GameLogs"));
    }
    roots.retain(|path| safe_directory(path));
    roots.sort_by_key(|p| p.to_string_lossy().to_ascii_lowercase());
    roots.dedup_by(|a, b| {
        a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
    });
    roots
}

fn read_prefix(path: &Path) -> Option<String> {
    if !regular(path) || is_reparse(path) {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(MAX_LOG_BYTES as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

pub(crate) fn facts(env: &Environment) -> Facts {
    let mut out = Facts::new();
    let mut visited = 0usize;
    for root in log_roots(env) {
        let Ok(entries) = root.read_dir() else {
            continue;
        };
        let mut directories: Vec<_> = entries
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| {
                        name.len() >= 10
                            && name.len() <= 60
                            && name.as_bytes().first().is_some_and(u8::is_ascii_digit)
                    })
            })
            .collect();
        directories.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
        for directory in directories.into_iter().take(MAX_DIRS.saturating_sub(visited)) {
            if visited >= MAX_DIRS || !safe_directory(&directory) {
                continue;
            }
            let Ok(files) = directory.read_dir() else {
                continue;
            };
            let mut logs: Vec<_> = files
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name.to_ascii_lowercase().ends_with("r3dlog.txt"))
                })
                .take(MAX_FILES_PER_DIR)
                .collect();
            logs.sort();
            for path in logs {
                if visited >= MAX_DIRS {
                    break;
                }
                visited += 1;
                let Some(fact) = read_prefix(&path).as_deref().and_then(parse_log) else {
                    continue;
                };
                let key = (fact.account.to_ascii_lowercase(), fact.game.clone());
                match out.get_mut(&key) {
                    None => {
                        out.insert(key, Some(fact));
                    }
                    Some(existing)
                        if existing.as_ref().is_some_and(|old| {
                            old.skin_id == fact.skin_id && old.code == fact.code
                        }) => {}
                    Some(existing) => *existing = None,
                }
            }
        }
    }
    out
}

fn update_table(
    db: &rusqlite::Connection,
    table: &str,
    prefixed: bool,
    facts: &Facts,
) -> anyhow::Result<()> {
    let filter = if prefixed {
        " WHERE account LIKE 'lol:%'"
    } else {
        ""
    };
    let mut query = db.prepare(&format!("SELECT account,mid,meta FROM {table}{filter}"))?;
    let rows = query
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (account, mid, raw) in rows {
        let account_key = account.strip_prefix("lol:").unwrap_or(&account).to_ascii_lowercase();
        let Some(Some(fact)) = facts.get(&(account_key, mid.clone())) else {
            continue;
        };
        let mut meta: BTreeMap<String, Value> = serde_json::from_str(&raw)?;
        if meta
            .get("heroEn")
            .and_then(Value::as_str)
            .is_some_and(|code| !code.is_empty() && !code.eq_ignore_ascii_case(&fact.code))
        {
            continue;
        }
        if meta
            .get("skinId")
            .and_then(Value::as_i64)
            .is_some_and(|id| id != fact.skin_id)
        {
            continue;
        }
        meta.insert("heroEn".into(), Value::String(fact.code.clone()));
        meta.insert("skinId".into(), Value::from(fact.skin_id));
        db.execute(
            &format!("UPDATE {table} SET meta=?1 WHERE account=?2 AND mid=?3"),
            rusqlite::params![serde_json::to_string(&meta)?, account, mid],
        )?;
    }
    Ok(())
}

pub(crate) fn apply(db: &rusqlite::Connection, facts: &Facts) -> anyhow::Result<()> {
    if facts.is_empty() {
        return Ok(());
    }
    update_table(db, "matches", true, facts)?;
    update_table(db, "lol_history", false, facts)?;
    for fact in facts.values().flatten() {
        let Some(name) = fact.riot_id.as_deref() else {
            continue;
        };
        crate::aclos::save_display(
            db,
            "lol",
            &fact.account,
            name,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0),
            true,
        )?;
    }
    Ok(())
}

pub(crate) fn valid_skin_id(skin_id: i64) -> bool {
    if !(1000..1_000_000_000).contains(&skin_id) {
        return false;
    }
    let champion = skin_id / 1000;
    CHAMPIONS
        .get(&champion.to_string())
        .is_some_and(|(_, base)| *base == champion * 1000)
}

/// Base skins are real equipped skins. They do not need a separate downloaded
/// image: the bundled champion artwork remains their verified poster.
pub(crate) fn accepted_skin_id(skin_id: i64) -> bool {
    skin_id > 0 && valid_skin_id(skin_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "12345678-1234-1234-1234-123456789abc";

    #[test]
    fn parses_only_the_local_connected_player_and_game_id() {
        let text = format!(
            "x| y | ROST| CONNECTION READY | TeamOrder 0) 'Opponent' - Champion(Ahri) SkinID(2) PUUID(87654321-4321-4321-4321-cba987654321)\n\
             x| y | ROST| CONNECTION READY | TeamOrder 1) 'Me' **LOCAL** - Champion(Yone) SkinID(44) PUUID({ACCOUNT})\n\
             x| y | CONN| GameStartData GameID=00000301110646876 | ok"
        );
        assert_eq!(
            parse_log(&text),
            Some(SkinFact {
                account: ACCOUNT.into(),
                game: "301110646876".into(),
                code: "Yone".into(),
                skin_id: 777044,
                riot_id: None,
            })
        );
    }

    #[test]
    fn parses_the_local_riot_id_on_either_side_of_the_marker() {
        let text = format!(
            "x| y | ROST| CONNECTION READY | TeamOrder 0) 'Me#45536' **LOCAL** - Champion(Yone) SkinID(44) PUUID({ACCOUNT})\n\
             x| y | CONN| GameStartData GameID=00000301110646876 | ok"
        );
        assert_eq!(
            parse_log(&text).and_then(|fact| fact.riot_id).as_deref(),
            Some("Me#45536")
        );
    }

    #[test]
    fn rejects_conflicting_game_ids_and_champion_mismatches() {
        let conflict = format!(
            "x|y|ROST|CONNECTION READY|**LOCAL** Champion(Syndra) SkinID(6) PUUID({ACCOUNT})\n\
             x|y|CONN|GameID(123456789)\n\
             x|y|GSD|GameID(987654321)"
        );
        assert_eq!(parse_log(&conflict), None);
        let unknown = format!(
            "x|y|ROST|CONNECTION READY|**LOCAL** Champion(NotAChampion) SkinID(6) PUUID({ACCOUNT})\n\
             x|y|CONN|GameID(123456789)"
        );
        assert_eq!(parse_log(&unknown), None);
    }

    #[test]
    fn validates_bounded_skin_ids() {
        assert!(valid_skin_id(134006));
        assert!(valid_skin_id(777044));
        assert!(!valid_skin_id(135006));
        assert!(!valid_skin_id(999999999));
        assert!(!valid_skin_id(0));
    }

    #[test]
    fn applies_facts_to_official_matches_and_unprefixed_history_rows() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE matches(account TEXT,mid TEXT,meta TEXT);\
             CREATE TABLE lol_history(account TEXT,mid TEXT,fingerprint TEXT,meta TEXT);",
        )
        .unwrap();
        db.execute(
            "INSERT INTO matches VALUES(?1,?2,?3)",
            rusqlite::params![
                format!("lol:{ACCOUNT}"),
                "301110646876",
                r#"{"heroEn":"Yone"}"#
            ],
        )
        .unwrap();
        db.execute(
            "INSERT INTO lol_history VALUES(?1,?2,'fp',?3)",
            rusqlite::params![ACCOUNT, "301110646876", r#"{"heroEn":"Yone"}"#],
        )
        .unwrap();
        let fact = SkinFact {
            account: ACCOUNT.into(),
            game: "301110646876".into(),
            code: "Yone".into(),
            skin_id: 777044,
            riot_id: None,
        };
        let mut facts = Facts::new();
        facts.insert((ACCOUNT.into(), fact.game.clone()), Some(fact));
        apply(&db, &facts).unwrap();
        for table in ["matches", "lol_history"] {
            let meta: String = db
                .query_row(
                    &format!("SELECT meta FROM {table}"),
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            let meta: Value = serde_json::from_str(&meta).unwrap();
            assert_eq!(meta["skinId"], 777044, "{table}");
            assert_eq!(meta["heroEn"], "Yone", "{table}");
        }
    }
}
