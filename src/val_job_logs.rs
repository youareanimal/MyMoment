//! Narrow, read-only evidence from the native highlight generation job logs.
//! A job carries its own recording path and match ID; neither nearby lines nor
//! timestamps are used to associate recordings.
use crate::{file_key, identity, local_path, regular, safe_directory, stamp, Environment};
use chrono::NaiveDateTime;
use serde_json::{json, Map, Value};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{BufRead, BufReader, ErrorKind},
    path::{Path, PathBuf},
};

const PREFIX: &str = " ==wonderful-log==> first request data is ";
const MAX_LINE: usize = 2 * 1024 * 1024;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_JOBS: usize = 4096;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Job {
    pub record_key: String,
    pub account: String,
    pub mid: String,
    pub root_key: String,
    pub meta: Value,
}

fn mid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        && s.bytes().any(|b| b.is_ascii_hexdigit() && b != b'0')
}
fn safe_component(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && !s.ends_with(['.', ' '])
        && !s
            .chars()
            .any(|c| c.is_control() || matches!(c, ':' | '<' | '>' | '"' | '|' | '?' | '*'))
        && !matches!(
            s.split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str(),
            "con"
                | "prn"
                | "aux"
                | "nul"
                | "com1"
                | "com2"
                | "com3"
                | "com4"
                | "com5"
                | "com6"
                | "com7"
                | "com8"
                | "com9"
                | "lpt1"
                | "lpt2"
                | "lpt3"
                | "lpt4"
                | "lpt5"
                | "lpt6"
                | "lpt7"
                | "lpt8"
                | "lpt9"
        )
}
/// Do not normalize traversal, device paths, ADS, or aliases into trusted keys.
fn lexical_native(s: &str) -> Option<PathBuf> {
    if s.len() > 2048 {
        return None;
    }
    #[cfg(windows)]
    let tail = {
        let b = s.as_bytes();
        if b.len() < 4
            || !b[0].is_ascii_alphabetic()
            || b[1] != b':'
            || !matches!(b[2], b'\\' | b'/')
        {
            return None;
        }
        &s[3..]
    };
    #[cfg(not(windows))]
    let tail = s.strip_prefix('/')?;
    #[cfg(not(windows))]
    if s.contains('\\') {
        return None;
    }
    if !tail.split(['/', '\\']).all(safe_component) {
        return None;
    }
    let p = PathBuf::from(s);
    local_path(&p).then_some(p)
}
fn native_record(raw: &str, allowed: &HashSet<String>) -> Option<(String, String, String)> {
    let p = lexical_native(raw)?;
    if !p.extension()?.to_str()?.eq_ignore_ascii_case("mp4") {
        return None;
    }
    let stem = p.file_stem()?.to_str()?;
    if stem.len() != 15
        || !stem.bytes().enumerate().all(|(i, b)| {
            if i == 8 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
        || NaiveDateTime::parse_from_str(stem, "%Y%m%d-%H%M%S").is_err()
    {
        return None;
    }
    let dir = p.parent()?;
    if !dir.file_name()?.to_str()?.eq_ignore_ascii_case("record") {
        return None;
    }
    let root = dir.parent()?;
    let name = root.file_name()?.to_str()?.to_ascii_lowercase();
    let account = name.strip_prefix("wonderfulvideos")?;
    if account.is_empty() || account.len() > 64 || !account.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    // A discovered root may contain a tilde (including an 8.3 component).
    // Do not expand a supplied short name to find a match: require the exact
    // scanner root key. All three trailing components use native grammars.
    let root_key = file_key(root);
    if !allowed.contains(&root_key) || !safe_directory(root) {
        return None;
    }
    // The full recording may have been removed, but never accept an existing
    // junction/reparse directory, symlink or special file along this path.
    match fs::symlink_metadata(dir) {
        Ok(_) if safe_directory(dir) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        _ => return None,
    }
    match fs::symlink_metadata(&p) {
        Ok(_) if regular(&p) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        _ => return None,
    }
    Some((file_key(&p), account.to_owned(), root_key))
}
fn code(s: &str) -> Option<&str> {
    (!s.is_empty()
        && s.len() <= 64
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b' ')))
    .then_some(s)
}
fn native_asset(s: &str, prefix: &str) -> Option<String> {
    let tail = s.strip_prefix(prefix)?;
    if tail.split('/').all(|s| code(s).is_some()) {
        Some(tail.rsplit('/').next()?.to_owned())
    } else {
        None
    }
}
fn fields(game: &Value) -> Value {
    let mut out = Map::new();
    if let Some(hero) = game["agent"]["agent_name"].as_str().and_then(code) {
        if !matches!(
            hero.to_ascii_lowercase().as_str(),
            "unknown" | "none" | "null" | "abilitydraftagent"
        ) {
            out.insert("hero".into(), json!(hero));
        }
    }
    if let Some(map) = game["map"]["map_id"]
        .as_str()
        .and_then(|s| native_asset(s, "/Game/Maps/"))
    {
        out.insert("map".into(), json!(map));
    }
    let stats = &game["stats"];
    if let Some(mode) = stats["mode_name"]
        .as_str()
        .and_then(|s| native_asset(s, "/Game/GameModes/"))
    {
        out.insert("mode".into(), json!(mode));
    }
    let stat = |name: &str| stats[name].as_u64().filter(|v| *v <= 10000);
    if let (Some(k), Some(d), Some(a)) = (stat("kills"), stat("deaths"), stat("assists")) {
        out.insert("kills".into(), json!(k));
        out.insert("deaths".into(), json!(d));
        out.insert("assists".into(), json!(a));
    }
    if let (Some(won), Some(ours), Some(theirs)) = (
        stats["has_won"].as_bool(),
        stat("rounds_won"),
        stat("rounds_lost"),
    ) {
        if ours != theirs && (ours > theirs) == won && ours <= 1000 && theirs <= 1000 {
            out.insert("won".into(), json!(won));
            out.insert("forScore".into(), json!(ours));
            out.insert("againstScore".into(), json!(theirs));
        }
    }
    Value::Object(out)
}

fn candidate_header(line: &str) -> Option<&str> {
    // Native timestamp syntax: [MM-DD HH:mm:ss].
    let (header, payload) = line.split_once(PREFIX)?;
    let b = header.as_bytes();
    if b.len() != 16
        || b[0] != b'['
        || b[15] != b']'
        || b[3] != b'-'
        || b[6] != b' '
        || b[9] != b':'
        || b[12] != b':'
    {
        return None;
    }
    if !b
        .iter()
        .enumerate()
        .all(|(i, c)| matches!(i, 0 | 3 | 6 | 9 | 12 | 15) || c.is_ascii_digit())
    {
        return None;
    }
    Some(payload)
}
fn parse_line(
    line: &[u8],
    allowed: &HashSet<String>,
    out: &mut Vec<Job>,
    blocked: &mut HashSet<String>,
) -> Option<()> {
    let line = match std::str::from_utf8(line) {
        Ok(line) => line.trim_end_matches(['\r', '\n']),
        // A corrupt unrelated line is irrelevant; a corrupt evidence line can
        // conceal a conflict, so fail the evidence read instead of accepting it.
        Err(_) if !line.windows(PREFIX.len()).any(|w| w == PREFIX.as_bytes()) => return Some(()),
        Err(_) => return None,
    };
    let Some(payload) = candidate_header(line) else {
        return Some(());
    };
    let value: Value = serde_json::from_str(payload).ok()?;
    for task in value.as_array()? {
        let game = &task["gameInfo"];
        let Some(films) = task["films"].as_array().filter(|v| !v.is_empty()) else {
            continue;
        };
        // Preserve trusted paths from rejected mixed-account or malformed jobs,
        // solely to block conflicting accepted evidence within this read.
        let records = films
            .iter()
            .map(|film| {
                film["recordSrc"]
                    .as_str()
                    .and_then(|s| native_record(s, allowed))
            })
            .collect::<Vec<_>>();
        let m = game["matches_id"].as_str().filter(|s| mid(s));
        let first = records.first().and_then(Option::as_ref);
        if m.is_none()
            || !first.is_some_and(|(_, a, r)| {
                records
                    .iter()
                    .all(|v| v.as_ref().is_some_and(|(_, aa, rr)| aa == a && rr == r))
            })
        {
            for (key, _, _) in records.into_iter().flatten() {
                if blocked.len() >= MAX_JOBS {
                    return None;
                }
                blocked.insert(key);
            }
            continue;
        }
        let meta = fields(game);
        let m = m?.to_ascii_lowercase();
        for (record_key, account, root_key) in records.into_iter().flatten() {
            if out.len() >= MAX_JOBS {
                return None;
            }
            out.push(Job {
                record_key,
                account,
                root_key,
                mid: m.clone(),
                meta: meta.clone(),
            });
        }
    }
    Some(())
}

#[derive(Debug, PartialEq, Eq)]
struct Token {
    len: u64,
    stamp: i64,
    identity: String,
}
fn token(path: &Path) -> Option<Option<Token>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Some(None),
        Ok(m) if regular(path) => Some(Some(Token {
            len: m.len(),
            stamp: stamp(&m),
            identity: identity(path).ok()?,
        })),
        _ => None,
    }
}
/// Consume complete lines with a hard allocation cap. If an overlong or torn
/// line could hide conflicting evidence, decline the entire pair of snapshots.
fn parse_file<R: BufRead>(
    reader: &mut R,
    limit: u64,
    allowed: &HashSet<String>,
    out: &mut Vec<Job>,
    blocked: &mut HashSet<String>,
) -> Option<()> {
    let mut seen = 0u64;
    let mut line = Vec::new();
    loop {
        let buf = reader.fill_buf().ok()?;
        if buf.is_empty() {
            return (seen == limit && line.is_empty()).then_some(());
        }
        let n = buf
            .iter()
            .position(|b| *b == b'\n')
            .map_or(buf.len(), |i| i + 1);
        seen = seen.checked_add(n as u64)?;
        if seen > limit || line.len().checked_add(n)? > MAX_LINE {
            return None;
        }
        let newline = buf[n - 1] == b'\n';
        line.extend_from_slice(&buf[..n]);
        reader.consume(n);
        if newline {
            parse_line(&line, allowed, out, blocked)?;
            line.clear();
        }
    }
}
/// None: unsafe, changing, corrupt, or incomplete evidence snapshot.
/// A stable absent pair of files inside the verified logs directory is a
/// complete empty snapshot; rejected trusted paths remain explicit.
/// Re-read both names before/after to avoid accepting half a log rotation.
/// Use no other directories or filename patterns; never retain source contents.
pub(crate) fn read(
    env: &Environment,
    allowed: &HashSet<String>,
) -> Option<(Vec<Job>, HashSet<String>)> {
    let dir = env.roaming.join("ACLOS").join("logs");
    if !safe_directory(&dir) {
        return None;
    }
    let paths = [dir.join("highlight.log"), dir.join("highlight.old.log")];
    let before = [token(&paths[0])?, token(&paths[1])?];
    if before
        .iter()
        .flatten()
        .map(|t| t.len)
        .try_fold(0u64, |n, l| n.checked_add(l))?
        > MAX_BYTES
    {
        return None;
    }
    let mut out = Vec::new();
    let mut blocked = HashSet::new();
    for (p, t) in paths.iter().zip(&before) {
        if let Some(t) = t {
            let f = File::open(p).ok()?;
            let md = f.metadata().ok()?;
            if md.len() != t.len || stamp(&md) != t.stamp || token(p)?.as_ref() != Some(t) {
                return None;
            }
            parse_file(
                &mut BufReader::new(f),
                t.len,
                allowed,
                &mut out,
                &mut blocked,
            )?;
        }
    }
    let after = [token(&paths[0])?, token(&paths[1])?];
    if before != after {
        return None;
    }
    out.retain(|job| !blocked.contains(&job.record_key));
    Some((out, blocked))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    const A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    fn env(root: &Path) -> Environment {
        Environment {
            profile: root.into(),
            videos: root.into(),
            roaming: root.into(),
            drives: vec![],
        }
    }
    fn rec(root: &Path, acc: &str, name: &str) -> (PathBuf, PathBuf) {
        let root = root.join(format!("wonderfulVideos{acc}"));
        fs::create_dir_all(root.join("record")).unwrap();
        let p = root.join("record").join(name);
        (root, p)
    }
    fn task(p: &Path, m: &str) -> Value {
        json!({"films":[{"recordSrc":p}],"gameInfo":{"matches_id":m,
            "agent":{"agent_name":"Sage","agent_id":"ignored"},
            "map":{"map_id":"/Game/Maps/Duality/Duality"},
            "stats":{"kills":3,"deaths":15,"assists":1,"rounds_won":5,"rounds_lost":13,
                "has_won":false,"mode_name":"/Game/GameModes/Bomb/competitive","unrelated":"ignored"}}})
    }
    fn line(tasks: Value) -> Vec<u8> {
        format!("[12-11 00:47:04]{PREFIX}{tasks}\r\n").into_bytes()
    }
    #[test]
    fn direct_jobs_only_and_typed_fields() {
        let t = tempfile::tempdir().unwrap();
        let (root, p) = rec(t.path(), "123", "20261211-001719.mp4");
        let allowed = HashSet::from([file_key(&root)]);
        let tasks = json!([task(&p, A), task(&p, B)]);
        let mut out = Vec::new();
        parse_line(&line(tasks), &allowed, &mut out, &mut HashSet::new()).unwrap();
        assert_eq!(out.len(), 2); // downstream must suppress this conflict
        assert_eq!(out[0].mid, A);
        assert_eq!(out[0].record_key, file_key(&p));
        assert_eq!(
            out[0].meta,
            json!({"hero":"Sage","map":"Duality","mode":"competitive","kills":3,
            "deaths":15,"assists":1,"won":false,"forScore":5,"againstScore":13})
        );
        assert_eq!(out[1].mid, B);
        let mut invalid = task(&p, A);
        invalid["gameInfo"]["stats"]["assists"] = Value::Null;
        invalid["gameInfo"]["stats"]["has_won"] = json!(true);
        let data = fields(&invalid["gameInfo"]);
        for k in [
            "kills",
            "deaths",
            "assists",
            "won",
            "forScore",
            "againstScore",
        ] {
            assert!(data.get(k).is_none())
        }
    }
    #[test]
    fn reject_path_aliases_mixed_tasks_and_bad_dates() {
        let t = tempfile::tempdir().unwrap();
        let (root, p) = rec(t.path(), "123", "20261211-001719.mp4");
        let (other, q) = rec(t.path(), "124", "20261211-001719.mp4");
        let allowed = HashSet::from([file_key(&root), file_key(&other)]);
        let mixed = json!({"films":[{"recordSrc":p},{"recordSrc":q}],"gameInfo":{"matches_id":A}});
        let (_, bad) = rec(t.path(), "123", "20260231-251719.mp4");
        let fake = root.join("record/../record/20261211-001719.mp4");
        let invalid = json!([mixed, task(&bad, A), task(&fake, A), task(&p, "not-a-uuid")]);
        let mut out = Vec::new();
        parse_line(&line(invalid), &allowed, &mut out, &mut HashSet::new()).unwrap();
        assert!(out.is_empty());
        parse_line(
            &line(json!([task(&q, A)])),
            &HashSet::from([file_key(&root)]),
            &mut out,
            &mut HashSet::new(),
        )
        .unwrap();
        assert!(out.is_empty());
    }
    #[test]
    fn reads_both_rotations_no_partial_evidence() {
        let t = tempfile::tempdir().unwrap();
        let env = env(t.path());
        let (root, p) = rec(t.path(), "123", "20261211-001719.mp4");
        let allowed = HashSet::from([file_key(&root)]);
        let dir = t.path().join("ACLOS/logs");
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(read(&env, &allowed).unwrap(), (Vec::new(), HashSet::new()));
        let current = dir.join("highlight.log");
        let old = dir.join("highlight.old.log");
        fs::write(&current, line(json!([task(&p, A)]))).unwrap();
        fs::write(&old, line(json!([task(&p, B)]))).unwrap();
        assert_eq!(read(&env, &allowed).unwrap().0.len(), 2);
        fs::write(
            &old,
            b"[12-11 00:47:04] ==wonderful-log==> first request data is [\n",
        )
        .unwrap();
        assert!(read(&env, &allowed).is_none());
        fs::write(&old, b"not a complete line").unwrap();
        assert!(read(&env, &allowed).is_none());
        fs::write(&old, b"ordinary unrelated line\n").unwrap();
        assert_eq!(read(&env, &allowed).unwrap().0.len(), 1);
        let conflict =
            json!({"films":[{"recordSrc":p},{"recordSrc":"invalid"}],"gameInfo":{"matches_id":B}});
        fs::write(&old, line(json!([conflict]))).unwrap();
        let (jobs, blocked) = read(&env, &allowed).unwrap();
        assert!(jobs.is_empty());
        assert!(blocked.contains(&file_key(&p)));
        let huge = vec![b'x'; MAX_LINE + 1];
        assert!(parse_file(
            &mut Cursor::new(&huge),
            huge.len() as u64,
            &allowed,
            &mut vec![],
            &mut HashSet::new()
        )
        .is_none());
    }
}
