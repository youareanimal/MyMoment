//! Read-only association of native LoL whole-record files whose client index
//! has no path+size link. A matching clock alone is never evidence of a match.
use crate::{icreate, library, lol_sessions::Session, *};
use serde_json::{json, Value};

const SEC: i64 = 1_000;
const MATCH_FIELDS: &[&str] = &["time", "hero", "heroEn", "skinId", "map", "mode", "won"];

fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}
fn mid(s: &str) -> bool {
    s.len() == 12 && s.bytes().all(|b| b.is_ascii_digit()) && s.bytes().any(|b| b != b'0')
}
fn name(p: &Path) -> &str {
    p.file_name().and_then(|s| s.to_str()).unwrap_or("")
}
// Auto-cleanup is more conservative than association: a native whole-record
// path can carry recoverable evidence even when logs are currently missing.
pub(crate) fn possible_native_whole(p:&Path)->bool {
    p.extension().is_some_and(|e|e.eq_ignore_ascii_case("mp4"))
        && p.parent().is_some_and(|parent| name(parent).eq_ignore_ascii_case("record")
            && parent.parent().is_some_and(|root|uuid(name(root))))
        && p.file_stem().and_then(|n|n.to_str()).is_some_and(|stem|stem.to_ascii_lowercase().starts_with("record"))
}
fn record_start(p: &Path) -> Option<i64> {
    if !name(p.parent()?).eq_ignore_ascii_case("record") {
        return None;
    }
    let stem = p.file_stem()?.to_str()?.to_ascii_lowercase();
    let date = stem.strip_prefix("record")?;
    if date.len() != 15 {
        return None;
    }
    crate::lol_sessions::local_time(date, "%Y%m%d-%H%M%S")
}

#[derive(Debug)]
struct Native {
    idx: usize,
    id: i64,
    account: String,
    mid: String,
    source: String,
    root: String,
    identity: String,
    path: PathBuf,
    stamp: i64,
    size: i64,
    end: i64,
    duration: i64,
    width: i64,
    height: i64,
    start: Option<i64>,
    official: bool,
    manual: bool,
}

impl Native {
    fn whole(&self, s: &Session) -> bool {
        self.start.is_some_and(|start| {
            start >= s.start - 3 * SEC
                && start <= s.start + 120 * SEC
                && start < s.end
                && self.end >= s.end - 60 * SEC
                && self.end <= s.end + 45 * SEC
        })
    }
    fn clip(&self, s: &Session, before: i64, after: i64) -> bool {
        self.start.is_none()
            && self.end >= s.start.max(s.end - before * SEC)
            && self.end <= s.end + after * SEC
            && self.duration <= s.end - s.start + (before + after) * SEC
    }
    fn same_location(&self, other: &Native) -> bool {
        self.account == other.account
            && self.root == other.root
            && self.source == other.source
            && self.identity != other.identity
    }
}

/// Read only rows that still have the exact native shape. Manual roots can
/// be eligible only for a reconnect proved by an official exact-root clip.
fn natives(db: &Connection, rows: &[Value]) -> Result<Vec<Native>> {
    let indices: HashMap<i64, usize> = rows
        .iter()
        .enumerate()
        .filter_map(|(i, v)| v["id"].as_i64().map(|id| (id, i)))
        .collect();
    let aliases = icreate::legacy_official_aliases(db)?;
    let mut stmt = db.prepare("SELECT v.id,v.account,v.mid,v.path,v.source,v.key,v.identity,v.stamp,v.size,v.duration,v.width,v.height,o.account,o.mid,o.size,o.processing,o.root,o.key IS NOT NULL,s.manual
        FROM videos v JOIN sources s ON s.path=v.source AND s.game='lol'
        LEFT JOIN official o ON o.key=v.key
        WHERE v.game='lol' AND v.online AND NOT v.hidden AND v.issue='' AND v.size>0
          AND v.stamp>0 AND v.duration>0 AND v.width>0 AND v.height>0
          AND v.account IS NOT NULL AND v.mid IS NOT NULL AND v.identity IS NOT NULL")?;
    let mut q = stmt.query([])?;
    let mut result = vec![];
    while let Some(r) = q.next()? {
        let id: i64 = r.get(0)?;
        let Some(&idx) = indices.get(&id) else {
            continue;
        };
        let item = &rows[idx];
        let account: String = r.get(1)?;
        let match_id: String = r.get(2)?;
        let p: PathBuf = PathBuf::from(r.get::<_, String>(3)?);
        let source = PathBuf::from(r.get::<_, String>(4)?);
        let key: String = r.get(5)?;
        let identity: String = r.get(6)?;
        let stamp: i64 = r.get(7)?;
        let size: i64 = r.get(8)?;
        let duration: i64 = r.get(9)?;
        let width: i64 = r.get(10)?;
        let height: i64 = r.get(11)?;
        let official_account: Option<String> = r.get(12)?;
        let official_mid: Option<String> = r.get(13)?;
        let official_size: Option<i64> = r.get(14)?;
        let processing: Option<i64> = r.get(15)?;
        let official_root: Option<String> = r.get(16)?;
        let official: bool = r.get(17)?;
        let manual: bool = r.get(18)?;
        // An occupied but stale/foreign key is never available for association.
        if official
            && (!official_account
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&format!("lol:{account}")))
                || official_mid.as_deref() != Some(match_id.as_str())
                || official_size != Some(size)
                || processing != Some(0))
        {
            continue;
        }
        if !uuid(&account)
            || identity.is_empty()
            || !local_path(&p)
            || !local_path(&source)
            || key != file_key(&p)
            || icreate::key_has_alias_spelling(&key)
            || aliases.contains(&key)
            || item["game"] != "lol"
            || item["account"].as_str() != Some(account.as_str())
            || item["path"].as_str() != p.to_str()
            || item["match"].as_str() != Some(match_id.as_str())
            || item["linked"].as_bool() != Some(official)
            || item["size"].as_i64() != Some(size)
            || item["mtime"].as_i64() != Some(stamp / 1_000_000)
            || item["duration"].as_i64() != Some(duration)
            || item["w"].as_i64() != Some(width)
            || item["h"].as_i64() != Some(height)
            || item["online"] != true
            || item["hidden"] != false
            || item["issue"] != ""
        {
            continue;
        }
        let Some(parent) = p.parent() else { continue };
        let Some(root) = parent.parent() else {
            continue;
        };
        if !name(root).eq_ignore_ascii_case(&account) {
            continue;
        }
        let source_key = file_key(&source);
        let root_key = file_key(root);
        if source_key != root_key && root.parent().is_none_or(|p| file_key(p) != source_key) {
            continue;
        }
        // An exact key/size/match/account claim must also identify this same
        // native UUID root, not a manual copy in a different recording tree.
        if official
            && !official_root.as_deref().is_some_and(|s| {
                let p = Path::new(s);
                local_path(p)
                    && file_key(p) == root_key
                    && !icreate::key_has_alias_spelling(&file_key(p))
            })
        {
            continue;
        }
        // Re-use the native scanner's record shape (below), but do not run
        // cover discovery: this path is used on every library refresh.
        if !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("mp4")) {
            continue;
        }
        let end = stamp / 1_000_000;
        let start = if match_id.is_empty() {
            // A whole-record candidate is unlinked, its filename identifies its
            // local start, and size/mtime/duration must describe the same file.
            let Some(start) = record_start(&p) else {
                continue;
            };
            if official
                || end <= start
                || duration < 60 * SEC
                || duration > 3 * 3600 * SEC
                || (end - start - duration).abs() > 30 * SEC
            {
                continue;
            }
            Some(start)
        } else {
            // A native explicit GameID hash clip, not a manual export.
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            if !mid(&match_id)
                || name(parent) != match_id
                || stem.len() != 32
                || !stem.bytes().all(|b| b.is_ascii_hexdigit())
                || duration > 3 * 3600 * SEC
            {
                continue;
            }
            None
        };
        result.push(Native {
            idx,
            id,
            account,
            mid: match_id,
            source: source_key,
            root: root_key,
            identity,
            path: p,
            stamp,
            size,
            end,
            duration,
            width,
            height,
            start,
            official,
            manual,
        });
    }
    Ok(result)
}

fn verified(db: &Connection, v: &Native) -> bool {
    if !library::verified(db, v.id).is_ok_and(|p| p == v.path) {
        return false;
    }
    // Probe only shortlisted files, not the whole library. Never read mdat.
    if !media::probe(&v.path).is_ok_and(|i| {
        i.duration == v.duration && i.width as i64 == v.width && i.height as i64 == v.height
    }) {
        return false;
    }
    // File must still be the same after header validation.
    library::verified(db, v.id).is_ok_and(|p| p == v.path)
        && v.path
            .metadata()
            .is_ok_and(|m| m.len() as i64 == v.size && stamp(&m) == v.stamp)
}

fn valid_session(s: &Session) -> bool {
    uuid(&s.account)
        && mid(&s.mid)
        && s.start > 0
        && s.end > s.start
        && s.end - s.start <= 3 * 3600 * SEC
}

/// Deduplicate identical observations of one log, but keep conflicting facts
/// separate so an ambiguous session cannot pass unique selection.
fn session_index(sessions: &[Session]) -> HashMap<String, Vec<&Session>> {
    let mut index: HashMap<String, Vec<&Session>> = HashMap::new();
    for s in sessions.iter().filter(|s| valid_session(s)) {
        let peers = index.entry(s.account.to_ascii_lowercase()).or_default();
        if !peers.iter().any(|other| {
            other.mid == s.mid
                && other.start == s.start
                && other.end == s.end
                && other.reconnected == s.reconnected
                && other.closed == s.closed
                && other.hero == s.hero
                && other.skin == s.skin
        }) {
            peers.push(s);
        }
    }
    index
}

fn unique<'a>(peers: &[&'a Session], f: impl Fn(&Session) -> bool) -> Option<&'a Session> {
    let mut iter = peers.iter().copied().filter(|s| f(s));
    let s = iter.next()?;
    if iter.next().is_some() {
        None
    } else {
        Some(s)
    }
}
fn same_session(a: &Session, b: &Session) -> bool {
    std::ptr::eq(a, b)
}
fn reconnect(a: &Session, b: &Session) -> bool {
    if same_session(a, b) || a.mid != b.mid {
        return false;
    }
    let (early, late) = if a.start < b.start { (a, b) } else { (b, a) };
    early.end <= late.start && late.reconnected
}

fn conflicts(items: &[&Value], key: &str) -> bool {
    let mut vals = items.iter().map(|v| &v[key]).filter(|v| present(v));
    vals.next().is_some_and(|first| vals.any(|v| v != first))
}
fn present(v: &Value) -> bool {
    !v.is_null() && v.as_str() != Some("")
}
fn merge_from_anchors(item: &mut Value, anchors: &[&Value]) {
    for key in MATCH_FIELDS {
        if !present(&item[*key]) && !conflicts(anchors, key) {
            if let Some(v) = anchors.iter().map(|a| &a[*key]).find(|v| present(v)) {
                item[*key] = v.clone();
            }
        }
    }
    // KDA cannot be manufactured by assembling three partial counters.
    let fields = ["kills", "deaths", "assists"];
    if fields
        .iter()
        .all(|k| !present(&item[*k]) && !conflicts(anchors, k))
    {
        if let Some([k, d, a]) = anchors.iter().find_map(|v| icreate::verified_kda(v)) {
            item["kills"] = json!(k);
            item["deaths"] = json!(d);
            item["assists"] = json!(a);
        }
    }
}

pub(crate) fn associate(db: &Connection, rows: &mut [Value], sessions: &[Session]) -> Result<()> {
    // Identity-only observations cannot provide timing evidence but conflicting
    // facts for the same account/GameID still disqualify the association.
    let mut known: HashMap<(String, String), (Option<String>, Option<i64>)> = HashMap::new();
    let mut conflicting = HashSet::new();
    for s in sessions.iter().filter(|s| uuid(&s.account) && mid(&s.mid)) {
        let key = (s.account.to_ascii_lowercase(), s.mid.clone());
        let (hero, skin) = known.entry(key.clone()).or_default();
        if hero
            .as_ref()
            .zip(s.hero.as_ref())
            .is_some_and(|(a, b)| !a.eq_ignore_ascii_case(b))
            || skin
                .as_ref()
                .zip(s.skin.as_ref())
                .is_some_and(|(a, b)| a != b)
        {
            conflicting.insert(key);
        }
        if hero.is_none() {
            *hero = s.hero.clone();
        }
        if skin.is_none() {
            *skin = s.skin;
        }
    }
    let sessions = session_index(sessions);
    if sessions.is_empty()
        || !rows.iter().any(|v| {
            v["game"] == "lol"
                && v["online"] == true
                && v["hidden"] == false
                && v["issue"] == ""
                && v["linked"] == false
                && v["match"] == ""
        })
    {
        return Ok(());
    }
    let natives = natives(db, rows)?;
    let mut clips: HashMap<(&str, &str), Vec<&Native>> = HashMap::new();
    for v in natives.iter().filter(|v| v.start.is_none()) {
        clips.entry((&v.account, &v.mid)).or_default().push(v);
    }
    let mut proved = HashMap::<i64, bool>::new();
    let mut confirm = |v: &Native| *proved.entry(v.id).or_insert_with(|| verified(db, v));
    let mut updates = vec![];
    for v in natives.iter().filter(|v| v.start.is_some()) {
        let Some(peers) = sessions.get(&v.account.to_ascii_lowercase()) else {
            continue;
        };
        let Some(s) = unique(peers, |s| v.whole(s)) else {
            continue;
        };
        let key = (v.account.to_ascii_lowercase(), s.mid.clone());
        if conflicting.contains(&key) {
            continue;
        }
        // Any distinct overlapping peer of this account could also explain
        // the recording. Do not infer from an incomplete reconnect timeline.
        let start = v.start.unwrap();
        if peers
            .iter()
            .any(|p| !same_session(s, p) && p.start < v.end && p.end > start)
        {
            continue;
        }
        let Some(anchors) = clips.get(&(v.account.as_str(), s.mid.as_str())) else {
            continue;
        };
        let normal = s.closed
            && !s.reconnected
            && v.end >= s.end - 6 * SEC
            && (v.end - start - v.duration).abs() <= 8 * SEC
            && !peers.iter().any(|p| {
                !same_session(s, p) && (p.mid == s.mid || p.start < v.end && p.end > start)
            });
        let anchors: Vec<_> = anchors
            .iter()
            .copied()
            .filter(|a| {
                if !v.same_location(a) {
                    return false;
                }
                if normal && !v.manual && !a.manual && a.clip(s, 15, 90) {
                    return confirm(a);
                }
                if !a.official {
                    return false;
                }
                // A trusted official clip must identify exactly one non-overlapping
                // sibling session of this same GameID confirmed as a reconnect pair.
                unique(peers, |p| a.clip(p, 120, 120)).is_some_and(|anchor| reconnect(s, anchor))
                    && confirm(a)
            })
            .collect();
        if anchors.is_empty() || !confirm(v) {
            continue;
        }
        let metadata: Vec<_> = anchors
            .iter()
            .filter(|a| a.official)
            .map(|a| &rows[a.idx])
            .collect();
        // Even with an exact GameID, contradictory independent metadata is not
        // sufficient evidence to auto-associate a whole recording.
        if [
            "hero", "heroEn", "skinId", "kills", "deaths", "assists", "won",
        ]
        .iter()
        .any(|key| conflicts(&metadata, key))
            || metadata.iter().any(|m| {
                known.get(&key).is_some_and(|(hero, skin)| {
                    hero.as_deref()
                        .is_some_and(|h| !crate::lol_recovery::agrees(m, h, *skin))
                        || skin.zip(m["skinId"].as_i64()).is_some_and(|(x, y)| x != y)
                })
            })
        {
            continue;
        }
        let mut item = rows[v.idx].clone();
        item["match"] = json!(s.mid);
        merge_from_anchors(&mut item, &metadata);
        // A normal capture's independent native clip need not have an official
        // stat row. The now-proven local session can still supply its champion.
        if let Some((Some(hero), skin)) = known.get(&key) {
            if crate::lol_recovery::agrees(&item, hero, *skin) {
                if !present(&item["heroEn"]) {
                    item["heroEn"] = json!(hero);
                }
                if let Some(id) = skin.filter(|_| item["skinId"].is_null()) {
                    item["skinId"] = json!(id);
                }
            }
        }
        // Keep the original linked=false. Never synthesize official markers,
        // awards, file keys, or a persisted index entry.
        updates.push((v.idx, item));
    }
    for (idx, item) in updates {
        rows[idx] = item;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Local, TimeZone};
    use std::time::Duration;
    const ACCOUNT: &str = "11111111-2222-3333-4444-555555555555";
    const OTHER: &str = "66666666-2222-3333-4444-555555555555";
    const MID: &str = "123456789012";
    const NEXT: &str = "123456789013";

    fn at(h: u32, m: u32, s: u32) -> i64 {
        Local
            .with_ymd_and_hms(2032, 3, 4, h, m, s)
            .single()
            .unwrap()
            .timestamp_millis()
    }

    fn session(account: &str, id: &str, start: i64, end: i64, reconnected: bool) -> Session {
        Session {
            account: account.into(),
            mid: id.into(),
            start,
            end,
            reconnected,
            closed: true,
            hero: Some("Aatrox".into()),
            skin: None,
        }
    }
    fn a() -> Session {
        session(ACCOUNT, MID, at(21, 0, 0), at(21, 17, 0), false)
    }
    fn b() -> Session {
        session(ACCOUNT, MID, at(21, 17, 30), at(21, 27, 0), true)
    }
    fn atom(tag: &[u8; 4], body: Vec<u8>) -> Vec<u8> {
        let mut bytes = Vec::from(((body.len() + 8) as u32).to_be_bytes());
        bytes.extend(tag);
        bytes.extend(body);
        bytes
    }
    fn movie(duration: i64) -> Vec<u8> {
        let mut mvhd = vec![0; 20];
        mvhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
        mvhd[16..].copy_from_slice(&(duration as u32).to_be_bytes());
        let mut hdlr = vec![0; 12];
        hdlr[8..].copy_from_slice(b"vide");
        let mut stsd = vec![0; 44];
        stsd[40..42].copy_from_slice(&1280u16.to_be_bytes());
        stsd[42..].copy_from_slice(&720u16.to_be_bytes());
        let stbl = atom(b"stbl", atom(b"stsd", stsd));
        let mdia = atom(b"mdia", [atom(b"hdlr", hdlr), atom(b"minf", stbl)].concat());
        [
            atom(b"ftyp", b"isom".to_vec()),
            atom(b"moov", [atom(b"mvhd", mvhd), atom(b"trak", mdia)].concat()),
            atom(b"mdat", vec![0; 64]),
        ]
        .concat()
    }

    struct Fixture {
        _tmp: tempfile::TempDir,
        db: Connection,
        root: PathBuf,
        rows: Vec<Value>,
    }
    impl Fixture {
        fn new() -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().join("lolhighlight");
            fs::create_dir(&root).unwrap();
            let db = Connection::open_in_memory().unwrap();
            db.execute_batch(include_str!("schema.sql")).unwrap();
            db.execute(
                "INSERT INTO sources VALUES(?1,'lol',0)",
                [root.to_string_lossy().as_ref()],
            )
            .unwrap();
            Self {
                _tmp: tmp,
                db,
                root,
                rows: vec![],
            }
        }
        fn add(
            &mut self,
            account: &str,
            mid: &str,
            filename: &str,
            end: i64,
            duration: i64,
            official: bool,
        ) -> usize {
            let dir = self
                .root
                .join(account)
                .join(if mid.is_empty() { "record" } else { mid });
            fs::create_dir_all(&dir).unwrap();
            let p = dir.join(filename);
            fs::write(&p, movie(duration)).unwrap();
            File::options()
                .write(true)
                .open(&p)
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_millis(end as u64))
                .unwrap();
            let info = p.metadata().unwrap();
            let st = stamp(&info);
            let size = info.len() as i64;
            let fid = identity(&p).unwrap();
            let key = file_key(&p);
            let id = self.rows.len() as i64 + 1;
            self.db.execute("INSERT INTO videos(id,key,path,game,account,mid,kind,source,size,stamp,identity,duration,width,height,issue)
                    VALUES(?1,?2,?3,'lol',?4,?5,'synthetic',?6,?7,?8,?9,?10,1280,720,'')",
                params![id,key,p.to_string_lossy(),account,mid,self.root.to_string_lossy(),size,st,fid,duration]).unwrap();
            if official {
                self.db
                    .execute(
                        "INSERT INTO official VALUES(?1,?2,?3,?4,'',?5,'{}',0)",
                        params![
                            key,
                            format!("lol:{account}"),
                            mid,
                            self.root.join(account).to_string_lossy(),
                            size
                        ],
                    )
                    .unwrap();
            }
            let mut row = json!({"id":id,"path":p,"game":"lol","account":account,"match":mid,"size":size,
                "mtime":st/1_000_000,"duration":duration,"w":1280,"h":720,"online":true,
                "hidden":false,"issue":"","linked":official});
            if official {
                row["heroEn"] = json!("Aatrox");
                row["kills"] = json!(3);
                row["deaths"] = json!(4);
                row["assists"] = json!(12);
            }
            self.rows.push(row);
            (id - 1) as usize
        }
        fn first(&mut self) -> usize {
            self.add(
                ACCOUNT,
                MID,
                "11111111111111111111111111111111.mp4",
                at(21, 17, 8),
                15 * SEC,
                true,
            )
        }
        fn later(&mut self) -> usize {
            self.add(
                ACCOUNT,
                "",
                "record20320304-211741.mp4",
                at(21, 27, 6),
                565 * SEC,
                false,
            )
        }
        fn normal(&mut self) -> usize {
            self.add(
                ACCOUNT,
                "",
                "record20320304-210023.mp4",
                at(21, 17, 6),
                1003 * SEC,
                false,
            )
        }
        fn fresh_clip(&mut self) -> usize {
            self.add(
                ACCOUNT,
                MID,
                "22222222222222222222222222222222.mp4",
                at(21, 17, 9),
                15 * SEC,
                false,
            )
        }
        fn apply(&mut self, sessions: &[Session]) {
            associate(&self.db, &mut self.rows, sessions).unwrap();
        }
        fn path(&self, i: usize) -> PathBuf {
            PathBuf::from(self.rows[i]["path"].as_str().unwrap())
        }
    }

    #[test]
    fn reconnect_uses_only_verified_native_official_anchor_without_claiming_official_link() {
        let mut f = Fixture::new();
        let rec = f.later();
        f.first();
        let sessions = [a(), b(), b()];
        f.apply(&sessions);
        assert_eq!(f.rows[rec]["match"], MID);
        assert_eq!(f.rows[rec]["linked"], false);
        assert_eq!(f.rows[rec]["heroEn"], "Aatrox");
        assert_eq!(f.rows[rec]["kills"], 3);
        let id = f.rows[rec]["id"].as_i64().unwrap();
        let mid: String =
            f.db.query_row("SELECT mid FROM videos WHERE id=?1", [id], |r| r.get(0))
                .unwrap();
        assert!(mid.is_empty());
        // Rebuilding the list repeatedly must not persist the association.
        let snapshot = f.rows.clone();
        f.apply(&sessions);
        assert_eq!(f.rows, snapshot);
    }

    #[test]
    fn manual_native_source_requires_official_root_proof() {
        let mut f = Fixture::new();
        let rec = f.later();
        f.first();
        f.db.execute("UPDATE sources SET manual=1", []).unwrap();
        f.apply(&[a(), b()]);
        assert_eq!(f.rows[rec]["match"], MID);

        let mut f = Fixture::new();
        let rec = f.normal();
        f.fresh_clip();
        f.db.execute("UPDATE sources SET manual=1", []).unwrap();
        f.apply(&[a()]);
        assert_eq!(f.rows[rec]["match"], "");
        let mut f = Fixture::new();
        let rec = f.later();
        f.first();
        f.db.execute("UPDATE sources SET manual=1", []).unwrap();
        f.db.execute(
            "UPDATE official SET root=?1",
            [f.root
                .join("Archive")
                .join(ACCOUNT)
                .to_string_lossy()
                .as_ref()],
        )
        .unwrap();
        f.apply(&[a(), b()]);
        assert_eq!(f.rows[rec]["match"], "");
    }

    #[test]
    fn normal_record_requires_separate_exact_native_clip() {
        let mut f = Fixture::new();
        let rec = f.normal();
        f.apply(&[a()]);
        assert_eq!(f.rows[rec]["match"], "");
        f.fresh_clip();
        f.apply(&[a()]);
        assert_eq!(f.rows[rec]["match"], MID);
        assert_eq!(f.rows[rec]["linked"], false);
        assert!(f.rows[rec]["kills"].is_null());
    }

    #[test]
    fn conflicting_or_missing_sessions_do_not_associate() {
        let mut f = Fixture::new();
        let rec = f.later();
        f.first();
        for sessions in [
            vec![],
            vec![a()],
            vec![b()],
            vec![a(), session(OTHER, MID, b().start, b().end, true)],
            vec![a(), session(ACCOUNT, NEXT, b().start, b().end, true)],
            vec![a(), session(ACCOUNT, MID, b().start, b().end, false)],
            vec![a(), b(), session(ACCOUNT, NEXT, b().start, b().end, true)],
            vec![a(), b(), session(ACCOUNT, NEXT, a().start, a().end, false)],
            vec![a(), session(ACCOUNT, MID, a().end - SEC, b().end, true)],
        ] {
            f.apply(&sessions);
            assert_eq!(f.rows[rec]["match"], "");
        }
    }

    #[test]
    fn stale_or_foreign_evidence_and_manual_sources_are_rejected() {
        for case in 0..11 {
            let mut f = Fixture::new();
            let rec = f.later();
            let clip = f.first();
            match case {
                0 => {
                    fs::write(f.path(clip), b"invalid").unwrap();
                }
                1 => {
                    fs::write(f.path(rec), b"changed").unwrap();
                }
                2 => {
                    f.db.execute("UPDATE sources SET manual=1", []).unwrap();
                    f.db.execute("UPDATE official SET root=''", []).unwrap();
                }
                3 => {
                    f.db.execute("UPDATE official SET account=?1", [format!("lol:{OTHER}")])
                        .unwrap();
                }
                4 => {
                    f.db.execute("UPDATE official SET size=size+1", []).unwrap();
                }
                5 => {
                    f.db.execute(
                        "UPDATE videos SET online=0 WHERE id=?1",
                        [f.rows[clip]["id"].as_i64().unwrap()],
                    )
                    .unwrap();
                }
                6 => {
                    f.db.execute(
                        "UPDATE videos SET hidden=1 WHERE id=?1",
                        [f.rows[rec]["id"].as_i64().unwrap()],
                    )
                    .unwrap();
                }
                7 => {
                    f.db.execute("UPDATE official SET processing=1", [])
                        .unwrap();
                }
                8 => {
                    File::options()
                        .write(true)
                        .open(f.path(rec))
                        .unwrap()
                        .set_modified(
                            UNIX_EPOCH + Duration::from_millis((at(21, 27, 6) + SEC) as u64),
                        )
                        .unwrap();
                }
                9 => {
                    // Same length and timestamp, but a replacement inode.
                    let path = f.path(clip);
                    let old = path.with_extension("old");
                    let before = path.metadata().unwrap().modified().unwrap();
                    fs::rename(&path, &old).unwrap();
                    fs::copy(&old, &path).unwrap();
                    File::options()
                        .write(true)
                        .open(&path)
                        .unwrap()
                        .set_modified(before)
                        .unwrap();
                }
                _ => {
                    let source = f.root.parent().unwrap().to_string_lossy();
                    f.db.execute("INSERT INTO sources VALUES(?1,'lol',0)", [source.as_ref()])
                        .unwrap();
                    f.db.execute(
                        "UPDATE videos SET source=?1 WHERE id=?2",
                        params![source, f.rows[clip]["id"].as_i64().unwrap()],
                    )
                    .unwrap();
                }
            }
            f.apply(&[a(), b()]);
            assert_eq!(f.rows[rec]["match"], "", "case {case}");
        }
    }

    #[test]
    fn foreign_account_and_other_game_never_associate() {
        let mut f = Fixture::new();
        let rec = f.later();
        f.add(
            OTHER,
            MID,
            "33333333333333333333333333333333.mp4",
            at(21, 17, 8),
            15 * SEC,
            true,
        );
        let val = f.rows[rec].clone();
        let mut val = val;
        val["game"] = json!("val");
        val["id"] = json!(1000);
        f.rows.push(val.clone());
        f.apply(&[a(), b(), session(OTHER, MID, a().start, a().end, false)]);
        assert_eq!(f.rows[rec]["match"], "");
        assert_eq!(f.rows.last().unwrap(), &val);
    }

    #[test]
    fn conflicting_anchor_metadata_does_not_assign_game_or_assemble_false_kda() {
        let mut f = Fixture::new();
        let rec = f.later();
        f.first();
        let second = f.add(
            ACCOUNT,
            MID,
            "44444444444444444444444444444444.mp4",
            at(21, 17, 6),
            12 * SEC,
            true,
        );
        f.rows[second]["kills"] = json!(7);
        f.apply(&[a(), b()]);
        assert_eq!(f.rows[rec]["match"], "");
        f.rows[second]["kills"] = json!(3);
        for i in [1, 2] {
            f.rows[i]["kills"] = Value::Null;
            f.rows[i]["assists"] = Value::Null;
        }
        let mut contradiction = b();
        contradiction.hero = Some("Ahri".into());
        contradiction.start = 0;
        contradiction.end = 0;
        f.apply(&[a(), b(), contradiction]);
        assert_eq!(f.rows[rec]["match"], "");
        f.apply(&[a(), b()]);
        assert_eq!(f.rows[rec]["match"], MID);
        assert!(f.rows[rec]["kills"].is_null());
        assert!(f.rows[rec]["deaths"].is_null());
    }
}
