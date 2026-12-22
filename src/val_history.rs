//! Keep only validated, derived VAL match facts while the native index rotates.
//! No client data is read here; the evidence is an existing official SQLite
//! association plus the scanner's exact path, account and file identity.
use crate::val_evidence::{is_uuid, native_kind, Native};
use crate::{file_key, identity, regular, safe_directory, stamp};
use anyhow::Result;
#[cfg(test)]
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};
use serde_json::{Map, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS val_history(
 key TEXT PRIMARY KEY NOT NULL,account TEXT NOT NULL,mid TEXT NOT NULL,source TEXT NOT NULL,
 size INTEGER NOT NULL,stamp INTEGER NOT NULL,identity TEXT NOT NULL,
 meta TEXT NOT NULL,award TEXT NOT NULL);";

#[derive(Clone, Debug)]
pub(crate) struct History {
    pub account: String,
    pub mid: String,
    pub meta: Value,
    pub award: String,
}

// A KDA or team score is one fact, not a collection of numbers that may
// be assembled from incompatible copies of the index.
const FIELDS: &[&[&str]] = &[
    &["hero"],
    &["map"],
    &["mode"],
    &["time"],
    &["kills", "deaths", "assists"],
    &["forScore", "againstScore", "won"],
];

fn field(name: &str, value: &Value) -> Option<Value> {
    match name {
        "hero" | "map" | "mode" => {
            let s = value.as_str()?.trim();
            if s.is_empty()
                || s.chars().count() > 128
                || s.chars().any(char::is_control)
                || matches!(
                    s.to_ascii_lowercase().as_str(),
                    "unknown"
                        | "none"
                        | "null"
                        | "n/a"
                        | "-"
                        | "—"
                        | "未知"
                        | "未识别"
                        | "未记录"
                        | "abilitydraftagent"
                )
            {
                return None;
            }
            Some(Value::String(s.to_owned()))
        }
        "time" => {
            let n = value.as_i64()?;
            let n = match n {
                1_000_000_000..=3_999_999_999 => n * 1000,
                1_000_000_000_000..=3_999_999_999_999 => n,
                _ => return None,
            };
            Some(n.into())
        }
        "won" => value.as_bool().map(Value::from),
        "kills" | "deaths" | "assists" | "forScore" | "againstScore" => {
            value.as_u64().filter(|&n| n <= 100_000).map(Value::from)
        }
        _ => None,
    }
}

fn normalized(raw: &Value) -> Map<String, Value> {
    FIELDS
        .iter()
        .flat_map(|g| g.iter())
        .filter_map(|&key| field(key, &raw[key]).map(|v| (key.to_owned(), v)))
        .collect()
}

fn minimal(raw: &Value) -> Map<String, Value> {
    let mut m = normalized(raw);
    if !FIELDS[4].iter().all(|k| m.contains_key(*k)) {
        for k in FIELDS[4] {
            m.remove(*k);
        }
    }
    let scores_ok = match (
        m.get("forScore").and_then(Value::as_u64),
        m.get("againstScore").and_then(Value::as_u64),
        m.get("won").and_then(Value::as_bool),
    ) {
        (Some(a), Some(b), Some(won)) => a != b && (a > b) == won,
        _ => false,
    };
    if !scores_ok {
        m.remove("forScore");
        m.remove("againstScore");
    }
    m
}

fn parse(raw: Option<&str>) -> Value {
    raw.and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or(Value::Null)
}

fn award(raw: Option<&str>) -> String {
    raw.filter(|v| matches!(*v, "mvp" | "svp"))
        .unwrap_or_default()
        .into()
}

fn same_value_group(a: &Map<String, Value>, b: &Map<String, Value>, keys: &[&str]) -> bool {
    !keys.iter().any(|k| match (a.get(*k), b.get(*k)) {
        (Some(x), Some(y)) => !crate::val_labels::equivalent(k, x, y),
        _ => false,
    })
}

fn merge_preferred(old: &Value, current: &Value) -> Value {
    let mut previous = minimal(old);
    let comparable = normalized(current);
    let current = minimal(current);
    for group in FIELDS {
        if !same_value_group(&previous, &comparable, group) {
            for k in *group {
                previous.remove(*k);
            }
        }
        // An explicitly provided current field is authoritative. If it conflicts
        // with an older complete fact, the whole older tuple was just discarded.
        for k in *group {
            if let Some(v) = current.get(*k) {
                previous.insert((*k).into(), v.clone());
            }
        }
    }
    Value::Object(minimal(&Value::Object(previous)))
}

fn eligible_native(
    path: &str,
    key: &str,
    root: &str,
    account: &str,
    mid: &str,
    folder_mid: &str,
) -> bool {
    if !is_uuid(mid)
        || account.is_empty()
        || !account.bytes().all(|b| b.is_ascii_digit())
        || file_key(Path::new(path)) != key
    {
        return false;
    }
    match native_kind(Path::new(path), Path::new(root), account) {
        Some(Native::Group(id)) => {
            id.eq_ignore_ascii_case(mid) && id.eq_ignore_ascii_case(folder_mid)
        }
        Some(Native::Record) => folder_mid.is_empty(),
        None => false,
    }
}

fn current_file(path: &str, size: i64, modified: i64, fid: &str) -> bool {
    let p = Path::new(path);
    size > 0
        && modified > 0
        && !fid.is_empty()
        && p.parent().is_some_and(safe_directory)
        && regular(p)
        && p.metadata()
            .is_ok_and(|m| i64::try_from(m.len()).ok() == Some(size) && stamp(&m) == modified)
        && identity(p).is_ok_and(|x| x == fid)
}

// Transaction-neutral: caller invokes in the pre-refresh transaction, before
// native rows can be deleted, and again after a completed scanner pass.
pub(crate) fn capture(db: &Connection) -> Result<()> {
    db.execute_batch(SCHEMA)?;
    let mut q = db.prepare("SELECT v.key,v.path,v.source,v.account,v.mid,v.size,v.stamp,v.identity,
        o.mid,o.root,m.meta,s.award,h.meta,h.award
      FROM videos v JOIN sources src ON src.path=v.source AND src.game='val' AND NOT src.manual
      JOIN official o ON o.key=v.key AND o.size=v.size AND o.account=v.account AND NOT o.processing
      LEFT JOIN matches m ON m.account=o.account AND m.mid=o.mid
      LEFT JOIN snapshots s ON s.account=o.account AND s.mid=o.mid
      LEFT JOIN val_history h ON h.key=v.key AND h.account=o.account AND h.mid=o.mid
        AND h.size=v.size AND h.stamp=v.stamp AND h.identity=v.identity AND h.source=v.source
      WHERE v.game='val' AND v.online AND v.duration>0 AND o.root IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM matches alias WHERE alias.account=o.account AND alias.mid=o.mid COLLATE NOCASE AND alias.mid<>o.mid)
        AND NOT EXISTS(SELECT 1 FROM snapshots alias WHERE alias.account=o.account AND alias.mid=o.mid COLLATE NOCASE AND alias.mid<>o.mid)")?;
    type Row = (
        String,
        String,
        String,
        String,
        String,
        i64,
        i64,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Row> = q
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
                r.get(10)?,
                r.get(11)?,
                r.get(12)?,
                r.get(13)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    drop(q);
    for (
        key,
        path,
        source,
        account,
        folder_mid,
        size,
        modified,
        fid,
        mid,
        root,
        meta,
        existing_award,
        old,
        old_award,
    ) in rows
    {
        if file_key(Path::new(&source)) != file_key(Path::new(&root))
            || !eligible_native(&path, &key, &source, &account, &mid, &folder_mid)
            || !current_file(&path, size, modified, &fid)
        {
            continue;
        }
        let meta = merge_preferred(&parse(old.as_deref()), &parse(meta.as_deref()));
        let badge = if existing_award.is_some() {
            award(existing_award.as_deref())
        } else {
            award(old_award.as_deref())
        };
        db.execute("INSERT INTO val_history(key,account,mid,source,size,stamp,identity,meta,award)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
            ON CONFLICT(key) DO UPDATE SET account=excluded.account,mid=excluded.mid,source=excluded.source,
                size=excluded.size,stamp=excluded.stamp,identity=excluded.identity,meta=excluded.meta,award=excluded.award",
            params![key,account,mid,source,size,modified,fid,meta.to_string(),badge])?;
    }
    // Persist conflict suppression before the stronger current evidence rotates.
    prune(db)
}

#[derive(Debug)]
struct Row {
    key: String,
    path: String,
    source: String,
    online: bool,
    history: History,
}

fn eligible_rows(db: &Connection) -> Result<Vec<Row>> {
    let mut q = db.prepare("SELECT h.key,v.path,h.source,v.online,h.account,h.mid,h.meta,h.award,v.mid,
            m.meta,s.award,o.root
      FROM val_history h
      JOIN videos v ON v.key=h.key AND v.game='val' AND v.account=h.account AND v.source=h.source
         AND v.size=h.size AND v.stamp=h.stamp AND v.identity=h.identity
      JOIN sources src ON src.path=v.source AND src.game='val' AND NOT src.manual
      LEFT JOIN official o ON o.key=v.key
      LEFT JOIN matches m ON m.account=h.account AND m.mid=h.mid
      LEFT JOIN snapshots s ON s.account=h.account AND s.mid=h.mid
      WHERE v.duration>0 AND (o.key IS NULL OR
        (o.account=h.account AND o.mid=h.mid AND o.size=h.size AND NOT o.processing AND o.root IS NOT NULL))
        AND NOT EXISTS(SELECT 1 FROM matches alias WHERE alias.account=h.account AND alias.mid=h.mid COLLATE NOCASE AND alias.mid<>h.mid)
        AND NOT EXISTS(SELECT 1 FROM snapshots alias WHERE alias.account=h.account AND alias.mid=h.mid COLLATE NOCASE AND alias.mid<>h.mid)")?;
    type Raw = (
        String,
        String,
        String,
        bool,
        String,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Raw> = q
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
                r.get(10)?,
                r.get(11)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut out = Vec::new();
    for (
        key,
        path,
        source,
        online,
        account,
        mid,
        meta,
        badge,
        folder_mid,
        current,
        current_badge,
        official_root,
    ) in rows
    {
        if official_root
            .as_ref()
            .is_some_and(|root| file_key(Path::new(root)) != file_key(Path::new(&source)))
            || !eligible_native(&path, &key, &source, &account, &mid, &folder_mid)
        {
            continue;
        }
        let mut meta = minimal(&parse(Some(&meta)));
        let current = normalized(&parse(current.as_deref()));
        for group in FIELDS {
            if !same_value_group(&meta, &current, group) {
                for k in *group {
                    meta.remove(*k);
                }
            }
        }
        let mut badge = award(Some(&badge));
        if current_badge.as_ref().is_some_and(|a| *a != badge) {
            badge.clear();
        }
        out.push(Row {
            key,
            path,
            source,
            online,
            history: History {
                account,
                mid,
                meta: Value::Object(meta),
                award: badge,
            },
        });
    }
    // Separate native roots. Preserve a group of fields only if independently
    // retained copies agree wherever they both provide a value.
    type GroupKey = (String, String, String);
    type Facts = (Map<String, Value>, HashSet<usize>, String, bool);
    let group_key = |r: &Row| -> GroupKey {
        (
            r.history.account.clone(),
            r.history.mid.to_ascii_lowercase(),
            file_key(Path::new(&r.source)),
        )
    };
    let mut groups: HashMap<GroupKey, Facts> = HashMap::new();
    for row in &out {
        let (seen, conflicts, first_badge, award_conflict) =
            groups.entry(group_key(row)).or_default();
        let meta = row.history.meta.as_object().expect("typed history");
        for (i, group) in FIELDS.iter().enumerate() {
            if !same_value_group(seen, meta, group) {
                conflicts.insert(i);
            }
        }
        seen.extend(meta.clone());
        if !row.history.award.is_empty() {
            if !first_badge.is_empty() && *first_badge != row.history.award {
                *award_conflict = true;
            }
            *first_badge = row.history.award.clone();
        }
    }
    for row in &mut out {
        let (_, conflicts, _, award_conflict) = &groups[&group_key(row)];
        let meta = row.history.meta.as_object_mut().expect("typed history");
        for i in conflicts {
            for k in FIELDS[*i] {
                meta.remove(*k);
            }
        }
        if *award_conflict {
            row.history.award.clear();
        }
    }
    Ok(out)
}

// Only persisted index rows and identities are consulted for library projection.
pub(crate) fn read(db: &Connection) -> Result<HashMap<String, History>> {
    Ok(eligible_rows(db)?
        .into_iter()
        .map(|r| (r.key, r.history))
        .collect())
}

fn deleted_on_accessible_disk(row: &Row) -> bool {
    if row.online {
        return false;
    }
    let source = Path::new(&row.source);
    let path = Path::new(&row.path);
    let missing =
        |p: &Path| matches!(p.symlink_metadata(), Err(e) if e.kind()==std::io::ErrorKind::NotFound);
    // Offline disks, permissions and other I/O failures are not deletions.
    (safe_directory(source) && missing(path))
        || (source.parent().is_some_and(safe_directory) && missing(source))
}

pub(crate) fn prune(db: &Connection) -> Result<()> {
    db.execute_batch(SCHEMA)?;
    let rows = eligible_rows(db)?;
    let mut keep = HashSet::new();
    for row in rows {
        if deleted_on_accessible_disk(&row) {
            continue;
        }
        db.execute(
            "UPDATE val_history SET meta=?2,award=?3 WHERE key=?1 AND (meta<>?2 OR award<>?3)",
            params![row.key, row.history.meta.to_string(), row.history.award],
        )?;
        keep.insert(row.key);
    }
    let mut q = db.prepare("SELECT key FROM val_history")?;
    let keys: Vec<String> = q
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    drop(q);
    for key in keys {
        if !keep.contains(&key) {
            db.execute("DELETE FROM val_history WHERE key=?1", [key])?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, path::PathBuf};
    const MID: &str = "10000000-0000-4000-8000-000000000001";

    struct Fixture {
        db: Connection,
        _temp: tempfile::TempDir,
        source: PathBuf,
        path: PathBuf,
        key: String,
    }

    fn fixture() -> Result<Fixture> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(SCHEMA)?;
        let temp = tempfile::tempdir()?;
        let source = temp.path().join("PROFILE~1").join("wonderfulVideos1234");
        let folder = source.join(MID);
        fs::create_dir_all(&folder)?;
        let path = folder.join("10000000000000000000000000000000.mp4");
        fs::write(&path, b"synthetic identity only")?;
        let source_str = source.to_string_lossy();
        let path_str = path.to_string_lossy();
        let key = file_key(&path);
        let m = path.metadata()?;
        db.execute(
            "INSERT INTO sources VALUES(?1,'val',0)",
            [source_str.as_ref()],
        )?;
        db.execute(
            "INSERT INTO videos(key,path,source,game,account,mid,size,stamp,identity,duration)
            VALUES(?1,?2,?3,'val','1234',?4,?5,?6,?7,1000)",
            params![
                key,
                path_str,
                source_str,
                MID,
                m.len() as i64,
                stamp(&m),
                identity(&path)?
            ],
        )?;
        db.execute(
            "INSERT INTO official(key,account,mid,root,size,processing)
            VALUES(?1,'1234',?2,?3,?4,0)",
            params![key, MID, source_str, m.len() as i64],
        )?;
        db.execute(
            "INSERT INTO matches VALUES('1234',?1,?2)",
            params![
                MID,
                json!({"hero":"Sage","kills":19,"deaths":8,"assists":3,"won":true,
                "forScore":13,"againstScore":5,"time":1700000000,"privateRaw":"must not retain"})
                .to_string()
            ],
        )?;
        db.execute("INSERT INTO snapshots VALUES('1234',?1,'mvp')", [MID])?;
        Ok(Fixture {
            db,
            _temp: temp,
            source,
            path,
            key,
        })
    }

    #[test]
    fn rolls_forward_and_keeps_minimal_provenance() -> Result<()> {
        let f = fixture()?;
        capture(&f.db)?;
        f.db.execute_batch("DELETE FROM official; DELETE FROM matches; DELETE FROM snapshots;")?;
        let h = &read(&f.db)?[&f.key];
        assert_eq!(h.meta["hero"], "Sage");
        assert_eq!(h.meta["kills"], 19);
        assert_eq!(h.meta["time"], 1_700_000_000_000_i64);
        assert!(h.meta.get("privateRaw").is_none());
        assert_eq!(h.award, "mvp");
        // A new current partial contradiction may not create a mixed KDA.
        f.db.execute(
            "INSERT INTO matches VALUES('1234',?1,?2)",
            params![MID, json!({"kills":5,"hero":"Jett"}).to_string()],
        )?;
        prune(&f.db)?;
        assert!(read(&f.db)?[&f.key].meta["kills"].is_null());
        assert!(read(&f.db)?[&f.key].meta["deaths"].is_null());
        assert!(read(&f.db)?[&f.key].meta["hero"].is_null());
        f.db.execute("DELETE FROM matches", [])?;
        assert!(read(&f.db)?[&f.key].meta["kills"].is_null());
        // A different file now occupies the old path.
        f.db.execute("UPDATE videos SET identity='replacement'", [])?;
        assert!(read(&f.db)?.is_empty());
        prune(&f.db)?;
        assert_eq!(
            f.db.query_row("SELECT count(*) FROM val_history", [], |r| r
                .get::<_, i64>(0))?,
            0
        );
        Ok(())
    }

    #[test]
    fn source_and_current_identity_conflicts_are_not_recovered() -> Result<()> {
        let f = fixture()?;
        f.db.execute("UPDATE official SET account='4321'", [])?;
        capture(&f.db)?;
        assert!(read(&f.db)?.is_empty());
        f.db.execute("UPDATE official SET account='1234'", [])?;
        capture(&f.db)?;
        assert_eq!(read(&f.db)?.len(), 1);
        f.db.execute("UPDATE official SET size=size+1", [])?;
        assert!(read(&f.db)?.is_empty());
        prune(&f.db)?;
        f.db.execute("DELETE FROM official", [])?;
        assert!(read(&f.db)?.is_empty());
        f.db.execute(
            "INSERT INTO official(key,account,mid,root,size,processing)
            SELECT key,account,mid,source,size,0 FROM videos",
            [],
        )?;
        capture(&f.db)?;
        assert_eq!(read(&f.db)?.len(), 1);
        f.db.execute("UPDATE sources SET manual=1", [])?;
        assert!(read(&f.db)?.is_empty());
        Ok(())
    }

    #[test]
    fn does_not_treat_offline_disk_as_deletion_and_can_clear_deleted_file() -> Result<()> {
        let f = fixture()?;
        capture(&f.db)?;
        f.db.execute_batch("DELETE FROM official; UPDATE videos SET online=0;")?;
        // Simulate the whole storage root becoming unavailable (rather than a
        // single account folder deletion on an otherwise accessible disk).
        let old = f.source.parent().unwrap().join("offline-fixture");
        let offline_source = old.join("wonderfulVideos1234");
        let old_path = offline_source.join(MID).join(f.path.file_name().unwrap());
        let old_key = file_key(&old_path);
        let src = offline_source.to_string_lossy();
        let p = old_path.to_string_lossy();
        f.db.execute("UPDATE sources SET path=?1", [src.as_ref()])?;
        f.db.execute(
            "UPDATE videos SET path=?1,key=?2,source=?3",
            params![p, old_key, src],
        )?;
        f.db.execute(
            "UPDATE val_history SET key=?1,source=?2",
            params![old_key, src],
        )?;
        prune(&f.db)?;
        assert_eq!(read(&f.db)?.len(), 1);
        // Restored accessible parent with only the video missing.
        fs::create_dir_all(offline_source.join(MID))?;
        prune(&f.db)?;
        assert!(read(&f.db)?.is_empty());
        Ok(())
    }

    #[test]
    fn capture_is_part_of_caller_transaction() -> Result<()> {
        let mut f = fixture()?;
        {
            let tx = f.db.transaction()?;
            capture(&tx)?;
            assert_eq!(read(&tx)?.len(), 1);
            tx.rollback()?;
        }
        assert!(read(&f.db)?.is_empty());
        assert!(f
            .db
            .query_row("SELECT 1 FROM official", [], |r| r.get::<_, i64>(0))
            .optional()?
            .is_some());
        Ok(())
    }
}
