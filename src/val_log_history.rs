//! Durable, local-only proof of a previously observed native generation job.
//! Archives never supply evidence for a new file. A conflicting proof hash is
//! quarantined, not evicted and accidentally admitted again after log rotation.
use crate::{
    file_key, safe_directory,
    val_evidence::{is_uuid, Native, Ref, Row},
    val_job_logs::Job,
};
use anyhow::Result;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

const MAX_PROOFS: usize = 32768;
const MAX_LINKS: usize = 131072;
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS val_log_overflow(id INTEGER PRIMARY KEY CHECK(id=1));
CREATE TABLE IF NOT EXISTS val_log_proof(
 hash TEXT PRIMARY KEY NOT NULL, account TEXT NOT NULL, root TEXT NOT NULL, mid TEXT NOT NULL,
 fid TEXT NOT NULL, size INTEGER NOT NULL, stamp INTEGER NOT NULL, meta TEXT NOT NULL, quarantined INTEGER NOT NULL, bad_meta INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS val_log_link(
 key TEXT NOT NULL, proof TEXT NOT NULL REFERENCES val_log_proof(hash),
 account TEXT NOT NULL, root TEXT NOT NULL, mid TEXT NOT NULL,
 fid TEXT NOT NULL, size INTEGER NOT NULL, stamp INTEGER NOT NULL,
 PRIMARY KEY(key,proof));
";
pub(crate) struct Archived {
    pub mid: String,
    pub meta: Vec<Value>,
}
#[derive(Clone)]
struct Proof {
    account: String,
    root: String,
    mid: String,
    fid: String,
    size: i64,
    stamp: i64,
    meta: Value,
    quarantined: bool,
    bad_meta: u8,
}
type Group = (String, String, String);
fn group(p: &Proof) -> Group {
    (p.account.clone(), p.root.clone(), p.mid.clone())
}
fn hash(key: &str) -> String {
    hex::encode(Sha256::digest(key.as_bytes()))
}
fn same_file(p: &Proof, r: &Row) -> bool {
    p.fid == r.fid && p.stamp == r.stamp && p.size == r.size
}
const BUNDLES: &[&[&str]] = &[
    &["hero"],
    &["map"],
    &["mode"],
    &["kills", "deaths", "assists"],
    &["won", "forScore", "againstScore"],
];
fn valid(raw: &Value) -> Value {
    let mut m = json!({});
    for &bundle in BUNDLES {
        let ok = bundle.iter().all(|k| {
            let x = &raw[*k];
            match *k {
                "hero" | "map" | "mode" => x.as_str().is_some_and(|s| {
                    !crate::val_evidence::missing(x)
                        && s.len() <= 64
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b' '))
                }),
                "won" => x.is_boolean(),
                _ => x.as_u64().is_some_and(|n| n <= 10000),
            }
        });
        if !ok {
            continue;
        }
        if bundle.contains(&"won") {
            let (a, b) = (
                raw["forScore"].as_u64().unwrap(),
                raw["againstScore"].as_u64().unwrap(),
            );
            if a == b || raw["won"].as_bool() != Some(a > b) || a > 1000 || b > 1000 {
                continue;
            }
        }
        for &k in bundle {
            m[k] = raw[k].clone();
        }
    }
    m
}
fn conflicts(a: &Value, b: &Value) -> u8 {
    BUNDLES
        .iter()
        .enumerate()
        .filter(|(_, g)| {
            g.iter().any(|&k| {
                let usable = |x: &Value| match k {
                    "hero" | "map" | "mode" => x.as_str().is_some_and(|s| {
                        !crate::val_evidence::missing(x)
                            && s.chars().count() <= 96
                            && !s.chars().any(char::is_control)
                    }),
                    "won" => x.is_boolean(),
                    _ => x.as_u64().is_some_and(|n| n <= 10000),
                };
                usable(&a[k]) && usable(&b[k]) && !crate::val_labels::equivalent(k, &a[k], &b[k])
            })
        })
        .fold(0, |mask, (i, _)| mask | (1 << i))
}
fn clear_mask(m: &mut Value, mask: u8) {
    if let Some(obj) = m.as_object_mut() {
        for (i, g) in BUNDLES.iter().enumerate() {
            if mask & (1 << i) != 0 {
                for &k in *g {
                    obj.remove(k);
                }
            }
        }
    }
}
fn mask_keys(mask: u8) -> HashSet<String> {
    BUNDLES
        .iter()
        .enumerate()
        .filter(|(i, _)| mask & (1 << i) != 0)
        .flat_map(|(_, g)| g.iter().map(|k| (*k).to_owned()))
        .collect()
}
fn merge(a: &mut Value, b: &Value) {
    for (k, v) in b.as_object().into_iter().flatten() {
        a[k] = v.clone()
    }
}
fn matching(r: &Row, p: &Proof, h: &str, refs: &HashMap<String, Ref>) -> bool {
    let mid = match &r.kind {
        Native::Group(id) => id,
        Native::Record => {
            if hash(&r.key) != h || !same_file(p, r) || p.fid.is_empty() {
                return false;
            }
            &p.mid
        }
    };
    r.account == p.account
        && r.root == p.root
        && mid == &p.mid
        && refs.get(&r.key).is_none_or(|o| {
            o.account == p.account
                && o.root == p.root
                && o.mid == p.mid
                && o.size == Some(r.size)
                && !o.busy
        })
}
fn deleted(path: &str, source: &str, online: bool) -> bool {
    if online {
        return false;
    }
    let (p, s) = (Path::new(path), Path::new(source));
    let missing =
        |x: &Path| matches!(x.symlink_metadata(),Err(e) if e.kind()==std::io::ErrorKind::NotFound);
    (safe_directory(s) && missing(p)) || (s.parent().is_some_and(safe_directory) && missing(s))
}
fn prune(db: &Connection) -> Result<()> {
    // Retain offline indexed files, but not files whose identity changed or was
    // removed from the library, nor confirmed deletions on a reachable disk.
    db.execute(
        "DELETE FROM val_log_link AS l WHERE NOT EXISTS(
        SELECT 1 FROM videos v JOIN sources s ON s.path=v.source
        WHERE v.key=l.key AND v.game='val' AND s.game='val' AND NOT s.manual
          AND v.account=l.account AND v.size=l.size AND v.stamp=l.stamp AND v.identity=l.fid
          AND (v.mid='' OR lower(v.mid)=l.mid))",
        [],
    )?;
    let mut stmt=db.prepare("SELECT DISTINCT l.key,v.path,v.source,v.online,l.root FROM val_log_link l JOIN videos v ON v.key=l.key")?;
    let q = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, bool>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    for (key, path, source, online, root) in q {
        if file_key(Path::new(&source)) != root || deleted(&path, &source, online) {
            db.execute("DELETE FROM val_log_link WHERE key=?1", [key])?;
        }
    }
    Ok(())
}
// If no retained online/offline file still needs this proof, the only
// durable information needed is its path fingerprint and rejection marker.
// This also protects against an old, still-present log reattaching a reused
// path in the same scan that removed the last validated attachment.
fn scrub_orphans(db: &Connection) -> Result<()> {
    db.execute("DELETE FROM val_log_link WHERE proof IN (SELECT hash FROM val_log_proof WHERE quarantined)",[])?;
    db.execute("UPDATE val_log_proof SET account='',root='',mid='',fid='',size=0,stamp=0,meta='{}',quarantined=1,bad_meta=31
        WHERE NOT EXISTS(SELECT 1 FROM val_log_link WHERE proof=hash)
          AND (account<>'' OR root<>'' OR mid<>'' OR fid<>'' OR size<>0 OR stamp<>0 OR meta<>'{}' OR NOT quarantined OR bad_meta<>31)",[])?;
    Ok(())
}
fn write_proof(db: &Connection, h: &str, p: &Proof) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO val_log_proof VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            h,
            p.account,
            p.root,
            p.mid,
            p.fid,
            p.size,
            p.stamp,
            p.meta.to_string(),
            p.quarantined,
            p.bad_meta
        ],
    )?;
    if p.quarantined {
        db.execute("DELETE FROM val_log_link WHERE proof=?1", [h])?;
    }
    Ok(())
}
pub(crate) fn reconcile(
    db: &Connection,
    rows: &[Row],
    jobs: Option<&[Job]>,
    refs: &HashMap<String, Ref>,
    blocked: &HashSet<String>,
    current: &HashMap<(String, String), Vec<Value>>,
) -> Result<(
    HashMap<String, Archived>,
    HashSet<String>,
    HashMap<String, HashSet<String>>,
)> {
    db.execute_batch(SCHEMA)?;
    prune(db)?;
    scrub_orphans(db)?;
    let complete = jobs.is_some();
    let jobs = jobs.unwrap_or_default();
    let mut st = db.prepare(
        "SELECT hash,account,root,mid,fid,size,stamp,meta,quarantined,bad_meta FROM val_log_proof LIMIT ?1",
    )?;
    let mut proofs: HashMap<String, Proof> = st
        .query_map([MAX_PROOFS as i64 + 1], |r| {
            let raw: String = r.get(7)?;
            Ok((
                r.get(0)?,
                Proof {
                    account: r.get(1)?,
                    root: r.get(2)?,
                    mid: r.get(3)?,
                    fid: r.get(4)?,
                    size: r.get(5)?,
                    stamp: r.get(6)?,
                    meta: valid(&serde_json::from_str(&raw).unwrap_or(Value::Null)),
                    quarantined: r.get(8)?,
                    bad_meta: r.get(9)?,
                },
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    drop(st);
    let mut veto = blocked.clone();
    let mut blocked_meta = HashMap::new();
    // Once capacity is exhausted we cannot remember all contradictions, so
    // disable log recovery rather than silently evict/re-admit old evidence.
    let new_hashes: HashSet<_> = jobs
        .iter()
        .map(|j| hash(&j.record_key))
        .chain(blocked.iter().map(|key| hash(key)))
        .filter(|h| !proofs.contains_key(h))
        .collect();
    let disabled: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM val_log_overflow WHERE id=1)",
        [],
        |r| r.get(0),
    )?;
    if disabled || proofs.len().saturating_add(new_hashes.len()) > MAX_PROOFS {
        db.execute("INSERT OR IGNORE INTO val_log_overflow VALUES(1)", [])?;
        db.execute("DELETE FROM val_log_link", [])?;
        scrub_orphans(db)?;
        veto.extend(jobs.iter().map(|j| j.record_key.clone()));
        return Ok((HashMap::new(), veto, blocked_meta));
    }
    let known_proof_hashes: HashSet<String> = proofs.keys().cloned().collect();
    let by_hash: HashMap<_, _> = rows.iter().map(|r| (hash(&r.key), r)).collect();
    let job_keys: HashMap<_, _> = jobs
        .iter()
        .map(|j| (hash(&j.record_key), j.record_key.as_str()))
        .collect();
    let mut active = HashSet::new();
    let mut changed = HashSet::new();
    // Explicit parser conflicts are remembered even when no valid job remained.
    for key in blocked {
        let h = hash(key);
        if !proofs.contains_key(&h) && proofs.len() >= MAX_PROOFS {
            continue;
        }
        let p = proofs.entry(h.clone()).or_insert_with(|| Proof {
            account: String::new(),
            root: String::new(),
            mid: String::new(),
            fid: String::new(),
            size: 0,
            stamp: 0,
            meta: json!({}),
            quarantined: true,
            bad_meta: 31,
        });
        p.quarantined = true;
        changed.insert(h);
    }
    // Current source-file identity/official facts can invalidate a log proof
    // even after the job no longer appears in either retained log.
    let refs_h: HashMap<_, _> = refs.iter().map(|(k, o)| (hash(k), o)).collect();
    for (h, p) in &mut proofs {
        if p.quarantined {
            continue;
        }
        let source = by_hash.get(h);
        if source.is_some_and(|r| {
            !same_file(p, r)
                || r.kind != Native::Record
                || r.root != p.root
                || r.account != p.account
        }) || refs_h.get(h).is_some_and(|o| {
            o.account != p.account
                || o.root != p.root
                || o.mid != p.mid
                || o.busy
                || (!p.fid.is_empty() && o.size != Some(p.size))
        }) {
            p.quarantined = true;
            changed.insert(h.clone());
        }
    }
    for j in jobs {
        let h = hash(&j.record_key);
        let source = by_hash.get(&h);
        let source_ok = source.is_none_or(|r| {
            r.account == j.account && r.root == j.root_key && r.kind == Native::Record
        });
        let official_ok = refs.get(&j.record_key).is_none_or(|o| {
            o.account == j.account
                && o.root == j.root_key
                && o.mid == j.mid
                && !o.busy
                && source.is_some_and(|r| o.size == Some(r.size))
        });
        if blocked.contains(&j.record_key) || !source_ok || !official_ok || !is_uuid(&j.mid) {
            veto.insert(j.record_key.clone());
            if proofs.contains_key(&h) || proofs.len() < MAX_PROOFS {
                let p = proofs.entry(h.clone()).or_insert_with(|| Proof {
                    account: String::new(),
                    root: String::new(),
                    mid: String::new(),
                    fid: String::new(),
                    size: 0,
                    stamp: 0,
                    meta: json!({}),
                    quarantined: true,
                    bad_meta: 31,
                });
                p.quarantined = true;
                changed.insert(h.clone());
            }
            continue;
        }
        if !proofs.contains_key(&h) && proofs.len() >= MAX_PROOFS {
            veto.insert(j.record_key.clone());
            continue;
        }
        let data = valid(&j.meta);
        let p = proofs.entry(h.clone()).or_insert_with(|| Proof {
            account: j.account.clone(),
            root: j.root_key.clone(),
            mid: j.mid.clone(),
            fid: source.map_or(String::new(), |r| r.fid.clone()),
            size: source.map_or(0, |r| r.size),
            stamp: source.map_or(0, |r| r.stamp),
            meta: json!({}),
            quarantined: false,
            bad_meta: 0,
        });
        if p.account != j.account
            || p.root != j.root_key
            || p.mid != j.mid
            || source.is_some_and(|r| !same_file(p, r))
        {
            p.quarantined = true;
        }
        if !p.quarantined {
            p.bad_meta |= conflicts(&p.meta, &data);
            merge(&mut p.meta, &data);
            clear_mask(&mut p.meta, p.bad_meta);
            active.insert(h.clone());
        }
        changed.insert(h);
    }
    // Compare even an archived job with current authoritative fields, including
    // partial tuples. Missing/placeholder fields are not contradictions.
    for (h, p) in &mut proofs {
        if p.quarantined {
            continue;
        }
        let prior = p.bad_meta;
        for v in current
            .get(&(p.account.clone(), p.mid.clone()))
            .into_iter()
            .flatten()
        {
            p.bad_meta |= conflicts(&p.meta, v);
        }
        if p.bad_meta != prior {
            clear_mask(&mut p.meta, p.bad_meta);
            changed.insert(h.clone());
        }
    }
    // Any native file previously anchored to a proof which develops a
    // contrary official path reference invalidates that proof permanently.
    let mut st = db.prepare("SELECT key,proof,size FROM val_log_link")?;
    let mut q = st.query([])?;
    while let Some(line) = q.next()? {
        let (key, h, size): (String, String, i64) = (line.get(0)?, line.get(1)?, line.get(2)?);
        if let (Some(o), Some(p)) = (refs.get(&key), proofs.get_mut(&h)) {
            if o.account != p.account
                || o.root != p.root
                || o.mid != p.mid
                || o.size != Some(size)
                || o.busy
            {
                p.quarantined = true;
                changed.insert(h);
            }
        }
    }
    drop(q);
    drop(st);
    // Different generation jobs for the very same scoped group must agree.
    // Quarantine contradictory metadata bundles rather than letting the last log
    // left after rotation silently acquire authority.
    let mut groups: HashMap<Group, (Value, u8)> = HashMap::new();
    for p in proofs.values().filter(|p| !p.quarantined) {
        let (seen, bad) = groups.entry(group(p)).or_insert_with(|| (json!({}), 0));
        *bad |= p.bad_meta | conflicts(seen, &p.meta);
        merge(seen, &p.meta);
    }
    for (h, p) in &mut proofs {
        if !p.quarantined {
            let new = p.bad_meta | groups.get(&group(p)).map_or(0, |(_, bad)| *bad);
            if new != p.bad_meta {
                p.bad_meta = new;
                clear_mask(&mut p.meta, new);
                changed.insert(h.clone());
            }
            if new != 0 {
                if let Some(key) = job_keys.get(h) {
                    blocked_meta.insert((*key).to_owned(), mask_keys(new));
                }
            }
        }
        if p.quarantined {
            p.meta = json!({});
            if let Some(key) = job_keys.get(h) {
                veto.insert((*key).to_owned());
            }
            if let Some(r) = by_hash.get(h) {
                veto.insert(r.key.clone());
            }
        }
    }
    for h in changed {
        write_proof(db, &h, &proofs[&h])?;
    }
    if !complete {
        scrub_orphans(db)?;
        return Ok((HashMap::new(), veto, blocked_meta));
    }
    // New archival attachments require live proof in this scan. An old proof
    // alone cannot attach a newly discovered file to history. Also require
    // current job metadata, not merged historic fields, for new attachments.
    let mut linked_count = db.query_row("SELECT count(*) FROM val_log_link", [], |r| {
        r.get::<_, i64>(0)
    })? as usize;
    for j in jobs.iter().filter(|j| !veto.contains(&j.record_key)) {
        let h = hash(&j.record_key);
        let Some(p) = proofs
            .get(&h)
            .filter(|p| !p.quarantined && active.contains(&h))
        else {
            continue;
        };
        let mut fresh = valid(&j.meta);
        clear_mask(&mut fresh, p.bad_meta);
        if p.meta != fresh {
            continue;
        }
        for r in rows.iter().filter(|r| matching(r, p, &h, refs)) {
            if linked_count >= MAX_LINKS {
                break;
            }
            linked_count += db.execute(
                "INSERT OR IGNORE INTO val_log_link VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![r.key, h, r.account, r.root, p.mid, r.fid, r.size, r.stamp],
            )?;
        }
    }
    // Ordinary fresh jobs with no validated file attachments are not
    // retained. Former anchors and conflicts need only hash-only tombstones.
    let mut stmt=db.prepare("SELECT hash FROM val_log_proof p WHERE NOT quarantined AND bad_meta=0 AND NOT EXISTS(SELECT 1 FROM val_log_link WHERE proof=p.hash)")?;
    let unanchored: Vec<String> = stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    drop(stmt);
    for h in unanchored {
        if !known_proof_hashes.contains(&h) {
            db.execute("DELETE FROM val_log_proof WHERE hash=?1", [h])?;
        }
    }
    scrub_orphans(db)?;
    // Validate again at projection, because a path+size/UUID conflict in
    // current native index must never be resolved by historical log data.
    let by_key: HashMap<_, _> = rows.iter().map(|r| (r.key.as_str(), r)).collect();
    let mut st = db.prepare("SELECT key,proof,fid,size,stamp FROM val_log_link LIMIT ?1")?;
    let mut q = st.query([MAX_LINKS as i64 + 1])?;
    let mut out: HashMap<String, Archived> = HashMap::new();
    let mut conflicting = HashSet::new();
    let mut count = 0;
    while let Some(line) = q.next()? {
        count += 1;
        if count > MAX_LINKS {
            return Ok((HashMap::new(), veto, blocked_meta));
        }
        let (key, h, fid, size, stamp): (String, String, String, i64, i64) = (
            line.get(0)?,
            line.get(1)?,
            line.get(2)?,
            line.get(3)?,
            line.get(4)?,
        );
        let Some(r) = by_key.get(key.as_str()) else {
            continue;
        };
        let Some(p) = proofs.get(&h).filter(|p| !p.quarantined) else {
            continue;
        };
        if r.fid != fid
            || r.size != size
            || r.stamp != stamp
            || veto.contains(&key)
            || !matching(r, p, &h, refs)
        {
            continue;
        }
        let entry = out.entry(key.clone()).or_insert_with(|| Archived {
            mid: p.mid.clone(),
            meta: vec![],
        });
        if entry.mid != p.mid {
            conflicting.insert(key);
        } else {
            entry.meta.push(p.meta.clone());
        }
    }
    out.retain(|k, _| !conflicting.contains(k));
    Ok((out, veto, blocked_meta))
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    const A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    struct Fixture {
        db: Connection,
        _tmp: tempfile::TempDir,
        root: String,
        rows: Vec<Row>,
        job: Job,
    }
    impl Fixture {
        fn new() -> Result<Self> {
            let dir = tempfile::tempdir()?;
            let rootpath = dir.path().join("wonderfulVideos123");
            fs::create_dir_all(rootpath.join("record"))?;
            fs::create_dir_all(rootpath.join(A))?;
            let db = Connection::open_in_memory()?;
            db.execute_batch(include_str!("schema.sql"))?;
            let root = file_key(&rootpath);
            db.execute(
                "INSERT INTO sources(path,game,manual) VALUES(?1,'val',0)",
                [rootpath.to_string_lossy().as_ref()],
            )?;
            let paths = [
                rootpath.join("record/20260101-010101.mp4"),
                rootpath
                    .join(A)
                    .join("12345678901234567890123456789012.mp4"),
            ];
            let mut rows = vec![];
            for (i, path) in paths.iter().enumerate() {
                fs::write(path, b"fixture")?;
                let key = file_key(path);
                let (mid, kind) = if i == 0 {
                    ("", Native::Record)
                } else {
                    (A, Native::Group(A.into()))
                };
                let r = Row {
                    id: i as i64 + 1,
                    key: key.clone(),
                    root: root.clone(),
                    account: "123".into(),
                    mid: mid.into(),
                    fid: format!("file{}", i),
                    size: 7,
                    stamp: 1,
                    kind,
                };
                db.execute("INSERT INTO videos(id,key,path,source,game,account,mid,size,stamp,identity,duration,online) VALUES(?1,?2,?3,?4,'val','123',?5,7,1,?6,1,1)",params![r.id,key,path.to_string_lossy(),rootpath.to_string_lossy(),mid,r.fid])?;
                rows.push(r);
            }
            let job = Job {
                record_key: rows[0].key.clone(),
                account: "123".into(),
                mid: A.into(),
                root_key: root.clone(),
                meta: json!({"hero":"Sage","kills":3,"deaths":1,"assists":0}),
            };
            Ok(Self {
                db,
                _tmp: dir,
                root,
                rows,
                job,
            })
        }
        fn run(&self, jobs: Option<&[Job]>) -> Result<HashMap<String, Archived>> {
            Ok(reconcile(
                &self.db,
                &self.rows,
                jobs,
                &HashMap::new(),
                &HashSet::new(),
                &HashMap::new(),
            )?
            .0)
        }
    }
    #[test]
    fn history_survives_complete_log_rotation_but_not_torn_read() -> Result<()> {
        let f = Fixture::new()?;
        assert_eq!(f.run(Some(std::slice::from_ref(&f.job)))?.len(), 2);
        assert!(f.run(None)?.is_empty());
        let m = f.run(Some(&[]))?;
        assert_eq!(m.len(), 2);
        assert_eq!(m[&f.rows[0].key].mid, A);
        assert_eq!(m[&f.rows[1].key].meta[0]["kills"], 3);
        Ok(())
    }
    #[test]
    fn source_path_conflict_quarantines_across_rotations() -> Result<()> {
        let f = Fixture::new()?;
        f.run(Some(std::slice::from_ref(&f.job)))?;
        let mut conflict = f.job.clone();
        conflict.mid = B.into();
        let (m, veto, _) = reconcile(
            &f.db,
            &f.rows,
            Some(&[conflict]),
            &HashMap::new(),
            &HashSet::new(),
            &HashMap::new(),
        )?;
        assert!(m.is_empty());
        assert!(veto.contains(&f.job.record_key));
        assert!(f.run(Some(std::slice::from_ref(&f.job)))?.is_empty());
        Ok(())
    }
    #[test]
    fn conflicting_current_fields_remain_suppressed_after_rotation() -> Result<()> {
        let f = Fixture::new()?;
        f.run(Some(std::slice::from_ref(&f.job)))?;
        let current = HashMap::from([(
            ("123".into(), A.into()),
            vec![json!({"hero":"捷风","kills":5})],
        )]);
        let (m, veto, meta) = reconcile(
            &f.db,
            &f.rows,
            Some(std::slice::from_ref(&f.job)),
            &HashMap::new(),
            &HashSet::new(),
            &current,
        )?;
        assert!(veto.is_empty());
        assert!(meta[&f.job.record_key].contains("kills"));
        assert_eq!(m[&f.rows[0].key].mid, A);
        assert!(f.run(Some(&[]))?[&f.rows[0].key].meta[0]["hero"].is_null());
        assert!(
            f.run(Some(std::slice::from_ref(&f.job)))?[&f.rows[0].key].meta[0]["kills"].is_null()
        );
        Ok(())
    }
    #[test]
    fn deleted_source_groups_and_new_file_cannot_inherit_archived_binding() -> Result<()> {
        let mut f = Fixture::new()?;
        let source = f.rows.remove(0);
        f.db.execute("DELETE FROM videos WHERE key=?1", [&source.key])?;
        assert_eq!(f.run(Some(std::slice::from_ref(&f.job)))?.len(), 1);
        assert_eq!(f.run(Some(&[]))?.len(), 1);
        // A path which had no live identity at observation cannot inherit the old
        // generation job if a different native full record subsequently appears.
        f.rows.push(source);
        let rootpath = f._tmp.path().join("wonderfulVideos123");
        let path = rootpath.join("record/20260101-010101.mp4");
        f.db.execute("INSERT INTO videos(id,key,path,source,game,account,mid,size,stamp,identity,duration,online) VALUES(1,?1,?2,?3,'val','123','',7,1,?4,1,1)",params![f.rows[1].key,path.to_string_lossy(),rootpath.to_string_lossy(),f.rows[1].fid])?;
        assert!(f.run(Some(std::slice::from_ref(&f.job)))?.is_empty());
        Ok(())
    }
    #[test]
    fn replacement_and_confirmed_deletion_remove_attachments() -> Result<()> {
        let mut f = Fixture::new()?;
        f.run(Some(std::slice::from_ref(&f.job)))?;
        f.rows[1].fid = "replaced".into();
        f.db.execute("UPDATE videos SET identity='replaced' WHERE id=2", [])?;
        let m = f.run(Some(&[]))?;
        assert_eq!(m.len(), 1);
        f.rows[0].fid = "replacement".into();
        f.db.execute("UPDATE videos SET identity='replacement' WHERE id=1", [])?;
        assert!(f.run(Some(std::slice::from_ref(&f.job)))?.is_empty());
        Ok(())
    }
    #[test]
    fn offline_preserved_but_reachable_confirmed_deletion_cleaned() -> Result<()> {
        let mut f = Fixture::new()?;
        f.run(Some(std::slice::from_ref(&f.job)))?;
        // A temporarily inaccessible source is not evidence of deletion.
        let offline = f.rows.remove(1);
        let rootpath = f._tmp.path().join("wonderfulVideos123");
        let moved = f._tmp.path().join("renamed");
        fs::rename(&rootpath, &moved)?;
        // Keep source present-but-unavailable rather than a reachable missing root:
        // scanner indexed the same root, but directory temporarily inaccessible
        // on an offline drive would also have an inaccessible parent.
        f.db.execute("UPDATE videos SET online=0 WHERE id=2", [])?;
        fs::rename(&moved, &rootpath)?;
        let m = f.run(Some(&[]))?;
        assert_eq!(m.len(), 1);
        f.rows.push(offline);
        f.db.execute("UPDATE videos SET online=1 WHERE id=2", [])?;
        assert_eq!(f.run(Some(&[]))?.len(), 2);
        let clip = rootpath
            .join(A)
            .join("12345678901234567890123456789012.mp4");
        fs::remove_file(clip)?;
        f.rows.pop();
        f.db.execute("UPDATE videos SET online=0 WHERE id=2", [])?;
        assert_eq!(f.run(Some(&[]))?.len(), 1);
        assert_eq!(
            f.db.query_row("SELECT count(*) FROM val_log_link", [], |r| r
                .get::<_, i64>(0))?,
            1
        );
        Ok(())
    }
    #[test]
    fn orphaned_and_quarantined_proofs_retain_only_hash_and_marker() -> Result<()> {
        let mut f = Fixture::new()?;
        f.run(Some(std::slice::from_ref(&f.job)))?;
        f.rows.clear();
        f.db.execute("DELETE FROM videos", [])?;
        assert!(f.run(Some(&[]))?.is_empty());
        let marker: (
            String,
            String,
            String,
            String,
            String,
            i64,
            i64,
            String,
            bool,
        ) = f.db.query_row(
            "SELECT hash,account,root,mid,fid,size,stamp,meta,quarantined FROM val_log_proof",
            [],
            |r| {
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
                ))
            },
        )?;
        assert_eq!(
            marker,
            (
                hash(&f.job.record_key),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                0,
                0,
                "{}".into(),
                true
            )
        );
        // An unrelated fresh valid job with no reachable/retained file is not
        // even recorded as a fingerprint unless there is a conflict.
        let mut unrelated = f.job.clone();
        unrelated.record_key.push_str("-new");
        f.run(Some(&[unrelated]))?;
        assert_eq!(
            f.db.query_row("SELECT count(*) FROM val_log_proof", [], |r| r
                .get::<_, i64>(0))?,
            1
        );
        Ok(())
    }
    #[test]
    fn rotated_history_does_not_extend_to_new_group_file() -> Result<()> {
        let mut f = Fixture::new()?;
        f.run(Some(std::slice::from_ref(&f.job)))?;
        let root = f._tmp.path().join("wonderfulVideos123");
        let path = root.join(A).join("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4");
        fs::write(&path, b"fixture")?;
        let key = file_key(&path);
        f.db.execute("INSERT INTO videos(id,key,path,source,game,account,mid,size,stamp,identity,duration,online) VALUES(3,?1,?2,?3,'val','123',?4,7,1,'newfile',1,1)",params![key,path.to_string_lossy(),root.to_string_lossy(),A])?;
        f.rows.push(Row {
            id: 3,
            key: key.clone(),
            root: f.root.clone(),
            account: "123".into(),
            mid: A.into(),
            fid: "newfile".into(),
            size: 7,
            stamp: 1,
            kind: Native::Group(A.into()),
        });
        let m = f.run(Some(&[]))?;
        assert_eq!(m.len(), 2);
        assert!(!m.contains_key(&key));
        Ok(())
    }
    #[test]
    fn exact_official_ref_conflict_persists() -> Result<()> {
        let f = Fixture::new()?;
        f.run(Some(std::slice::from_ref(&f.job)))?;
        let refs = HashMap::from([(
            f.rows[1].key.clone(),
            Ref {
                account: "123".into(),
                mid: B.into(),
                root: f.root.clone(),
                size: Some(7),
                busy: false,
            },
        )]);
        assert!(reconcile(
            &f.db,
            &f.rows,
            Some(&[]),
            &refs,
            &HashSet::new(),
            &HashMap::new()
        )?
        .0
        .is_empty());
        assert!(f.run(Some(std::slice::from_ref(&f.job)))?.is_empty());
        Ok(())
    }
}
