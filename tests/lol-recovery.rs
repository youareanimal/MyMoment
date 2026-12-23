//! End-to-end native scanner/list API regression fixtures. The scan core and
//! list entry are the production ones; only the plaintext log directory is
//! injected to isolate these tests from a developer's real installations.
//! No game process, real player data, protected caches, or network calls.
use chrono::{Local, NaiveDateTime, TimeZone};
use moment::*;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};
use tempfile::TempDir;

const OWNER: &str = "11111111-2222-4333-8444-555555555555";
const OTHER: &str = "99999999-2222-4333-8444-555555555555";
const MID: &str = "123456789012";
const NEXT: &str = "123456789013";
const THIRD: &str = "123456789014";
const FOURTH: &str = "123456789015";
const HASH: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4";

fn timestamp(date: &str) -> i64 {
    Local
        .from_local_datetime(&NaiveDateTime::parse_from_str(date, "%Y-%m-%dT%H-%M-%S").unwrap())
        .single()
        .expect("Synthetic date is an ordinary local noon")
        .timestamp_millis()
}
fn set_stamp(path: &Path, ms: i64) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_millis(ms as u64))
        .unwrap();
}
fn atom(tag: &[u8; 4], body: Vec<u8>) -> Vec<u8> {
    let mut out = Vec::from(((body.len() + 8) as u32).to_be_bytes());
    out.extend(tag);
    out.extend(body);
    out
}
fn video(folder: &Path, name: &str, end: i64, duration: u32) -> PathBuf {
    fs::create_dir_all(folder).unwrap();
    let mut mvhd = vec![0; 20];
    mvhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
    mvhd[16..].copy_from_slice(&duration.to_be_bytes());
    let mut hdlr = vec![0; 12];
    hdlr[8..].copy_from_slice(b"vide");
    let mut stsd = vec![0; 44];
    stsd[40..42].copy_from_slice(&1280u16.to_be_bytes());
    stsd[42..].copy_from_slice(&720u16.to_be_bytes());
    let mdia = atom(
        b"mdia",
        [
            atom(b"hdlr", hdlr),
            atom(b"minf", atom(b"stbl", atom(b"stsd", stsd))),
        ]
        .concat(),
    );
    let body = [
        atom(b"ftyp", b"isom".to_vec()),
        atom(b"moov", [atom(b"mvhd", mvhd), atom(b"trak", mdia)].concat()),
        atom(b"mdat", vec![0; 100]),
    ]
    .concat();
    let path = folder.join(name);
    fs::write(&path, body).unwrap();
    set_stamp(&path, end);
    path
}

struct Fixture {
    _root: TempDir,
    env: Environment,
    db: Connection,
    logs: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("synthetic-profile");
        let drive = root.path().join("synthetic-drive");
        let env = Environment {
            profile: profile.clone(),
            videos: profile.join("videos"),
            roaming: profile.join("roaming"),
            drives: vec![drive.clone()],
        };
        let logs = drive.join("Program Files/League of Legends Fixture/Game/Logs/GameLogs");
        fs::create_dir_all(&logs).unwrap();
        let db = open(&root.path().join("index")).unwrap();
        Self {
            _root: root,
            env,
            db,
            logs,
        }
    }
    fn native(&self, account: &str) -> PathBuf {
        self.env.videos.join("lolhighlight").join(account)
    }
    fn log(
        &self,
        folder: &str,
        account: &str,
        mid: &str,
        hero: &str,
        skin: &str,
        elapsed: i64,
        reconnect: bool,
    ) {
        let dir = self.logs.join(folder);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{folder}_r3dlog.txt"));
        let conn = if reconnect {
            "000006.000| ALWAYS| CONN| Local Player has received reconnection confirmation.\n"
        } else {
            ""
        };
        fs::write(
            &path,
            format!(
                concat!(
                    "000000.050| ALWAYS| GSD| GameID({mid})\n",
                    "000002.002| ALWAYS| ROST| CONNECTION READY | **LOCAL** Champion({hero}) {skin} PUUID({account})\n",
                    "000004.986| ALWAYS| FLOW| Received Game Start Packet.\n",
                    "{conn}{elapsed:06}.000| ALWAYS| FLOW| LCU Game End Status: GAMEFLOW_EVENT.GAME_EXIT_EARLY Result: 200: SUCCESS\n",
                ),
                mid = mid,
                hero = hero,
                skin = skin,
                account = account,
                conn = conn,
                elapsed = elapsed
            )
        ).unwrap();
        set_stamp(&path, timestamp(folder) + elapsed * 1000);
    }
    fn match_meta(&self, account: &str, mid: &str, data: Value) {
        self.db
            .execute(
                "INSERT OR REPLACE INTO matches(account,mid,meta) VALUES(?1,?2,?3)",
                params![format!("lol:{account}"), mid, data.to_string()],
            )
            .unwrap();
    }
    fn bind_official(&self, account: &str, mid: &str, path: &Path) {
        // Only the application's own derived mirror, not a game file. No
        // crypto or protected client inputs are constructed or accessed.
        self.db
            .execute(
                "INSERT INTO official(key,account,mid,root,poster,size,extra,processing)
             VALUES(?1,?2,?3,?4,'',?5,'{}',0)",
                params![
                    file_key(path),
                    format!("lol:{account}"),
                    mid,
                    path.parent().unwrap().parent().unwrap().to_string_lossy(),
                    fs::metadata(path).unwrap().len() as i64
                ],
            )
            .unwrap();
    }
    fn scan(&mut self) -> Report {
        scan_with_lol_log_roots(&mut self.db, &self.env, std::slice::from_ref(&self.logs)).unwrap()
    }
    fn list(&self) -> Value {
        list_library(&self.db).unwrap()
    }
}

fn item<'a>(list: &'a Value, path: &Path) -> &'a Value {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["path"].as_str() == path.to_str())
        .expect("Synthetic recording is indexed")
}

#[test]
fn known_folder_match_uses_exact_local_identity_and_keeps_kda_unknown() {
    let mut f = Fixture::new();
    let date = "2020-02-15T12-00-00";
    let end = timestamp(date) + 1_200_000;
    let clip = video(&f.native(OWNER).join(MID), HASH, end, 8_000);
    let same_id_other_account = video(&f.native(OTHER).join(MID), HASH, end, 8_000);
    let other_match = video(&f.native(OWNER).join(NEXT), HASH, end, 8_000);
    let unknown = video(&f.native(OWNER).join(THIRD), HASH, end, 8_000);
    let conflict = video(&f.native(OWNER).join(FOURTH), HASH, end, 8_000);
    let val = video(
        &f.env
            .videos
            .join("wonderfulVideos123456")
            .join("12345678-1234-4234-8234-123456789abc"),
        HASH,
        end,
        8_000,
    );
    f.scan();
    let original_val = item(&f.list(), &val).clone();
    f.log(date, OWNER, MID, "Aatrox", "SkinID(1)", 1_200, false);
    // A log with no SkinID still establishes the champion when matching the
    // exact native match folder. The old skin-only path couldn't do this.
    f.log(
        "2020-02-17T12-00-00",
        OWNER,
        THIRD,
        "Yone",
        "",
        1_200,
        false,
    );
    f.log(
        "2020-02-18T12-00-00",
        OWNER,
        FOURTH,
        "Aatrox",
        "",
        1_200,
        false,
    );
    f.log(
        "2020-02-18T14-00-00",
        OWNER,
        FOURTH,
        "Ahri",
        "",
        1_200,
        false,
    );
    f.scan();
    let list = f.list();
    let recovered = item(&list, &clip);
    assert_eq!(recovered["heroEn"], "Aatrox");
    assert_eq!(recovered["skinId"], 266001);
    assert_eq!(recovered["match"], MID);
    assert_eq!(recovered["linked"], false);
    for field in ["kills", "deaths", "assists", "won"] {
        assert!(recovered[field].is_null(), "Log must not invent {field}");
    }
    assert_eq!(item(&list, &unknown)["heroEn"], "Yone");
    assert!(item(&list, &unknown)["skinId"].is_null());
    for path in [&same_id_other_account, &other_match, &conflict] {
        let unresolved = item(&list, path);
        assert!(unresolved["heroEn"].is_null() || unresolved["heroEn"] == "");
        assert!(unresolved["kills"].is_null());
        assert_eq!(unresolved["linked"], false);
    }
    assert_eq!(item(&list, &val), &original_val);
    f.scan();
    assert_eq!(f.list()["items"], list["items"]);
    // Removing logs must revoke derived, unlinked match metadata on refresh.
    fs::remove_dir_all(&f.logs).unwrap();
    f.scan();
    let refreshed = f.list();
    for path in [&clip, &unknown] {
        let unresolved = item(&refreshed, path);
        assert!(unresolved["heroEn"].is_null() || unresolved["heroEn"] == "");
        assert!(unresolved["skinId"].is_null());
    }
    assert_eq!(item(&refreshed, &val), &original_val);
}

#[test]
fn exact_log_can_use_existing_match_stats_but_must_not_override_conflicts() {
    let mut f = Fixture::new();
    let date = "2020-02-15T12-00-00";
    let end = timestamp(date) + 1_200_000;
    let path = video(&f.native(OWNER).join(MID), HASH, end, 8_000);
    f.log(date, OWNER, MID, "Aatrox", "", 1_200, false);
    f.match_meta(
        OWNER,
        MID,
        json!({"heroEn":"Aatrox","kills":7,"deaths":2,"assists":3}),
    );
    f.match_meta(
        OTHER,
        MID,
        json!({"heroEn":"Ahri","kills":18,"deaths":0,"assists":15}),
    );
    f.scan();
    let list = f.list();
    let row = item(&list, &path);
    assert_eq!(row["heroEn"], "Aatrox");
    assert_eq!(
        [&row["kills"], &row["deaths"], &row["assists"]],
        [&json!(7), &json!(2), &json!(3)]
    );
    assert_eq!(row["linked"], false);
    // Mismatching independent hero evidence prohibits importing KDA just
    // because a game ID happens to be shared.
    f.match_meta(
        OWNER,
        MID,
        json!({"heroEn":"Ahri","kills":9,"deaths":1,"assists":13}),
    );
    f.scan();
    let list = f.list();
    let row = item(&list, &path);
    assert!(row["kills"].is_null());
    assert_eq!(row["linked"], false);

    // The same conflicting log cannot suppress or overwrite data which comes
    // directly from the application's official path-and-size mirror.
    f.match_meta(
        OWNER,
        MID,
        json!({"hero":"九尾妖狐","heroEn":"Ahri","skinId":103001,
        "kills":9,"deaths":1,"assists":13,"map":"召唤师峡谷","mode":"排位模式"}),
    );
    f.bind_official(OWNER, MID, &path);
    f.scan();
    let list = f.list();
    let row = item(&list, &path);
    assert_eq!(row["linked"], true);
    assert_eq!(row["heroEn"], "Ahri");
    assert_eq!(row["skinId"], 103001);
    assert_eq!(row["kills"], 9);
}

#[test]
fn reconnect_requires_native_anchor_and_preserves_official_linkage() {
    let mut f = Fixture::new();
    let a = "2020-02-15T12-00-00";
    let b = "2020-02-15T12-20-00";
    let a_end = timestamp(a) + 18 * 60 * 1000;
    let b_end = timestamp(b) + 19 * 60 * 1000;
    f.log(a, OWNER, MID, "Aatrox", "SkinID(1)", 18 * 60, false);
    f.log(b, OWNER, MID, "Aatrox", "SkinID(1)", 19 * 60, true);
    let anchor = video(&f.native(OWNER).join(MID), HASH, a_end + 1_000, 8_000);
    let whole = video(
        &f.native(OWNER).join("record"),
        "record20200215-122011.mp4",
        b_end + 6_000,
        19 * 60 * 1_000 - 5_000,
    );
    // Another game has an exact clock+account log, but no independent native
    // GameID clip at all. It must remain unassociated.
    let c = "2020-02-16T12-00-00";
    f.log(c, OWNER, NEXT, "Ahri", "SkinID(1)", 18 * 60, false);
    let alone = video(
        &f.native(OWNER).join("record"),
        "record20200216-120023.mp4",
        timestamp(c) + 18 * 60 * 1_000 + 6000,
        18 * 60 * 1_000 - 17_000,
    );
    f.match_meta(
        OWNER,
        MID,
        json!({"hero":"暗裔剑魔","heroEn":"Aatrox","skinId":266001,
        "mode":"排位模式","map":"召唤师峡谷","kills":11,"deaths":5,"assists":6}),
    );
    f.bind_official(OWNER, MID, &anchor);
    f.scan();
    let list = f.list();
    assert_eq!(item(&list, &anchor)["linked"], true);
    let recovered = item(&list, &whole);
    assert_eq!(recovered["match"], MID);
    assert_eq!(recovered["heroEn"], "Aatrox");
    assert_eq!(recovered["skinId"], 266001);
    assert_eq!(recovered["kills"], 11);
    assert_eq!(recovered["deaths"], 5);
    assert_eq!(recovered["assists"], 6);
    assert_eq!(recovered["linked"], false);
    assert_eq!(recovered["duration"], 19 * 60 * 1_000 - 5_000);
    assert_eq!(item(&list, &alone)["match"], "");
    assert!(item(&list, &alone)["heroEn"].is_null());
    let raw: (String, i64) = f.db.query_row(
        "SELECT v.mid,(SELECT count(*) FROM official o WHERE o.key=v.key) FROM videos v WHERE v.key=?1",
        [file_key(&whole)], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(raw, (String::new(), 0));
    f.scan();
    assert_eq!(f.list()["items"], list["items"]);
    // Matching log/filename alone cannot keep a previously inferred group
    // when the only native clip disappears from disk.
    fs::remove_file(anchor).unwrap();
    f.scan();
    let list = f.list();
    assert_eq!(item(&list, &whole)["match"], "");
    assert_eq!(item(&list, &whole)["linked"], false);
}

#[test]
fn linked_match_with_missing_hero_recovers_only_the_repairable_diagnostic() {
    let mut f = Fixture::new();
    let date = "2020-02-15T12-00-00";
    let end = timestamp(date) + 1_200_000;
    let good = video(&f.native(OWNER).join(MID), HASH, end, 8_000);
    let broken = video(
        &f.native(OWNER).join(MID),
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.mp4",
        end,
        8_000,
    );
    fs::write(&broken, b"intentionally invalid MP4 header").unwrap();
    set_stamp(&broken, end);
    f.match_meta(OWNER, MID, json!({"map":"召唤师峡谷","mode":"排位模式"}));
    f.bind_official(OWNER, MID, &good);
    f.bind_official(OWNER, MID, &broken);
    f.scan();
    let before = f.list();
    assert_eq!(item(&before, &good)["linked"], true);
    assert_eq!(item(&before, &good)["issue"], "");
    assert_eq!(item(&before, &good)["metadataIssue"], "无法识别名字");
    let media_error = item(&before, &broken)["issue"].clone();
    assert_ne!(media_error, "");
    assert_ne!(media_error, "无法识别名字");
    // An exact local player and match ID can fill the missing hero, but this
    // evidence must never turn a real unreadable file into a healthy one.
    f.log(date, OWNER, MID, "Aatrox", "SkinID(1)", 1_200, false);
    f.scan();
    let after = f.list();
    let row = item(&after, &good);
    assert_eq!(row["linked"], true);
    assert_eq!(row["heroEn"], "Aatrox");
    assert_eq!(row["skinId"], 266001);
    assert_eq!(row["issue"], "");
    assert!(row["kills"].is_null());
    assert_eq!(item(&after, &broken)["issue"], media_error);
    fs::remove_dir_all(&f.logs).unwrap();
    f.scan();
    let after_removal = f.list();
    assert_eq!(item(&after_removal, &good)["issue"], "");
    assert_eq!(item(&after_removal, &good)["metadataIssue"], "无法识别名字");
    assert_eq!(item(&after_removal, &broken)["issue"], media_error);
}
