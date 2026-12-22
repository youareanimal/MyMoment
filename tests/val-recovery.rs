//! End-to-end regressions using the real scanner and library read model.
//! All paths, account identifiers, matches and log records are synthetic.
use moment::{file_key, list_library, open, scan_with_lol_log_roots, Environment};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

const A: &str = "111111";
const B: &str = "222222";
const ONE: &str = "01000000-0000-4000-8000-000000000001";
const TWO: &str = "02000000-0000-4000-8000-000000000002";
const THREE: &str = "03000000-0000-4000-8000-000000000003";
const FOUR: &str = "04000000-0000-4000-8000-000000000004";
const CLIP: &str = "1234567890abcdef1234567890abcdef.mp4";
const CLIP2: &str = "abcdef1234567890abcdef1234567890.mp4";
const RECORD: &str = "20260101-143105.mp4";

fn atom(tag: &[u8; 4], body: Vec<u8>) -> Vec<u8> {
    let mut v = Vec::from(((body.len() + 8) as u32).to_be_bytes());
    v.extend(tag);
    v.extend(body);
    v
}
fn video(path: &Path) -> anyhow::Result<()> {
    let mut mvhd = vec![0; 20];
    mvhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
    mvhd[16..].copy_from_slice(&8000u32.to_be_bytes());
    let mut hdlr = vec![0; 12];
    hdlr[8..].copy_from_slice(b"vide");
    let mut stsd = vec![0; 44];
    stsd[40..42].copy_from_slice(&1280u16.to_be_bytes());
    stsd[42..].copy_from_slice(&720u16.to_be_bytes());
    let stbl = atom(b"stbl", atom(b"stsd", stsd));
    let mdia = atom(b"mdia", [atom(b"hdlr", hdlr), atom(b"minf", stbl)].concat());
    let movie = [
        atom(b"ftyp", b"isom".to_vec()),
        atom(b"moov", [atom(b"mvhd", mvhd), atom(b"trak", mdia)].concat()),
        atom(b"mdat", vec![0; 100]),
    ]
    .concat();
    fs::create_dir_all(path.parent().unwrap())?;
    fs::write(path, movie)?;
    fs::File::options()
        .write(true)
        .open(path)?
        .set_modified(UNIX_EPOCH + Duration::from_secs(1_700_000_000))?;
    Ok(())
}

struct Fixture {
    _temp: tempfile::TempDir,
    env: Environment,
    db: Connection,
}
impl Fixture {
    fn new() -> anyhow::Result<Self> {
        let temp = tempfile::tempdir()?;
        let env = Environment {
            profile: temp.path().to_owned(),
            videos: temp.path().join("videos"),
            roaming: temp.path().join("roam"),
            drives: vec![],
        };
        let db = open(&temp.path().join("index"))?;
        Ok(Self {
            _temp: temp,
            env,
            db,
        })
    }
    fn account(&self, a: &str) -> PathBuf {
        self.env.videos.join(format!("wonderfulVideos{a}"))
    }
    fn clip(&self, a: &str, mid: &str, name: &str) -> anyhow::Result<PathBuf> {
        let path = self.account(a).join(mid).join(name);
        video(&path)?;
        Ok(path)
    }
    fn record(&self, a: &str, name: &str) -> PathBuf {
        self.account(a).join("record").join(name)
    }
    fn logs(&self, jobs: &[Value]) -> anyhow::Result<()> {
        let dir = self.env.roaming.join("ACLOS/logs");
        fs::create_dir_all(&dir)?;
        fs::write(
            dir.join("highlight.log"),
            format!(
                "[01-01 15:08:01] ==wonderful-log==> first request data is {}\n",
                serde_json::to_string(jobs)?
            ),
        )?;
        Ok(())
    }
    fn scan(&mut self) -> anyhow::Result<Value> {
        scan_with_lol_log_roots(&mut self.db, &self.env, &[])?;
        list_library(&self.db)
    }
}
fn row<'a>(data: &'a Value, p: &Path) -> &'a Value {
    data["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["path"].as_str() == p.to_str())
        .expect("fixture recording must stay in the real library")
}
fn job(path: &Path, mid: &str, hero: &str) -> Value {
    json!({"films":[{"recordSrc":path.to_string_lossy()}],"gameInfo":{
        "matches_id":mid,"agent":{"agent_name":hero},"map":{"map_id":"/Game/Maps/Duality/Duality"},
        "stats":{"kills":6,"deaths":8,"assists":11,"rounds_won":7,"rounds_lost":13,
                 "has_won":false,"mode_name":"/Game/GameModes/Bomb/competitive"},
        "gameStartTime":"2026-01-01 14:31:10.000","gameEndTime":"2026-01-01 15:06:47.000"}})
}

#[test]
fn discovered_tilde_root_matches_its_own_spelling_but_not_aliases() -> anyhow::Result<()> {
    let mut f = Fixture::new()?;
    f.env.videos = f.env.profile.join("SYNTH~1").join("videos");
    let full = f.record(A, RECORD);
    let clip = f.clip(A, ONE, CLIP)?;
    video(&full)?;
    let other_root = f
        .env
        .profile
        .join("other")
        .join(format!("wonderfulVideos{A}"));
    let foreign = other_root.join("record").join(RECORD);
    video(&foreign)?;
    let short_account = f.env.videos.join("WONDER~1").join("record").join(RECORD);
    let short_record = f.account(A).join("RECORD~1").join(RECORD);
    let short_file = f.record(A, "202601~1.mp4");
    f.logs(&[
        job(&full, ONE, "Sage"),
        job(&foreign, TWO, "Jett"),
        job(&short_account, TWO, "Jett"),
        job(&short_record, TWO, "Jett"),
        job(&short_file, TWO, "Jett"),
    ])?;
    let unrelated = f.clip(A, TWO, CLIP)?;
    let list = f.scan()?;
    assert_eq!(row(&list, &full)["match"], ONE);
    assert_eq!(row(&list, &full)["valorantSources"]["match"], "log");
    assert_eq!(row(&list, &clip)["hero"], "Sage");
    assert!(row(&list, &unrelated)["hero"].is_null());
    Ok(())
}

#[test]
fn native_job_recovers_full_record_and_missing_source_group_but_not_other_accounts(
) -> anyhow::Result<()> {
    let mut f = Fixture::new()?;
    let full = f.record(A, RECORD);
    video(&full)?;
    let h1 = f.clip(A, ONE, CLIP)?;
    let h2 = f.clip(A, ONE, CLIP2)?;
    let old = f.clip(A, TWO, CLIP)?;
    let other = f.clip(B, ONE, CLIP)?;
    let missing = f.record(A, "20260101-191105.mp4");
    assert!(!missing.exists());
    f.logs(&[job(&full, ONE, "Sage"), job(&missing, TWO, "Jett")])?;
    let list = f.scan()?;
    let r = row(&list, &full);
    assert_eq!(r["match"], ONE);
    assert_eq!(r["linked"], false); // explicitly not an invented official video row
    assert_eq!(r["valorantSources"]["match"], "log");
    for path in [&full, &h1, &h2] {
        let v = row(&list, path);
        assert_eq!(v["match"], ONE);
        assert_eq!(v["hero"], "Sage");
        assert_eq!(v["kills"], 6);
        assert_eq!(v["deaths"], 8);
        assert_eq!(v["assists"], 11);
        assert_eq!(v["forScore"], 7);
        assert_eq!(v["againstScore"], 13);
        assert_eq!(v["map"], "Duality");
        assert_eq!(v["mode"], "competitive");
    }
    assert_eq!(row(&list, &old)["hero"], "Jett");
    assert_eq!(row(&list, &other)["match"], ONE);
    assert!(row(&list, &other)["hero"].is_null());
    assert!(row(&list, &other)["kills"].is_null());
    assert_eq!(
        f.db.query_row("SELECT count(*) FROM official", [], |r| r.get::<_, i64>(0))?,
        0
    );
    // A stale projection must not follow a file when its scanner identity changes.
    // Simulate scanner's verified replacement identity directly on the app's DB;
    // no official files or client data are altered by this test.
    f.db.execute(
        "UPDATE videos SET identity='replacement' WHERE key=?1",
        [file_key(&full)],
    )?;
    let stale = list_library(&f.db)?;
    assert_eq!(row(&stale, &full)["match"], "");
    assert!(row(&stale, &full)["hero"].is_null());
    Ok(())
}

#[test]
fn conflicting_tasks_cannot_group_a_record_and_authoritative_data_wins() -> anyhow::Result<()> {
    let mut f = Fixture::new()?;
    let full = f.record(A, RECORD);
    video(&full)?;
    let h1 = f.clip(A, ONE, CLIP)?;
    let h2 = f.clip(A, TWO, CLIP)?;
    let h3 = f.clip(A, THREE, CLIP)?;
    f.logs(&[
        job(&full, ONE, "Sage"),
        job(&full, TWO, "Jett"),
        job(&f.record(A, "20260101-041719.mp4"), THREE, "Sage"),
    ])?;
    f.db.execute(
        "INSERT INTO matches VALUES(?1,?2,?3)",
        params![
            A,
            THREE,
            json!({"hero":"Phoenix","kills":21,"deaths":9,"assists":4,"won":true,"forScore":13,
               "againstScore":5,"map":"Duality","mode":"competitive"})
            .to_string()
        ],
    )?;
    let list = f.scan()?;
    let r = row(&list, &full);
    assert_eq!(r["match"], "");
    assert!(r["hero"].is_null());
    // No mutually conflicting task contributes facts, even to native UUID clips.
    assert!(row(&list, &h1)["hero"].is_null());
    assert!(row(&list, &h2)["hero"].is_null());
    let current = row(&list, &h3);
    assert_eq!(current["hero"], "Phoenix");
    assert_eq!(current["kills"], 21);
    assert_eq!(current["valorantSources"]["hero"], "index");
    Ok(())
}

#[test]
fn award_only_and_retained_exact_history_are_distinct_evidence() -> anyhow::Result<()> {
    let mut f = Fixture::new()?;
    let badge = f.clip(A, ONE, CLIP)?;
    let historical = f.clip(A, TWO, CLIP)?;
    let opposite = f.clip(B, TWO, CLIP)?;
    f.db.execute("INSERT INTO snapshots VALUES(?1,?2,'mvp')", params![A, ONE])?;
    let list = f.scan()?;
    let v = row(&list, &badge);
    assert_eq!(v["award"], "mvp");
    assert_eq!(v["valorantSources"]["award"], "index");
    assert!(v["hero"].is_null());
    assert!(v["kills"].is_null());
    let key = file_key(&historical);
    // Fixture for a previously validated history row after official rotation.
    // The exact capture/rotation/rollback implementation is also tested in the
    // val_history module, without opening protected upstream caches.
    f.db.execute(
        "INSERT INTO val_history(key,account,mid,source,size,stamp,identity,meta,award)
        SELECT key,account,mid,source,size,stamp,identity,?2,'svp' FROM videos WHERE key=?1",
        params![
            key,
            json!({"hero":"Sova","kills":15,"deaths":7,"assists":11}).to_string()
        ],
    )?;
    let list = f.scan()?;
    let v = row(&list, &historical);
    assert_eq!(v["hero"], "Sova");
    assert_eq!(v["kills"], 15);
    assert_eq!(v["award"], "svp");
    assert_eq!(v["valorantSources"]["hero"], "history");
    assert_eq!(v["linked"], false);
    assert!(row(&list, &opposite)["hero"].is_null());
    // Newly available contradictory official metadata outranks history.
    f.db.execute(
        "INSERT INTO matches VALUES(?1,?2,?3)",
        params![
            A,
            TWO,
            json!({"hero":"Breach","kills":17,"deaths":8,"assists":12}).to_string()
        ],
    )?;
    let list = f.scan()?;
    assert_eq!(row(&list, &historical)["hero"], "Breach");
    assert_eq!(row(&list, &historical)["kills"], 17);
    f.db.execute(
        "DELETE FROM matches WHERE account=?1 AND mid=?2",
        params![A, TWO],
    )?;
    let list = f.scan()?;
    assert!(row(&list, &historical)["hero"].is_null());
    assert!(row(&list, &historical)["kills"].is_null());
    // User deleting the actual file then rescanning prunes exact history.
    fs::remove_file(&historical)?;
    let _ = f.scan()?;
    assert_eq!(
        f.db.query_row(
            "SELECT count(*) FROM val_history WHERE key=?1",
            [key],
            |r| r.get::<_, i64>(0)
        )?,
        0
    );
    Ok(())
}

#[test]
fn malformed_job_snapshot_replaces_stale_projection_not_native_folder_group() -> anyhow::Result<()>
{
    let mut f = Fixture::new()?;
    let full = f.record(A, RECORD);
    video(&full)?;
    let group = f.clip(A, FOUR, CLIP)?;
    f.logs(&[job(&full, FOUR, "Sage")])?;
    let list = f.scan()?;
    assert_eq!(row(&list, &full)["match"], FOUR);
    // A new torn native log is not safe to parse, since it could contain an
    // incompatible job. Re-reading must not leave a stale association visible.
    let log = f.env.roaming.join("ACLOS/logs/highlight.log");
    fs::write(
        log,
        b"[01-01 15:08:01] ==wonderful-log==> first request data is [",
    )?;
    let list = f.scan()?;
    assert_eq!(row(&list, &full)["match"], "");
    assert!(row(&list, &full)["hero"].is_null());
    assert_eq!(row(&list, &group)["match"], FOUR);
    assert!(row(&list, &group)["hero"].is_null());
    Ok(())
}

#[test]
fn valid_log_rotation_keeps_identity_bound_facts_but_replacement_cannot_rebind(
) -> anyhow::Result<()> {
    let mut f = Fixture::new()?;
    let full = f.record(A, RECORD);
    video(&full)?;
    let group = f.clip(A, ONE, CLIP)?;
    f.logs(&[job(&full, ONE, "Sage")])?;
    let list = f.scan()?;
    assert_eq!(row(&list, &full)["match"], ONE);
    assert_eq!(row(&list, &group)["hero"], "Sage");
    // Empty, complete snapshot after ordinary log rotation.
    f.logs(&[])?;
    let list = f.scan()?;
    assert_eq!(row(&list, &full)["match"], ONE);
    assert_eq!(row(&list, &full)["valorantSources"]["match"], "archivedLog");
    assert_eq!(row(&list, &group)["hero"], "Sage");
    assert_eq!(row(&list, &group)["valorantSources"]["hero"], "archivedLog");
    // New physical file at the same native name, with a different stable stamp.
    fs::remove_file(&full)?;
    video(&full)?;
    fs::File::options()
        .write(true)
        .open(&full)?
        .set_modified(UNIX_EPOCH + Duration::from_secs(1_700_000_100))?;
    let list = f.scan()?;
    assert_eq!(row(&list, &full)["match"], "");
    assert!(row(&list, &full)["hero"].is_null());
    Ok(())
}

#[test]
fn genuine_log_fills_placeholder_without_persisting_a_false_conflict() -> anyhow::Result<()> {
    let mut f = Fixture::new()?;
    let clip = f.clip(A, ONE, CLIP)?;
    let original = f.record(A, RECORD);
    video(&original)?;
    f.logs(&[job(&original, ONE, "Sage")])?;
    for placeholder in ["AbilityDraftAgent", "unknown", "未识别"] {
        f.db.execute(
            "INSERT OR REPLACE INTO matches VALUES(?1,?2,?3)",
            params![
                A,
                ONE,
                json!({"hero":placeholder, "map":"unknown"}).to_string()
            ],
        )?;
        let list = f.scan()?;
        assert_eq!(row(&list, &clip)["hero"], "Sage");
        assert_eq!(row(&list, &original)["match"], ONE);
        assert_eq!(row(&list, &clip)["valorantSources"]["hero"], "log");
    }
    // Rotation must not revive placeholders or forget the genuine source.
    f.logs(&[])?;
    let list = f.scan()?;
    assert_eq!(row(&list, &clip)["hero"], "Sage");
    assert_eq!(row(&list, &clip)["valorantSources"]["hero"], "archivedLog");
    // A subsequently observed real contradictory agent outranks and masks the
    // old value even after current match metadata disappears again.
    f.db.execute(
        "UPDATE matches SET meta=?3 WHERE account=?1 AND mid=?2",
        params![A, ONE, json!({"hero":"Jett"}).to_string()],
    )?;
    let list = f.scan()?;
    assert_eq!(row(&list, &clip)["hero"], "Jett");
    f.db.execute(
        "DELETE FROM matches WHERE account=?1 AND mid=?2",
        params![A, ONE],
    )?;
    let list = f.scan()?;
    assert!(row(&list, &clip)["hero"].is_null());
    assert_eq!(row(&list, &original)["match"], ONE);
    Ok(())
}

#[test]
fn localized_official_labels_do_not_quarantine_equivalent_native_job_fields() -> anyhow::Result<()>
{
    let mut f = Fixture::new()?;
    let source = f.record(A, RECORD);
    let clip = f.clip(A, ONE, CLIP)?;
    video(&source)?;
    f.logs(&[job(&source, ONE, "Sage")])?;
    f.db.execute(
        "INSERT INTO matches VALUES(?1,?2,?3)",
        params![
            A,
            ONE,
            json!({"hero":"贤者","map":"源工重镇","mode":"竞技模式"}).to_string()
        ],
    )?;
    let now = f.scan()?;
    assert_eq!(row(&now, &clip)["hero"], "贤者");
    assert_eq!(row(&now, &source)["match"], ONE);
    f.db.execute("DELETE FROM matches", [])?;
    f.logs(&[])?;
    let past = f.scan()?;
    let v = row(&past, &clip);
    assert_eq!(v["hero"], "Sage");
    assert_eq!(v["map"], "Duality");
    assert_eq!(v["mode"], "competitive");
    assert_eq!(v["valorantSources"]["hero"], "archivedLog");
    assert_eq!(row(&past, &source)["match"], ONE);
    Ok(())
}
